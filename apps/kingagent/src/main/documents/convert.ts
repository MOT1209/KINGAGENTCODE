/** Document conversion (Phase 3): only reliable routes, each validated by
 * read-back. Unsupported formatting is reported, never labelled successful. */
import type { DocumentFormat, DocumentModel } from "../../shared/documents";
import { createDocument, validateDocument } from "./writers";
import { readDocx, readPptx, readXlsx } from "../files/office";
import { readPdf } from "../files/pdf";

export const CONVERSION_MATRIX: Record<string, { supported: boolean; note: string }> = {
  "model->docx": { supported: true, note: "Headings, lists, tables, images, header/footer, page numbers." },
  "model->xlsx": { supported: true, note: "Sheets, formulas (syntax-validated, cached value 0), column widths." },
  "model->pptx": { supported: true, note: "Slides with title/bullets; charts not yet generated." },
  "model->pdf": { supported: true, note: "Helvetica/WinAnsi; Arabic text replaced — use DOCX for Arabic." },
  "docx->pdf": { supported: true, note: "Via extracted text model; complex layout fidelity not promised." },
  "xlsx->pdf": { supported: true, note: "Via extracted text model; formulas shown as text." },
  "pptx->pdf": { supported: true, note: "Via extracted text model; slide design not preserved." },
  "pdf->text": { supported: true, note: "pdfjs-dist extraction with page sections." },
  "docx->xlsx": { supported: false, note: "No reliable semantic mapping." },
  "pdf->docx": { supported: false, note: "Layout reconstruction not reliable; use pdf->text." },
};

export async function extractText(format: DocumentFormat, data: Uint8Array): Promise<string> {
  const content = format === "docx" ? readDocx(data)
    : format === "xlsx" ? readXlsx(data)
    : format === "pptx" ? readPptx(data)
    : await readPdf(data);
  return content.sections.map((s) => s.text).join("\n");
}

export async function convertToPdf(format: DocumentFormat, data: Uint8Array, title: string)
  : Promise<{ data: Uint8Array; warnings: string[] }> {
  if (format === "pdf") throw new Error("Input is already PDF.");
  const text = await extractText(format, data);
  const model: DocumentModel = { title, pageNumbers: true,
    blocks: text.split("\n").filter((l) => l.trim()).map((l) => ({ kind: "paragraph" as const, text: l })) };
  const out = createDocument("pdf", model);
  const validation = await validateDocument("pdf", out.data);
  if (!validation.ok) throw new Error(`Converted PDF failed read-back: ${validation.warnings.join(" ")}`);
  return { data: out.data, warnings: [...out.warnings, "Converted via extracted text; original layout fidelity is not preserved."] };
}
