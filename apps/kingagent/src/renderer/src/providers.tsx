import { useEffect, useMemo, useRef, useState } from "react";
import {
  ANTHROPIC_COMPAT,
  ANTHROPIC_FULL,
  CATEGORY_LABELS,
  PROVIDER_PRESETS,
  findPreset,
  providerFromPreset,
  unfilledPlaceholders,
  type ProviderCategory,
  type ProviderPreset,
} from "../../shared/providerCatalog";
import {
  FREELLMAPI_MAX_TIMEOUT_MS,
  FREELLMAPI_MIN_TIMEOUT_MS,
  FREELLMAPI_SUGGESTED_BASE_URLS,
  clampTimeoutMs,
  countCatalog,
  normalizeFreeLlmBaseUrl,
  type ConnectionResult,
  type FreeLlmCatalogScope,
  type FreeLlmCatalogView,
} from "../../shared/freellmapi";
import type { AnthropicFeatures, AuthStyle, ProviderConfig, Settings } from "../../shared/types";
import { errorText, king, timeAgo } from "./api";
import { Icon } from "./brand";
import { ModelSelector } from "./modelSelector";

type Detected = Array<{ presetId: string; name: string; baseUrl: string; models: string[] }>;

const KIND_LABEL: Record<ProviderConfig["kind"], string> = {
  anthropic: "Anthropic Messages",
  "openai-compatible": "OpenAI-compatible",
  "claude-cli": "Claude Code CLI",
  "acp-agent": "ACP agent",
  freellmapi: "FreeLLMAPI gateway",
};

const FEATURE_LABELS: Array<[keyof AnthropicFeatures, string]> = [
  ["adaptiveThinking", "Adaptive thinking"],
  ["effort", "Effort parameter"],
  ["promptCaching", "Prompt caching"],
  ["toolSearch", "Tool search for large MCP catalogs (REA)"],
  ["eagerToolStreaming", "Eager tool-input streaming"],
];

function headersToText(h: Record<string, string> | undefined): string {
  return Object.entries(h ?? {})
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

function textToHeaders(text: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return Object.keys(out).length ? out : undefined;
}

function uniqueId(base: string, taken: string[]): string {
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) if (!taken.includes(`${base}-${i}`)) return `${base}-${i}`;
}

function openLink(url: string | undefined) {
  if (url?.startsWith("https://")) void king.app.openExternal(url);
}

/* ---------- FreeLLMAPI connection test and catalog ---------- */

type Scope = FreeLlmCatalogScope;
const LEVEL_CHIP: Record<ConnectionResult["level"], string> = { success: "ok", warning: "warn", danger: "err" };
const LEVEL_WORD: Record<ConnectionResult["level"], string> = { success: "Connected", warning: "Warning", danger: "Failed" };

function useFreeLlmCatalog(provider: ProviderConfig) {
  const [views, setViews] = useState<Partial<Record<Scope, FreeLlmCatalogView>>>({});
  const [busy, setBusy] = useState<Partial<Record<Scope, boolean>>>({});
  const [errors, setErrors] = useState<Partial<Record<Scope, string>>>({});
  // A response is applied only if no newer request for the same scope was started.
  const latest = useRef<Record<Scope, number>>({ all: 0, available: 0 });

  useEffect(() => {
    let live = true;
    setViews({});
    setErrors({});
    setBusy({});
    // Invalidate requests still running for the previous provider or URL: their answers
    // describe another gateway and must not appear under this one.
    latest.current = { all: latest.current.all + 1, available: latest.current.available + 1 };
    for (const scope of ["all", "available"] as const) {
      king.freellmapi
        .cachedModels(provider, scope)
        .then((v) => {
          if (live && v) setViews((prev) => (prev[scope] ? prev : { ...prev, [scope]: v }));
        })
        .catch(() => {});
    }
    return () => {
      live = false;
    };
    // Re-read the cache when the provider or its URL changes, not on every field edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider.id, provider.baseUrl]);

  const fetchScope = async (scope: Scope) => {
    const ticket = ++latest.current[scope];
    setBusy((b) => ({ ...b, [scope]: true }));
    setErrors((e) => ({ ...e, [scope]: undefined }));
    try {
      const view = await king.freellmapi.fetchModels(provider, scope);
      if (ticket === latest.current[scope]) setViews((v) => ({ ...v, [scope]: view }));
    } catch (e) {
      if (ticket === latest.current[scope]) setErrors((x) => ({ ...x, [scope]: errorText(e) }));
    } finally {
      if (ticket === latest.current[scope]) setBusy((b) => ({ ...b, [scope]: false }));
    }
  };

  /** Show a catalog that just arrived by another path (test connection) and drop the scope's stale error. */
  const showFresh = (scope: Scope, view: FreeLlmCatalogView) => {
    setViews((x) => ({ ...x, [scope]: view }));
    setErrors((x) => ({ ...x, [scope]: undefined }));
  };

  return { views, busy, errors, fetchScope, setViews, showFresh };
}

function FreeLlmApiStatus({ provider, catalog }: { provider: ProviderConfig; catalog: ReturnType<typeof useFreeLlmCatalog> }) {
  const [result, setResult] = useState<ConnectionResult | null>(null);
  const [testing, setTesting] = useState(false);
  const testTicket = useRef(0);
  const [tiers, setTiers] = useState<{ busy: boolean; message?: string; level?: "ok" | "error" }>({ busy: false });
  const { views, busy, errors, fetchScope } = catalog;

  // Free-tier evidence from FreeLLMAPI's own catalog (desktop app only), then re-show the cached views with it.
  const readFreeTiers = async () => {
    setTiers({ busy: true });
    try {
      const r = await king.freellmapi.readFreeTiers(provider);
      setTiers({
        busy: false,
        level: "ok",
        message:
          r.catalogModels === 0
            ? `Read ${r.rows} catalog rows. Fetch all models to apply them.`
            : `Classified ${r.classified} of ${r.catalogModels} models from FreeLLMAPI's catalog (${r.rows} rows). The rest stay Unknown.`,
      });
      for (const scope of ["all", "available"] as const) {
        void king.freellmapi.cachedModels(provider, scope).then((v) => v && catalog.setViews((x) => ({ ...x, [scope]: v })));
      }
    } catch (e) {
      setTiers({ busy: false, level: "error", message: errorText(e) });
    }
  };
  const all = views.all;
  const counts = all ? countCatalog(all.models) : null;

  const test = async () => {
    const ticket = ++testTicket.current;
    setTesting(true);
    try {
      const r = await king.freellmapi.testConnection(provider);
      if (ticket !== testTicket.current) return;
      setResult(r);
      // A successful test stored the full catalog; show it.
      if (r.counts) void king.freellmapi.cachedModels(provider, "all").then((v) => v && catalog.showFresh("all", v));
    } catch (e) {
      if (ticket === testTicket.current) setResult({ outcome: "network-error", level: "danger", message: errorText(e), notes: [], checkedAt: new Date().toISOString() });
    } finally {
      if (ticket === testTicket.current) setTesting(false);
    }
  };

  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <h3>Connection</h3>
      <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
        <button className="btn" disabled={testing} onClick={() => void test()} title="One authenticated GET /v1/models. No completion is sent and no tokens are used.">
          {testing ? "Testing…" : "Test connection"}
        </button>
        <button className="btn" disabled={busy.all} onClick={() => void fetchScope("all")} title="GET /v1/models: every model in the catalog, including ones you cannot call yet">
          <Icon name="refresh" size={13} /> {busy.all ? "Fetching…" : "Fetch all models"}
        </button>
        <button className="btn" disabled={busy.available} onClick={() => void fetchScope("available")} title="GET /v1/models?available=true: models that have an enabled upstream key">
          <Icon name="refresh" size={13} /> {busy.available ? "Fetching…" : "Fetch available models"}
        </button>
        <button
          className="btn"
          disabled={tiers.busy}
          onClick={() => void readFreeTiers()}
          title="FreeLLMAPI desktop app only: signs in locally for a moment, reads the free-tier budget of each model from FreeLLMAPI's own catalog (GET /api/models), then signs out. Nothing is stored except the budgets."
        >
          {tiers.busy ? "Reading…" : "Read free tiers"}
        </button>
      </div>
      {tiers.message && (
        <div className={`notice ${tiers.level === "error" ? "error" : ""}`} style={{ marginTop: 10, fontSize: 12 }}>
          {tiers.message}
        </div>
      )}
      {result && (
        <div className={`notice ${result.level === "danger" ? "error" : result.level === "warning" ? "warn" : ""}`} style={{ marginTop: 10 }}>
          <span className={`chip ${LEVEL_CHIP[result.level]}`}>{LEVEL_WORD[result.level]}</span> {result.message}
          {result.notes.map((n) => (
            <div key={n} className="faint" style={{ fontSize: 12, marginTop: 4 }}>
              {n}
            </div>
          ))}
          <div className="faint" style={{ fontSize: 11, marginTop: 4 }}>
            Checked {timeAgo(result.checkedAt)}
          </div>
        </div>
      )}
      {(["all", "available"] as const).map((scope) =>
        errors[scope] ? (
          <div key={scope} className="notice error" style={{ marginTop: 10 }}>
            {scope === "all" ? "Fetch all models" : "Fetch available models"}: {errors[scope]}
          </div>
        ) : views[scope]?.refreshError ? (
          <div key={scope} className="notice warn" style={{ marginTop: 10 }}>
            Refresh failed ({views[scope]!.refreshError}). Showing the copy saved {timeAgo(views[scope]!.fetchedAt)}.
          </div>
        ) : null,
      )}
      {counts && all && (
        <div className="row faint" style={{ fontSize: 12, marginTop: 10, flexWrap: "wrap", gap: 8 }}>
          <span>{counts.models} models</span>
          <span className="chip ok">{counts.ready} ready</span>
          <span className="chip warn">{counts.needsKey} need a key</span>
          <span className="chip err">{counts.exhausted} exhausted</span>
          {counts.unknown > 0 && <span className="chip">{counts.unknown} unknown</span>}
          <span>{counts.routers} routing modes</span>
          <span>{counts.verifiedFree} verified free</span>
          {views.available && <span>{views.available.models.filter((m) => m.entry === "model").length} available (keyed)</span>}
          <span>
            · {all.fromCache ? "saved copy from" : "fetched"} {timeAgo(all.fetchedAt)}
            {all.fromCache ? " (may be out of date)" : ""}
          </span>
        </div>
      )}
    </div>
  );
}

function FreeLlmApiSection({
  provider,
  onChange,
  onDisconnect,
  onDelete,
}: {
  provider: ProviderConfig;
  onChange: (patch: Partial<ProviderConfig>) => void;
  onDisconnect: () => void;
  onDelete?: () => void;
}) {
  const catalog = useFreeLlmCatalog(provider);
  const shown = catalog.views.all ?? catalog.views.available;

  // Auto refresh once per opened editor, only for a saved provider with a stored key.
  useEffect(() => {
    if (provider.autoRefreshModels !== false && provider.hasSecret && normalizeFreeLlmBaseUrl(provider.baseUrl).ok) void catalog.fetchScope("all");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider.id]);

  return (
    <>
      <label className="check" style={{ marginBottom: 10 }}>
        <input type="checkbox" checked={!provider.disabled} onChange={(e) => onChange({ disabled: e.target.checked ? undefined : true })} />
        Enabled
      </label>
      <FreeLlmApiConnectionFields provider={provider} onChange={onChange} />
      <div className="row faint" style={{ fontSize: 12, marginBottom: 10, flexWrap: "wrap" }}>
        <span>Unified API key: {provider.hasSecret ? "stored (encrypted)" : "not stored"}</span>
        <span className="spacer" />
        {provider.hasSecret && (
          <button className="btn sm" onClick={onDisconnect} title="Remove the stored key. The configuration and cached catalog stay.">
            Disconnect
          </button>
        )}
        {onDelete && (
          <button className="btn sm danger" onClick={onDelete} title="Remove this FreeLLMAPI configuration (its key and cached catalog are deleted on Save). Other providers and projects are not touched.">
            Delete configuration
          </button>
        )}
      </div>
      <FreeLlmApiStatus provider={provider} catalog={catalog} />
      <ModelSelector
        models={shown ? shown.models : null}
        value={provider.model}
        refreshing={Boolean(catalog.busy.all)}
        error={catalog.errors.all}
        onRefresh={() => void catalog.fetchScope("all")}
        onSelect={({ id, model }) => onChange({ model: id, ...(model?.contextWindow ? { contextLimit: model.contextWindow } : {}) })}
        onTest={() => king.freellmapi.testModel(provider)}
      />
    </>
  );
}

/* ---------- FreeLLMAPI connection settings ---------- */

function FreeLlmApiConnectionFields({ provider, onChange }: { provider: ProviderConfig; onChange: (patch: Partial<ProviderConfig>) => void }) {
  const check = normalizeFreeLlmBaseUrl(provider.baseUrl);
  return (
    <>
      <label className="field">
        Base URL
        <input
          type="text"
          className="mono"
          value={provider.baseUrl ?? ""}
          placeholder={FREELLMAPI_SUGGESTED_BASE_URLS[0]!.url}
          onChange={(e) => onChange({ baseUrl: e.target.value.trim() || undefined })}
          onBlur={() => {
            if (check.ok && check.url !== provider.baseUrl) onChange({ baseUrl: check.url });
          }}
        />
      </label>
      <div className="row faint" style={{ fontSize: 12, marginTop: -6, marginBottom: 8, flexWrap: "wrap" }}>
        Common setups:
        {FREELLMAPI_SUGGESTED_BASE_URLS.map((s) => (
          <button key={s.url} className="btn sm" title={s.url} onClick={() => onChange({ baseUrl: s.url })}>
            {s.label}
          </button>
        ))}
        <span>Your gateway may use another address or port.</span>
      </div>
      {!check.ok && <div className="notice error" style={{ marginBottom: 12 }}>{check.error}</div>}
      {check.ok && check.url !== provider.baseUrl && (
        <div className="faint" style={{ fontSize: 12, marginTop: -4, marginBottom: 10 }}>
          Will be used as <span className="mono">{check.url}</span>
        </div>
      )}
      {check.ok && check.warning && <div className="notice warn" style={{ marginBottom: 12 }}>{check.warning}</div>}
      <div className="grid-2">
        <label className="field">
          Request timeout (seconds)
          <input
            type="number"
            min={FREELLMAPI_MIN_TIMEOUT_MS / 1000}
            max={FREELLMAPI_MAX_TIMEOUT_MS / 1000}
            value={Math.round(clampTimeoutMs(provider.requestTimeoutMs) / 1000)}
            onChange={(e) => onChange({ requestTimeoutMs: clampTimeoutMs(Number(e.target.value) * 1000) })}
          />
        </label>
        <div>
          <label className="check" style={{ marginTop: 18 }}>
            <input type="checkbox" checked={provider.autoRefreshModels !== false} onChange={(e) => onChange({ autoRefreshModels: e.target.checked })} />
            Refresh the model catalog automatically
          </label>
        </div>
      </div>
    </>
  );
}

/* ---------- catalog picker ---------- */

function Catalog({ onPick, onCancel }: { onPick: (p: ProviderPreset, override?: { baseUrl: string; models: string[] }) => void; onCancel: () => void }) {
  const [query, setQuery] = useState("");
  const [detected, setDetected] = useState<Detected | null>(null);
  const [detecting, setDetecting] = useState(false);
  const q = query.toLowerCase();
  const groups = useMemo(() => {
    const map = new Map<ProviderCategory, ProviderPreset[]>();
    for (const p of PROVIDER_PRESETS) {
      if (q && !`${p.name} ${p.presetId} ${p.notes ?? ""}`.toLowerCase().includes(q)) continue;
      map.set(p.category, [...(map.get(p.category) ?? []), p]);
    }
    return [...map.entries()];
  }, [q]);

  const detect = async () => {
    setDetecting(true);
    try {
      setDetected(await king.providers.detectLocal());
    } finally {
      setDetecting(false);
    }
  };

  return (
    <div>
      <div className="row" style={{ marginBottom: 12 }}>
        <input type="text" autoFocus placeholder="Search providers" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button className="btn" onClick={onCancel}>
          Back
        </button>
      </div>
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="row">
          <Icon name="search" size={15} />
          <b>Local servers</b>
          <span className="faint" style={{ fontSize: 12 }}>
            Ollama, LM Studio, llama.cpp, Jan, vLLM…
          </span>
          <span className="spacer" />
          <button className="btn sm" disabled={detecting} onClick={() => void detect()}>
            {detecting ? "Scanning…" : "Detect running servers"}
          </button>
        </div>
        {detected && (
          <div style={{ marginTop: 8 }}>
            {detected.length === 0 && <div className="faint">No local server answered on its default port.</div>}
            {detected.map((d) => (
              <div key={d.baseUrl} className="list-item" style={{ padding: "6px 4px" }} onClick={() => onPick(findPreset(d.presetId)!, { baseUrl: d.baseUrl, models: d.models })}>
                <span className="dot ok" />
                <div className="grow">
                  <div className="title">{d.name}</div>
                  <div className="faint mono" style={{ fontSize: 11 }}>
                    {d.baseUrl} · {d.models.length} model(s)
                  </div>
                </div>
                <Icon name="plus" size={14} />
              </div>
            ))}
          </div>
        )}
      </div>
      {groups.map(([cat, presets]) => (
        <div key={cat} style={{ marginBottom: 14 }}>
          <h4 className="faint" style={{ margin: "0 0 6px", fontSize: 11, letterSpacing: 0.7, textTransform: "uppercase" }}>
            {CATEGORY_LABELS[cat]}
          </h4>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
            {presets.map((p) => (
              <button key={p.presetId} className="btn" style={{ justifyContent: "flex-start", whiteSpace: "normal", textAlign: "left", height: "auto", padding: "8px 10px" }} onClick={() => onPick(p)}>
                <div>
                  <div style={{ fontWeight: 600 }}>
                    {p.name} {p.terms && <span className="chip warn">terms</span>}
                  </div>
                  <div className="faint" style={{ fontSize: 11 }}>
                    {KIND_LABEL[p.kind]}
                    {p.wire === "responses" ? " · Responses API" : ""}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ---------- editor ---------- */

function Editor({
  provider,
  isActive,
  canRemove,
  encryptionAvailable,
  onChange,
  onActivate,
  onRemove,
  onSecretsSaved,
}: {
  provider: ProviderConfig;
  isActive: boolean;
  canRemove: boolean;
  encryptionAvailable: boolean;
  onChange: (patch: Partial<ProviderConfig>) => void;
  onActivate: () => void;
  onRemove: () => void;
  onSecretsSaved: (saved: Settings) => void;
}) {
  const preset = findPreset(provider.presetId);
  const [keyInput, setKeyInput] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [models, setModels] = useState<string[] | null>(null);
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [headersText, setHeadersText] = useState(headersToText(provider.headers));
  const [bodyText, setBodyText] = useState(provider.extraBody ? JSON.stringify(provider.extraBody, null, 2) : "");
  const [bodyError, setBodyError] = useState<string | null>(null);
  const missing = unfilledPlaceholders(provider.baseUrl);
  const isFreeLlm = provider.kind === "freellmapi";
  const usesKey = provider.kind === "anthropic" || provider.kind === "openai-compatible" || isFreeLlm;
  const features = provider.anthropicFeatures ?? (provider.baseUrl ? ANTHROPIC_COMPAT : ANTHROPIC_FULL);
  const suggestions = [...new Set([...(preset?.models ?? []), ...(models ?? [])])];

  const fetchModels = async () => {
    setFetching(true);
    setError(null);
    try {
      const list = await king.providers.listModels(provider);
      setModels(list);
      if (!provider.model && list[0]) onChange({ model: list[0] });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setFetching(false);
    }
  };

  const storeKey = async (value: string | null) => {
    setError(null);
    try {
      onSecretsSaved(await king.settings.setSecret(provider.id, value));
      setKeyInput("");
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div>
      <div className="row" style={{ marginBottom: 10 }}>
        <input type="text" value={provider.label} onChange={(e) => onChange({ label: e.target.value })} style={{ fontWeight: 600 }} />
        {isActive ? (
          <span className="chip gold">active</span>
        ) : (
          <button className="btn sm" disabled={provider.disabled} title={provider.disabled ? "Enable this provider first" : undefined} onClick={onActivate}>
            Use this provider
          </button>
        )}
        {provider.disabled && <span className="chip warn">disabled</span>}
        {canRemove && (
          <button className="icon-btn" title="Remove provider" onClick={onRemove}>
            <Icon name="trash" size={15} />
          </button>
        )}
      </div>
      <div className="row faint" style={{ fontSize: 12, marginBottom: 10, flexWrap: "wrap" }}>
        <span className="chip">{KIND_LABEL[provider.kind]}</span>
        {preset && <span>{CATEGORY_LABELS[preset.category]}</span>}
        {preset?.docsUrl && (
          <a style={{ color: "var(--info)", cursor: "pointer" }} onClick={() => openLink(preset.docsUrl)}>
            Docs
          </a>
        )}
        {preset?.keyUrl && (
          <a style={{ color: "var(--info)", cursor: "pointer" }} onClick={() => openLink(preset.keyUrl)}>
            Get an API key
          </a>
        )}
      </div>
      {preset?.terms && (
        <div className="notice warn" style={{ marginBottom: 10 }}>
          <b>Terms:</b> {preset.terms}
        </div>
      )}
      {preset?.notes && (
        <div className="notice" style={{ marginBottom: 12 }}>
          {preset.notes}
        </div>
      )}

      {isFreeLlm && <FreeLlmApiSection provider={provider} onChange={onChange} onDisconnect={() => void storeKey(null)} onDelete={canRemove ? onRemove : undefined} />}

      {(provider.kind === "anthropic" || provider.kind === "openai-compatible") && (
        <>
          <label className="field">
            Base URL{provider.kind === "anthropic" ? " (empty = api.anthropic.com)" : ""}
            <input type="text" className="mono" value={provider.baseUrl ?? ""} onChange={(e) => onChange({ baseUrl: e.target.value.trim() || undefined })} />
          </label>
          {missing.length > 0 && (
            <div className="notice warn" style={{ marginTop: -6, marginBottom: 12 }}>
              Replace {missing.map((m) => `{${m}}`).join(", ")} in the base URL.
            </div>
          )}
          <div className="grid-2">
            <label className="field">
              Auth header
              <select value={provider.authStyle ?? (provider.kind === "anthropic" ? "x-api-key" : "bearer")} onChange={(e) => onChange({ authStyle: e.target.value as AuthStyle })}>
                <option value="bearer">Authorization: Bearer</option>
                <option value="x-api-key">x-api-key</option>
                <option value="api-key">api-key (Azure)</option>
                {provider.kind === "openai-compatible" && <option value="none">none</option>}
              </select>
            </label>
            {provider.kind === "openai-compatible" ? (
              <label className="field">
                API
                <select value={provider.wire ?? "chat-completions"} onChange={(e) => onChange({ wire: e.target.value as ProviderConfig["wire"] })}>
                  <option value="chat-completions">Chat Completions</option>
                  <option value="responses">Responses (GPT-6.x, xAI)</option>
                </select>
              </label>
            ) : (
              <div />
            )}
          </div>
        </>
      )}

      {provider.kind !== "acp-agent" && !isFreeLlm && (
        <label className="field">
          Model
          <div className="row">
            <input
              type="text"
              className="mono"
              list={`models-${provider.id}`}
              value={provider.model}
              placeholder={provider.kind === "claude-cli" ? "(Claude Code default)" : "model id"}
              onChange={(e) => onChange({ model: e.target.value.trim() })}
            />
            <datalist id={`models-${provider.id}`}>
              {suggestions.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            {usesKey && !isFreeLlm && (
              <button className="btn" disabled={fetching || missing.length > 0} onClick={() => void fetchModels()} title="Ask the provider for its model list">
                <Icon name="refresh" size={13} /> {fetching ? "Fetching…" : "Fetch models"}
              </button>
            )}
          </div>
          {models && <span className="faint">{models.length} models available — pick one from the list.</span>}
        </label>
      )}

      {usesKey && (
        <div className="grid-2">
          <label className="field">
            Max output tokens
            <input type="number" min={256} value={provider.maxTokens} onChange={(e) => onChange({ maxTokens: Number(e.target.value) || 0 })} />
          </label>
          <label className="field">
            Context limit (tokens)
            <input type="number" min={1000} value={provider.contextLimit} onChange={(e) => onChange({ contextLimit: Number(e.target.value) || 0 })} />
          </label>
        </div>
      )}

      {provider.kind === "anthropic" && (
        <>
          <div className="faint" style={{ fontSize: 12, marginBottom: 6 }}>
            Anthropic features — turn off any that this endpoint rejects:
          </div>
          <div className="grid-2" style={{ marginBottom: 10 }}>
            {FEATURE_LABELS.map(([key, label]) => (
              <label key={key} className="check" style={{ marginBottom: 4 }}>
                <input type="checkbox" checked={features[key]} onChange={(e) => onChange({ anthropicFeatures: { ...features, [key]: e.target.checked } })} />
                {label}
              </label>
            ))}
          </div>
          {features.effort && (
            <label className="field">
              Effort
              <select value={provider.effort ?? ""} onChange={(e) => onChange({ effort: (e.target.value || undefined) as ProviderConfig["effort"] })}>
                <option value="">model default</option>
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
                <option value="xhigh">xhigh</option>
                <option value="max">max</option>
              </select>
            </label>
          )}
          {!provider.baseUrl && (
            <label className="check" style={{ marginBottom: 12 }}>
              <input type="checkbox" checked={provider.refusalFallback ?? false} onChange={(e) => onChange({ refusalFallback: e.target.checked })} />
              Server-side refusal fallback (beta)
            </label>
          )}
        </>
      )}

      {usesKey && (
        <details style={{ marginBottom: 12 }}>
          <summary className="faint" style={{ cursor: "pointer", fontSize: 12 }}>
            Advanced: extra headers{provider.kind === "openai-compatible" ? " and request body" : ""}
          </summary>
          <label className="field" style={{ marginTop: 8 }}>
            Extra headers (Name: value per line)
            <textarea
              className="mono"
              rows={3}
              value={headersText}
              onChange={(e) => {
                setHeadersText(e.target.value);
                onChange({ headers: textToHeaders(e.target.value) });
              }}
            />
          </label>
          {provider.kind === "openai-compatible" && (
            <label className="field">
              Extra JSON merged into every request (e.g. reasoning settings)
              <textarea
                className="mono"
                rows={4}
                value={bodyText}
                onChange={(e) => {
                  setBodyText(e.target.value);
                  if (!e.target.value.trim()) {
                    setBodyError(null);
                    onChange({ extraBody: undefined });
                    return;
                  }
                  try {
                    const parsed: unknown = JSON.parse(e.target.value);
                    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Must be a JSON object.");
                    setBodyError(null);
                    onChange({ extraBody: parsed as Record<string, unknown> });
                  } catch (err) {
                    setBodyError((err as Error).message);
                  }
                }}
              />
              {bodyError && <span className="error-text">{bodyError}</span>}
            </label>
          )}
        </details>
      )}

      {provider.kind === "claude-cli" && (
        <div className="grid-2">
          <label className="field">
            Claude Code executable
            <input type="text" value={provider.cliPath ?? "claude"} onChange={(e) => onChange({ cliPath: e.target.value })} />
          </label>
          <label className="field">
            Claude Code permission mode
            <select value={provider.cliPermissionMode ?? "default"} onChange={(e) => onChange({ cliPermissionMode: e.target.value as ProviderConfig["cliPermissionMode"] })}>
              <option value="default">default (edits are refused in headless mode)</option>
              <option value="acceptEdits">acceptEdits (Claude Code may edit files)</option>
              <option value="plan">plan (read-only)</option>
            </select>
          </label>
        </div>
      )}

      {provider.kind === "acp-agent" && (
        <>
          <div className="grid-2">
            <label className="field">
              Command
              <input type="text" className="mono" value={provider.command ?? ""} onChange={(e) => onChange({ command: e.target.value })} />
            </label>
            <label className="field">
              Arguments (one per line)
              <textarea className="mono" rows={2} value={(provider.args ?? []).join("\n")} onChange={(e) => onChange({ args: e.target.value.split("\n").filter((a) => a !== "") })} />
            </label>
          </div>
          <div className="notice" style={{ marginBottom: 12 }}>
            The agent runs its own tools. Its permission requests open KingAgent's approval dialog and follow your Permissions settings.
            {preset?.install && (
              <>
                <br />
                Install: <span className="mono">{preset.install}</span>
              </>
            )}
            {preset?.login && (
              <>
                <br />
                Sign in once in a terminal: <span className="mono">{preset.login}</span>
              </>
            )}
          </div>
        </>
      )}

      {usesKey && (
        <div className="card">
          <h3>API key</h3>
          <div className="faint" style={{ fontSize: 12, marginBottom: 8 }}>
            {provider.hasSecret ? "A key is stored, encrypted with Windows DPAPI." : "No key stored."}{" "}
            {provider.presetId === "anthropic" && !provider.hasSecret && "Without one, KingAgent uses ANTHROPIC_API_KEY or an `ant auth login` profile."}
            {preset?.needsKey === false && !provider.hasSecret && "This server usually needs no key."}
          </div>
          {!encryptionAvailable && <div className="notice error">OS encryption is unavailable, so keys cannot be stored.</div>}
          <div className="row">
            <input
              type={showKey ? "text" : "password"}
              placeholder={isFreeLlm ? "Paste the unified key (dashboard → Keys)" : "Paste a new key"}
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
            <button className="btn sm" disabled={!keyInput} onClick={() => setShowKey((v) => !v)} title="Show or hide the key you are typing (a stored key is never shown)">
              {showKey ? "Hide" : "Show"}
            </button>
            <button className="btn" disabled={!keyInput || !encryptionAvailable} onClick={() => void storeKey(keyInput)}>
              Save key
            </button>
            {provider.hasSecret && (
              <button className="btn danger" onClick={() => void storeKey(null)}>
                Remove
              </button>
            )}
          </div>
          <div className="faint" style={{ fontSize: 11, marginTop: 6 }}>
            A newly added provider must be saved (Save below) before its key can be used to fetch models.
          </div>
        </div>
      )}
      {error && (
        <div className="notice error" style={{ marginTop: 10 }}>
          {error}
        </div>
      )}
    </div>
  );
}

/* ---------- pane ---------- */

export function ProvidersPane({
  draft,
  setDraft,
  encryptionAvailable,
}: {
  draft: Settings;
  setDraft: (fn: (d: Settings) => Settings) => void;
  encryptionAvailable: boolean;
}) {
  const [selected, setSelected] = useState(draft.activeProviderId);
  const [adding, setAdding] = useState(false);
  const provider = draft.providers.find((p) => p.id === selected) ?? draft.providers[0];

  const patch = (id: string, change: Partial<ProviderConfig>) =>
    setDraft((d) => ({ ...d, providers: d.providers.map((p) => (p.id === id ? { ...p, ...change } : p)) }));

  const add = (preset: ProviderPreset, override?: { baseUrl: string; models: string[] }) => {
    const id = uniqueId(preset.presetId, draft.providers.map((p) => p.id));
    const cfg = providerFromPreset(preset, id);
    if (override) {
      cfg.baseUrl = override.baseUrl;
      if (override.models[0] && !override.models.includes(cfg.model)) cfg.model = override.models[0];
    }
    setDraft((d) => ({ ...d, providers: [...d.providers, cfg] }));
    setSelected(id);
    setAdding(false);
  };

  if (adding) return <Catalog onPick={add} onCancel={() => setAdding(false)} />;

  return (
    <div style={{ display: "grid", gridTemplateColumns: "200px minmax(0, 1fr)", gap: 16 }}>
      <div>
        <button className="btn primary sm" style={{ width: "100%", justifyContent: "center", marginBottom: 8 }} onClick={() => setAdding(true)}>
          <Icon name="plus" size={13} /> Add provider
        </button>
        {draft.providers.map((p) => (
          <div key={p.id} className={`list-item ${p.id === provider?.id ? "active" : ""}`} style={{ padding: "6px 8px", borderRadius: 8 }} onClick={() => setSelected(p.id)}>
            <span className={`dot ${p.id === draft.activeProviderId ? "ok" : ""}`} />
            <div className="grow">
              <div className="title" style={{ fontSize: 12.5 }}>
                {p.label}
              </div>
              <div className="faint" style={{ fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {p.model || KIND_LABEL[p.kind]}
              </div>
            </div>
          </div>
        ))}
      </div>
      {provider && (
        <Editor
          key={provider.id}
          provider={provider}
          isActive={provider.id === draft.activeProviderId}
          canRemove={draft.providers.length > 1}
          encryptionAvailable={encryptionAvailable}
          onChange={(c) => patch(provider.id, c)}
          onActivate={() => setDraft((d) => ({ ...d, activeProviderId: provider.id }))}
          onRemove={() => {
            const next = draft.providers.find((p) => p.id !== provider.id)!.id;
            setDraft((d) => {
              const providers = d.providers.filter((p) => p.id !== provider.id);
              return { ...d, providers, activeProviderId: d.activeProviderId === provider.id ? providers[0]!.id : d.activeProviderId };
            });
            setSelected(next);
          }}
          onSecretsSaved={(saved) =>
            setDraft((d) => ({
              ...d,
              providers: d.providers.map((p) => ({ ...p, hasSecret: saved.providers.find((q) => q.id === p.id)?.hasSecret ?? p.hasSecret })),
            }))
          }
        />
      )}
    </div>
  );
}
