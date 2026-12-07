// Gate 4I.1 phase 5: security and cache regression tests for FreeLLMAPI.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FreeLlmCatalogCache, fetchDashboardBudgets, freeLlmHeaders, freeLlmKeyFor, sanitizeErrorText } from "../src/main/freellmapi";
import type { ProviderConfig } from "../src/shared/types";

const KEY = "freellmapi-unified-security-key-0123456789";
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-sec-"));

describe("extra headers cannot inject or override auth", () => {
  it.each([
    ["Authorization", "Bearer other"],
    ["authorization", "Bearer other"],
    ["Proxy-Authorization", "x"],
    ["Cookie", "session=1"],
    ["Host", "evil.example"],
    ["Content-Length", "1"],
    ["X-API-Key", "other"],
    ["api-key", "other"],
  ])("drops %s", (name, value) => {
    const h = freeLlmHeaders({ headers: { [name]: value } }, KEY);
    expect(Object.keys(h).map((k) => k.toLowerCase()).filter((k) => k === name.toLowerCase() && k !== "authorization")).toEqual([]);
    expect(h.authorization).toBe(`Bearer ${KEY}`);
  });
  it("drops CRLF values and invalid header names", () => {
    const h = freeLlmHeaders({ headers: { "X-Evil": "a\r\nAuthorization: Bearer x", "Bad Name": "1", "X-Nl": "a\nb", "X-Ok": "fine" } }, KEY);
    expect(h).toEqual({ accept: "application/json", "X-Ok": "fine", authorization: `Bearer ${KEY}` });
  });
});

describe("the key only goes to the saved provider and URL", () => {
  const saved: ProviderConfig[] = [
    { id: "f", kind: "freellmapi", label: "F", model: "auto", baseUrl: "http://127.0.0.1:31415/v1", maxTokens: 0, contextLimit: 0 },
    { id: "a", kind: "anthropic", label: "A", model: "m", maxTokens: 0, contextLimit: 0 },
  ];
  const get = (id: string) => `${id}-secret`;
  it("refuses another host, another provider kind, and allows equivalent spellings", () => {
    expect(() => freeLlmKeyFor(saved, { id: "f", baseUrl: "http://evil.example/v1" }, get)).toThrow(/unsaved changes/);
    expect(() => freeLlmKeyFor(saved, { id: "a", baseUrl: "http://127.0.0.1:31415/v1" }, get)).toThrow();
    expect(freeLlmKeyFor(saved, { id: "f", baseUrl: "http://127.0.0.1:31415/v1/" }, get)).toBe("f-secret");
    expect(freeLlmKeyFor(saved, { id: "f", baseUrl: "http://127.0.0.1:31415" }, get)).toBe("f-secret");
  });
});

describe("error text never carries secrets", () => {
  it("redacts the key, bearer tokens and dashboard tokens passed as secrets", () => {
    const token = "a".repeat(64);
    const out = sanitizeErrorText(`x ${KEY} Bearer ${token} ${token}`, [KEY, token]);
    expect(out).not.toContain(KEY);
    expect(out).not.toContain(token);
  });
});

describe("the catalog cache file is not trusted", () => {
  it("re-validates models on load and never trusts pricing written to disk", () => {
    const file = path.join(tmp(), "c.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        providers: {
          f: {
            baseUrl: "http://127.0.0.1:31415/v1",
            all: {
              fetchedAt: "2026-12-07T00:00:00.000Z",
              models: [
                { id: "tampered", entry: "evil", status: "pwned", pricing: "free-tier", pricingSource: "trust me", contextWindow: "big", supportsTools: "yes" },
                { id: "fake-free", entry: "model", status: "ready", pricing: "free", pricingSource: "made up" },
                { id: "gw-free", entry: "model", status: "ready", pricing: "free", pricingSource: "pricing reported by the gateway: 0 per token" },
                { id: 5 },
                null,
              ],
            },
          },
        },
      }),
    );
    const models = new FreeLlmCatalogCache(file).cached("f", "http://127.0.0.1:31415/v1", "all")!.models;
    expect(models).toEqual([
      { id: "tampered", entry: "model", status: "unknown", pricing: "unknown" },
      { id: "fake-free", entry: "model", status: "ready", pricing: "unknown" },
      { id: "gw-free", entry: "model", status: "ready", pricing: "free", pricingSource: "pricing reported by the gateway: 0 per token" },
    ]);
  });
  it("starts empty from a corrupt or foreign file", () => {
    for (const body of ["not json", JSON.stringify({ version: 2, providers: {} }), JSON.stringify([1, 2])]) {
      const file = path.join(tmp(), "c.json");
      fs.writeFileSync(file, body);
      expect(new FreeLlmCatalogCache(file).cached("f", "http://127.0.0.1:31415/v1", "all")).toBeNull();
    }
  });
  it("drops a deleted provider's catalog and pricing evidence, and ties both to the base URL", async () => {
    const file = path.join(tmp(), "c.json");
    const models = [{ id: "m", entry: "model" as const, status: "ready" as const, pricing: "unknown" as const, ownedBy: "groq" }];
    const cache = new FreeLlmCatalogCache(file, async (cfg) => ({ baseUrl: cfg.baseUrl!, models, fetchedAt: "t" }));
    await cache.refresh({ id: "f", baseUrl: "http://127.0.0.1:31415/v1" }, "k", "all");
    cache.storePricing("f", { baseUrl: "http://127.0.0.1:31415/v1", rows: [{ platform: "groq", modelId: "m", monthlyTokenBudget: "~6M" }], checkedAt: "t" });
    expect(cache.findModel({ id: "f", baseUrl: "http://127.0.0.1:31415/v1", model: "m" })?.pricing).toBe("free-tier");
    // Another address: nothing from the old one is shown.
    expect(cache.cached("f", "http://localhost:3001/v1", "all")).toBeNull();
    // Evidence for a new address replaces the provider's entry for the old one.
    cache.storePricing("f", { baseUrl: "http://localhost:3001/v1", rows: [], checkedAt: "t2" });
    expect(cache.cached("f", "http://127.0.0.1:31415/v1", "all")).toBeNull();
    cache.prune([]);
    const disk = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(disk.providers).toEqual({});
  });
});

/* The dashboard session must never follow a redirect or reach another origin. */
let server: http.Server;
let base: string;
const seen: Array<{ url?: string; auth?: string }> = [];
beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization });
    res.writeHead(302, { location: "http://evil.example/api/auth/desktop-session" });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

describe("dashboard sign-in hardening", () => {
  it("does not follow a redirect and sends no session anywhere", async () => {
    await expect(fetchDashboardBudgets({ baseUrl: base })).rejects.toThrow(/did not return a session/);
    expect(seen).toEqual([{ url: "/api/auth/desktop-session", auth: undefined }]);
  });
});
