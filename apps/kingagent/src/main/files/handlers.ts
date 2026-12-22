/**
 * Format handlers (Gate 4O, Universal File Intelligence).
 *
 * A handler declares, for the formats it owns, what KingAgent can do with them *today*
 * (read, visual preview, edit, convert, validate) and what it cannot, and may extract
 * metadata from a bounded sample of the file. Declarations are statements of fact about
 * this build: a capability is "available" only when a tool actually implements it.
 * New formats are added by registering a handler; nothing else needs to change.
 */
import type { DetectedType } from "./detect";

export type CapabilityAction = "read" | "visualPreview" | "edit" | "convert" | "validate";
export interface Capability {
  status: "available" | "unavailable";
  note: string;
}

/** Bounded view of a file: never the whole file unless it is small. */
export interface FileSample {
  head: Buffer;
  tail: Buffer;
  size: number;
  /** The whole file, only when it is at most SMALL_FILE_BYTES. */
  full?: Buffer;
}

export const HEAD_BYTES = 64 * 1024;
export const TAIL_BYTES = 64 * 1024;
export const SMALL_FILE_BYTES = 2 * 1024 * 1024;

export interface FileHandler {
  id: string;
  /** Formats (DetectedType.format) or, prefixed "category:", whole categories. */
  handles: string[];
  capabilities: Record<CapabilityAction, Capability>;
  limitations: string[];
  inspect?(sample: FileSample, type: DetectedType): Record<string, unknown>;
}

const yes = (note: string): Capability => ({ status: "available", note });
const no = (note: string): Capability => ({ status: "unavailable", note });
const PENDING_DEP = "needs a parser library that has not been approved yet (Gate 4O dependency decision)";

/* ---------- metadata readers (pure, bounded) ---------- */

export function imageDimensions(b: Buffer, format: string): { width: number; height: number } | null {
  try {
    switch (format) {
      case "png":
        return b.length >= 24 ? { width: b.readUInt32BE(16), height: b.readUInt32BE(20) } : null;
      case "gif":
        return b.length >= 10 ? { width: b.readUInt16LE(6), height: b.readUInt16LE(8) } : null;
      case "bmp":
        return b.length >= 26 ? { width: b.readInt32LE(18), height: Math.abs(b.readInt32LE(22)) } : null;
      case "webp": {
        const chunk = b.toString("latin1", 12, 16);
        if (chunk === "VP8 " && b.length >= 30) return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
        if (chunk === "VP8L" && b.length >= 25) {
          const bits = b.readUInt32LE(21);
          return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
        }
        if (chunk === "VP8X" && b.length >= 30) return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
        return null;
      }
      case "jpeg": {
        // Walk the marker segments to the first start-of-frame (SOF0–SOF15 except DHT, JPG, DAC).
        let i = 2;
        while (i + 9 < b.length) {
          if (b[i] !== 0xff) return null;
          const marker = b[i + 1]!;
          if (marker === 0xff) {
            i += 1; // fill byte
            continue;
          }
          if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
            i += 2; // markers without a length
            continue;
          }
          const len = b.readUInt16BE(i + 2);
          if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
            return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
          }
          if (len < 2) return null;
          i += 2 + len;
        }
        return null;
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** Facts from the start and end of a PDF, without parsing its objects. */
export function pdfFacts(s: FileSample): Record<string, unknown> {
  const head = s.head.toString("latin1");
  const tail = s.tail.toString("latin1");
  const version = /%PDF-(\d\.\d)/.exec(head)?.[1];
  return {
    ...(version ? { pdfVersion: version } : {}),
    encrypted: /\/Encrypt[\s/<]/.test(tail) || /\/Encrypt[\s/<]/.test(head),
    linearized: /\/Linearized[\s/]/.test(head.slice(0, 2048)),
    endsWithEOF: /%%EOF\s*$/.test(tail),
    pageCount: "unknown (needs a PDF parser)",
    searchableText: "unknown (needs a PDF parser to tell a searchable PDF from a scanned one)",
  };
}

/** ZIP end-of-central-directory record: entry count, from the tail only. */
export function zipFacts(s: FileSample): Record<string, unknown> {
  const t = s.tail;
  for (let i = t.length - 22; i >= 0 && i >= t.length - 22 - 0xffff; i--) {
    if (t.readUInt32LE(i) === 0x06054b50) {
      const entries = t.readUInt16LE(i + 10);
      const cdSize = t.readUInt32LE(i + 12);
      return { entries: entries === 0xffff ? "many (ZIP64)" : entries, centralDirectoryBytes: cdSize, zip64: entries === 0xffff || cdSize === 0xffffffff };
    }
  }
  return { entries: "unknown (end-of-central-directory record not found: damaged or not a ZIP)" };
}

export function gzipFacts(s: FileSample): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (s.tail.length >= 4) out.uncompressedSizeMod4GiB = s.tail.readUInt32LE(s.tail.length - 4);
  if (s.head.length > 10 && s.head[3]! & 0x08) {
    const end = s.head.indexOf(0, 10);
    if (end > 10) out.originalName = s.head.toString("latin1", 10, Math.min(end, 10 + 255));
  }
  return out;
}

export type JsonCheck =
  | { valid: true; topLevel: string; keys?: number; items?: number }
  | { valid: false; error: string; line?: number; column?: number };

/**
 * Offset of the first JSON syntax error, or -1. V8 does not always report a position
 * ("Unexpected token ',', ... is not valid JSON"), so the location is found by a small
 * recursive-descent scan that follows RFC 8259. Depth is bounded.
 */
export function jsonErrorOffset(src: string): number {
  let i = 0;
  const ws = () => {
    while (i < src.length && " \t\n\r".includes(src[i]!)) i++;
  };
  const fail = () => {
    throw i;
  };
  const lit = (word: string) => {
    if (src.startsWith(word, i)) i += word.length;
    else fail();
  };
  const str = () => {
    i++; // opening quote
    while (i < src.length) {
      const c = src.charCodeAt(i);
      if (c === 0x22) return void i++;
      if (c < 0x20) fail();
      if (c === 0x5c) {
        const e = src[i + 1];
        if (e === "u") {
          if (!/^[0-9a-fA-F]{4}$/.test(src.slice(i + 2, i + 6))) fail();
          i += 6;
        } else if (e !== undefined && '"\\/bfnrt'.includes(e)) i += 2;
        else fail();
      } else i++;
    }
    fail();
  };
  const num = () => {
    const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(src.slice(i, i + 400));
    if (!m) fail();
    i += m![0].length;
  };
  const value = (depth: number): void => {
    if (depth > 512) fail();
    ws();
    const c = src[i];
    if (c === "{") {
      i++;
      ws();
      if (src[i] === "}") return void i++;
      for (;;) {
        ws();
        if (src[i] !== '"') fail();
        str();
        ws();
        if (src[i] !== ":") fail();
        i++;
        value(depth + 1);
        ws();
        if (src[i] === ",") i++;
        else if (src[i] === "}") return void i++;
        else fail();
      }
    }
    if (c === "[") {
      i++;
      ws();
      if (src[i] === "]") return void i++;
      for (;;) {
        value(depth + 1);
        ws();
        if (src[i] === ",") i++;
        else if (src[i] === "]") return void i++;
        else fail();
      }
    }
    if (c === '"') return str();
    if (c === "t") return lit("true");
    if (c === "f") return lit("false");
    if (c === "n") return lit("null");
    if (c === "-" || (c !== undefined && c >= "0" && c <= "9")) return num();
    fail();
  };
  try {
    value(0);
    ws();
    return i < src.length ? i : -1;
  } catch (at) {
    return typeof at === "number" ? at : 0;
  }
}

/** Validate JSON text; on error, report line and column (1-based). */
export function validateJson(text: string): JsonCheck {
  const src = text.replace(/^\uFEFF/, "");
  try {
    const v: unknown = JSON.parse(src);
    if (Array.isArray(v)) return { valid: true, topLevel: "array", items: v.length };
    if (v && typeof v === "object") return { valid: true, topLevel: "object", keys: Object.keys(v).length };
    return { valid: true, topLevel: v === null ? "null" : typeof v };
  } catch (e) {
    const msg = (e as Error).message;
    const at = jsonErrorOffset(src);
    if (at < 0) return { valid: false, error: msg };
    const before = src.slice(0, at).split(/\r?\n/);
    return { valid: false, error: msg, line: before.length, column: before[before.length - 1]!.length + 1 };
  }
}

function textFacts(s: FileSample): Record<string, unknown> {
  if (!s.full) return { lines: "not counted (file larger than 2 MB; read_file pages through it)" };
  const b = s.full;
  if (b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))) return { encoding: "UTF-16 (read-only: KingAgent edits UTF-8 only)" };
  const text = b.toString("utf8");
  const valid = Buffer.from(text, "utf8").equals(b);
  return {
    encoding: valid ? (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? "UTF-8 with BOM" : "UTF-8") : "not UTF-8 (read-only)",
    lines: text.split(/\r?\n/).length,
    lineEndings: text.includes("\r\n") ? (/(^|[^\r])\n/.test(text) ? "mixed" : "CRLF") : "LF",
  };
}

/* ---------- handlers ---------- */

const TEXT_READ = yes("read_file (numbered lines, offset/limit paging)");
const TEXT_EDIT = yes("edit_file / write_file with diff approval (UTF-8 only)");
const VIEWER_TEXT = no("the KingAgent file viewer shows the text; no rendered preview");

const HANDLERS: FileHandler[] = [
  {
    id: "json",
    handles: ["json"],
    capabilities: { read: TEXT_READ, visualPreview: VIEWER_TEXT, edit: TEXT_EDIT, convert: no("no converters yet"), validate: yes("inspect_file parses it and reports the first syntax error") },
    limitations: ["Validation covers syntax only, not a schema.", "Files over 2 MB are not validated."],
    inspect: (s) => ({ ...textFacts(s), ...(s.full ? { json: validateJson(s.full.toString("utf8")) } : {}) }),
  },
  {
    id: "svg",
    handles: ["svg"],
    capabilities: { read: TEXT_READ, visualPreview: no("not rendered yet"), edit: yes("as XML text with edit_file"), convert: no("no rasterising yet"), validate: no("no XML/SVG validation yet") },
    limitations: ["SVG is edited as text; a broken edit is not detected yet."],
    inspect: (s) => {
      const t = (s.full ?? s.head).toString("utf8");
      const root = /<svg\b[^>]*>/i.exec(t)?.[0] ?? "";
      const attr = (n: string) => new RegExp(`\\s${n}\\s*=\\s*["']([^"']*)["']`, "i").exec(root)?.[1];
      return { ...textFacts(s), width: attr("width") ?? null, height: attr("height") ?? null, viewBox: attr("viewBox") ?? null };
    },
  },
  {
    id: "text-code",
    handles: ["category:text", "category:code", "category:markup", "category:data", "rtf"],
    capabilities: {
      read: TEXT_READ,
      visualPreview: VIEWER_TEXT,
      edit: TEXT_EDIT,
      convert: no("no converters yet"),
      validate: no("no syntax validation for this format yet (JSON only)"),
    },
    limitations: ["Read as plain text: no syntax tree, symbols or structure yet.", "Non-UTF-8 files can be read but not edited."],
    inspect: (s) => textFacts(s),
  },
  {
    id: "table-text",
    handles: ["csv", "tsv"],
    capabilities: {
      read: yes("read_file for the raw text; inspect_data and query_data for columns, statistics and calculations"),
      visualPreview: VIEWER_TEXT,
      edit: TEXT_EDIT,
      convert: yes("export_data writes the data or a result as a new CSV, XLSX or SVG chart"),
      validate: yes("inspect_data reports rows wider than the header, missing values and duplicate rows"),
    },
    limitations: ["At most 200,000 rows and 500 columns.", "Numbers with thousands separators or a decimal comma are read as text."],
    inspect: (s) => textFacts(s),
  },
  {
    id: "sqlite",
    handles: ["sqlite"],
    capabilities: {
      read: yes("inspect_data lists tables and columns; query_data runs one read-only SELECT"),
      visualPreview: no("no database viewer yet"),
      edit: no("databases are opened read-only"),
      convert: yes("export_data writes a table or query result as a new CSV, XLSX or SVG chart"),
      validate: no("no integrity check"),
    },
    limitations: ["At most 200,000 result rows; queries over 60 seconds are stopped."],
    inspect: () => ({}),
  },
  {
    id: "raster-image",
    handles: ["png", "jpeg", "gif", "webp", "bmp", "tiff", "ico"],
    capabilities: {
      read: no("no model in KingAgent receives images yet (provider image input is a planned Gate 4O step)"),
      visualPreview: no("no image viewer in KingAgent yet"),
      edit: no("no image editing yet"),
      convert: no("no image conversion yet"),
      validate: yes("inspect_file checks the signature and reads the dimensions from the header"),
    },
    limitations: ["Dimensions come from the file header; a corrupt image body is not detected.", "No OCR and no visual understanding yet."],
    inspect: (s, t) => {
      const dims = imageDimensions(s.head, t.format);
      return dims ? { width: dims.width, height: dims.height } : { dimensions: t.format === "tiff" || t.format === "ico" ? "not read for this format yet" : "unreadable header" };
    },
  },
  {
    id: "pdf",
    handles: ["pdf"],
    capabilities: {
      read: yes("read_document extracts the text layer per page, metadata, outline and annotation text; scanned pages are reported as such"),
      visualPreview: no("page rendering is not implemented yet"),
      edit: no(`editing ${PENDING_DEP}`),
      convert: no("no conversion yet"),
      validate: yes("inspect_file checks the header, the end-of-file marker and encryption"),
    },
    limitations: ["No OCR: pages without a text layer (scanned) cannot be read.", "Reading order follows the content stream; columns and tables may come out of order.", "Password-protected PDFs cannot be read."],
    inspect: (s) => pdfFacts(s),
  },
  {
    id: "office-openxml",
    handles: ["docx", "xlsx", "pptx", "odt", "ods", "odp"],
    capabilities: {
      read: yes("read_document extracts text with headings, lists and tables (DOCX), cells with formulas and saved values (XLSX; inspect_data and query_data calculate on them), slide text and speaker notes (PPTX); OpenDocument support is basic"),
      visualPreview: no("no Office preview yet"),
      edit: no("no Office editing yet"),
      convert: no("no conversion yet"),
      validate: yes("inspect_file checks the ZIP container and counts its parts"),
    },
    limitations: ["Images, charts, SmartArt and embedded objects are not read.", "Spreadsheet formulas are not recalculated: values are the ones saved in the file.", "The format is taken from the extension once the ZIP signature matches."],
    inspect: (s) => zipFacts(s),
  },
  {
    id: "legacy-office",
    handles: ["doc", "xls", "ppt"],
    capabilities: { read: no("legacy binary Office formats are not planned; convert to DOCX/XLSX/PPTX first"), visualPreview: no("not supported"), edit: no("not supported"), convert: no("not supported"), validate: no("only the OLE2 signature is checked") },
    limitations: ["Legacy (pre-2007) Office formats are out of scope."],
  },
  {
    id: "zip-archive",
    handles: ["zip", "jar", "apk", "vsix"],
    capabilities: {
      read: yes("list_archive lists the entries with sizes and flags unsafe paths and suspicious compression ratios"),
      visualPreview: no("no archive explorer yet"),
      edit: no("archives are not modified"),
      convert: no("no conversion"),
      validate: yes("inspect_file checks the central directory; list_archive flags path traversal and decompression bombs"),
    },
    limitations: ["Nothing is extracted to disk.", "Encrypted entries are listed but not read."],
    inspect: (s) => zipFacts(s),
  },
  {
    id: "archive",
    handles: ["gzip", "tar", "7z", "rar"],
    capabilities: {
      read: no("only ZIP-family archives can be listed natively; REA's inspect_artifact can inventory many archives today"),
      visualPreview: no("no archive explorer yet"),
      edit: no("archives are not modified"),
      convert: no("no conversion"),
      validate: yes("inspect_file checks the signature"),
    },
    limitations: ["Nothing is extracted.", "TAR, 7z and RAR are detected only."],
    inspect: (s, t) => (t.format === "gzip" ? gzipFacts(s) : {}),
  },
  {
    id: "binary",
    handles: ["category:binary", "category:document", "sqlite"],
    capabilities: { read: no("binary content is not sent to the model"), visualPreview: no("no preview"), edit: no("binary files are never edited"), convert: no("no conversion"), validate: no("only the type is detected") },
    limitations: ["Use REA (reverse engineering) for executables and other binaries."],
  },
];

export function handlerFor(t: DetectedType): FileHandler {
  return (
    HANDLERS.find((h) => h.handles.includes(t.format)) ??
    HANDLERS.find((h) => h.handles.includes(`category:${t.category}`)) ??
    HANDLERS[HANDLERS.length - 1]!
  );
}

/** For the support matrix and tests. */
export function allHandlers(): readonly FileHandler[] {
  return HANDLERS;
}
