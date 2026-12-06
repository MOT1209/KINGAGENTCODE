// FreeLLMAPI (https://github.com/tashfeenahmed/freellmapi): a self-hosted gateway
// that routes OpenAI-compatible requests over the user's own upstream provider keys.
// Facts below were checked against v0.16.67 (docs/en/api/01-rest-api.md,
// server/src/routes/proxy.ts) on 2026-12-06. Shared by main and renderer: no Node APIs.

export const FREELLMAPI_PRESET_ID = "freellmapi";
export const FREELLMAPI_DOCS_URL = "https://github.com/tashfeenahmed/freellmapi";

/**
 * Documented deployment defaults, offered as suggestions only: server/Docker
 * installs listen on 3001, the desktop app on 31415. The port is never assumed.
 */
export const FREELLMAPI_SUGGESTED_BASE_URLS: ReadonlyArray<{ url: string; label: string }> = [
  { url: "http://localhost:3001/v1", label: "Server / Docker (port 3001)" },
  { url: "http://127.0.0.1:31415/v1", label: "Desktop app (port 31415)" },
];

export const FREELLMAPI_DEFAULT_TIMEOUT_MS = 15_000;
export const FREELLMAPI_MIN_TIMEOUT_MS = 1_000;
export const FREELLMAPI_MAX_TIMEOUT_MS = 120_000;

/** Clamp a user-supplied timeout to the supported range; anything unusable becomes the default. */
export function clampTimeoutMs(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return FREELLMAPI_DEFAULT_TIMEOUT_MS;
  return Math.min(FREELLMAPI_MAX_TIMEOUT_MS, Math.max(FREELLMAPI_MIN_TIMEOUT_MS, Math.round(v)));
}

/* ---------- model catalog ---------- */

/**
 * `execution_status` as documented for GET /v1/models: ready = a key can serve it now;
 * needsKey = disabled or no matching upstream key; exhausted = every matching key is on
 * cooldown or out of quota right now. `unknown` = the gateway did not report one.
 */
export type FreeLlmExecutionStatus = "ready" | "needsKey" | "exhausted" | "unknown";

/** Pricing class. Only `free`/`paid` backed by gateway-reported pricing; everything else stays `unknown`. */
export type FreeLlmPricing = "free" | "free-tier" | "trial" | "paid" | "unknown";

export interface FreeLlmModel {
  id: string;
  /** `model`: a catalog row served by an upstream key. `router`: auto, auto:<profile>, fusion, Claude-family aliases. */
  entry: "model" | "router";
  name?: string;
  description?: string;
  /** Upstream platform (`owned_by`), e.g. groq, google. */
  ownedBy?: string;
  status: FreeLlmExecutionStatus;
  /** `available` as reported (enabled and a key exists); undefined when not reported. */
  available?: boolean;
  unavailableReason?: string;
  contextWindow?: number;
  /** From `supported_parameters`; undefined when the gateway did not say. */
  supportsTools?: boolean;
  pricing: FreeLlmPricing;
  /** Where the pricing class came from, shown next to it. */
  pricingSource?: string;
}

export type FreeLlmCatalogScope = "all" | "available";

export interface FreeLlmCatalogView {
  providerId: string;
  baseUrl: string;
  scope: FreeLlmCatalogScope;
  models: FreeLlmModel[];
  /** ISO time of the gateway response these models came from. */
  fetchedAt: string;
  /** True when the models are a stored copy rather than this request's response. */
  fromCache: boolean;
  /** Set when a refresh failed and the stored copy is shown instead. */
  refreshError?: string;
}

export type ConnectionOutcome =
  | "connected"
  | "no-usable-models"
  | "upstream-config-required"
  | "auth-failed"
  | "missing-key"
  | "invalid-url"
  | "save-required"
  | "network-error"
  | "timeout"
  | "unexpected-response";

export interface FreeLlmCounts {
  models: number;
  routers: number;
  ready: number;
  needsKey: number;
  exhausted: number;
  unknown: number;
  verifiedFree: number;
}

export interface ConnectionResult {
  outcome: ConnectionOutcome;
  level: "success" | "warning" | "danger";
  message: string;
  baseUrl?: string;
  httpStatus?: number;
  counts?: FreeLlmCounts;
  notes: string[];
  checkedAt: string;
}

const ROUTER_IDS = new Set(["auto", "fusion"]);
const STATUSES: readonly FreeLlmExecutionStatus[] = ["ready", "needsKey", "exhausted"];
export const MAX_CATALOG_ENTRIES = 5_000;

function optString(v: unknown, max = 500): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;
}

function priceNumber(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
 * Pricing from an OpenRouter-style `pricing` object (`{ prompt, completion }` per token),
 * the only machine-readable pricing shape we recognise. FreeLLMAPI v0.16.67 does not send
 * one, so its models classify as `unknown`. Never inferred from names or `:free` suffixes.
 */
export function classifyPricing(raw: unknown): { pricing: FreeLlmPricing; source?: string } {
  const p = (raw as { pricing?: Record<string, unknown> } | null)?.pricing;
  if (!p || typeof p !== "object") return { pricing: "unknown" };
  const prompt = priceNumber(p.prompt);
  const completion = priceNumber(p.completion);
  if (prompt === undefined || completion === undefined) return { pricing: "unknown" };
  if (prompt === 0 && completion === 0) return { pricing: "free", source: "pricing reported by the gateway: 0 per token" };
  return { pricing: "paid", source: "pricing reported by the gateway" };
}

export function isRoutingAliasId(id: string): boolean {
  const lower = id.toLowerCase();
  return ROUTER_IDS.has(lower) || lower.startsWith("auto:");
}

/** One `/v1/models` row → a model, or null when the row has no usable id. */
export function parseFreeLlmModel(raw: unknown): FreeLlmModel | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = optString(r.id, 300);
  if (!id) return null;
  const rawStatus = typeof r.execution_status === "string" ? r.execution_status : undefined;
  const status = STATUSES.find((s) => s.toLowerCase() === rawStatus?.toLowerCase()) ?? "unknown";
  // Router entries (auto, auto:<profile>, fusion, Claude-family aliases) are owned by the
  // gateway itself and carry no execution_status: they are not models with keys of their own.
  const entry: FreeLlmModel["entry"] =
    isRoutingAliasId(id) || (rawStatus === undefined && r.owned_by === "freellmapi") ? "router" : "model";
  const params = Array.isArray(r.supported_parameters) ? r.supported_parameters.filter((x): x is string => typeof x === "string") : undefined;
  const ctxRaw = typeof r.context_window === "number" ? r.context_window : r.context_length;
  const contextWindow = typeof ctxRaw === "number" && Number.isFinite(ctxRaw) && ctxRaw > 0 ? Math.floor(ctxRaw) : undefined;
  const { pricing, source } = classifyPricing(r);
  const name = optString(r.name, 300);
  return {
    id,
    entry,
    ...(name && name !== id ? { name } : {}),
    ...(optString(r.description, 1000) ? { description: optString(r.description, 1000) } : {}),
    ...(optString(r.owned_by, 100) ? { ownedBy: optString(r.owned_by, 100) } : {}),
    status,
    ...(typeof r.available === "boolean" ? { available: r.available } : {}),
    ...(optString(r.unavailable_reason, 100) ? { unavailableReason: optString(r.unavailable_reason, 100) } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    ...(params ? { supportsTools: params.includes("tools") } : {}),
    pricing,
    ...(source ? { pricingSource: source } : {}),
  };
}

/** Parse a `/v1/models` body. Returns null when it is not an OpenAI-style `{ data: [...] }` list. */
export function parseFreeLlmCatalog(body: unknown): FreeLlmModel[] | null {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return null;
  const seen = new Set<string>();
  const out: FreeLlmModel[] = [];
  for (const row of data) {
    const m = parseFreeLlmModel(row);
    if (!m || seen.has(m.id)) continue;
    seen.add(m.id);
    out.push(m);
    if (out.length >= MAX_CATALOG_ENTRIES) break;
  }
  return out;
}

export function countCatalog(models: FreeLlmModel[]): FreeLlmCounts {
  const c: FreeLlmCounts = { models: 0, routers: 0, ready: 0, needsKey: 0, exhausted: 0, unknown: 0, verifiedFree: 0 };
  for (const m of models) {
    if (m.entry === "router") {
      c.routers++;
      continue;
    }
    c.models++;
    c[m.status]++;
    if (m.pricing === "free") c.verifiedFree++;
  }
  return c;
}

/* ---------- routing modes and selector filters ---------- */

/**
 * Routing strategies documented in docs/en/api/01-rest-api.md (v0.16.67). They are
 * request targets for the router, not models: they are never classified as free.
 */
export const FREELLMAPI_ROUTING_MODES: ReadonlyArray<{ id: string; description: string }> = [
  { id: "auto", description: "Routes over your active fallback chain (the default)." },
  { id: "auto:balanced", description: "Ranks every enabled model: reliability first, then speed and intelligence." },
  { id: "auto:smart", description: "Favors the highest-intelligence models." },
  { id: "auto:fast", description: "Favors measured speed (throughput and time to first token)." },
  { id: "auto:reliable", description: "Favors the recent success rate." },
  { id: "auto:cheap", description: "Budget-leaning; currently the same blend as balanced." },
];

export type FreeLlmFilter = "all" | "available" | "free" | "needs-config" | "unavailable";

export const FREELLMAPI_FILTERS: ReadonlyArray<{ id: FreeLlmFilter; label: string; hint: string }> = [
  { id: "all", label: "All Models", hint: "Everything the gateway lists, usable or not." },
  { id: "available", label: "Available Now", hint: "execution_status = ready: a key can serve it right now." },
  { id: "free", label: "Free", hint: "Only models whose free pricing the gateway reported. Names are never used." },
  { id: "needs-config", label: "Requires Configuration", hint: "needsKey: disabled, or no upstream key in the FreeLLMAPI dashboard." },
  { id: "unavailable", label: "Temporarily Unavailable", hint: "exhausted: every matching key is rate-limited or out of quota right now." },
];

/** Catalog models (routers excluded) matching a filter and a search over id, name and source. */
export function filterFreeLlmModels(models: FreeLlmModel[], filter: FreeLlmFilter, query: string): FreeLlmModel[] {
  const q = query.trim().toLowerCase();
  return models.filter((m) => {
    if (m.entry !== "model") return false;
    if (filter === "available" && m.status !== "ready") return false;
    if (filter === "free" && m.pricing !== "free") return false;
    if (filter === "needs-config" && m.status !== "needsKey") return false;
    if (filter === "unavailable" && m.status !== "exhausted") return false;
    if (!q) return true;
    return [m.id, m.name, m.ownedBy].some((s) => s?.toLowerCase().includes(q));
  });
}

/** Routing targets: the documented strategies plus router entries the gateway listed (fusion, auto:<profile>, …). */
export function routingTargets(models: FreeLlmModel[]): Array<{ id: string; description: string; documented: boolean; listed?: FreeLlmModel }> {
  const listed = new Map(models.filter((m) => m.entry === "router").map((m) => [m.id.toLowerCase(), m]));
  const out = FREELLMAPI_ROUTING_MODES.map((r) => ({ ...r, documented: true, listed: listed.get(r.id) }));
  for (const m of listed.values()) {
    if (FREELLMAPI_ROUTING_MODES.some((r) => r.id === m.id.toLowerCase())) continue;
    out.push({ id: m.id, description: m.name ?? "Router entry listed by the gateway.", documented: false, listed: m });
  }
  return out;
}

export type BaseUrlCheck =
  | { ok: true; url: string; warning?: string }
  | { ok: false; error: string };

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK.test(host);
}

/**
 * Validate and normalize a FreeLLMAPI base URL to `<origin>[/<prefix>]/v1`.
 * - Only http(s); no embedded credentials, query or fragment.
 * - Trailing slashes are removed and `/v1` is never duplicated: anything after
 *   the first `v1` segment (`/v1/v1`, `/v1/models`, `/v1/chat/completions`) is dropped.
 * - A missing `/v1` is appended, so `http://host:3001` works too (a reverse-proxy
 *   prefix such as `/freellm` is kept).
 */
export function normalizeFreeLlmBaseUrl(raw: string | undefined | null): BaseUrlCheck {
  const input = (raw ?? "").trim();
  if (!input) return { ok: false, error: "Enter the FreeLLMAPI base URL, for example http://localhost:3001/v1." };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
    return { ok: false, error: "The base URL must start with http:// or https:// (for example http://localhost:3001/v1)." };
  }
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return { ok: false, error: "The base URL is not a valid URL." };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { ok: false, error: "Only http:// and https:// base URLs are supported." };
  }
  if (!u.hostname) return { ok: false, error: "The base URL has no host name." };
  if (u.username || u.password) {
    return { ok: false, error: "Do not put credentials in the base URL; save the unified API key in the API key field." };
  }
  if (u.search || u.hash) return { ok: false, error: "Remove the query string or fragment from the base URL." };

  const segs = u.pathname.split("/").filter((s) => s.length > 0);
  const v1 = segs.findIndex((s) => s.toLowerCase() === "v1");
  const path = v1 >= 0 ? segs.slice(0, v1) : segs;
  const url = `${u.protocol}//${u.host}/${[...path, "v1"].join("/")}`;
  const warning =
    u.protocol === "http:" && !isLoopbackHost(u.hostname)
      ? "This URL uses plain http to another computer: the API key and your prompts travel unencrypted. Prefer https."
      : undefined;
  return warning ? { ok: true, url, warning } : { ok: true, url };
}
