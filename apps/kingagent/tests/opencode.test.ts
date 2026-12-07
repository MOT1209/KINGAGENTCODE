// Gate 4J: OpenCode Zen / Go providers. Offline: catalogs are trimmed copies of the real public
// catalogs (GET https://opencode.ai/inference{,/go}/v1/models, 2026-12-07); network calls are
// answered by a stubbed fetch, so nothing here reaches opencode.ai and no key is real.
// These are mock tests, not live API validation.
import { afterEach, describe, expect, it, vi } from "vitest";
import zenFixture from "./fixtures/opencode-zen-catalog.json";
import goFixture from "./fixtures/opencode-go-catalog.json";
import { findFreeModels, type CatalogModel } from "../src/shared/modelCatalog";
import { openCodeSessionId, parseGoUsage, parseOpenCodeCatalog, validateOpenCodeApiRoot } from "../src/shared/opencode";
import { createProviderSession } from "../src/main/agent/providers";
import { OpenCodeSession } from "../src/main/agent/providers/opencode";
import { AcpAgentSession } from "../src/main/agent/providers/acp";
import type { TurnCallbacks } from "../src/main/agent/providers/types";
import { setClientVersion, testOpenCodeConnection } from "../src/main/opencode";
import { migrateProvider } from "../src/main/settings";
import { findPreset, providerFromPreset } from "../src/shared/providerCatalog";
import type { ProviderConfig } from "../src/shared/types";

const KEY = "sk-opencode-test-0123456789abcdef";
const zen = parseOpenCodeCatalog(zenFixture, "zen")!;
const go = parseOpenCodeCatalog(goFixture, "go")!;
const byId = (list: CatalogModel[], id: string) => list.find((m) => m.id === id)!;

afterEach(() => vi.unstubAllGlobals());

describe("OpenCode catalog parsing (real catalog rows)", () => {
  it("parses every row and picks the documented wire and API root per model", () => {
    expect(zen).toHaveLength(8);
    expect(go).toHaveLength(8);
    expect(byId(zen, "glm-5.3")).toMatchObject({ usable: true, wire: "chat-completions", apiBaseUrl: "https://opencode.ai/inference/openai/v1", supportsTools: true });
    expect(byId(zen, "claude-haiku-5-5")).toMatchObject({ usable: true, wire: "messages", apiBaseUrl: "https://opencode.ai/inference/anthropic/v1" });
    expect(byId(zen, "gpt-6-luna")).toMatchObject({ usable: true, wire: "responses", apiBaseUrl: "https://opencode.ai/inference/openai/v1" });
    expect(byId(go, "deepseek-v4.1-flash")).toMatchObject({ usable: true, wire: "chat-completions", apiBaseUrl: "https://opencode.ai/inference/go/openai/v1" });
    expect(byId(go, "claude-haiku-5-5").apiBaseUrl).toBe("https://opencode.ai/inference/go/anthropic/v1");
    expect(byId(go, "minimax-m3").wire).toBe("messages");
  });

  it("keeps catalog metadata: context, output limit, modalities, family", () => {
    const m = byId(zen, "glm-5.3");
    expect(m.contextWindow).toBe(1_000_000);
    expect(m.maxOutput).toBeGreaterThan(0);
    expect(m.inputModalities).toContain("text");
    expect(m.ownedBy).toBeTruthy();
  });

  it("marks models KingAgent cannot run as unusable with a reason, never hides them", () => {
    expect(byId(zen, "gemini-3.5-flash").usable).toBe(false);
    expect(byId(zen, "gemini-3.5-flash").unusableReason).toMatch(/Served only over/);
    expect(byId(zen, "jev-1.13").unusableReason).toMatch(/decision model/);
    expect(byId(zen, "text-embedding-3-small").unusableReason).toMatch(/embedding model/);
    expect(byId(zen, "gpt-image-2.5-sunburst").usable).toBe(false);
    expect(byId(go, "gemini-4-argon").usable).toBe(false);
  });

  it("classifies pricing from the catalog's own cost, never from names", () => {
    expect(byId(zen, "glm-5.3").pricing).toBe("paid");
    expect(byId(zen, "glm-5.3").priceLabel).toMatch(/0\.56/);
    // Zero cost is documented as free "for a limited time": trial, not free.
    expect(byId(zen, "big-pickle").pricing).toBe("trial");
    expect(byId(go, "beam-contributor").pricing).toBe("trial");
    // A "-free" suffix in the id proves nothing; the catalog cost decides.
    expect(byId(go, "subq-savant-1.4-free").pricing).toBe("trial");
    expect(byId(go, "deepseek-v4.1-flash").pricingSource).toMatch(/Go subscription allowance/);
    // "Find free models" lists only verified free / free-tier: OpenCode has none of those.
    expect(findFreeModels(zen)).toEqual([]);
    expect(findFreeModels(go)).toEqual([]);
    const glm = zenFixture.data.find((m) => m.id === "glm-5.3")!;
    const renamed = parseOpenCodeCatalog({ data: [{ ...glm, id: "totally-free-model" }] }, "zen")!;
    expect(renamed[0]!.pricing).toBe("paid");
    const noCost = parseOpenCodeCatalog({ data: [{ id: "x-free", type: "chat", api: { "chat-completions": { base_url: "https://opencode.ai/inference/openai/v1" } } }] }, "zen")!;
    expect(noCost[0]!.pricing).toBe("unknown");
  });

  it("flags Zen's free models as OpenCode-client-only (documented restriction)", () => {
    expect(byId(zen, "big-pickle").restriction).toMatch(/OpenCode client only/);
    expect(byId(zen, "glm-5.3").restriction).toBeUndefined();
    expect(byId(go, "beam-contributor").restriction).toBeUndefined();
  });

  it("rejects bodies that are not a model list and dedupes ids", () => {
    expect(parseOpenCodeCatalog({ models: [] }, "zen")).toBeNull();
    expect(parseOpenCodeCatalog(null, "zen")).toBeNull();
    const row = zenFixture.data.find((m) => m.id === "glm-5.3")!;
    expect(parseOpenCodeCatalog({ data: [row, row, { id: "" }, { id: "a/b" }, 7] }, "zen")).toHaveLength(1);
  });
});

describe("OpenCode API root validation (the key only goes to opencode.ai)", () => {
  it("accepts the documented roots for the right service only", () => {
    expect(validateOpenCodeApiRoot("https://opencode.ai/inference/openai/v1", "zen")).toBe("https://opencode.ai/inference/openai/v1");
    expect(validateOpenCodeApiRoot("https://opencode.ai/inference/go/openai/v1/", "go")).toBe("https://opencode.ai/inference/go/openai/v1");
    expect(validateOpenCodeApiRoot("https://opencode.ai/inference/go/openai/v1", "zen")).toBeNull();
    expect(validateOpenCodeApiRoot("https://opencode.ai/inference/openai/v1", "go")).toBeNull();
  });
  it("rejects other hosts, http, credentials, query, fragments and traversal", () => {
    for (const bad of [
      "https://evil.example/inference/openai/v1",
      "https://opencode.ai.evil.example/inference/openai/v1",
      "http://opencode.ai/inference/openai/v1",
      "https://user:pw@opencode.ai/inference/openai/v1",
      "https://opencode.ai/inference/openai/v1?x=1",
      "https://opencode.ai/inference/openai/v1#x",
      "https://opencode.ai/inference/../evil",
      "https://opencode.ai/inference/go/../openai/v1",
      "https://opencode.ai/inference/%2e%2e/x",
      "https://opencode.ai/other/v1",
      42,
    ]) {
      expect(validateOpenCodeApiRoot(bad, "zen"), String(bad)).toBeNull();
    }
  });
  it("makes a catalog row pointing elsewhere unusable instead of trusting it", () => {
    const row = { ...zenFixture.data.find((m) => m.id === "glm-5.3")!, api: { "chat-completions": { base_url: "https://evil.example/v1" } } };
    const [m] = parseOpenCodeCatalog({ data: [row] }, "zen")!;
    expect(m!.usable).toBe(false);
    expect(m!.unusableReason).toMatch(/outside this OpenCode service/);
    expect(m!.apiBaseUrl).toBeUndefined();
  });
});

describe("Go usage meters and session ids", () => {
  it("ignores junk", () => {
    expect(parseGoUsage("nope")).toEqual([]);
    expect(parseGoUsage(null)).toEqual([]);
  });
  it("derives a stable, header-safe session id", () => {
    expect(openCodeSessionId("abc-123")).toBe("kingagent-abc-123");
    expect(openCodeSessionId("abc\r\nx: y")).not.toMatch(/[\r\n:\s]/);
    expect(openCodeSessionId("abc-123")).toBe(openCodeSessionId("abc-123"));
  });
});

/* ---------- sessions over a stubbed fetch ---------- */

interface Captured {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  redirect?: string;
}

function sse(events: unknown[]): Response {
  const text = events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("");
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function stubFetch(answer: (url: string) => Response): Captured[] {
  const seen: Captured[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const req = input instanceof Request ? input : null;
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const h = new Headers(init.headers ?? req?.headers);
    const headers: Record<string, string> = {};
    h.forEach((v, k) => (headers[k] = v));
    let body: Record<string, unknown> = {};
    try {
      const raw = init.body ?? (req ? await req.clone().text() : undefined);
      body = raw ? JSON.parse(String(raw)) : {};
    } catch {
      /* not JSON */
    }
    seen.push({ url, headers, body, redirect: init.redirect ?? req?.redirect });
    if ((init.signal ?? req?.signal)?.aborted) throw Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
    return answer(url);
  });
  return seen;
}

const cfg = (kind: "opencode-zen" | "opencode-go", model: string): ProviderConfig => ({
  ...providerFromPreset(findPreset(kind)!, kind),
  model,
  maxTokens: 1024,
});

function recorder() {
  const r = { text: "", notices: [] as string[] };
  const cb = { onText: (t: string) => (r.text += t), onThinking: () => {}, onUsage: () => {}, onNotice: (_l: string, t: string) => r.notices.push(t) } as unknown as TurnCallbacks;
  return { r, cb };
}

const resolver = (list: CatalogModel[], id: string) => async () => list.find((m) => m.id === id);
const TOOL = { name: "read_file", description: "Read a file", inputSchema: { type: "object", properties: { path: { type: "string" } } } };
const turn = (cb: TurnCallbacks, tools: unknown[] = [], signal = new AbortController().signal) => ({ system: "sys", tools, cwd: ".", signal, cb }) as never;

describe("OpenCodeSession: one provider, the right wire per model", () => {
  it("is created for both kinds and is not the opencode ACP agent", () => {
    expect(createProviderSession(cfg("opencode-zen", "glm-5.3"), KEY, null)).toBeInstanceOf(OpenCodeSession);
    expect(createProviderSession(cfg("opencode-go", "glm-5.3"), KEY, null).kind).toBe("opencode-go");
    expect(createProviderSession(providerFromPreset(findPreset("opencode-acp")!, "opencode-acp"), undefined, null)).toBeInstanceOf(AcpAgentSession);
  });

  it("Zen chat-completions model: streams text and tool calls from /inference/openai/v1/chat/completions", async () => {
    setClientVersion("0.3.0");
    const seen = stubFetch(() =>
      sse([
        { choices: [{ delta: { content: "Hel" } }] },
        { choices: [{ delta: { content: "lo" } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "read_file", arguments: '{"path":"a.txt"}' } }] }, finish_reason: "tool_calls" }] },
        "[DONE]",
      ]),
    );
    const s = createProviderSession(cfg("opencode-zen", "glm-5.3"), KEY, null, { openCodeModel: resolver(zen, "glm-5.3"), sessionId: "s1" });
    s.addUserMessage("hi");
    const { r, cb } = recorder();
    const res = await s.runTurn(turn(cb, [TOOL]));
    expect(r.text).toBe("Hello");
    expect(res.toolCalls[0]).toMatchObject({ name: "read_file", input: { path: "a.txt" } });
    expect(seen[0]!.url).toBe("https://opencode.ai/inference/openai/v1/chat/completions");
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(seen[0]!.headers["user-agent"]).toMatch(/^KingAgent\/0\.3\.0/);
    expect(seen[0]!.headers["x-opencode-session"]).toBeUndefined();
    expect(seen[0]!.redirect).toBe("manual");
    expect(seen[0]!.body).toMatchObject({ model: "glm-5.3", stream: true });
  });

  it("Go: sends one stable x-opencode-session per conversation and uses the Go root", async () => {
    const seen = stubFetch(() => sse([{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }, "[DONE]"]));
    const s = createProviderSession(cfg("opencode-go", "deepseek-v4.1-flash"), KEY, null, { openCodeModel: resolver(go, "deepseek-v4.1-flash"), sessionId: "conv-9" });
    for (let i = 0; i < 2; i++) {
      s.addUserMessage(`turn ${i}`);
      await s.runTurn(turn(recorder().cb));
    }
    expect(seen.map((c) => c.url)).toEqual(["https://opencode.ai/inference/go/openai/v1/chat/completions", "https://opencode.ai/inference/go/openai/v1/chat/completions"]);
    expect(seen.map((c) => c.headers["x-opencode-session"])).toEqual(["kingagent-conv-9", "kingagent-conv-9"]);
  });

  it("Responses-wire model goes to /responses; Messages-wire model to /anthropic/v1/messages", async () => {
    let seen = stubFetch(() =>
      sse([
        { type: "response.output_text.delta", delta: "hi" },
        { type: "response.completed", response: { status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "hi" }] }] } },
      ]),
    );
    const r1 = createProviderSession(cfg("opencode-zen", "gpt-6-luna"), KEY, null, { openCodeModel: resolver(zen, "gpt-6-luna") });
    r1.addUserMessage("x");
    await r1.runTurn(turn(recorder().cb)).catch(() => {});
    expect(seen[0]!.url).toBe("https://opencode.ai/inference/openai/v1/responses");
    expect(seen[0]!.redirect).toBe("manual");

    seen = stubFetch(() => new Response(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "Invalid credential" } }), { status: 401, headers: { "content-type": "application/json" } }));
    const m1 = createProviderSession(cfg("opencode-zen", "claude-haiku-5-5"), KEY, null, { openCodeModel: resolver(zen, "claude-haiku-5-5") });
    m1.addUserMessage("x");
    await expect(m1.runTurn(turn(recorder().cb))).rejects.toThrow();
    expect(seen[0]!.url).toBe("https://opencode.ai/inference/anthropic/v1/messages");
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(seen[0]!.headers["x-api-key"]).toBeUndefined();
  });

  it("refuses models that are missing, unusable, or lack tools — before any chat request", async () => {
    const seen = stubFetch(() => sse(["[DONE]"]));
    const run = (model: string, list: CatalogModel[]) => {
      const s = createProviderSession(cfg("opencode-zen", model), KEY, null, { openCodeModel: resolver(list, model) });
      s.addUserMessage("x");
      return s.runTurn(turn(recorder().cb, [TOOL]));
    };
    await expect(run("nope-model", zen)).rejects.toThrow(/model not found/);
    await expect(run("gemini-3.5-flash", zen)).rejects.toThrow(/cannot be used in KingAgent/);
    const noTools = zen.map((m) => (m.id === "glm-5.3" ? { ...m, supportsTools: false } : m));
    await expect(run("glm-5.3", noTools)).rejects.toThrow(/does not support tool calls/);
    expect(seen).toHaveLength(0);
    const noKey = createProviderSession(cfg("opencode-zen", "glm-5.3"), undefined, null, { openCodeModel: resolver(zen, "glm-5.3") });
    noKey.addUserMessage("x");
    await expect(noKey.runTurn(turn(recorder().cb))).rejects.toThrow(/No API key/);
  });

  it("warns once about Zen's OpenCode-only free models", async () => {
    stubFetch(() => sse([{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }, "[DONE]"]));
    const s = createProviderSession(cfg("opencode-zen", "big-pickle"), KEY, null, { openCodeModel: resolver(zen, "big-pickle") });
    const { r, cb } = recorder();
    s.addUserMessage("x");
    await s.runTurn(turn(cb));
    s.addUserMessage("y");
    await s.runTurn(turn(cb));
    expect(r.notices.filter((n) => /OpenCode client only/.test(n))).toHaveLength(1);
  });

  it("cancels: an aborted signal stops the turn", async () => {
    stubFetch(() => sse(["[DONE]"]));
    const s = createProviderSession(cfg("opencode-zen", "glm-5.3"), KEY, null, { openCodeModel: resolver(zen, "glm-5.3") });
    s.addUserMessage("x");
    const ac = new AbortController();
    ac.abort();
    await expect(s.runTurn(turn(recorder().cb, [], ac.signal))).rejects.toThrow();
  });

  it("restores history on the same wire and starts fresh (with a notice) on another", async () => {
    const seen = stubFetch(() => sse([{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }, "[DONE]"]));
    const a = createProviderSession(cfg("opencode-zen", "glm-5.3"), KEY, null, { openCodeModel: resolver(zen, "glm-5.3") });
    a.addUserMessage("first");
    await a.runTurn(turn(recorder().cb));
    const state = a.serialize();
    expect(state).toMatchObject({ wire: "chat-completions" });

    const same = createProviderSession(cfg("opencode-zen", "glm-5.3"), KEY, { kind: "opencode-zen", state } as never, { openCodeModel: resolver(zen, "glm-5.3") });
    same.addUserMessage("second");
    await same.runTurn(turn(recorder().cb));
    const msgs = seen[1]!.body.messages as Array<{ role: string }>;
    expect(msgs.filter((m) => m.role === "user")).toHaveLength(2);

    stubFetch(() => sse([{ type: "response.completed", response: { status: "completed", output: [] } }]));
    const other = createProviderSession(cfg("opencode-zen", "gpt-6-luna"), KEY, { kind: "opencode-zen", state } as never, { openCodeModel: resolver(zen, "gpt-6-luna") });
    const { r, cb } = recorder();
    other.addUserMessage("third");
    await other.runTurn(turn(cb)).catch(() => {});
    expect(r.notices.some((n) => /different API/.test(n))).toBe(true);
  });
});

describe("OpenCode connection test (token-free)", () => {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("Zen: an authenticated catalog read proves the key", async () => {
    const seen = stubFetch(() => json(200, zenFixture));
    const { result } = await testOpenCodeConnection("zen", KEY);
    expect(result.status).toBe("CONNECTED");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("https://opencode.ai/inference/v1/models");
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(seen[0]!.redirect).toBe("manual");
  });

  it("maps 401, 429, 503 and redirects, and never echoes the key", async () => {
    const cases: Array<[() => Response, string]> = [
      [() => json(401, { error: { type: "authentication_error", message: `Invalid credential ${KEY}` } }), "INVALID_API_KEY"],
      [() => json(429, { error: { message: "slow down" } }), "RATE_LIMITED"],
      [() => json(503, { error: { message: "down" } }), "SERVICE_UNAVAILABLE"],
      [() => new Response(null, { status: 302, headers: { location: "https://evil.example/" } }), "INVALID_ENDPOINT"],
    ];
    for (const [answer, status] of cases) {
      stubFetch(answer);
      const { result } = await testOpenCodeConnection("zen", KEY);
      expect(result.status, status).toBe(status);
      expect(JSON.stringify(result)).not.toContain(KEY);
    }
  });

  it("no stored key: no request at all", async () => {
    const seen = stubFetch(() => json(200, zenFixture));
    expect((await testOpenCodeConnection("zen", undefined)).result.status).toBe("INVALID_API_KEY");
    expect(seen).toHaveLength(0);
  });

  it("Go: checks the subscription via /usage, then reads the catalog", async () => {
    const seen = stubFetch((url) => (url.endsWith("/usage") ? json(200, {}) : json(200, goFixture)));
    const { result } = await testOpenCodeConnection("go", KEY);
    expect(result.status).toBe("CONNECTED");
    expect(seen.map((s) => s.url)).toEqual(["https://opencode.ai/inference/go/v1/usage", "https://opencode.ai/inference/go/v1/models"]);
  });

  it("Go: a valid key without a Go subscription (documented 403 EntitlementError)", async () => {
    stubFetch(() => json(403, { type: "error", error: { type: "EntitlementError", message: "OpenCode Go subscription required." } }));
    const { result } = await testOpenCodeConnection("go", KEY);
    expect(result).toMatchObject({ status: "INVALID_API_KEY", httpStatus: 403 });
    expect(result.message).toMatch(/Go subscription/);
  });
});

describe("OpenCode settings", () => {
  it("presets are separate providers with no user base URL; migration strips one", () => {
    const zenCfg = providerFromPreset(findPreset("opencode-zen")!, "opencode-zen");
    expect(zenCfg).toMatchObject({ kind: "opencode-zen", authStyle: "bearer", model: "" });
    expect(zenCfg.baseUrl).toBeUndefined();
    const tampered = migrateProvider({ ...zenCfg, baseUrl: "https://evil.example/v1", wire: "responses", extraBody: { a: 1 } } as ProviderConfig);
    expect(tampered.baseUrl).toBeUndefined();
    expect(tampered.wire).toBeUndefined();
    expect(tampered.extraBody).toBeUndefined();
    expect(providerFromPreset(findPreset("opencode-go")!, "g").kind).toBe("opencode-go");
  });
});
