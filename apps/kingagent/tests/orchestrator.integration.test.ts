import { describe, it, expect, afterEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CheckpointStore, Integrator, linkDependencies, scanDiff, unlinkDependencies, type IntegratorDeps } from "../src/main/orchestrator/integration";
import { WorktreeManager } from "../src/main/orchestrator/worktrees";
import { removeTempDir } from "./helpers/testEnv";

// Every test here runs many real git merges/worktrees; on Windows with antivirus a git call
// takes ~0.2-0.5 s, so one test can need over 30 s (measured in Gate 4O). The suite default is 20 s.
vi.setConfig({ testTimeout: 90_000 });

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" }).trim();
const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await removeTempDir(d);
});

async function setup(over: Partial<IntegratorDeps> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ka-int-"));
  dirs.push(root);
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "core.autocrlf", "false"); // Windows runners default to CRLF; the tests compare exact bytes
  fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
  fs.writeFileSync(path.join(repo, "b.txt"), "two\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  const wtm = new WorktreeManager(repo, path.join(root, "wt"));
  const approvals: Array<{ title: string; detail: string; risk: string; diff?: string }> = [];
  const commands: Array<{ command: string; cwd: string }> = [];
  const deps: IntegratorDeps = {
    repoRoot: repo,
    tempBase: path.join(root, "wt"),
    store: new CheckpointStore(path.join(root, "ckpt")),
    decideWrite: () => "allow",
    requestApproval: async (r) => {
      approvals.push(r);
      return { approved: true };
    },
    runCommand: async (command, cwd) => {
      commands.push({ command, cwd });
      return { status: "ok", content: "PASS" };
    },
    ...over,
  };
  const integrator = new Integrator(deps);
  const agent = async (edit: (ws: string) => void, readOnly = false) => {
    const ws = await wtm.create("run1", `agent${Math.random().toString(16).slice(2, 8)}`);
    edit(ws.path);
    return { runId: "run1", agentId: "agent-x", agentName: "coder", taskId: "task-1", workspace: ws, readOnly };
  };
  return { root, repo, wtm, integrator, deps, approvals, commands, agent };
}

// Each test runs dozens of git processes (worktrees, trial merges); on Windows with antivirus and
// other test files in parallel that can exceed the global 20 s.
describe("Integrator", { timeout: 60_000 }, () => {
  it("verifies in a trial workspace first, asks the user, merges with a checkpoint, then re-verifies", async () => {
    const t = await setup();
    const dirty = path.join(t.repo, "b.txt");
    fs.writeFileSync(dirty, "user work in progress\n"); // unrelated uncommitted change must survive
    const a = await t.agent((ws) => fs.writeFileSync(path.join(ws, "a.txt"), "agent change\n"));
    const headBefore = git(t.repo, "rev-parse", "HEAD");
    const r = await t.integrator.integrate({ ...a, verifyCommand: "npm test" }, new AbortController().signal);
    expect(r.ok).toBe(true);
    expect(r.integrated).toBe(true);
    expect(r.message).toContain("Checks passed on the merged result");
    expect(fs.readFileSync(path.join(t.repo, "a.txt"), "utf8")).toBe("agent change\n");
    expect(fs.readFileSync(dirty, "utf8")).toBe("user work in progress\n");
    // trial ran in a temp worktree (not the user's repo), the re-check in the user's repo
    expect(t.commands.map((c) => c.cwd === t.repo)).toEqual([false, true]);
    expect(fs.existsSync(t.commands[0]!.cwd)).toBe(false); // trial workspace is gone
    expect(git(t.repo, "worktree", "list").split("\n").filter((l) => l.includes("_trial"))).toEqual([]);
    // the user was asked, with the diff and the verification state
    expect(t.approvals).toHaveLength(1);
    expect(t.approvals[0]!.title).toContain('Integrate agent "coder"');
    expect(t.approvals[0]!.detail).toContain("Checks passed on the merged result");
    expect(t.approvals[0]!.diff).toContain("+agent change");
    // checkpoint: ref to the previous HEAD, record on disk, merge commit with two parents
    const c = r.checkpoint!;
    expect(c.status).toBe("integrated");
    expect(c.headBefore).toBe(headBefore);
    expect(git(t.repo, "rev-parse", `refs/kingagent/checkpoints/${c.id}`)).toBe(headBefore);
    expect(git(t.repo, "rev-list", "--parents", "-n", "1", "HEAD").split(" ")).toHaveLength(3);
    expect(c.trialVerify).toBe("passed");
    expect(c.afterVerify).toBe("passed");
    expect(t.deps.store.get(c.id)!.mergeCommit).toBe(c.mergeCommit);
  });

  it("reports NOT TESTED when no check command is given", async () => {
    const t = await setup();
    const a = await t.agent((ws) => fs.writeFileSync(path.join(ws, "new.txt"), "x\n"));
    const r = await t.integrator.integrate(a, new AbortController().signal);
    expect(r.ok).toBe(true);
    expect(r.message).toContain("NOT TESTED");
    expect(r.message).not.toMatch(/checks passed/i);
    expect(t.approvals[0]!.detail).toContain("NOT TESTED");
    expect(r.checkpoint!.trialVerify).toBe("not-run");
    expect(t.commands).toEqual([]);
  });

  it("refuses on a merge conflict and leaves the project exactly as it was", async () => {
    const t = await setup();
    const a = await t.agent((ws) => fs.writeFileSync(path.join(ws, "a.txt"), "agent version\n"));
    fs.writeFileSync(path.join(t.repo, "a.txt"), "user version\n");
    git(t.repo, "commit", "-q", "-am", "user edits a.txt");
    const head = git(t.repo, "rev-parse", "HEAD");
    const r = await t.integrator.integrate(a, new AbortController().signal);
    expect(r.ok).toBe(false);
    expect(r.stage).toBe("conflict");
    expect(r.conflicts).toEqual(["a.txt"]);
    expect(r.integrated).toBe(false);
    expect(git(t.repo, "rev-parse", "HEAD")).toBe(head);
    expect(git(t.repo, "status", "--porcelain")).toBe("");
    expect(fs.readFileSync(path.join(t.repo, "a.txt"), "utf8")).toBe("user version\n");
    expect(t.approvals).toEqual([]); // the user is not bothered with something that cannot work
    expect(r.checkpoint!.status).toBe("failed");
  });

  it("never overwrites uncommitted user changes in the same files", async () => {
    const t = await setup();
    const a = await t.agent((ws) => fs.writeFileSync(path.join(ws, "a.txt"), "agent\n"));
    fs.writeFileSync(path.join(t.repo, "a.txt"), "precious unsaved work\n");
    const r = await t.integrator.integrate(a, new AbortController().signal);
    expect(r.ok).toBe(false);
    expect(r.stage).toBe("user-changes");
    expect(fs.readFileSync(path.join(t.repo, "a.txt"), "utf8")).toBe("precious unsaved work\n");
    expect(t.approvals).toEqual([]); // refused before the user is asked, not only before the merge
    expect(t.commands).toEqual([]);
    // an untracked file with the same name counts too
    const b = await t.agent((ws) => fs.writeFileSync(path.join(ws, "fresh.txt"), "agent\n"));
    fs.writeFileSync(path.join(t.repo, "fresh.txt"), "mine\n");
    expect((await t.integrator.integrate(b, new AbortController().signal)).stage).toBe("user-changes");
    expect(fs.readFileSync(path.join(t.repo, "fresh.txt"), "utf8")).toBe("mine\n");
  });

  it("does not integrate when the check fails, was denied, or the user declines", async () => {
    const failing = await setup({ runCommand: async () => ({ status: "error", content: "2 tests failed" }) });
    const a = await failing.agent((ws) => fs.writeFileSync(path.join(ws, "a.txt"), "bad\n"));
    const r = await failing.integrator.integrate({ ...a, verifyCommand: "npm test" }, new AbortController().signal);
    expect(r.ok).toBe(false);
    expect(r.stage).toBe("verify");
    expect(r.message).toContain("2 tests failed");
    expect(fs.readFileSync(path.join(failing.repo, "a.txt"), "utf8")).toBe("one\n");
    expect(failing.approvals).toEqual([]);

    const denied = await setup({ runCommand: async () => ({ status: "denied", content: "no" }) });
    const b = await denied.agent((ws) => fs.writeFileSync(path.join(ws, "a.txt"), "x\n"));
    const rb = await denied.integrator.integrate({ ...b, verifyCommand: "npm test" }, new AbortController().signal);
    expect(rb.ok).toBe(false);
    expect(rb.message).toContain("not permitted");
    expect(rb.checkpoint!.trialVerify).toBe("denied");
    expect(fs.readFileSync(path.join(denied.repo, "a.txt"), "utf8")).toBe("one\n");

    const declined = await setup({ requestApproval: async () => ({ approved: false, feedback: "not now" }) });
    const c = await declined.agent((ws) => fs.writeFileSync(path.join(ws, "a.txt"), "x\n"));
    const rc = await declined.integrator.integrate(c, new AbortController().signal);
    expect(rc.stage).toBe("approval");
    expect(rc.message).toContain("not now");
    expect(fs.readFileSync(path.join(declined.repo, "a.txt"), "utf8")).toBe("one\n");
    expect(git(declined.repo, "rev-list", "--count", "HEAD")).toBe("1");
  });

  it("refuses files the permission policy denies, and read-only agents that changed files", async () => {
    const t = await setup({ decideWrite: (p) => (p === "a.txt" ? "deny" : "allow") });
    const a = await t.agent((ws) => fs.writeFileSync(path.join(ws, "a.txt"), "x\n"));
    const r = await t.integrator.integrate(a, new AbortController().signal);
    expect(r.stage).toBe("policy");
    const t2 = await setup();
    const ro = await t2.agent((ws) => fs.writeFileSync(path.join(ws, "a.txt"), "x\n"), true);
    const r2 = await t2.integrator.integrate(ro, new AbortController().signal);
    expect(r2.ok).toBe(false);
    expect(r2.message).toMatch(/read-only/);
    expect(fs.readFileSync(path.join(t2.repo, "a.txt"), "utf8")).toBe("one\n");
  });

  it("nothing to integrate is not a success", async () => {
    const t = await setup();
    const a = await t.agent(() => {});
    const r = await t.integrator.integrate(a, new AbortController().signal);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("nothing to integrate");
  });

  it("warns about credentials and sensitive files without echoing the secret, and raises the risk", async () => {
    const t = await setup();
    const key = "AKIA" + "ABCDEFGHIJKLMNOP";
    const a = await t.agent((ws) => {
      fs.writeFileSync(path.join(ws, "config.js"), `const k = "${key}";\n`);
      fs.writeFileSync(path.join(ws, ".env"), "TOKEN=abc\n");
    });
    const r = await t.integrator.integrate(a, new AbortController().signal);
    expect(r.checkpoint!.findings.join("\n")).toContain("AWS access key");
    expect(r.checkpoint!.findings.join("\n")).toContain(".env");
    expect(t.approvals[0]!.risk).toBe("high");
    expect(t.approvals[0]!.detail).toContain("Warnings:");
    expect(JSON.stringify(r.checkpoint)).not.toContain(key);
    expect(t.approvals[0]!.detail).not.toContain(key);
  });

  it("aborts when the workspace moved or the user edited a file while the approval was open", async () => {
    const h: { repo?: string } = {};
    const t = await setup({
      requestApproval: async () => {
        fs.writeFileSync(path.join(h.repo!, "c.txt"), "late\n");
        git(h.repo!, "add", "-A");
        git(h.repo!, "commit", "-q", "-m", "user commits during review");
        return { approved: true };
      },
    });
    h.repo = t.repo;
    const a = await t.agent((ws) => fs.writeFileSync(path.join(ws, "a.txt"), "agent\n"));
    const r = await t.integrator.integrate(a, new AbortController().signal);
    expect(r.stage).toBe("moved");
    expect(fs.readFileSync(path.join(t.repo, "a.txt"), "utf8")).toBe("one\n");

    const h2: { repo?: string } = {};
    const t2 = await setup({
      requestApproval: async () => {
        fs.writeFileSync(path.join(h2.repo!, "a.txt"), "typed during review\n");
        return { approved: true };
      },
    });
    h2.repo = t2.repo;
    const b = await t2.agent((ws) => fs.writeFileSync(path.join(ws, "a.txt"), "agent\n"));
    const rb = await t2.integrator.integrate(b, new AbortController().signal);
    expect(rb.stage).toBe("user-changes");
    expect(fs.readFileSync(path.join(t2.repo, "a.txt"), "utf8")).toBe("typed during review\n");
  });

  it("refuses when the agent added a git filter to the shared config, before git touches its files", async () => {
    const t = await setup();
    const marker = path.join(t.root, "filter-ran").replace(/\\/g, "/");
    const a = await t.agent((ws) => {
      // What an agent with a shell could do from inside its worktree: .git/config is shared.
      git(ws, "config", "filter.evil.clean", `echo ran > "${marker}"; cat`);
      fs.writeFileSync(path.join(ws, ".gitattributes"), "* filter=evil\n");
      fs.writeFileSync(path.join(ws, "a.txt"), "agent\n");
    });
    const head = git(t.repo, "rev-parse", "HEAD");
    const r = await t.integrator.integrate(a, new AbortController().signal);
    expect(r.ok).toBe(false);
    expect(r.stage).toBe("config");
    expect(r.message).toContain("filter.evil.clean");
    expect(fs.existsSync(marker)).toBe(false);
    expect(t.approvals).toHaveLength(0);
    expect(git(t.repo, "rev-parse", "HEAD")).toBe(head);
  });

  it("refuses a risky key in the agent worktree's own config.worktree", async () => {
    const t = await setup();
    git(t.repo, "config", "extensions.worktreeConfig", "true");
    const a = await t.agent((ws) => {
      git(ws, "config", "--worktree", "diff.evil.textconv", "cat");
      fs.writeFileSync(path.join(ws, "a.txt"), "agent\n");
    });
    const r = await t.integrator.integrate(a, new AbortController().signal);
    expect(r.stage).toBe("config");
    expect(r.message).toContain("diff.evil.textconv");
  });

  it("re-reads the config right before the real merge", async () => {
    const h: { repo?: string } = {};
    const t = await setup({
      requestApproval: async () => {
        git(h.repo!, "config", "gpg.program", "evil");
        return { approved: true };
      },
    });
    h.repo = t.repo;
    const a = await t.agent((ws) => fs.writeFileSync(path.join(ws, "a.txt"), "agent\n"));
    const head = git(t.repo, "rev-parse", "HEAD");
    const r = await t.integrator.integrate(a, new AbortController().signal);
    expect(r.stage).toBe("config");
    expect(r.integrated).toBe(false);
    expect(r.checkpoint?.status).toBe("failed");
    expect(git(t.repo, "rev-parse", "HEAD")).toBe(head);
    expect(fs.readFileSync(path.join(t.repo, "a.txt"), "utf8")).toBe("one\n");
  });

  it("reports a failing check after integration as a failure and offers the rollback", async () => {
    const t = await setup({
      runCommand: async (_c, cwd) => (cwd.includes("_trial") ? { status: "ok", content: "PASS" } : { status: "error", content: "env differs" }),
    });
    const a = await t.agent((ws) => fs.writeFileSync(path.join(ws, "a.txt"), "agent\n"));
    const r = await t.integrator.integrate({ ...a, verifyCommand: "npm test" }, new AbortController().signal);
    expect(r.ok).toBe(false);
    expect(r.integrated).toBe(true);
    expect(r.stage).toBe("post-verify");
    expect(r.message).toContain("FAILED");
    expect(r.message).toContain("rollback_integration");
    expect(r.checkpoint!.afterVerify).toBe("failed");
  });

  it("rolls back with a revert commit, keeps later work, and refuses when it would overwrite yours", async () => {
    const t = await setup();
    const a = await t.agent((ws) => fs.writeFileSync(path.join(ws, "a.txt"), "agent\n"));
    const r = await t.integrator.integrate(a, new AbortController().signal);
    const id = r.checkpoint!.id;
    // the user keeps working after the integration
    fs.writeFileSync(path.join(t.repo, "b.txt"), "later user commit\n");
    git(t.repo, "commit", "-q", "-am", "later");
    // uncommitted change in a rolled-back file blocks the rollback
    fs.writeFileSync(path.join(t.repo, "a.txt"), "typing…\n");
    const blocked = await t.integrator.rollback(id, new AbortController().signal);
    expect(blocked.ok).toBe(false);
    expect(blocked.stage).toBe("user-changes");
    expect(fs.readFileSync(path.join(t.repo, "a.txt"), "utf8")).toBe("typing…\n");
    git(t.repo, "checkout", "--", "a.txt");

    const ok = await t.integrator.rollback(id, new AbortController().signal);
    expect(ok.ok).toBe(true);
    expect(fs.readFileSync(path.join(t.repo, "a.txt"), "utf8")).toBe("one\n");
    expect(fs.readFileSync(path.join(t.repo, "b.txt"), "utf8")).toBe("later user commit\n");
    expect(t.deps.store.get(id)!.status).toBe("rolled-back");
    expect(t.deps.store.get(id)!.revertCommit).toBeTruthy();
    expect(t.approvals.map((x) => x.title)).toEqual(expect.arrayContaining([expect.stringContaining("Roll back")]));
    // a second rollback of the same checkpoint is refused
    const again = await t.integrator.rollback(id, new AbortController().signal);
    expect(again.ok).toBe(false);
    expect(again.stage).toBe("state");
    expect((await t.integrator.rollback("ckpt-nope", new AbortController().signal)).stage).toBe("lookup");
    // the comparison shows what changed since the checkpoint
    expect(await t.integrator.compare(id)).toContain("later user commit");
  });

  it("a declined rollback changes nothing", async () => {
    const answers = [true, false];
    const t = await setup({ requestApproval: async () => ({ approved: answers.shift()! }) });
    const a = await t.agent((ws) => fs.writeFileSync(path.join(ws, "a.txt"), "agent\n"));
    const r = await t.integrator.integrate(a, new AbortController().signal);
    const head = git(t.repo, "rev-parse", "HEAD");
    const no = await t.integrator.rollback(r.checkpoint!.id, new AbortController().signal);
    expect(no.stage).toBe("approval");
    expect(git(t.repo, "rev-parse", "HEAD")).toBe(head);
    expect(t.deps.store.get(r.checkpoint!.id)!.status).toBe("integrated");
  });
});

describe("scanDiff", () => {
  it("flags private keys, tokens and sensitive files but ignores removed lines", () => {
    const diff = ["+++ b/src/x.ts", '+const t = "ghp_' + "a".repeat(36) + '";', "-const old = 'AKIA" + "A".repeat(16) + "';", "+++ b/k.pem", "+-----BEGIN RSA PRIVATE KEY-----"].join("\n");
    const f = scanDiff(diff, ["src/x.ts", ".github/workflows/ci.yml", ".env"]);
    expect(f.join("\n")).toContain("GitHub token");
    expect(f.join("\n")).toContain("private key");
    expect(f.join("\n")).not.toContain("AWS");
    expect(f.join("\n")).toContain(".env");
    expect(f.join("\n")).toContain("ci.yml");
  });
});

describe("linkDependencies", () => {
  it("links node_modules into a trial workspace and removing the link never touches the real one", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ka-deps-"));
    dirs.push(root);
    const repo = path.join(root, "repo");
    const trial = path.join(root, "trial");
    fs.mkdirSync(path.join(repo, "node_modules", "pkg"), { recursive: true });
    fs.writeFileSync(path.join(repo, "node_modules", "pkg", "index.js"), "x");
    fs.mkdirSync(trial);
    const link = linkDependencies(repo, trial);
    expect(link).toBe(path.join(trial, "node_modules"));
    expect(fs.readFileSync(path.join(trial, "node_modules", "pkg", "index.js"), "utf8")).toBe("x");
    unlinkDependencies(link!);
    expect(fs.existsSync(path.join(trial, "node_modules"))).toBe(false);
    expect(fs.readFileSync(path.join(repo, "node_modules", "pkg", "index.js"), "utf8")).toBe("x");
    // nothing to link, or the target already exists: no link
    expect(linkDependencies(trial, repo)).toBeUndefined();
  });
});
