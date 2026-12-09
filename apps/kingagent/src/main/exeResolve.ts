// Find programs without looking in the project folder.
//
// On Windows, Node (libuv) looks for a program named without a path in the child's
// working directory before PATH, and so do `which`/`cross-spawn` and cmd.exe. KingAgent
// starts git, PowerShell, MCP servers and CLI agents with the open project as working
// directory, so a `git.exe`, `powershell.exe` or `npx.cmd` committed to a repository
// would run instead of the real program, just by opening the project.
//
// Everything here resolves names through PATH only (never the current or project
// directory, never relative PATH entries) and returns an absolute path, and takes
// Windows' own tools from the system folder.
import fs from "node:fs";
import path from "node:path";

export interface ResolveOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  // Windows environment names are case-insensitive (Path, PATH, PathExt …).
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key ? env[key] : undefined;
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isExecutable(p: string): boolean {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return isFile(p);
  } catch {
    return false;
  }
}

/** True when `command` names a location (has a directory part) instead of a bare program name. */
export function hasPathPart(command: string): boolean {
  return /[\\/]/.test(command);
}

/**
 * Absolute path of `name` found in PATH, or null. Empty, "." and relative PATH entries are
 * skipped, so the current and project directories are never searched. On Windows the
 * PATHEXT extensions are tried (a name that already ends in one is also tried as is).
 */
export function resolveOnPath(name: string, opts: ResolveOptions = {}): string | null {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  if (!name || hasPathPart(name)) return null;
  const win = platform === "win32";
  const dirs = (envValue(env, "PATH") ?? "")
    .split(win ? ";" : ":")
    .map((d) => d.trim().replace(/^"(.*)"$/, "$1"))
    .filter((d) => d && path.isAbsolute(d));
  if (!win) {
    for (const dir of dirs) {
      const candidate = path.join(dir, name);
      if (isExecutable(candidate)) return candidate;
    }
    return null;
  }
  const exts = (envValue(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => /^\.[a-z0-9]+$/.test(e));
  const hasExt = exts.includes(path.extname(name).toLowerCase());
  const names = hasExt ? [name] : exts.map((e) => name + e);
  for (const dir of dirs) {
    for (const n of names) {
      const candidate = path.join(dir, n);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * The program to start for `command`: an absolute or explicitly located path is kept as
 * given (the user chose that file); a bare name is resolved through PATH. On platforms other
 * than Windows the name is returned unchanged, because the OS never searches the working
 * directory there unless PATH says so. Returns null when a bare name is not on PATH.
 */
export function safeCommand(command: string, opts: ResolveOptions = {}): string | null {
  const platform = opts.platform ?? process.platform;
  if (platform !== "win32") return command;
  if (hasPathPart(command)) return command;
  return resolveOnPath(command, opts);
}

/** The Windows system folder (C:\Windows\System32), from SystemRoot. */
export function system32(env: NodeJS.ProcessEnv = process.env): string {
  const root = envValue(env, "SystemRoot") ?? envValue(env, "windir");
  return path.win32.join(root && path.win32.isAbsolute(root) ? root : "C:\\Windows", "System32");
}

/** Windows PowerShell 5.1, always from the system folder. */
export function windowsPowerShell(env: NodeJS.ProcessEnv = process.env): string {
  return path.win32.join(system32(env), "WindowsPowerShell", "v1.0", "powershell.exe");
}

/** taskkill.exe from the system folder. */
export function taskkillPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.win32.join(system32(env), "taskkill.exe");
}

const cache = new Map<string, string>();

/** git, resolved once per PATH. Falls back to the bare name only off Windows. */
export function gitExecutable(opts: ResolveOptions = {}): string {
  const platform = opts.platform ?? process.platform;
  if (platform !== "win32") return "git";
  const env = opts.env ?? process.env;
  const key = `git\0${envValue(env, "PATH") ?? ""}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const found = resolveOnPath("git", { platform, env });
  // Not installed: a path that cannot exist, so the call fails with "not found" instead of
  // falling back to a search that includes the project folder.
  const result = found ?? path.win32.join(system32(env), "kingagent-git-not-found", "git.exe");
  if (found) cache.set(key, found);
  return result;
}
