// Cost: the user's own prices times the reported tokens. Nothing is assumed about any model's price.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentManager } from "../src/main/agent/manager";
import { ApprovalBroker } from "../src/main/approvals";
import { McpManager } from "../src/main/mcp/manager";
import { SessionStore } from "../src/main/sessions";
import { defaultSettings, normalizeSettings } from "../src/main/settings";
import { ToolLog } from "../src/main/toolLog";
import { resolveLaunch } from "../src/rea/main/reaLauncher";
import { costOf, priceKey } from "../src/shared/cost";
import type { AgentEvent } from "../src/shared/types";

let dir: string, settings: ReturnType<typeof defaultSettings>, requests: number, toolTurns: number, events: AgentEvent[];

// Each request reports 1,000,000 input and 100,000 output tokens; the first `toolTurns` ask for a tool.
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-cost-"));
  requests = 0;
  toolTurns = 5;
  events = [];
  settings = defaultSettings();
  settings.activeProviderId = "ollama";
  const cfg = settings.providers.find((p) => p.id === "ollama")!;
  cfg.model = "m";
  cfg.contextLimit = 0; // the large fake token counts would otherwise start a compaction
  settings.prices = { [priceKey("ollama", "m")]: { input: 2, output: 10 } }; // $3 a request
  vi.stubGlobal("fetch", async () => {
    const tool = requests++ < toolTurns;
    const delta = tool ? { tool_calls: [{ index: 0, id: `c${requests}`, type: "function", function: { name: "list_directory", arguments: "{}" } }] } : { content: "done" };
    const frames = [
      { choices: [{ index: 0, delta }] },
      { choices: [{ index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }] },
      { choices: [], usage: { prompt_tokens: 1_000_000, completion_tokens: 100_000 } },
    ];
    return new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

async function task() {
  const agent = new AgentManager({
    sessions: new SessionStore(path.join(dir, "sessions")),
    approvals: new ApprovalBroker(() => {}),
    log: new ToolLog(path.join(dir, "logs")),
    mcp: new McpManager(() => {}, "test", resolveLaunch),
    getSettings: () => settings,
    getSecret: () => undefined,
    emit: (e) => events.push(e),
  });
  const s = agent.create(dir, "manual");
  await agent.send(s.id, "go");
  const record = agent.load(s.id);
  const warnings = record.transcript.flatMap((t) => (t.kind === "notice" && t.level === "warn" ? [t.text] : []));
  const done = events.find((e) => e.type === "done");
  return { record, warnings, reason: done?.type === "done" ? done.reason : "" };
}

describe("cost", () => {
  it("is the tokens times the user's prices per million", () => {
    expect(costOf({ input: 500_000, output: 200_000 }, { input: 2, output: 10 })).toBeCloseTo(3);
  });

  it("adds up over a task and is kept with the conversation", async () => {
    toolTurns = 1;
    const r = await task();
    expect(r.record.cost).toBeCloseTo(6);
    expect(events.filter((e) => e.type === "usage").map((e) => e.type === "usage" && e.cost)).toEqual([3, 6]);
    expect(r.warnings).toEqual([]);
  });

  it("stops before the next request once the task reaches the limit", async () => {
    settings.costLimit = 5;
    const r = await task();
    expect(requests).toBe(2);
    expect(r.reason).toBe("cost_limit");
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain("$5");
  });

  it("shows no cost without a price, and says that the limit cannot apply", async () => {
    settings.prices = {};
    settings.costLimit = 1;
    toolTurns = 1;
    const r = await task();
    expect(r.record.cost).toBeUndefined();
    expect(requests).toBe(2);
    expect(r.warnings).toHaveLength(1);
  });

  it("keeps only sensible prices and limits in the settings", () => {
    const n = normalizeSettings({ ...defaultSettings(), costLimit: -1, prices: { "a/b": { input: 1, output: 2 }, "a/c": { input: -1, output: 2 }, "a/d": { input: "3" } } });
    expect(n.costLimit).toBeUndefined();
    expect(n.prices).toEqual({ "a/b": { input: 1, output: 2 } });
    expect(normalizeSettings({ ...defaultSettings(), costLimit: 2.5 }).costLimit).toBe(2.5);
  });
});
