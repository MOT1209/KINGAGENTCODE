import fs from "node:fs";
import path from "node:path";

export class WorkspaceViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceViolation";
  }
}

/**
 * Canonicalize the deepest existing ancestor of `p` (resolving symlinks and
 * junctions) and re-append the not-yet-existing tail. A path that does not
 * exist yet (a file the agent is about to create) is still checked against
 * where it would really land.
 */
export function canonicalize(p: string): string {
  const tail: string[] = [];
  let current = path.resolve(p);
  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(p);
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

export function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  if (rel === "") return true;
  if (path.isAbsolute(rel)) return false; // different drive on Windows
  return rel !== ".." && !rel.startsWith(".." + path.sep);
}

/** Resolve a model- or user-supplied path and refuse anything outside `root`. */
export function resolveInWorkspace(root: string, requested: string): string {
  if (typeof requested !== "string" || requested.trim() === "") {
    throw new WorkspaceViolation("A path is required.");
  }
  const realRoot = canonicalize(root);
  const target = canonicalize(path.resolve(realRoot, requested));
  if (!isInside(realRoot, target)) {
    throw new WorkspaceViolation(`Path is outside the workspace: ${requested}`);
  }
  return target;
}

/** Writes into git internals (including nested repositories and submodules) are never allowed through agent tools. */
export function assertWritable(root: string, target: string): void {
  const rel = path.relative(canonicalize(root), target).split(path.sep);
  if (rel.some((part) => part.toLowerCase() === ".git")) {
    throw new WorkspaceViolation("Writing inside .git is not allowed.");
  }
}

export function toWorkspaceRelative(root: string, target: string): string {
  return path.relative(canonicalize(root), target).split(path.sep).join("/") || ".";
}
