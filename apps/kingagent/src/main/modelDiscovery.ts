// Model discovery, catalog cache and the unified provider tests (Test connection, Test
// selected model, Test tool support) for every API provider. Main process only: keys
// are looked up here and never cross to the renderer.
import fs from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import {
  MAX_MODELS,
  dedupe,
  optString,
  parseOpenAiModelList,
  positiveInt,
  statusFromErrorMessage,
  type CatalogModel,
  type CatalogView,
  type PricingClass,
  type ProviderTestResult,
} from "../shared/modelCatalog";
import { serviceOfKind, validateOpenCodeApiRoot } from "../shared/opencode";
import { unfilledPlaceholders } from "../shared/providerCatalog";
import type { AnthropicFeatures, AuthStyle, Effort, ProviderConfig, ProviderKind } from "../shared/types";
import { createProviderSession } from "./agent/providers";
import { clientOptions } from "./agent/providers/anthropic";
import { requestHeaders } from "./agent/providers/openaiCompatible";
import type { ToolSpec } from "./agent/providers/types";
import { sanitizeErrorText } from "./freellmapi";
import { ProviderError } from "./agent/providers/types";
import { tm } from "./i18n";
import { getJson, HttpJsonError } from "./httpJson";
import { fetchOpenCodeCatalog, testOpenCodeConnection, testResultFromError } from "./opencode";
import { writeJsonAtomic } from "./settings";

const DISCOVERY_TIMEOUT_MS = 20_000;
const MAX_PAGES = 25;

/* ---------- IPC input ---------- */

const API_KINDS = ["anthropic", "openai-compatible", "opencode-zen", "opencode-go"] as const satisfies readonly ProviderKind[];
export type ApiKind = (typeof API_KINDS)[number];
const ALL_KINDS: readonly ProviderKind[] = ["anthropic", "openai-compatible", "claude-cli", "acp-agent", "freellmapi", "opencode-zen", "opencode-go"];
const AUTH_STYLES: readonly AuthStyle[] = ["bearer", "x-api-key", "api-key", "none"];
const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

export function isApiKind(kind: unknown): kind is ApiKind {
  return (API_KINDS as readonly unknown[]).includes(kind);
}

/** A renderer draft reduced to the checked fields that discovery and tests use. */
export function parseProviderDraft(raw: unknown): ProviderConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid provider.");
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !r.id || r.id.length > 200) throw new Error("Invalid provider id.");
  if (!ALL_KINDS.includes(r.kind as ProviderKind)) throw new Error("Invalid provider kind.");
  const s = (v: unknown, max: number, name: string) => {
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "string" || v.length > max) throw new Error(`Invalid ${name}.`);
    return v;
  };
  const n = (v: unknown, def: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(Math.floor(v), 10_000_000) : def);
  let headers: Record<string, string> | undefined;
  if (r.headers !== undefined && r.headers !== null) {
    if (typeof r.headers !== "object" || Array.isArray(r.headers)) throw new Error("Invalid headers.");
    const entries = Object.entries(r.headers as Record<string, unknown>);
    if (entries.length > 32) throw new Error("Too many extra headers.");
    headers = {};
    for (const [k, v] of entries) {
      if (typeof v !== "string" || k.length > 200 || v.length > 4096 || /[\r\n]/.test(k + v)) throw new Error("Invalid headers.");
      headers[k] = v;
    }
  }
  let extraBody: Record<string, unknown> | undefined;
  if (r.extraBody !== undefined && r.extraBody !== null) {
    if (typeof r.extraBody !== "object" || Array.isArray(r.extraBody) || JSON.stringify(r.extraBody).length > 20_000) throw new Error("Invalid extra request body.");
    extraBody = r.extraBody as Record<string, unknown>;
  }
  let anthropicFeatures: AnthropicFeatures | undefined;
  if (r.anthropicFeatures && typeof r.anthropicFeatures === "object") {
    const f = r.anthropicFeatures as Record<string, unknown>;
    anthropicFeatures = {
      adaptiveThinking: f.adaptiveThinking === true,
      effort: f.effort === true,
      promptCaching: f.promptCaching === true,
      toolSearch: f.toolSearch === true,
      eagerToolStreaming: f.eagerToolStreaming === true,
    };
  }
  const kind = r.kind as ProviderKind;
  const opencode = serviceOfKind(kind) !== null;
  return {
    id: r.id,
    kind,
    presetId: s(r.presetId, 100, "preset"),
    label: (s(r.label, 200, "label") ?? "").slice(0, 200) || "Provider",
    model: (s(r.model, 300, "model id") ?? "").trim(),
    baseUrl: opencode ? undefined : s(r.baseUrl, 2048, "base URL")?.trim() || undefined,
    authStyle: AUTH_STYLES.includes(r.authStyle as AuthStyle) ? (r.authStyle as AuthStyle) : undefined,
    wire: opencode ? undefined : r.wire === "responses" ? "responses" : r.wire === "chat-completions" ? "chat-completions" : undefined,
    headers: opencode ? undefined : headers,
    extraBody: opencode ? undefined : extraBody,
    anthropicFeatures,
    maxTokens: n(r.maxTokens, 16_000),
    contextLimit: n(r.contextLimit, 128_000),
    effort: EFFORTS.includes(r.effort as Effort) ? (r.effort as Effort) : undefined,
    disableAdaptiveThinking: r.disableAdaptiveThinking === true ? true : undefined,
  };
}

const normBase = (u: string | undefined) => (u ?? "").trim().replace(/\/+$/, "");

/**
 * The stored key for `draft`, released only when the draft still points where the saved
 * provider points. A renderer draft can change the base URL before saving; the key then
 * stays put until the change is saved, so it never goes to an address the user did not save.
 */
export function keyForDraft(saved: ProviderConfig[], draft: Pick<ProviderConfig, "id" | "kind" | "baseUrl">, getSecret: (id: string) => string | undefined): string | undefined {
  const s = saved.find((p) => p.id === draft.id);
  if (s) {
    if (s.kind !== draft.kind) throw new HttpJsonError("This provider id belongs to a different saved provider. Save the settings first.");
    if (normBase(s.baseUrl) !== normBase(draft.baseUrl)) {
      throw new HttpJsonError("The base URL has unsaved changes. Save the settings first: the stored key is only sent to the saved base URL.");
    }
  }
  return getSecret(draft.id);
}

/* ---------- discovery ---------- */

function checkedBase(cfg: ProviderConfig): string {
  const missing = unfilledPlaceholders(cfg.baseUrl);
  if (missing.length) throw new HttpJsonError(`Fill in ${missing.map((m) => `{${m}}`).join(", ")} in the base URL first.`);
  const base = normBase(cfg.baseUrl);
  if (!/^https?:\/\/[^/]/i.test(base)) throw new HttpJsonError("Set an http(s) base URL first.");
  return base;
}

/** Anthropic `/v1/models` rows (SDK, paginated). Newer API versions add token limits; read them when present. */
async function discoverAnthropic(cfg: ProviderConfig, apiKey: string | undefined, signal?: AbortSignal): Promise<CatalogModel[]> {
  if (cfg.baseUrl) checkedBase(cfg);
  const client = new Anthropic({ ...clientOptions(cfg, apiKey), timeout: DISCOVERY_TIMEOUT_MS, maxRetries: 0 });
  const out: CatalogModel[] = [];
  try {
    for await (const m of client.models.list({ limit: 100 }, { signal })) {
      const raw = m as unknown as Record<string, unknown>;
      const row: CatalogModel = { id: m.id, pricing: "unknown", usable: true };
      const name = optString(raw.display_name, 300);
      if (name && name !== m.id) row.name = name;
      const ctx = positiveInt(raw.max_input_tokens);
      if (ctx) row.contextWindow = ctx;
      const maxOut = positiveInt(raw.max_tokens);
      if (maxOut) row.maxOutput = maxOut;
      out.push(row);
      if (out.length >= MAX_MODELS) break;
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    const e = err as { status?: number; message?: string };
    // No saved key and no ANTHROPIC_API_KEY: the SDK throws before any request.
    if (/Could not resolve authentication method/i.test(e.message ?? "")) throw new HttpJsonError(tm("main.provider.badCredentialsAnthropic"), 401);
    const msg = sanitizeErrorText(e.message ?? String(err), [apiKey]);
    throw new HttpJsonError(`${cfg.label}: ${msg}`, typeof e.status === "number" ? e.status : undefined, msg, e.status === undefined);
  }
  return dedupe(out);
}

/**
 * GET {base}/models with metadata, following OpenAI-style cursor pagination
 * (`has_more` + `last_id` → `?after=`) when the server uses it.
 */
async function discoverOpenAi(cfg: ProviderConfig, apiKey: string | undefined, signal?: AbortSignal): Promise<CatalogModel[]> {
  const base = checkedBase(cfg);
  const { "content-type": _ct, ...headers } = requestHeaders(cfg, apiKey);
  const all: CatalogModel[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = `${base}/models${after ? `?after=${encodeURIComponent(after)}` : ""}`;
    const { body } = await getJson(url, { headers: { ...headers, accept: "application/json" }, timeoutMs: DISCOVERY_TIMEOUT_MS, signal, secrets: [apiKey], label: cfg.label });
    const models = parseOpenAiModelList(body);
    if (!models) throw new HttpJsonError(`${cfg.label} did not return a model list from /models.`, 200);
    all.push(...models);
    const b = body as { has_more?: unknown; last_id?: unknown };
    const next = b.has_more === true && typeof b.last_id === "string" && b.last_id !== after ? b.last_id : undefined;
    if (!next || all.length >= MAX_MODELS) break;
    after = next;
  }
  const out = dedupe(all);
  if (!out.length) throw new HttpJsonError(`${cfg.label} returned no models.`, 200);
  return out;
}

/** Models a configured API provider offers, with whatever metadata it reports. */
export async function discoverModels(cfg: ProviderConfig, apiKey: string | undefined, signal?: AbortSignal): Promise<CatalogModel[]> {
  const service = serviceOfKind(cfg.kind);
  if (service) return fetchOpenCodeCatalog(service, apiKey, signal);
  if (cfg.kind === "anthropic") return discoverAnthropic(cfg, apiKey, signal);
  if (cfg.kind === "openai-compatible") return discoverOpenAi(cfg, apiKey, signal);
  throw new HttpJsonError("This provider has no model list; enter the model name manually if it accepts one.");
}

/* ---------- catalog cache ---------- */

/** What a cached catalog is tied to: a change of either makes it stale. */
export function catalogFingerprint(cfg: Pick<ProviderConfig, "kind" | "baseUrl">): string {
  return `${cfg.kind}\n${serviceOfKind(cfg.kind) ? "" : normBase(cfg.baseUrl)}`;
}

const PRICING = new Set<PricingClass>(["free", "free-tier", "trial", "paid", "unknown"]);
const WIRES = new Set(["chat-completions", "responses", "messages"]);
const TEXT_FIELDS = [
  ["name", 300],
  ["description", 1000],
  ["ownedBy", 100],
  ["type", 40],
  ["pricingSource", 300],
  ["priceLabel", 100],
  ["unusableReason", 300],
  ["restriction", 400],
  ["status", 40],
] as const;

/** Re-validate a model read from disk; the file is local but not trusted. */
export function storedCatalogModel(raw: unknown, kind: ProviderKind): CatalogModel | null {
  const m = raw as Record<string, unknown> | null;
  if (!m || typeof m !== "object") return null;
  const id = optString(m.id, 300);
  if (!id) return null;
  const out: CatalogModel = { id, pricing: PRICING.has(m.pricing as PricingClass) ? (m.pricing as PricingClass) : "unknown", usable: m.usable === true };
  for (const [key, max] of TEXT_FIELDS) {
    const v = optString(m[key], max);
    if (v) (out as unknown as Record<string, unknown>)[key] = v;
  }
  // A pricing class without its evidence is not trusted.
  if (out.pricing !== "unknown" && !out.pricingSource) {
    out.pricing = "unknown";
    delete out.priceLabel;
  }
  const ctx = positiveInt(m.contextWindow);
  if (ctx) out.contextWindow = ctx;
  const mo = positiveInt(m.maxOutput);
  if (mo) out.maxOutput = mo;
  if (typeof m.supportsTools === "boolean") out.supportsTools = m.supportsTools;
  for (const key of ["inputModalities", "outputModalities"] as const) {
    if (Array.isArray(m[key])) out[key] = (m[key] as unknown[]).filter((x): x is string => typeof x === "string" && x.length < 100).slice(0, 20);
  }
  const service = serviceOfKind(kind);
  if (service && out.usable) {
    // The wire and API root decide where the key goes: re-check them, else the model is not usable.
    const root = validateOpenCodeApiRoot(m.apiBaseUrl, service);
    if (root && WIRES.has(m.wire as string)) {
      out.wire = m.wire as CatalogModel["wire"];
      out.apiBaseUrl = root;
    } else {
      out.usable = false;
      out.unusableReason = "Cached entry is incomplete; refresh the models.";
    }
  }
  return out;
}

interface CacheEntry {
  fingerprint: string;
  kind: ProviderKind;
  models: CatalogModel[];
  fetchedAt: string;
}
interface CacheFile {
  version: 1;
  providers: Record<string, CacheEntry>;
}

/**
 * Last good catalog per provider, tied to its kind and base URL. A failed refresh keeps
 * the stored copy (returned with the error); concurrent refreshes share one request.
 */
export class ModelCatalogCache {
  private data: CacheFile = { version: 1, providers: {} };
  private readonly inflight = new Map<string, Promise<CatalogView>>();

  constructor(
    private readonly file: string | null,
    private readonly discover: typeof discoverModels = discoverModels,
  ) {
    if (!file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<CacheFile>;
      if (raw?.version !== 1 || !raw.providers || typeof raw.providers !== "object") return;
      for (const [id, e] of Object.entries(raw.providers)) {
        if (!e || typeof e.fingerprint !== "string" || typeof e.fetchedAt !== "string" || !Array.isArray(e.models) || !isApiKind(e.kind)) continue;
        const models = e.models.slice(0, MAX_MODELS).map((m) => storedCatalogModel(m, e.kind)).filter((m): m is CatalogModel => m !== null);
        this.data.providers[id] = { fingerprint: e.fingerprint, kind: e.kind, fetchedAt: e.fetchedAt, models };
      }
    } catch {
      // Missing or corrupt cache: start empty; it is rebuilt on the next refresh.
    }
  }

  cached(cfg: Pick<ProviderConfig, "id" | "kind" | "baseUrl">): CatalogView | null {
    const e = this.data.providers[cfg.id];
    if (!e || e.kind !== cfg.kind || e.fingerprint !== catalogFingerprint(cfg)) return null;
    return { providerId: cfg.id, models: e.models, fetchedAt: e.fetchedAt, fromCache: true };
  }

  store(cfg: Pick<ProviderConfig, "id" | "kind" | "baseUrl">, models: CatalogModel[]): CatalogView {
    const fetchedAt = new Date().toISOString();
    this.data.providers[cfg.id] = { fingerprint: catalogFingerprint(cfg), kind: cfg.kind, models, fetchedAt };
    this.persist();
    return { providerId: cfg.id, models, fetchedAt, fromCache: false };
  }

  refresh(cfg: ProviderConfig, apiKey: string | undefined, signal?: AbortSignal): Promise<CatalogView> {
    const key = `${cfg.id}\n${catalogFingerprint(cfg)}`;
    const running = this.inflight.get(key);
    if (running) return running;
    const p = (async () => {
      try {
        return this.store(cfg, await this.discover(cfg, apiKey, signal));
      } catch (err) {
        const prev = this.cached(cfg);
        if (prev) return { ...prev, refreshError: err instanceof Error ? err.message : String(err) };
        throw err;
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, p);
    return p;
  }

  /** Catalog entry for the selected model: cache first, then one fresh catalog read. */
  async findModel(cfg: ProviderConfig, apiKey: string | undefined, signal?: AbortSignal): Promise<CatalogModel | undefined> {
    const hit = this.cached(cfg)?.models.find((m) => m.id === cfg.model);
    if (hit) return hit;
    const view = await this.refresh(cfg, apiKey, signal);
    const found = view.models.find((m) => m.id === cfg.model);
    if (!found && view.refreshError) throw new HttpJsonError(view.refreshError);
    return found;
  }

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

  private persist(): void {
    if (!this.file) return;
    try {
      writeJsonAtomic(this.file, this.data);
    } catch {
      // The cache is an optimisation; failing to write it must not fail discovery.
    }
  }
}

/* ---------- unified tests ---------- */

const done = (partial: Omit<ProviderTestResult, "checkedAt">): ProviderTestResult => ({ ...partial, checkedAt: new Date().toISOString() });

/**
 * Test connection: token-free. API providers are checked with one authenticated GET of
 * their model list; OpenCode uses its own checks; local agents report UNSUPPORTED.
 */
export async function testConnection(cfg: ProviderConfig, apiKey: string | undefined, cache: ModelCatalogCache | null, signal?: AbortSignal): Promise<ProviderTestResult> {
  const started = Date.now();
  const service = serviceOfKind(cfg.kind);
  if (service) {
    const { result, models } = await testOpenCodeConnection(service, apiKey, signal);
    if (models && cache) cache.store(cfg, models);
    return result;
  }
  if (cfg.kind !== "anthropic" && cfg.kind !== "openai-compatible") {
    return done({ kind: "connection", status: "UNSUPPORTED", message: tm("main.test.localAgent"), ms: 0 });
  }
  try {
    const models = await discoverModels(cfg, apiKey, signal);
    if (cache) cache.store(cfg, models);
    const how = apiKey ? "main.test.acceptedKey" : cfg.kind === "anthropic" && !cfg.baseUrl ? "main.test.answeredEnvKey" : "main.test.answeredNoKey";
    const message = tm(how, { label: cfg.label, count: models.length });
    return done({ kind: "connection", status: "CONNECTED", httpStatus: 200, message, ms: Date.now() - started });
  } catch (err) {
    if (signal?.aborted) throw err;
    const r = testResultFromError(err, started);
    if (r.status === "INVALID_ENDPOINT" && r.httpStatus === 404) r.message += tm("main.test.noModelList");
    return r;
  }
}

const CONNECTIVITY_SYSTEM = "This is a connectivity check. Reply with exactly the word: ok";
const TOOL_SYSTEM = "You are a test harness. When asked for the vault word, you must call the get_vault_word tool; do not answer from memory.";
const TOOL_SPEC: ToolSpec = {
  name: "get_vault_word",
  description: "Returns the word stored in a vault. Call it whenever the user asks for a vault word.",
  inputSchema: { type: "object", properties: { vault: { type: "integer", description: "Vault number" } }, required: ["vault"] },
};

export interface MiniTurnOptions {
  cfg: ProviderConfig;
  apiKey: string | undefined;
  openCodeModel?: (signal: AbortSignal) => Promise<CatalogModel | undefined>;
  cwd: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Test selected model: one tiny streamed completion (≤16 output tokens, no tools), only on click. */
export function testSelectedModel(o: MiniTurnOptions): Promise<ProviderTestResult> {
  return miniTurn(o, "model");
}

/**
 * Test tool support: one short request offering one harmless tool, which is never run.
 * A tool call proves support; a plain answer leaves it unverified; an explicit tools
 * error marks it unsupported.
 */
export function testToolSupport(o: MiniTurnOptions): Promise<ProviderTestResult> {
  return miniTurn(o, "tools");
}

async function miniTurn(o: MiniTurnOptions, kind: "model" | "tools"): Promise<ProviderTestResult> {
  const { cfg, apiKey } = o;
  const started = Date.now();
  const base = { kind, model: cfg.model } as const;
  if (cfg.kind === "claude-cli" || cfg.kind === "acp-agent") {
    return done({ ...base, status: "UNSUPPORTED", message: tm("main.test.localAgentShort"), ms: 0 });
  }
  if (!cfg.model) return done({ ...base, status: "MODEL_NOT_FOUND", message: tm("main.test.noModel"), ms: 0 });
  const limitMs = o.timeoutMs ?? 60_000;
  const timeout = AbortSignal.timeout(limitMs);
  const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout;
  const session = createProviderSession({ ...cfg, maxTokens: kind === "model" ? 16 : 256, disableAdaptiveThinking: true, effort: undefined }, apiKey, null, {
    openCodeModel: o.openCodeModel,
  });
  session.addUserMessage(kind === "model" ? "Reply with exactly the word: ok" : "What is the word in vault 7? Use the tool.");
  let reply = "";
  try {
    const res = await session.runTurn({
      system: kind === "model" ? CONNECTIVITY_SYSTEM : TOOL_SYSTEM,
      tools: kind === "model" ? [] : [TOOL_SPEC],
      cwd: o.cwd,
      signal,
      cb: { onText: (t) => (reply += t), onThinking: () => {}, onUsage: () => {}, onNotice: () => {} },
    });
    const ms = Date.now() - started;
    if (kind === "tools") {
      if (res.toolCalls.some((c) => c.name === TOOL_SPEC.name)) {
        return done({ ...base, status: "CONNECTED", toolSupport: "verified", message: tm("main.test.toolWorks", { model: cfg.model }), ms });
      }
      return done({
        ...base,
        status: "CONNECTED",
        toolSupport: "unverified",
        message: tm("main.test.toolUnverified", { model: cfg.model, stop: res.stop }),
        ms,
      });
    }
    if (!reply.trim()) return done({ ...base, status: "UNKNOWN_ERROR", message: tm("main.test.noText", { model: cfg.model, stop: res.stop }), ms });
    return done({ ...base, status: "CONNECTED", message: tm("main.test.answered", { model: cfg.model, reply: sanitizeErrorText(reply.trim(), [apiKey]).slice(0, 120) }), ms });
  } catch (err) {
    const ms = Date.now() - started;
    if (o.signal?.aborted) throw err;
    if (timeout.aborted) return done({ ...base, status: "SERVICE_UNAVAILABLE", message: tm("main.test.timeout", { model: cfg.model, seconds: Math.round(limitMs / 1000) }), ms });
    const message = sanitizeErrorText((err as Error).message ?? String(err), [apiKey]);
    // A ProviderError's own status is used first: its message is translated.
    const known = err instanceof ProviderError ? err.status : undefined;
    if (kind === "tools" && (known === "UNSUPPORTED" || /does not support tool|tools? (?:are|is) not supported|function calling is not/i.test(message))) {
      return done({ ...base, status: "UNSUPPORTED", toolSupport: "unsupported", message, ms });
    }
    return done({ ...base, status: known ?? statusFromErrorMessage(message), message, ms });
  } finally {
    session.dispose?.();
  }
}
