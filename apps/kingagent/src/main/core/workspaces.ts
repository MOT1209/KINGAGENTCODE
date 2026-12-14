/**
 * Generalized workspaces (Phase 1) built on the existing PathGuard. Workspace
 * access is separate from task classification: a domain never widens roots.
 */
import path from "node:path";
import { canonicalize, isInside, resolveInWorkspace, WorkspaceViolation } from "../pathGuard";
import type { WorkspaceType } from "../../shared/task";

export interface WorkspaceRoot { type: WorkspaceType; root: string; }

const SENSITIVE_SEGMENTS = [".ssh", ".aws", ".gnupg", "appdata", "windows", "system32"];

export function assertNotSensitive(root: string): void {
  const parts = canonicalize(root).split(/[\\/]/).map((p) => p.toLowerCase());
  // The OS temp directory lives under AppData\Local\Temp on Windows; a
  // workspace inside Temp is not access to application data, so allow that
  // exact subpath while still refusing every other AppData location.
  const isTempPath = parts.some((p, i) => p === "appdata" && parts[i + 1] === "local" && parts[i + 2] === "temp");
  const hit = parts.find((p) => SENSITIVE_SEGMENTS.includes(p) && !(p === "appdata" && isTempPath));
  if (hit) throw new WorkspaceViolation(`Refusing sensitive workspace root (contains "${hit}"): ${root}`);
}

export class WorkspaceManager {
  private readonly roots: WorkspaceRoot[];
  constructor(roots: WorkspaceRoot[]) {
    for (const r of roots) assertNotSensitive(r.root);
    this.roots = roots.map((r) => ({ type: r.type, root: canonicalize(r.root) }));
  }
  list(): WorkspaceRoot[] { return [...this.roots]; }
  rootFor(type: WorkspaceType): string | undefined { return this.roots.find((r) => r.type === type)?.root; }
  /** Resolve inside the root of the given type; clear error outside it. */
  resolve(type: WorkspaceType, requested: string): string {
    const root = this.rootFor(type);
    if (!root) throw new WorkspaceViolation(`No ${type} workspace is configured.`);
    return resolveInWorkspace(root, requested);
  }
  /** Which configured workspace (if any) contains an absolute path, symlink-safe. */
  containing(absPath: string): WorkspaceRoot | undefined {
    const target = canonicalize(absPath);
    return this.roots.find((r) => isInside(r.root, target));
  }
}
