/**
 * PDF text and metadata through pdf.js (pdfjs-dist, Apache-2.0) — Gate 4O. Read-only.
 *
 * pdf.js is ESM and the main process is CommonJS, so it is loaded with a dynamic import
 * (cached). It runs without font loading, system fonts, WASM or worker fetches, and no network:
 * the document bytes are passed in memory. JavaScript embedded in a PDF is never executed
 * (pdf.js only runs it in a browser sandbox with scripting enabled, which is not used here).
 */
import { parseRange, type DocSection, type DocumentContent } from "./document";
import { fixArabicOrder, joinItems, stripUnmappedGlyphs, type PositionedItem } from "./pdfText";

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

let pdfjsPromise: Promise<PdfJs> | undefined;
function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjsPromise;
}

/** A page with fewer visible characters than this has no text layer. Short real pages (a title page) must not count as scanned, so only an empty page does. */
export const MIN_PAGE_CHARS = 1;
/** Pages read in one call. */
export const MAX_PAGES_PER_CALL = 100;

export class PdfPasswordError extends Error {}

const INFO_KEYS: Record<string, string> = {
  Title: "title",
  Author: "author",
  Subject: "subject",
  Keywords: "keywords",
  Creator: "creator",
  Producer: "producer",
  CreationDate: "created",
  ModDate: "modified",
};

/** "D:20240102101500+01'00'" → "2024-01-02T10:15:00+01:00" (best effort). */
function pdfDate(v: string): string {
  const m = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Z+-])?(\d{2})?'?(\d{2})?/.exec(v);
  if (!m) return v;
  const [, y, mo = "01", d = "01", h = "00", mi = "00", s = "00", z, zh, zm] = m;
  const tz = !z ? "" : z === "Z" ? "Z" : `${z}${zh ?? "00"}:${zm ?? "00"}`;
  return `${y}-${mo}-${d}T${h}:${mi}:${s}${tz}`;
}

export async function readPdf(data: Uint8Array, opts: { pages?: string; password?: string } = {}): Promise<DocumentContent> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({
    // pdf.js may transfer (detach) the buffer it receives, so give it a copy.
    data: new Uint8Array(data),
    password: opts.password,
    // pdf.js 6 has no eval path any more; these keep it from fetching anything (fonts,
    // CMaps, WASM decoders) — the document is parsed from memory only.
    useWorkerFetch: false,
    useWasm: false,
    enableXfa: false,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  try {
    let doc;
    try {
      doc = await task.promise;
    } catch (err) {
      if ((err as { name?: string }).name === "PasswordException") {
        throw new PdfPasswordError(opts.password ? "The password for this PDF is wrong." : "This PDF is password-protected; its content cannot be read without the password.");
      }
      throw new Error(`pdf.js could not open this PDF: ${(err as Error).message}`, { cause: err });
    }
    const total = doc.numPages;
    const pick = parseRange(opts.pages, total);
    const wanted: number[] = [];
    for (let n = 1; n <= total && wanted.length < MAX_PAGES_PER_CALL; n++) if (pick(n)) wanted.push(n);
    const warnings: string[] = [];
    const selectedCount = Array.from({ length: total }, (_, i) => i + 1).filter(pick).length;
    if (selectedCount > wanted.length) {
      warnings.push(`Only the first ${MAX_PAGES_PER_CALL} selected pages were read (pages ${wanted[0]}–${wanted[wanted.length - 1]}); call again with a page range for the rest.`);
    }

    const metadata: Record<string, unknown> = {};
    const meta = await doc.getMetadata().catch(() => undefined);
    const info = (meta?.info ?? {}) as Record<string, unknown>;
    for (const [k, key] of Object.entries(INFO_KEYS)) {
      const v = info[k];
      if (typeof v === "string" && v.trim()) metadata[key] = k.endsWith("Date") ? pdfDate(v.trim()) : v.trim();
    }
    if (typeof info.PDFFormatVersion === "string") metadata.pdfVersion = info.PDFFormatVersion;
    if (info.IsAcroFormPresent) metadata.hasForm = true;
    if (info.IsXFAPresent) metadata.hasXfaForm = true;
    if (info.IsSignaturesPresent) metadata.hasSignatures = true;
    if (info.EncryptFilterName) metadata.encrypted = true;

    const outline = await doc.getOutline().catch(() => null);
    if (outline?.length) {
      const titles: string[] = [];
      const walk = (items: typeof outline, depth: number) => {
        for (const it of items) {
          if (titles.length >= 100) return;
          titles.push(`${"  ".repeat(depth)}${it.title}`);
          if (depth < 1 && it.items?.length) walk(it.items, depth + 1);
        }
      };
      walk(outline, 0);
      metadata.outline = titles;
    }

    const sections: DocSection[] = [];
    const noText: number[] = [];
    const unmapped: number[] = [];
    const reordered: number[] = [];
    let annotations = 0;
    for (const n of wanted) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const stripped = stripUnmappedGlyphs(joinItems(content.items as PositionedItem[]));
      const ordered = fixArabicOrder(stripped.text);
      const text = ordered.text;
      if (stripped.removed) unmapped.push(n);
      if (ordered.fixed) reordered.push(n);
      const annots = await page.getAnnotations().catch(() => []);
      const notes = annots
        .filter((a: { subtype?: string; contentsObj?: { str?: string } }) => a.subtype !== "Link" && a.subtype !== "Widget" && a.contentsObj?.str)
        .map((a: { subtype?: string; contentsObj?: { str?: string } }) => `[${a.subtype} annotation] ${a.contentsObj!.str}`);
      annotations += notes.length;
      if (text.replace(/\s/g, "").length < MIN_PAGE_CHARS) noText.push(n);
      sections.push({ label: `Page ${n}`, index: n, text: [text || "(no text layer on this page)", ...notes].join("\n") });
      page.cleanup();
    }
    if (annotations) metadata.annotationsWithText = annotations;
    if (noText.length) {
      const all = noText.length === wanted.length;
      metadata.searchable = all ? "no" : "partly";
      warnings.push(
        `${all ? "None of the pages read have" : `Pages ${noText.join(", ")} have`} a usable text layer: ${all ? "this looks like a scanned or image-only PDF" : "they are probably scanned or image-only"}. OCR is not available in this build, so their content cannot be read.`,
      );
    } else metadata.searchable = "yes";
    if (unmapped.length) warnings.push(`Pages ${unmapped.join(", ")}: some glyphs have no Unicode mapping in the PDF's fonts; those characters were removed, so words may be missing there.`);
    if (reordered.length) warnings.push(`Pages ${reordered.join(", ")}: Arabic text was stored in visual order and was put back into reading order; check punctuation and mixed Arabic/Latin lines.`);
    warnings.push("Text order follows the PDF's content stream; multi-column layouts and tables may read out of order. Images are not included.");
    return { format: "pdf", total, unit: "page", metadata, sections, warnings };
  } finally {
    await task.destroy().catch(() => undefined);
  }
}
