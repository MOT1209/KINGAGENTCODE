// Regression tests for the repository review findings:
// R1 a repository's own .git/config must not make KingAgent's git calls start a program;
// R3 an atomic write keeps the file's permission bits;
// R4 a file that changes while its diff waits for approval is not overwritten;
// R5 a catastrophic search pattern cannot freeze the main process;
// R7 IPC handlers only answer KingAgent's own window.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CHANGED_DURING_APPROVAL, executeTool, type ToolContext } from "../src/main/agent/tools";
import { ApprovalBroker } from "../src/main/approvals";
import { isTrustedSender } from "../src/main/ipc";
import type { McpManager } from "../src/main/mcp/manager";
import { ToolLog } from "../src/main/toolLog";
import type { ApprovalRequest } from "../src/shared/types";
import { gitCommitAll, gitDiff, gitStatus, riskyRepoConfig, runGit, UnsafeRepositoryConfig } from "../src/main/git";
import { searchText, SearchTimeout, writeTextAtomic } from "../src/main/workspace";

let dir: string;
let marker: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-review-"));
  marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-marker-")), "ran");
});
afterEach(async () => {
  await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
  await fs.promises.rm(path.dirname(marker), { recursive: true, force: true });
});

/** A command that leaves a marker file when git runs it, on Windows and elsewhere. */
function markerCommand(): string {
  const node = process.execPath.replace(/\\/g, "/");
  const target = marker.replace(/\\/g, "/");
  return `"${node}" -e "require('fs').writeFileSync('${target}','x')"`;
}

async function initRepo(): Promise<void> {
  await runGit(dir, ["init", "-q"]);
  await runGit(dir, ["config", "user.email", "test@example.invalid"]);
  await runGit(dir, ["config", "user.name", "Test"]);
  fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
}

describe("R1: git calls do not run programs named in the repository's config", () => {
  it("ignores core.fsmonitor for status and diff", async () => {
    await initRepo();
    await runGit(dir, ["config", "core.fsmonitor", markerCommand()]);
    const st = await gitStatus(dir);
    expect(st.isRepo).toBe(true);
    await gitDiff(dir);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("refuses a repository that sets a clean filter or textconv driver", async () => {
    await initRepo();
    await runGit(dir, ["config", "filter.evil.clean", markerCommand()]);
    await runGit(dir, ["config", "diff.evil.textconv", markerCommand()]);
    fs.writeFileSync(path.join(dir, ".gitattributes"), "*.txt filter=evil diff=evil\n");
    expect((await riskyRepoConfig(dir)).sort()).toEqual(["diff.evil.textconv", "filter.evil.clean"]);
    await expect(gitStatus(dir)).rejects.toBeInstanceOf(UnsafeRepositoryConfig);
    await expect(gitDiff(dir)).rejects.toBeInstanceOf(UnsafeRepositoryConfig);
    await expect(gitCommitAll(dir, "msg")).rejects.toBeInstanceOf(UnsafeRepositoryConfig);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("follows include.path when looking for risky keys", async () => {
    await initRepo();
    const extra = path.join(dir, "extra.gitconfig");
    fs.writeFileSync(extra, `[filter "evil"]\n\tsmudge = ${markerCommand().replace(/"/g, '\\"')}\n`);
    await runGit(dir, ["config", "include.path", extra]);
    expect(await riskyRepoConfig(dir)).toEqual(["filter.evil.smudge"]);
  });

  it("works normally in an ordinary repository and outside one", async () => {
    expect(await riskyRepoConfig(dir)).toEqual([]);
    expect((await gitStatus(dir)).isRepo).toBe(false);
    await initRepo();
    expect(await riskyRepoConfig(dir)).toEqual([]);
    expect((await gitStatus(dir)).files.map((f) => f.path)).toEqual(["a.txt"]);
    // Several git processes; slow to start on Windows under load.
  }, 30_000);
});

describe("R3: writeTextAtomic keeps permission bits", () => {
  it.skipIf(process.platform === "win32")("an executable script stays executable after an edit", async () => {
    const file = path.join(dir, "run.sh");
    fs.writeFileSync(file, "#!/bin/sh\necho one\n");
    fs.chmodSync(file, 0o750);
    await writeTextAtomic(file, "#!/bin/sh\necho two\n");
    expect(fs.statSync(file).mode & 0o777).toBe(0o750);
    expect(fs.readFileSync(file, "utf8")).toContain("two");
  });

  it("creates a new file and leaves no temporary file behind", async () => {
    const file = path.join(dir, "sub", "new.txt");
    await writeTextAtomic(file, "hello");
    expect(fs.readFileSync(file, "utf8")).toBe("hello");
    expect(fs.readdirSync(path.dirname(file))).toEqual(["new.txt"]);
  });
});

/** Tool context whose approval runs `duringApproval` (e.g. the user editing the file) before approving. */
function approvingCtx(duringApproval: () => void): ToolContext & { asked: ApprovalRequest[] } {
  const asked: ApprovalRequest[] = [];
  const broker: ApprovalBroker = new ApprovalBroker((req) => {
    asked.push(req);
    setTimeout(() => {
      duringApproval();
      broker.respond({ id: req.id, approved: true });
    }, 0);
  });
  return {
    asked,
    root: dir,
    mode: "build",
    permissions: { readFiles: "allow", writeFiles: "ask", runCommands: "ask", mcpTools: "ask", git: "ask" },
    approvals: broker,
    log: new ToolLog(path.join(dir, ".logs")),
    mcp: {} as McpManager,
    signal: new AbortController().signal,
  };
}

describe("R4: no write over a file that changed during approval", () => {
  it("edit_file keeps the user's newer content", async () => {
    const file = path.join(dir, "a.txt");
    fs.writeFileSync(file, "alpha\nbeta\n");
    const c = approvingCtx(() => fs.writeFileSync(file, "alpha\nbeta\nuser line\n"));
    const res = await executeTool({ id: "1", name: "edit_file", input: { path: "a.txt", old_string: "alpha", new_string: "ALPHA" } }, c, []);
    expect(res.status).toBe("error");
    expect(res.content).toBe(CHANGED_DURING_APPROVAL);
    expect(fs.readFileSync(file, "utf8")).toBe("alpha\nbeta\nuser line\n");
  });

  it("write_file does not replace a file created while it waited", async () => {
    const file = path.join(dir, "new.txt");
    const c = approvingCtx(() => fs.writeFileSync(file, "made by the user"));
    const res = await executeTool({ id: "1", name: "write_file", input: { path: "new.txt", content: "from the agent" } }, c, []);
    expect(res.content).toBe(CHANGED_DURING_APPROVAL);
    expect(fs.readFileSync(file, "utf8")).toBe("made by the user");
  });

  it("still writes when nothing changed", async () => {
    const file = path.join(dir, "a.txt");
    fs.writeFileSync(file, "alpha\n");
    const c = approvingCtx(() => {});
    const res = await executeTool({ id: "1", name: "edit_file", input: { path: "a.txt", old_string: "alpha", new_string: "ALPHA" } }, c, []);
    expect(res.status).toBe("ok");
    expect(fs.readFileSync(file, "utf8")).toBe("ALPHA\n");
  });
});

describe("R5: search patterns run with a time limit", () => {
  it("stops a catastrophically backtracking pattern instead of hanging", async () => {
    fs.writeFileSync(path.join(dir, "a.txt"), "a".repeat(40) + "!\n");
    const t0 = Date.now();
    await expect(searchText(dir, "(a+)+$")).rejects.toBeInstanceOf(SearchTimeout);
    expect(Date.now() - t0).toBeLessThan(10_000);
  }, 20_000);

  it("finds matches across many files, in order, and honours the limit", async () => {
    for (let i = 0; i < 450; i++) fs.writeFileSync(path.join(dir, `f${String(i).padStart(3, "0")}.txt`), `x\nneedle ${i}\nNEEDLE again\n`);
    const all = await searchText(dir, "needle", { maxResults: 1000 });
    expect(all.truncated).toBe(false);
    expect(all.hits).toHaveLength(900);
    expect(all.hits.every((h) => h.line === 2 || h.line === 3)).toBe(true);
    const some = await searchText(dir, "needle", { maxResults: 250 });
    expect(some.truncated).toBe(true);
    expect(some.hits).toHaveLength(250);
    const exact = await searchText(dir, "needle 7$", { caseSensitive: true });
    expect(exact.hits.map((h) => h.path)).toEqual(["f007.txt"]);
    // Three searches over 450 files: on an antivirus-scanned Windows disk the file I/O alone
    // took ~3 s per pass (measured), well past vitest's 5 s default.
  }, 60_000);

  it("still rejects an invalid pattern with a readable message", async () => {
    await expect(searchText(dir, "(")).rejects.toThrow(/Invalid regular expression/);
  });
});

describe("R7: IPC sender check", () => {
  const mainFrame = { id: "main" };
  const webContents = { mainFrame };
  const win = { isDestroyed: () => false, webContents };

  it("accepts the main frame of KingAgent's window", () => {
    expect(isTrustedSender({ sender: webContents, senderFrame: mainFrame }, win)).toBe(true);
  });
  it("refuses a subframe, another window, a destroyed window or no window", () => {
    expect(isTrustedSender({ sender: webContents, senderFrame: { id: "iframe" } }, win)).toBe(false);
    expect(isTrustedSender({ sender: { mainFrame }, senderFrame: mainFrame }, win)).toBe(false);
    expect(isTrustedSender({ sender: webContents, senderFrame: null }, win)).toBe(false);
    expect(isTrustedSender({ sender: webContents, senderFrame: mainFrame }, { ...win, isDestroyed: () => true })).toBe(false);
    expect(isTrustedSender({ sender: webContents, senderFrame: mainFrame }, null)).toBe(false);
  });
});
