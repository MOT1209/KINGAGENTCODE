// Task list, saved notes, parallel reads and the tables shown under an answer.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/main/data/dataJob";
import { AgentManager, type TurnGate } from "../src/main/agent/manager";
import { ApprovalBroker } from "../src/main/approvals";
import { McpManager } from "../src/main/mcp/manager";
import { SessionStore } from "../src/main/sessions";
import { defaultSettings, normalizeSettings } from "../src/main/settings";
import { ToolLog } from "../src/main/toolLog";
import { resolveLaunch } from "../src/rea/main/reaLauncher";
import { latestTasks, parseResultTable, turnCharts, turnTables } from "../src/renderer/src/transcriptFold";
import type { ApprovalRequest, TranscriptItem } from "../src/shared/types";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-extra-"));
  fs.writeFileSync(path.join(dir, "a.txt"), "A");
  fs.writeFileSync(path.join(dir, "b.txt"), "B");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

async function run(batches: Array<Array<{ name: string; input: unknown }>>, opts: { approve?: boolean; memory?: string } = {}) {
  const settings = defaultSettings();
  settings.activeProviderId = "ollama";
  if (opts.memory) settings.memory = opts.memory;
  const systems: string[] = [];
  const asked: ApprovalRequest[] = [];
  const approvals: ApprovalBroker = new ApprovalBroker((r) => {
    asked.push(r);
    queueMicrotask(() => approvals.respond({ id: r.id, approved: opts.approve ?? true }));
  });
  const order: string[] = [];
  let n = 0;
  const gate = (async () => {
    const calls = batches.shift();
    return { stop: calls ? "tool_use" : "end", toolCalls: (calls ?? []).map((c) => ({ id: `c${n++}`, ...c })) };
  }) as unknown as TurnGate;
  const agent = new AgentManager({
    sessions: new SessionStore(path.join(dir, "sessions")),
    approvals,
    log: new ToolLog(path.join(dir, "logs")),
    mcp: new McpManager(() => {}, "test", resolveLaunch),
    getSettings: () => settings,
    getSecret: () => undefined,
    addMemory: (note, project) => {
      if (project) settings.projectMemory = { [project]: `- ${note}` };
      else settings.memory = [settings.memory, `- ${note}`].filter(Boolean).join("\n");
    },
    emit: (e) => {
      if (e.type === "transcript" && e.item.kind === "tool") order.push(`${e.item.name}:${e.item.status}`);
    },
    turnGate: gate,
    onSystemPrompt: (s) => systems.push(s),
  });
  const s = agent.create(dir, "manual");
  await agent.send(s.id, "go");
  return { transcript: agent.load(s.id).transcript, settings, asked, order, systems };
}
const read = (p: string) => ({ name: "read_file", input: { path: p } });
const outputs = (t: TranscriptItem[]) => t.flatMap((i) => (i.kind === "tool" ? [i.output ?? ""] : []));

describe("parallel reads", () => {
  it("starts reads of one batch together and keeps their order", async () => {
    const { transcript, order } = await run([[read("a.txt"), read("b.txt")]]);
    expect(order).toEqual(["read_file:running", "read_file:running", "read_file:ok", "read_file:ok"]);
    expect(outputs(transcript)[0]).toContain("A");
    expect(outputs(transcript)[1]).toContain("B");
  });
  it("reads one by one when one of them needs approval", async () => {
    fs.writeFileSync(path.join(dir, ".env"), "K=1");
    const { order, asked } = await run([[read("a.txt"), read(".env")]]);
    expect(order).toEqual(["read_file:running", "read_file:ok", "read_file:running", "read_file:ok"]);
    expect(asked).toHaveLength(1);
  });
});

describe("saved notes and tasks", () => {
  it("saves a note only after approval, and gives saved notes to the model", async () => {
    const ok = await run([[{ name: "remember", input: { note: "answers in Arabic", scope: "all" } }]]);
    expect(ok.asked.map((a) => a.detail)).toEqual(["answers in Arabic"]);
    expect(ok.settings.memory).toBe("- answers in Arabic");
    const no = await run([[{ name: "remember", input: { note: "x" } }]], { approve: false, memory: "- prefers tables" });
    expect(no.settings.memory).toBe("- prefers tables");
    expect(no.systems[0]).toContain("prefers tables");
  });
  it("keeps a note with its project unless it is meant for all", async () => {
    const r = await run([[{ name: "remember", input: { note: "uses tabs" } }]]);
    expect(r.settings.projectMemory).toEqual({ [dir]: "- uses tabs" });
    expect(r.settings.memory).toBeUndefined();
  });
  it("limits the size of the saved notes", () => {
    expect(normalizeSettings({ ...defaultSettings(), memory: "x".repeat(20_000) }).memory!.length).toBe(8_000);
  });
  it("shows the latest task list", async () => {
    const list = (status: string) => ({ name: "update_tasks", input: { tasks: [{ text: "Read", status }, { text: "Fix", status: "pending" }] } });
    const { transcript, asked } = await run([[list("in_progress")], [list("done")]]);
    expect(asked).toHaveLength(0);
    expect(latestTasks(transcript)).toEqual([{ text: "Read", status: "done" }, { text: "Fix", status: "pending" }]);
  });
});

describe("results under an answer", () => {
  it("shows the table of query_data and the chart file of export_data", () => {
    const res = handle({
      op: "query", offset: 0, limit: 50,
      source: { kind: "csv", label: "s.csv", data: new TextEncoder().encode("city,amount\nRiyadh,10\nJeddah,20\nRiyadh,5\n") },
      steps: [{ op: "aggregate", group_by: ["city"], measures: [{ fn: "sum", column: "amount", as: "total" }] }],
    });
    if (!res.ok) throw new Error(res.message);
    const at = "2026-01-01T00:00:00Z";
    const tool = (name: string, input: unknown, output: string): TranscriptItem => ({ kind: "tool", id: name, name, input, output, status: "ok", at });
    const items: TranscriptItem[] = [
      { kind: "user", text: "sum", at },
      tool("query_data", { path: "s.csv" }, `Result from s.csv\n<<<DATA CONTENT\n${res.text}\nDATA CONTENT>>>`),
      tool("export_data", { path: "c.svg" }, "Created c.svg"),
      { kind: "worked", ms: 1, at },
    ];
    expect(turnTables(items, 3)).toEqual([{ columns: ["city", "total"], rows: [["Riyadh", 15], ["Jeddah", 20]], total: 2 }]);
    expect(turnCharts(items, 3)).toEqual(["c.svg"]);
  });
  it("ignores output that is not a table", () => {
    expect(parseResultTable("No rows shown of 0\n")).toBeNull();
    expect(parseResultTable("Rows 1-1 of 1\n[\"a\"]\n{broken")).toBeNull();
  });
});
