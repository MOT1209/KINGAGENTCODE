# Phase 3 Pre-Implementation Audit

Date: 2026-12-15. Baseline: `main` at `8208e43` (merge PR #52).

## Verified merged phases
- Phase 1 general-agent core: PR #43 merged; `shared/task.ts` TaskDomain/TaskSpec, classifier (ar/en/de), `main/core/capabilities.ts` CapabilityRegistry + permission gateway with parent ceiling, workspaces over PathGuard.
- Bundled skills: PR #44 merged 2026-12-15.
- Phase 2 research/browser: PR #50 merged 2026-12-15; `main/research/` planner, SourceStore with normalized deduped `ResearchSource` records (traceable sourceId/url/accessedAt), extraction, injection fencing, capabilities with honest availability (`research.search` unavailable without MCP search server). CodeQL alerts in extract.ts fixed before merge. Later hardening merged via #51/#52 (SSRF blocklist, redirects, session cleanup).
- CI: Windows CI passed on PR #50 before merge; full green at merge moment was not independently confirmed through the connector (reported honestly).

## Existing document infrastructure (reused, not replaced)
- Readers: `main/files/office.ts` DOCX/XLSX/PPTX/ODF at XML level (formulas shown with cached values), `main/files/pdf.ts` via pdfjs-dist, `document.ts` common DocumentContent, worker isolation `documentRunner.ts` (30s timeout, heap cap), `handlers.ts` capability matrix, `detect.ts`/`inspect.ts`.
- Dependencies: `fflate` 0.8.4 (zip; MIT) usable for OOXML writing, `pdfjs-dist` 6.5.438 (Apache-2.0) PDF reading. No DOCX/XLSX/PPTX writer, no PDF writer, no OCR engine in deps.
- Security: `pathGuard.ts` canonicalize/isInside/resolveInWorkspace/assertWritable (.git blocked), permission gateway, approvals, cancellation patterns from Phase 1/2.
- UI: `renderer/src/research.tsx` panel pattern + i18n ar/en/de; `documents` domain already not foundation-only.

## Gap analysis
| Area | State | Phase 3 work |
|---|---|---|
| Research/Document agent profiles | roles only | registered profiles + permission ceiling |
| DOCX/XLSX/PPTX/PDF creation | none | programmatic writers via fflate + manual PDF, read-back validation |
| Safe editing | none | working copy, preview, approval, atomic promotion, backup/rollback |
| OCR | none | scanned-PDF detection; extraction unavailable (no offline engine in deps) — marked honestly |
| Conversion | none | model→formats, PDF→text, DOCX/XLSX/PPTX→text/PDF via model; matrix |
| Research→document | markdown only | structured document with citations resolving to source records |
| Document UI | none | Document Workspace panel ar/en/de |

## Stop conditions check
Phase 1/2 merged: yes. Dependencies complete for writers/read-back: yes (fflate, pdfjs-dist). No known document-handling vulnerability blocking work. Phase 2 source records are traceable: yes. No blocker; proceed.
