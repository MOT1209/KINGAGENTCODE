# Gate 4O — Dependency decision (needs approval)

Gate 4O §24 requires, before any dependency is added: why it is needed, what it provides, whether an existing dependency can do it, its licence, maintenance status and Windows packaging impact. **Nothing below is installed.** Registry facts were read with `npm view` on 2026-12-09.

KingAgent ships with `asar` disabled (REA needs real files), so every dependency adds its unpacked size and file count to the installer (≈199 MB today) and to install time under antivirus scanning.

| Package | Version | Licence | Last publish | Unpacked | Runtime deps | Provides | Can an existing dependency do it? |
|---|---|---|---|---|---|---|---|
| `fflate` | 0.8.4 | MIT | 2026-12 | 0.8 MB | 0 | ZIP read/write, inflate/deflate | **Partly.** Node `zlib` inflates entries; the ZIP container (central directory, ZIP64, data descriptors) would have to be hand-written. |
| `pdfjs-dist` | 6.5.438 | Apache-2.0 | 2026-11 | 36.7 MB | 0 | PDF text with positions, metadata, outline, annotations (read), page rendering to canvas | **No.** Electron's built-in PDF viewer can display a PDF but gives no text or page images to the main process. |
| `pdf-lib` | 1.17.1 | MIT | **2022-05** | 19.0 MB | 4 | Create/modify PDFs: pages (reorder, rotate, delete, merge, split), form filling, drawing text/images, annotations | **No.** pdf.js does not write PDFs. **Concern: no release for 4½ years**; it works, but security fixes are unlikely. |
| `tesseract.js` | 7.0.0 | Apache-2.0 | 2025-12 | 1.4 MB (+ WASM core and per-language data, tens of MB) | 9 | OCR for scanned PDFs and images, offline | **No.** Alternative: OCR through a vision-capable model once image input exists (no install cost, needs a provider that supports images, sends the image to that provider). It downloads language data at runtime unless configured otherwise; KingAgent would have to bundle the data to stay offline. |
| `exceljs` | 4.4.0 | MIT | 2024-12 | 21.3 MB | 9 | XLSX read/write with styles and formulas | **Not needed if** XLSX is handled at XML level over `fflate`, which also preserves parts exceljs does not model (a full rewrite can drop unknown features). |

## Recommendation

1. **Approve `fflate`** first: tiny, no dependencies, MIT, actively maintained. It unlocks DOCX/XLSX/PPTX/ODF *reading* (they are ZIP + XML) and native archive listing, and is the base for safe XML-level Office edits that leave untouched parts byte-for-byte identical.
2. **Approve `pdfjs-dist`** for PDF reading (text per page, metadata, searchable-vs-scanned detection) and, later, page rendering for vision models. It is large (36.7 MB unpacked), so only its Node build and the files it needs should be packaged; the size impact is measured before release.
3. **Defer `pdf-lib`**: PDF *editing* is the least-maintained link. Decide after PDF reading lands, with a fresh look at maintained alternatives.
4. **Defer OCR**: decide between `tesseract.js` (offline, large) and vision-model OCR after provider image input exists (planned step 6).
5. **Do not add `exceljs`** unless XML-level XLSX editing proves insufficient.

Each approved dependency gets an entry in `docs/THIRD_PARTY_LICENSES.md`, and its installer size impact is measured with `npm run dist:dir` before it is merged.
