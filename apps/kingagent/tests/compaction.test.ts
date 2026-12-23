// A conversation that nears the model's context window is summarised, and the task goes on.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentManager } from "../src/main/agent/manager";
import { ApprovalBroker } from "../src/main/approvals";
import { McpManager } from "../src/main/mcp/manager";
import { SessionStore } from "../src/main/sessions";
import { defaultSettings } from "../src/main/settings";
import { ToolLog } from "../src/main/toolLog";
import { resolveLaunch } from "../src/rea/main/reaLauncher";
import type { ProviderConfig } from "../src/shared/types";

interface Turn { text?: string; call?: { name: string; args: unknown }; input?: number; status?: number }
type Wire = "chat" | "responses" | "anthropic";
let script: Turn[], bodies: string[], server: http.Server, baseUrl: string, dir: string;

const data = (e: unknown) => `data: ${JSON.stringify(e)}\n\n`;
function reply(wire: Wire, t: Turn): string {
  const args = JSON.stringify(t.call?.args ?? {});
  const id = `c${bodies.length}`;
  if (wire === "chat") {
    const delta = t.call ? { tool_calls: [{ index: 0, id, function: { name: t.call.name, arguments: args } }] } : { content: t.text };
    return data({ choices: [{ delta }] }) + data({ choices: [{ delta: {}, finish_reason: t.call ? "tool_calls" : "stop" }], usage: { prompt_tokens: t.input ?? 10, completion_tokens: 1 } });
  }
  if (wire === "responses") {
    const output = t.call ? [{ type: "function_call", call_id: id, name: t.call.name, arguments: args }] : [{ type: "message", role: "assistant", content: [{ type: "output_text", text: t.text }] }];
    return (t.text ? data({ type: "response.output_text.delta", delta: t.text }) : "") + data({ type: "response.completed", response: { status: "completed", output, usage: { input_tokens: t.input ?? 10, output_tokens: 1 } } });
  }
  const ev = (type: string, d: object) => `event: ${type}\n${data({ type, ...d })}`;
  // Almost all of a cached conversation is reported as cache reads.
  const usage = { input_tokens: 3, cache_read_input_tokens: (t.input ?? 10) - 3, cache_creation_input_tokens: 0, output_tokens: 1 };
  return (
    ev("message_start", { message: { id: "m", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, usage } }) +
    ev("content_block_start", { index: 0, content_block: t.call ? { type: "tool_use", id, name: t.call.name, input: {} } : { type: "text", text: "" } }) +
    ev("content_block_delta", { index: 0, delta: t.call ? { type: "input_json_delta", partial_json: args } : { type: "text_delta", text: t.text } }) +
    ev("content_block_stop", { index: 0 }) +
    ev("message_delta", { delta: { stop_reason: t.call ? "tool_use" : "end_turn" }, usage: { output_tokens: 1 } }) +
    ev("message_stop", {})
  );
}

let wire: Wire = "chat";
beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      bodies.push(body);
      const t = script.shift() ?? { text: "unscripted" };
      if (t.status) return void res.writeHead(t.status).end("{}");
      res.writeHead(200, { "content-type": "text/event-stream" }).end(reply(wire, t));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  bodies = [];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-compact-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const CFG: Record<Wire, Partial<ProviderConfig>> = {
  chat: {},
  responses: { wire: "responses" },
  anthropic: { kind: "anthropic" },
};
async function run(w: Wire, turns: Turn[], cfg: Partial<ProviderConfig> = {}, prompt = "Fix the login page") {
  wire = w;
  script = turns;
  const settings = defaultSettings();
  settings.activeProviderId = "ollama";
  settings.providers = settings.providers.map((p) => (p.id === "ollama" ? { ...p, baseUrl: w === "anthropic" ? baseUrl : `${baseUrl}/v1`, model: "m", contextLimit: 100_000, ...CFG[w], ...cfg } : p));
  let reason = "";
  const agent = new AgentManager({
    sessions: new SessionStore(path.join(dir, "sessions")),
    approvals: new ApprovalBroker(() => {}),
    log: new ToolLog(path.join(dir, "logs")),
    mcp: new McpManager(() => {}, "test", resolveLaunch),
    getSettings: () => settings,
    getSecret: () => undefined,
    retryDelaysMs: [],
    emit: (e) => { if (e.type === "done") reason = e.reason; },
  });
  const s = agent.create(dir, "manual");
  await agent.send(s.id, prompt);
  return { reason, record: agent.load(s.id), agent };
}
const list = (input?: number): Turn => ({ call: { name: "list_directory", args: {} }, input });
const SUMMARY = "SUMMARY: login.ts was read; the bug is in line 3.";

describe("long conversations", () => {
  it.each(["chat", "responses", "anthropic"] as const)("summarises and goes on (%s)", async (w) => {
    const { reason, record } = await run(w, [list(), list(90_000), { text: SUMMARY }, { text: "Fixed." }]);
    expect(reason).toBe("completed");
    expect(bodies).toHaveLength(4);
    expect(bodies[2]).toContain("list_directory"); // the summary is written with the whole conversation in view
    const after = JSON.parse(bodies[3]!) as { messages?: unknown[]; input?: unknown[] };
    const history = JSON.stringify((after.messages ?? after.input)!.filter((m) => (m as { role?: string }).role !== "system"));
    expect(history).toContain(SUMMARY);
    expect(history).toContain("Fix the login page"); // the request itself, word for word
    expect(history).not.toContain("tool_call");
    expect(history).not.toContain("tool_result");
    // The user sees that it happened, not the summary as an answer.
    expect(record.transcript.filter((t) => t.kind === "assistant").map((t) => (t.kind === "assistant" ? t.text : ""))).toEqual(["Fixed."]);
    expect(record.transcript.filter((t) => t.kind === "notice")).toHaveLength(1);
  });

  it("leaves a conversation alone that has room", async () => {
    await run("chat", [list(), list(50_000), { text: "Fixed." }]);
    expect(bodies).toHaveLength(3);
  });

  it("goes on with the full conversation when the summary fails, and does not try again and again", async () => {
    const { reason } = await run("chat", [list(90_000), { status: 400 }, list(90_000), { text: "Fixed." }]);
    expect(reason).toBe("completed");
    expect(bodies).toHaveLength(4);
    const last = JSON.parse(bodies[3]!) as { messages: Array<{ role: string }> };
    expect(last.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "assistant", "tool"]);
  });

  it("does not use a tool call in place of a summary", async () => {
    await run("chat", [list(90_000), list(), { text: "Fixed." }]);
    const last = JSON.parse(bodies[2]!) as { messages: Array<{ role: string }> };
    expect(last.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
  });

  it("does not summarise every turn when the summary does not free enough room", async () => {
    await run("chat", [list(90_000), { text: SUMMARY }, list(90_000), list(90_000), { text: "Fixed." }]);
    expect(bodies).toHaveLength(5);
  });

  it("counts cached input as part of the context", async () => {
    const { record } = await run("anthropic", [{ text: "Hi.", input: 40_000 }]);
    expect(record.contextTokens).toBe(40_000);
  });

  it("summarises at the start of the next message too", async () => {
    const { agent, record } = await run("chat", [{ text: "Done.", input: 90_000 }]);
    script = [{ text: SUMMARY }, { text: "Second done." }];
    await agent.send(record.id, "Now the logout page");
    const last = JSON.parse(bodies[2]!) as { messages: Array<{ content: string }> };
    expect(last.messages).toHaveLength(2);
    expect(last.messages[1]!.content).toContain("Now the logout page");
  });
});
