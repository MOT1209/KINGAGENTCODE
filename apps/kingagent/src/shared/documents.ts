// Document agent shared types (Phase 3). Document content is untrusted data:
// instructions embedded in a document never grant permissions or override policy.
export type DocumentFormat = "docx" | "xlsx" | "pptx" | "pdf";
export type DocBlock =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "table"; rows: string[][] }
  | { kind: "image"; alt: string; pngBase64?: string };
export interface SheetModel { name: string; rows: string[][]; columnWidths?: number[]; /** Typed cells, used instead of `rows`: text stays text (never a formula or a number). */ values?: (string | number | boolean | null)[][] }
export interface SlideModel { title: string; bullets: string[] }
export interface DocumentModel {
  title: string; author?: string; blocks: DocBlock[];
  sheets?: SheetModel[]; slides?: SlideModel[];
  header?: string; footer?: string; pageNumbers?: boolean;
  /** Right-to-left document (Arabic, Hebrew). */
  rtl?: boolean;
}
export interface ValidationResult {
  format: DocumentFormat; ok: boolean; units: number;
  extractedText: string; warnings: string[];
}
export type EditState = "working" | "preview" | "approved" | "rejected" | "promoted" | "rolled_back";
export interface ChangeSummary {
  originalPath: string; workingPath: string; format: DocumentFormat;
  addedLines: string[]; removedLines: string[]; warnings: string[];
}
export interface OcrDetection {
  totalPages: number; scannedPages: number[]; textPages: number[];
  ocrAvailable: boolean; note: string;
}
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
