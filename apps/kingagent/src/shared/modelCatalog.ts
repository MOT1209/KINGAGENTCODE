// Provider-neutral model catalog: what discovery returns for any provider, how pricing is
// classified, and the filters the model picker offers. Shared by main and renderer: no Node APIs.
//
// Pricing is evidence-based only. A model is FREE only when its provider reports a price of
// zero, never because of its name. Anything without machine-readable pricing is UNKNOWN.

export type PricingClass = "free" | "free-tier" | "trial" | "paid" | "unknown";

export const PRICING_CLASS_LABEL: Record<PricingClass, string> = {
  free: "Free",
  "free-tier": "Free tier",
  trial: "Trial / promo",
  paid: "Paid",
  unknown: "Unknown pricing",
};

export interface CatalogModel {
  id: string;
  name?: string;
  description?: string;
  /** Upstream owner or platform as reported (owned_by). */
  ownedBy?: string;
  /** chat, embedding, image, decision… when the provider says; undefined when it does not. */
  type?: string;
  contextWindow?: number;
  maxOutput?: number;
  /** undefined = the provider did not say. */
  supportsTools?: boolean;
  inputModalities?: string[];
  outputModalities?: string[];
  pricing: PricingClass;
  /** Where the pricing class came from (shown next to it). */
  pricingSource?: string;
  /** Human-readable price, e.g. "$2.00 / $10.00 per 1M tokens". */
  priceLabel?: string;
  /** False when KingAgent cannot run turns with this model; `unusableReason` says why. */
  usable: boolean;
  unusableReason?: string;
  /** Provider-documented restriction shown as a warning (e.g. "OpenCode client only"). */
  restriction?: string;
  /** OpenCode: the wire protocol and validated API root this model is served on. */
  wire?: "chat-completions" | "responses" | "messages";
  apiBaseUrl?: string;
  /** Beta, deprecated… as reported. */
  status?: string;
}

export interface CatalogView {
  providerId: string;
  models: CatalogModel[];
  fetchedAt: string;
  fromCache: boolean;
  /** Set when a refresh failed and the stored copy is shown instead. */
  refreshError?: string;
}

export const MAX_MODELS = 5_000;

export function optString(v: unknown, max = 500): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;
}

export function positiveInt(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;
}

function priceNumber(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

function stringList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length < 100).slice(0, 20);
  return out.length ? out : undefined;
}

export function formatPerMillion(input: number, output: number): string {
  const f = (n: number) => (n === 0 ? "$0" : n < 0.01 ? `$${n.toPrecision(2)}` : `$${n.toFixed(2)}`);
  return `${f(input)} in / ${f(output)} out per 1M tokens`;
}

/**
 * One row of an OpenAI-style `/models` list, including the optional metadata some
 * providers add: OpenRouter-style `pricing` (per token), `context_length`,
 * `supported_parameters`, `architecture.{input,output}_modalities`.
 */
export function parseOpenAiModelRow(raw: unknown): CatalogModel | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = optString(r.id, 300) ?? optString(r.model, 300) ?? optString(r.name, 300);
  if (!id) return null;
  const out: CatalogModel = { id, pricing: "unknown", usable: true };
  const name = optString(r.display_name, 300) ?? (typeof r.name === "string" && r.name !== id ? optString(r.name, 300) : undefined);
  if (name && name !== id) out.name = name;
  const description = optString(r.description, 1000);
  if (description) out.description = description;
  const owned = optString(r.owned_by, 100);
  if (owned) out.ownedBy = owned;
  const ctx = positiveInt(r.context_length) ?? positiveInt(r.context_window) ?? positiveInt(r.max_input_tokens);
  if (ctx) out.contextWindow = ctx;
  const top = r.top_provider as Record<string, unknown> | undefined;
  const maxOut = positiveInt(top?.max_completion_tokens) ?? positiveInt(r.max_tokens);
  if (maxOut) out.maxOutput = maxOut;
  const params = stringList(r.supported_parameters);
  if (params) out.supportsTools = params.includes("tools");
  const arch = r.architecture as Record<string, unknown> | undefined;
  const inMod = stringList(arch?.input_modalities);
  const outMod = stringList(arch?.output_modalities);
  if (inMod) out.inputModalities = inMod;
  if (outMod) out.outputModalities = outMod;
  const p = r.pricing as Record<string, unknown> | undefined;
  if (p && typeof p === "object") {
    const prompt = priceNumber(p.prompt);
    const completion = priceNumber(p.completion);
    if (prompt !== undefined && completion !== undefined) {
      out.pricing = prompt === 0 && completion === 0 ? "free" : "paid";
      out.pricingSource = "pricing reported by the provider's /models list";
      out.priceLabel = formatPerMillion(prompt * 1e6, completion * 1e6);
    }
  }
  return out;
}

/** Parse an OpenAI-style `{data:[...]}` or Ollama-style `{models:[...]}` body; null when it is neither. */
export function parseOpenAiModelList(body: unknown): CatalogModel[] | null {
  const b = body as { data?: unknown; models?: unknown } | null;
  const rows = Array.isArray(b?.data) ? b.data : Array.isArray(b?.models) ? b.models : null;
  if (!rows) return null;
  return dedupe(rows.map(parseOpenAiModelRow));
}

/** Drop invalid rows and duplicate ids (first wins), keep provider order, cap the size. */
export function dedupe(models: Array<CatalogModel | null>): CatalogModel[] {
  const seen = new Set<string>();
  const out: CatalogModel[] = [];
  for (const m of models) {
    if (!m || seen.has(m.id)) continue;
    seen.add(m.id);
    out.push(m);
    if (out.length >= MAX_MODELS) break;
  }
  return out;
}

/* ---------- filters ---------- */

export function isVerifiedFreeModel(m: Pick<CatalogModel, "pricing">): boolean {
  return m.pricing === "free" || m.pricing === "free-tier";
}

export type CatalogFilter = "all" | "free" | "paid" | "trial" | "unknown-pricing" | "tools" | "usable";

export const CATALOG_FILTERS: ReadonlyArray<{ id: CatalogFilter; label: string; hint: string }> = [
  { id: "all", label: "All", hint: "Every model the provider lists." },
  { id: "usable", label: "Usable here", hint: "Chat models KingAgent can run with this provider." },
  { id: "tools", label: "Tool support", hint: "The provider reports tool-calling support." },
  { id: "free", label: "Verified free", hint: "Zero pricing or a free tier reported by the provider. Names are never used." },
  { id: "trial", label: "Trial / promo", hint: "Free only for a limited time, as documented by the provider." },
  { id: "paid", label: "Paid", hint: "The provider reports a price above zero." },
  { id: "unknown-pricing", label: "Unknown pricing", hint: "The provider reports no machine-readable pricing." },
];

export interface CatalogQuery {
  filter: CatalogFilter;
  text: string;
  /** Only models from this owner (owned_by); empty = all. */
  owner?: string;
}

export function filterCatalog(models: CatalogModel[], q: CatalogQuery): CatalogModel[] {
  const text = q.text.trim().toLowerCase();
  return models.filter((m) => {
    if (q.owner && m.ownedBy !== q.owner) return false;
    switch (q.filter) {
      case "free":
        if (!isVerifiedFreeModel(m)) return false;
        break;
      case "paid":
        if (m.pricing !== "paid") return false;
        break;
      case "trial":
        if (m.pricing !== "trial") return false;
        break;
      case "unknown-pricing":
        if (m.pricing !== "unknown") return false;
        break;
      case "tools":
        if (m.supportsTools !== true) return false;
        break;
      case "usable":
        if (!m.usable) return false;
        break;
    }
    if (!text) return true;
    return [m.id, m.name, m.ownedBy, m.description].some((s) => s?.toLowerCase().includes(text));
  });
}

/** "Find free models": verified free or free-tier and usable here. Unknown is never free. */
export function findFreeModels(models: CatalogModel[]): CatalogModel[] {
  return models.filter((m) => isVerifiedFreeModel(m) && m.usable);
}

export function catalogOwners(models: CatalogModel[]): string[] {
  return [...new Set(models.map((m) => m.ownedBy).filter((o): o is string => !!o))].sort((a, b) => a.localeCompare(b));
}

/* ---------- unified provider tests ---------- */

export type ProviderTestStatus =
  | "CONNECTED"
  | "INVALID_API_KEY"
  | "INVALID_ENDPOINT"
  | "MODEL_NOT_FOUND"
  | "RATE_LIMITED"
  | "SERVICE_UNAVAILABLE"
  | "UNSUPPORTED"
  | "UNKNOWN_ERROR";

export type ProviderTestKind = "connection" | "model" | "tools";

export interface ProviderTestResult {
  kind: ProviderTestKind;
  status: ProviderTestStatus;
  /** Tool test only: whether tool calling was observed, or could not be decided. */
  toolSupport?: "verified" | "unverified" | "unsupported";
  message: string;
  httpStatus?: number;
  model?: string;
  ms: number;
  checkedAt: string;
  /** Extra facts (e.g. usage meters), safe to show. */
  details?: string[];
}

export const TEST_STATUS_LABEL: Record<ProviderTestStatus, string> = {
  CONNECTED: "Connected",
  INVALID_API_KEY: "Invalid API key",
  INVALID_ENDPOINT: "Invalid endpoint",
  MODEL_NOT_FOUND: "Model not found",
  RATE_LIMITED: "Rate limited",
  SERVICE_UNAVAILABLE: "Service unavailable",
  UNSUPPORTED: "Unsupported",
  UNKNOWN_ERROR: "Error",
};

/** Map an HTTP status (and optional error text) to a test status. */
export function statusFromHttp(http: number, text = ""): ProviderTestStatus {
  const t = text.toLowerCase();
  if (http === 401 || http === 403) return "INVALID_API_KEY";
  if (http === 404 && /model/.test(t)) return "MODEL_NOT_FOUND";
  if (http === 400 && /(model).*(not found|does not exist|unknown|invalid|not supported|unsupported)|(no such|unknown) model/.test(t)) return "MODEL_NOT_FOUND";
  if (http === 404 || http === 405 || (http >= 300 && http < 400)) return "INVALID_ENDPOINT";
  if (http === 429) return "RATE_LIMITED";
  if (http === 502 || http === 503 || http === 504 || http === 529) return "SERVICE_UNAVAILABLE";
  return "UNKNOWN_ERROR";
}

/** Map a provider error message (which carries "HTTP <n>") to a test status. */
export function statusFromErrorMessage(message: string): ProviderTestStatus {
  const m = message.match(/HTTP (\d{3})|API error (\d{3})|\b(\d{3}) status/i);
  const code = m ? Number(m[1] ?? m[2] ?? m[3]) : 0;
  if (code) return statusFromHttp(code, message);
  if (/rejected the (unified )?api key|invalid credential|unauthori[sz]ed|authentication/i.test(message)) return "INVALID_API_KEY";
  if (/cannot reach|ENOTFOUND|ECONNREFUSED|could not be found|needs an http|base url/i.test(message)) return "INVALID_ENDPOINT";
  if (/does not know the model|not in the .*catalog|model .*not found/i.test(message)) return "MODEL_NOT_FOUND";
  if (/rate.?limit|quota|too many requests/i.test(message)) return "RATE_LIMITED";
  if (/overloaded|unavailable|timed? ?out|did not answer/i.test(message)) return "SERVICE_UNAVAILABLE";
  return "UNKNOWN_ERROR";
}
