import { useEffect, useMemo, useRef, useState } from "react";
import {
  CATALOG_FILTERS,
  PRICING_CLASS_LABEL,
  TEST_STATUS_LABEL,
  catalogOwners,
  filterCatalog,
  findFreeModels,
  isVerifiedFreeModel,
  type CatalogFilter,
  type CatalogModel,
  type CatalogView,
  type ProviderTestResult,
} from "../../shared/modelCatalog";
import type { ProviderConfig } from "../../shared/types";
import { errorText, king } from "./api";
import { useT, type I18n } from "./i18n";
import { Icon } from "./brand";

const RENDER_CAP = 300;

function pricingChipClass(m: CatalogModel): string {
  if (isVerifiedFreeModel(m)) return "ok";
  if (m.pricing === "paid" || m.pricing === "trial") return "warn";
  return "";
}

function pricingTitle(i: I18n, m: CatalogModel): string {
  if (!m.pricingSource) return i.t("models.noPricingEvidence");
  return `Source: ${m.pricingSource}${m.priceLabel ? ` · ${m.priceLabel}` : ""}`;
}

function CatalogRow({ m, selected, onSelect }: { m: CatalogModel; selected: boolean; onSelect: () => void }) {
  const i = useT();
  const { t, tx } = i;
  const meta = [
    m.name,
    m.ownedBy,
    m.contextWindow ? t("models.context", { n: Math.round(m.contextWindow / 1000) }) : undefined,
    m.inputModalities?.some((x) => x !== "text") ? `in: ${m.inputModalities.join(", ")}` : undefined,
    m.priceLabel,
    m.status,
  ].filter(Boolean);
  return (
    <div
      className={`list-item model-row ${selected ? "active" : ""} ${m.usable ? "" : "unusable"}`}
      onClick={m.usable ? onSelect : undefined}
      title={m.usable ? m.description : m.unusableReason}
      role="option"
      aria-selected={selected}
      aria-disabled={!m.usable}
    >
      <div className="grow minw-0">
        <div className="model-id truncate" title={m.id}>
          {m.id}
        </div>
        <div className="faint truncate fs-xs">
          {m.usable ? meta.join(" · ") : t("models.notUsable", { reason: m.unusableReason ?? t("models.unsupported") })}
        </div>
      </div>
      {m.restriction && (
        <span className="badge-warn" title={m.restriction}>
          {t("models.restricted")}
        </span>
      )}
      <span className={m.supportsTools === false ? "badge-warn" : "badge-muted"} title={m.supportsTools === undefined ? t("models.toolsUnknownHint") : undefined}>
        {m.supportsTools === true ? t("common.tools") : m.supportsTools === false ? t("common.noTools") : t("common.toolsUnknown")}
      </span>
      <span className={`badge-${pricingChipClass(m) || "muted"}`} title={pricingTitle(i, m)}>
        {tx(`models.pricing.${m.pricing}`, PRICING_CLASS_LABEL[m.pricing])}
      </span>
    </div>
  );
}

/**
 * Model picker for any API provider: discovered catalog with search, owner and pricing /
 * capability filters, "Find free models", refresh, and manual entry. It never changes the
 * selection on its own; only a click (or typing an id) does.
 */
export function CatalogPicker({
  provider,
  suggestions,
  onSelect,
  autoLoad,
}: {
  provider: ProviderConfig;
  /** Preset suggestions shown before a catalog exists; they are not verified. */
  suggestions: string[];
  onSelect: (id: string, model?: CatalogModel) => void;
  /** Fetch the catalog when the editor opens and nothing is cached. */
  autoLoad: boolean;
}) {
  const { t, tx, ago } = useT();
  const [view, setView] = useState<CatalogView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [owner, setOwner] = useState("");
  const [filter, setFilter] = useState<CatalogFilter>("all");
  const [manual, setManual] = useState(provider.model);
  const ticket = useRef(0);

  useEffect(() => setManual(provider.model), [provider.model]);

  const refresh = async () => {
    const my = ++ticket.current;
    setBusy(true);
    setError(null);
    try {
      const v = await king.providers.catalog(provider);
      if (my === ticket.current) setView(v);
    } catch (e) {
      if (my === ticket.current) setError(errorText(e));
    } finally {
      if (my === ticket.current) setBusy(false);
    }
  };

  // Cached copy first; auto-refresh only if asked and nothing is cached. Answers for an
  // older provider or URL are dropped.
  useEffect(() => {
    const my = ++ticket.current;
    setView(null);
    setError(null);
    setBusy(false);
    king.providers
      .cachedCatalog(provider)
      .then((v) => {
        if (my !== ticket.current) return;
        if (v) setView(v);
        else if (autoLoad) void refresh();
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider.id, provider.baseUrl, provider.kind]);

  const models = useMemo(() => view?.models ?? [], [view]);
  const owners = useMemo(() => catalogOwners(models), [models]);
  const list = useMemo(() => filterCatalog(models, { filter, text: query, owner }), [models, filter, query, owner]);
  const freeCount = useMemo(() => findFreeModels(models).length, [models]);
  const selected = models.find((m) => m.id === provider.model);
  const commitManual = () => {
    const id = manual.trim();
    if (id !== provider.model) onSelect(id, models.find((m) => m.id === id));
  };

  return (
    <div className="card mb-12 minw-0">
      <h3>{t("models.model")}</h3>
      <label className="field mb-8">
        {t("models.idLabel")}
        <div className="row">
          <input
            type="text"
            className="mono minw-0"
            value={manual}
            placeholder={t("models.idPlaceholder")}
            onChange={(e) => setManual(e.target.value)}
            onBlur={commitManual}
            onKeyDown={(e) => e.key === "Enter" && commitManual()}
          />
          <button className="btn" disabled={busy} onClick={() => void refresh()} title={t("models.askList")}>
            {busy ? <span className="spinner" /> : <Icon name="refresh" size={13} />} {busy ? t("common.refreshing") : view ? t("common.refresh") : t("models.fetch")}
          </button>
        </div>
      </label>
      {provider.model && view && !selected && (
        <div className="notice warn mb-8 fs-sm">
          {t("models.notInCatalogWarn", { model: provider.model })}
        </div>
      )}
      {selected && !selected.usable && <div className="notice error mb-8 fs-sm">{selected.unusableReason}</div>}
      {selected?.restriction && <div className="notice warn mb-8 fs-sm">{selected.restriction}</div>}
      {selected?.supportsTools === false && (
        <div className="notice warn mb-8 fs-sm">
          {t("models.noToolsWarn")}
        </div>
      )}
      {!view && suggestions.length > 0 && (
        <div className="row faint fs-sm wrap gap-4 mb-8">
          {t("models.suggested")}
          {suggestions.map((s) => (
            <button key={s} className={`btn sm ${s === provider.model ? "primary" : ""}`} onClick={() => onSelect(s)}>
              <span className="mono">{s}</span>
            </button>
          ))}
        </div>
      )}
      {error && <div className="notice error mb-8 break-any">{error}</div>}
      {view?.refreshError && (
        <div className="notice warn mb-8 fs-sm break-any">
          {t("freellm.refreshFailed", { error: view.refreshError, when: ago(view.fetchedAt) })}
        </div>
      )}

      {busy && !view && (
        <div className="model-list mb-8" aria-busy="true" aria-label={t("common.refreshing")}>
          {[0, 1, 2, 3].map((n) => (
            <div key={n} className="skeleton model-skeleton" />
          ))}
        </div>
      )}
      {view && (
        <>
          <div className="row mb-8 wrap gap-6">
            <input
              type="text"
              placeholder={t("models.searchCatalog")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="grow-input"
              aria-label={t("models.searchLabel")}
            />
            {owners.length > 1 && (
              <select className="owner-select" value={owner} onChange={(e) => setOwner(e.target.value)} aria-label={t("models.ownerFilter")}>
                <option value="">{t("models.allOwners")}</option>
                {owners.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            )}
            <button
              className={`btn ${filter === "free" ? "primary" : ""}`}
              onClick={() => setFilter("free")}
              title={t("models.findFreeHint")}
            >
              {t("models.findFree")}
            </button>
          </div>
          <div className="row wrap gap-4 mb-8" role="group" aria-label={t("models.filters")}>
            {CATALOG_FILTERS.map((f) => (
              <button key={f.id} className={`filter-chip ${filter === f.id ? "active" : ""}`} title={f.hint} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
                {tx(`models.filter.${f.id}`, f.label)}
              </button>
            ))}
          </div>
          {list.length === 0 ? (
            <div className="notice fs-sm">
              {filter === "free" ? (
                <>
                  {t("models.noFreeCatalog")}
                  {freeCount === 0 && models.some((m) => m.pricing === "trial") ? t("models.someTrial") : ""}
                  {models.every((m) => m.pricing === "unknown") ? t("models.noPricing") : ""}
                  {t("models.neverByName")}
                </>
              ) : query ? (
                <>{t("models.noMatch", { q: query })}</>
              ) : (
                <>{t("models.noneInCategory")}</>
              )}
            </div>
          ) : (
            <>
              <div className="model-list" role="listbox" aria-label={t("models.models")}>
                {list.slice(0, RENDER_CAP).map((m) => (
                  <CatalogRow key={m.id} m={m} selected={m.id === provider.model} onSelect={() => onSelect(m.id, m)} />
                ))}
              </div>
              <div className="faint fs-xs mt-6">
                {list.length > RENDER_CAP ? t("models.showing", { shown: RENDER_CAP, total: list.length }) : t("models.countOf", { n: list.length, total: models.length })}{" "}
                {view.fromCache ? t("models.savedFrom", { when: ago(view.fetchedAt) }) : t("models.fetchedWhen", { when: ago(view.fetchedAt) })}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

/* ---------- unified provider tests ---------- */

const STATUS_CHIP: Record<ProviderTestResult["status"], string> = {
  CONNECTED: "ok",
  INVALID_API_KEY: "err",
  INVALID_ENDPOINT: "err",
  MODEL_NOT_FOUND: "err",
  RATE_LIMITED: "warn",
  SERVICE_UNAVAILABLE: "warn",
  UNSUPPORTED: "",
  UNKNOWN_ERROR: "err",
};


export function ProviderTests({ provider }: { provider: ProviderConfig }) {
  const { t, tx, ago } = useT();
  const [busy, setBusy] = useState<ProviderTestResult["kind"] | null>(null);
  const [results, setResults] = useState<Partial<Record<ProviderTestResult["kind"], ProviderTestResult>>>({});
  const ticket = useRef(0);

  // Results describe one provider / model / URL; drop them when those change.
  useEffect(() => {
    ticket.current++;
    setResults({});
    setBusy(null);
  }, [provider.id, provider.model, provider.baseUrl, provider.kind]);

  const run = async (kind: ProviderTestResult["kind"]) => {
    const my = ++ticket.current;
    setBusy(kind);
    try {
      const call = kind === "connection" ? king.providers.testConnection : kind === "model" ? king.providers.testModel : king.providers.testTools;
      const r = await call(provider);
      if (my === ticket.current) setResults((x) => ({ ...x, [kind]: r }));
    } catch (e) {
      if (my === ticket.current) setResults((x) => ({ ...x, [kind]: { kind, status: "UNKNOWN_ERROR", message: errorText(e), ms: 0, checkedAt: new Date().toISOString() } }));
    } finally {
      if (my === ticket.current) setBusy(null);
    }
  };

  return (
    <div className="card mb-12 minw-0">
      <h3>{t("tests.title")}</h3>
      <div className="row wrap gap-6">
        <button className="btn" disabled={busy !== null} onClick={() => void run("connection")} title={t("tests.connectionHint")}>
          {busy === "connection" ? t("common.testing") : t("freellm.testConnection")}
        </button>
        <button
          className="btn"
          disabled={busy !== null || !provider.model}
          onClick={() => void run("model")}
          title={t("models.testSelectedHint")}
        >
          {busy === "model" ? t("common.testing") : t("models.testSelected")}
        </button>
        <button
          className="btn"
          disabled={busy !== null || !provider.model}
          onClick={() => void run("tools")}
          title={t("tests.toolsHint")}
        >
          {busy === "tools" ? t("common.testing") : t("tests.tools")}
        </button>
      </div>
      <div className="faint fs-xs mt-6">
        {t("tests.note")}
      </div>
      {(["connection", "model", "tools"] as const).map((k) => {
        const r = results[k];
        if (!r) return null;
        const tone = STATUS_CHIP[r.status];
        return (
          <div key={k} className={`notice mt-8 fs-sm break-any ${tone === "err" ? "error" : tone === "warn" ? "warn" : ""}`} role="status">
            <span className={`chip ${tone}`}>{tx(`tests.status.${r.status}`, TEST_STATUS_LABEL[r.status])}</span>{" "}
            {r.toolSupport && <span className={`chip ${r.toolSupport === "verified" ? "ok" : r.toolSupport === "unsupported" ? "err" : "warn"}`}>{t(`tests.tools.${r.toolSupport}`)}</span>} {r.message}
            {r.details?.map((d) => (
              <div key={d} className="faint mt-4">
                {d}
              </div>
            ))}
            <div className="faint fs-xs mt-4">
              {t(`tests.kind.${k}`)} · {r.httpStatus ? `HTTP ${r.httpStatus} · ` : ""}
              {(r.ms / 1000).toFixed(1)} s · {ago(r.checkedAt)}
            </div>
          </div>
        );
      })}
    </div>
  );
}
