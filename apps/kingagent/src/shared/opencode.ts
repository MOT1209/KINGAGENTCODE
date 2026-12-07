// OpenCode Zen (pay-as-you-go) and OpenCode Go (subscription): hosted model APIs from
// opencode.ai. Not the opencode CLI/ACP agent (preset "opencode-acp"), which is separate.
//
// Contract verified 2026-12-07 against https://opencode.ai/docs/zen/, https://opencode.ai/docs/go/
// and the live public catalogs:
//   Zen catalog  GET https://opencode.ai/inference/v1/models      (public; validates a key when one is sent)
//   Go catalog   GET https://opencode.ai/inference/go/v1/models   (public; validates a key when one is sent)
//   Go usage     GET https://opencode.ai/inference/go/v1/usage    (key required; 403 EntitlementError without Go)
// Every catalog row names its wire and API root in `api.<wire>.base_url`, e.g.
//   chat-completions → https://opencode.ai/inference/openai/v1      (Go: …/inference/go/openai/v1)
//   responses        → https://opencode.ai/inference/openai/v1      (Go: …/inference/go/openai/v1)
//   messages         → https://opencode.ai/inference/anthropic/v1   (Go: …/inference/go/anthropic/v1)
// Auth: Authorization: Bearer <key> (key from https://opencode.ai/console). Go chat requests
// must also carry x-opencode-session (stable per conversation) and the client's own User-Agent.
// Shared by main and renderer: no Node APIs.
import {
  MAX_MODELS,
  dedupe,
  formatPerMillion,
  optString,
  positiveInt,
  type CatalogModel,
} from "./modelCatalog";

export type OpenCodeService = "zen" | "go";

export const OPENCODE_ZEN_PRESET_ID = "opencode-zen";
export const OPENCODE_GO_PRESET_ID = "opencode-go";
export const OPENCODE_ORIGIN = "https://opencode.ai";

export interface OpenCodeServiceInfo {
  service: OpenCodeService;
  label: string;
  /** Catalog and usage live under this root; model API roots must too. */
  root: string;
  catalogUrl: string;
  usageUrl?: string;
  docsUrl: string;
  keyUrl: string;
}

export const OPENCODE_SERVICES: Record<OpenCodeService, OpenCodeServiceInfo> = {
  zen: {
    service: "zen",
    label: "OpenCode Zen",
    root: `${OPENCODE_ORIGIN}/inference`,
    catalogUrl: `${OPENCODE_ORIGIN}/inference/v1/models`,
    docsUrl: "https://opencode.ai/docs/zen/",
    keyUrl: "https://opencode.ai/console",
  },
  go: {
    service: "go",
    label: "OpenCode Go",
    root: `${OPENCODE_ORIGIN}/inference/go`,
    catalogUrl: `${OPENCODE_ORIGIN}/inference/go/v1/models`,
    usageUrl: `${OPENCODE_ORIGIN}/inference/go/v1/usage`,
    docsUrl: "https://opencode.ai/docs/go/",
    keyUrl: "https://opencode.ai/console/go",
  },
};

export function serviceOfKind(kind: string): OpenCodeService | null {
  return kind === "opencode-zen" ? "zen" : kind === "opencode-go" ? "go" : null;
}

/** The wires KingAgent has a transport for, in order of preference. */
const SUPPORTED_WIRES = ["chat-completions", "responses", "messages"] as const;
type Wire = (typeof SUPPORTED_WIRES)[number];

const WIRE_NAMES: Record<string, string> = {
  "generate-content": "Google generateContent",
  interactions: "Google Interactions",
  systemone: "SystemOne decisions",
  embeddings: "embeddings",
  images: "image generation",
  videos: "video generation",
  live: "realtime audio",
  transcriptions: "transcription",
};

/**
 * Accept a catalog-supplied API root only when it is https://opencode.ai under this
 * service's root, with no credentials, query or fragment. The key is sent there, so a
 * catalog cannot point it at another host (or Zen traffic at Go and vice versa).
 */
export function validateOpenCodeApiRoot(raw: unknown, service: OpenCodeService): string | null {
  if (typeof raw !== "string" || raw.length > 300) return null;
  if (/\/\.\.?(?:\/|$)/.test(raw) || /%2e/i.test(raw)) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.origin !== OPENCODE_ORIGIN || u.username || u.password || u.search || u.hash) return null;
  const path = u.pathname.replace(/\/+$/, "");
  const goRoot = "/inference/go";
  const inGo = path === goRoot || path.startsWith(`${goRoot}/`);
  if (service === "go" ? !inGo : inGo || !path.startsWith("/inference/")) return null;
  return `${OPENCODE_ORIGIN}${path}`;
}

/** Per-1M-token text prices from `cost.text`; undefined when not both reported as numbers ≥ 0. */
function textPrices(cost: unknown): { input: number; output: number } | undefined {
  const text = (cost as { text?: { input?: { price?: unknown }; output?: { price?: unknown } } } | null)?.text;
  const input = text?.input?.price;
  const output = text?.output?.price;
  if (typeof input !== "number" || typeof output !== "number" || !Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) {
    return undefined;
  }
  return { input, output };
}

export const OPENCODE_CATALOG_SOURCE = "OpenCode catalog (cost per 1M tokens)";

/**
 * Pricing class from the catalog's own `cost`:
 * - price above zero → paid (Go: billed against the Go subscription allowance);
 * - zero → trial: OpenCode documents its zero-cost models as free "for a limited time"
 *   (docs/zen, docs/go), so they are promotional, not permanently free;
 * - missing → unknown.
 */
function classify(cost: unknown, service: OpenCodeService): Pick<CatalogModel, "pricing" | "pricingSource" | "priceLabel"> {
  const p = textPrices(cost);
  if (!p) return { pricing: "unknown" };
  if (p.input === 0 && p.output === 0) {
    return {
      pricing: "trial",
      pricingSource: `${OPENCODE_CATALOG_SOURCE}: 0. OpenCode documents its free models as free for a limited time.`,
      priceLabel: "free for a limited time",
    };
  }
  return {
    pricing: "paid",
    pricingSource: service === "go" ? `${OPENCODE_CATALOG_SOURCE}; drawn from your Go subscription allowance` : OPENCODE_CATALOG_SOURCE,
    priceLabel: formatPerMillion(p.input, p.output),
  };
}

/** One catalog row → a model, or null when the row has no usable id. */
export function parseOpenCodeModel(raw: unknown, service: OpenCodeService): CatalogModel | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = optString(r.id, 300);
  if (!id || /[\s/\\?#]/.test(id)) return null;
  const type = optString(r.type, 40);
  const caps = r.capabilities as { tools?: { supported?: unknown } } | undefined;
  const limit = r.limit as Record<string, unknown> | undefined;
  const modalities = r.modalities as { input?: unknown; output?: unknown } | undefined;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length < 100).slice(0, 20) : undefined);

  // Pick the wire: the recommended one when KingAgent supports it, otherwise the first supported.
  const api = (r.api && typeof r.api === "object" ? r.api : {}) as Record<string, { base_url?: unknown } | undefined>;
  const offered = Object.keys(api).slice(0, 20);
  const recommended = optString(r.recommended_api, 40);
  const candidates: Wire[] = [
    ...(SUPPORTED_WIRES.includes(recommended as Wire) ? [recommended as Wire] : []),
    ...SUPPORTED_WIRES.filter((w) => w !== recommended),
  ];
  let wire: Wire | undefined;
  let apiBaseUrl: string | undefined;
  let badRoot = false;
  for (const w of candidates) {
    if (!api[w] || typeof api[w] !== "object") continue;
    const root = validateOpenCodeApiRoot(api[w]!.base_url, service);
    if (root) {
      wire = w;
      apiBaseUrl = root;
      break;
    }
    badRoot = true;
  }

  const m: CatalogModel = { id, usable: false, ...classify(r.cost, service) };
  const name = optString(r.name, 300);
  if (name && name !== id) m.name = name;
  const description = optString(r.description, 1000);
  if (description) m.description = description;
  const family = optString(r.family, 100);
  if (family) m.ownedBy = family;
  if (type) m.type = type;
  const ctx = positiveInt(limit?.context);
  if (ctx) m.contextWindow = ctx;
  const out = positiveInt(limit?.output);
  if (out) m.maxOutput = out;
  if (typeof caps?.tools?.supported === "boolean") m.supportsTools = caps.tools.supported;
  const inMod = list(modalities?.input);
  const outMod = list(modalities?.output);
  if (inMod?.length) m.inputModalities = inMod;
  if (outMod?.length) m.outputModalities = outMod;
  const status = optString(r.status, 40);
  if (status) m.status = status;

  if (type && type !== "chat") {
    m.unusableReason = `A ${type} model, not a chat model.`;
  } else if (!wire) {
    const names = offered.map((w) => WIRE_NAMES[w] ?? w).join(", ") || "no API";
    m.unusableReason = badRoot
      ? "The catalog points this model at an address outside this OpenCode service; KingAgent will not send your key there."
      : `Served only over ${names}, which KingAgent does not support.`;
  } else {
    m.usable = true;
    m.wire = wire;
    m.apiBaseUrl = apiBaseUrl;
  }
  if (service === "zen" && m.pricing === "trial" && type === "chat") {
    // docs/zen: free chat models are for OpenCode itself; other clients should use paid models or Go.
    m.restriction =
      "OpenCode documents its free Zen models as for the OpenCode client only; other apps should use paid models or OpenCode Go. Requests from KingAgent may be refused.";
  }
  return m;
}

/** Parse a catalog body (`{object:"list", data:[...]}`); null when it is not one. */
export function parseOpenCodeCatalog(body: unknown, service: OpenCodeService): CatalogModel[] | null {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return null;
  return dedupe(data.slice(0, MAX_MODELS * 2).map((row) => parseOpenCodeModel(row, service)));
}

/* ---------- Go usage meters (GET /inference/go/v1/usage) ---------- */

export interface GoUsageMeter {
  name: string;
  status?: string;
  percent?: number;
  resetsAt?: string;
}

/** Pick meters from a usage body; unknown shapes yield an empty list (never throw). */
export function parseGoUsage(body: unknown): GoUsageMeter[] {
  const out: GoUsageMeter[] = [];
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== "object") return out;
  const root = (b.usage && typeof b.usage === "object" ? b.usage : b) as Record<string, unknown>;
  for (const [name, v] of Object.entries(root)) {
    if (!v || typeof v !== "object" || out.length >= 10) continue;
    const o = v as Record<string, unknown>;
    const percent = typeof o.percent === "number" && Number.isFinite(o.percent) ? o.percent : undefined;
    const status = optString(o.status, 40);
    const resetsAt = optString(o.resetsAt ?? o.resets_at, 60);
    if (percent === undefined && !status) continue;
    out.push({ name: name.slice(0, 40), ...(status ? { status } : {}), ...(percent !== undefined ? { percent } : {}), ...(resetsAt ? { resetsAt } : {}) });
  }
  return out;
}

/** Go chat requests need a stable session id per conversation (x-opencode-session). */
export function openCodeSessionId(kingagentSessionId: string | undefined): string {
  const clean = (kingagentSessionId ?? "").replace(/[^A-Za-z0-9._-]/g, "").slice(0, 100);
  return clean ? `kingagent-${clean}` : `kingagent-test-${Date.now().toString(36)}`;
}
