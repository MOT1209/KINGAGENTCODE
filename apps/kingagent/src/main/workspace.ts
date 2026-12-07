import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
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
  const stat = await fsp.stat(file);
  if (!stat.isFile()) throw new Error(`Not a file: ${rel}`);
  const handle = await fsp.open(file, "r");
  try {
    const size = Math.min(stat.size, MAX_READ_BYTES);
    const buf = Buffer.alloc(size);
    await handle.read(buf, 0, size, 0);
    const binary = looksBinary(buf);
    return {
      path: toWorkspaceRelative(root, file),
      content: binary ? "" : buf.toString("utf8"),
      binary,
      truncated: stat.size > MAX_READ_BYTES,
      size: stat.size,
    };
  } finally {
    await handle.close();
  }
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

export async function writeTextAtomic(absPath: string, content: string): Promise<void> {
  await fsp.mkdir(path.dirname(absPath), { recursive: true });
  const tmp = `${absPath}.kingagent-${process.pid}.tmp`;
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

export async function searchText(
  root: string,
  pattern: string,
  opts: { glob?: string; maxResults?: number; caseSensitive?: boolean } = {},
): Promise<{ hits: SearchHit[]; truncated: boolean }> {
  let re: RegExp;
  try {
    re = new RegExp(pattern, opts.caseSensitive ? "" : "i");
  } catch (err) {
    throw new Error(`Invalid regular expression: ${(err as Error).message}`);
  }
  const globRe = opts.glob ? globToRegExp(opts.glob) : null;
  const max = Math.min(opts.maxResults ?? 200, 1000);
  const hits: SearchHit[] = [];
  for await (const file of walkFiles(root, 50_000)) {
    const rel = toWorkspaceRelative(root, file);
    if (globRe && !globRe.test(rel)) continue;
    let buf: Buffer;
    try {
      const stat = await fsp.stat(file);
      if (stat.size > MAX_READ_BYTES) continue;
      buf = await fsp.readFile(file);
    } catch {
      continue;
    }
    if (looksBinary(buf)) continue;
    const lines = buf.toString("utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i]!)) {
        hits.push({ path: rel, line: i + 1, text: lines[i]!.slice(0, 300) });
        if (hits.length >= max) return { hits, truncated: true };
      }
    }
  }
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
