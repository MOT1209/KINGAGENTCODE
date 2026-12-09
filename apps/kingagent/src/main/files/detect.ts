/**
 * File type detection (Gate 4O, Universal File Intelligence).
 *
 * Signature bytes decide where a format has one; the extension only refines a container
 * (a ZIP is reported as DOCX when it is named .docx) or names a text format. The result
 * says which of the two it relied on, so callers never present a guess as a fact.
 * Pure functions over a buffer: no I/O, no dependencies.
 */

export type FileCategory =
  | "text"
  | "code"
  | "data"
  | "markup"
  | "document"
  | "spreadsheet"
  | "presentation"
  | "pdf"
  | "image"
  | "archive"
  | "binary";

export interface DetectedType {
  /** Short stable id, e.g. "pdf", "png", "docx", "json", "typescript". */
  format: string;
  category: FileCategory;
  mime: string;
  /**
   * signature: magic bytes identify the format.
   * signature+extension: a container's signature (ZIP, OLE2) refined by the extension.
   * extension: the name alone (text formats have no signature).
   * content: neither; decided from the bytes (text vs binary, XML/SVG/JSON prefix).
   */
  detectedBy: "signature" | "signature+extension" | "extension" | "content";
  /** Set when the extension names a different format than the bytes show. */
  extensionMismatch?: string;
}

interface Sig {
  format: string;
  category: FileCategory;
  mime: string;
  test: (b: Buffer) => boolean;
}

const at = (b: Buffer, offset: number, bytes: number[]) => bytes.every((v, i) => b[offset + i] === v);
const ascii = (b: Buffer, offset: number, s: string) => b.length >= offset + s.length && b.toString("latin1", offset, offset + s.length) === s;

const SIGNATURES: Sig[] = [
  { format: "pdf", category: "pdf", mime: "application/pdf", test: (b) => b.subarray(0, 1024).includes("%PDF-") },
  { format: "png", category: "image", mime: "image/png", test: (b) => at(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { format: "jpeg", category: "image", mime: "image/jpeg", test: (b) => at(b, 0, [0xff, 0xd8, 0xff]) },
  { format: "gif", category: "image", mime: "image/gif", test: (b) => ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a") },
  { format: "webp", category: "image", mime: "image/webp", test: (b) => ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP") },
  { format: "bmp", category: "image", mime: "image/bmp", test: (b) => ascii(b, 0, "BM") && b.length >= 26 },
  { format: "tiff", category: "image", mime: "image/tiff", test: (b) => at(b, 0, [0x49, 0x49, 0x2a, 0x00]) || at(b, 0, [0x4d, 0x4d, 0x00, 0x2a]) },
  { format: "ico", category: "image", mime: "image/x-icon", test: (b) => at(b, 0, [0x00, 0x00, 0x01, 0x00]) && b.length >= 22 },
  { format: "zip", category: "archive", mime: "application/zip", test: (b) => at(b, 0, [0x50, 0x4b, 0x03, 0x04]) || at(b, 0, [0x50, 0x4b, 0x05, 0x06]) },
  { format: "gzip", category: "archive", mime: "application/gzip", test: (b) => at(b, 0, [0x1f, 0x8b]) },
  { format: "7z", category: "archive", mime: "application/x-7z-compressed", test: (b) => at(b, 0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]) },
  { format: "rar", category: "archive", mime: "application/vnd.rar", test: (b) => ascii(b, 0, "Rar!\x1a\x07") },
  { format: "tar", category: "archive", mime: "application/x-tar", test: (b) => ascii(b, 257, "ustar") },
  { format: "rtf", category: "document", mime: "application/rtf", test: (b) => ascii(b, 0, "{\\rtf") },
  { format: "ole2", category: "binary", mime: "application/x-ole-storage", test: (b) => at(b, 0, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) },
  { format: "sqlite", category: "data", mime: "application/vnd.sqlite3", test: (b) => ascii(b, 0, "SQLite format 3\0") },
  { format: "exe", category: "binary", mime: "application/vnd.microsoft.portable-executable", test: (b) => ascii(b, 0, "MZ") },
];

type Known = { format: string; category: FileCategory; mime: string };

/** Formats inside a ZIP container, recognised by extension (refined, not proven). */
const ZIP_CONTAINERS: Record<string, Known> = {
  docx: { format: "docx", category: "document", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  xlsx: { format: "xlsx", category: "spreadsheet", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  pptx: { format: "pptx", category: "presentation", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  odt: { format: "odt", category: "document", mime: "application/vnd.oasis.opendocument.text" },
  ods: { format: "ods", category: "spreadsheet", mime: "application/vnd.oasis.opendocument.spreadsheet" },
  odp: { format: "odp", category: "presentation", mime: "application/vnd.oasis.opendocument.presentation" },
  jar: { format: "jar", category: "archive", mime: "application/java-archive" },
  apk: { format: "apk", category: "archive", mime: "application/vnd.android.package-archive" },
  vsix: { format: "vsix", category: "archive", mime: "application/zip" },
};

/** Legacy Office files share the OLE2 signature. */
const OLE_CONTAINERS: Record<string, Known> = {
  doc: { format: "doc", category: "document", mime: "application/msword" },
  xls: { format: "xls", category: "spreadsheet", mime: "application/vnd.ms-excel" },
  ppt: { format: "ppt", category: "presentation", mime: "application/vnd.ms-powerpoint" },
  msi: { format: "msi", category: "binary", mime: "application/x-msi" },
};

const TEXT_BY_EXT: Record<string, Known> = {};
const add = (category: FileCategory, mime: string, entries: Record<string, string>) => {
  for (const [ext, format] of Object.entries(entries)) TEXT_BY_EXT[ext] = { format, category, mime };
};
add("code", "text/plain", {
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescript",
  py: "python", java: "java", c: "c", h: "c", cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp",
  cs: "csharp", go: "go", rs: "rust", php: "php", rb: "ruby", gd: "gdscript", sql: "sql",
  kt: "kotlin", swift: "swift", dart: "dart", lua: "lua", sh: "shell", bash: "shell", ps1: "powershell", psm1: "powershell",
  bat: "batch", cmd: "batch", vue: "vue", svelte: "svelte", css: "css", scss: "scss", less: "less",
});
add("data", "application/json", { json: "json", jsonc: "jsonc", json5: "json5" });
add("data", "text/plain", { yaml: "yaml", yml: "yaml", toml: "toml", ini: "ini", cfg: "ini", conf: "ini", env: "dotenv" });
add("data", "text/csv", { csv: "csv" });
add("data", "text/tab-separated-values", { tsv: "tsv", tab: "tsv" });
add("markup", "text/html", { html: "html", htm: "html" });
add("markup", "application/xml", { xml: "xml", xsd: "xml", xsl: "xml", plist: "xml", csproj: "xml", props: "xml" });
add("markup", "text/markdown", { md: "markdown", markdown: "markdown", mdx: "markdown" });
add("image", "image/svg+xml", { svg: "svg" });
add("text", "text/plain", { txt: "text", log: "text", text: "text" });

/** Extensions that name the same format as a signature (jpg for JPEG …). */
const SAME_FAMILY: Record<string, string[]> = {
  jpeg: ["jpg", "jpeg", "jfif"],
  tiff: ["tif", "tiff"],
  gzip: ["gz", "tgz"],
  exe: ["exe", "dll", "sys", "scr", "node"],
};

export function extensionOf(name: string): string {
  const base = name.replace(/\\/g, "/").split("/").pop() ?? "";
  if (/^\.env(\..+)?$/i.test(base)) return "env";
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i + 1).toLowerCase() : "";
}

function looksText(b: Buffer): boolean {
  const n = Math.min(b.length, 8000);
  if (n >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))) return true; // UTF-16 BOM
  for (let i = 0; i < n; i++) if (b[i] === 0) return false;
  return true;
}

/** Detect a file's type from its first bytes (4 KB recommended; TAR needs 512) and its name. */
export function detectFileType(head: Buffer, name: string): DetectedType {
  const ext = extensionOf(name);
  const sig = SIGNATURES.find((s) => s.test(head));
  if (sig) {
    const container = sig.format === "zip" ? ZIP_CONTAINERS[ext] : sig.format === "ole2" ? OLE_CONTAINERS[ext] : undefined;
    if (container) return { ...container, detectedBy: "signature+extension" };
    const out: DetectedType = { format: sig.format, category: sig.category, mime: sig.mime, detectedBy: "signature" };
    const named = TEXT_BY_EXT[ext] ?? ZIP_CONTAINERS[ext] ?? OLE_CONTAINERS[ext];
    const sameFamily = ext === sig.format || (SAME_FAMILY[sig.format] ?? []).includes(ext);
    if (ext && named && !sameFamily) out.extensionMismatch = `named .${ext}, but the bytes are ${sig.format.toUpperCase()}`;
    return out;
  }
  if (looksText(head)) {
    const t = TEXT_BY_EXT[ext];
    if (t) return { ...t, detectedBy: "extension" };
    const start = head.toString("utf8", 0, Math.min(head.length, 512)).replace(/^\uFEFF/, "").trimStart();
    if (/^<svg[\s>]/i.test(start) || (/^<\?xml/i.test(start) && /<svg[\s>]/i.test(head.toString("utf8", 0, Math.min(head.length, 4096))))) {
      return { format: "svg", category: "image", mime: "image/svg+xml", detectedBy: "content" };
    }
    if (/^<\?xml/i.test(start)) return { format: "xml", category: "markup", mime: "application/xml", detectedBy: "content" };
    if (/^[{[]/.test(start)) return { format: "json", category: "data", mime: "application/json", detectedBy: "content" };
    return { format: "text", category: "text", mime: "text/plain", detectedBy: "content" };
  }
  return { format: "binary", category: "binary", mime: "application/octet-stream", detectedBy: "content" };
}
