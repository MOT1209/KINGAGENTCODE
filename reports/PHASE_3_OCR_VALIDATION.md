# Phase 3 OCR Validation

Baseline main 8208e43. No REA changes, no version change (0.3.4). Windows/packaged app NOT VERIFIED locally; Windows CI is the deciding check.

`main/documents/ocr.ts`: scanned/image page detection via pdfjs text density (<20 chars/page), page references, timeout + cancellation interface, original preserved. OCR extraction: **unavailable** — no offline engine in dependencies; adding one needs license/size/Windows/offline/language review (Arabic/English/German). Capability `document.ocr.extract` registered unavailable; extraction returns explicit failure, never faked. Detection tested on generated PDF.
