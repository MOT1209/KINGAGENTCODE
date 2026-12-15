/** Phase 4 typed data engine. Deterministic operations only: the model may
 * plan, this engine calculates. Source datasets are never mutated. */
import type { CellValue, ColumnType, Dataset, DatasetProfile } from "../../shared/data";

export const MAX_ROWS = 200_000;
export const MAX_COLUMNS = 500;
export const MAX_BYTES = 64 * 1024 * 1024;

export function inferType(values: CellValue[]): ColumnType {
  const present = values.filter((v) => v !== null && v !== "");
  if (!present.length) return "null";
  if (present.every((v) => typeof v === "number" || (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))))) return "number";
  if (present.every((v) => typeof v === "boolean" || /^(true|false)$/i.test(String(v)))) return "boolean";
  if (present.every((v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}([T ]|$)/.test(v) && !Number.isNaN(Date.parse(v)))) return "date";
  return "string";
}
export function coerce(v: CellValue, type: ColumnType): CellValue {
  if (v === null || v === "") return null;
  if (type === "number") { const n = Number(v); return Number.isFinite(n) ? n : null; }
  if (type === "boolean") return typeof v === "boolean" ? v : /^true$/i.test(String(v));
  return String(v);
}
export function makeDataset(name: string, source: string, headers: string[],
  rawRows: CellValue[][], warnings: string[] = []): Dataset {
  if (headers.length > MAX_COLUMNS) throw new Error(`Too many columns (${headers.length} > ${MAX_COLUMNS}).`);
  if (rawRows.length > MAX_ROWS) throw new Error(`Too many rows (${rawRows.length} > ${MAX_ROWS}).`);
  const seen = new Map<string, number>();
  const names = headers.map((h, i) => {
    let n = (h || `column_${i + 1}`).trim() || `column_${i + 1}`;
    const c = (seen.get(n) ?? 0) + 1; seen.set(n, c);
    if (c > 1) { warnings.push(`Duplicate header "${n}" renamed.`); n = `${n}_${c}`; }
    return n;
  });
  const columns = names.map((n, i) => ({ name: n, type: inferType(rawRows.map((r) => r[i] ?? null)) }));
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
  col(d, column);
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
    if (x === null) return 1; if (y === null) return -1;
    const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
    return dir === "asc" ? c : -c;
  });
  return clone(d, rows, `sort by ${column} ${dir}`);
}
export type AggFn = "count" | "sum" | "mean" | "min" | "max";
export function aggregateDataset(d: Dataset, groupBy: string[], measures: { column: string; fn: AggFn; as?: string }[]): Dataset {
  groupBy.forEach((g) => col(d, g));
  measures.forEach((m) => { if (m.fn !== "count") col(d, m.column); });
  const groups = new Map<string, Dataset["rows"]>();
  for (const r of d.rows) {
    const k = JSON.stringify(groupBy.map((g) => r[g]));
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const outCols = [...groupBy.map((g) => col(d, g)),
    ...measures.map((m) => ({ name: m.as ?? `${m.fn}_${m.column}`, type: "number" as const }))];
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
        : m.fn === "min" ? Math.min(...nums) : Math.max(...nums);
    }
    return out;
  });
  return clone(d, rows, `aggregate by [${groupBy.join(", ")}]: ${rows.length} groups`, outCols);
}
export function joinDatasets(left: Dataset, right: Dataset, leftKey: string, rightKey: string,
  how: "inner" | "left" = "inner"): Dataset {
  col(left, leftKey); col(right, rightKey);
  const idx = new Map<string, Dataset["rows"]>();
  for (const r of right.rows) {
    const k = JSON.stringify(r[rightKey]);
    idx.set(k, [...(idx.get(k) ?? []), r]);
  }
  const rightCols = right.columns.filter((c) => c.name !== rightKey)
    .map((c) => ({ ...c, name: left.columns.some((l) => l.name === c.name) ? `${c.name}_right` : c.name, orig: c.name }));
  const rows: Dataset["rows"] = [];
  for (const l of left.rows) {
    const matches = idx.get(JSON.stringify(l[leftKey])) ?? [];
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
  col(d, left); if (typeof right === "string") col(d, right);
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
export function datasetToCsv(d: Dataset): string {
  const esc = (v: CellValue) => v === null ? "" : /[",\n\r]/.test(String(v))
    ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  return [d.columns.map((c) => esc(c.name)).join(","),
    ...d.rows.map((r) => d.columns.map((c) => esc(r[c.name])).join(","))].join("\n") + "\n";
}
