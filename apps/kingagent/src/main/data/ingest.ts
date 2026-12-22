/** Phase 4 ingestion: CSV, XLSX (reusing zip/xml readers), SQLite read-only. */
import { createRequire } from "node:module";
import type { CellValue, Dataset } from "../../shared/data";
import { MAX_BYTES, MAX_COLUMNS, MAX_ROWS, makeDataset } from "./dataset";
import { readZipText, listZip, relsPathOf } from "../files/zip";
import { dateStyleIndexes, parseRels, serialToIso } from "../files/office";
import { createXlsx } from "../documents/writers";
import { parseXml, descendants, childrenNamed, firstChild, textOf, type XmlElement } from "../files/xml";

/** Share of Arabic letters that stand next to another one: high in Arabic text, near zero when umlauts are misread. */
function looksArabic(text: string): boolean {
  const letters = text.match(/[\u0621-\u064a]/g)?.length ?? 0;
  const inWords = (text.match(/[\u0621-\u064a]{2,}/g) ?? []).reduce((n, w) => n + w.length, 0);
  return letters > 0 && inWords / letters > 0.5;
}
function decodeBytes(data: Uint8Array, encoding?: string): { text: string; encoding: string; assumed: boolean } {
  if (data.length > MAX_BYTES) throw new Error(`File too large (${data.length} > ${MAX_BYTES} bytes).`);
  if (encoding) {
    let decoder: InstanceType<typeof TextDecoder>;
    try { decoder = new TextDecoder(encoding); } catch { throw new Error(`Unknown text encoding "${encoding}".`); }
    return { text: decoder.decode(data), encoding: decoder.encoding, assumed: false };
  }
  if (data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf)
    return { text: new TextDecoder("utf-8").decode(data), encoding: "utf-8-bom", assumed: false };
  if ((data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0xfe && data[1] === 0xff)) {
    const name = data[0] === 0xff ? "utf-16le" : "utf-16be";
    return { text: new TextDecoder(name).decode(data), encoding: name, assumed: false };
  }
  try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(data), encoding: "utf-8", assumed: false }; }
  catch { /* a legacy single-byte code page */ }
  const arabic = new TextDecoder("windows-1256").decode(data);
  return looksArabic(arabic) ? { text: arabic, encoding: "windows-1256", assumed: true }
    : { text: new TextDecoder("windows-1252").decode(data), encoding: "windows-1252", assumed: true };
}
export function detectDelimiter(sample: string): string {
  const first = sample.split(/\r?\n/).slice(0, 5).join("\n");
  let best = ",", bestCount = -1;
  for (const d of [",", ";", "\t", "|"]) {
    const count = first.split(d).length - 1;
    if (count > bestCount) { best = d; bestCount = count; }
  }
  return best;
}
export function parseCsvText(text: string, delimiter = detectDelimiter(text)): string[][] {
  const rows: string[][] = []; let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += ch;
  }
  if (quoted) throw new Error("Malformed CSV: unterminated quoted field.");
  row.push(field);
  if (row.length > 1 || row[0] !== "") rows.push(row);
  return rows;
}
const looksHeader = (row: string[], next?: string[]): boolean =>
  row.every((c) => c.trim() !== "" && Number.isNaN(Number(c))) &&
  (!next || next.some((c) => !Number.isNaN(Number(c)) && c.trim() !== "") ||
    new Set(row.map((c) => c.toLowerCase())).size === row.length);
export function datasetFromCsv(name: string, data: Uint8Array, encodingName?: string): Dataset {
  const { text, encoding, assumed } = decodeBytes(data, encodingName);
  const delimiter = detectDelimiter(text);
  const table = parseCsvText(text, delimiter);
  if (!table.length) throw new Error("CSV file is empty.");
  const header = looksHeader(table[0], table[1]);
  const warnings: string[] = [];
  if (assumed) warnings.push(`The file is not UTF-8; it was read as ${encoding}. If letters look wrong, give the encoding.`);
  const width = table.reduce((w, r) => Math.max(w, r.length), 0);
  const wide = header ? table.filter((r) => r.length > table[0].length).length : 0;
  if (wide) warnings.push(`${wide} rows have more cells than the header; the extra cells are in added columns named column_N.`);
  const headers = header ? [...table[0], ...Array.from({ length: width - table[0].length }, (_, i) => `column_${table[0].length + i + 1}`)] : Array.from({ length: width }, (_, i) => `column_${i + 1}`);
  const body = (header ? table.slice(1) : table).map((r) =>
    Array.from({ length: width }, (_, i) => (r[i] === undefined || r[i] === "" ? null : r[i])));
  return makeDataset(name, `csv (${encoding}, delimiter ${JSON.stringify(delimiter)}${header ? ", header row" : ", no header"})`,
    headers, body, warnings);
}

/** XLSX table extraction: cached values; dates by cell style; error cells are missing values. */
function workbookSheets(data: Uint8Array): { sheets: { name: string; part: string }[]; date1904: boolean } {
  const wbPath = "xl/workbook.xml";
  const names = new Set(listZip(data).map((e) => e.name));
  if (!names.has(wbPath)) throw new Error("Not an XLSX workbook (missing xl/workbook.xml).");
  const parts = readZipText(data, [wbPath, relsPathOf(wbPath)].filter((n) => names.has(n)));
  const wb = parseXml(parts.get(wbPath)!);
  // Part names say nothing about the order: only the relationships tie a sheet to its part.
  const rels = parseRels(parts.get(relsPathOf(wbPath)), wbPath);
  return {
    sheets: descendants(wb, "sheet").map((s) => ({ name: s.attrs.name ?? "?", part: rels.get(s.attrs["r:id"] ?? "")?.target ?? "" })),
    date1904: ["1", "true"].includes(firstChild(wb, "workbookPr")?.attrs.date1904 ?? ""),
  };
}
export function listXlsxSheets(data: Uint8Array): string[] {
  return workbookSheets(data).sheets.map((s) => s.name);
}
export function datasetFromXlsx(name: string, data: Uint8Array, sheetName?: string): Dataset {
  if (data.length > MAX_BYTES) throw new Error("Workbook too large.");
  const { sheets, date1904 } = workbookSheets(data);
  const wanted = sheetName?.trim().toLowerCase();
  const sheet = wanted ? sheets.find((s) => s.name.toLowerCase() === wanted) ?? sheets[/^\d+$/.test(wanted) ? Number(wanted) - 1 : -1] : sheets[0];
  if (!sheet) throw new Error(`No sheet "${sheetName ?? 1}". Sheets: ${sheets.map((s) => s.name).join(", ")}`);
  const present = new Set(listZip(data).map((e) => e.name));
  if (!present.has(sheet.part)) throw new Error(`Sheet "${sheet.name}" has no cells (a chart sheet, or its part is missing).`);
  const texts = readZipText(data, [sheet.part, "xl/sharedStrings.xml", "xl/styles.xml"].filter((n) => present.has(n)));
  const ss = texts.get("xl/sharedStrings.xml");
  const shared = ss ? descendants(parseXml(ss), "si").map(cellText) : [];
  const dates = dateStyleIndexes(texts.get("xl/styles.xml"));
  const cells: { r: number; c: number; value: CellValue }[] = [];
  let maxRow = -1, maxCol = -1, formulas = 0, errors = 0, row = -1;
  const colOf = (ref: string) => { let n = 0; for (const ch of ref.replace(/[^A-Z]/g, "")) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  for (const rowEl of descendants(parseXml(texts.get(sheet.part)!), "row")) {
    row = rowEl.attrs.r ? Number(rowEl.attrs.r) - 1 : row + 1;
    let column = -1;
    for (const c of childrenNamed(rowEl, "c")) {
      column = c.attrs.r ? colOf(c.attrs.r) : column + 1;
      const v = firstChild(c, "v"), is = firstChild(c, "is"), raw = v ? textOf(v) : "";
      if (firstChild(c, "f")) formulas++;
      let value: CellValue = null;
      if (c.attrs.t === "inlineStr") value = is ? cellText(is) : null;
      else if (c.attrs.t === "e") errors++;
      else if (raw === "") value = null;
      else if (c.attrs.t === "s") value = shared[Number(raw)] ?? null;
      else if (c.attrs.t === "b") value = raw === "1";
      else if (c.attrs.t === "str" || c.attrs.t === "d" || !Number.isFinite(Number(raw))) value = raw;
      else value = dates.has(Number(c.attrs.s ?? -1)) ? serialToIso(Number(raw), date1904) : Number(raw);
      if (value === null || row < 0 || column < 0) continue;
      cells.push({ r: row, c: column, value });
      maxRow = Math.max(maxRow, row); maxCol = Math.max(maxCol, column);
    }
  }
  if (maxRow < 0) throw new Error(`Sheet "${sheet.name}" is empty.`);
  // Checked before the table is built: one far-away cell must not allocate a huge grid.
  if (maxCol + 1 > MAX_COLUMNS || maxRow > MAX_ROWS) throw new Error(`Sheet "${sheet.name}" is too large (${maxRow + 1} rows, ${maxCol + 1} columns; at most ${MAX_ROWS} and ${MAX_COLUMNS}).`);
  const table: CellValue[][] = Array.from({ length: maxRow + 1 }, () => Array.from({ length: maxCol + 1 }, () => null));
  for (const { r, c, value } of cells) table[r][c] = value;
  const warnings: string[] = [];
  if (formulas) warnings.push(`${formulas} formula cells: cached values used; formulas are not recalculated.`);
  if (errors) warnings.push(`${errors} error cells (such as #N/A) were read as missing values.`);
  const first = table[0].map((v) => String(v ?? ""));
  const header = looksHeader(first, table[1]?.map((v) => String(v ?? "")));
  return makeDataset(name, `xlsx sheet "${sheet.name}"`,
    header ? first : Array.from({ length: maxCol + 1 }, (_, i) => `column_${i + 1}`),
    header ? table.slice(1) : table, warnings);
}
/** Text of a shared or inline string, without phonetic guides (rPh). */
function cellText(el: XmlElement): string {
  return el.children.map((n) => typeof n === "string" || n.name === "rPh" ? "" : n.name === "t" ? textOf(n) : cellText(n)).join("");
}

/** SQLite: read-only via node:sqlite when the runtime provides it. */
export function sqliteAvailable(): boolean {
  try { createRequire(import.meta.url)("node:sqlite"); return true; } catch { return false; }
}
const WRITE_RE = /\b(insert|update|delete|drop|alter|create|replace(?!\s*\()|vacuum|attach|detach|pragma|reindex|truncate)\b/i;
/** The query without comments, string values and quoted names, for the checks below. */
const sqlSkeleton = (sql: string) =>
  sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g, (m) => (/^(--|\/\*)/.test(m) ? " " : "''"));
export function validateSelectQuery(sql: string): string {
  const trimmed = sql.trim().replace(/;+\s*$/, "");
  if (!trimmed) throw new Error("Empty query.");
  const bare = sqlSkeleton(trimmed).trim();
  if (bare.replace(/;\s*$/, "").includes(";")) throw new Error("Only a single SELECT statement is allowed.");
  if (!/^(select|with)\b/i.test(bare)) throw new Error("Only read-only SELECT queries are allowed.");
  if (WRITE_RE.test(bare)) throw new Error("Write/DDL keywords are blocked in read-only queries.");
  return trimmed;
}
interface SqliteDb {
  prepare(sql: string): {
    all(...p: unknown[]): Record<string, unknown>[];
    iterate(...p: unknown[]): Iterable<Record<string, unknown>>;
    columns(): { name: string }[];
    setReadBigInts(on: boolean): void;
  };
  close(): void;
}
function openReadOnly(path: string): SqliteDb {
  let mod: { DatabaseSync: new (p: string, o: object) => SqliteDb };
  try { mod = createRequire(import.meta.url)("node:sqlite"); }
  catch { throw new Error("SQLite engine (node:sqlite) is not available in this runtime."); }
  return new mod.DatabaseSync(path, { readOnly: true });
}
export function inspectSqlite(path: string): { tables: { name: string; rows: number; columns: string[] }[] } {
  const db = openReadOnly(path);
  try {
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
      .map((r) => String(r.name));
    return {
      tables: tables.map((name) => {
        const cols = db.prepare(`PRAGMA table_info("${name.replace(/"/g, '""')}")`).all()
          .map((r) => `${r.name}:${r.type || "ANY"}`);
        const count = db.prepare(`SELECT COUNT(*) AS n FROM "${name.replace(/"/g, '""')}"`).all()[0];
        return { name, rows: Number(count.n), columns: cols };
      }),
    };
  } finally { db.close(); }
}
export function querySqlite(path: string, sql: string, params: CellValue[] = [], limit = 10_000): Dataset {
  const safe = validateSelectQuery(sql);
  const db = openReadOnly(path);
  try {
    const statement = db.prepare(safe);
    statement.setReadBigInts(true); // otherwise integers beyond 2^53 throw
    const headers = statement.columns().map((c) => c.name);
    const rows: CellValue[][] = [];
    for (const r of statement.iterate(...params)) {
      if (rows.length >= limit) throw new Error(`Query returned more than ${limit} rows; add LIMIT/filters.`);
      rows.push(headers.map((h) => sqlValue(r[h])));
    }
    return makeDataset("sqlite query", `sqlite read-only: ${safe.slice(0, 120)}`, headers, rows);
  } finally { db.close(); }
}

function sqlValue(v: unknown): CellValue {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") return Number.isSafeInteger(Number(v)) ? Number(v) : String(v);
  if (v instanceof Uint8Array) return `[blob, ${v.length} bytes]`;
  return typeof v === "number" || typeof v === "string" ? v : String(v);
}

/** Export to a new workbook via the Phase 3 writer; original untouched. */
export function datasetToXlsx(d: Dataset): Uint8Array {
  return createXlsx({
    title: d.name, pageNumbers: false, blocks: [],
    sheets: [{
      name: d.name.replace(/[\\/?*[\]:]/g, " ").trim().slice(0, 31) || "Data", rows: [],
      values: [d.columns.map((c) => c.name), ...d.rows.map((r) => d.columns.map((c) => r[c.name]))],
    }],
  });
}
