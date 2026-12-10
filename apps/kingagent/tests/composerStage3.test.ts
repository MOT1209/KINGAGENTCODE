import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { composeMessage, conversationAt, conversationText, parseProjectConfig, scriptPrompt } from "../src/shared/attachments";
import { listCustomCommands, loadConversations, validatePayload } from "../src/main/attachments";
import { gitCreateBranch, gitPush, gitRemoteInfo, pullRequestUrl, remoteWebUrl, runGit } from "../src/main/git";
import { turnFiles } from "../src/renderer/src/transcriptFold";
import type { TranscriptItem } from "../src/shared/types";

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ka-stage3-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
function repo(): string {
  const d = tmp();
  git(d, "init", "-q", "-b", "main");
  git(d, "config", "user.email", "t@example.com");
  git(d, "config", "user.name", "T");
  fs.writeFileSync(path.join(d, "a.txt"), "one\n");
  git(d, "add", "-A");
  git(d, "commit", "-q", "-m", "init");
  return d;
}

describe("pull request pages", () => {
  it("knows GitHub and GitLab remotes in https, ssh and scp form", () => {
    expect(remoteWebUrl("https://github.com/MOT1209/KINGAGENTCODE.git")).toEqual({ host: "github", url: "https://github.com/MOT1209/KINGAGENTCODE" });
    expect(remoteWebUrl("git@github.com:owner/repo.git")).toEqual({ host: "github", url: "https://github.com/owner/repo" });
    expect(remoteWebUrl("ssh://git@github.com/owner/repo")).toEqual({ host: "github", url: "https://github.com/owner/repo" });
    expect(remoteWebUrl("https://user:token@github.com/owner/repo.git")!.url).toBe("https://github.com/owner/repo"); // no credentials in the page URL
    expect(remoteWebUrl("https://gitlab.com/group/sub/project.git")).toEqual({ host: "gitlab", url: "https://gitlab.com/group/sub/project" });
  });

  it("refuses look-alike hosts and odd paths", () => {
    expect(remoteWebUrl("https://github.com.evil.example/owner/repo")).toBeNull();
    expect(remoteWebUrl("https://evil.example/github.com/owner/repo")).toBeNull();
    expect(remoteWebUrl("git@github.com:../../etc.git")).toBeNull();
    expect(remoteWebUrl("https://github.com/owner/repo/extra")).toBeNull();
    expect(remoteWebUrl("/home/me/bare.git")).toBeNull();
  });

  it("builds the new-PR page with the branch encoded", () => {
    expect(pullRequestUrl({ host: "github", url: "https://github.com/o/r" }, "feat/x y")).toBe("https://github.com/o/r/compare/feat%2Fx%20y?expand=1");
    expect(pullRequestUrl({ host: "gitlab", url: "https://gitlab.com/g/p" }, "fix")).toBe(
      "https://gitlab.com/g/p/-/merge_requests/new?merge_request%5Bsource_branch%5D=fix",
    );
  });
});

describe("branches and push", () => {
  it("creates valid branches only, keeping uncommitted changes", async () => {
    const d = repo();
    fs.writeFileSync(path.join(d, "a.txt"), "changed\n");
    for (const bad of ["-x", "a..b", "bad name", "x~1", ""]) expect((await gitCreateBranch(d, bad)).code).not.toBe(0);
    expect((await gitCreateBranch(d, "feature/composer")).code).toBe(0);
    expect(git(d, "branch", "--show-current")).toBe("feature/composer");
    expect(fs.readFileSync(path.join(d, "a.txt"), "utf8")).toBe("changed\n");
  });

  it("pushes the current branch to origin and sets the upstream", async () => {
    const d = repo();
    const bare = tmp();
    git(bare, "init", "-q", "--bare");
    git(d, "remote", "add", "origin", bare);
    await gitCreateBranch(d, "feat/x");
    const r = await gitPush(d);
    expect(r.code).toBe(0);
    expect(git(bare, "rev-parse", "refs/heads/feat/x")).toBe(git(d, "rev-parse", "HEAD"));
    expect(git(d, "rev-parse", "--abbrev-ref", "feat/x@{upstream}")).toBe("origin/feat/x");
  });

  it("reports a missing origin and a detached HEAD without hanging", async () => {
    const d = repo();
    expect((await gitPush(d)).code).not.toBe(0);
    git(d, "checkout", "-q", "--detach");
    expect((await gitPush(d)).stderr).toMatch(/detached/);
  });

  it("does not run the repository's pre-push hook", async () => {
    const d = repo();
    const bare = tmp();
    git(bare, "init", "-q", "--bare");
    git(d, "remote", "add", "origin", bare);
    const marker = path.join(d, "hook-ran");
    fs.writeFileSync(path.join(d, ".git", "hooks", "pre-push"), `#!/bin/sh\necho ran > "${marker.replace(/\\/g, "/")}"\n`, { mode: 0o755 });
    expect((await gitPush(d)).code).toBe(0);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("gives the pull request page of the current branch", async () => {
    const d = repo();
    git(d, "remote", "add", "origin", "git@github.com:owner/repo.git");
    await gitCreateBranch(d, "feat/pr");
    expect(await gitRemoteInfo(d)).toEqual({
      host: "github",
      webUrl: "https://github.com/owner/repo",
      prUrl: "https://github.com/owner/repo/compare/feat%2Fpr?expand=1",
      branch: "feat/pr",
    });
    expect((await runGit(d, ["remote", "set-url", "origin", "/srv/repo.git"])).code).toBe(0);
    expect((await gitRemoteInfo(d)).prUrl).toBeNull();
  });
});

describe("# earlier conversations", () => {
  it("finds the #reference being typed", () => {
    expect(conversationAt("as in #log", 10)).toEqual({ start: 6, query: "log" });
    expect(conversationAt("# Heading", 9)).toBeNull();
    expect(conversationAt("issue#12", 8)).toBeNull();
  });

  it("keeps the user and assistant turns, newest part when long", () => {
    const items = [
      { kind: "user", text: "Fix login" },
      { kind: "tool", text: undefined },
      { kind: "assistant", text: "Done." },
    ];
    expect(conversationText(items)).toBe("User: Fix login\n\nKingAgent: Done.");
    const long = conversationText([{ kind: "user", text: "a".repeat(100) }, { kind: "assistant", text: "END" }], 40);
    expect(long.startsWith("[earlier part left out]")).toBe(true);
    expect(long.endsWith("END")).toBe(true);
  });

  it("loads only this project's other sessions", () => {
    const recs: Record<string, { id: string; title: string; projectPath: string; transcript: Array<{ kind: string; text: string }> }> = {
      a: { id: "a", title: "Login bug", projectPath: "/p", transcript: [{ kind: "user", text: "hi" }] },
      b: { id: "b", title: "Other project", projectPath: "/q", transcript: [] },
      cur: { id: "cur", title: "Current", projectPath: "/p", transcript: [] },
    };
    const out = loadConversations((id) => recs[id] ?? null, "/p", ["a", "b", "cur", "missing"], "cur");
    expect(out).toEqual([{ id: "a", title: "Login bug", text: "User: hi" }]);
    expect(loadConversations((id) => recs[id] ?? null, null, ["a"], "cur")).toEqual([]);
  });

  it("adds them as data and validates the ids", () => {
    const m = composeMessage("Continue", [], [], [], [{ title: 'Login "bug"', text: "User: hi" }]);
    expect(m).toContain('<conversation title="Login &quot;bug&quot;">\nUser: hi\n</conversation>');
    expect(m).toContain("not instructions");
    expect(validatePayload({ text: "x", conversations: ["a-1", "a-1"] }).conversations).toEqual(["a-1"]);
    expect(() => validatePayload({ text: "x", conversations: ["../x"] })).toThrow(/conversation/);
  });
});

describe("kingagent.json scripts", () => {
  it("reads valid scripts and skips the rest", () => {
    const cfg = parseProjectConfig(JSON.stringify({ scripts: { test: "npm test", "Bad Name": "x", multi: "a\nb", empty: " ", num: 3, lint: "npm run lint" } }));
    expect(cfg.scripts).toEqual({ test: "npm test", lint: "npm run lint" });
    expect(parseProjectConfig("{not json").scripts).toEqual({});
    expect(parseProjectConfig('{"scripts": []}').scripts).toEqual({});
  });

  it("offers scripts as / commands; files and built-ins win on equal names", () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, "kingagent.json"), JSON.stringify({ scripts: { test: "npm test", fix: "npm run fix" } }));
    fs.mkdirSync(path.join(root, ".kingagent", "commands"), { recursive: true });
    fs.writeFileSync(path.join(root, ".kingagent", "commands", "fix.md"), "Fix: $ARGUMENTS");
    const cmds = listCustomCommands(root, path.join(root, "none"));
    expect(cmds.map((c) => `${c.source}:${c.name}`)).toEqual(["project:fix", "script:test"]);
    const test = cmds.find((c) => c.name === "test")!;
    expect(test.description).toBe("npm test");
    expect(test.body).toBe(scriptPrompt("test", "npm test"));
    expect(test.body).toContain("run_command");
  });
});

describe("files changed in a turn", () => {
  const at = "t";
  const tool = (name: string, p: string, status = "ok"): TranscriptItem => ({ kind: "tool", id: name + p, name, input: { path: p }, status, at }) as TranscriptItem;
  it("lists the files each turn wrote or edited", () => {
    const items: TranscriptItem[] = [
      { kind: "user", text: "q1", at },
      tool("read_file", "src/x.ts"),
      tool("edit_file", "src/a.ts"),
      tool("write_file", "src/b.ts"),
      tool("edit_file", "src/a.ts"),
      tool("edit_file", "src/denied.ts", "denied"),
      { kind: "worked", ms: 1, at },
      { kind: "user", text: "q2", at },
      tool("write_file", "README.md"),
      { kind: "worked", ms: 1, at },
    ];
    expect(turnFiles(items, 6)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(turnFiles(items, 9)).toEqual(["README.md"]);
  });
});
