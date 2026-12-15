# Phase 3 Document Formats

Baseline main 8208e43. No REA changes, no version change (0.3.4). Windows/packaged app NOT VERIFIED locally; Windows CI is the deciding check.

Writers `main/documents/writers.ts` (fflate OOXML, manual PDF), read-back via existing office/pdf readers.

- DOCX: title/headings/lists (bullet+numbered)/tables/images/header/footer/page-number field/styles/core props.
- XLSX: multiple sheets, numbers, inline strings, formulas syntax-validated (cached value 0 until recalculation — reported), column widths.
- PPTX: slides title+bullets, master/layout/theme; charts not generated (limitation).
- PDF: Helvetica/WinAnsi, pagination, page numbers; Arabic/non-Latin replaced with warning — use DOCX for Arabic (limitation).
- No macros/active content/external rels.

Conversion matrix in `main/documents/convert.ts`: model→all formats, docx/xlsx/pptx→pdf via extracted text (fidelity not promised), pdf→text; docx→xlsx and pdf→docx unsupported.
