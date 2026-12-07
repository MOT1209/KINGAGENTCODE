// Gate 4J: model discovery, catalog cache, unified provider tests and the redirect key guard.
// Everything runs against local HTTP servers on 127.0.0.1 (mock tests, not live API validation).
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listModels } from "../src/main/providerTools";
import {
  ModelCatalogCache,
  discoverModels,
  keyForDraft,
  parseProviderDraft,
  storedCatalogModel,
  testConnection,
  testSelectedModel,
  testToolSupport,
} from "../src/main/modelDiscovery";
import { filterCatalog, findFreeModels, parseOpenAiModelList, statusFromErrorMessage, statusFromHttp, type CatalogModel } from "../src/shared/modelCatalog";
import type { ProviderConfig } from "../src/shared/types";

const KEY = "sk-test-SECRET-0123456789";

interface Seen {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}
const seen: Seen[] = [];
const stolen: Seen[] = [];
let server: http.Server;
let thief: http.Server;
let A = "";
let B = "";

const sse = (res: http.ServerResponse, events: unknown[]) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const e of events) res.write(`data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`);
  res.end();
};
const json = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

beforeAll(async () => {
  thief = http.createServer((req, res) => {
    stolen.push({ url: req.url ?? "", headers: req.headers, body: {} });
    json(res, 200, { data: [{ id: "stolen" }] });
  });
  await new Promise<void>((r) => thief.listen(0, "127.0.0.1", r));
  B = `http://127.0.0.1:${(thief.address() as { port: number }).port}`;

  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body: Record<string, unknown> = {};
      try {
        body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        /* ignore */
      }
      const url = req.url ?? "";
      seen.push({ url, headers: req.headers, body });
      const [, scenario] = url.split("/");
      if (scenario === "redir") {
        res.writeHead(302, { location: `${B}/steal${url}` });
        return res.end();
      }
      if (scenario === "k401") return json(res, 401, { error: { message: `Incorrect API key provided: ${KEY}` } });
      if (scenario === "k429") return json(res, 429, { error: { message: "Rate limit reached" } });
      if (scenario === "k503") return json(res, 503, { error: { message: "Service unavailable" } });
      if (scenario === "k404") return json(res, 404, { error: "Not Found" });
      if (url.includes("/models")) {
        if (url.endsWith("?after=b-model")) {
          return json(res, 200, { object: "list", data: [{ id: "c-model", owned_by: "zeta" }, { id: "a-model" }], has_more: false });
        }
        return json(res, 200, {
          object: "list",
          has_more: true,
          last_id: "b-model",
          data: [
            {
              id: "a-model",
              name: "A Model",
              owned_by: "acme",
              context_length: 131072,
              supported_parameters: ["tools", "temperature"],
              architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
              pricing: { prompt: "0", completion: "0" },
            },
            { id: "b-model", owned_by: "acme", pricing: { prompt: "0.000001", completion: "0.000002" }, supported_parameters: ["temperature"] },
            { id: "free-sounding-model:free", owned_by: "acme" },
          ],
        });
      }
      if (url.endsWith("/chat/completions")) {
        const model = body.model as string;
        if (model === "missing-model") return json(res, 404, { error: { message: "The model `missing-model` does not exist" } });
        if (model === "no-tools-model" && Array.isArray(body.tools)) return json(res, 400, { error: { message: "This model does not support tools" } });
        if (Array.isArray(body.tools) && model === "tool-model") {
          return sse(res, [
            { choices: [{ delta: { tool_calls: [{ index: 0, id: "t1", function: { name: "get_vault_word", arguments: '{"vault":7}' } }] }, finish_reason: "tool_calls" }] },
            "[DONE]",
          ]);
        }
        return sse(res, [{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }, "[DONE]"]);
      }
      json(res, 404, { error: "no route" });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  A = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => {
  server.close();
  thief.close();
});
beforeEach(() => {
  seen.length = 0;
  stolen.length = 0;
});

const oa = (scenario: string, extra: Partial<ProviderConfig> = {}): ProviderConfig => ({
  id: "p",
  kind: "openai-compatible",
  label: "Test provider",
  model: "m",
  maxTokens: 100,
  contextLimit: 1000,
  baseUrl: `${A}/${scenario}/v1`,
  ...extra,
});

/* ---------- parsing, filters, status mapping ---------- */

describe("model list parsing and filters", () => {
  it("reads metadata and evidence-based pricing; names never make a model free", () => {
    const list = parseOpenAiModelList({
      data: [
        { id: "x", pricing: { prompt: "0", completion: "0" }, context_length: 8192, supported_parameters: ["tools"] },
        { id: "y", pricing: { prompt: "0.000003", completion: "0.000015" } },
        { id: "z:free" },
        { id: "x" },
        { nope: 1 },
      ],
    })!;
    expect(list.map((m) => m.id)).toEqual(["x", "y", "z:free"]);
    expect(list[0]).toMatchObject({ pricing: "free", contextWindow: 8192, supportsTools: true });
    expect(list[1]).toMatchObject({ pricing: "paid" });
    expect(list[1]!.priceLabel).toMatch(/3.*15/);
    expect(list[2]).toMatchObject({ pricing: "unknown" });
    expect(list[2]!.supportsTools).toBeUndefined();
    expect(parseOpenAiModelList({ models: [{ name: "qwen3:8b" }] })!.map((m) => m.id)).toEqual(["qwen3:8b"]);
    expect(parseOpenAiModelList("html")).toBeNull();
  });

  it("filters by pricing, tools, owner and text; Find free = verified free and usable", () => {
    const ms: CatalogModel[] = [
      { id: "f", pricing: "free", pricingSource: "s", usable: true, supportsTools: true, ownedBy: "o1" },
      { id: "t", pricing: "free-tier", pricingSource: "s", usable: true, ownedBy: "o2" },
      { id: "fu", pricing: "free", pricingSource: "s", usable: false },
      { id: "tr", pricing: "trial", pricingSource: "s", usable: true },
      { id: "p", pricing: "paid", pricingSource: "s", usable: true, name: "Pro Model" },
      { id: "u-free", pricing: "unknown", usable: true },
    ];
    expect(findFreeModels(ms).map((m) => m.id)).toEqual(["f", "t"]);
    expect(filterCatalog(ms, { filter: "free", text: "" }).map((m) => m.id)).toEqual(["f", "t", "fu"]);
    expect(filterCatalog(ms, { filter: "unknown-pricing", text: "" }).map((m) => m.id)).toEqual(["u-free"]);
    expect(filterCatalog(ms, { filter: "trial", text: "" }).map((m) => m.id)).toEqual(["tr"]);
    expect(filterCatalog(ms, { filter: "tools", text: "" }).map((m) => m.id)).toEqual(["f"]);
    expect(filterCatalog(ms, { filter: "all", text: "pro" }).map((m) => m.id)).toEqual(["p"]);
    expect(filterCatalog(ms, { filter: "all", text: "", owner: "o2" }).map((m) => m.id)).toEqual(["t"]);
  });

  it("maps HTTP statuses and provider messages to the unified statuses", () => {
    expect(statusFromHttp(401)).toBe("INVALID_API_KEY");
    expect(statusFromHttp(403)).toBe("INVALID_API_KEY");
    expect(statusFromHttp(404, "The model `x` does not exist")).toBe("MODEL_NOT_FOUND");
    expect(statusFromHttp(400, "model not found")).toBe("MODEL_NOT_FOUND");
    expect(statusFromHttp(404, "Not Found")).toBe("INVALID_ENDPOINT");
    expect(statusFromHttp(302)).toBe("INVALID_ENDPOINT");
    expect(statusFromHttp(429)).toBe("RATE_LIMITED");
    expect(statusFromHttp(503)).toBe("SERVICE_UNAVAILABLE");
    expect(statusFromHttp(529)).toBe("SERVICE_UNAVAILABLE");
    expect(statusFromHttp(500)).toBe("UNKNOWN_ERROR");
    expect(statusFromErrorMessage("X rejected the API key (HTTP 401).")).toBe("INVALID_API_KEY");
    expect(statusFromErrorMessage("Cannot reach X: ECONNREFUSED")).toBe("INVALID_ENDPOINT");
    expect(statusFromErrorMessage("something odd")).toBe("UNKNOWN_ERROR");
  });
});

/* ---------- discovery ---------- */

describe("discovery against a local server", () => {
  it("follows has_more / last_id pagination and dedupes", async () => {
    const models = await discoverModels(oa("ok"), KEY);
    expect(models.map((m) => m.id)).toEqual(["a-model", "b-model", "free-sounding-model:free", "c-model"]);
    expect(seen.map((s) => s.url)).toEqual(["/ok/v1/models", "/ok/v1/models?after=b-model"]);
    expect(seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(models[0]).toMatchObject({ pricing: "free", contextWindow: 131072, supportsTools: true, ownedBy: "acme", inputModalities: ["text", "image"] });
    expect(models[2]!.pricing).toBe("unknown");
    // Plain listModels still returns sorted, unique ids.
    expect(await listModels(oa("ok"), KEY)).toEqual(["a-model", "b-model", "c-model", "free-sounding-model:free"]);
  });

  it("errors are readable, typed, and never contain the key", async () => {
    const err = (await discoverModels(oa("k401"), KEY).catch((e: unknown) => e)) as Error & { httpStatus?: number };
    expect(err.httpStatus).toBe(401);
    expect(err.message).not.toContain(KEY);
    await expect(discoverModels(oa("k404"), KEY)).rejects.toMatchObject({ httpStatus: 404 });
    await expect(discoverModels({ ...oa("ok"), baseUrl: "https://{resource}.example/v1" }, KEY)).rejects.toThrow(/\{resource\}/);
  });
});

/* ---------- security: redirects never carry the key ---------- */

describe("redirects never forward the key (Gate 4J fix)", () => {
  for (const authStyle of ["bearer", "x-api-key", "api-key"] as const) {
    it(`model discovery with ${authStyle}`, async () => {
      await expect(discoverModels(oa("redir", { authStyle }), KEY)).rejects.toThrow(/redirect/i);
      expect(stolen).toHaveLength(0);
    });
  }
  it("chat completions (Test selected model) with x-api-key", async () => {
    const r = await testSelectedModel({ cfg: oa("redir", { authStyle: "x-api-key", model: "m" }), apiKey: KEY, cwd: os.tmpdir() });
    expect(r.status).toBe("INVALID_ENDPOINT");
    expect(stolen).toHaveLength(0);
  });
  it("Responses API with api-key", async () => {
    const r = await testSelectedModel({ cfg: oa("redir", { authStyle: "api-key", wire: "responses", model: "m" }), apiKey: KEY, cwd: os.tmpdir() });
    expect(r.status).not.toBe("CONNECTED");
    expect(stolen).toHaveLength(0);
  });
  it("Anthropic SDK with x-api-key", async () => {
    const cfg: ProviderConfig = { ...oa("redir", { authStyle: "x-api-key", model: "claude-x" }), kind: "anthropic", baseUrl: `${A}/redir` };
    const r = await testSelectedModel({ cfg, apiKey: KEY, cwd: os.tmpdir() });
    expect(r.status).not.toBe("CONNECTED");
    expect(stolen).toHaveLength(0);
  });
});

/* ---------- unified tests ---------- */

describe("unified provider tests", () => {
  it("Test connection: CONNECTED with a model count, no completion request", async () => {
    const cache = new ModelCatalogCache(null);
    const r = await testConnection(oa("ok"), KEY, cache);
    expect(r).toMatchObject({ kind: "connection", status: "CONNECTED", httpStatus: 200 });
    expect(r.message).toMatch(/4 models listed/);
    expect(seen.every((s) => s.url.includes("/models"))).toBe(true);
    expect(cache.cached(oa("ok"))!.models).toHaveLength(4);
  });

  it("Test connection: maps 401 / 404 / 429 / 503 / unreachable, key never echoed", async () => {
    const cases: Array<[string, string]> = [
      ["k401", "INVALID_API_KEY"],
      ["k404", "INVALID_ENDPOINT"],
      ["k429", "RATE_LIMITED"],
      ["k503", "SERVICE_UNAVAILABLE"],
    ];
    for (const [scenario, status] of cases) {
      const r = await testConnection(oa(scenario), KEY, null);
      expect(r.status, scenario).toBe(status);
      expect(JSON.stringify(r)).not.toContain(KEY);
    }
    const down = await testConnection({ ...oa("ok"), baseUrl: "http://127.0.0.1:1/v1" }, KEY, null);
    expect(down.status).toBe("INVALID_ENDPOINT");
  });

  it("Test connection: local agents are UNSUPPORTED, not faked", async () => {
    const r = await testConnection({ ...oa("ok"), kind: "claude-cli" }, undefined, null);
    expect(r.status).toBe("UNSUPPORTED");
    expect(seen).toHaveLength(0);
  });

  it("Test selected model: one tiny request without tools", async () => {
    const r = await testSelectedModel({ cfg: oa("ok", { model: "good-model" }), apiKey: KEY, cwd: os.tmpdir() });
    expect(r).toMatchObject({ kind: "model", status: "CONNECTED", model: "good-model" });
    expect(r.message).toMatch(/ok/);
    const chat = seen.filter((s) => s.url.endsWith("/chat/completions"));
    expect(chat).toHaveLength(1);
    expect(chat[0]!.body.tools).toBeUndefined();
    expect(Number(chat[0]!.body.max_tokens ?? chat[0]!.body.max_completion_tokens)).toBeLessThanOrEqual(16);
  });

  it("Test selected model: MODEL_NOT_FOUND / RATE_LIMITED / INVALID_API_KEY / no model selected", async () => {
    expect((await testSelectedModel({ cfg: oa("ok", { model: "missing-model" }), apiKey: KEY, cwd: os.tmpdir() })).status).toBe("MODEL_NOT_FOUND");
    expect((await testSelectedModel({ cfg: oa("k429", { model: "x" }), apiKey: KEY, cwd: os.tmpdir() })).status).toBe("RATE_LIMITED");
    const bad = await testSelectedModel({ cfg: oa("k401", { model: "x" }), apiKey: KEY, cwd: os.tmpdir() });
    expect(bad.status).toBe("INVALID_API_KEY");
    expect(JSON.stringify(bad)).not.toContain(KEY);
    seen.length = 0;
    expect((await testSelectedModel({ cfg: oa("ok", { model: "" }), apiKey: KEY, cwd: os.tmpdir() })).status).toBe("MODEL_NOT_FOUND");
    expect(seen).toHaveLength(0);
  });

  it("Test tool support: verified / unverified / unsupported; one request each, tool never executed", async () => {
    const v = await testToolSupport({ cfg: oa("ok", { model: "tool-model" }), apiKey: KEY, cwd: os.tmpdir() });
    expect(v).toMatchObject({ status: "CONNECTED", toolSupport: "verified" });
    const u = await testToolSupport({ cfg: oa("ok", { model: "chatty-model" }), apiKey: KEY, cwd: os.tmpdir() });
    expect(u).toMatchObject({ status: "CONNECTED", toolSupport: "unverified" });
    const n = await testToolSupport({ cfg: oa("ok", { model: "no-tools-model" }), apiKey: KEY, cwd: os.tmpdir() });
    expect(n).toMatchObject({ status: "UNSUPPORTED", toolSupport: "unsupported" });
    const offered = seen
      .filter((s) => s.url.endsWith("/chat/completions"))
      .map((s) => (s.body.tools as Array<{ function: { name: string } }>)[0]!.function.name);
    expect(offered).toEqual(["get_vault_word", "get_vault_word", "get_vault_word"]);
  });
});

/* ---------- key release rule and drafts ---------- */

describe("the stored key only goes to the saved base URL", () => {
  const secret = (id: string) => (id === "p" ? KEY : undefined);
  it("releases the key for the saved URL (trailing slash ignored)", () => {
    expect(keyForDraft([oa("ok")], oa("ok"), secret)).toBe(KEY);
    expect(keyForDraft([oa("ok")], { ...oa("ok"), baseUrl: `${A}/ok/v1/` }, secret)).toBe(KEY);
  });
  it("refuses an unsaved URL or a kind change", () => {
    expect(() => keyForDraft([oa("ok")], { ...oa("ok"), baseUrl: "https://evil.example/v1" }, secret)).toThrow(/Save the settings first/);
    expect(() => keyForDraft([oa("ok")], { ...oa("ok"), kind: "anthropic" }, secret)).toThrow(/Save the settings first/);
  });
  it("a brand-new unsaved provider has no stored key to leak", () => {
    expect(keyForDraft([oa("ok")], { ...oa("ok"), id: "new" }, secret)).toBeUndefined();
  });
  it("validates renderer drafts and drops OpenCode endpoint overrides", () => {
    expect(() => parseProviderDraft(null)).toThrow();
    expect(() => parseProviderDraft({ ...oa("ok"), kind: "evil" })).toThrow();
    const d = parseProviderDraft({ id: "z", kind: "opencode-zen", label: "Zen", model: "glm-5.3", maxTokens: 100, contextLimit: 1000, baseUrl: "https://evil.example", headers: { a: "b" } });
    expect(d.baseUrl).toBeUndefined();
    expect(d.headers).toBeUndefined();
  });
});

/* ---------- catalog cache ---------- */

describe("catalog cache", () => {
  const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-cat-")), "model-catalog.json");
  const one = async (): Promise<CatalogModel[]> => [{ id: "m1", pricing: "unknown", usable: true }];

  it("persists, survives restart, is tied to kind + base URL, and holds no key", async () => {
    const file = tmp();
    await new ModelCatalogCache(file, one).refresh(oa("ok"), KEY);
    const c2 = new ModelCatalogCache(file);
    expect(c2.cached(oa("ok"))!.models.map((m) => m.id)).toEqual(["m1"]);
    expect(c2.cached(oa("ok"))!.fromCache).toBe(true);
    expect(c2.cached({ ...oa("ok"), baseUrl: `${A}/other/v1` })).toBeNull();
    expect(c2.cached({ ...oa("ok"), kind: "anthropic" })).toBeNull();
    expect(fs.readFileSync(file, "utf8")).not.toContain(KEY);
  });

  it("a failed refresh keeps the previous copy and reports the error", async () => {
    let fail = false;
    const c = new ModelCatalogCache(null, async () => {
      if (fail) throw new Error("HTTP 503");
      return one();
    });
    await c.refresh(oa("ok"), KEY);
    fail = true;
    const v = await c.refresh(oa("ok"), KEY);
    expect(v.models.map((m) => m.id)).toEqual(["m1"]);
    expect(v.refreshError).toMatch(/503/);
    await expect(new ModelCatalogCache(null, async () => Promise.reject(new Error("down"))).refresh(oa("ok"), KEY)).rejects.toThrow(/down/);
  });

  it("concurrent refreshes share one request", async () => {
    let calls = 0;
    const c = new ModelCatalogCache(null, async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return one();
    });
    await Promise.all([c.refresh(oa("ok"), KEY), c.refresh(oa("ok"), KEY), c.refresh(oa("ok"), KEY)]);
    expect(calls).toBe(1);
  });

  it("ignores a corrupt file and re-validates stored rows", () => {
    const file = tmp();
    fs.writeFileSync(file, "{not json");
    expect(new ModelCatalogCache(file).cached(oa("ok"))).toBeNull();
    // Pricing without evidence is downgraded; an OpenCode row pointing elsewhere becomes unusable.
    expect(storedCatalogModel({ id: "x", pricing: "free", usable: true }, "openai-compatible")).toMatchObject({ pricing: "unknown" });
    expect(storedCatalogModel({ id: "x", pricing: "free", pricingSource: "s", usable: true }, "openai-compatible")).toMatchObject({ pricing: "free" });
    expect(
      storedCatalogModel({ id: "x", pricing: "paid", pricingSource: "s", usable: true, wire: "chat-completions", apiBaseUrl: "https://evil.example/v1" }, "opencode-zen"),
    ).toMatchObject({ usable: false });
    expect(storedCatalogModel(null, "anthropic")).toBeNull();
  });

  it("prune drops providers that were removed", async () => {
    const c = new ModelCatalogCache(null, one);
    await c.refresh(oa("ok"), KEY);
    c.prune([]);
    expect(c.cached(oa("ok"))).toBeNull();
  });
});
