/**
 * What inspect_data, query_data and export_data compute, as one plain function. It runs in
 * its own process (dataProcess.ts); results and errors come back as values.
 */
import type { ChartType, ColumnType, CellValue, Dataset } from "../../shared/data";
import { buildChart, chartToSvg } from "./charts";
import {
  MAX_ROWS, aggregateDataset, calculateColumn, convertColumnType, datasetToCsv, deduplicateDataset, filterDataset,
  joinDatasets, profileDataset, sortDataset, type AggFn, type FilterOp,
} from "./dataset";
import { datasetFromCsv, datasetFromXlsx, datasetToXlsx, inspectSqlite, listXlsxSheets, querySqlite } from "./ingest";

export type DataSource = { label: string; sheet?: string; sql?: string; encoding?: string } & (
  | { kind: "csv" | "xlsx"; data: Uint8Array }
  | { kind: "sqlite"; file: string }
);
export type DataStep =
  | { op: "filter"; column: string; test: FilterOp; value?: CellValue }
  | { op: "sort"; column: string; direction?: "asc" | "desc" }
  | { op: "aggregate"; group_by?: string[]; measures: { fn: AggFn; column?: string; as?: string }[] }
  | { op: "join"; right: DataSource; left_key: string; right_key: string; how?: "inner" | "left" }
  | { op: "dedupe"; columns?: string[] }
  | { op: "calculate"; as: string; left: string; operator: "+" | "-" | "*" | "/"; right: string | number }
  | { op: "convert"; column: string; type: Exclude<ColumnType, "null" | "date"> };
export interface ChartInput { type: ChartType; x: string; y?: string; title?: string; units?: string; bins?: number }
export type DataJob =
  | { op: "inspect"; source: DataSource }
  | { op: "query"; source: DataSource; steps: DataStep[]; offset: number; limit: number }
  | { op: "export"; source: DataSource; steps: DataStep[]; format: "csv" | "xlsx" | "svg"; chart?: ChartInput };
export type DataResult =
  | { ok: true; text: string; file?: Uint8Array; summary?: string }
  | { ok: false; message: string };

/** Keeps a result below the 30,000 characters a tool may return, so rows are never cut in the middle. */
const TEXT_BUDGET = 22_000;
const CELL_CHARS = 500;

function load(s: DataSource): Dataset {
  if (s.kind === "sqlite") {
    if (s.sql) return querySqlite(s.file, s.sql, [], MAX_ROWS);
    if (s.sheet) return querySqlite(s.file, `SELECT * FROM "${s.sheet.replace(/"/g, '""')}"`, [], MAX_ROWS);
    throw new Error(`${s.label} is a SQLite database: give sql or sheet (a table name). inspect_data lists the tables.`);
  }
  if (s.sql) throw new Error(`sql is only for SQLite databases; use steps for ${s.label}.`);
  return s.kind === "xlsx" ? datasetFromXlsx(s.label, s.data, s.sheet) : datasetFromCsv(s.label, s.data, s.encoding);
}

function apply(d: Dataset, step: DataStep): Dataset {
  switch (step.op) {
    case "filter": return filterDataset(d, step.column, step.test, step.value);
    case "sort": return sortDataset(d, step.column, step.direction);
    case "aggregate": return aggregateDataset(d, step.group_by ?? [], step.measures.map((m) => ({ ...m, column: m.column ?? "rows" })));
    case "join": {
      const right = load(step.right);
      const out = joinDatasets(d, right, step.left_key, step.right_key, step.how);
      return { ...out, warnings: [...out.warnings, ...right.warnings.map((w) => `${step.right.label}: ${w}`)] };
    }
    case "dedupe": return deduplicateDataset(d, step.columns);
    case "calculate": return calculateColumn(d, step.as, step.left, step.operator, step.right);
    case "convert": return convertColumnType(d, step.column, step.type);
  }
}

const clip = (v: CellValue) => (typeof v === "string" && v.length > CELL_CHARS ? `${v.slice(0, CELL_CHARS)}… (${v.length} characters)` : v);
/** As many lines as fit; `shown` says how many. */
function fit(lines: Iterable<string>, budget: number): { text: string; shown: number } {
  const out: string[] = [];
  let used = 0;
  for (const l of lines) {
    if (used + l.length > budget) break;
    out.push(l);
    used += l.length + 1;
  }
  return { text: out.join("\n"), shown: out.length };
}
function rowsText(d: Dataset, offset: number, limit: number, budget: number): string {
  const names = JSON.stringify(d.columns.map((c) => c.name));
  const part = d.rows.slice(offset, offset + limit);
  const { text, shown } = fit(part.map((r) => JSON.stringify(d.columns.map((c) => clip(r[c.name] ?? null)))), budget);
  const range = shown ? `Rows ${offset + 1}-${offset + shown} of ${d.rows.length}` : `No rows shown of ${d.rows.length}`;
  return `${range}${shown < part.length ? " (stopped early: the rows are long; continue with offset)" : ""}\n${names}\n${text}`;
}
const about = (d: Dataset) => [...d.history.map((h) => `Step: ${h.slice(0, 300)}`), ...d.warnings.slice(0, 20).map((w) => `Warning: ${w.slice(0, 500)}`)].join("\n");
const stat = (n?: number) => (n === undefined ? "" : String(Number(n.toPrecision(12))));

function inspect(s: DataSource): string {
  if (s.kind === "sqlite" && !s.sheet && !s.sql) {
    const { tables } = inspectSqlite(s.file);
    const { text, shown } = fit(tables.map((t) => `${JSON.stringify(t.name)}: ${t.rows} rows; columns ${t.columns.join(", ")}`), TEXT_BUDGET);
    return `SQLite database, ${tables.length} tables${shown < tables.length ? ` (first ${shown} shown)` : ""}\n${text}`;
  }
  const sheets = s.kind === "xlsx" ? `Sheets: ${JSON.stringify(listXlsxSheets(s.data)).slice(0, 4000)}\n` : "";
  let d: Dataset;
  try {
    d = load(s);
  } catch (err) {
    if (!sheets) throw err;
    throw new Error(`${(err as Error).message}\n${sheets}`, { cause: err });
  }
  const p = profileDataset(d);
  const columns = fit(
    p.columns.map((c) => {
      const nums = c.min === undefined ? "" : `, min ${stat(c.min)}, max ${stat(c.max)}, mean ${stat(c.mean)}, median ${stat(c.median)}`;
      const top = c.distinct < c.count ? `, most frequent ${c.topValues.slice(0, 3).map((t) => `${JSON.stringify(clip(t.value.slice(0, 80)))} (${t.count})`).join(", ")}` : "";
      return `${JSON.stringify(c.name)} ${c.type}, ${c.missing} missing, ${c.distinct} distinct${nums}${top}`;
    }),
    TEXT_BUDGET / 2,
  );
  return [
    `${sheets}${p.rowCount} rows, ${p.columnCount} columns, ${p.duplicateRows} duplicate rows`,
    about(d),
    `Columns${columns.shown < p.columnCount ? ` (first ${columns.shown} of ${p.columnCount})` : ""}:\n${columns.text}`,
    rowsText(d, 0, 5, TEXT_BUDGET / 4),
  ].join("\n\n");
}

export function handle(job: DataJob): DataResult {
  try {
    if (job.op === "inspect") return { ok: true, text: inspect(job.source) };
    const d = job.steps.reduce(apply, load(job.source));
    if (job.op === "query") return { ok: true, text: `${about(d)}\n\n${rowsText(d, job.offset, job.limit, TEXT_BUDGET)}` };
    const size = `${d.rows.length} × ${d.columns.length}`;
    if (job.format === "svg") {
      if (!job.chart) throw new Error("An .svg file needs chart (type, x and usually y).");
      const c = buildChart(d, job.chart.type, job.chart.x, job.chart.y, job.chart);
      const points = fit(c.points.map((p) => JSON.stringify([p.x, p.y])), TEXT_BUDGET / 2);
      return {
        ok: true, file: new TextEncoder().encode(chartToSvg(c)), summary: `${c.type}: ${c.title} (${c.points.length})`,
        text: [about(d), `Chart: ${c.aggregation}`, ...c.limitations.map((l) => `Warning: ${l}`), `Plotted values (${points.shown} of ${c.points.length} listed):`, points.text].join("\n"),
      };
    }
    // The byte order mark makes Excel read the CSV as UTF-8 (Arabic text otherwise turns into symbols).
    const file = job.format === "csv" ? new TextEncoder().encode(`\ufeff${datasetToCsv(d)}`) : datasetToXlsx(d);
    return { ok: true, file, summary: size, text: `${about(d)}\n\n${rowsText(d, 0, 5, TEXT_BUDGET / 4)}` };
  } catch (err) {
    return { ok: false, message: (err as Error)?.message ?? String(err) };
  }
}
