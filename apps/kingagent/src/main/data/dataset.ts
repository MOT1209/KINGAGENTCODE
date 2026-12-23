/** Phase 4 typed data engine. Deterministic operations only: the model may
 * plan, this engine calculates. Source datasets are never mutated. */
import type { CellValue, ColumnType, Dataset, DatasetProfile } from "../../shared/data";

export const MAX_ROWS = 200_000;
export const MAX_COLUMNS = 500;
export const MAX_BYTES = 64 * 1024 * 1024;

/** Smallest and largest value; a spread into Math.min/max overflows the stack on large columns. */
export function extent(nums: readonly number[]): { min: number; max: number } {
  let min = Infinity, max = -Infinity;
  for (const n of nums) { if (n < min) min = n; if (n > max) max = n; }
  return { min, max };
}
const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const GROUPED = /^[+-]?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/;
/** Arabic and Persian digits and separators as ASCII, without direction marks. */
const asciiNumber = (text: string): string =>
  text.replace(/[\u200e\u200f\u061c]/g, "").trim()
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) & 0xf))
    .replace(/\u066b/g, ".").replace(/\u066c/g, ",").replace(/^\u2212/, "-");
/** The number a text spells, in the form Number() reads; null when it is not a number. */
function numberText(text: string): string | null {
  const t = asciiNumber(text);
  if (GROUPED.test(t)) return t.replace(/,/g, "");
  return NUMERIC.test(t) ? t : null;
}
/** "1,234" is 1234 or, with a decimal comma, 1.234. A second group, a decimal point or the Arabic separator settles it. */
const hasOpenComma = (v: CellValue) => typeof v === "string" && /^[+-]?\d+,\d{3}$/.test(asciiNumber(v)) && !v.includes("\u066c");
const settlesComma = (v: CellValue) => typeof v === "string" && GROUPED.test(asciiNumber(v)) && !hasOpenComma(v);
/** Digits that name something rather than count it: a number would lose zeros, a + or digits. */
function isIdentifier(text: string): boolean {
  const t = numberText(text) ?? "";
  return /^\+/.test(t) || /^-?0\d/.test(t) || (/^-?\d+$/.test(t) && !Number.isSafeInteger(Number(t)));
}
export const isNumeric = (v: CellValue) => typeof v === "number" || (typeof v === "string" && numberText(v) !== null);

export function inferType(values: CellValue[]): ColumnType {
  const present = values.filter((v) => v !== null && v !== "");
  if (!present.length) return "null";
  if (present.every(isNumeric)) return present.some((v) => typeof v === "string" && isIdentifier(v)) ? "string" : "number";
  if (present.every((v) => typeof v === "boolean" || /^(true|false)$/i.test(String(v)))) return "boolean";
  if (present.every((v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}([T ]|$)/.test(v) && !Number.isNaN(Date.parse(v)))) return "date";
  return "string";
}
export function coerce(v: CellValue, type: ColumnType): CellValue {
  if (v === null || v === "") return null;
  if (type === "number") {
    const n = typeof v === "string" ? Number(numberText(v) ?? NaN) : Number(v);
    return Number.isFinite(n) ? n : null;
  }
  if (type === "boolean") return typeof v === "boolean" ? v : /^true$/i.test(String(v));
  return String(v);
}
/** decimalComma: the source usually writes decimals with a comma, so an unclear "1,234" stays text. */
export function makeDataset(name: string, source: string, headers: string[],
  rawRows: CellValue[][], warnings: string[] = [], decimalComma = false): Dataset {
  if (headers.length > MAX_COLUMNS) throw new Error(`Too many columns (${headers.length} > ${MAX_COLUMNS}).`);
  if (rawRows.length > MAX_ROWS) throw new Error(`Too many rows (${rawRows.length} > ${MAX_ROWS}).`);
  const seen = new Map<string, number>();
  const names = headers.map((h, i) => {
    let n = (h || `column_${i + 1}`).trim() || `column_${i + 1}`;
    const c = (seen.get(n) ?? 0) + 1; seen.set(n, c);
    if (c > 1) { warnings.push(`Duplicate header "${n}" renamed.`); n = `${n}_${c}`; }
    return n;
  });
  const unclear = new Set<string>();
  const columns = names.map((n, i) => {
    const values = rawRows.map((r) => r[i] ?? null);
    const type = inferType(values);
    if (type !== "number" || !values.some(hasOpenComma) || values.some(settlesComma)) return { name: n, type };
    unclear.add(n);
    return { name: n, type: decimalComma ? "string" as const : type };
  });
  if (unclear.size) {
    const list = [...unclear].join(", ");
    warnings.push(decimalComma
      ? `Kept as text because 1,234 can mean 1234 or 1.234 in this file; ask which is meant: ${list}. Converting to number reads 1234.`
      : `Commas were read as thousands separators: ${list}. If the file uses decimal commas, these numbers are wrong.`);
  }
  const ids = columns.filter((c, i) => c.type === "string" && !unclear.has(c.name) && rawRows.every((r) => (r[i] ?? "") === "" || isNumeric(r[i] ?? null)));
  if (ids.length) warnings.push(`Kept as text because numbers would lose digits (leading zeros, + or more than 15 digits): ${ids.map((c) => c.name).join(", ")}.`);
  const rows = rawRows.map((r) => Object.fromEntries(columns.map((c, i) => [c.name, coerce(r[i] ?? null, c.type)])));
  return { name, columns, rows, source, history: [`loaded ${rows.length} rows from ${source}`], warnings };
}
const clone = (d: Dataset, rows: Dataset["rows"], note: string, columns = d.columns): Dataset =>
  ({ ...d, columns, rows, history: [...d.history, note] });
function col(d: Dataset, name: string) {
  const c = d.columns.find((x) => x.name === name);
  if (!c) throw new Error(`Unknown column "${name}". Columns: ${d.columns.map((x) => x.name).join(", ")}`);
  return c;
}
/** Arithmetic on a text column would silently give nothing, so it is refused. */
function numericCol(d: Dataset, name: string) {
  const c = col(d, name);
  if (c.type !== "number" && c.type !== "null") throw new Error(`Column "${name}" is not numeric (type ${c.type}). Convert it to number first.`);
  return c;
}
export function profileDataset(d: Dataset): DatasetProfile {
  const keys = d.rows.map((r) => JSON.stringify(d.columns.map((c) => r[c.name])));
  const duplicateRows = keys.length - new Set(keys).size;
  return {
    name: d.name, rowCount: d.rows.length, columnCount: d.columns.length, duplicateRows,
    warnings: [...d.warnings],
    columns: d.columns.map((c) => {
      const vals = d.rows.map((r) => r[c.name]);
      const present = vals.filter((v) => v !== null);
      const freq = new Map<string, number>();
      for (const v of present) freq.set(String(v), (freq.get(String(v)) ?? 0) + 1);
      const nums = present.filter((v): v is number => typeof v === "number").sort((a, b) => a - b);
      return {
        name: c.name, type: c.type, count: present.length, missing: vals.length - present.length,
        distinct: freq.size,
        ...(nums.length ? {
          min: nums[0], max: nums[nums.length - 1],
          mean: nums.reduce((a, b) => a + b, 0) / nums.length,
          median: nums.length % 2 ? nums[(nums.length - 1) / 2] : (nums[nums.length / 2 - 1] + nums[nums.length / 2]) / 2,
        } : {}),
        topValues: [...freq].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([value, count]) => ({ value, count })),
      };
    }),
  };
}
export type FilterOp = "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "contains" | "is_null" | "not_null";
export function filterDataset(d: Dataset, column: string, op: FilterOp, value?: CellValue): Dataset {
  const c = col(d, column);
  const nullTest = op === "is_null" || op === "not_null";
  // Compare in the column's own type, so "10" finds 10.
  if (!nullTest && op !== "contains" && value !== undefined && value !== null) {
    const typed = coerce(value, c.type === "null" ? "string" : c.type);
    if (typed === null) throw new Error(`"${String(value)}" is not a ${c.type}, the type of column "${column}".`);
    value = typed;
  }
  const rows = d.rows.filter((r) => {
    const v = r[column];
    switch (op) {
      case "is_null": return v === null;
      case "not_null": return v !== null;
      case "eq": return v === value;
      case "ne": return v !== value;
      case "contains": return v !== null && String(v).toLowerCase().includes(String(value ?? "").toLowerCase());
      default: {
        if (v === null || value === null || value === undefined) return false;
        const a = typeof v === "number" && typeof value === "number" ? v : String(v);
        const b = typeof v === "number" && typeof value === "number" ? value : String(value);
        return op === "gt" ? a > b : op === "gte" ? a >= b : op === "lt" ? a < b : a <= b;
      }
    }
  });
  return clone(d, rows, `filter ${column} ${op} ${JSON.stringify(value)}: ${d.rows.length} -> ${rows.length} rows`);
}
export function sortDataset(d: Dataset, column: string, dir: "asc" | "desc" = "asc"): Dataset {
  col(d, column);
  const rows = [...d.rows].sort((a, b) => {
    const x = a[column], y = b[column];
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
    return dir === "asc" ? c : -c;
  });
  return clone(d, rows, `sort by ${column} ${dir}`);
}
export type AggFn = "count" | "sum" | "mean" | "min" | "max";
export function aggregateDataset(d: Dataset, groupBy: string[], measures: { column: string; fn: AggFn; as?: string }[]): Dataset {
  groupBy.forEach((g) => col(d, g));
  measures.forEach((m) => { if (m.fn !== "count") numericCol(d, m.column); });
  const groups = new Map<string, Dataset["rows"]>();
  for (const r of d.rows) {
    const k = JSON.stringify(groupBy.map((g) => r[g]));
    const group = groups.get(k);
    if (group) group.push(r); else groups.set(k, [r]);
  }
  const outCols = [...groupBy.map((g) => col(d, g)),
    ...measures.map((m) => ({ name: m.as ?? `${m.fn}_${m.column}`, type: "number" as const }))];
  if (new Set(outCols.map((c) => c.name)).size < outCols.length) throw new Error(`Two result columns have the same name: ${outCols.map((c) => c.name).join(", ")}. Set "as".`);
  if (!groupBy.length && !groups.size) groups.set("[]", []);
  const rows = [...groups.values()].map((rs) => {
    const out: Record<string, CellValue> = {};
    groupBy.forEach((g) => { out[g] = rs[0][g]; });
    for (const m of measures) {
      const name = m.as ?? `${m.fn}_${m.column}`;
      if (m.fn === "count") { out[name] = rs.length; continue; }
      const nums = rs.map((r) => r[m.column]).filter((v): v is number => typeof v === "number");
      out[name] = !nums.length ? null
        : m.fn === "sum" ? nums.reduce((a, b) => a + b, 0)
        : m.fn === "mean" ? nums.reduce((a, b) => a + b, 0) / nums.length
        : m.fn === "min" ? extent(nums).min : extent(nums).max;
    }
    return out;
  });
  return clone(d, rows, `aggregate by [${groupBy.join(", ")}]: ${rows.length} groups`, outCols);
}
export function joinDatasets(left: Dataset, right: Dataset, leftKey: string, rightKey: string,
  how: "inner" | "left" = "inner"): Dataset {
  // Keys of different types (1 and "1") are compared as text; a missing key matches nothing.
  const sameType = col(left, leftKey).type === col(right, rightKey).type;
  const keyOf = (v: CellValue) => JSON.stringify(sameType ? v : String(v));
  const idx = new Map<string, Dataset["rows"]>();
  for (const r of right.rows) {
    if (r[rightKey] === null) continue;
    const k = keyOf(r[rightKey]), group = idx.get(k);
    if (group) group.push(r); else idx.set(k, [r]);
  }
  const rightCols = right.columns.filter((c) => c.name !== rightKey)
    .map((c) => ({ ...c, name: left.columns.some((l) => l.name === c.name) ? `${c.name}_right` : c.name, orig: c.name }));
  const rows: Dataset["rows"] = [];
  for (const l of left.rows) {
    const matches = l[leftKey] === null ? [] : idx.get(keyOf(l[leftKey])) ?? [];
    if (!matches.length && how === "left") {
      rows.push({ ...l, ...Object.fromEntries(rightCols.map((c) => [c.name, null])) });
    }
    for (const m of matches) {
      rows.push({ ...l, ...Object.fromEntries(rightCols.map((c) => [c.name, m[c.orig]])) });
      if (rows.length > MAX_ROWS) throw new Error("Join result exceeds row limit.");
    }
  }
  return clone(left, rows, `${how} join on ${leftKey}=${rightKey}: ${rows.length} rows`,
    [...left.columns, ...rightCols.map(({ name, type }) => ({ name, type }))]);
}
export function deduplicateDataset(d: Dataset, columns?: string[]): Dataset {
  const cols = columns?.length ? columns : d.columns.map((c) => c.name);
  cols.forEach((c) => col(d, c));
  const seen = new Set<string>(); const rows: Dataset["rows"] = [];
  for (const r of d.rows) {
    const k = JSON.stringify(cols.map((c) => r[c]));
    if (!seen.has(k)) { seen.add(k); rows.push(r); }
  }
  return clone(d, rows, `deduplicate on [${cols.join(", ")}]: removed ${d.rows.length - rows.length}`);
}
export function cleanDataset(d: Dataset, opts: { trim?: boolean; dropAllNullRows?: boolean } = {}): Dataset {
  let rows = d.rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) =>
    [k, opts.trim !== false && typeof v === "string" ? v.trim() || null : v])));
  const before = rows.length;
  if (opts.dropAllNullRows) rows = rows.filter((r) => Object.values(r).some((v) => v !== null));
  return clone(d, rows, `clean: trimmed strings${opts.dropAllNullRows ? `, dropped ${before - rows.length} all-null rows` : ""}`);
}
export function convertColumnType(d: Dataset, column: string, type: ColumnType): Dataset {
  col(d, column);
  let lost = 0;
  const rows = d.rows.map((r) => {
    const v = coerce(r[column], type);
    if (r[column] !== null && v === null) lost++;
    return { ...r, [column]: v };
  });
  const out = clone(d, rows, `convert ${column} to ${type}: ${lost} values became null`,
    d.columns.map((c) => c.name === column ? { ...c, type } : c));
  if (lost) out.warnings = [...d.warnings, `${lost} values in ${column} could not convert to ${type} and became null.`];
  return out;
}
/** Safe arithmetic calculate: column op (column|constant). No eval, no code. */
export function calculateColumn(d: Dataset, as: string, left: string,
  op: "+" | "-" | "*" | "/", right: string | number): Dataset {
  numericCol(d, left); if (typeof right === "string") numericCol(d, right);
  const rows = d.rows.map((r) => {
    const a = r[left], b = typeof right === "string" ? r[right] : right;
    const v = typeof a === "number" && typeof b === "number"
      ? op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : b === 0 ? null : a / b
      : null;
    return { ...r, [as]: v };
  });
  return clone(d, rows, `calculate ${as} = ${left} ${op} ${right}`,
    [...d.columns.filter((c) => c.name !== as), { name: as, type: "number" }]);
}
export function compareDatasets(a: Dataset, b: Dataset): {
  onlyInA: string[]; onlyInB: string[]; rowDelta: number; typeChanges: string[];
} {
  const an = new Set(a.columns.map((c) => c.name)), bn = new Set(b.columns.map((c) => c.name));
  return {
    onlyInA: [...an].filter((c) => !bn.has(c)), onlyInB: [...bn].filter((c) => !an.has(c)),
    rowDelta: b.rows.length - a.rows.length,
    typeChanges: a.columns.filter((c) => bn.has(c.name) && b.columns.find((x) => x.name === c.name)!.type !== c.type)
      .map((c) => `${c.name}: ${c.type} -> ${b.columns.find((x) => x.name === c.name)!.type}`),
  };
}
/** Text a spreadsheet would run as a formula gets a leading '; numbers and phone numbers stay as they are. */
const neutral = (v: string) => /^[=+\-@\t\r]/.test(v) && !/^[+-][\d\s().-]+$/.test(v) ? `'${v}` : v;
export function datasetToCsv(d: Dataset): string {
  const esc = (v: CellValue) => {
    if (v === null) return "";
    const text = typeof v === "string" ? neutral(v) : String(v);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [d.columns.map((c) => esc(c.name)).join(","),
    ...d.rows.map((r) => d.columns.map((c) => esc(r[c.name])).join(","))].join("\n") + "\n";
}
