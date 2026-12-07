// FreeLLMAPI catalog client: connection test, model discovery and the local catalog cache.
// Runs only in the main process: the unified key never reaches the renderer.
import fs from "node:fs";
import {
  applyDashboardPricing,
  clampTimeoutMs,
  countCatalog,
  isLoopbackHost,
  MAX_CATALOG_ENTRIES,
  normalizeFreeLlmBaseUrl,
  parseDashboardBudgets,
  parseFreeLlmCatalog,
  type DashboardBudgetRow,
  type ConnectionOutcome,
  type ConnectionResult,
  type FreeLlmCatalogScope,
  type FreeLlmCatalogView,
  type FreeLlmModel,
} from "../shared/freellmapi";
import type { ProviderConfig } from "../shared/types";
import { writeJsonAtomic } from "./settings";

export class FreeLlmError extends Error {
  constructor(
    readonly outcome: ConnectionOutcome,
    message: string,
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "FreeLlmError";
  }
}

/* ---------- request helpers ---------- */

// Headers a user-supplied "extra headers" entry may never set: auth is ours alone.
const BLOCKED_HEADERS = new Set(["authorization", "proxy-authorization", "cookie", "host", "content-length", "x-api-key", "api-key"]);
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

export function freeLlmHeaders(cfg: Pick<ProviderConfig, "headers">, apiKey: string | undefined): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  for (const [name, value] of Object.entries(cfg.headers ?? {})) {
    if (typeof value !== "string" || !HEADER_NAME.test(name) || BLOCKED_HEADERS.has(name.toLowerCase()) || /[\r\n]/.test(value)) continue;
    headers[name] = value;
  }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  return headers;
}

/** Make server or network text safe to show: no keys, no bearer tokens, short. */
export function sanitizeErrorText(text: string, secrets: Array<string | undefined> = []): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join("[redacted]");
  out = out
    .replace(/(bearer\s+)[^\s"',;]+/gi, "$1[redacted]")
    .replace(/\b(?:sk-cp|sk|freellmapi)[-_][A-Za-z0-9._-]{6,}/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  return out.length > 300 ? `${out.slice(0, 300)}…` : out;
}

/** The useful part of an error body: `{error:{message}}`, `{message}`, `{error:"..."}` or plain text. */
export function errorDetail(text: string, apiKey: string | undefined): string {
  let detail = text;
  try {
    const j = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown };
    const m = typeof j.error === "string" ? j.error : (j.error?.message ?? j.message);
    if (typeof m === "string") detail = m;
  } catch {
    /* not JSON */
  }
  // HTML error pages (reverse proxies) are noise.
  if (/^\s*</.test(detail)) return "";
  return sanitizeErrorText(detail, [apiKey]);
}

function networkError(err: unknown, base: string, timeoutMs: number): FreeLlmError {
  const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  if (e?.name === "TimeoutError") {
    return new FreeLlmError("timeout", `FreeLLMAPI at ${base} did not answer within ${Math.round(timeoutMs / 1000)} s. Check that it is running, or raise the request timeout.`);
  }
  const code = e?.cause?.code;
  const host = (() => {
    try {
      return new URL(base).host;
    } catch {
      return base;
    }
  })();
  if (code === "ECONNREFUSED") return new FreeLlmError("network-error", `Nothing is listening at ${host}. Is FreeLLMAPI running, and is this its port?`);
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return new FreeLlmError("network-error", `The host in ${base} could not be found.`);
  if (code === "ECONNRESET") return new FreeLlmError("network-error", `${host} closed the connection. Check the base URL (http vs https) and the port.`);
  if (typeof code === "string" && /CERT|SSL|TLS/i.test(code)) return new FreeLlmError("network-error", `TLS certificate problem talking to ${host} (${code}).`);
  const why = sanitizeErrorText(e?.cause?.message ?? e?.message ?? "unknown error");
  return new FreeLlmError("network-error", `Cannot reach FreeLLMAPI at ${base}: ${why}`);
}

/** A full FreeLLMAPI catalog is a few hundred KB; anything far larger is not a model list. */
const MAX_CATALOG_BYTES = 20_000_000;

export interface FetchedCatalog {
  baseUrl: string;
  models: FreeLlmModel[];
  fetchedAt: string;
}

/**
 * GET {base}/models (scope "all") or {base}/models?available=true (scope "available").
 * Validates the URL and key first, never follows redirects with the key, and maps every
 * failure to a FreeLlmError whose message is safe to show.
 */
export async function fetchFreeLlmModels(
  cfg: Pick<ProviderConfig, "baseUrl" | "headers" | "requestTimeoutMs">,
  apiKey: string | undefined,
  scope: FreeLlmCatalogScope,
  signal?: AbortSignal,
): Promise<FetchedCatalog> {
  const base = normalizeFreeLlmBaseUrl(cfg.baseUrl);
  if (!base.ok) throw new FreeLlmError("invalid-url", base.error);
  if (!apiKey) throw new FreeLlmError("missing-key", "No unified API key is stored. Copy it from the Keys page of the FreeLLMAPI dashboard and save it here.");
  const timeoutMs = clampTimeoutMs(cfg.requestTimeoutMs);
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const url = `${base.url}/models${scope === "available" ? "?available=true" : ""}`;

  let res: Response;
  let text: string;
  try {
    res = await fetch(url, { headers: freeLlmHeaders(cfg, apiKey), signal: combined, redirect: "manual" });
    if (Number(res.headers.get("content-length") ?? 0) > MAX_CATALOG_BYTES) {
      await res.body?.cancel().catch(() => {});
      throw new FreeLlmError("unexpected-response", `${base.url}/models returned more than ${MAX_CATALOG_BYTES / 1_000_000} MB. Is this a FreeLLMAPI server?`, res.status);
    }
    text = await res.text();
    if (text.length > MAX_CATALOG_BYTES) {
      throw new FreeLlmError("unexpected-response", `${base.url}/models returned more than ${MAX_CATALOG_BYTES / 1_000_000} MB. Is this a FreeLLMAPI server?`, res.status);
    }
  } catch (err) {
    if (signal?.aborted || err instanceof FreeLlmError) throw err;
    throw networkError(err, base.url, timeoutMs);
  }

  if (res.status >= 300 && res.status < 400) {
    throw new FreeLlmError(
      "unexpected-response",
      `${base.url} redirects elsewhere (HTTP ${res.status}). Enter the final address (for example https instead of http) as the base URL; KingAgent does not follow redirects with your key.`,
      res.status,
    );
  }
  const detail = res.ok ? "" : errorDetail(text, apiKey);
  if (res.status === 401 || res.status === 403) {
    throw new FreeLlmError(
      "auth-failed",
      `FreeLLMAPI rejected the API key (HTTP ${res.status}). Use the unified key from the Keys page of its dashboard.${detail ? ` Server said: ${detail}` : ""}`,
      res.status,
    );
  }
  if (res.status === 404) {
    throw new FreeLlmError("unexpected-response", `There is no model list at ${base.url}/models (HTTP 404). Check the base URL.`, 404);
  }
  if (!res.ok) {
    throw new FreeLlmError("unexpected-response", `FreeLLMAPI returned HTTP ${res.status}.${detail ? ` ${detail}` : ""}`, res.status);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new FreeLlmError("unexpected-response", `${base.url}/models did not return JSON. Is this a FreeLLMAPI server?`, res.status);
  }
  const models = parseFreeLlmCatalog(body);
  if (!models) {
    throw new FreeLlmError("unexpected-response", `${base.url}/models did not return a model list ({"data": [...]}). Is this a FreeLLMAPI server?`, res.status);
  }
  return { baseUrl: base.url, models, fetchedAt: new Date().toISOString() };
}

/* ---------- free-tier evidence (dashboard catalog) ---------- */

export interface DashboardBudgets {
  baseUrl: string;
  rows: DashboardBudgetRow[];
  checkedAt: string;
}

/**
 * Read FreeLLMAPI's own model catalog (GET /api/models → monthlyTokenBudget) through the
 * desktop app's local sign-in (POST /api/auth/desktop-session). That endpoint is only
 * offered by the desktop app, to requests from this computer, so it needs no password.
 * The dashboard session is admin-level: it lives only for these two requests, is never
 * stored or returned, and is logged out at once. Only GET /api/models is read with it.
 */
export async function fetchDashboardBudgets(
  cfg: Pick<ProviderConfig, "baseUrl" | "requestTimeoutMs">,
  signal?: AbortSignal,
): Promise<DashboardBudgets> {
  const base = normalizeFreeLlmBaseUrl(cfg.baseUrl);
  if (!base.ok) throw new FreeLlmError("invalid-url", base.error);
  if (!isLoopbackHost(new URL(base.url).hostname)) {
    throw new FreeLlmError(
      "auth-failed",
      "Free tiers can only be read from the FreeLLMAPI desktop app on this computer (its local sign-in). For a server or Docker install, pricing stays Unknown.",
    );
  }
  const apiRoot = `${base.url.replace(/\/v1$/, "")}/api`;
  const timeoutMs = clampTimeoutMs(cfg.requestTimeoutMs);
  const combined = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  const call = async (path: string, init: RequestInit): Promise<Response> => {
    try {
      return await fetch(`${apiRoot}${path}`, { ...init, signal: combined, redirect: "manual" });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw networkError(err, base.url, timeoutMs);
    }
  };

  const signIn = await call("/auth/desktop-session", { method: "POST", headers: { accept: "application/json", "content-type": "application/json" }, body: "{}" });
  const signInText = await signIn.text().catch(() => "");
  if (signIn.status === 403 || signIn.status === 404) {
    throw new FreeLlmError(
      "auth-failed",
      `This FreeLLMAPI does not offer the desktop sign-in (HTTP ${signIn.status}); only the desktop app on this computer does. Pricing stays Unknown.`,
      signIn.status,
    );
  }
  let token: unknown;
  try {
    token = (JSON.parse(signInText) as { token?: unknown }).token;
  } catch {
    /* handled below */
  }
  if (!signIn.ok || typeof token !== "string" || !token) {
    throw new FreeLlmError("unexpected-response", `FreeLLMAPI's desktop sign-in did not return a session (HTTP ${signIn.status}).`, signIn.status);
  }

  try {
    const res = await call("/models", { headers: { accept: "application/json", authorization: `Bearer ${token}` } });
    const text = await res.text();
    if (!res.ok) {
      const detail = errorDetail(text, token);
      throw new FreeLlmError("unexpected-response", `FreeLLMAPI's model catalog returned HTTP ${res.status}.${detail ? ` ${detail}` : ""}`, res.status);
    }
    if (text.length > MAX_CATALOG_BYTES) throw new FreeLlmError("unexpected-response", "FreeLLMAPI's model catalog is too large.");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new FreeLlmError("unexpected-response", "FreeLLMAPI's model catalog did not return JSON.");
    }
    const rows = parseDashboardBudgets(body);
    if (!rows) throw new FreeLlmError("unexpected-response", "FreeLLMAPI's model catalog is not a model list. Is this FreeLLMAPI 0.16 or later?");
    return { baseUrl: base.url, rows, checkedAt: new Date().toISOString() };
  } finally {
    // End the session we created; failure here only leaves it to expire on its own.
    await call("/auth/logout", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{}" })
      .then((r) => r.body?.cancel())
      .catch(() => {});
  }
}

/* ---------- connection test ---------- */

export function connectionResultFromError(err: unknown, baseUrl?: string): ConnectionResult {
  const e = err instanceof FreeLlmError ? err : new FreeLlmError("network-error", sanitizeErrorText(err instanceof Error ? err.message : String(err)));
  return {
    outcome: e.outcome,
    level: "danger",
    message: e.message,
    ...(baseUrl ? { baseUrl } : {}),
    ...(e.httpStatus ? { httpStatus: e.httpStatus } : {}),
    notes: [],
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Lightweight, token-free check: one authenticated GET /v1/models, no completion.
 * Reports whether the gateway answers, accepts the key, and has models usable right now.
 */
export async function testFreeLlmConnection(
  cfg: Pick<ProviderConfig, "baseUrl" | "headers" | "requestTimeoutMs">,
  apiKey: string | undefined,
  signal?: AbortSignal,
): Promise<{ result: ConnectionResult; catalog?: FetchedCatalog }> {
  let catalog: FetchedCatalog;
  try {
    catalog = await fetchFreeLlmModels(cfg, apiKey, "all", signal);
  } catch (err) {
    if (signal?.aborted) throw err;
    const base = normalizeFreeLlmBaseUrl(cfg.baseUrl);
    return { result: connectionResultFromError(err, base.ok ? base.url : undefined) };
  }
  const counts = countCatalog(catalog.models);
  const notes: string[] = [];
  const checkedAt = new Date().toISOString();
  const base = { baseUrl: catalog.baseUrl, httpStatus: 200, counts, checkedAt };
  const reported = counts.ready + counts.needsKey + counts.exhausted;
  if (counts.models > 0 && reported === 0) {
    notes.push("The gateway does not report execution_status (older FreeLLMAPI or another server), so availability shows as Unknown.");
  }
  if (counts.verifiedFree === 0 && counts.models > 0) {
    notes.push("/v1/models reports no pricing. Use “Read free tiers” (FreeLLMAPI desktop app) to classify models from FreeLLMAPI's own catalog; until then none is marked free.");
  }

  if (counts.models === 0) {
    return {
      catalog,
      result: {
        ...base,
        outcome: "upstream-config-required",
        level: "warning",
        message:
          "Connected, but the gateway lists no models. Add upstream provider keys in the FreeLLMAPI dashboard (or turn off “Only list models that can run now”).",
        notes,
      },
    };
  }
  if (counts.ready > 0) {
    return {
      catalog,
      result: { ...base, outcome: "connected", level: "success", message: `Connected. ${counts.ready} of ${counts.models} models can run now.`, notes },
    };
  }
  if (counts.exhausted > 0) {
    return {
      catalog,
      result: {
        ...base,
        outcome: "no-usable-models",
        level: "warning",
        message: `Connected, but no model can run right now: ${counts.exhausted} are rate-limited or out of quota (this clears when their cooldowns end).`,
        notes,
      },
    };
  }
  if (counts.needsKey > 0) {
    return {
      catalog,
      result: {
        ...base,
        outcome: "upstream-config-required",
        level: "warning",
        message: `Connected, but none of the ${counts.models} models has an upstream key. Add provider keys in the FreeLLMAPI dashboard.`,
        notes,
      },
    };
  }
  return {
    catalog,
    result: { ...base, outcome: "connected", level: "warning", message: `Connected. ${counts.models} models listed; their availability is unknown.`, notes },
  };
}

/* ---------- key release rule ---------- */

/**
 * The stored key for `draft`, released only to the saved base URL. A renderer draft can
 * change the URL before saving; the key then stays put until the change is saved. A draft
 * whose id is not saved yet can only have a key stored under that new id.
 */
export function freeLlmKeyFor(saved: ProviderConfig[], draft: Pick<ProviderConfig, "id" | "baseUrl">, getSecret: (id: string) => string | undefined): string | undefined {
  const s = saved.find((p) => p.id === draft.id);
  if (s) {
    if (s.kind !== "freellmapi") throw new FreeLlmError("save-required", "This provider id belongs to a different saved provider. Save the settings first.");
    const a = normalizeFreeLlmBaseUrl(s.baseUrl);
    const b = normalizeFreeLlmBaseUrl(draft.baseUrl);
    if (!b.ok) throw new FreeLlmError("invalid-url", b.error);
    if (!a.ok || a.url !== b.url) {
      throw new FreeLlmError("save-required", "The base URL has unsaved changes. Save the settings first: the stored key is only sent to the saved base URL.");
    }
  }
  return getSecret(draft.id);
}

/* ---------- IPC input ---------- */

/** Only the fields the catalog client uses, each checked. */
export function parseFreeLlmDraft(raw: unknown): ProviderConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid provider.");
  const r = raw as Record<string, unknown>;
  if (r.kind !== "freellmapi") throw new Error("Not a FreeLLMAPI provider.");
  if (typeof r.id !== "string" || !r.id || r.id.length > 200) throw new Error("Invalid provider id.");
  if (r.baseUrl !== undefined && (typeof r.baseUrl !== "string" || r.baseUrl.length > 2048)) throw new Error("Invalid base URL.");
  if (r.model !== undefined && (typeof r.model !== "string" || r.model.length > 300)) throw new Error("Invalid model id.");
  let headers: Record<string, string> | undefined;
  if (r.headers !== undefined && r.headers !== null) {
    if (typeof r.headers !== "object" || Array.isArray(r.headers)) throw new Error("Invalid headers.");
    const entries = Object.entries(r.headers as Record<string, unknown>);
    if (entries.length > 32) throw new Error("Too many extra headers.");
    headers = {};
    for (const [k, v] of entries) {
      if (typeof v !== "string" || k.length > 200 || v.length > 4096) throw new Error("Invalid headers.");
      headers[k] = v;
    }
  }
  return {
    id: r.id,
    kind: "freellmapi",
    label: typeof r.label === "string" ? r.label.slice(0, 200) : "FreeLLMAPI",
    model: typeof r.model === "string" ? r.model.trim() : "",
    baseUrl: r.baseUrl as string | undefined,
    headers,
    requestTimeoutMs: clampTimeoutMs(r.requestTimeoutMs),
    maxTokens: 0,
    contextLimit: 0,
  };
}

/* ---------- catalog cache ---------- */

interface CacheSlot {
  models: FreeLlmModel[];
  fetchedAt: string;
}
interface CacheEntry {
  baseUrl: string;
  all?: CacheSlot;
  available?: CacheSlot;
  /** Free-tier evidence read from the dashboard catalog for this base URL. */
  pricing?: { rows: DashboardBudgetRow[]; checkedAt: string };
}
interface CacheFile {
  version: 1;
  providers: Record<string, CacheEntry>;
}

type Fetcher = typeof fetchFreeLlmModels;

const ENTRIES = new Set(["model", "router"]);
const STORED_STATUS = new Set(["ready", "needsKey", "exhausted", "unknown"]);
const STORED_PRICING = new Set(["free", "free-tier", "trial", "paid", "unknown"]);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);

/**
 * Re-validate a model read from the cache file. The file is local but not trusted: a field
 * of the wrong type is dropped, and pricing on disk is reset to what the gateway itself
 * reported (free/paid with a gateway source); free-tier evidence lives in `pricing`, never here.
 */
function storedModel(raw: unknown): FreeLlmModel | null {
  const m = raw as Record<string, unknown> | null;
  if (!m || typeof m.id !== "string" || !m.id || m.id.length > 300) return null;
  const gatewayPriced = (m.pricing === "free" || m.pricing === "paid") && typeof m.pricingSource === "string" && m.pricingSource.startsWith("pricing reported by the gateway");
  const out: FreeLlmModel = {
    id: m.id,
    entry: ENTRIES.has(m.entry as string) ? (m.entry as FreeLlmModel["entry"]) : "model",
    status: STORED_STATUS.has(m.status as string) ? (m.status as FreeLlmModel["status"]) : "unknown",
    pricing: gatewayPriced && STORED_PRICING.has(m.pricing as string) ? (m.pricing as FreeLlmModel["pricing"]) : "unknown",
  };
  if (gatewayPriced) out.pricingSource = str(m.pricingSource, 200);
  const name = str(m.name, 300);
  if (name) out.name = name;
  const description = str(m.description, 1000);
  if (description) out.description = description;
  const ownedBy = str(m.ownedBy, 100);
  if (ownedBy) out.ownedBy = ownedBy;
  if (typeof m.available === "boolean") out.available = m.available;
  const reason = str(m.unavailableReason, 100);
  if (reason) out.unavailableReason = reason;
  if (typeof m.contextWindow === "number" && Number.isFinite(m.contextWindow) && m.contextWindow > 0) out.contextWindow = Math.floor(m.contextWindow);
  if (typeof m.supportsTools === "boolean") out.supportsTools = m.supportsTools;
  return out;
}

function readCache(file: string | null): CacheFile {
  const empty: CacheFile = { version: 1, providers: {} };
  if (!file) return empty;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<CacheFile>;
    if (raw?.version !== 1 || !raw.providers || typeof raw.providers !== "object") return empty;
    const providers: Record<string, CacheEntry> = {};
    for (const [id, e] of Object.entries(raw.providers)) {
      if (!e || typeof e.baseUrl !== "string") continue;
      const slot = (s: CacheSlot | undefined) =>
        s && Array.isArray(s.models) && typeof s.fetchedAt === "string"
          ? { fetchedAt: s.fetchedAt, models: s.models.slice(0, MAX_CATALOG_ENTRIES).map(storedModel).filter((m): m is FreeLlmModel => m !== null) }
          : undefined;
      const pricing =
        e.pricing && Array.isArray(e.pricing.rows) && typeof e.pricing.checkedAt === "string"
          ? { rows: parseDashboardBudgets(e.pricing.rows) ?? [], checkedAt: e.pricing.checkedAt }
          : undefined;
      providers[id] = { baseUrl: e.baseUrl, all: slot(e.all), available: slot(e.available), ...(pricing ? { pricing } : {}) };
    }
    return { version: 1, providers };
  } catch {
    return empty;
  }
}

/**
 * Last good catalog per provider and scope, tied to the base URL it came from.
 * - A failed refresh never replaces the stored copy; the copy is returned with the error.
 * - Concurrent refreshes of the same provider/URL/scope share one request.
 * - A response that started before the one already stored is not written over it.
 */
export class FreeLlmCatalogCache {
  private data: CacheFile;
  private readonly inflight = new Map<string, Promise<FreeLlmCatalogView>>();
  private seq = 0;
  private readonly storedSeq = new Map<string, number>();

  constructor(
    private readonly file: string | null,
    private readonly fetcher: Fetcher = fetchFreeLlmModels,
  ) {
    this.data = readCache(file);
  }

  cached(providerId: string, baseUrl: string | undefined, scope: FreeLlmCatalogScope): FreeLlmCatalogView | null {
    const base = normalizeFreeLlmBaseUrl(baseUrl);
    const entry = this.data.providers[providerId];
    if (!base.ok || !entry || entry.baseUrl !== base.url) return null;
    const slot = entry[scope];
    if (!slot) return null;
    return { providerId, baseUrl: base.url, scope, models: this.priced(providerId, base.url, slot.models), fetchedAt: slot.fetchedAt, fromCache: true };
  }

  /** Overlay stored free-tier evidence (same provider and base URL only). */
  private priced(providerId: string, baseUrl: string, models: FreeLlmModel[]): FreeLlmModel[] {
    const entry = this.data.providers[providerId];
    if (!entry?.pricing || entry.baseUrl !== baseUrl) return models;
    return applyDashboardPricing(models, entry.pricing.rows, entry.pricing.checkedAt);
  }

  /** When free-tier evidence was last read for this provider and URL. */
  pricingCheckedAt(providerId: string, baseUrl: string | undefined): string | undefined {
    const base = normalizeFreeLlmBaseUrl(baseUrl);
    const entry = this.data.providers[providerId];
    return base.ok && entry?.baseUrl === base.url ? entry.pricing?.checkedAt : undefined;
  }

  /** Store free-tier evidence; it replaces the previous evidence for this provider. */
  storePricing(providerId: string, got: DashboardBudgets): void {
    const prev = this.data.providers[providerId];
    const entry: CacheEntry = prev && prev.baseUrl === got.baseUrl ? { ...prev } : { baseUrl: got.baseUrl };
    entry.pricing = { rows: got.rows, checkedAt: got.checkedAt };
    this.data.providers[providerId] = entry;
    this.persist();
  }

  refresh(cfg: Pick<ProviderConfig, "id" | "baseUrl" | "headers" | "requestTimeoutMs">, apiKey: string | undefined, scope: FreeLlmCatalogScope): Promise<FreeLlmCatalogView> {
    const base = normalizeFreeLlmBaseUrl(cfg.baseUrl);
    if (!base.ok) return Promise.reject(new FreeLlmError("invalid-url", base.error));
    const key = `${cfg.id}\n${base.url}\n${scope}`;
    const running = this.inflight.get(key);
    if (running) return running;
    const mySeq = ++this.seq;
    const p = (async (): Promise<FreeLlmCatalogView> => {
      try {
        const got = await this.fetcher(cfg, apiKey, scope);
        this.write(cfg.id, got, scope, mySeq);
        return { providerId: cfg.id, baseUrl: got.baseUrl, scope, models: this.priced(cfg.id, got.baseUrl, got.models), fetchedAt: got.fetchedAt, fromCache: false };
      } catch (err) {
        const prev = this.cached(cfg.id, base.url, scope);
        if (prev) return { ...prev, refreshError: err instanceof Error ? err.message : String(err) };
        throw err;
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, p);
    return p;
  }

  /** Store a catalog obtained elsewhere (the connection test's full listing). */
  store(providerId: string, got: FetchedCatalog, scope: FreeLlmCatalogScope = "all"): void {
    this.write(providerId, got, scope, ++this.seq);
  }

  /** Catalog entry for the provider's selected model, from the full or the available listing. */
  findModel(cfg: Pick<ProviderConfig, "id" | "baseUrl" | "model">): FreeLlmModel | undefined {
    for (const scope of ["all", "available"] as const) {
      const hit = this.cached(cfg.id, cfg.baseUrl, scope)?.models.find((m) => m.id === cfg.model);
      if (hit) return hit;
    }
    return undefined;
  }

  /** Drop cached catalogs of providers that no longer exist. */
  prune(keepIds: Iterable<string>): void {
    const keep = new Set(keepIds);
    let changed = false;
    for (const id of Object.keys(this.data.providers)) {
      if (!keep.has(id)) {
        delete this.data.providers[id];
        changed = true;
      }
    }
    if (changed) this.persist();
  }

  /** Write unless a request that started later has already been stored for this slot. */
  private write(providerId: string, got: FetchedCatalog, scope: FreeLlmCatalogScope, seq: number): void {
    const slotKey = `${providerId}\n${scope}`;
    if ((this.storedSeq.get(slotKey) ?? 0) > seq) return;
    const prev = this.data.providers[providerId];
    const entry: CacheEntry = prev && prev.baseUrl === got.baseUrl ? { ...prev } : { baseUrl: got.baseUrl };
    entry[scope] = { models: got.models, fetchedAt: got.fetchedAt };
    this.data.providers[providerId] = entry;
    this.storedSeq.set(slotKey, seq);
    this.persist();
  }

  private persist(): void {
    if (!this.file) return;
    try {
      writeJsonAtomic(this.file, this.data);
    } catch {
      // The cache is an optimisation; failing to write it must not fail the refresh.
    }
  }
}
