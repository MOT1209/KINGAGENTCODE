import { execFile } from "node:child_process";
import { gitExecutable } from "./exeResolve";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTwoFilesPatch } from "diff";
import type { GitCommit, GitStatus, RemoteInfo } from "../shared/types";
import { resolveInWorkspace, toWorkspaceRelative } from "./pathGuard";
import { readTextIfExists } from "./workspace";

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * A hooks folder that never exists. Pointing `core.hooksPath` at it switches off
 * every hook (`.git/hooks/*` or the repository's own `core.hooksPath`) for a git call.
 */
export const NO_HOOKS_DIR = path.join(os.tmpdir(), "kingagent-no-hooks-7f3c1e");

/**
 * Options that stop a repository's own config from starting programs during
 * KingAgent's git calls. Command-line `-c` values override the repository's config.
 * - `core.fsmonitor` names a command that git runs on every `status`/`diff`;
 * - `log.showSignature` makes `git log` run `gpg.program` (which the repository can set);
 * - hooks (e.g. `post-checkout` on discard) are off unless a call asks for them (commit, after the user agreed).
 * A folder from an archive or another person can carry any of these.
 */
const SAFE_GIT_CONFIG = ["-c", "core.fsmonitor=false", "-c", "log.showSignature=false", "-c", "core.quotepath=off", "-c", "color.ui=never"];

export interface RunGitOptions {
  timeoutMs?: number;
  /** Extra environment (merged over the app's). */
  env?: NodeJS.ProcessEnv;
  /** Let the repository's hooks run (only for a commit the user confirmed). Default: off. */
  hooks?: boolean;
}

export function runGit(cwd: string, args: string[], opts: RunGitOptions | number = {}): Promise<GitResult> {
  const { timeoutMs = 30_000, hooks = false, env } = typeof opts === "number" ? { timeoutMs: opts } : opts;
  const hookArgs = hooks ? [] : ["-c", `core.hooksPath=${NO_HOOKS_DIR}`];
  return new Promise((resolve) => {
    execFile(
      // Resolved through PATH only: a git.exe inside the project must never run (see exeResolve.ts).
      gitExecutable(),
      [...SAFE_GIT_CONFIG, ...hookArgs, ...args],
      { cwd, windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: timeoutMs, ...(env ? { env: { ...process.env, ...env } } : {}) },
      (err, stdout, stderr) => {
        const rawCode = (err as { code?: unknown } | null)?.code;
        const code = err ? (typeof rawCode === "number" ? rawCode : 1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr || (err && !stderr ? err.message : "")) });
      },
    );
  });
}

/**
 * Repository-local config keys that make git start a program: clean/smudge filters,
 * textconv and external diff drivers while it reads the working tree, and the
 * signing program (`gpg.program`, `gpg.<format>.program`) when a commit is signed.
 * They cannot be switched off with `-c` without knowing their names, so a
 * repository that sets any of them is refused instead.
 */
const RISKY_LOCAL_KEY = /^(?:filter\..+\.(?:clean|smudge|process)|diff\..+\.(?:textconv|command)|gpg\.program|gpg\.[^.]+\.program)$/i;

export class UnsafeRepositoryConfig extends Error {
  constructor(readonly keys: string[]) {
    super(
      `This repository's .git/config sets ${keys.join(", ")}, which would make git run a program. ` +
        "KingAgent does not run git in it. Remove these settings if you trust them, or use the terminal.",
    );
    this.name = "UnsafeRepositoryConfig";
  }
}

/** Names of risky keys in the repository's own config (includes followed). Reading config runs nothing. */
export async function riskyRepoConfig(root: string): Promise<string[]> {
  const keys: string[] = [];
  // --local is the shared .git/config; --worktree adds a linked worktree's own config.worktree
  // (when extensions.worktreeConfig is on; otherwise it reads the same file again).
  for (const scope of ["--local", "--worktree"]) {
    const res = await runGit(root, ["config", scope, "--includes", "--list", "-z"]);
    if (res.code !== 0) continue; // not a repository, or no such config
    for (const entry of res.stdout.split("\0")) if (entry) keys.push(entry.split("\n", 1)[0]!);
  }
  return [...new Set(keys.filter((k) => RISKY_LOCAL_KEY.test(k)))];
}

async function assertSafeRepo(root: string): Promise<void> {
  const keys = await riskyRepoConfig(root);
  if (keys.length) throw new UnsafeRepositoryConfig(keys);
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
  await assertSafeRepo(root);
  const res = await runGit(root, ["status", "--porcelain=v1", "-b", "--untracked-files=all"]);
  if (res.code !== 0) return { isRepo: false, branch: null, ahead: 0, behind: 0, files: [] };
  return { isRepo: true, ...parseStatus(res.stdout) };
}

/** Diff of the working tree against HEAD (staged + unstaged), including untracked files. */
export async function gitDiff(root: string, rel?: string): Promise<string> {
  const target = rel ? resolveInWorkspace(root, rel) : undefined;
  await assertSafeRepo(root);
  const noDrivers = ["--no-ext-diff", "--no-textconv"];
  let res = await runGit(root, ["diff", "HEAD", ...noDrivers, ...(target ? ["--", target] : [])]);
  if (res.code !== 0) {
    // Repository without commits yet: fall back to the plain worktree diff.
    res = await runGit(root, ["diff", ...noDrivers, ...(target ? ["--", target] : [])]);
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

/** Hooks that `git commit` runs. */
const COMMIT_HOOKS = ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit"] as const;

/**
 * Commit hooks the repository would run (from `.git/hooks` or its `core.hooksPath`).
 * Hooks are programs that come with the repository, so the user is asked before they run.
 */
export async function commitHooks(root: string): Promise<string[]> {
  // Ask git with hooks enabled, so it reports the repository's real hooks folder (relative to `root`).
  const res = await runGit(root, ["rev-parse", "--git-path", "hooks"], { hooks: true });
  if (res.code !== 0) return [];
  const dir = path.resolve(root, res.stdout.trim());
  return COMMIT_HOOKS.filter((name) => {
    try {
      return fs.statSync(path.join(dir, name)).isFile();
    } catch {
      return false;
    }
  });
}

/**
 * Stage everything and commit. Never pushes. Caller must get approval first.
 * The repository's commit hooks run only with `runHooks` (the user agreed to them).
 */
export async function gitCommitAll(root: string, message: string, opts: { runHooks?: boolean } = {}): Promise<GitResult> {
  await assertSafeRepo(root);
  const add = await runGit(root, ["add", "-A"]);
  if (add.code !== 0) return add;
  return runGit(root, ["commit", "-m", message], { hooks: opts.runHooks === true });
}

/* ---------- branches, push, pull requests ---------- */

export type { RemoteInfo };

/** A branch name git accepts (checked by git itself, never passed as an option). */
export async function validBranchName(root: string, name: string): Promise<boolean> {
  if (!name || name.length > 200 || name.startsWith("-")) return false;
  const r = await runGit(root, ["check-ref-format", "--branch", name]);
  return r.code === 0;
}

/** Creates a branch from HEAD and switches to it; uncommitted changes come along. */
export async function gitCreateBranch(root: string, name: string): Promise<GitResult> {
  await assertSafeRepo(root);
  if (!(await validBranchName(root, name))) return { code: 1, stdout: "", stderr: `"${name}" is not a valid branch name.` };
  return runGit(root, ["switch", "-c", name, "--"]);
}

/**
 * Pushes the current branch to `origin` and sets it as upstream. Never asks for a password
 * on a terminal (GIT_TERMINAL_PROMPT=0): the user's credential helper or SSH agent is used.
 * Pre-push hooks stay off, like every git command KingAgent runs on its own.
 */
export async function gitPush(root: string): Promise<GitResult> {
  await assertSafeRepo(root);
  const branch = (await runGit(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim();
  if (!branch) return { code: 1, stdout: "", stderr: "Not on a branch (detached HEAD)." };
  return runGit(root, ["push", "--porcelain", "-u", "origin", `HEAD:refs/heads/${branch}`], {
    timeoutMs: 120_000,
    env: { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
  });
}


/** owner/repo page of a GitHub or GitLab remote (https, ssh or scp-like), or null. */
export function remoteWebUrl(remote: string): { host: "github" | "gitlab"; url: string } | null {
  const r = remote.trim();
  const m =
    /^https:\/\/(?:[^@/]+@)?(github\.com|gitlab\.com)\/([\w.-]+(?:\/[\w.-]+)+?)(?:\.git)?\/?$/i.exec(r) ??
    /^(?:ssh:\/\/)?git@(github\.com|gitlab\.com)[:/]([\w.-]+(?:\/[\w.-]+)+?)(?:\.git)?\/?$/i.exec(r);
  if (!m) return null;
  const host = m[1]!.toLowerCase() === "github.com" ? "github" : "gitlab";
  const path = m[2]!.replace(/\.git$/i, "");
  if (host === "github" && path.split("/").length !== 2) return null;
  if (path.split("/").some((p) => p === "." || p === "..")) return null;
  return { host, url: `https://${m[1]!.toLowerCase()}/${path}` };
}

export function pullRequestUrl(web: { host: "github" | "gitlab"; url: string }, branch: string): string {
  const b = encodeURIComponent(branch);
  return web.host === "github" ? `${web.url}/compare/${b}?expand=1` : `${web.url}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${b}`;
}

export async function gitRemoteInfo(root: string): Promise<RemoteInfo> {
  await assertSafeRepo(root);
  const branch = (await runGit(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim() || null;
  const url = await runGit(root, ["remote", "get-url", "origin"]);
  const web = url.code === 0 ? remoteWebUrl(url.stdout) : null;
  return { host: web?.host ?? null, webUrl: web?.url ?? null, prUrl: web && branch ? pullRequestUrl(web, branch) : null, branch };
}
