// A temporary failure (dropped connection, 429, 5xx) must not end a task: the turn is asked again.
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
import type { AgentEvent, ProviderConfig } from "../src/shared/types";

type Reply = (res: http.ServerResponse) => void;
let replies: Reply[] = [];
let bodies: Array<{ messages?: unknown[]; input?: unknown[] }> = [];
let server: http.Server, baseUrl: string, dir: string;

const sse = (...events: unknown[]) => events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("");
const say = (content: string) => ({ choices: [{ delta: { content } }] });
const answer = (text: string): Reply => (res) => res.writeHead(200).end(sse(say(text), { choices: [{ delta: {}, finish_reason: "stop" }] }, "[DONE]"));
const status = (code: number, message = "busy", headers: Record<string, string> = {}): Reply => (res) => res.writeHead(code, headers).end(JSON.stringify({ error: { message } }));
const reset: Reply = (res) => void res.socket!.destroy();
const cutAfter = (text: string): Reply => (res) => {
  res.writeHead(200).write(sse(say(text)));
  setTimeout(() => res.socket!.destroy(), 20);
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      bodies.push(JSON.parse(body));
      (replies.shift() ?? status(500, "no reply scripted"))(res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  replies = [];
  bodies = [];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-retry-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

async function run(script: Reply[], cfg: Partial<ProviderConfig> = {}, retryDelaysMs = [1, 1, 1], onEvent?: (e: AgentEvent, agent: AgentManager) => void) {
  replies = script;
  const settings = defaultSettings();
  settings.activeProviderId = "ollama";
  settings.providers = settings.providers.map((p) => (p.id === "ollama" ? { ...p, baseUrl, model: "m", ...cfg } : p));
  let reason = "";
  const agent: AgentManager = new AgentManager({
    sessions: new SessionStore(path.join(dir, "sessions")),
    approvals: new ApprovalBroker(() => {}),
    log: new ToolLog(path.join(dir, "logs")),
    mcp: new McpManager(() => {}, "test", resolveLaunch),
    getSettings: () => settings,
    getSecret: () => undefined,
    retryDelaysMs,
    emit: (e) => {
      if (e.type === "done") reason = e.reason;
      onEvent?.(e, agent);
    },
  });
  const s = agent.create(dir, "manual");
  await agent.send(s.id, "hi");
  const { transcript } = agent.load(s.id);
  return {
    reason,
    requests: bodies.length,
    texts: transcript.flatMap((t) => (t.kind === "assistant" ? [t.text] : [])),
    notices: transcript.flatMap((t) => (t.kind === "notice" ? [`${t.level}: ${t.text}`] : [])),
  };
}

describe("temporary provider failures", () => {
  it.each([
    ["429", status(429)],
    ["500", status(500)],
    ["503", status(503)],
    ["529", status(529)],
    ["a connection closed before the answer", reset],
  ])("asks again after %s and finishes the task", async (_name, failure) => {
    const r = await run([failure, failure, answer("done")]);
    expect(r).toMatchObject({ reason: "completed", requests: 3, texts: ["done"] });
    expect(r.notices).toHaveLength(2);
    expect(r.notices[0]).toMatch(/^warn: .*\(1\/3\)/);
  });

  it("asks again when the answer breaks off, and does not send the partial answer to the model", async () => {
    const r = await run([cutAfter("half an ans"), answer("whole answer")]);
    expect(r).toMatchObject({ reason: "completed", texts: ["half an ans", "whole answer"] });
    expect(JSON.stringify(bodies[1])).not.toContain("half an ans");
  });

  it("treats a stream that ends without an end marker as broken off", async () => {
    const r = await run([(res) => res.writeHead(200).end(sse(say("Let me look at"))), answer("ok")]);
    expect(r).toMatchObject({ reason: "completed", requests: 2 });
  });

  it("works with the Responses API", async () => {
    const done: Reply = (res) => res.writeHead(200).end(sse({ type: "response.output_text.delta", delta: "done" }, { type: "response.completed", response: { status: "completed", output: [] } }));
    const cut: Reply = (res) => res.writeHead(200).end(sse({ type: "response.output_text.delta", delta: "ha" }));
    expect(await run([status(503), reset, cut, done], { wire: "responses" })).toMatchObject({ reason: "completed", requests: 4 });
  });

  it("works with the Anthropic API for an error inside the stream", async () => {
    const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const overloaded: Reply = (res) => res.writeHead(200, { "content-type": "text/event-stream" }).end(event("error", { error: { type: "overloaded_error", message: "Overloaded" } }));
    const ok: Reply = (res) =>
      res.writeHead(200, { "content-type": "text/event-stream" }).end(
        event("message_start", { message: { id: "m", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } }) +
          event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) +
          event("content_block_delta", { index: 0, delta: { type: "text_delta", text: "done" } }) +
          event("content_block_stop", { index: 0 }) +
          event("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }) +
          event("message_stop", {}),
      );
    expect(await run([overloaded, ok], { kind: "anthropic" })).toMatchObject({ reason: "completed", texts: ["done"] });
  });

  it("gives up after the last attempt with the provider's error", async () => {
    const r = await run([status(503), status(503), status(503), status(503, "still down")]);
    expect(r).toMatchObject({ reason: "error", requests: 4 });
    expect(r.notices.at(-1)).toMatch(/^error: .*still down/);
  });

  it.each([
    ["a rejected key", status(401)],
    ["a bad request", status(400)],
    ["used-up credit", status(429, "You exceeded your current quota, please check your plan and billing details.")],
    ["a wait longer than two minutes", status(429, "slow down", { "retry-after": "3600" })],
  ])("does not ask again after %s", async (_name, failure) => {
    expect(await run([failure, answer("no")])).toMatchObject({ reason: "error", requests: 1 });
  });

  it("does not ask again when nothing listens at the address", async () => {
    const r = await run([], { baseUrl: "http://127.0.0.1:9/v1" });
    expect(r.reason).toBe("error");
    expect(r.notices).toHaveLength(1);
  });

  it("waits as long as the server asks", async () => {
    const started = Date.now();
    await run([status(429, "slow down", { "retry-after": "1" }), answer("ok")]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(990);
  });

  it("stops at once when the user cancels while it waits", async () => {
    const started = Date.now();
    const r = await run([status(503), answer("no")], {}, [60_000], (e, agent) => {
      if (e.type === "transcript" && e.item.kind === "notice" && e.item.level === "warn") setTimeout(() => agent.cancel(e.sessionId), 10);
    });
    expect(r).toMatchObject({ reason: "cancelled", requests: 1 });
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
