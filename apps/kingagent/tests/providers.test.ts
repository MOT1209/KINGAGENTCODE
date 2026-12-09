import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentManager } from "../src/main/agent/manager";
import { approvalFromToolCall, categoryForKind, chooseOption } from "../src/main/agent/providers/acp";
import { clientOptions } from "../src/main/agent/providers/anthropic";
import { requestHeaders } from "../src/main/agent/providers/openaiCompatible";
import { OpenAIResponsesSession, outputToInput } from "../src/main/agent/providers/openaiResponses";
import type { TurnCallbacks } from "../src/main/agent/providers/types";
import { ApprovalBroker } from "../src/main/approvals";
import { McpManager } from "../src/main/mcp/manager";
import { listModels, parseModelList } from "../src/main/providerTools";
import { SessionStore } from "../src/main/sessions";
import { defaultSettings, normalizeSettings } from "../src/main/settings";
import { ToolLog } from "../src/main/toolLog";
import { resolveLaunch } from "../src/rea/main/reaLauncher";
import {
  ANTHROPIC_COMPAT,
  ANTHROPIC_FULL,
  DEFAULT_PRESET_IDS,
  PROVIDER_PRESETS,
  findPreset,
  providerFromPreset,
  unfilledPlaceholders,
} from "../src/shared/providerCatalog";
import type { AgentEvent, ApprovalRequest, ProviderConfig, Settings } from "../src/shared/types";

const FIXTURE = path.join(__dirname, "fixtures", "fake-acp-agent.mjs");

/* ---------- catalog ---------- */

describe("provider catalog", () => {
  it("has unique ids and complete presets", () => {
    const ids = PROVIDER_PRESETS.map((p) => p.presetId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(PROVIDER_PRESETS.length).toBeGreaterThan(40);
    for (const p of PROVIDER_PRESETS) {
      expect(p.docsUrl, p.presetId).toMatch(/^https:\/\//);
      if (p.keyUrl) expect(p.keyUrl, p.presetId).toMatch(/^https:\/\//);
      if (p.kind === "openai-compatible" && p.category !== "custom") expect(p.baseUrl, p.presetId).toMatch(/^https?:\/\//);
      if (p.kind === "acp-agent" && p.category !== "custom") expect(p.command, p.presetId).toBeTruthy();
      if (p.kind === "anthropic") expect(p.anthropicFeatures, p.presetId).toBeDefined();
    }
  });
  it("covers every category the user asked for", () => {
    const cats = new Set(PROVIDER_PRESETS.map((p) => p.category));
    expect([...cats].sort()).toEqual(["api", "asia", "cloud", "custom", "gateway", "local", "platform", "subscription"]);
  });
  it("puts subscription and coding-plan terms on the presets that need them", () => {
    for (const id of ["claude-cli", "gemini-acp", "zai-coding-plan", "qwen-coding-plan", "byteplus-coding"]) {
      expect(findPreset(id)?.terms, id).toBeTruthy();
    }
  });
  it("uses the Responses API where Chat Completions cannot call tools", () => {
    expect(findPreset("openai")?.wire).toBe("responses");
    expect(findPreset("xai")?.wire).toBe("responses");
  });
  it("creates providers from presets and defaults", () => {
    const cfg = providerFromPreset(findPreset("openrouter")!, "openrouter");
    expect(cfg).toMatchObject({ kind: "openai-compatible", baseUrl: "https://openrouter.ai/api/v1", extraBody: { provider: { require_parameters: true } } });
    cfg.extraBody!.provider = {};
    expect(findPreset("openrouter")!.extraBody).toEqual({ provider: { require_parameters: true } }); // deep copy
    expect(defaultSettings().providers.map((p) => p.id)).toEqual(DEFAULT_PRESET_IDS);
  });
  it("finds placeholders left in cloud URLs", () => {
    expect(unfilledPlaceholders(findPreset("bedrock-claude")!.baseUrl)).toEqual(["region"]);
    expect(unfilledPlaceholders("https://api.openai.com/v1")).toEqual([]);
  });
});

describe("settings migration", () => {
  it("gives old Anthropic providers full features and old OpenAI ones chat completions", () => {
    const s = normalizeSettings({
      providers: [
        { id: "anthropic", kind: "anthropic", label: "A", model: "m", maxTokens: 1, contextLimit: 1 },
        { id: "proxy", kind: "anthropic", label: "P", model: "m", baseUrl: "https://x", maxTokens: 1, contextLimit: 1 },
        { id: "local", kind: "openai-compatible", label: "L", model: "m", baseUrl: "http://x/v1", maxTokens: 1, contextLimit: 1 },
      ],
    });
    expect(s.providers[0]!.anthropicFeatures).toEqual(ANTHROPIC_FULL);
    expect(s.providers[1]!.anthropicFeatures).toEqual(ANTHROPIC_COMPAT);
    expect(s.providers[2]).toMatchObject({ wire: "chat-completions", authStyle: "bearer" });
  });
});

/* ---------- auth ---------- */

const base: ProviderConfig = { id: "p", kind: "openai-compatible", label: "P", model: "m", maxTokens: 100, contextLimit: 1000 };

describe("auth styles", () => {
  it("builds OpenAI-compatible headers", () => {
    expect(requestHeaders({ ...base, authStyle: "bearer" }, "k").authorization).toBe("Bearer k");
    expect(requestHeaders({ ...base, authStyle: "api-key" }, "k")["api-key"]).toBe("k");
    expect(requestHeaders({ ...base, authStyle: "none" }, undefined).authorization).toBeUndefined();
    // Local servers that insist on a key get a harmless placeholder.
    expect(requestHeaders({ ...base, authStyle: "bearer" }, undefined).authorization).toBe("Bearer kingagent-no-key");
    expect(requestHeaders({ ...base, headers: { "X-Title": "KingAgent" } }, "k")["X-Title"]).toBe("KingAgent");
  });
  it("configures the Anthropic SDK for third-party endpoints", () => {
    const a: ProviderConfig = { ...base, kind: "anthropic" };
    expect(clientOptions({ ...a, authStyle: "bearer", baseUrl: "https://h/anthropic/" }, "k")).toMatchObject({ authToken: "k", apiKey: null, baseURL: "https://h/anthropic" });
    expect(clientOptions({ ...a, authStyle: "api-key", baseUrl: "https://h" }, "k")).toMatchObject({ apiKey: "k", defaultHeaders: { "api-key": "k" } });
    // A third-party URL without a key must never pick up ANTHROPIC_API_KEY from the environment.
    expect(clientOptions({ ...a, baseUrl: "http://localhost:11434" }, undefined).apiKey).toBe("kingagent-no-key");
    // Gate 4J: redirects are never followed (fetch would keep x-api-key across origins).
    expect(clientOptions(a, undefined)).toEqual({ fetchOptions: { redirect: "manual" } });
  });
});

/* ---------- Responses API + model listing against a local server ---------- */

const requests: Array<{ url: string; body: Record<string, unknown>; headers: http.IncomingHttpHeaders }> = [];
let server: http.Server;
let url = "";
beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      requests.push({ url: req.url ?? "", body, headers: req.headers });
      if (req.url?.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "b-model" }, { id: "a-model" }, { id: "a-model" }] }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const ev = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      const hasResult = (body.input as Array<{ type?: string }>).some((i) => i.type === "function_call_output");
      ev({ type: "response.reasoning_summary_text.delta", delta: "pondering" });
      if (!hasResult) {
        ev({ type: "response.output_text.delta", delta: "Reading. " });
        ev({
          type: "response.completed",
          response: {
            status: "completed",
            usage: { input_tokens: 10, output_tokens: 3 },
            output: [
              { type: "reasoning", id: "rs_1", encrypted_content: "ENC", summary: [] },
              { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Reading. " }] },
              { type: "function_call", id: "fc_1", call_id: "call_1", name: "read_file", arguments: '{"path":"a.txt"}', status: "completed" },
            ],
          },
        });
      } else {
        ev({ type: "response.output_text.delta", delta: "Done." });
        ev({ type: "response.completed", response: { status: "completed", usage: { input_tokens: 20, output_tokens: 2 }, output: [{ type: "message", id: "msg_2", role: "assistant", content: [{ type: "output_text", text: "Done." }] }] } });
      }
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  requests.length = 0;
});

const quietCb = (out: { text: string; thinking: string }): TurnCallbacks => ({
  onText: (d) => (out.text += d),
  onThinking: (d) => (out.thinking += d),
  onUsage: () => {},
  onNotice: () => {},
});

describe("OpenAI Responses client", () => {
  it("runs a tool round trip statelessly with encrypted reasoning", async () => {
    const cfg: ProviderConfig = { ...base, presetId: "openai", wire: "responses", baseUrl: url, model: "gpt-6.2-sol" };
    const s = new OpenAIResponsesSession(cfg, "sk-test", undefined);
    s.addUserMessage("Read a.txt");
    const out = { text: "", thinking: "" };
    const tools = [{ name: "read_file", description: "Read", inputSchema: { type: "object", properties: { path: { type: "string" } } } }];
    const first = await s.runTurn({ system: "SYS", tools, signal: new AbortController().signal, cwd: ".", cb: quietCb(out) });
    expect(first).toEqual({ stop: "tool_use", toolCalls: [{ id: "call_1", name: "read_file", input: { path: "a.txt" } }] });
    expect(out.thinking).toBe("pondering");
    const b0 = requests[0]!.body;
    expect(b0).toMatchObject({ model: "gpt-6.2-sol", instructions: "SYS", store: false, stream: true, include: ["reasoning.encrypted_content"] });
    expect(b0.tools).toEqual([{ type: "function", name: "read_file", description: "Read", parameters: tools[0]!.inputSchema }]);
    expect(requests[0]!.headers.authorization).toBe("Bearer sk-test");

    s.addToolResults([{ id: "call_1", content: "hello", isError: false }]);
    const second = await s.runTurn({ system: "SYS", tools, signal: new AbortController().signal, cwd: ".", cb: quietCb(out) });
    expect(second.stop).toBe("end");
    expect(out.text).toBe("Reading. Done.");
    const input = requests[1]!.body.input as Array<Record<string, unknown>>;
    expect(input.map((i) => i.type ?? i.role)).toEqual(["user", "reasoning", "message", "function_call", "function_call_output"]);
    expect(input.find((i) => i.type === "function_call")).not.toHaveProperty("id"); // no stored-item references with store:false
  });
  it("answers dangling calls after a cancel and drops reasoning without content", () => {
    expect(outputToInput([{ type: "reasoning", id: "r" }, { type: "function_call", id: "f", call_id: "c", name: "x", arguments: "{}" }])).toEqual([
      { type: "function_call", call_id: "c", name: "x", arguments: "{}" },
    ]);
    const s = new OpenAIResponsesSession({ ...base, wire: "responses" }, undefined, { responsesInput: [{ type: "function_call", call_id: "c1", name: "x", arguments: "{}" }] });
    s.addUserMessage("next");
    const input = (s.serialize() as { responsesInput: Array<Record<string, unknown>> }).responsesInput;
    expect(input[1]).toMatchObject({ type: "function_call_output", call_id: "c1" });
  });
});

describe("model listing", () => {
  it("lists, dedupes and sorts models from /models", async () => {
    expect(await listModels({ ...base, baseUrl: url }, "k")).toEqual(["a-model", "b-model"]);
    expect(requests[0]!.url).toBe("/v1/models");
  });
  it("refuses URLs with unfilled placeholders", async () => {
    await expect(listModels({ ...base, baseUrl: "https://{resource}.openai.azure.com/openai/v1" }, "k")).rejects.toThrow(/\{resource\}/);
  });
  it("parses Ollama-style lists", () => {
    expect(parseModelList({ models: [{ name: "qwen3-coder:30b" }] })).toEqual(["qwen3-coder:30b"]);
  });
});

/* ---------- ACP ---------- */

describe("ACP helpers", () => {
  it("maps tool kinds and options", () => {
    expect(categoryForKind("edit")).toBe("writeFiles");
    expect(categoryForKind("execute")).toBe("runCommands");
    expect(categoryForKind("read")).toBe("readFiles");
    expect(categoryForKind("fetch")).toBe("mcpTools");
    const opts = [{ optionId: "a", kind: "allow_always" }, { optionId: "o", kind: "allow_once" }, { optionId: "r", kind: "reject_once" }];
    expect(chooseOption(opts, true)).toBe("o");
    expect(chooseOption(opts, false)).toBe("r");
    expect(chooseOption([], true)).toBeNull();
  });
  it("turns an ACP diff into a reviewable approval", () => {
    const a = approvalFromToolCall({ kind: "edit", title: "Edit x", content: [{ type: "diff", path: "x.js", oldText: "a", newText: "b" }] }, "Gemini");
    expect(a.category).toBe("writeFiles");
    expect(a.diff).toContain("-a");
    expect(a.diff).toContain("+b");
    expect(approvalFromToolCall({ kind: "execute", rawInput: { command: ["npm", "test"] } }, "X").command).toBe("npm test");
  });
});

describe("ACP agent through the agent loop", () => {
  let dir: string;
  let agent: AgentManager;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-acp-"));
  });
  afterEach(async () => {
    agent?.cancelAll();
    // The agent process is killed asynchronously and holds its cwd until it exits (Windows),
    // so retry without blocking the event loop.
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
  });

  function setup(decide: (r: ApprovalRequest) => boolean, writePermission: "ask" | "allow" | "deny" = "ask") {
    const settings: Settings = defaultSettings();
    settings.providers.push({
      id: "fake-acp",
      kind: "acp-agent",
      label: "Fake ACP",
      model: "",
      command: process.execPath,
      args: [FIXTURE],
      maxTokens: 0,
      contextLimit: 1,
    });
    settings.activeProviderId = "fake-acp";
    settings.permissions.writeFiles = writePermission;
    const asked: ApprovalRequest[] = [];
    const events: AgentEvent[] = [];
    const approvals: ApprovalBroker = new ApprovalBroker((req) => {
      asked.push(req);
      queueMicrotask(() => approvals.respond({ id: req.id, approved: decide(req) }));
    });
    agent = new AgentManager({
      sessions: new SessionStore(path.join(dir, "sessions")),
      approvals,
      log: new ToolLog(path.join(dir, "logs")),
      mcp: new McpManager(() => {}, "test", resolveLaunch),
      getSettings: () => settings,
      getSecret: () => undefined,
      emit: (e) => events.push(e),
    });
    return { asked, events };
  }

  const texts = (id: string) =>
    agent
      .load(id)
      .transcript.filter((t) => t.kind === "assistant")
      .map((t) => (t.kind === "assistant" ? t.text : ""))
      .join("|");

  it("streams text, shows tool calls, and routes permission requests to the approval dialog", async () => {
    const { asked, events } = setup(() => true);
    const s = agent.create(dir, "manual");
    await agent.send(s.id, "Change the greeting");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ kind: "write", title: "Fake ACP: Edit greet.js" });
    expect(asked[0]!.diff).toContain("+Hello from ACP");
    expect(texts(s.id)).toContain("prompt#1 hasSystem=true");
    expect(texts(s.id)).toContain("permission:yes");
    const tool = agent.load(s.id).transcript.find((t) => t.kind === "tool");
    expect(tool).toMatchObject({ name: "Edit greet.js", status: "ok" });
    expect(events.at(-1)).toMatchObject({ type: "done", reason: "completed" });

    // The same agent process continues the session; the system prompt is not resent.
    await agent.send(s.id, "Again");
    expect(texts(s.id)).toContain("prompt#2 hasSystem=false");
  }, 30_000);

  it("declines edits in plan mode without asking", async () => {
    const { asked } = setup(() => true);
    const s = agent.create(dir, "plan");
    await agent.send(s.id, "Change the greeting");
    expect(asked).toHaveLength(0);
    expect(texts(s.id)).toContain("permission:no");
  }, 30_000);

  it("follows the Permissions setting without a dialog", async () => {
    const { asked } = setup(() => true, "deny");
    const s = agent.create(dir, "manual");
    await agent.send(s.id, "Change the greeting");
    expect(asked).toHaveLength(0);
    expect(texts(s.id)).toContain("permission:no");
  }, 30_000);

  it("reports a missing agent executable clearly", async () => {
    setup(() => true);
    const settings = defaultSettings();
    settings.providers.push({ id: "x", kind: "acp-agent", label: "Missing", model: "", command: "kingagent-no-such-agent-xyz", args: [], maxTokens: 0, contextLimit: 1 });
    settings.activeProviderId = "x";
    const local = new AgentManager({
      sessions: new SessionStore(path.join(dir, "sessions2")),
      approvals: new ApprovalBroker(() => {}),
      log: new ToolLog(path.join(dir, "logs2")),
      mcp: new McpManager(() => {}, "test", resolveLaunch),
      getSettings: () => settings,
      getSecret: () => undefined,
      emit: () => {},
    });
    const s = local.create(dir, "manual");
    await local.send(s.id, "hi");
    const notice = local.load(s.id).transcript.find((t) => t.kind === "notice");
    expect(notice?.kind === "notice" && notice.text).toMatch(/Could not start|exited|was not found/);
    local.cancelAll();
  }, 30_000);
});
