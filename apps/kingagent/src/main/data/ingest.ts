/** Phase 4 ingestion: CSV, XLSX (reusing zip/xml readers), SQLite read-only. */
import { createRequire } from "node:module";
import type { CellValue, Dataset } from "../../shared/data";
import { MAX_BYTES, makeDataset } from "./dataset";
import { readZipText, listZip } from "../files/zip";
import { createXlsx } from "../documents/writers";
import { parseXml, descendants, childrenNamed, firstChild, textOf } from "../files/xml";

function decodeBytes(data: Uint8Array): { text: string; encoding: string } {
  if (data.length > MAX_BYTES) throw new Error(`File too large (${data.length} > ${MAX_BYTES} bytes).`);
  if (data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf)
    return { text: new TextDecoder("utf-8").decode(data.subarray(3)), encoding: "utf-8-bom" };
  try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(data), encoding: "utf-8" }; }
  catch { return { text: new TextDecoder("windows-1252").decode(data), encoding: "windows-1252 (fallback)" }; }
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
export function datasetFromCsv(name: string, data: Uint8Array): Dataset {
  const { text, encoding } = decodeBytes(data);
  const delimiter = detectDelimiter(text);
  const table = parseCsvText(text, delimiter);
  if (!table.length) throw new Error("CSV file is empty.");
  const header = looksHeader(table[0], table[1]);
  const width = Math.max(...table.map((r) => r.length));
  const headers = header ? table[0] : Array.from({ length: width }, (_, i) => `column_${i + 1}`);
  const body = (header ? table.slice(1) : table).map((r) =>
    Array.from({ length: width }, (_, i) => (r[i] === undefined || r[i] === "" ? null : r[i])));
  return makeDataset(name, `csv (${encoding}, delimiter ${JSON.stringify(delimiter)}${header ? ", header row" : ", no header"})`,
    headers, body);
}

/** XLSX table extraction: cached values, formula cells keep formula noted. */
export function listXlsxSheets(data: Uint8Array): string[] {
  const parts = readZipText(data, ["xl/workbook.xml"]);
  const wb = parts.get("xl/workbook.xml");
  if (!wb) throw new Error("Not an XLSX workbook (missing xl/workbook.xml).");
  return descendants(parseXml(wb), "sheet").map((s) => s.attrs.name ?? "?");
}
export function datasetFromXlsx(name: string, data: Uint8Array, sheetName?: string): Dataset {
  if (data.length > MAX_BYTES) throw new Error("Workbook too large.");
  const names = listZip(data).map((e) => e.name);
  const sheetParts = names.filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort();
  if (!sheetParts.length) throw new Error("Workbook has no worksheet parts.");
  const sheets = listXlsxSheets(data);
  const idx = sheetName ? sheets.findIndex((s) => s.toLowerCase() === sheetName.toLowerCase()) : 0;
  if (idx < 0) throw new Error(`No sheet "${sheetName}". Sheets: ${sheets.join(", ")}`);
  const texts = readZipText(data, [sheetParts[idx], "xl/sharedStrings.xml"]);
  const shared: string[] = [];
  const ss = texts.get("xl/sharedStrings.xml");
  if (ss) for (const si of descendants(parseXml(ss), "si")) shared.push(textOf(si));
  const warnings: string[] = [];
  const grid = new Map<string, CellValue>();
  let maxRow = 0, maxCol = 0, formulas = 0;
  const colOf = (ref: string) => { let n = 0; for (const ch of ref.replace(/\d+/g, "")) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  for (const rowEl of descendants(parseXml(texts.get(sheetParts[idx])!), "row")) {
    for (const c of childrenNamed(rowEl, "c")) {
      const ref = c.attrs.r ?? "";
      const r = Number(ref.replace(/\D/g, "")) - 1, col = colOf(ref);
      if (r < 0 || col < 0) continue;
      const f = firstChild(c, "f"), v = firstChild(c, "v"), is = firstChild(c, "is");
      let value: CellValue = null;
      if (f) formulas++;
      if (c.attrs.t === "s" && v) value = shared[Number(textOf(v))] ?? null;
      else if (c.attrs.t === "inlineStr" && is) value = textOf(is);
      else if (c.attrs.t === "b" && v) value = textOf(v) === "1";
      else if (v) { const n = Number(textOf(v)); value = Number.isFinite(n) ? n : textOf(v); }
      else if (f) value = null;
      grid.set(`${r},${col}`, value);
      maxRow = Math.max(maxRow, r); maxCol = Math.max(maxCol, col);
    }
  }
  if (formulas) warnings.push(`${formulas} formula cells: cached values used; formulas are not recalculated.`);
  const table: CellValue[][] = Array.from({ length: maxRow + 1 }, (_, r) =>
    Array.from({ length: maxCol + 1 }, (_, c) => grid.get(`${r},${c}`) ?? null));
  const first = table[0]?.map((v) => String(v ?? "")) ?? [];
  const header = looksHeader(first, table[1]?.map((v) => String(v ?? "")));
  return makeDataset(name, `xlsx sheet "${sheets[idx]}"`,
    header ? first : Array.from({ length: maxCol + 1 }, (_, i) => `column_${i + 1}`),
    header ? table.slice(1) : table, warnings);
}

/** SQLite: read-only via node:sqlite when the runtime provides it. */
export function sqliteAvailable(): boolean {
  try { createRequire(import.meta.url)("node:sqlite"); return true; } catch { return false; }
}
const WRITE_RE = /\b(insert|update|delete|drop|alter|create|replace|vacuum|attach|detach|pragma|reindex|truncate)\b/i;
export function validateSelectQuery(sql: string): string {
  const trimmed = sql.trim().replace(/;+\s*$/, "");
  if (!trimmed) throw new Error("Empty query.");
  if (trimmed.includes(";")) throw new Error("Only a single SELECT statement is allowed.");
  if (!/^(select|with)\b/i.test(trimmed)) throw new Error("Only read-only SELECT queries are allowed.");
  if (WRITE_RE.test(trimmed)) throw new Error("Write/DDL keywords are blocked in read-only queries.");
  return trimmed;
}
interface SqliteDb {
  prepare(sql: string): { all(...p: unknown[]): Record<string, unknown>[] };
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
    const rows = db.prepare(safe).all(...params);
    if (rows.length > limit) throw new Error(`Query returned more than ${limit} rows; add LIMIT/filters.`);
    const headers = rows.length ? Object.keys(rows[0]) : [];
    return makeDataset("sqlite query", `sqlite read-only: ${safe.slice(0, 120)}`, headers,
      rows.map((r) => headers.map((h) => {
        const v = r[h];
        return typeof v === "number" || typeof v === "string" ? v : v === null ? null : String(v);
      })));
  } finally { db.close(); }
}

/** Export to a new workbook via the Phase 3 writer; original untouched. */
export function datasetToXlsx(d: Dataset): Uint8Array {
  return createXlsx({
    title: d.name, pageNumbers: false,
    blocks: [{ kind: "table", rows: [d.columns.map((c) => c.name),
      ...d.rows.map((r) => d.columns.map((c) => r[c.name] === null ? "" : String(r[c.name])))] }],
    sheets: [{ name: d.name.slice(0, 31) || "Data", rows: [d.columns.map((c) => c.name),
      ...d.rows.map((r) => d.columns.map((c) => r[c.name] === null ? "" : String(r[c.name])))] }],
  });
}
