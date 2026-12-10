/**
 * Model picker under the message box: first the providers, then the chosen provider's models
 * (from its catalog). Providers without a model list (FreeLLMAPI routes by itself, Claude Code
 * CLI, ACP agents) are chosen directly. Anthropic shows the effort levels too.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { CatalogModel } from "../../shared/modelCatalog";
import type { Effort, ProviderConfig } from "../../shared/types";
import { errorText, king } from "./api";
import { Icon } from "./brand";
import { useDismiss } from "./layout";
import { useT } from "./i18n";
import { EFFORTS, FREELLM_ROUTER, contextLabel, hasEffort, hasModelList, isChatModel, shortModel } from "./modelPickerLogic";

export interface ModelPickerProps {
  providers: ProviderConfig[];
  activeProviderId: string;
  running: boolean;
  openSignal?: number;
  onPickProvider: (id: string) => void;
  onPickModel: (providerId: string, model: string) => void;
  onPickEffort: (providerId: string, effort: Effort | undefined) => void;
  onManage: () => void;
}

export function ModelPicker(p: ModelPickerProps) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<string | null>(null); // provider whose models are shown
  const [models, setModels] = useState<CatalogModel[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useDismiss(box, open, () => setOpen(false));
  useEffect(() => {
    if (p.openSignal) setOpen(true);
  }, [p.openSignal]);
  useEffect(() => {
    if (!open) {
      setView(null);
      setQuery("");
    }
  }, [open]);

  const active = p.providers.find((x) => x.id === p.activeProviderId);
  const shown = view ? p.providers.find((x) => x.id === view) : undefined;

  const load = async (cfg: ProviderConfig, refresh: boolean) => {
    setError(null);
    setLoading(true);
    try {
      const cached = refresh ? null : await king.providers.cachedCatalog(cfg);
      const v = cached ?? (await king.providers.catalog(cfg));
      setModels(v.models.filter(isChatModel));
      if (v.refreshError) setError(v.refreshError);
    } catch (e) {
      setError(errorText(e));
      setModels([]);
    } finally {
      setLoading(false);
    }
  };

  const chooseProvider = (cfg: ProviderConfig) => {
    if (hasModelList(cfg)) {
      setView(cfg.id);
      setModels(null);
      setQuery("");
      void load(cfg, false);
      return;
    }
    setOpen(false);
    // FreeLLMAPI without a model routes by itself.
    if (cfg.kind === "freellmapi" && !cfg.model) p.onPickModel(cfg.id, FREELLM_ROUTER);
    else if (cfg.id !== p.activeProviderId) p.onPickProvider(cfg.id);
  };

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = models ?? [];
    const hit = q ? all.filter((m) => m.id.toLowerCase().includes(q) || (m.name ?? "").toLowerCase().includes(q)) : all;
    return hit.slice(0, 300);
  }, [models, query]);

  const effort = active && hasEffort(active) ? active.effort : undefined;
  const label = !active
    ? t("status.noProvider")
    : active.kind === "freellmapi" && (!active.model || active.model === FREELLM_ROUTER)
      ? active.label
      : active.model
        ? shortModel(active.model)
        : active.label;

  return (
    <div className="picker model-picker" ref={box}>
      <button
        className="bar-btn"
        data-ui="model-picker"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={p.running ? t("chat.model.busy") : `${active?.label ?? ""} · ${active?.model ?? ""}`}
        disabled={p.running}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="truncate" dir="ltr">
          {label}
        </span>
        {effort && <span className="faint">{t(`chat.effort.${effort}`)}</span>}
        <Icon name="chevron-down" size={12} />
      </button>
      {open && (
        <div className="popover picker-menu model-menu" role="dialog" aria-label={t("chat.model.label")}>
          {!shown ? (
            <>
              <div className="menu-title faint">{t("chat.model.providers")}</div>
              {p.providers.map((x) => {
                const disabled = Boolean(x.disabled) && x.id !== p.activeProviderId;
                const list = hasModelList(x);
                return (
                  <button
                    key={x.id}
                    className={`picker-item ${x.id === p.activeProviderId ? "active" : ""}`}
                    disabled={disabled}
                    onClick={() => chooseProvider(x)}
                    data-ui={`provider-${x.id}`}
                  >
                    <span className={`dot ${x.id === p.activeProviderId ? "ok" : ""}`} />
                    <span className="grow minw-0">
                      <span className="picker-item-label truncate" dir="auto">
                        {x.label} {x.disabled && <span className="faint">{t("topbar.providerDisabled")}</span>}
                      </span>
                      {x.kind === "freellmapi" && (!x.model || x.model === FREELLM_ROUTER) ? (
                        <span className="picker-item-model truncate" dir="auto">
                          {t("chat.model.auto")}
                        </span>
                      ) : (
                        <span className="picker-item-model truncate mono" dir="ltr">
                          {x.model || t("chat.model.none")}
                        </span>
                      )}
                    </span>
                    {list ? <Icon name="chevron" size={13} className="flip-rtl" /> : x.id === p.activeProviderId ? <Icon name="check" size={14} /> : null}
                  </button>
                );
              })}
              <div className="popover-sep" />
              <button
                className="picker-item"
                onClick={() => {
                  setOpen(false);
                  p.onManage();
                }}
              >
                <Icon name="settings" size={14} />
                <span className="grow">{t("chat.model.manage")}</span>
              </button>
            </>
          ) : (
            <>
              <div className="row model-menu-head">
                <button className="icon-btn" onClick={() => setView(null)} aria-label={t("common.back")}>
                  <Icon name="chevron" size={14} className="rot180 flip-rtl" />
                </button>
                <b className="grow truncate" dir="auto">
                  {shown.label}
                </b>
                <button className="icon-btn" onClick={() => void load(shown, true)} title={t("common.refresh")} disabled={loading}>
                  {loading ? <span className="spinner" /> : <Icon name="refresh" size={13} />}
                </button>
              </div>
              <input className="model-search" dir="auto" autoFocus placeholder={t("chat.model.search")} value={query} onChange={(e) => setQuery(e.target.value)} />
              {hasEffort(shown) && (
                <div className="effort-row" role="group" aria-label={t("providers.effort")}>
                  <span className="faint fs-sm">{t("providers.effort")}</span>
                  {[undefined, ...EFFORTS].map((e) => (
                    <button
                      key={e ?? "default"}
                      className={`chip effort-chip ${shown.effort === e ? "active" : ""}`}
                      aria-pressed={shown.effort === e}
                      onClick={() => p.onPickEffort(shown.id, e)}
                    >
                      {e ? t(`chat.effort.${e}`) : t("providers.effortDefault")}
                    </button>
                  ))}
                </div>
              )}
              <div className="model-list" role="listbox" aria-label={t("chat.model.models")}>
                {error && <div className="notice warn fs-sm">{error}</div>}
                {models === null && <div className="faint fs-sm pad-8">{t("common.loading")}</div>}
                {models !== null && list.length === 0 && <div className="faint fs-sm pad-8">{t("chat.model.noModels")}</div>}
                {list.map((m) => {
                  const current = shown.id === p.activeProviderId && shown.model === m.id;
                  return (
                    <button
                      key={m.id}
                      role="option"
                      aria-selected={current}
                      className={`picker-item ${current ? "active" : ""}`}
                      onClick={() => {
                        setOpen(false);
                        p.onPickModel(shown.id, m.id);
                      }}
                    >
                      <span className="grow minw-0">
                        <span className="picker-item-label truncate" dir="ltr">
                          {m.name || m.id}
                        </span>
                        {m.name && m.name !== m.id && (
                          <span className="picker-item-model truncate mono" dir="ltr">
                            {m.id}
                          </span>
                        )}
                      </span>
                      {m.contextWindow ? <span className="chip faint">{contextLabel(m.contextWindow)}</span> : null}
                      {current && <Icon name="check" size={14} />}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** How full the context window is, as a small ring (like the reference design). */
export function ContextRing({ used, limit }: { used: number; limit: number }) {
  const { t } = useT();
  const ratio = limit > 0 ? Math.min(1, used / limit) : 0;
  const r = 7;
  const c = 2 * Math.PI * r;
  const tone = ratio > 0.85 ? "err" : ratio > 0.6 ? "warn" : "ok";
  const label = t("chat.context", { used: used.toLocaleString(), limit: limit.toLocaleString(), pct: Math.round(ratio * 100) });
  return (
    <span className={`context-ring ${tone}`} title={label} aria-label={label} role="img">
      <svg width="18" height="18" viewBox="0 0 18 18">
        <circle cx="9" cy="9" r={r} className="ring-bg" />
        <circle cx="9" cy="9" r={r} className="ring-fg" strokeDasharray={`${c * ratio} ${c}`} transform="rotate(-90 9 9)" />
      </svg>
    </span>
  );
}
