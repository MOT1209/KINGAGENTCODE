/**
 * Integration pipeline: review, verify and merge one agent's branch into the user's workspace,
 * with a checkpoint before the change and an explicit, auditable rollback.
 *
 * Safety rules (in order of the steps below):
 *  - the repository config (shared, and the agent worktree's own) is re-read before git touches
 *    the agent's files and again right before the real merge: an agent can write .git/config from
 *    its worktree, and a filter or diff driver there would make git run a program; any such key
 *    refuses the integration;
 *  - nothing touches the user's working tree until a trial merge in a *temporary* worktree has
 *    succeeded without conflicts and (when a command is given) its checks passed there;
 *  - the files the agent changed are checked against the permission policy (a deny refuses);
 *  - uncommitted user changes in those files are never overwritten: the integration is refused;
 *  - the diff is scanned for credentials and sensitive files; findings are shown to the user;
 *  - the user must approve every integration (and every rollback), whatever the mode;
 *  - a checkpoint (ref + record) of the previous HEAD is made before the real merge;
 *  - if the merge fails, it is aborted and the project is left as it was;
 *  - rollback is `git revert -m 1` of our own merge commit: history is kept, nothing is force-reset,
 *    and git refuses (and we abort) if it would overwrite the user's later changes.
 * Unverified changes are always reported as "not tested", never as verified.
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { writeJsonAtomic } from "../settings";
import { riskyRepoConfig, runGit } from "../git";
import { sensitiveWriteReason } from "../agent/permissionPolicy";
import type { AgentWorkspace } from "./worktrees";
import type { PolicyAction } from "../agent/permissionPolicy";

export type VerifyOutcome = "passed" | "failed" | "not-run" | "denied";

export interface CheckpointRecord {
  id: string;
  runId: string;
  agentId: string;
  agentName: string;
  taskId: string;
  createdAt: string;
  /** HEAD of the user's workspace before the integration: the state to return to. */
  headBefore: string;
  agentBranch: string;
  files: string[];
  status: "attempted" | "integrated" | "rolled-back" | "failed";
  trialVerify: VerifyOutcome;
  afterVerify: VerifyOutcome;
  verifyCommand?: string;
  findings: string[];
  mergeCommit?: string;
  revertCommit?: string;
  note?: string;
}

export interface IntegrationResult {
  ok: boolean;
  stage: string;
  message: string;
  checkpoint?: CheckpointRecord;
  conflicts?: string[];
  findings?: string[];
  files?: string[];
  /** True when the project was changed (even if a later check failed). */
  integrated: boolean;
}

export interface IntegratorDeps {
  repoRoot: string;
  /** Where temporary verification worktrees go. */
  tempBase: string;
  store: CheckpointStore;
  /** Policy decision for writing one repo-relative path in the user's workspace. */
  decideWrite: (relPath: string) => PolicyAction;
  /** Ask the user. Integration and rollback always ask. */
  requestApproval: (req: { title: string; detail: string; diff?: string; risk: "low" | "medium" | "high" }, signal: AbortSignal) => Promise<{ approved: boolean; feedback?: string }>;
  /** Run a check command through the normal command policy and approval flow. */
  runCommand: (command: string, cwd: string, signal: AbortSignal) => Promise<{ status: "ok" | "error" | "denied"; content: string }>;
  now?: () => string;
}

/** Checkpoint records, one JSON file per run. */
export class CheckpointStore {
  constructor(private readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true });
  }
  private file(runId: string) {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(runId)) throw new Error("Invalid run id.");
    return path.join(this.dir, `${runId}.json`);
  }
  list(runId: string): CheckpointRecord[] {
    try {
      const v = JSON.parse(fs.readFileSync(this.file(runId), "utf8")) as unknown;
      return Array.isArray(v) ? (v as CheckpointRecord[]) : [];
    } catch {
      return [];
    }
  }
  all(): CheckpointRecord[] {
    const out: CheckpointRecord[] = [];
    for (const f of fs.readdirSync(this.dir)) if (f.endsWith(".json")) out.push(...this.list(f.slice(0, -5)));
    return out;
  }
  save(rec: CheckpointRecord): void {
    const list = this.list(rec.runId).filter((r) => r.id !== rec.id);
    list.push(rec);
    writeJsonAtomic(this.file(rec.runId), list);
  }
  get(id: string): CheckpointRecord | undefined {
    return this.all().find((r) => r.id === id);
  }
}

/** Patterns that look like credentials in added lines. Heuristic: it warns, it does not prove. */
const SECRET_LINE: Array<[RegExp, string]> = [
  [/-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/, "a private key"],
  [/\bAKIA[0-9A-Z]{16}\b/, "an AWS access key id"],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/, "a GitHub token"],
  [/\bsk-[A-Za-z0-9_-]{20,}\b/, "an API key (sk-…)"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, "a Slack token"],
  [/\b(?:password|passwd|secret|api[_-]?key|access[_-]?token)\b["']?\s*[:=]\s*["'][^"'\s]{8,}["']/i, "a hard-coded credential"],
];

/** Findings in a unified diff: sensitive paths and credential-looking added lines. Values are never echoed. */
export function scanDiff(diff: string, files: string[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    const why = sensitiveWriteReason(f);
    if (why === "secret") out.push(`${f}: a file that usually holds credentials`);
    else if (why === "code") out.push(`${f}: a file that makes tools or agents run code or follow instructions`);
  }
  let current = "";
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ b/")) current = line.slice(6);
    else if (line.startsWith("+") && !line.startsWith("+++")) {
      for (const [re, what] of SECRET_LINE) {
        if (re.test(line)) {
          const msg = `${current || "?"}: added line looks like ${what}`;
          if (!out.includes(msg)) out.push(msg);
        }
      }
    }
  }
  return out;
}

/**
 * Make the project's installed dependencies visible in a trial worktree (a junction on Windows,
 * a symlink elsewhere). Only the top-level node_modules; returns the link path, or undefined when
 * there is nothing to link or linking is not possible (the check then runs without it).
 */
export function linkDependencies(repoRoot: string, trialDir: string): string | undefined {
  const src = path.join(repoRoot, "node_modules");
  const dst = path.join(trialDir, "node_modules");
  try {
    if (!fs.statSync(src).isDirectory() || fs.existsSync(dst)) return undefined;
    fs.symlinkSync(src, dst, "junction");
    return dst;
  } catch {
    return undefined;
  }
}

/** Remove only the link made by linkDependencies, never the directory it points to. */
export function unlinkDependencies(link: string): void {
  try {
    if (!fs.lstatSync(link).isSymbolicLink()) return;
  } catch {
    return;
  }
  try {
    fs.unlinkSync(link);
  } catch {
    try {
      fs.rmdirSync(link); // Windows junctions: rmdir removes the link, not the target
    } catch {
      // left for `git worktree remove`
    }
  }
}

const DIFF_PREVIEW = 30_000;
const IDENTITY = ["-c", "user.name=KingAgent", "-c", "user.email=agent@kingagent.local"];

export class Integrator {
  private readonly now: () => string;
  constructor(private readonly d: IntegratorDeps) {
    this.now = d.now ?? (() => new Date().toISOString());
  }

  private git(cwd: string, args: string[], timeoutMs = 60_000) {
    return runGit(cwd, args, { timeoutMs });
  }

  private async lines(cwd: string, args: string[]): Promise<string[]> {
    const r = await this.git(cwd, args);
    return r.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
  }

  /** Risky config keys in the user's repository or in the agent's worktree (its own config.worktree). */
  private async riskyConfig(agentPath: string): Promise<string[]> {
    const keys = await riskyRepoConfig(this.d.repoRoot);
    if (fs.existsSync(agentPath)) keys.push(...(await riskyRepoConfig(agentPath)));
    return [...new Set(keys)];
  }

  private riskyMessage(keys: string[]): string {
    return `The git config now sets ${keys.join(", ")}, which would make git run a program. Nothing was integrated and git was not run on the agent's files. Remove these settings (the agent may have added them) and try again.`;
  }

  /** Files with uncommitted changes in the user's tree (tracked changes and untracked files). */
  private async dirtyFiles(): Promise<string[]> {
    const r = await this.git(this.d.repoRoot, ["status", "--porcelain", "-z", "--untracked-files=all"]);
    const out: string[] = [];
    const parts = r.stdout.split("\0");
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]!;
      if (p.length < 4) continue;
      out.push(p.slice(3));
      if (p[0] === "R" || p[0] === "C") i += 1; // the rename source follows as its own field
    }
    return out;
  }

  async integrate(
    a: { runId: string; agentId: string; agentName: string; taskId: string; workspace: AgentWorkspace; verifyCommand?: string; readOnly: boolean },
    signal: AbortSignal,
  ): Promise<IntegrationResult> {
    const repo = this.d.repoRoot;
    const fail = (stage: string, message: string, extra: Partial<IntegrationResult> = {}): IntegrationResult => ({ ok: false, stage, message, integrated: false, ...extra });

    // 0. No git command below may run a program: re-read the config the agent could have changed.
    const risky = await this.riskyConfig(a.workspace.path);
    if (risky.length) return fail("config", this.riskyMessage(risky));

    // 1. The repository must be in a normal state.
    for (const marker of ["MERGE_HEAD", "REBASE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"]) {
      if ((await this.git(repo, ["rev-parse", "-q", "--verify", marker])).code === 0) return fail("precheck", `The workspace is in the middle of an operation (${marker}). Finish or abort it first.`);
    }
    const head = (await this.git(repo, ["rev-parse", "HEAD"])).stdout.trim();
    if (!head) return fail("precheck", "The workspace has no commits to integrate onto.");

    // 2. Collect the agent's work as commits on its branch (idempotent).
    await this.git(a.workspace.path, ["add", "-A"]);
    const dirty = (await this.git(a.workspace.path, ["status", "--porcelain"])).stdout.trim();
    if (dirty) {
      await this.git(a.workspace.path, [...IDENTITY, "commit", "-q", "-m", `agent ${a.agentName}: final state`]);
    }
    const branch = a.workspace.branch;
    const files = await this.lines(repo, ["diff", "--name-only", `${head}...${branch}`]);
    if (!files.length) return fail("inspect", "The agent changed nothing, so there is nothing to integrate.", { files: [] });
    if (a.readOnly) return fail("inspect", `This agent is read-only but changed files (${files.join(", ")}). Refusing to integrate; inspect it with agent_diff.`, { files });

    const rec: CheckpointRecord = {
      id: `ckpt-${randomUUID().slice(0, 8)}`,
      runId: a.runId,
      agentId: a.agentId,
      agentName: a.agentName,
      taskId: a.taskId,
      createdAt: this.now(),
      headBefore: head,
      agentBranch: branch,
      files,
      status: "attempted",
      trialVerify: "not-run",
      afterVerify: "not-run",
      ...(a.verifyCommand ? { verifyCommand: a.verifyCommand } : {}),
      findings: [],
    };
    const finish = (r: IntegrationResult, status: CheckpointRecord["status"], note: string): IntegrationResult => {
      rec.status = status;
      rec.note = note;
      this.d.store.save(rec);
      return { ...r, checkpoint: rec };
    };

    // 3. Policy: a denied write refuses the integration.
    const denied = files.filter((f) => this.d.decideWrite(f) === "deny");
    if (denied.length) return finish(fail("policy", `The permission settings do not allow writing: ${denied.join(", ")}.`, { files }), "failed", "refused by policy");

    // 4. Never overwrite the user's uncommitted work.
    const mine = new Set((await this.dirtyFiles()).map((f) => f.toLowerCase()));
    const clash = files.filter((f) => mine.has(f.toLowerCase()));
    if (clash.length) return finish(fail("user-changes", `You have uncommitted changes in files the agent also changed: ${clash.join(", ")}. Commit or stash them first.`, { files }), "failed", "would overwrite user changes");

    // 5. Diff review and security scan.
    const diff = (await this.git(repo, ["diff", `${head}...${branch}`])).stdout;
    rec.findings = scanDiff(diff, files);

    // 6. Trial merge in a temporary worktree: conflicts and checks are found without touching the user's tree.
    const tmp = path.join(this.d.tempBase, a.runId, `_trial-${rec.id}`);
    fs.mkdirSync(path.dirname(tmp), { recursive: true });
    const add = await this.git(repo, ["worktree", "add", "--detach", tmp, head], 120_000);
    if (add.code !== 0) return finish(fail("trial", `Could not prepare a trial workspace: ${add.stderr.trim()}`, { files }), "failed", "trial workspace failed");
    // A fresh worktree has no installed dependencies, so `npm test` and the like would fail there.
    // Link the project's own node_modules in for the check; the link is removed before clean-up.
    const depsLink = a.verifyCommand ? linkDependencies(repo, tmp) : undefined;
    try {
      const m = await this.git(tmp, [...IDENTITY, "merge", "--no-ff", "--no-commit", "--no-edit", branch]);
      if (m.code !== 0) {
        const conflicts = await this.lines(tmp, ["diff", "--name-only", "--diff-filter=U"]);
        await this.git(tmp, ["merge", "--abort"]);
        const msg = conflicts.length
          ? `Merge conflicts in: ${conflicts.join(", ")}. Nothing was changed. Resolve explicitly (for example, ask one agent to rebase its work on the other) and try again.`
          : `The trial merge failed: ${(m.stderr || m.stdout).trim()}`;
        return finish(fail("conflict", msg, { conflicts, files }), "failed", "merge conflicts");
      }
      // 7. Checks on the merged result, in the trial workspace.
      if (a.verifyCommand) {
        const v = await this.d.runCommand(a.verifyCommand, tmp, signal);
        rec.trialVerify = v.status === "ok" ? "passed" : v.status === "denied" ? "denied" : "failed";
        if (rec.trialVerify !== "passed") {
          return finish(
            fail("verify", `The check "${a.verifyCommand}" ${rec.trialVerify === "denied" ? "was not permitted" : "failed"} on the merged result, so nothing was integrated.\n${v.content.slice(0, 3000)}`, { files, findings: rec.findings }),
            "failed",
            `trial verification ${rec.trialVerify}`,
          );
        }
      }
    } finally {
      // Remove the link itself first, so no clean-up below can ever walk into the real node_modules.
      if (depsLink) unlinkDependencies(depsLink);
      await this.git(repo, ["worktree", "remove", "--force", tmp]);
      if (fs.existsSync(tmp)) fs.rmSync(tmp, { recursive: true, force: true });
      await this.git(repo, ["worktree", "prune"]);
    }

    // 8. The user approves (always).
    const tested = rec.trialVerify === "passed" ? `Checks passed on the merged result: ${a.verifyCommand}` : "NOT TESTED: no check command was run.";
    const res = await this.d.requestApproval(
      {
        title: `Integrate agent "${a.agentName}" into your workspace`,
        detail: `${files.length} file(s): ${files.slice(0, 20).join(", ")}${files.length > 20 ? " …" : ""}\n${tested}${rec.findings.length ? `\nWarnings:\n- ${rec.findings.join("\n- ")}` : ""}\nA merge commit is created on your current branch; a checkpoint allows rollback.`,
        diff: diff.length > DIFF_PREVIEW ? `${diff.slice(0, DIFF_PREVIEW)}\n… (diff truncated)` : diff,
        risk: rec.findings.length ? "high" : "medium",
      },
      signal,
    );
    if (!res.approved) return finish(fail("approval", `The user declined the integration.${res.feedback ? ` Feedback: ${res.feedback}` : ""}`, { files, findings: rec.findings }), "failed", "declined by the user");

    // 9. Real merge, after a checkpoint. The workspace must not have moved since the trial.
    const head2 = (await this.git(repo, ["rev-parse", "HEAD"])).stdout.trim();
    if (head2 !== head) return finish(fail("moved", "The workspace changed while this was being reviewed. Nothing was integrated; try again.", { files }), "failed", "HEAD moved");
    const mine2 = new Set((await this.dirtyFiles()).map((f) => f.toLowerCase()));
    if (files.some((f) => mine2.has(f.toLowerCase()))) return finish(fail("user-changes", "You changed one of these files while this was being reviewed. Nothing was integrated.", { files }), "failed", "user changed files meanwhile");
    const risky2 = await this.riskyConfig(a.workspace.path);
    if (risky2.length) return finish(fail("config", this.riskyMessage(risky2), { files }), "failed", "risky git config");
    await this.git(repo, ["update-ref", `refs/kingagent/checkpoints/${rec.id}`, head]);
    const msg = `KingAgent: integrate ${a.agentName}\n\nAgent branch: ${branch}\nCheckpoint: ${rec.id}\nChecks: ${rec.trialVerify === "passed" ? a.verifyCommand : "not run"}`;
    const merged = await this.git(repo, [...IDENTITY, "merge", "--no-ff", "-m", msg, branch], 120_000);
    if (merged.code !== 0) {
      await this.git(repo, ["merge", "--abort"]);
      const now = (await this.git(repo, ["rev-parse", "HEAD"])).stdout.trim();
      return finish(fail("merge", `The merge failed and was aborted; your project is unchanged (HEAD ${now === head ? "is as before" : "moved: check git status"}). ${(merged.stderr || merged.stdout).trim().slice(0, 500)}`, { files }), "failed", "real merge failed");
    }
    rec.mergeCommit = (await this.git(repo, ["rev-parse", "HEAD"])).stdout.trim();
    rec.status = "integrated";
    this.d.store.save(rec);

    // 10. Verify the integrated result in the user's workspace.
    let message = `Integrated ${files.length} file(s) as ${rec.mergeCommit.slice(0, 8)}. Checkpoint ${rec.id} can roll it back. ${rec.trialVerify === "passed" ? `Checks passed on the merged result in a trial workspace (${a.verifyCommand}).` : "NOT TESTED."}`;
    if (a.verifyCommand) {
      const v = await this.d.runCommand(a.verifyCommand, repo, signal);
      rec.afterVerify = v.status === "ok" ? "passed" : v.status === "denied" ? "denied" : "failed";
      this.d.store.save(rec);
      if (rec.afterVerify === "failed") {
        return { ok: false, stage: "post-verify", integrated: true, checkpoint: rec, files, findings: rec.findings, message: `Integrated as ${rec.mergeCommit.slice(0, 8)}, but the check "${a.verifyCommand}" FAILED in your workspace afterwards.\n${v.content.slice(0, 2000)}\nUse rollback_integration with ${rec.id} to undo it.` };
      }
      message += rec.afterVerify === "passed" ? " The same checks also passed in your workspace." : ` Re-running the checks in your workspace was ${rec.afterVerify}.`;
    }
    return { ok: true, stage: "done", integrated: true, checkpoint: rec, files, findings: rec.findings, message };
  }

  /** Undo an integration with `git revert -m 1` of our merge commit. Always asks the user. */
  async rollback(checkpointId: string, signal: AbortSignal): Promise<IntegrationResult> {
    const repo = this.d.repoRoot;
    const rec = this.d.store.get(checkpointId);
    const fail = (stage: string, message: string): IntegrationResult => ({ ok: false, stage, message, integrated: false, ...(rec ? { checkpoint: rec } : {}) });
    if (!rec) return fail("lookup", `Unknown checkpoint ${checkpointId}.`);
    if (rec.status !== "integrated" || !rec.mergeCommit) return fail("state", `Checkpoint ${rec.id} is "${rec.status}": only an integrated checkpoint can be rolled back.`);
    if ((await this.git(repo, ["merge-base", "--is-ancestor", rec.mergeCommit, "HEAD"])).code !== 0) return fail("state", "The integration is no longer part of the current branch, so it cannot be reverted from here.");
    for (const marker of ["MERGE_HEAD", "REBASE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"]) {
      if ((await this.git(repo, ["rev-parse", "-q", "--verify", marker])).code === 0) return fail("precheck", `The workspace is in the middle of an operation (${marker}).`);
    }
    const mine = new Set((await this.dirtyFiles()).map((f) => f.toLowerCase()));
    const clash = rec.files.filter((f) => mine.has(f.toLowerCase()));
    if (clash.length) return fail("user-changes", `You have uncommitted changes in files this would revert: ${clash.join(", ")}. Commit or stash them first.`);
    const diff = (await this.git(repo, ["diff", `${rec.mergeCommit}^1`, rec.mergeCommit])).stdout;
    const res = await this.d.requestApproval(
      { title: `Roll back the integration of "${rec.agentName}"`, detail: `Creates a revert commit for ${rec.mergeCommit.slice(0, 8)} (${rec.files.length} file(s)). History is kept; later commits stay.`, diff: diff.length > DIFF_PREVIEW ? `${diff.slice(0, DIFF_PREVIEW)}\n… (diff truncated)` : diff, risk: "medium" },
      signal,
    );
    if (!res.approved) return fail("approval", `The user declined the rollback.${res.feedback ? ` Feedback: ${res.feedback}` : ""}`);
    const r = await this.git(repo, [...IDENTITY, "revert", "-m", "1", "--no-edit", rec.mergeCommit], 120_000);
    if (r.code !== 0) {
      await this.git(repo, ["revert", "--abort"]);
      return fail("revert", `The revert could not be applied cleanly and was aborted; nothing changed. ${(r.stderr || r.stdout).trim().slice(0, 500)}`);
    }
    rec.revertCommit = (await this.git(repo, ["rev-parse", "HEAD"])).stdout.trim();
    rec.status = "rolled-back";
    this.d.store.save(rec);
    return { ok: true, stage: "done", integrated: false, checkpoint: rec, message: `Rolled back ${rec.id}: revert commit ${rec.revertCommit.slice(0, 8)}.` };
  }

  /** Compare a checkpoint's state with the workspace's current HEAD (what changed since). */
  async compare(checkpointId: string): Promise<string | undefined> {
    const rec = this.d.store.get(checkpointId);
    if (!rec) return undefined;
    const r = await this.git(this.d.repoRoot, ["diff", rec.headBefore, "HEAD"], 60_000);
    return r.stdout;
  }
}
