/** Safe document editing lifecycle (Phase 3): working copy isolation,
 * preview/change summary, approval before promotion, atomic promotion with
 * backup and rollback. Originals are never silently overwritten and paths
 * outside the authorized workspace root are refused via PathGuard. */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { assertWritable, resolveInWorkspace } from "../pathGuard";
import { MAX_DOCUMENT_BYTES, type ChangeSummary, type DocumentFormat, type DocumentModel, type EditState } from "../../shared/documents";
import { createDocument, validateDocument } from "./writers";
import { flagInjection } from "../research/extract";

export class DocumentEditSession {
  state: EditState = "working";
  readonly originalPath: string;
  readonly workingPath: string;
  private backupPath: string | null = null;
  private summary: ChangeSummary | null = null;
  constructor(root: string, originalRel: string, readonly format: DocumentFormat) {
    this.originalPath = resolveInWorkspace(root, originalRel);
    assertWritable(root, this.originalPath);
    const dir = path.join(root, ".kingagent-documents", randomUUID());
    this.workingPath = path.join(dir, path.basename(this.originalPath));
  }
  private readText(data: Uint8Array): Promise<string> {
    return validateDocument(this.format, data).then((v) => v.extractedText);
  }
  /** Write modified model to the isolated working copy only. */
  async applyModel(model: DocumentModel): Promise<ChangeSummary> {
    if (this.state !== "working" && this.state !== "preview")
      throw new Error(`Cannot apply changes in state ${this.state}.`);
    const { data, warnings } = createDocument(this.format, model);
    if (data.byteLength > MAX_DOCUMENT_BYTES) throw new Error("Generated document exceeds size limit.");
    const validation = await validateDocument(this.format, data);
    if (!validation.ok) throw new Error(`Modified document failed validation: ${validation.warnings.join(" ")}`);
    fs.mkdirSync(path.dirname(this.workingPath), { recursive: true });
    fs.writeFileSync(this.workingPath, data);
    const before = fs.existsSync(this.originalPath)
      ? (await this.readText(fs.readFileSync(this.originalPath))).split("\n") : [];
    const after = validation.extractedText.split("\n");
    const beforeSet = new Set(before), afterSet = new Set(after);
    const injection = flagInjection(validation.extractedText);
    this.summary = {
      originalPath: this.originalPath, workingPath: this.workingPath, format: this.format,
      addedLines: after.filter((l) => l.trim() && !beforeSet.has(l)),
      removedLines: before.filter((l) => l.trim() && !afterSet.has(l)),
      warnings: [...warnings, ...validation.warnings,
        ...(injection.length ? [`Document contains instruction-like text (treated as data, never obeyed): ${injection.length} line(s).`] : [])],
    };
    this.state = "preview";
    return this.summary;
  }
  preview(): ChangeSummary {
    if (!this.summary) throw new Error("No preview yet; apply changes first.");
    return this.summary;
  }
  /** Promote only after explicit approval. Atomic rename where possible;
   * original is backed up first so rollback can restore it. */
  approveAndPromote(approved: boolean): string {
    if (!approved) { this.state = "rejected"; this.cleanup(); return this.originalPath; }
    if (this.state !== "preview") throw new Error(`Cannot promote in state ${this.state}.`);
    this.state = "approved";
    fs.mkdirSync(path.dirname(this.originalPath), { recursive: true });
    if (fs.existsSync(this.originalPath)) {
      this.backupPath = `${this.originalPath}.kingagent-backup-${Date.now()}`;
      fs.copyFileSync(this.originalPath, this.backupPath);
    }
    const tmp = `${this.originalPath}.kingagent-tmp-${randomUUID()}`;
    try {
      fs.copyFileSync(this.workingPath, tmp);
      fs.renameSync(tmp, this.originalPath);
    } catch (e) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
      if (this.backupPath && fs.existsSync(this.backupPath))
        fs.copyFileSync(this.backupPath, this.originalPath);
      throw e;
    }
    this.state = "promoted";
    this.cleanup();
    return this.originalPath;
  }
  rollback(): void {
    if (this.backupPath && fs.existsSync(this.backupPath)) {
      fs.copyFileSync(this.backupPath, this.originalPath);
      fs.rmSync(this.backupPath, { force: true });
      this.backupPath = null;
    }
    this.state = "rolled_back";
    this.cleanup();
  }
  cleanup(): void {
    try { fs.rmSync(path.dirname(this.workingPath), { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

/** Pick a non-colliding destination name (never overwrite silently). */
export function collisionSafeName(root: string, rel: string): string {
  const target = resolveInWorkspace(root, rel);
  if (!fs.existsSync(target)) return rel;
  const ext = path.extname(rel), base = rel.slice(0, rel.length - ext.length);
  for (let i = 2; ; i++) if (!fs.existsSync(resolveInWorkspace(root, `${base} (${i})${ext}`))) return `${base} (${i})${ext}`;
}
