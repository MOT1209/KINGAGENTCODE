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
import { errorText, king } from "./api";
import { useT } from "./i18n";
import type { MessageKey } from "../../shared/i18n";
import { Icon } from "./brand";
import { ModelSelector } from "./modelSelector";
import { CatalogPicker, ProviderTests } from "./catalogPicker";
import { OPENCODE_SERVICES, serviceOfKind } from "../../shared/opencode";
import { pressable } from "./layout";

type Detected = Array<{ presetId: string; name: string; baseUrl: string; models: string[] }>;

const kindKey = (k: ProviderConfig["kind"]) => `providers.kind.${k}` as MessageKey;

const FEATURES: Array<keyof AnthropicFeatures> = ["adaptiveThinking", "effort", "promptCaching", "toolSearch", "eagerToolStreaming"];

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
  const { t, ago } = useT();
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
            ? t("freellm.tiersRows", { rows: r.rows })
            : t("freellm.tiersClassified", { classified: r.classified, total: r.catalogModels, rows: r.rows }),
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
    <div className="card mb-12">
      <h3>{t("freellm.connection")}</h3>
      <div className="row wrap gap-6">
        <button className="btn" disabled={testing} onClick={() => void test()} title={t("freellm.testConnectionHint")}>
          {testing ? t("common.testing") : t("freellm.testConnection")}
        </button>
        <button className="btn" disabled={busy.all} onClick={() => void fetchScope("all")} title={t("freellm.fetchAllHint")}>
          <Icon name="refresh" size={13} /> {busy.all ? t("common.fetching") : t("freellm.fetchAll")}
        </button>
        <button className="btn" disabled={busy.available} onClick={() => void fetchScope("available")} title={t("freellm.fetchAvailableHint")}>
          <Icon name="refresh" size={13} /> {busy.available ? t("common.fetching") : t("freellm.fetchAvailable")}
        </button>
        <button
          className="btn"
          disabled={tiers.busy}
          onClick={() => void readFreeTiers()}
          title={t("freellm.readTiersHint")}
        >
          {tiers.busy ? t("freellm.readingTiers") : t("freellm.readTiers")}
        </button>
      </div>
      {tiers.message && (
        <div className={`notice mt-10 fs-sm ${tiers.level === "error" ? "error" : ""}`}>
          {tiers.message}
        </div>
      )}
      {result && (
        <div className={`notice mt-10 ${result.level === "danger" ? "error" : result.level === "warning" ? "warn" : ""}`}>
          <span className={`chip ${LEVEL_CHIP[result.level]}`}>{t(`freellm.level.${result.level}`)}</span> {result.message}
          {result.notes.map((n) => (
            <div key={n} className="faint fs-sm mt-4">
              {n}
            </div>
          ))}
          <div className="faint fs-xs mt-4">
            {t("common.checked", { when: ago(result.checkedAt) })}
          </div>
        </div>
      )}
      {(["all", "available"] as const).map((scope) =>
        errors[scope] ? (
          <div key={scope} className="notice error mt-10">
            {scope === "all" ? t("freellm.fetchAll") : t("freellm.fetchAvailable")}: {errors[scope]}
          </div>
        ) : views[scope]?.refreshError ? (
          <div key={scope} className="notice warn mt-10">
            {t("freellm.refreshFailed", { error: views[scope]!.refreshError ?? "", when: ago(views[scope]!.fetchedAt) })}
          </div>
        ) : null,
      )}
      {counts && all && (
        <div className="row faint fs-sm mt-10 wrap">
          <span>{t("freellm.countModels", { n: counts.models })}</span>
          <span className="chip ok">{t("freellm.countReady", { n: counts.ready })}</span>
          <span className="chip warn">{t("freellm.countNeedsKey", { n: counts.needsKey })}</span>
          <span className="chip err">{t("freellm.countExhausted", { n: counts.exhausted })}</span>
          {counts.unknown > 0 && <span className="chip">{t("freellm.countUnknown", { n: counts.unknown })}</span>}
          <span>{t("freellm.countRouters", { n: counts.routers })}</span>
          <span>{t("freellm.countFree", { n: counts.verifiedFree })}</span>
          {views.available && <span>{t("freellm.countAvailable", { n: views.available.models.filter((m) => m.entry === "model").length })}</span>}
          <span>{all.fromCache ? t("freellm.savedFrom", { when: ago(all.fetchedAt) }) : t("freellm.fetched", { when: ago(all.fetchedAt) })}</span>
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
  const { t } = useT();
  const catalog = useFreeLlmCatalog(provider);
  const shown = catalog.views.all ?? catalog.views.available;

  // Auto refresh once per opened editor, only for a saved provider with a stored key.
  useEffect(() => {
    if (provider.autoRefreshModels !== false && provider.hasSecret && normalizeFreeLlmBaseUrl(provider.baseUrl).ok) void catalog.fetchScope("all");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider.id]);

  return (
    <>
      <label className="check mb-10">
        <input type="checkbox" checked={!provider.disabled} onChange={(e) => onChange({ disabled: e.target.checked ? undefined : true })} />
        {t("common.enabled")}
      </label>
      <FreeLlmApiConnectionFields provider={provider} onChange={onChange} />
      <div className="row faint fs-sm mb-10 wrap">
        <span>{t("freellm.unifiedKey", { state: provider.hasSecret ? t("freellm.keyStored") : t("freellm.keyNotStored") })}</span>
        <span className="spacer" />
        {provider.hasSecret && (
          <button className="btn sm" onClick={onDisconnect} title={t("freellm.disconnectHint")}>
            {t("freellm.disconnect")}
          </button>
        )}
        {onDelete && (
          <button className="btn sm danger" onClick={onDelete} title={t("freellm.deleteConfigHint")}>
            {t("freellm.deleteConfig")}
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
  const { t } = useT();
  const check = normalizeFreeLlmBaseUrl(provider.baseUrl);
  return (
    <>
      <label className="field">
        {t("providers.baseUrl")}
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
      <div className="row faint fs-sm mb-8 wrap">
        {t("freellm.commonSetups")}
        {FREELLMAPI_SUGGESTED_BASE_URLS.map((s) => (
          <button key={s.url} className="btn sm" title={s.url} onClick={() => onChange({ baseUrl: s.url })}>
            {s.label}
          </button>
        ))}
        <span>{t("freellm.otherPort")}</span>
      </div>
      {!check.ok && <div className="notice error mb-12">{check.error}</div>}
      {check.ok && check.url !== provider.baseUrl && (
        <div className="faint fs-sm mb-10">
          {t("freellm.usedAs", { url: check.url })}
        </div>
      )}
      {check.ok && check.warning && <div className="notice warn mb-12">{check.warning}</div>}
      <div className="grid-2">
        <label className="field">
          {t("freellm.timeout")}
          <input
            type="number"
            min={FREELLMAPI_MIN_TIMEOUT_MS / 1000}
            max={FREELLMAPI_MAX_TIMEOUT_MS / 1000}
            value={Math.round(clampTimeoutMs(provider.requestTimeoutMs) / 1000)}
            onChange={(e) => onChange({ requestTimeoutMs: clampTimeoutMs(Number(e.target.value) * 1000) })}
          />
        </label>
        <div>
          <label className="check mt-18">
            <input type="checkbox" checked={provider.autoRefreshModels !== false} onChange={(e) => onChange({ autoRefreshModels: e.target.checked })} />
            {t("freellm.autoRefresh")}
          </label>
        </div>
      </div>
    </>
  );
}

/* ---------- catalog picker ---------- */

function Catalog({ onPick, onCancel }: { onPick: (p: ProviderPreset, override?: { baseUrl: string; models: string[] }) => void; onCancel: () => void }) {
  const { t, tx } = useT();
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
      <div className="row mb-12">
        <input type="text" autoFocus placeholder={t("providers.search")} value={query} onChange={(e) => setQuery(e.target.value)} />
        <button className="btn" onClick={onCancel}>
          {t("common.back")}
        </button>
      </div>
      <div className="card mb-14">
        <div className="row">
          <Icon name="search" size={15} />
          <b>{t("providers.local")}</b>
          <span className="faint fs-sm">
            {t("providers.localHint")}
          </span>
          <span className="spacer" />
          <button className="btn sm" disabled={detecting} onClick={() => void detect()}>
            {detecting ? t("providers.scanning") : t("providers.detect")}
          </button>
        </div>
        {detected && (
          <div className="mt-8">
            {detected.length === 0 && <div className="faint">{t("providers.noLocal")}</div>}
            {detected.map((d) => (
              <div key={d.baseUrl} className="list-item pv-detected" {...pressable(() => onPick(findPreset(d.presetId)!, { baseUrl: d.baseUrl, models: d.models }))}>
                <span className="dot ok" />
                <div className="grow">
                  <div className="title">{d.name}</div>
                  <div className="faint mono fs-xs">
                    {d.baseUrl} · {t("providers.modelsCount", { n: d.models.length })}
                  </div>
                </div>
                <Icon name="plus" size={14} />
              </div>
            ))}
          </div>
        )}
      </div>
      {groups.map(([cat, presets]) => (
        <div key={cat} className="mb-14">
          <h4 className="section-label">
            {tx(`providers.category.${cat}`, CATEGORY_LABELS[cat])}
          </h4>
          <div className="pv-presets">
            {presets.map((p) => (
              <button key={p.presetId} className="pv-preset" onClick={() => onPick(p)}>
                <div>
                  <div className="fw-600">
                    {p.name} {p.terms && <span className="chip warn">{t("providers.terms")}</span>}
                  </div>
                  <div className="faint fs-xs">
                    {t(kindKey(p.kind))}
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
  onKeyDraft,
}: {
  /** A typed, not yet stored key, so the dialog's Save can store it too. */
  onKeyDraft: (k: { id: string; value: string } | null) => void;
  provider: ProviderConfig;
  isActive: boolean;
  canRemove: boolean;
  encryptionAvailable: boolean;
  onChange: (patch: Partial<ProviderConfig>) => void;
  onActivate: () => void;
  onRemove: () => void;
  onSecretsSaved: (saved: Settings) => void;
}) {
  const { t, tx } = useT();
  const preset = findPreset(provider.presetId);
  const [keyInput, setKeyInput] = useState("");
  // Switching provider unmounts this editor and drops the typed key; drop the pending one too.
  useEffect(() => () => onKeyDraft(null), [onKeyDraft]);
  const [showKey, setShowKey] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [headersText, setHeadersText] = useState(headersToText(provider.headers));
  const [bodyText, setBodyText] = useState(provider.extraBody ? JSON.stringify(provider.extraBody, null, 2) : "");
  const [bodyError, setBodyError] = useState<string | null>(null);
  const missing = unfilledPlaceholders(provider.baseUrl);
  const isFreeLlm = provider.kind === "freellmapi";
  const openCode = serviceOfKind(provider.kind);
  /** Providers that use KingAgent's unified catalog picker and tests. */
  const isApi = provider.kind === "anthropic" || provider.kind === "openai-compatible" || openCode !== null;
  const usesKey = isApi || isFreeLlm;
  const features = provider.anthropicFeatures ?? (provider.baseUrl ? ANTHROPIC_COMPAT : ANTHROPIC_FULL);

  const storeKey = async (value: string | null) => {
    setError(null);
    try {
      onSecretsSaved(await king.settings.setSecret(provider.id, value));
      setKeyInput("");
      onKeyDraft(null);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div>
      <div className="row mb-10">
        <input type="text" dir="auto" value={provider.label} onChange={(e) => onChange({ label: e.target.value })} className="fw-600" />
        {isActive ? (
          <span className="chip gold">{t("providers.active")}</span>
        ) : (
          <button className="btn sm" disabled={provider.disabled} title={provider.disabled ? t("providers.enableFirst") : undefined} onClick={onActivate}>
            {t("providers.use")}
          </button>
        )}
        {provider.disabled && <span className="chip warn">{t("common.disabled")}</span>}
        {canRemove && (
          <button className="icon-btn" title={t("providers.removeProvider")} onClick={onRemove}>
            <Icon name="trash" size={15} />
          </button>
        )}
      </div>
      <div className="row faint fs-sm mb-10 wrap">
        <span className="chip">{t(kindKey(provider.kind))}</span>
        {preset && <span>{tx(`providers.category.${preset.category}`, CATEGORY_LABELS[preset.category])}</span>}
        {preset?.docsUrl && (
          <a className="link" onClick={() => openLink(preset.docsUrl)}>
            {t("common.docs")}
          </a>
        )}
        {preset?.keyUrl && (
          <a className="link" onClick={() => openLink(preset.keyUrl)}>
            {t("providers.getKey")}
          </a>
        )}
      </div>
      {preset?.terms && (
        <div className="notice warn mb-10">
          <b>{t("providers.termsLabel")}</b> <span dir="ltr">{preset.terms}</span>
        </div>
      )}
      {preset?.notes && (
        <div className="notice mb-12" dir="ltr">
          {preset.notes}
        </div>
      )}

      {isFreeLlm && <FreeLlmApiSection provider={provider} onChange={onChange} onDisconnect={() => void storeKey(null)} onDelete={canRemove ? onRemove : undefined} />}

      {(provider.kind === "anthropic" || provider.kind === "openai-compatible" || openCode !== null || provider.kind === "claude-cli" || provider.kind === "acp-agent") && (
        <section className="pv-section">
          <h4 className="pv-title">{t("providers.section.connection")}</h4>
          {(provider.kind === "anthropic" || provider.kind === "openai-compatible") && (
            <>
              <label className="field">
                {provider.kind === "anthropic" ? t("providers.baseUrlAnthropic") : t("providers.baseUrl")}
                <input type="text" className="mono" value={provider.baseUrl ?? ""} onChange={(e) => onChange({ baseUrl: e.target.value.trim() || undefined })} />
              </label>
              {missing.length > 0 && (
                <div className="notice warn mb-12">
                  {t("providers.replacePlaceholders", { names: missing.map((m) => `{${m}}`).join(", ") })}
                </div>
              )}
              <div className="grid-2">
                <label className="field">
                  {t("providers.authHeader")}
                  <select value={provider.authStyle ?? (provider.kind === "anthropic" ? "x-api-key" : "bearer")} onChange={(e) => onChange({ authStyle: e.target.value as AuthStyle })}>
                    <option value="bearer">Authorization: Bearer</option>
                    <option value="x-api-key">x-api-key</option>
                    <option value="api-key">api-key (Azure)</option>
                    {provider.kind === "openai-compatible" && <option value="none">none</option>}
                  </select>
                </label>
                {provider.kind === "openai-compatible" ? (
                  <label className="field">
                    {t("providers.api")}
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

          {openCode && (
            <div className="faint fs-sm mb-10 break-any">
              {t("providers.endpoint", { root: OPENCODE_SERVICES[openCode].root })}
            </div>
          )}

          {provider.kind === "claude-cli" && (
            <div className="grid-2">
              <label className="field">
                {t("providers.cliPath")}
                <input type="text" className="mono" value={provider.cliPath ?? "claude"} onChange={(e) => onChange({ cliPath: e.target.value })} />
              </label>
              <label className="field">
                {t("providers.cliMode")}
                <select value={provider.cliPermissionMode ?? "default"} onChange={(e) => onChange({ cliPermissionMode: e.target.value as ProviderConfig["cliPermissionMode"] })}>
                  <option value="default">{t("providers.cliMode.default")}</option>
                  <option value="acceptEdits">{t("providers.cliMode.acceptEdits")}</option>
                  <option value="plan">{t("providers.cliMode.plan")}</option>
                </select>
              </label>
            </div>
          )}

          {provider.kind === "acp-agent" && (
            <>
              <div className="grid-2">
                <label className="field">
                  {t("providers.command")}
                  <input type="text" className="mono" value={provider.command ?? ""} onChange={(e) => onChange({ command: e.target.value })} />
                </label>
                <label className="field">
                  {t("providers.args")}
                  <textarea className="mono" rows={2} value={(provider.args ?? []).join("\n")} onChange={(e) => onChange({ args: e.target.value.split("\n").filter((a) => a !== "") })} />
                </label>
              </div>
              <div className="notice mb-12">
                {t("providers.acpNote")}
                {preset?.install && (
                  <>
                    <br />
                    {t("providers.install")} <span className="mono">{preset.install}</span>
                  </>
                )}
                {preset?.login && (
                  <>
                    <br />
                    {t("providers.signIn")} <span className="mono">{preset.login}</span>
                  </>
                )}
              </div>
            </>
          )}
        </section>
      )}
      {usesKey && (
        <div className="card mb-12 pv-key">
          <h3>{t("providers.apiKey")}</h3>
          <div className="faint fs-sm mb-8">
            {provider.hasSecret ? t("providers.keyStored") : t("providers.noKey")}{" "}
            {provider.presetId === "anthropic" && !provider.hasSecret && t("providers.anthropicEnv")}
            {preset?.needsKey === false && !provider.hasSecret && t("providers.noKeyNeeded")}
          </div>
          {!encryptionAvailable && <div className="notice error">{t("providers.noEncryption")}</div>}
          <div className="row">
            <input
              type={showKey ? "text" : "password"}
              dir="ltr"
              placeholder={isFreeLlm ? t("providers.pasteUnified") : t("providers.pasteKey")}
              value={keyInput}
              onChange={(e) => {
                setKeyInput(e.target.value);
                onKeyDraft(e.target.value ? { id: provider.id, value: e.target.value } : null);
              }}
              autoComplete="off"
              spellCheck={false}
            />
            <button className="btn sm" disabled={!keyInput} onClick={() => setShowKey((v) => !v)} title={t("providers.showKeyHint")}>
              {showKey ? t("common.hide") : t("common.show")}
            </button>
            <button className="btn" disabled={!keyInput || !encryptionAvailable} onClick={() => void storeKey(keyInput)}>
              {t("providers.saveKey")}
            </button>
            {provider.hasSecret && (
              <button className="btn danger" onClick={() => void storeKey(null)}>
                {t("common.remove")}
              </button>
            )}
          </div>
          <div className="faint fs-xs mt-6">
            {t("providers.saveFirst")}
          </div>
        </div>
      )}
      {isApi && (
        <>
          <ProviderTests provider={provider} />
          <CatalogPicker
            provider={provider}
            suggestions={preset?.models ?? []}
            autoLoad={openCode !== null}
            onSelect={(id, model) => onChange({ model: id, ...(model?.contextWindow ? { contextLimit: model.contextWindow } : {}) })}
          />
        </>
      )}

      {provider.kind === "claude-cli" && (
        <label className="field">
          {t("providers.model")}
          <input type="text" className="mono" value={provider.model} placeholder={t("providers.cliDefault")} onChange={(e) => onChange({ model: e.target.value.trim() })} />
        </label>
      )}

      {(usesKey || provider.kind === "anthropic") && (
        <section className="pv-section">
          <h4 className="pv-title">{t("providers.section.limits")}</h4>
          {usesKey && (
            <div className="grid-2">
              <label className="field">
                {t("providers.maxTokens")}
                <input type="number" min={256} value={provider.maxTokens} onChange={(e) => onChange({ maxTokens: Number(e.target.value) || 0 })} />
              </label>
              <label className="field">
                {t("providers.contextLimit")}
                <input type="number" min={1000} value={provider.contextLimit} onChange={(e) => onChange({ contextLimit: Number(e.target.value) || 0 })} />
              </label>
            </div>
          )}

          {provider.kind === "anthropic" && (
            <>
              <div className="faint fs-sm mb-6">
                {t("providers.features")}
              </div>
              <div className="grid-2 mb-10">
                {FEATURES.map((key) => (
                  <label key={key} className="check mb-4">
                    <input type="checkbox" checked={features[key]} onChange={(e) => onChange({ anthropicFeatures: { ...features, [key]: e.target.checked } })} />
                    {t(`providers.feature.${key}`)}
                  </label>
                ))}
              </div>
              {features.effort && (
                <label className="field">
                  {t("providers.effort")}
                  <select value={provider.effort ?? ""} onChange={(e) => onChange({ effort: (e.target.value || undefined) as ProviderConfig["effort"] })}>
                    <option value="">{t("providers.effortDefault")}</option>
                    <option value="low">low</option>
                    <option value="medium">medium</option>
                    <option value="high">high</option>
                    <option value="xhigh">xhigh</option>
                    <option value="max">max</option>
                  </select>
                </label>
              )}
              {!provider.baseUrl && (
                <label className="check mb-12">
                  <input type="checkbox" checked={provider.refusalFallback ?? false} onChange={(e) => onChange({ refusalFallback: e.target.checked })} />
                  {t("providers.refusalFallback")}
                </label>
              )}
            </>
          )}
        </section>
      )}
      {usesKey && !openCode && (
        <details className="mb-12 pv-section">
          <summary className="pv-advanced">
            {provider.kind === "openai-compatible" ? t("providers.advancedBody") : t("providers.advanced")}
          </summary>
          <label className="field mt-8">
            {t("providers.extraHeaders")}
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
              {t("providers.extraBody")}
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
                    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(t("providers.mustBeObject"));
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

      {error && (
        <div className="notice error mt-10">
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
  onKeyDraft,
}: {
  draft: Settings;
  setDraft: (fn: (d: Settings) => Settings) => void;
  encryptionAvailable: boolean;
  onKeyDraft: (k: { id: string; value: string } | null) => void;
}) {
  const { t } = useT();
  const [selected, setSelected] = useState(draft.activeProviderId);
  const [adding, setAdding] = useState(false);
  const [filter, setFilter] = useState("");
  const provider = draft.providers.find((p) => p.id === selected) ?? draft.providers[0];
  const f = filter.trim().toLowerCase();
  const listed = f ? draft.providers.filter((p) => `${p.label} ${p.model} ${p.kind}`.toLowerCase().includes(f)) : draft.providers;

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
    <div className="pv-layout">
      <div className="pv-list">
        <button className="btn primary sm block mb-8" onClick={() => setAdding(true)}>
          <Icon name="plus" size={13} /> {t("providers.add")}
        </button>
        {draft.providers.length > 8 && (
          <input type="search" className="mb-8" placeholder={t("providers.filter")} aria-label={t("providers.filter")} value={filter} onChange={(e) => setFilter(e.target.value)} />
        )}
        <div role="listbox" aria-label={t("settings.tab.providers")}>
          {listed.map((p) => {
            const keyed = p.kind !== "claude-cli" && p.kind !== "acp-agent" && p.kind !== "anthropic";
            const needsKey = keyed && !p.hasSecret && findPreset(p.presetId)?.needsKey !== false;
            return (
              <div
                key={p.id}
                role="option"
                aria-selected={p.id === provider?.id}
                tabIndex={0}
                className={`pv-row ${p.id === provider?.id ? "active" : ""} ${p.disabled ? "disabled" : ""}`}
                onClick={() => setSelected(p.id)}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setSelected(p.id))}
                title={`${p.label}${p.model ? ` · ${p.model}` : ""}`}
              >
                <span className={`dot ${p.id === draft.activeProviderId ? "ok" : ""}`} />
                <div className="grow minw-0">
                  <div className="pv-row-title truncate" dir="auto">
                    {p.label}
                  </div>
                  <div className="pv-row-model truncate" dir="ltr">
                    {p.model || t(kindKey(p.kind))}
                  </div>
                </div>
                {p.disabled ? (
                  <span className="badge-muted">{t("common.disabled")}</span>
                ) : p.id === draft.activeProviderId ? (
                  <span className="badge-ok">{t("providers.active")}</span>
                ) : needsKey ? (
                  <span className="badge-warn">{t("providers.noKeyShort")}</span>
                ) : null}
              </div>
            );
          })}
          {listed.length === 0 && <div className="faint fs-sm empty">{t("providers.noMatch")}</div>}
        </div>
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
          onKeyDraft={onKeyDraft}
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
