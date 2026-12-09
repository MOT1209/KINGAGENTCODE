/**
 * Bounded ZIP access over fflate (Gate 4O). Used for archives and for the ZIP container of
 * DOCX/XLSX/PPTX/ODF. Nothing is ever written to disk here.
 *
 * Decompression-bomb guards: an entry is inflated only when its declared size is within
 * the per-entry limit and the running total stays within the total limit. fflate inflates
 * into a buffer of exactly the declared size, so an entry that lies about its size is cut
 * off there instead of growing in memory.
 */
import { unzipSync } from "fflate";

export interface ZipEntry {
  name: string;
  /** Declared uncompressed size. */
  size: number;
  compressedSize: number;
  /** 0 = stored, 8 = deflate; anything else cannot be read. */
  method: number;
  directory: boolean;
  modified: string;
  /** Why extracting this entry could be unsafe (path traversal, absolute path …), when it could. */
  unsafePath?: string;
}

export const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
/** A compression ratio above this is reported. Ordinary files rarely exceed ~20:1; one deflate layer tops out near 1032:1, so bombs sit between. */
export const SUSPICIOUS_RATIO = 200;

export class ZipLimitError extends Error {}

/** Why a ZIP entry name would escape an extraction folder, or undefined. */
export function unsafeEntryPath(name: string): string | undefined {
  if (name.includes("\0")) return "contains a NUL character";
  const n = name.replace(/\\/g, "/");
  if (n.startsWith("/")) return "absolute path";
  if (/^[a-zA-Z]:/.test(n)) return "drive-letter path";
  if (n.split("/").includes("..")) return "path traversal (..)";
  if (name.includes("\\")) return "backslash in name (may be treated as a folder separator on Windows)";
  return undefined;
}

/** List entries from the central directory without inflating anything. */
export function listZip(data: Uint8Array): ZipEntry[] {
  const entries: ZipEntry[] = [];
  unzipSync(data, {
    filter(f) {
      const directory = f.name.endsWith("/");
      const unsafe = unsafeEntryPath(f.name);
      entries.push({
        name: f.name,
        size: f.originalSize,
        compressedSize: f.size,
        method: f.compression,
        directory,
        modified: f.mtime instanceof Date && !Number.isNaN(f.mtime.getTime()) ? f.mtime.toISOString() : "",
        ...(unsafe ? { unsafePath: unsafe } : {}),
      });
      return false;
    },
  });
  return entries;
}

/**
 * Inflate the named entries (exact names). Missing names are simply absent from the result.
 * Throws ZipLimitError before inflating when a declared size breaks a limit.
 */
export function readZipEntries(data: Uint8Array, names: Iterable<string>, limits = { entry: MAX_ENTRY_BYTES, total: MAX_TOTAL_BYTES }): Map<string, Uint8Array> {
  const wanted = new Set(names);
  let total = 0;
  const files = unzipSync(data, {
    filter(f) {
      if (!wanted.has(f.name)) return false;
      if (f.compression !== 0 && f.compression !== 8) throw new ZipLimitError(`${f.name} uses compression method ${f.compression}, which KingAgent cannot read.`);
      if (f.originalSize > limits.entry) throw new ZipLimitError(`${f.name} is ${f.originalSize} bytes uncompressed; the limit is ${limits.entry}.`);
      total += f.originalSize;
      if (total > limits.total) throw new ZipLimitError(`The selected entries exceed ${limits.total} bytes uncompressed.`);
      return true;
    },
  });
  return new Map(Object.entries(files));
}

const decoder = new TextDecoder("utf-8");

/** Read entries as UTF-8 text. */
export function readZipText(data: Uint8Array, names: Iterable<string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of readZipEntries(data, names)) out.set(k, decoder.decode(v));
  return out;
}

/** Resolve a relationship target against the folder of the part that references it. */
export function resolvePart(fromPart: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const base = fromPart.includes("/") ? fromPart.slice(0, fromPart.lastIndexOf("/") + 1) : "";
  const parts: string[] = [];
  for (const seg of (base + target).split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== "." && seg !== "") parts.push(seg);
  }
  return parts.join("/");
}

/** The rels part that belongs to a part, e.g. word/document.xml → word/_rels/document.xml.rels. */
export function relsPathOf(part: string): string {
  const i = part.lastIndexOf("/");
  return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`;
}
