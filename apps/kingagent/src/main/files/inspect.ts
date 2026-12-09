/**
 * Inspect a workspace file: type, size, dates, format metadata and what KingAgent can do
 * with it now. Reads at most HEAD_BYTES + TAIL_BYTES, or the whole file when it is small.
 */
import fsp from "node:fs/promises";
import { resolveInWorkspace, toWorkspaceRelative } from "../pathGuard";
import { detectFileType, type DetectedType } from "./detect";
import { HEAD_BYTES, SMALL_FILE_BYTES, TAIL_BYTES, handlerFor, type Capability, type CapabilityAction, type FileSample } from "./handlers";

export interface FileInspection {
  path: string;
  size: number;
  /** ISO-8601. */
  modified: string;
  type: DetectedType;
  handler: string;
  metadata: Record<string, unknown>;
  capabilities: Record<CapabilityAction, Capability>;
  limitations: string[];
}

export async function readSample(abs: string, size: number): Promise<FileSample> {
  const handle = await fsp.open(abs, "r");
  try {
    if (size <= SMALL_FILE_BYTES) {
      const full = Buffer.alloc(size);
      await handle.read(full, 0, size, 0);
      return { head: full.subarray(0, HEAD_BYTES), tail: full.subarray(Math.max(0, size - TAIL_BYTES)), size, full };
    }
    const head = Buffer.alloc(HEAD_BYTES);
    await handle.read(head, 0, HEAD_BYTES, 0);
    const tail = Buffer.alloc(TAIL_BYTES);
    await handle.read(tail, 0, TAIL_BYTES, size - TAIL_BYTES);
    return { head, tail, size };
  } finally {
    await handle.close();
  }
}

export async function inspectFile(root: string, rel: string): Promise<FileInspection> {
  const abs = resolveInWorkspace(root, rel);
  const stat = await fsp.stat(abs);
  if (!stat.isFile()) throw new Error(`Not a file: ${rel}`);
  const sample = await readSample(abs, stat.size);
  const type = detectFileType(sample.head, abs);
  const handler = handlerFor(type);
  let metadata: Record<string, unknown>;
  try {
    metadata = handler.inspect?.(sample, type) ?? {};
  } catch (e) {
    metadata = { error: `metadata could not be read: ${(e as Error).message}` };
  }
  return {
    path: toWorkspaceRelative(root, abs),
    size: stat.size,
    modified: stat.mtime.toISOString(),
    type,
    handler: handler.id,
    metadata,
    capabilities: handler.capabilities,
    limitations: handler.limitations,
  };
}
