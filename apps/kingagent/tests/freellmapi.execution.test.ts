import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentManager } from "../src/main/agent/manager";
import { createProviderSession } from "../src/main/agent/providers";
import { FreeLlmApiSession } from "../src/main/agent/providers/freellmapi";
import { OpenAICompatibleSession } from "../src/main/agent/providers/openaiCompatible";
import type { ToolSpec, TurnCallbacks } from "../src/main/agent/providers/types";
import { ApprovalBroker } from "../src/main/approvals";
import { McpManager } from "../src/main/mcp/manager";
import { SessionStore } from "../src/main/sessions";
import { defaultSettings } from "../src/main/settings";
import { ToolLog } from "../src/main/toolLog";
import { resolveLaunch } from "../src/rea/main/reaLauncher";
import { parseFreeLlmModel, type FreeLlmModel } from "../src/shared/freellmapi";
import type { ProviderConfig, Settings } from "../src/shared/types";

const KEY = "freellmapi-unified-exec-key-0123456789";

/* ---------- mocked FreeLLMAPI /v1/chat/completions ---------- */

type Reply = (req: http.IncomingMessage, body: Record<string, unknown>, res: http.ServerResponse) => void;
let server: http.Server;
let base: string;
let replies: Reply[];
let requests: Array<{ method?: string; url?: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> }>;

const sse = (res: http.ServerResponse, chunks: unknown[]) => {
  res.writeHead(200, { "content-type": "text/event-stream", "x-routed-via": "groq/llama-3.3-70b-versatile" });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.end("data: [DONE]\n\n");
};
const textReply =
  (...parts: string[]): Reply =>
  (_req, _body, res) =>
    sse(res, [...parts.map((p) => ({ choices: [{ delta: { content: p } }] })), { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 11, completion_tokens: 3 } }]);
const toolReply =
  (name: string, args: unknown, id = "call_1"): Reply =>
  (_req, _body, res) => {
    const a = JSON.stringify(args);
    sse(res, [
      { choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: a.slice(0, 5) } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: a.slice(5) } }] } }] },
      { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
    ]);
  };
const statusReply =
  (status: number, body: unknown, headers: Record<string, string> = {}): Reply =>
  (_req, _body, res) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const reply = replies.shift();
      if (reply) reply(req, body, res);
      else statusReply(500, { error: { message: "no scripted reply" } })(req, body, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => {
  replies = [];
  requests = [];
});

const provider = (patch: Partial<ProviderConfig> = {}): ProviderConfig => ({
  id: "freellmapi",
  kind: "freellmapi",
  presetId: "freellmapi",
  label: "FreeLLMAPI",
  model: "llama-3.3-70b-versatile",
  baseUrl: `${base}/`,
  wire: "chat-completions",
  authStyle: "bearer",
  maxTokens: 4096,
  contextLimit: 131072,
  ...patch,
});
const TOOLS: ToolSpec[] = [{ name: "read_file", description: "Read a file", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } }];
const callbacks = () => {
  const text: string[] = [];
  const usage: Array<[number, number]> = [];
  const cb: TurnCallbacks = { onText: (d) => text.push(d), onThinking: () => {}, onUsage: (i, o) => usage.push([i, o]), onNotice: () => {} };
  return { cb, text, usage };
};
const model = (patch: Record<string, unknown>): FreeLlmModel => parseFreeLlmModel({ id: "llama-3.3-70b-versatile", owned_by: "groq", execution_status: "ready", ...patch })!;
const turn = (s: OpenAICompatibleSession, tools: ToolSpec[] = TOOLS, signal = new AbortController().signal) => {
  const c = callbacks();
  return { c, p: s.runTurn({ system: "You are KingAgent.", tools, signal, cb: c.cb, cwd: os.tmpdir() }) };
};

/* ---------- session ---------- */

describe("FreeLLMAPI model execution (mocked gateway)", () => {
  it("streams a chat completion from the configured gateway with the unified key and exact model id", async () => {
    replies.push(textReply("Hel", "lo"));
    const s = new FreeLlmApiSession(provider({ model: "auto:fast" }), KEY, undefined);
    s.addUserMessage("hi");
    const { c, p } = turn(s);
    expect(await p).toEqual({ stop: "end", toolCalls: [] });
    expect(c.text.join("")).toBe("Hello");
    expect(c.usage).toEqual([[11, 3]]);
    const r = requests[0]!;
    expect(r).toMatchObject({ method: "POST", url: "/v1/chat/completions" });
    expect(r.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(r.body).toMatchObject({ model: "auto:fast", stream: true });
    expect((r.body.messages as unknown[])[0]).toEqual({ role: "system", content: "You are KingAgent." });
    expect((r.body.tools as Array<{ function: { name: string } }>)[0]!.function.name).toBe("read_file");
  });
  it("runs a tool-call round trip and keeps the conversation history", async () => {
    replies.push(toolReply("read_file", { path: "a.txt" }), textReply("The file says hi."));
    const s = new FreeLlmApiSession(provider(), KEY, undefined);
    s.addUserMessage("read a.txt");
    const first = await turn(s).p;
    expect(first).toEqual({ stop: "tool_use", toolCalls: [{ id: "call_1", name: "read_file", input: { path: "a.txt" } }] });
    s.addToolResults([{ id: "call_1", content: "hi", isError: false }]);
    await turn(s).p;
    const history = requests[1]!.body.messages as Array<{ role: string; tool_call_id?: string; content?: unknown }>;
    expect(history.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
    expect(history[3]).toEqual({ role: "tool", tool_call_id: "call_1", content: "hi" });
    // State survives serialization under its own provider kind.
    const restored = createProviderSession(provider(), KEY, { kind: "freellmapi", state: s.serialize() });
    expect((restored.serialize() as { messages: unknown[] }).messages).toHaveLength(4);
  });
  it("refuses to run without a stored key, before any request", async () => {
    const s = new FreeLlmApiSession(provider(), undefined, undefined);
    s.addUserMessage("hi");
    await expect(turn(s).p).rejects.toThrow(/No unified API key/);
    expect(requests).toHaveLength(0);
  });
  it("refuses a model the catalog lists without tool support instead of pretending tools work", async () => {
    const s = new FreeLlmApiSession(provider(), KEY, undefined, () => model({ supported_parameters: ["temperature"] }));
    s.addUserMessage("hi");
    await expect(turn(s).p).rejects.toThrow(/does not support tool calls/);
    expect(requests).toHaveLength(0);
  });
  it("runs a tools-capable or unknown-capability model, and routing aliases", async () => {
    replies.push(textReply("a"), textReply("b"), textReply("c"));
    for (const [cfg, info] of [
      [provider(), model({ supported_parameters: ["tools"] })],
      [provider(), model({})],
      [provider({ model: "auto" }), model({ id: "auto", supported_parameters: [] })],
    ] as const) {
      const s = new FreeLlmApiSession(cfg, KEY, undefined, () => info);
      s.addUserMessage("hi");
      await turn(s).p;
    }
    expect(requests.map((r) => r.body.model)).toEqual(["llama-3.3-70b-versatile", "llama-3.3-70b-versatile", "auto"]);
  });
  it("maps gateway errors to clear messages without echoing the key", async () => {
    replies.push(
      (req, _b, res) => statusReply(401, { error: { message: `bad key ${req.headers.authorization}` } })(req, _b, res),
      statusReply(429, { error: { message: "All keys for this model are cooling down" } }),
      statusReply(404, { error: { message: "unknown model" } }),
      statusReply(503, { error: { message: "No route available" } }),
    );
    const errors: string[] = [];
    for (let i = 0; i < 4; i++) {
      const s = new FreeLlmApiSession(provider(), KEY, undefined);
      s.addUserMessage("hi");
      errors.push(await turn(s).p.then(() => "", (e: Error) => e.message));
    }
    expect(errors[0]).toMatch(/rejected the unified API key \(HTTP 401\)/);
    expect(errors[1]).toMatch(/could not serve .* \(HTTP 429\).*cooling down/);
    expect(errors[2]).toMatch(/does not know the model "llama-3.3-70b-versatile"/);
    expect(errors[3]).toMatch(/HTTP 503/);
    expect(errors.join(" ")).not.toContain(KEY);
  });
  it("does not follow redirects with the key", async () => {
    replies.push(statusReply(307, {}, { location: "/elsewhere/v1/chat/completions" }));
    const s = new FreeLlmApiSession(provider(), KEY, undefined);
    s.addUserMessage("hi");
    await expect(turn(s).p).rejects.toThrow(/redirected the request/);
    expect(requests).toHaveLength(1);
  });
  it("rejects an invalid base URL before any request", async () => {
    const s = new FreeLlmApiSession(provider({ baseUrl: "localhost:3001" }), KEY, undefined);
    s.addUserMessage("hi");
    await expect(turn(s).p).rejects.toThrow(/http:\/\//);
    expect(requests).toHaveLength(0);
  });
  it("never lets extra headers replace the key", async () => {
    replies.push(textReply("ok"));
    const s = new FreeLlmApiSession(provider({ headers: { Authorization: "Bearer other", "X-Team": "alking" } }), KEY, undefined);
    s.addUserMessage("hi");
    await turn(s).p;
    expect(requests[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(requests[0]!.headers["x-team"]).toBe("alking");
  });
  it("can be cancelled mid-stream", async () => {
    replies.push((_req, _b, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "partial" } }] })}\n\n`);
      // never finishes
    });
    const ac = new AbortController();
    const s = new FreeLlmApiSession(provider(), KEY, undefined);
    s.addUserMessage("hi");
    const { c, p } = turn(s, TOOLS, ac.signal);
    setTimeout(() => ac.abort(), 100);
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(c.text.join("")).toBe("partial");
  });
  it("leaves generic OpenAI-compatible providers unchanged (placeholder key, no catalog checks)", async () => {
    replies.push(textReply("ok"));
    const s = createProviderSession(
      { id: "local", kind: "openai-compatible", label: "Local", model: "m", baseUrl: base, maxTokens: 0, contextLimit: 1 },
      undefined,
      null,
    ) as OpenAICompatibleSession;
    expect(s).not.toBeInstanceOf(FreeLlmApiSession);
    expect(s.kind).toBe("openai-compatible");
    s.addUserMessage("hi");
    await turn(s).p;
    expect(requests[0]!.headers.authorization).toBe("Bearer kingagent-no-key");
  });
});

/* ---------- through the agent loop ---------- */

describe("FreeLLMAPI through the agent loop", () => {
  let dir: string;
  let agent: AgentManager;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-freellm-agent-"));
    fs.writeFileSync(path.join(dir, "note.txt"), "secret sauce\n");
  });
  afterEach(async () => {
    agent?.cancelAll();
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  function setup(patch: Partial<ProviderConfig> = {}, info?: FreeLlmModel) {
    const settings: Settings = defaultSettings();
    settings.providers.push(provider(patch));
    settings.activeProviderId = "freellmapi";
    agent = new AgentManager({
      sessions: new SessionStore(path.join(dir, ".sessions")),
      approvals: new ApprovalBroker(() => {}),
      log: new ToolLog(path.join(dir, ".logs")),
      mcp: new McpManager(() => {}, "test", resolveLaunch),
      getSettings: () => settings,
      getSecret: (id) => (id === "freellmapi" ? KEY : undefined),
      freeLlmModel: () => info,
      emit: () => {},
    });
  }
  const transcript = (id: string) => agent.load(id).transcript;

  it("routes the active FreeLLMAPI model through the gateway, runs a tool and answers", async () => {
    setup({}, model({ supported_parameters: ["tools"] }));
    replies.push(toolReply("read_file", { path: "note.txt" }), textReply("It says secret sauce."));
    const s = agent.create(dir, "manual");
    await agent.send(s.id, "What is in note.txt?");
    expect(requests).toHaveLength(2);
    expect(requests.every((r) => r.url === "/v1/chat/completions" && r.headers.authorization === `Bearer ${KEY}`)).toBe(true);
    expect(requests[0]!.body.model).toBe("llama-3.3-70b-versatile");
    const tool = transcript(s.id).find((t) => t.kind === "tool");
    expect(tool).toMatchObject({ name: "read_file", status: "ok" });
    const toolMsg = (requests[1]!.body.messages as Array<{ role: string; content: string }>).find((m) => m.role === "tool")!;
    expect(toolMsg.content).toContain("secret sauce");
    expect(transcript(s.id).some((t) => t.kind === "assistant" && t.text === "It says secret sauce.")).toBe(true);
    expect(agent.load(s.id).native?.kind).toBe("freellmapi");
  });
  it("shows a clear error for a model without tool support and sends nothing", async () => {
    setup({}, model({ supported_parameters: ["temperature"] }));
    const s = agent.create(dir, "manual");
    await agent.send(s.id, "hi");
    expect(requests).toHaveLength(0);
    expect(transcript(s.id).some((t) => t.kind === "notice" && t.level === "error" && /does not support tool calls/.test(t.text))).toBe(true);
  });
  it("refuses a disabled provider", async () => {
    setup({ disabled: true });
    const s = agent.create(dir, "manual");
    await agent.send(s.id, "hi");
    expect(requests).toHaveLength(0);
    expect(transcript(s.id).some((t) => t.kind === "notice" && /is disabled/.test(t.text))).toBe(true);
  });
});

/* ---------- in-band stream errors (docs/en/architecture/03-streaming-pipeline.md) ---------- */

describe("FreeLLMAPI in-stream errors", () => {
  const midStreamError: Reply = (_req, _b, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(": keepalive\n\n");
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Par" } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ error: { message: `upstream failed for ${KEY}`, type: "stream_error" } })}\n\n`);
    res.end("data: [DONE]\n\n");
  };

  it("raises an error frame sent after streaming started instead of ending the turn as a success", async () => {
    replies.push(midStreamError);
    const s = new FreeLlmApiSession(provider(), KEY, undefined);
    s.addUserMessage("hi");
    const { c, p } = turn(s);
    const err = await p.then(() => null, (e: Error) => e);
    expect(err?.message).toMatch(/stopped the response with an error: upstream failed/);
    expect(err?.message).not.toContain(KEY);
    expect(c.text.join("")).toBe("Par");
  });
  it("ignores keep-alive comment frames", async () => {
    replies.push((_req, _b, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": keepalive\n\n: keepalive\n\n");
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
    const s = new FreeLlmApiSession(provider(), KEY, undefined);
    s.addUserMessage("hi");
    const { c, p } = turn(s);
    expect(await p).toEqual({ stop: "end", toolCalls: [] });
    expect(c.text.join("")).toBe("ok");
  });
  it("leaves generic OpenAI-compatible providers' stream handling as it was", async () => {
    replies.push(midStreamError);
    const s = new OpenAICompatibleSession({ id: "x", kind: "openai-compatible", label: "X", model: "m", baseUrl: base, maxTokens: 0, contextLimit: 1 }, "k");
    s.addUserMessage("hi");
    expect(await turn(s).p).toEqual({ stop: "end", toolCalls: [] });
  });
});

/* ---------- Gate 4I.1 phase 4: routing and capability fixes ---------- */

describe("FreeLLMAPI routing and capability handling", () => {
  it("exempts gateway router entries from the tool check by catalog entry, not only by alias name", async () => {
    replies.push(textReply("ok"));
    const alias = parseFreeLlmModel({ id: "claude-sonnet-4-5", owned_by: "freellmapi", supported_parameters: ["temperature"] })!;
    expect(alias.entry).toBe("router");
    const s = new FreeLlmApiSession(provider({ model: "claude-sonnet-4-5" }), KEY, undefined, () => alias);
    s.addUserMessage("hi");
    await turn(s).p;
    expect(requests[0]!.body.model).toBe("claude-sonnet-4-5");
  });
  it("still refuses an ordinary model without tools", async () => {
    const s = new FreeLlmApiSession(provider({ model: "x" }), KEY, undefined, () => model({ id: "x", supported_parameters: [] }));
    s.addUserMessage("hi");
    await expect(turn(s).p).rejects.toThrow(/does not support tool calls/);
    expect(requests).toHaveLength(0);
  });
  it("says to pick a model or a routing mode when none is selected", async () => {
    const s = new FreeLlmApiSession(provider({ model: "" }), KEY, undefined);
    s.addUserMessage("hi");
    await expect(turn(s).p).rejects.toThrow(/No model is selected .* routing mode such as auto/);
    expect(requests).toHaveLength(0);
  });
  it("explains an unavailable routing mode (HTTP 400) and sends the alias unchanged", async () => {
    replies.push(statusReply(400, { error: { message: "Profile 'nope' not found. Use 'auto' for the default profile." } }));
    const s = new FreeLlmApiSession(provider({ model: "auto:nope" }), KEY, undefined);
    s.addUserMessage("hi");
    await expect(turn(s).p).rejects.toThrow(/cannot route "auto:nope" \(HTTP 400\).*Profile 'nope' not found/);
    expect(requests[0]!.body.model).toBe("auto:nope");
  });
  it("keeps a plain HTTP 400 for ordinary models", async () => {
    replies.push(statusReply(400, { error: { message: "max_tokens too large" } }));
    const s = new FreeLlmApiSession(provider(), KEY, undefined, () => model({}));
    s.addUserMessage("hi");
    await expect(turn(s).p).rejects.toThrow(/returned HTTP 400\. Gateway said: max_tokens too large/);
  });
  it("parses several tool calls in one response and malformed arguments", async () => {
    replies.push((_req, _b, res) =>
      sse(res, [
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "a", function: { name: "read_file", arguments: '{"path":"x"}' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 1, id: "b", function: { name: "read_file", arguments: "{not json" } }] } }] },
        { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
      ]),
    );
    const s = new FreeLlmApiSession(provider(), KEY, undefined);
    s.addUserMessage("read two");
    const r = await turn(s).p;
    expect(r.toolCalls).toEqual([
      { id: "a", name: "read_file", input: { path: "x" } },
      { id: "b", name: "read_file", input: { __invalid_json: "{not json" } },
    ]);
    // A failed tool goes back to the model marked as an error, and the turn continues.
    replies.push(textReply("done"));
    s.addToolResults([
      { id: "a", content: "x", isError: false },
      { id: "b", content: "invalid arguments", isError: true },
    ]);
    await turn(s).p;
    const tools = (requests[1]!.body.messages as Array<{ role: string; content: string }>).filter((m) => m.role === "tool");
    expect(tools.map((t) => t.content)).toEqual(["x", "ERROR: invalid arguments"]);
  });
});
