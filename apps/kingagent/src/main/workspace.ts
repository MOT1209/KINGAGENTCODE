import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { randomUUID } from "node:crypto";
import type { DirEntry, FileContent, ProjectSummary } from "../shared/types";
import { canonicalize, resolveInWorkspace, toWorkspaceRelative } from "./pathGuard";

export const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "out",
  "build",
  "release",
  ".next",
  ".turbo",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  ".gradle",
  ".idea",
  ".vs",
  "coverage",
]);

const MAX_READ_BYTES = 2 * 1024 * 1024;
const MANIFESTS = [
  "package.json",
  "tsconfig.json",
  "Cargo.toml",
  "go.mod",
  "pyproject.toml",
  "requirements.txt",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "CMakeLists.txt",
  "Makefile",
  "composer.json",
  "Gemfile",
  "project.godot",
  "pubspec.yaml",
  "Dockerfile",
  "AGENTS.md",
  "CLAUDE.md",
];

export async function listDir(root: string, rel: string): Promise<DirEntry[]> {
  const dir = resolveInWorkspace(root, rel || ".");
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => e.name !== ".git")
    .map((e) => ({
      name: e.name,
      path: toWorkspaceRelative(root, path.join(dir, e.name)),
      type: e.isDirectory() ? ("dir" as const) : ("file" as const),
    }))
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
}

export function looksBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

export async function readWorkspaceFile(root: string, rel: string): Promise<FileContent> {
  const file = resolveInWorkspace(root, rel);
  // Checked on the opened file, so it cannot be swapped between the check and the read.
  const handle = await fsp.open(file, "r").catch((err: NodeJS.ErrnoException) => {
    throw err.code === "EISDIR" ? new Error(`Not a file: ${rel}`) : err;
  });
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error(`Not a file: ${rel}`);
    const size = Math.min(stat.size, MAX_READ_BYTES);
    const buf = Buffer.alloc(size);
    await handle.read(buf, 0, size, 0);
    const binary = looksBinary(buf);
    return {
      path: toWorkspaceRelative(root, file),
      content: binary ? "" : buf.toString("utf8"),
      binary,
      // Checked on the whole read: a file cut at 2 MB may end inside a character.
      ...(!binary && stat.size <= MAX_READ_BYTES && nonUtf8Reason(buf) ? { notUtf8: true } : {}),
      truncated: stat.size > MAX_READ_BYTES,
      size: stat.size,
    };
  } finally {
    await handle.close();
  }
}

/**
 * Why a file's bytes are not plain UTF-8 text, or null when they are.
 * KingAgent reads and writes text as UTF-8; editing a UTF-16 or legacy code-page
 * file (e.g. Windows-1256 Arabic) that way would corrupt it silently.
 */
export function nonUtf8Reason(buf: Buffer): string | null {
  if (buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))) return "UTF-16";
  if (buf.includes(0)) return "binary or UTF-16";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return null;
  } catch {
    return "not valid UTF-8 (perhaps a legacy code page such as Windows-1256)";
  }
}

export class NonUtf8FileError extends Error {
  constructor(rel: string, reason: string) {
    super(
      `${rel} is ${reason}. KingAgent edits UTF-8 text files only, so it was not changed (rewriting it would corrupt it). ` +
        "Ask the user to convert it to UTF-8, or leave it unchanged.",
    );
    this.name = "NonUtf8FileError";
  }
}

/** Current text of a file for an edit, or null if it does not exist. Refuses files that are not UTF-8 text. */
export async function readTextForEdit(absPath: string, rel: string): Promise<string | null> {
  let buf: Buffer;
  try {
    buf = await fsp.readFile(absPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  const reason = nonUtf8Reason(buf);
  if (reason) throw new NonUtf8FileError(rel, reason);
  return buf.toString("utf8");
}

/** Current text of a file, or null if it does not exist. */
export async function readTextIfExists(absPath: string): Promise<string | null> {
  try {
    return await fsp.readFile(absPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export async function writeTextAtomic(absPath: string, content: string | Uint8Array): Promise<void> {
  await fsp.mkdir(path.dirname(absPath), { recursive: true });
  // A random part keeps two writes to the same file (e.g. two sessions) from sharing a temporary file.
  const tmp = `${absPath}.kingagent-${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
  // The rename replaces the file, so carry its permission bits over (e.g. an executable script stays executable).
  const mode = await fsp.stat(absPath).then(
    (s) => s.mode & 0o7777,
    () => null,
  );
  await fsp.writeFile(tmp, content, "utf8");
  try {
    if (mode !== null) await fsp.chmod(tmp, mode);
    await fsp.rename(tmp, absPath);
  } catch (err) {
    await fsp.rm(tmp, { force: true });
    throw err;
  }
}

/** Walk the workspace, skipping ignored directories, up to `limit` files. */
export async function* walkFiles(root: string, limit: number): AsyncGenerator<string> {
  const base = canonicalize(root);
  const stack = [base];
  let count = 0;
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!IGNORED_DIRS.has(e.name) && !e.isSymbolicLink()) stack.push(full);
      } else if (e.isFile()) {
        yield full;
        if (++count >= limit) return;
      }
    }
  }
}

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

/** Longest a search may spend matching one batch of files before it is stopped. */
export const SEARCH_BATCH_TIMEOUT_MS = 3_000;
const SEARCH_BATCH_FILES = 200;
const SEARCH_BATCH_CHARS = 4 * 1024 * 1024;

export class SearchTimeout extends Error {
  constructor() {
    super(
      "The search pattern took too long to match (it likely backtracks catastrophically, e.g. nested quantifiers like (a+)+). Simplify the pattern.",
    );
    this.name = "SearchTimeout";
  }
}

/**
 * Matcher that runs the user's or the model's regular expression in a separate
 * V8 context with a time limit. A pathological pattern on the main thread would
 * otherwise freeze the whole app; vm's timeout interrupts the regex engine.
 * Files are matched in batches because each timed call has a fixed cost.
 */
function createMatcher(pattern: string, flags: string) {
  const ctx = vm.createContext({ pattern, flags, files: [] as string[], limit: 0 });
  vm.runInContext(
    `var re = new RegExp(pattern, flags);
     function scan() {
       var out = [];
       for (var f = 0; f < files.length; f++) {
         var lines = files[f].split(/\\r?\\n/);
         for (var i = 0; i < lines.length; i++) {
           if (re.test(lines[i])) { out.push(f, i); if (out.length / 2 >= limit) return out; }
         }
       }
       return out;
     }`,
    ctx,
    { timeout: SEARCH_BATCH_TIMEOUT_MS },
  );
  return (files: string[], limit: number): Array<[number, number]> => {
    ctx.files = files;
    ctx.limit = limit;
    let flat: number[];
    try {
      flat = vm.runInContext("scan()", ctx, { timeout: SEARCH_BATCH_TIMEOUT_MS }) as number[];
    } catch (err) {
      if ((err as { code?: string }).code === "ERR_SCRIPT_EXECUTION_TIMEOUT") throw new SearchTimeout();
      throw err;
    } finally {
      ctx.files = [];
    }
    const pairs: Array<[number, number]> = [];
    for (let k = 0; k < flat.length; k += 2) pairs.push([flat[k]!, flat[k + 1]!]);
    return pairs;
  };
}

export async function searchText(
  root: string,
  pattern: string,
  opts: { glob?: string; maxResults?: number; caseSensitive?: boolean; skip?: (rel: string) => boolean } = {},
): Promise<{ hits: SearchHit[]; truncated: boolean }> {
  const flags = opts.caseSensitive ? "" : "i";
  try {
    new RegExp(pattern, flags);
  } catch (err) {
    throw new Error(`Invalid regular expression: ${(err as Error).message}`, { cause: err });
  }
  const match = createMatcher(pattern, flags);
  const globRe = opts.glob ? globToRegExp(opts.glob) : null;
  const max = Math.min(opts.maxResults ?? 200, 1000);
  const hits: SearchHit[] = [];
  let batch: { rel: string; text: string }[] = [];
  let batchChars = 0;

  /** Match the pending batch; true once `max` hits are collected. */
  const flush = (): boolean => {
    if (!batch.length) return false;
    const files = batch;
    batch = [];
    batchChars = 0;
    const pairs = match(
      files.map((f) => f.text),
      max - hits.length,
    );
    const lineCache = new Map<number, string[]>();
    for (const [f, i] of pairs) {
      let lines = lineCache.get(f);
      if (!lines) lineCache.set(f, (lines = files[f]!.text.split(/\r?\n/)));
      hits.push({ path: files[f]!.rel, line: i + 1, text: lines[i]!.slice(0, 300) });
    }
    return hits.length >= max;
  };

  for await (const file of walkFiles(root, 50_000)) {
    const rel = toWorkspaceRelative(root, file);
    if (globRe && !globRe.test(rel)) continue;
    if (opts.skip?.(rel)) continue;
    let buf: Buffer;
    try {
      const handle = await fsp.open(file, "r");
      try {
        if ((await handle.stat()).size > MAX_READ_BYTES) continue;
        buf = await handle.readFile();
      } finally {
        await handle.close();
      }
    } catch {
      continue;
    }
    if (looksBinary(buf)) continue;
    const text = buf.toString("utf8");
    batch.push({ rel, text });
    batchChars += text.length;
    if ((batch.length >= SEARCH_BATCH_FILES || batchChars >= SEARCH_BATCH_CHARS) && flush()) return { hits, truncated: true };
  }
  if (flush()) return { hits, truncated: true };
  return { hits, truncated: false };
}

/** Minimal glob: `*` within a segment, `**` across segments, `?` one char, `{a,b}` alternatives. */
export function globToRegExp(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          out += "(?:.*/)?";
        } else out += ".*";
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      if (end > i) {
        out += "(" + glob.slice(i + 1, end).split(",").map(escapeRe).join("|") + ")";
        i = end;
      } else out += "\\{";
    } else out += escapeRe(c);
  }
  // A glob without a slash matches the basename anywhere in the tree.
  return glob.includes("/") ? new RegExp(`^${out}$`, "i") : new RegExp(`(^|/)${out}$`, "i");
}

function escapeRe(s: string): string {
  return s.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

/** Files at the workspace root whose text tells agents how to work in the project, in the order they are read. */
export const INSTRUCTION_FILES = ["AGENTS.md", "KINGAGENT.md", "CLAUDE.md"] as const;
/** Most characters of project instructions put into the system prompt (all files together). */
export const INSTRUCTIONS_LIMIT = 16_000;

export interface ProjectInstructions {
  file: string;
  text: string;
  truncated: boolean;
}

/**
 * The project's own agent instructions (AGENTS.md, KINGAGENT.md, CLAUDE.md at the root).
 * Only regular UTF-8 files inside the workspace are read; the total is capped.
 */
export async function readProjectInstructions(root: string): Promise<ProjectInstructions[]> {
  const out: ProjectInstructions[] = [];
  let budget = INSTRUCTIONS_LIMIT;
  for (const name of INSTRUCTION_FILES) {
    if (budget <= 0) break;
    try {
      const abs = resolveInWorkspace(root, name); // a symlink that leaves the workspace is refused
      // Check and read through one open handle, so a file swapped in between is never read.
      const handle = await fsp.open(abs, "r");
      let buf: Buffer;
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > MAX_READ_BYTES) continue;
        buf = await handle.readFile();
      } finally {
        await handle.close();
      }
      if (nonUtf8Reason(buf)) continue;
      const text = buf.toString("utf8").replace(/^\uFEFF/, "").trim();
      if (!text) continue;
      const truncated = text.length > budget;
      out.push({ file: name, text: truncated ? text.slice(0, budget) : text, truncated });
      budget -= text.length;
    } catch {
      // missing, unreadable or outside the workspace: skip
    }
  }
  return out;
}

export async function summarizeProject(root: string): Promise<ProjectSummary> {
  const base = canonicalize(root);
  const counts = new Map<string, number>();
  let fileCount = 0;
  const LIMIT = 20_000;
  for await (const file of walkFiles(base, LIMIT)) {
    fileCount++;
    const ext = path.extname(file).toLowerCase() || "(none)";
    counts.set(ext, (counts.get(ext) ?? 0) + 1);
  }
  const manifests = MANIFESTS.filter((m) => fs.existsSync(path.join(base, m)));
  let readmeExcerpt = "";
  for (const name of ["README.md", "readme.md", "README", "README.txt"]) {
    const text = await readTextIfExists(path.join(base, name));
    if (text) {
      readmeExcerpt = text.slice(0, 1500);
      break;
    }
  }
  const isGitRepo = fs.existsSync(path.join(base, ".git"));
  let branch: string | null = null;
  if (isGitRepo) {
    const head = await readTextIfExists(path.join(base, ".git", "HEAD")).catch(() => null);
    const m = head?.match(/ref: refs\/heads\/(.+)/);
    branch = m ? m[1]!.trim() : head ? "(detached)" : null;
  }
  return {
    root: base,
    name: path.basename(base),
    fileCount,
    truncated: fileCount >= LIMIT,
    topExtensions: [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([ext, count]) => ({ ext, count })),
    manifests,
    readmeExcerpt,
    isGitRepo,
    branch,
  };
}
