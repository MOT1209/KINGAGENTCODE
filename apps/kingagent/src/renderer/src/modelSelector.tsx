import { useEffect, useMemo, useRef, useState } from "react";
import {
  FREELLMAPI_FILTERS,
  PRICING_LABEL,
  filterFreeLlmModels,
  isVerifiedFree,
  routingTargets,
  type FreeLlmFilter,
  type FreeLlmModel,
  type ModelTestResult,
} from "../../shared/freellmapi";
import { errorText } from "./api";
import { Icon } from "./brand";
import { useT, type I18n } from "./i18n";

const RENDER_CAP = 300;

const STATUS_CHIP: Record<FreeLlmModel["status"], string> = { ready: "ok", needsKey: "warn", exhausted: "err", unknown: "" };
const statusLabel = (i: I18n, s: FreeLlmModel["status"]) => i.t(`models.status.${s}`);
const statusHint = (i: I18n, s: FreeLlmModel["status"]) => i.t(`models.status.${s}.hint`);
const pricingLabel = (i: I18n, p: FreeLlmModel["pricing"]) => i.tx(`models.pricing.${p}`, PRICING_LABEL[p]);

function pricingTitle(i: I18n, m: FreeLlmModel): string {
  if (!m.pricingSource) return i.t("models.noPricingEvidence");
  const when = m.pricingCheckedAt ? ` · read ${new Date(m.pricingCheckedAt).toLocaleString()}` : "";
  return `Source: ${m.pricingSource}${m.pricingLabel ? ` · “${m.pricingLabel}”` : ""}${when}. A free tier has quotas, and an upstream key on a paid plan is still billed.`;
}

function ModelRow({ m, selected, onSelect }: { m: FreeLlmModel; selected: boolean; onSelect: () => void }) {
  const i = useT();
  const { t } = i;
  return (
    <div className={`list-item ${selected ? "active" : ""}`} style={{ padding: "6px 8px", borderRadius: 6 }} onClick={onSelect} title={m.description}>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="mono" style={{ fontSize: 12.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={m.id}>
          {m.id}
        </div>
        <div className="faint" style={{ fontSize: 11 }}>
          {[m.name, m.ownedBy === "freellmapi" ? t("models.unifiedGroup") : m.ownedBy, m.contextWindow ? t("models.context", { n: Math.round(m.contextWindow / 1000) }) : undefined]
            .filter(Boolean)
            .join(" · ")}
        </div>
      </div>
      <span className={`chip ${STATUS_CHIP[m.status]}`} title={statusHint(i, m.status)}>
        {statusLabel(i, m.status)}
      </span>
      <span
        className={`chip ${m.supportsTools === false ? "warn" : ""}`}
        title={m.supportsTools === undefined ? t("models.toolsUnknownHint") : undefined}
      >
        {m.supportsTools === true ? t("common.tools") : m.supportsTools === false ? t("common.noTools") : t("common.toolsUnknown")}
      </span>
      <span className={`chip ${isVerifiedFree(m) ? "ok" : m.pricing === "paid" ? "warn" : ""}`} title={pricingTitle(i, m)}>
        {pricingLabel(i, m.pricing)}
        {/* The gateway's own label adds detail (e.g. "~6M"); skip it when it only repeats the class. */}
        {m.pricingLabel && !PRICING_LABEL[m.pricing].toLowerCase().includes(m.pricingLabel.trim().toLowerCase()) ? ` ${m.pricingLabel}` : ""}
      </span>
    </div>
  );
}

/**
 * Searchable model picker for a discovered catalog: filters by availability and verified
 * pricing, and lists routing modes separately from models.
 */
export function ModelSelector({
  models,
  value,
  onSelect,
  onRefresh,
  refreshing,
  error,
  onTest,
}: {
  models: FreeLlmModel[] | null;
  value: string;
  onSelect: (m: { id: string; model?: FreeLlmModel }) => void;
  onRefresh: () => void;
  refreshing: boolean;
  error?: string;
  /** Explicit "Test selected model": one tiny completion through the gateway. */
  onTest?: () => Promise<ModelTestResult>;
}) {
  const i18n = useT();
  const { t, tx } = i18n;
  const [query, setQuery] = useState("");
  const [test, setTest] = useState<{ busy: boolean; result?: ModelTestResult; error?: string }>({ busy: false });
  const testTicket = useRef(0);
  // A result belongs to the model it tested; drop it when the selection changes.
  useEffect(() => {
    testTicket.current++;
    setTest({ busy: false });
  }, [value]);
  const runTest = async () => {
    if (!onTest) return;
    const ticket = ++testTicket.current;
    setTest({ busy: true });
    try {
      const result = await onTest();
      if (ticket === testTicket.current) setTest({ busy: false, result });
    } catch (e) {
      if (ticket === testTicket.current) setTest({ busy: false, error: errorText(e) });
    }
  };
  const [filter, setFilter] = useState<FreeLlmFilter>("all");
  const list = useMemo(() => filterFreeLlmModels(models ?? [], filter, query), [models, filter, query]);
  const routes = useMemo(() => routingTargets(models ?? []), [models]);
  const selected = models?.find((m) => m.id === value);
  const selectedRoute = routes.find((r) => r.id === value);
  const total = (models ?? []).filter((m) => m.entry === "model").length;

  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <h3>{t("models.model")}</h3>
      <div className="faint" style={{ fontSize: 12, marginBottom: 8 }}>
        {t("models.selected")}{" "}
        {value ? (
          <>
            <span className="mono">{value}</span>
            {selectedRoute ? t("models.routingSuffix") : selected ? ` · ${statusLabel(i18n, selected.status)}` : models ? t("models.notInCatalog") : ""}
          </>
        ) : (
          t("models.none")
        )}
      </div>
      {value && onTest && (
        <div className="row" style={{ gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
          <button
            className="btn sm"
            disabled={test.busy}
            onClick={() => void runTest()}
            title={t("models.testSelectedHint")}
          >
            {test.busy ? t("common.testing") : t("models.testSelected")}
          </button>
          {test.result && (
            <span className={`chip ${test.result.ok ? "ok" : "err"}`} title={test.result.message}>
              {test.result.ok ? t("models.okIn", { s: (test.result.ms / 1000).toFixed(1) }) : t("models.failed")}
            </span>
          )}
        </div>
      )}
      {(test.error || (test.result && !test.result.ok)) && (
        <div className="notice error" style={{ marginBottom: 8, fontSize: 12 }}>
          {test.error ?? test.result!.message}
        </div>
      )}
      {test.result?.ok && (
        <div className="faint" style={{ marginBottom: 8, fontSize: 12 }}>
          {t("models.reply")} <span className="mono">{test.result.reply}</span>
        </div>
      )}
      {selected?.supportsTools === false && (
        <div className="notice warn" style={{ marginBottom: 8 }}>
          {t("models.noToolsWarn")}
        </div>
      )}

      <h4 className="faint" style={{ margin: "6px 0", fontSize: 11, letterSpacing: 0.7, textTransform: "uppercase" }}>
        {t("models.routing")}
      </h4>
      <div className="faint" style={{ fontSize: 12, marginBottom: 6 }}>
        {t("models.routingHint")}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, marginBottom: 12 }}>
        {routes.map((r) => (
          <div key={r.id} className={`list-item ${value === r.id ? "active" : ""}`} style={{ padding: "5px 8px", borderRadius: 6 }} onClick={() => onSelect({ id: r.id })} title={r.description}>
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="mono" style={{ fontSize: 12 }}>
                {r.id}
              </div>
              <div className="faint" style={{ fontSize: 11 }}>
                {r.description}
                {r.listed?.available === false ? t("models.noChain") : ""}
              </div>
            </div>
          </div>
        ))}
      </div>

      <h4 className="faint" style={{ margin: "6px 0", fontSize: 11, letterSpacing: 0.7, textTransform: "uppercase" }}>
        {t("models.models")}
      </h4>
      <div className="row" style={{ marginBottom: 8 }}>
        <input type="text" placeholder={t("models.searchFree")} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t("models.searchLabel")} style={{ minWidth: 0 }} />
        <button
          className={`btn ${filter === "free" ? "primary" : ""}`}
          onClick={() => setFilter("free")}
          title={t("models.findFreeHint")}
        >
          {t("models.findFree")}
        </button>
        <button className="btn" disabled={refreshing} onClick={onRefresh} title={t("models.fetchAgain")}>
          <Icon name="refresh" size={13} /> {refreshing ? t("common.refreshing") : t("common.refresh")}
        </button>
      </div>
      <div className="row" style={{ flexWrap: "wrap", gap: 4, marginBottom: 8 }}>
        {FREELLMAPI_FILTERS.map((f) => (
          <button key={f.id} className={`btn sm ${filter === f.id ? "primary" : ""}`} title={f.hint} onClick={() => setFilter(f.id)}>
            {tx(`models.filter.${f.id}`, f.label)}
          </button>
        ))}
      </div>

      {error && <div className="notice error" style={{ marginBottom: 8 }}>{error}</div>}
      {!models ? (
        <div className="faint">{t("models.noCatalog")}</div>
      ) : total === 0 ? (
        <div className="faint">{t("models.gatewayEmpty")}</div>
      ) : list.length === 0 ? (
        <div className="notice" style={{ fontSize: 12 }}>
          {filter === "free" ? (
            <>{t("models.noFreeGateway")}</>
          ) : filter === "paid" ? (
            <>{t("models.noPaid")}</>
          ) : query ? (
            <>{t("models.noMatch", { q: query })}</>
          ) : (
            <>{t("models.noCategory")}</>
          )}
        </div>
      ) : (
        <>
          <div style={{ maxHeight: 320, overflowY: "auto" }}>
            {list.slice(0, RENDER_CAP).map((m) => (
              <ModelRow key={m.id} m={m} selected={m.id === value} onSelect={() => onSelect({ id: m.id, model: m })} />
            ))}
          </div>
          <div className="faint" style={{ fontSize: 11, marginTop: 6 }}>
            {list.length > RENDER_CAP ? t("models.showing", { shown: RENDER_CAP, total: list.length }) : t("models.countOf", { n: list.length, total })}{" "}
            {t("models.snapshot")}
          </div>
        </>
      )}
    </div>
  );
}
