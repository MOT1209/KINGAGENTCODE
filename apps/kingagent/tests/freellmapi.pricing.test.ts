// Gate 4I.1: evidence-based pricing for FreeLLMAPI models.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FreeLlmCatalogCache, fetchDashboardBudgets } from "../src/main/freellmapi";
import {
  DASHBOARD_PRICING_SOURCE,
  applyDashboardPricing,
  classifyBudgetLabel,
  classifyPricing,
  countCatalog,
  filterFreeLlmModels,
  parseDashboardBudgets,
  parseFreeLlmCatalog,
  type FreeLlmModel,
} from "../src/shared/freellmapi";

const NOW = "2026-12-07T10:00:00.000Z";
const catalog = (rows: Array<Record<string, unknown>>) => parseFreeLlmCatalog({ data: rows })!;

describe("budget label classification (mirrors FreeLLMAPI lib/budget.ts)", () => {
  it.each([
    ["~6M", "free-tier"],
    ["~50-100M", "free-tier"],
    ["~2-3M (100/hr)", "free-tier"],
    ["~120M", "free-tier"],
    ["free · 40 RPM", "free-tier"],
    ["~3M (credits)", "trial"],
    ["~2M (credits)", "trial"],
    ["credits-based", "trial"],
    ["promo (trial)", "trial"],
    ["free · 200/hr per IP (trial)", "trial"],
    ["~? (anon)", "unknown"],
    ["", "unknown"],
    ["   ", "unknown"],
    ["5 rpd", "unknown"],
    ["~5M requests", "unknown"],
    [42, "unknown"],
    [null, "unknown"],
  ])("%j → %s", (label, expected) => {
    expect(classifyBudgetLabel(label)).toBe(expected);
  });
});

describe("dashboard catalog → pricing", () => {
  const rows = parseDashboardBudgets([
    { platform: "groq", modelId: "llama-3.3-70b-versatile", monthlyTokenBudget: "~30M" },
    { platform: "cerebras", modelId: "llama-3.3-70b-versatile", monthlyTokenBudget: "credits-based" },
    { platform: "google", modelId: "gemini-2.5-flash", monthlyTokenBudget: "~3M" },
    { platform: "custom", modelId: "my-model", monthlyTokenBudget: "" },
    { platform: "a", modelId: "split", monthlyTokenBudget: "~6M" },
    { platform: "b", modelId: "split", monthlyTokenBudget: "promo (trial)" },
    { modelId: "no-platform" },
    "junk",
  ])!;

  it("parses only rows with platform and model id", () => {
    expect(rows.map((r) => r.modelId)).toEqual(["llama-3.3-70b-versatile", "llama-3.3-70b-versatile", "gemini-2.5-flash", "my-model", "split", "split"]);
    expect(parseDashboardBudgets({ data: [] })).toBeNull();
  });

  it("matches by id and platform, records source, label and time", () => {
    const [groq, cerebras] = applyDashboardPricing(
      catalog([
        { id: "llama-3.3-70b-versatile", owned_by: "groq", execution_status: "ready" },
        { id: "llama-3.3-70b-versatile-x", owned_by: "cerebras", execution_status: "ready" },
      ]),
      rows,
      NOW,
    );
    expect(groq).toMatchObject({ pricing: "free-tier", pricingSource: DASHBOARD_PRICING_SOURCE, pricingLabel: "~30M", pricingCheckedAt: NOW });
    expect(cerebras!.pricing).toBe("unknown");
  });

  it("uses the platform to pick between rows with the same id", () => {
    const [m] = applyDashboardPricing(catalog([{ id: "llama-3.3-70b-versatile", owned_by: "cerebras", execution_status: "ready" }]), rows, NOW);
    expect(m).toMatchObject({ pricing: "trial", pricingLabel: "credits-based" });
  });

  it("keeps unknown when the platform is hidden (unify) and the rows disagree", () => {
    const [split, flash] = applyDashboardPricing(
      catalog([
        { id: "split", owned_by: "freellmapi", execution_status: "ready" },
        { id: "gemini-2.5-flash", owned_by: "freellmapi", execution_status: "ready" },
      ]),
      rows,
      NOW,
    );
    expect(split!.pricing).toBe("unknown");
    expect(flash!.pricing).toBe("free-tier"); // a single agreeing row is evidence
  });

  it("never classifies routers, unmatched models, empty labels, or overrides gateway pricing", () => {
    const models = catalog([
      { id: "auto", owned_by: "freellmapi" },
      { id: "auto:fast", owned_by: "freellmapi" },
      { id: "my-model", owned_by: "custom", execution_status: "ready" },
      { id: "not-in-dashboard", owned_by: "groq", execution_status: "ready" },
      { id: "gemini-2.5-flash", owned_by: "google", execution_status: "ready", pricing: { prompt: "0.000001", completion: "0.000002" } },
    ]);
    const out = applyDashboardPricing(models, rows, NOW);
    expect(out.map((m) => m.pricing)).toEqual(["unknown", "unknown", "unknown", "unknown", "paid"]);
    expect(out[4]!.pricingSource).toBe("pricing reported by the gateway");
  });

  it("filters: Verified Free = evidence only; Paid; Unknown Pricing", () => {
    const models = applyDashboardPricing(
      catalog([
        { id: "llama-3.3-70b-versatile", owned_by: "groq", execution_status: "ready" },
        { id: "gemini-2.5-flash", owned_by: "google", execution_status: "exhausted" },
        { id: "split", owned_by: "a", execution_status: "ready" },
        { id: "zero", owned_by: "x", execution_status: "ready", pricing: { prompt: 0, completion: 0 } },
        { id: "costly", owned_by: "x", execution_status: "ready", pricing: { prompt: 1, completion: 1 } },
        { id: "mystery-free-model:free", owned_by: "x", execution_status: "ready" },
        { id: "auto", owned_by: "freellmapi" },
      ]),
      rows,
      NOW,
    );
    const ids = (f: Parameters<typeof filterFreeLlmModels>[1]) => filterFreeLlmModels(models, f, "").map((m) => m.id);
    expect(ids("free")).toEqual(["llama-3.3-70b-versatile", "gemini-2.5-flash", "split", "zero"]);
    expect(ids("paid")).toEqual(["costly"]);
    expect(ids("unknown-pricing")).toEqual(["mystery-free-model:free"]);
    expect(countCatalog(models).verifiedFree).toBe(4);
  });

  it("does not trust malformed gateway pricing", () => {
    expect(classifyPricing({ pricing: { prompt: "abc", completion: 0 } }).pricing).toBe("unknown");
    expect(classifyPricing({ pricing: { prompt: -1, completion: 0 } }).pricing).toBe("unknown");
    expect(classifyPricing({ pricing: "free" }).pricing).toBe("unknown");
  });
});

/* ---------- desktop sign-in → /api/models → logout (mocked FreeLLMAPI desktop app) ---------- */

const TOKEN = "dashboard-session-token-0123456789abcdef";
let server: http.Server;
let base: string;
let calls: Array<{ method?: string; url?: string; auth?: string }>;
let mode: "ok" | "forbidden" | "models-401" | "not-list";

beforeAll(async () => {
  server = http.createServer((req, res) => {
    calls.push({ method: req.method, url: req.url, auth: req.headers.authorization });
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/api/auth/desktop-session" && req.method === "POST") {
      return mode === "forbidden" ? json(403, { error: { message: "Desktop sign-in is only available on this computer." } }) : json(200, { token: TOKEN });
    }
    if (req.url === "/api/models") {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { error: { message: "Authentication required" } });
      if (mode === "models-401") return json(401, { error: { message: `bad session ${TOKEN}` } });
      if (mode === "not-list") return json(200, { data: [] });
      return json(200, [{ platform: "groq", modelId: "llama-3.3-70b-versatile", monthlyTokenBudget: "~30M", keyLabel: "secret-label" }]);
    }
    if (req.url === "/api/auth/logout" && req.method === "POST") return json(200, { success: true });
    json(404, {});
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => {
  calls = [];
  mode = "ok";
});

describe("reading free tiers through the desktop app's local sign-in", () => {
  it("signs in, reads the catalog with the session, then signs out", async () => {
    const got = await fetchDashboardBudgets({ baseUrl: base });
    expect(got.rows).toEqual([{ platform: "groq", modelId: "llama-3.3-70b-versatile", monthlyTokenBudget: "~30M" }]);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(["POST /api/auth/desktop-session", "GET /api/models", "POST /api/auth/logout"]);
    expect(calls[2]!.auth).toBe(`Bearer ${TOKEN}`);
    expect(JSON.stringify(got)).not.toContain(TOKEN);
  });
  it("explains when desktop sign-in is not offered (server/Docker), and sends nothing else", async () => {
    mode = "forbidden";
    await expect(fetchDashboardBudgets({ baseUrl: base })).rejects.toThrow(/does not offer the desktop sign-in/);
    expect(calls).toHaveLength(1);
  });
  it("refuses non-local gateways before any request", async () => {
    await expect(fetchDashboardBudgets({ baseUrl: "https://gateway.example.com/v1" })).rejects.toThrow(/desktop app on this computer/);
  });
  it("still signs out after a failure and never echoes the session token", async () => {
    mode = "models-401";
    const err = await fetchDashboardBudgets({ baseUrl: base }).then(() => null, (e: Error) => e);
    expect(err?.message).toMatch(/HTTP 401/);
    expect(err?.message).not.toContain(TOKEN);
    expect(calls.at(-1)?.url).toBe("/api/auth/logout");
  });
  it("rejects a body that is not the dashboard model list", async () => {
    mode = "not-list";
    await expect(fetchDashboardBudgets({ baseUrl: base })).rejects.toThrow(/not a model list/);
  });
});

describe("pricing evidence in the catalog cache", () => {
  const models: FreeLlmModel[] = catalog([
    { id: "llama-3.3-70b-versatile", owned_by: "groq", execution_status: "ready" },
    { id: "other", owned_by: "groq", execution_status: "ready" },
  ]);
  const fetcher = async () => ({ baseUrl: "http://127.0.0.1:31415/v1", models, fetchedAt: NOW });
  const budgets = { baseUrl: "http://127.0.0.1:31415/v1", rows: [{ platform: "groq", modelId: "llama-3.3-70b-versatile", monthlyTokenBudget: "~30M" }], checkedAt: NOW };

  it("overlays stored evidence on cached and fresh views, survives a restart, and is tied to the base URL", async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-pricing-")), "cache.json");
    const cache = new FreeLlmCatalogCache(file, fetcher);
    const cfg = { id: "freellmapi", baseUrl: "http://127.0.0.1:31415/v1" };
    await cache.refresh(cfg, "k", "all");
    cache.storePricing("freellmapi", budgets);
    expect(cache.cached("freellmapi", cfg.baseUrl, "all")!.models.map((m) => m.pricing)).toEqual(["free-tier", "unknown"]);
    expect((await cache.refresh(cfg, "k", "all")).models[0]!.pricing).toBe("free-tier");
    expect(cache.pricingCheckedAt("freellmapi", cfg.baseUrl)).toBe(NOW);

    const reloaded = new FreeLlmCatalogCache(file, fetcher);
    expect(reloaded.findModel({ ...cfg, model: "llama-3.3-70b-versatile" })).toMatchObject({ pricing: "free-tier", pricingLabel: "~30M" });
    // Raw models on disk stay as the gateway sent them; evidence is stored separately.
    const disk = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(disk.providers.freellmapi.all.models[0].pricing).toBe("unknown");
    expect(disk.providers.freellmapi.pricing.checkedAt).toBe(NOW);
    expect(reloaded.pricingCheckedAt("freellmapi", "http://localhost:3001/v1")).toBeUndefined();
  });
});

/* ---------- opt-in live check against a running FreeLLMAPI desktop app ---------- */

const LIVE_URL = process.env.KINGAGENT_LIVE_FREELLMAPI_URL;
describe.skipIf(!LIVE_URL)("LIVE: FreeLLMAPI desktop app free tiers", () => {
  it("reads real budget rows and classifies them", async () => {
    const got = await fetchDashboardBudgets({ baseUrl: LIVE_URL, requestTimeoutMs: 30_000 });
    const classes: Record<string, number> = {};
    for (const r of got.rows) classes[classifyBudgetLabel(r.monthlyTokenBudget)] = (classes[classifyBudgetLabel(r.monthlyTokenBudget)] ?? 0) + 1;
    console.log(`[live] ${got.rows.length} dashboard rows; classes ${JSON.stringify(classes)}`);
    expect(got.rows.length).toBeGreaterThan(0);
  });
});
