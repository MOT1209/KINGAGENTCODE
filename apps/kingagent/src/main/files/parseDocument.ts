/**
 * The parsing half of read_document and list_archive, as one plain function. It runs in a
 * worker thread (documentWorker.ts) so a heavy or hostile file cannot freeze the app's main
 * process; errors come back as values because Error objects do not cross the thread.
 */
import type { DocumentContent } from "./document";
import { readDocx, readOdf, readPptx, readXlsx } from "./office";
import { PdfPasswordError, readPdf } from "./pdf";
import { listZip, ZipLimitError, type ZipEntry } from "./zip";

export type ParseRequest =
  | { op: "document"; format: string; data: Uint8Array; pages?: string; sheet?: string; rows?: string }
  | { op: "list"; data: Uint8Array };

export type ParseResult =
  | { ok: true; doc: DocumentContent }
  | { ok: true; entries: ZipEntry[] }
  | { ok: false; kind: "password" | "limit" | "unsupported" | "error"; message: string };

export async function parseDocument(req: ParseRequest): Promise<ParseResult> {
  try {
    if (req.op === "list") return { ok: true, entries: listZip(req.data) };
    switch (req.format) {
      case "pdf":
        return { ok: true, doc: await readPdf(req.data, { pages: req.pages }) };
      case "docx":
        return { ok: true, doc: readDocx(req.data) };
      case "xlsx":
        return { ok: true, doc: readXlsx(req.data, { sheet: req.sheet, rows: req.rows }) };
      case "pptx":
        return { ok: true, doc: readPptx(req.data, { slides: req.pages }) };
      case "odt":
      case "ods":
      case "odp":
        return { ok: true, doc: readOdf(req.data, req.format, { pages: req.pages, sheet: req.sheet, rows: req.rows }) };
      default:
        return { ok: false, kind: "unsupported", message: req.format };
    }
  } catch (err) {
    const message = (err as Error)?.message ?? String(err);
    if (err instanceof PdfPasswordError) return { ok: false, kind: "password", message };
    if (err instanceof ZipLimitError) return { ok: false, kind: "limit", message };
    return { ok: false, kind: "error", message };
  }
}
