import { execFile } from "node:child_process";
import { createTwoFilesPatch } from "diff";
import type { GitCommit, GitStatus } from "../shared/types";
import { resolveInWorkspace, toWorkspaceRelative } from "./pathGuard";
import { readTextIfExists } from "./workspace";

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function runGit(cwd: string, args: string[], timeoutMs = 30_000): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-c", "core.quotepath=off", "-c", "color.ui=never", ...args],
      { cwd, windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: timeoutMs },
      (err, stdout, stderr) => {
        const rawCode = (err as { code?: unknown } | null)?.code;
        const code = err ? (typeof rawCode === "number" ? rawCode : 1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr || (err && !stderr ? err.message : "")) });
      },
    );
  });
}

export function parseStatus(output: string): Omit<GitStatus, "isRepo"> {
  const lines = output.split(/\r?\n/).filter(Boolean);
  let branch: string | null = null;
  let ahead = 0;
  let behind = 0;
  const files: GitStatus["files"] = [];
  for (const line of lines) {
    if (line.startsWith("## ")) {
      const head = line.slice(3).replace(/^No commits yet on /, "");
      branch = head.split(/\.\.\.|\s/)[0] || null;
      ahead = Number(head.match(/ahead (\d+)/)?.[1] ?? 0);
      behind = Number(head.match(/behind (\d+)/)?.[1] ?? 0);
      continue;
    }
    const index = line[0] ?? " ";
    const worktree = line[1] ?? " ";
    let file = line.slice(3);
    const arrow = file.indexOf(" -> ");
    if (arrow >= 0) file = file.slice(arrow + 4);
    files.push({ path: file.replace(/^"|"$/g, ""), index, worktree });
  }
  return { branch, ahead, behind, files };
}

export async function gitStatus(root: string): Promise<GitStatus> {
  const res = await runGit(root, ["status", "--porcelain=v1", "-b", "--untracked-files=all"]);
  if (res.code !== 0) return { isRepo: false, branch: null, ahead: 0, behind: 0, files: [] };
  return { isRepo: true, ...parseStatus(res.stdout) };
}

/** Diff of the working tree against HEAD (staged + unstaged), including untracked files. */
export async function gitDiff(root: string, rel?: string): Promise<string> {
  const target = rel ? resolveInWorkspace(root, rel) : undefined;
  let res = await runGit(root, target ? ["diff", "HEAD", "--no-ext-diff", "--", target] : ["diff", "HEAD", "--no-ext-diff"]);
  if (res.code !== 0) {
    // Repository without commits yet: fall back to the plain worktree diff.
    res = await runGit(root, target ? ["diff", "--", target] : ["diff"]);
  }
  let out = res.stdout;
  const status = await gitStatus(root);
  const relNorm = target ? toWorkspaceRelative(root, target) : undefined;
  const untracked = status.files.filter((f) => f.index === "?" && (!relNorm || f.path === relNorm));
  for (const f of untracked.slice(0, 50)) {
    const text = await readTextIfExists(resolveInWorkspace(root, f.path)).catch(() => null);
    if (text === null || text.includes("\u0000")) continue;
    out += createTwoFilesPatch("/dev/null", `b/${f.path}`, "", text, "", "", { context: 3 });
  }
  return out;
}

export async function gitLog(root: string, count = 30): Promise<GitCommit[]> {
  const res = await runGit(root, ["log", `-n${count}`, "--date=iso-strict", "--pretty=format:%H%x1f%an%x1f%ad%x1f%s"]);
  if (res.code !== 0) return [];
  return res.stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [hash, author, date, subject] = line.split("\x1f");
      return { hash: hash ?? "", author: author ?? "", date: date ?? "", subject: subject ?? "" };
    });
}

/** Restore a file to its HEAD version (or delete it if untracked). Caller must get approval first. */
export async function gitDiscard(root: string, rel: string): Promise<GitResult> {
  const abs = resolveInWorkspace(root, rel);
  const status = await gitStatus(root);
  const entry = status.files.find((f) => f.path === toWorkspaceRelative(root, abs));
  if (entry?.index === "?") return runGit(root, ["clean", "-f", "--", abs]);
  return runGit(root, ["checkout", "HEAD", "--", abs]);
}

/** Stage everything and commit. Never pushes. Caller must get approval first. */
export async function gitCommitAll(root: string, message: string): Promise<GitResult> {
  const add = await runGit(root, ["add", "-A"]);
  if (add.code !== 0) return add;
  return runGit(root, ["commit", "-m", message]);
}
