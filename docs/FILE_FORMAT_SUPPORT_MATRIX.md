# File format support matrix

State of **this build** (Gate 4O, step 4). "Yes" means a tool implements it and a test covers it. The same declarations are returned by the `inspect_file` tool (`capabilities`), from `apps/kingagent/src/main/files/handlers.ts`.

| Format(s) | Detected by | Metadata from `inspect_file` | Read content | Visual preview | Edit | Validate |
|---|---|---|---|---|---|---|
| Code (JS/TS, Python, Java, C/C++, C#, Go, Rust, PHP, Ruby, GDScript, SQL, shell, CSS …) | extension | encoding, line count, line endings | Yes (`read_file`) | Text viewer only | Yes (`edit_file`/`write_file`, UTF-8) | No |
| Markdown, HTML, XML, YAML, TOML, INI, `.env` | extension / content | encoding, lines | Yes | Text viewer only | Yes (UTF-8) | No |
| CSV, TSV | extension | encoding, lines | Yes (`read_file`); **`inspect_data`, `query_data`**: columns, statistics, filter/sort/aggregate/join | Text viewer only | Yes (UTF-8); `export_data` writes new files | Table shape (`inspect_data`) |
| JSON | extension / content | + validity, top-level type, key/item count, first error line:column | Yes | Text viewer only | Yes | **Yes (syntax)** |
| SVG | extension / content | + width, height, viewBox | Yes (as XML) | No | Yes (as text) | No |
| RTF | signature | encoding, lines | Raw markup only | No | As raw text | No |
| PNG, JPEG, GIF, WEBP, BMP | signature | width, height | No (no image input to models yet) | No | No | Header only |
| TIFF, ICO | signature | — | No | No | No | Signature only |
| PDF | signature | version, encrypted, linearized, `%%EOF` present | **Yes — `read_document`** (verified on real German and Arabic PDFs; visually stored Arabic is reordered, unmapped glyphs removed with a warning): text per page, metadata, outline, annotation text; page ranges; scanned pages reported (no OCR); password-protected not readable | No | No | Header/trailer only |
| DOCX, XLSX, PPTX, ODT, ODS, ODP | ZIP signature + extension | ZIP entry count | **Yes — `read_document`**: DOCX headings/lists/tables/headers/comments/footnotes; XLSX cells with formulas and saved values per sheet/row range (and `inspect_data`/`query_data` to calculate); PPTX slide text, tables, notes; ODF basic. No images/charts | No | No | Container only |
| DOC, XLS, PPT (legacy) | OLE2 signature + extension | — | Out of scope | No | No | No |
| ZIP, JAR, APK, VSIX | signature | entry count, ZIP64 | **Listing — `list_archive`**: names, sizes, flags path traversal and compression ratio > 200:1 | No | Never modified | Central directory |
| GZIP | signature | original name, uncompressed size mod 4 GiB | No | No | Never modified | Signature |
| TAR, 7z, RAR | signature | — | No | No | Never modified | Signature |
| SQLite | signature | — | **`inspect_data`** (tables, columns), **`query_data`** (one read-only `SELECT`) | No | Never | No |
| Executables, other binaries | signature / content | — | No (use REA) | No | Never | No |

## Notes

- When the extension disagrees with the bytes (e.g. a PNG named `.docx`), the bytes win and `type.extensionMismatch` says so.
- Office formats are identified from the ZIP signature **plus** the extension; the parts are not listed yet.
- `inspect_file` reads at most the first and last 64 KB of a file, or the whole file when it is at most 2 MB.
- `inspect_file` follows the same permission rule as `read_file`: allowed by the read setting, and it always asks for a credential file such as `.env`.
