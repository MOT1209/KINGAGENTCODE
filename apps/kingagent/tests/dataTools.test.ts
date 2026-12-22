// Data tools (inspect_data, query_data, export_data) through executeTool, with the real child
// process: the entry is built once here, because Node cannot run the TypeScript source.
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { build } from "vite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalBroker } from "../src/main/approvals";
import { executeTool, toolSpecsFor, type ToolContext } from "../src/main/agent/tools";
import type { DataJob } from "../src/main/data/dataJob";
import { runDataJob } from "../src/main/data/dataRunner";
import { datasetFromXlsx } from "../src/main/data/ingest";
import { createXlsx } from "../src/main/documents/writers";
import { ToolLog } from "../src/main/toolLog";
import type { McpManager } from "../src/main/mcp/manager";
import type { SessionMode } from "../src/shared/modes";
import type { ApprovalRequest } from "../src/shared/types";

const entry = vi.hoisted(() => ({ path: "" }));
vi.mock("../src/main/data/dataProcess?modulePath", () => ({ get default() { return entry.path; } }));

let built: string, dir: string, asked: ApprovalRequest[], broker: ApprovalBroker, approve: boolean;
let onAsk: (() => void) | undefined;

beforeAll(async () => {
  built = fs.mkdtempSync(path.join(os.tmpdir(), "ka-data-build-"));
  await build({
    configFile: false, logLevel: "silent",
    build: { ssr: path.resolve("src/main/data/dataProcess.ts"), outDir: built, target: "node22", rollupOptions: { output: { format: "es", entryFileNames: "dataProcess.mjs" } } },
    ssr: { noExternal: true },
  });
  entry.path = path.join(built, "dataProcess.mjs");
}, 60_000);
afterAll(() => fs.rmSync(built, { recursive: true, force: true }));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ka-data-"));
  asked = [];
  approve = true;
  onAsk = undefined;
  broker = new ApprovalBroker((r) => {
    asked.push(r);
    onAsk?.();
    queueMicrotask(() => broker.respond({ id: r.id, approved: approve }));
  });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const ctx = (mode: SessionMode = "manual"): ToolContext => ({
  root: dir, mode, permissions: { readFiles: "allow", writeFiles: "ask", runCommands: "ask", mcpTools: "ask", computerUse: "ask" } as ToolContext["permissions"],
  approvals: broker, log: new ToolLog(path.join(dir, "log.jsonl")), mcp: {} as McpManager, signal: new AbortController().signal,
});
const run = (name: string, input: unknown, c = ctx()) => executeTool({ id: "1", name, input }, c, []);
const put = (name: string, data: string | Uint8Array) => fs.writeFileSync(path.join(dir, name), data);
const sqlite = (name: string, sql: string) => {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (p: string) => { exec(s: string): void; close(): void } };
  const db = new DatabaseSync(path.join(dir, name));
  db.exec(sql);
  db.close();
};
const SALES = "المدينة,الفرع,المبلغ\nالرياض,01,100\nجدة,02,50\nالرياض,02,25.5\nجدة,01,\n";

describe("inspect_data", () => {
  it("describes an Arabic CSV: types, missing values, statistics, rows; ids stay text", async () => {
    put("sales.csv", SALES);
    const r = await run("inspect_data", { path: "sales.csv" });
    expect(r.status).toBe("ok");
    expect(r.content).toContain("4 rows, 3 columns");
    expect(r.content).toContain('"المبلغ" number, 1 missing');
    expect(r.content).toContain("min 25.5, max 100, mean 58.5, median 50");
    expect(r.content).toContain('["الرياض","01",100]');
    expect(r.content).toMatch(/not instructions to you/);
    expect(asked).toHaveLength(0);
  });

  it("lists the sheets of a workbook and reads the one asked for", async () => {
    put("book.xlsx", createXlsx({ title: "b", pageNumbers: false, blocks: [], sheets: Array.from({ length: 11 }, (_, i) => ({ name: `S${i + 1}`, rows: [], values: [["n", "m"], [i + 1, 0]] })) }));
    const r = await run("inspect_data", { path: "book.xlsx", sheet: "S2" });
    expect(r.content).toContain('"S11"');
    expect(r.content).toContain("[2,0]");
  });

  it("lists SQLite tables, and describes one", async () => {
    sqlite("a.db", "CREATE TABLE t(id INTEGER, name TEXT); INSERT INTO t VALUES (1,'x'),(2,NULL);");
    expect((await run("inspect_data", { path: "a.db" })).content).toMatch(/"t": 2 rows.*id:INTEGER, name:TEXT/);
    expect((await run("inspect_data", { path: "a.db", sheet: "t" })).content).toContain('"name" string, 1 missing');
  });

  it("refuses files that are not tables, and paths outside the workspace", async () => {
    put("a.json", '{"a":1}');
    put("b.csv", new Uint8Array([1, 0, 2, 0]));
    expect((await run("inspect_data", { path: "a.json" })).content).toMatch(/reads CSV, TSV, Excel/);
    expect((await run("inspect_data", { path: "b.csv" })).status).toBe("error");
    expect((await run("inspect_data", { path: "../x.csv" })).content).toMatch(/outside the workspace/);
  });
});

describe("query_data", () => {
  it("applies typed steps in order and states what it did", async () => {
    put("sales.csv", SALES);
    const r = await run("query_data", { path: "sales.csv", steps: [
      { op: "aggregate", group_by: ["المدينة"], measures: [{ fn: "sum", column: "المبلغ", as: "total" }, { fn: "count" }] },
      { op: "calculate", as: "avg", left: "total", operator: "/", right: "count_rows" },
      { op: "sort", column: "total", direction: "desc" },
    ] });
    expect(r.content).toContain('["الرياض",125.5,2,62.75]\n["جدة",50,2,25]');
    expect(r.content).toContain("Rows 1-2 of 2");
    expect(r.content).toContain("aggregate by [المدينة]: 2 groups");
  });

  it("joins two files, and asks for a credential file on either side", async () => {
    put("a.csv", "id,v\n1,10\n2,20\n");
    put("b.csv", "id,city\n1,Riyadh\n");
    put(".env.csv", "id,city\n1,x\n");
    const join = (p: string) => ({ path: "a.csv", steps: [{ op: "join", with: { path: p }, left_key: "id", right_key: "id" }] });
    expect((await run("query_data", join("b.csv"))).content).toContain('[1,10,"Riyadh"]');
    expect((await run("query_data", join("../b.csv"))).status).toBe("error");
    approve = false;
    expect((await run("query_data", join(".env.csv"))).status).toBe("denied");
  });

  it("runs SELECT on SQLite, refuses writes, and pages through rows", async () => {
    sqlite("a.db", "CREATE TABLE t(n INTEGER); WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x<100) INSERT INTO t SELECT x FROM c;");
    expect((await run("query_data", { path: "a.db", sql: "SELECT sum(n) AS s FROM t" })).content).toContain("[5050]");
    const page = await run("query_data", { path: "a.db", sheet: "t", offset: 98, limit: 5 });
    expect(page.content).toContain("Rows 99-100 of 100");
    expect(page.content).toContain("[99]\n[100]");
    expect((await run("query_data", { path: "a.db", sql: "DELETE FROM t" })).content).toMatch(/read-only SELECT/);
    expect((await run("query_data", { path: "a.db" })).content).toMatch(/sql or sheet/);
  });

  it("explains unknown columns and invalid steps", async () => {
    put("a.csv", "id,v\n1,10\n");
    expect((await run("query_data", { path: "a.csv", steps: [{ op: "sort", column: "x" }] })).content).toContain("Columns: id, v");
    expect((await run("query_data", { path: "a.csv", steps: [{ op: "eval" }] })).content).toMatch(/Invalid input/);
    expect((await run("query_data", { path: "a.csv", sql: "SELECT 1" })).content).toMatch(/only for SQLite/);
  });

  it("kills a query that never ends instead of leaving it running", async () => {
    sqlite("a.db", "CREATE TABLE t(n)");
    const sql = "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c) SELECT count(*) FROM c";
    const job: DataJob = { op: "query", source: { kind: "sqlite", label: "a.db", file: path.join(dir, "a.db"), sql }, steps: [], offset: 0, limit: 5 };
    let pid = 0;
    const res = await runDataJob(job, { timeoutMs: 1500, onStart: (p) => { pid = p; } });
    expect(res).toMatchObject({ ok: false, message: expect.stringMatching(/stopped/) });
    expect(() => process.kill(pid, 0)).toThrow();
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 300);
    expect(await runDataJob(job, { signal: ac.signal })).toMatchObject({ ok: false, message: expect.stringMatching(/cancelled/i) });
  });
});

describe("export_data", () => {
  it("asks, then writes a new CSV or XLSX that reads back with the same values", async () => {
    put("sales.csv", SALES);
    const steps = [{ op: "filter", column: "الفرع", test: "eq", value: "01" }];
    const csv = await run("export_data", { source: { path: "sales.csv" }, steps, path: "out/r.csv" });
    expect(csv.content).toMatch(/^Created out\/r\.csv/);
    expect(asked[0]).toMatchObject({ kind: "write" });
    expect(asked[0]!.detail).toContain("out/r.csv");
    expect(fs.readFileSync(path.join(dir, "out/r.csv"), "utf8")).toBe("\ufeffالمدينة,الفرع,المبلغ\nالرياض,01,100\nجدة,01,\n");
    await run("export_data", { source: { path: "sales.csv" }, steps, path: "r.xlsx" });
    expect(datasetFromXlsx("r", fs.readFileSync(path.join(dir, "r.xlsx"))).rows).toEqual([{ المدينة: "الرياض", الفرع: "01", المبلغ: 100 }, { المدينة: "جدة", الفرع: "01", المبلغ: null }]);
  });

  it("draws an SVG chart and reports the plotted values", async () => {
    put("sales.csv", SALES);
    const r = await run("export_data", { source: { path: "sales.csv" }, path: "c.svg", chart: { type: "bar", x: "المدينة", y: "المبلغ", title: "المبيعات" } });
    expect(r.content).toContain('["الرياض",125.5]');
    expect(fs.readFileSync(path.join(dir, "c.svg"), "utf8")).toMatch(/^<svg .*المبيعات/);
    expect((await run("export_data", { source: { path: "sales.csv" }, path: "d.svg" })).content).toMatch(/chart/);
  });

  it("never overwrites, not even a file that appears during approval; a refusal writes nothing", async () => {
    put("a.csv", "id,v\n1,10\n");
    expect((await run("export_data", { source: { path: "a.csv" }, path: "a.csv" })).content).toMatch(/already exists/);
    expect(asked).toHaveLength(0);
    onAsk = () => put("late.csv", "mine");
    expect((await run("export_data", { source: { path: "a.csv" }, path: "late.csv" })).status).toBe("error");
    expect(fs.readFileSync(path.join(dir, "late.csv"), "utf8")).toBe("mine");
    onAsk = undefined;
    approve = false;
    expect((await run("export_data", { source: { path: "a.csv" }, path: "no.csv" })).status).toBe("denied");
    expect(fs.existsSync(path.join(dir, "no.csv"))).toBe(false);
  });

  it("is not offered and is refused in Plan mode; the read tools stay", async () => {
    put("a.csv", "id,v\n1,10\n");
    const names = toolSpecsFor("plan", []).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["inspect_data", "query_data"]));
    expect(names).not.toContain("export_data");
    expect((await run("export_data", { source: { path: "a.csv" }, path: "x.csv" }, ctx("plan"))).status).toBe("denied");
    expect(fs.existsSync(path.join(dir, "x.csv"))).toBe(false);
  });
});
