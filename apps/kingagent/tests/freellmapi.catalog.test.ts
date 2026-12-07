import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  FreeLlmCatalogCache,
  FreeLlmError,
  fetchFreeLlmModels,
  freeLlmHeaders,
  freeLlmKeyFor,
  parseFreeLlmDraft,
  sanitizeErrorText,
  testFreeLlmConnection,
  type FetchedCatalog,
} from "../src/main/freellmapi";
import { listModels } from "../src/main/providerTools";
import {
  FREELLMAPI_FILTERS,
  FREELLMAPI_ROUTING_MODES,
  classifyPricing,
  filterFreeLlmModels,
  routingTargets,
  countCatalog,
  parseFreeLlmCatalog,
  parseFreeLlmModel,
  type FreeLlmCatalogScope,
} from "../src/shared/freellmapi";
import type { ProviderConfig } from "../src/shared/types";

const KEY = "freellmapi-unified-test-key-0123456789";

/** Shaped like FreeLLMAPI v0.16.67 GET /v1/models (server/src/routes/proxy.ts). */
const CATALOG = {
  object: "list",
  data: [
    { id: "auto", object: "model", created: 0, owned_by: "freellmapi", name: "Auto (router picks the best available model)", context_window: 131072, context_length: 131072, max_context_window: 200000, available: true, unavailable_reason: null },
    { id: "fusion", object: "model", created: 0, owned_by: "freellmapi", name: "Fusion (panel of models answer in parallel, a judge synthesizes one answer)", context_window: 131072, available: true, unavailable_reason: null },
    { id: "claude-sonnet-4-5", object: "model", created: 0, owned_by: "freellmapi", name: "Claude Sonnet", context_window: 131072, available: true, unavailable_reason: null },
    { id: "auto:coding", object: "model", created: 0, owned_by: "freellmapi", name: "Auto: coding (named fallback chain)", context_window: null, available: false, unavailable_reason: "no_models" },
    { id: "llama-3.3-70b-versatile", object: "model", created: 0, owned_by: "groq", name: "Llama 3.3 70B", context_window: 131072, context_length: 131072, available: true, unavailable_reason: null, execution_status: "ready", supported_parameters: ["temperature", "tools", "tool_choice"] },
    { id: "gemini-2.5-flash", object: "model", created: 0, owned_by: "google", name: "Gemini 2.5 Flash", context_window: 1000000, available: true, unavailable_reason: null, execution_status: "exhausted", supported_parameters: ["temperature", "tools"] },
    { id: "command-a", object: "model", created: 0, owned_by: "cohere", name: "Command A", context_window: 256000, available: false, unavailable_reason: "no_key", execution_status: "needsKey", supported_parameters: ["temperature"] },
    { id: "deepseek-r1:free", object: "model", created: 0, owned_by: "openrouter", name: "DeepSeek R1 (free)", context_window: 64000, available: false, unavailable_reason: "disabled", execution_status: "needsKey" },
  ],
};
const catalogWith = (rows: unknown[]) => ({ object: "list", data: rows });
const ROUTERS = CATALOG.data.slice(0, 4);

/* ---------- parsing and classification ---------- */

describe("FreeLLMAPI catalog parsing", () => {
  const models = parseFreeLlmCatalog(CATALOG)!;
  const byId = (id: string) => models.find((m) => m.id === id)!;

  it("parses every row and keeps the documented metadata", () => {
    expect(models).toHaveLength(8);
    expect(byId("llama-3.3-70b-versatile")).toEqual({
      id: "llama-3.3-70b-versatile",
      entry: "model",
      name: "Llama 3.3 70B",
      ownedBy: "groq",
      status: "ready",
      available: true,
      contextWindow: 131072,
      supportsTools: true,
      pricing: "unknown",
    });
  });
  it("separates routing entries from models", () => {
    expect(models.filter((m) => m.entry === "router").map((m) => m.id)).toEqual(["auto", "fusion", "claude-sonnet-4-5", "auto:coding"]);
    expect(byId("auto").status).toBe("unknown");
    expect(byId("auto:coding")).toMatchObject({ available: false, unavailableReason: "no_models" });
  });
  it("maps the three documented execution statuses and treats anything else as unknown", () => {
    expect(byId("gemini-2.5-flash").status).toBe("exhausted");
    expect(byId("command-a")).toMatchObject({ status: "needsKey", available: false, unavailableReason: "no_key" });
    expect(parseFreeLlmModel({ id: "x", owned_by: "groq", execution_status: "READY" })!.status).toBe("ready");
    expect(parseFreeLlmModel({ id: "x", owned_by: "groq", execution_status: "busy" })!.status).toBe("unknown");
    expect(parseFreeLlmModel({ id: "x", owned_by: "groq" })!).toMatchObject({ entry: "model", status: "unknown" });
  });
  it("reads tool support only from supported_parameters", () => {
    expect(byId("command-a").supportsTools).toBe(false);
    expect(byId("deepseek-r1:free").supportsTools).toBeUndefined();
  });
  it("never treats a model as free because of its name or suffix", () => {
    expect(byId("deepseek-r1:free").pricing).toBe("unknown");
    expect(countCatalog(models).verifiedFree).toBe(0);
  });
  it("classifies pricing only from reported per-token prices", () => {
    expect(classifyPricing({ pricing: { prompt: "0", completion: "0" } })).toMatchObject({ pricing: "free" });
    expect(classifyPricing({ pricing: { prompt: 0, completion: 0.000002 } })).toMatchObject({ pricing: "paid" });
    expect(classifyPricing({ pricing: { prompt: "0" } }).pricing).toBe("unknown");
    expect(classifyPricing({ pricing: { prompt: "-1", completion: "0" } }).pricing).toBe("unknown");
    expect(classifyPricing({}).pricing).toBe("unknown");
    expect(classifyPricing({ id: "gpt-oss:free", free: true }).pricing).toBe("unknown");
  });
  it("counts models, routers and statuses", () => {
    expect(countCatalog(models)).toEqual({ models: 4, routers: 4, ready: 1, needsKey: 2, exhausted: 1, unknown: 0, verifiedFree: 0 });
  });
  it("rejects bodies that are not a model list, skips bad rows and duplicates", () => {
    expect(parseFreeLlmCatalog({ models: [] })).toBeNull();
    expect(parseFreeLlmCatalog("nope")).toBeNull();
    expect(parseFreeLlmCatalog(null)).toBeNull();
    expect(parseFreeLlmCatalog(catalogWith([null, 1, {}, { id: "" }, { id: "a" }, { id: "a" }]))!.map((m) => m.id)).toEqual(["a"]);
  });
  it("does not invent a display name or description", () => {
    const m = parseFreeLlmModel({ id: "plain", owned_by: "groq", execution_status: "ready" })!;
    expect(m.name).toBeUndefined();
    expect(m.description).toBeUndefined();
    expect(parseFreeLlmModel({ id: "same", name: "same" })!.name).toBeUndefined();
  });
});

/* ---------- mocked gateway ---------- */

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;
let server: http.Server;
let base: string;
let handler: Handler;
let requests: Array<{ method?: string; url?: string; headers: http.IncomingHttpHeaders }>;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers });
    handler(req, res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => {
  requests = [];
  handler = (_req, res) => json(res, 200, CATALOG);
});

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}
const cfg = (patch: Partial<ProviderConfig> = {}): Pick<ProviderConfig, "baseUrl" | "headers" | "requestTimeoutMs"> => ({ baseUrl: base, ...patch });

describe("FreeLLMAPI connection test (mocked HTTP)", () => {
  it("connects with one authenticated GET /v1/models and no completion", async () => {
    const { result, catalog } = await testFreeLlmConnection(cfg({ baseUrl: `${base}/` }), KEY);
    expect(result).toMatchObject({ outcome: "connected", level: "success", baseUrl: base, httpStatus: 200 });
    expect(result.counts).toMatchObject({ models: 4, ready: 1, routers: 4 });
    expect(result.message).toMatch(/1 of 4 models can run now/);
    expect(result.notes.join(" ")).toMatch(/no pricing/);
    expect(catalog?.models).toHaveLength(8);
    expect(requests).toEqual([expect.objectContaining({ method: "GET", url: "/v1/models" })]);
    expect(requests[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(requests.some((r) => r.url?.includes("chat"))).toBe(false);
  });
  it("reports an invalid API key without echoing it", async () => {
    handler = (req, res) => json(res, 401, { error: { message: `Invalid key ${req.headers.authorization}` } });
    const { result } = await testFreeLlmConnection(cfg(), KEY);
    expect(result).toMatchObject({ outcome: "auth-failed", level: "danger", httpStatus: 401 });
    expect(result.message).toMatch(/rejected the API key/);
    expect(JSON.stringify(result)).not.toContain(KEY);
  });
  it("rejects an invalid base URL before any request", async () => {
    const { result } = await testFreeLlmConnection(cfg({ baseUrl: "localhost:3001" }), KEY);
    expect(result).toMatchObject({ outcome: "invalid-url", level: "danger" });
    expect(requests).toHaveLength(0);
  });
  it("requires the unified key before any request", async () => {
    const { result } = await testFreeLlmConnection(cfg(), undefined);
    expect(result).toMatchObject({ outcome: "missing-key", level: "danger" });
    expect(requests).toHaveLength(0);
  });
  it("times out a gateway that does not answer", async () => {
    handler = () => {
      /* never answers */
    };
    const t0 = Date.now();
    const { result } = await testFreeLlmConnection(cfg({ requestTimeoutMs: 1000 }), KEY);
    expect(result).toMatchObject({ outcome: "timeout", level: "danger" });
    expect(result.message).toMatch(/did not answer within 1 s/);
    expect(Date.now() - t0).toBeLessThan(5000);
  });
  it("explains a refused connection", async () => {
    const closed = http.createServer();
    await new Promise<void>((r) => closed.listen(0, "127.0.0.1", r));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((r) => closed.close(() => r()));
    const { result } = await testFreeLlmConnection(cfg({ baseUrl: `http://127.0.0.1:${port}/v1` }), KEY);
    expect(result).toMatchObject({ outcome: "network-error", level: "danger" });
    expect(result.message).toMatch(/Nothing is listening at 127\.0\.0\.1:\d+/);
  });
  it("warns when the gateway lists no models", async () => {
    handler = (_req, res) => json(res, 200, catalogWith([]));
    const { result } = await testFreeLlmConnection(cfg(), KEY);
    expect(result).toMatchObject({ outcome: "upstream-config-required", level: "warning" });
    expect(result.message).toMatch(/lists no models/);
  });
  it("warns that upstream keys are needed when every model needs a key", async () => {
    handler = (_req, res) => json(res, 200, catalogWith([...ROUTERS, CATALOG.data[6], CATALOG.data[7]]));
    const { result } = await testFreeLlmConnection(cfg(), KEY);
    expect(result).toMatchObject({ outcome: "upstream-config-required", level: "warning" });
    expect(result.message).toMatch(/upstream key/);
  });
  it("warns that nothing is usable right now when models are exhausted", async () => {
    handler = (_req, res) => json(res, 200, catalogWith([...ROUTERS, CATALOG.data[5], CATALOG.data[6]]));
    const { result } = await testFreeLlmConnection(cfg(), KEY);
    expect(result).toMatchObject({ outcome: "no-usable-models", level: "warning" });
    expect(result.message).toMatch(/1 are rate-limited or out of quota/);
  });
  it("says so when the server reports no execution status", async () => {
    handler = (_req, res) => json(res, 200, catalogWith([{ id: "m1", owned_by: "x" }, { id: "m2", owned_by: "y" }]));
    const { result } = await testFreeLlmConnection(cfg(), KEY);
    expect(result).toMatchObject({ outcome: "connected", level: "warning" });
    expect(result.notes.join(" ")).toMatch(/execution_status/);
  });
  it("flags responses that are not a FreeLLMAPI model list", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html>dashboard</html>");
    };
    expect((await testFreeLlmConnection(cfg(), KEY)).result).toMatchObject({ outcome: "unexpected-response" });
    handler = (_req, res) => json(res, 200, { models: [] });
    expect((await testFreeLlmConnection(cfg(), KEY)).result.message).toMatch(/did not return a model list/);
    handler = (_req, res) => json(res, 404, { error: "not found" });
    expect((await testFreeLlmConnection(cfg(), KEY)).result.message).toMatch(/HTTP 404\). Check the base URL/);
  });
  it("hides HTML error pages and keeps server messages short", async () => {
    handler = (_req, res) => {
      res.writeHead(502, { "content-type": "text/html" });
      res.end(`<html><body>Bad gateway ${"x".repeat(5000)}</body></html>`);
    };
    const { result } = await testFreeLlmConnection(cfg(), KEY);
    expect(result.message).toBe("FreeLLMAPI returned HTTP 502.");
  });
  it("does not follow redirects with the key", async () => {
    handler = (req, res) => {
      if (req.url === "/v1/models") {
        res.writeHead(301, { location: "/elsewhere/v1/models" });
        res.end();
      } else json(res, 200, CATALOG);
    };
    const { result } = await testFreeLlmConnection(cfg(), KEY);
    expect(result).toMatchObject({ outcome: "unexpected-response", httpStatus: 301 });
    expect(result.message).toMatch(/redirects/);
    expect(requests.map((r) => r.url)).toEqual(["/v1/models"]);
  });
});

describe("FreeLLMAPI model discovery (mocked HTTP)", () => {
  it("fetches the full catalog", async () => {
    const got = await fetchFreeLlmModels(cfg(), KEY, "all");
    expect(got.models.map((m) => m.id)).toContain("command-a");
    expect(requests[0]!.url).toBe("/v1/models");
    expect(Date.parse(got.fetchedAt)).not.toBeNaN();
  });
  it("asks for available models with ?available=true", async () => {
    handler = (_req, res) => json(res, 200, catalogWith(CATALOG.data.filter((m) => m.available)));
    const got = await fetchFreeLlmModels(cfg(), KEY, "available");
    expect(requests[0]!.url).toBe("/v1/models?available=true");
    expect(got.models.every((m) => m.available !== false)).toBe(true);
  });
  it("sends permitted extra headers but never lets them replace the key", async () => {
    await fetchFreeLlmModels(cfg({ headers: { "X-Team": "alking", Authorization: "Bearer evil", Cookie: "a=b", "Bad Header": "x" } }), KEY, "all");
    expect(requests[0]!.headers["x-team"]).toBe("alking");
    expect(requests[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(requests[0]!.headers.cookie).toBeUndefined();
  });
  it("supports cancellation", async () => {
    handler = () => {
      /* never answers */
    };
    const ac = new AbortController();
    const p = fetchFreeLlmModels(cfg({ requestTimeoutMs: 60_000 }), KEY, "all", ac.signal);
    setTimeout(() => ac.abort(), 50);
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
  });
  it("serves generic model listing for FreeLLMAPI with ids only", async () => {
    const ids = await listModels({ id: "f", kind: "freellmapi", label: "F", model: "", baseUrl: base, maxTokens: 0, contextLimit: 0 }, KEY);
    expect(ids).toContain("auto");
    expect(ids).toContain("llama-3.3-70b-versatile");
  });
});

/* ---------- cache ---------- */

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
const fetched = (ids: string[], baseUrl = "http://localhost:3001/v1"): FetchedCatalog => ({
  baseUrl,
  models: ids.map((id) => parseFreeLlmModel({ id, owned_by: "groq", execution_status: "ready" })!),
  fetchedAt: new Date().toISOString(),
});
const P = { id: "freellmapi", baseUrl: "http://localhost:3001/v1" };

describe("FreeLLMAPI catalog cache", () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-freellm-cache-"));
    file = path.join(dir, "freellmapi-catalog.json");
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("stores the catalog with its time and serves it as a cached copy", async () => {
    const cache = new FreeLlmCatalogCache(file, async () => fetched(["a", "b"]));
    const fresh = await cache.refresh(P, KEY, "all");
    expect(fresh).toMatchObject({ fromCache: false, scope: "all", baseUrl: P.baseUrl });
    const again = new FreeLlmCatalogCache(file).cached(P.id, "http://localhost:3001/v1/", "all");
    expect(again).toMatchObject({ fromCache: true, fetchedAt: fresh.fetchedAt });
    expect(again!.models.map((m) => m.id)).toEqual(["a", "b"]);
    expect(fs.readFileSync(file, "utf8")).not.toContain(KEY);
  });
  it("shares one request between concurrent refreshes", async () => {
    let calls = 0;
    const d = deferred<FetchedCatalog>();
    const cache = new FreeLlmCatalogCache(null, () => {
      calls++;
      return d.promise;
    });
    const a = cache.refresh(P, KEY, "all");
    const b = cache.refresh(P, KEY, "all");
    d.resolve(fetched(["a"]));
    expect(await a).toEqual(await b);
    expect(calls).toBe(1);
    // A different scope is a different request.
    await cache.refresh(P, KEY, "available").catch(() => {});
    expect(calls).toBe(2);
  });
  it("keeps the previous catalog when a refresh fails", async () => {
    let fail = false;
    const cache = new FreeLlmCatalogCache(file, async () => {
      if (fail) throw new FreeLlmError("network-error", "Nothing is listening at localhost:3001.");
      return fetched(["a"]);
    });
    await cache.refresh(P, KEY, "all");
    fail = true;
    const view = await cache.refresh(P, KEY, "all");
    expect(view).toMatchObject({ fromCache: true, refreshError: "Nothing is listening at localhost:3001." });
    expect(view.models.map((m) => m.id)).toEqual(["a"]);
    expect(new FreeLlmCatalogCache(file).cached(P.id, P.baseUrl, "all")!.models).toHaveLength(1);
  });
  it("throws when a refresh fails and nothing is cached", async () => {
    const cache = new FreeLlmCatalogCache(null, async () => {
      throw new FreeLlmError("auth-failed", "rejected");
    });
    await expect(cache.refresh(P, KEY, "all")).rejects.toMatchObject({ outcome: "auth-failed" });
  });
  it("never lets an older response overwrite a newer one", async () => {
    const first = deferred<FetchedCatalog>();
    const second = deferred<FetchedCatalog>();
    const queue = [first, second];
    const cache = new FreeLlmCatalogCache(null, () => queue.shift()!.promise);
    const oldUrl = cache.refresh(P, KEY, "all");
    const newUrl = cache.refresh({ ...P, baseUrl: "http://127.0.0.1:31415/v1" }, KEY, "all");
    second.resolve(fetched(["new"], "http://127.0.0.1:31415/v1"));
    await newUrl;
    first.resolve(fetched(["old"]));
    await oldUrl;
    expect(cache.cached(P.id, "http://127.0.0.1:31415/v1", "all")!.models.map((m) => m.id)).toEqual(["new"]);
    expect(cache.cached(P.id, P.baseUrl, "all")).toBeNull();
  });
  it("ignores a cached catalog from another base URL", async () => {
    const cache = new FreeLlmCatalogCache(null, async (c) => fetched(["a"], c.baseUrl));
    await cache.refresh(P, KEY, "all");
    expect(cache.cached(P.id, "http://localhost:4000/v1", "all")).toBeNull();
    expect(cache.cached(P.id, P.baseUrl, "available")).toBeNull();
  });
  it("forgets removed providers", async () => {
    const cache = new FreeLlmCatalogCache(file, async () => fetched(["a"]));
    await cache.refresh(P, KEY, "all");
    await cache.refresh({ ...P, id: "freellmapi-2" }, KEY, "all");
    cache.prune(["freellmapi-2"]);
    const reloaded = new FreeLlmCatalogCache(file);
    expect(reloaded.cached("freellmapi", P.baseUrl, "all")).toBeNull();
    expect(reloaded.cached("freellmapi-2", P.baseUrl, "all")).not.toBeNull();
  });
  it("survives a corrupt cache file", () => {
    fs.writeFileSync(file, "{not json");
    expect(new FreeLlmCatalogCache(file).cached(P.id, P.baseUrl, "all")).toBeNull();
  });
  it("rejects an invalid URL without fetching", async () => {
    let calls = 0;
    const cache = new FreeLlmCatalogCache(null, async () => {
      calls++;
      return fetched([]);
    });
    await expect(cache.refresh({ ...P, baseUrl: "nope" }, KEY, "all" as FreeLlmCatalogScope)).rejects.toMatchObject({ outcome: "invalid-url" });
    expect(calls).toBe(0);
  });
});

/* ---------- key release and IPC input ---------- */

describe("FreeLLMAPI key release", () => {
  const saved: ProviderConfig[] = [
    { id: "freellmapi", kind: "freellmapi", label: "F", model: "", baseUrl: "http://localhost:3001/v1", maxTokens: 0, contextLimit: 0 },
    { id: "anthropic", kind: "anthropic", label: "A", model: "", maxTokens: 0, contextLimit: 0 },
  ];
  const secrets: Record<string, string> = { freellmapi: KEY, anthropic: "sk-ant-secret", "freellmapi-2": "draft-key" };
  const asked: string[] = [];
  const get = (id: string) => {
    asked.push(id);
    return secrets[id];
  };
  beforeEach(() => {
    asked.length = 0;
  });

  it("releases the key to the saved base URL, in any equivalent spelling", () => {
    expect(freeLlmKeyFor(saved, { id: "freellmapi", baseUrl: "http://localhost:3001/v1/" }, get)).toBe(KEY);
    expect(freeLlmKeyFor(saved, { id: "freellmapi", baseUrl: "http://localhost:3001" }, get)).toBe(KEY);
  });
  it("keeps the key when the base URL has unsaved changes", () => {
    expect(() => freeLlmKeyFor(saved, { id: "freellmapi", baseUrl: "https://attacker.example/v1" }, get)).toThrow(/unsaved changes/);
    expect(asked).toEqual([]);
  });
  it("never releases another provider's key", () => {
    expect(() => freeLlmKeyFor(saved, { id: "anthropic", baseUrl: "https://attacker.example/v1" }, get)).toThrow(FreeLlmError);
    expect(asked).toEqual([]);
  });
  it("uses the key stored for a new draft provider", () => {
    expect(freeLlmKeyFor(saved, { id: "freellmapi-2", baseUrl: "http://localhost:3001/v1" }, get)).toBe("draft-key");
  });
  it("validates renderer input and keeps only what the client needs", () => {
    const d = parseFreeLlmDraft({ id: "freellmapi", kind: "freellmapi", label: "F", model: "x", baseUrl: base, requestTimeoutMs: 5, headers: { "X-A": "1" }, extraBody: { evil: true } });
    expect(d).toEqual({ id: "freellmapi", kind: "freellmapi", label: "F", model: "x", baseUrl: base, headers: { "X-A": "1" }, requestTimeoutMs: 1000, maxTokens: 0, contextLimit: 0 });
    expect(() => parseFreeLlmDraft({ id: "x", kind: "openai-compatible" })).toThrow(/Not a FreeLLMAPI/);
    expect(() => parseFreeLlmDraft({ id: "x".repeat(201), kind: "freellmapi" })).toThrow(/id/);
    expect(() => parseFreeLlmDraft({ id: "x", kind: "freellmapi", baseUrl: 5 })).toThrow(/base URL/);
    expect(() => parseFreeLlmDraft({ id: "x", kind: "freellmapi", headers: { a: 1 } })).toThrow(/headers/);
    expect(() => parseFreeLlmDraft(null)).toThrow();
  });
});

describe("FreeLLMAPI error sanitizing", () => {
  it("removes keys and bearer tokens and keeps messages short", () => {
    expect(sanitizeErrorText(`bad key ${KEY}`, [KEY])).toBe("bad key [redacted]");
    expect(sanitizeErrorText("Authorization: Bearer abc.def-123")).toBe("Authorization: Bearer [redacted]");
    expect(sanitizeErrorText("leaked freellmapi-abcdef123456 and sk-cp-1234567890")).toBe("leaked [redacted] and [redacted]");
    expect(sanitizeErrorText("x".repeat(1000)).length).toBeLessThanOrEqual(301);
  });
  it("builds headers with only the bearer key for auth", () => {
    expect(freeLlmHeaders({ headers: { "x-api-key": "other", "X-Ok": "1" } }, KEY)).toEqual({ accept: "application/json", "X-Ok": "1", authorization: `Bearer ${KEY}` });
    expect(freeLlmHeaders({}, undefined)).toEqual({ accept: "application/json" });
  });
});

/* ---------- selector filters and routing modes ---------- */

describe("FreeLLMAPI selector filters", () => {
  const models = [
    ...parseFreeLlmCatalog(CATALOG)!,
    parseFreeLlmModel({ id: "verified-free", owned_by: "groq", name: "Priced Zero", execution_status: "ready", pricing: { prompt: "0", completion: "0" } })!,
  ];
  const ids = (f: Parameters<typeof filterFreeLlmModels>[1], q = "") => filterFreeLlmModels(models, f, q).map((m) => m.id);

  it("offers availability and pricing filters", () => {
    expect(FREELLMAPI_FILTERS.map((f) => f.label)).toEqual([
      "All Models",
      "Available Now",
      "Verified Free",
      "Paid",
      "Unknown Pricing",
      "Requires Configuration",
      "Temporarily Unavailable",
    ]);
  });
  it("never lists routing entries as models", () => {
    expect(ids("all")).toEqual(["llama-3.3-70b-versatile", "gemini-2.5-flash", "command-a", "deepseek-r1:free", "verified-free"]);
  });
  it("filters by execution status, not by presence in the catalog", () => {
    expect(ids("available")).toEqual(["llama-3.3-70b-versatile", "verified-free"]);
    expect(ids("needs-config")).toEqual(["command-a", "deepseek-r1:free"]);
    expect(ids("unavailable")).toEqual(["gemini-2.5-flash"]);
  });
  it("shows only verified free models under Free", () => {
    expect(ids("free")).toEqual(["verified-free"]);
    expect(filterFreeLlmModels(parseFreeLlmCatalog(CATALOG)!, "free", "")).toEqual([]);
  });
  it("searches id, display name and provider, case-insensitively", () => {
    expect(ids("all", "LLAMA")).toEqual(["llama-3.3-70b-versatile"]);
    expect(ids("all", "command a")).toEqual(["command-a"]);
    expect(ids("all", "google")).toEqual(["gemini-2.5-flash"]);
    expect(ids("available", "google")).toEqual([]);
  });
  it("lists the documented routing modes first, then the listed router entries, preserving exact ids", () => {
    const r = routingTargets(models);
    expect(r.slice(0, 6).map((x) => x.id)).toEqual(FREELLMAPI_ROUTING_MODES.map((m) => m.id));
    expect(r.slice(0, 6).every((x) => x.documented)).toBe(true);
    expect(r.find((x) => x.id === "auto")!.listed?.id).toBe("auto");
    expect(r.slice(6).map((x) => x.id)).toEqual(["fusion", "claude-sonnet-4-5", "auto:coding"]);
    expect(r.find((x) => x.id === "auto:coding")!.listed?.available).toBe(false);
    expect(FREELLMAPI_ROUTING_MODES.map((m) => m.id)).toEqual(["auto", "auto:balanced", "auto:smart", "auto:fast", "auto:reliable", "auto:cheap"]);
  });
  it("offers routing modes even before a catalog is fetched", () => {
    expect(routingTargets([]).map((x) => x.id)).toEqual(FREELLMAPI_ROUTING_MODES.map((m) => m.id));
  });
});

describe("draft model id (Gate 4I.1)", () => {
  it("carries the selected model for Test selected model, and validates it", async () => {
    const { parseFreeLlmDraft } = await import("../src/main/freellmapi");
    expect(parseFreeLlmDraft({ id: "f", kind: "freellmapi", model: " auto:fast " }).model).toBe("auto:fast");
    expect(parseFreeLlmDraft({ id: "f", kind: "freellmapi" }).model).toBe("");
    expect(() => parseFreeLlmDraft({ id: "f", kind: "freellmapi", model: "x".repeat(301) })).toThrow(/Invalid model id/);
    expect(() => parseFreeLlmDraft({ id: "f", kind: "freellmapi", model: 5 })).toThrow(/Invalid model id/);
  });
});
