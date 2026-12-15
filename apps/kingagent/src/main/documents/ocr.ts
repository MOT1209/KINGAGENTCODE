/** OCR pipeline (Phase 3): scanned/image PDF detection with page references.
 * No offline OCR engine exists in current dependencies, so extraction is
 * honestly unavailable — never faked. Detection still tells the user which
 * pages need OCR. Adding an engine requires license/size/Windows review. */
import { readPdf } from "../files/pdf";
import type { OcrDetection } from "../../shared/documents";

export const OCR_ENGINE_AVAILABLE = false;
export const OCR_UNAVAILABLE_NOTE =
  "OCR extraction is unavailable: no offline OCR engine is bundled (license/size/Windows review pending). Scanned pages are detected and reported; the original PDF is preserved.";

export async function detectScannedPdf(data: Uint8Array, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<OcrDetection> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const content = await Promise.race([
    readPdf(data),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("OCR detection timed out.")), timeoutMs)),
  ]);
  if (opts.signal?.aborted) throw new Error("OCR detection cancelled.");
  const scannedPages: number[] = [], textPages: number[] = [];
  for (const section of content.sections) {
    const page = section.index ?? scannedPages.length + textPages.length + 1;
    if (section.text.trim().length < 20) scannedPages.push(page); else textPages.push(page);
  }
  return { totalPages: content.total ?? content.sections.length, scannedPages, textPages,
    ocrAvailable: OCR_ENGINE_AVAILABLE, note: OCR_UNAVAILABLE_NOTE };
}

export async function extractOcrText(_data: Uint8Array): Promise<{ ok: false; reason: string }> {
  return { ok: false, reason: OCR_UNAVAILABLE_NOTE };
}
