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

const RENDER_CAP = 300;

const STATUS: Record<FreeLlmModel["status"], { chip: string; label: string; title: string }> = {
  ready: { chip: "ok", label: "Ready", title: "A key can serve this model right now." },
  needsKey: { chip: "warn", label: "Needs key", title: "Disabled, or no upstream key for it in the FreeLLMAPI dashboard." },
  exhausted: { chip: "err", label: "Exhausted", title: "Every matching key is rate-limited or out of quota right now; this clears on its own." },
  unknown: { chip: "", label: "Unknown", title: "The gateway did not report a status." },
};

function pricingTitle(m: FreeLlmModel): string {
  if (!m.pricingSource) return "No pricing evidence: /v1/models reports none. KingAgent never guesses from names.";
  const when = m.pricingCheckedAt ? ` · read ${new Date(m.pricingCheckedAt).toLocaleString()}` : "";
  return `Source: ${m.pricingSource}${m.pricingLabel ? ` · “${m.pricingLabel}”` : ""}${when}. A free tier has quotas, and an upstream key on a paid plan is still billed.`;
}

function ModelRow({ m, selected, onSelect }: { m: FreeLlmModel; selected: boolean; onSelect: () => void }) {
  const s = STATUS[m.status];
  return (
    <div className={`list-item ${selected ? "active" : ""}`} style={{ padding: "6px 8px", borderRadius: 6 }} onClick={onSelect} title={m.description}>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="mono" style={{ fontSize: 12.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={m.id}>
          {m.id}
        </div>
        <div className="faint" style={{ fontSize: 11 }}>
          {[m.name, m.ownedBy === "freellmapi" ? "unified group (several providers)" : m.ownedBy, m.contextWindow ? `${Math.round(m.contextWindow / 1000)}k context` : undefined].filter(Boolean).join(" · ")}
        </div>
      </div>
      <span className={`chip ${s.chip}`} title={s.title}>
        {s.label}
      </span>
      <span
        className={`chip ${m.supportsTools === false ? "warn" : ""}`}
        title={m.supportsTools === undefined ? "The gateway did not say whether this model supports tool calls." : undefined}
      >
        {m.supportsTools === true ? "tools" : m.supportsTools === false ? "no tools" : "tools ?"}
      </span>
      <span className={`chip ${isVerifiedFree(m) ? "ok" : m.pricing === "paid" ? "warn" : ""}`} title={pricingTitle(m)}>
        {PRICING_LABEL[m.pricing]}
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
      <h3>Model</h3>
      <div className="faint" style={{ fontSize: 12, marginBottom: 8 }}>
        Selected:{" "}
        {value ? (
          <>
            <span className="mono">{value}</span>
            {selectedRoute ? " (routing mode)" : selected ? ` · ${STATUS[selected.status].label}` : models ? " (not in the current catalog)" : ""}
          </>
        ) : (
          "none — pick a model or a routing mode"
        )}
      </div>
      {value && onTest && (
        <div className="row" style={{ gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
          <button
            className="btn sm"
            disabled={test.busy}
            onClick={() => void runTest()}
            title="Sends one tiny request (at most 16 output tokens, no tools) to this model through FreeLLMAPI. It may use a little of your quota."
          >
            {test.busy ? "Testing…" : "Test selected model"}
          </button>
          {test.result && (
            <span className={`chip ${test.result.ok ? "ok" : "err"}`} title={test.result.message}>
              {test.result.ok ? `OK in ${(test.result.ms / 1000).toFixed(1)} s` : "Failed"}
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
          Reply: <span className="mono">{test.result.reply}</span>
        </div>
      )}
      {selected?.supportsTools === false && (
        <div className="notice warn" style={{ marginBottom: 8 }}>
          This model does not support tool calls. KingAgent's agent needs tools to read and edit files, so turns with it will fail. Pick a model marked “tools” or a routing mode.
        </div>
      )}

      <h4 className="faint" style={{ margin: "6px 0", fontSize: 11, letterSpacing: 0.7, textTransform: "uppercase" }}>
        Routing mode
      </h4>
      <div className="faint" style={{ fontSize: 12, marginBottom: 6 }}>
        The gateway picks a model per request. Routing modes are not models and are never marked free.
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
                {r.listed?.available === false ? " — no usable model in this chain" : ""}
              </div>
            </div>
          </div>
        ))}
      </div>

      <h4 className="faint" style={{ margin: "6px 0", fontSize: 11, letterSpacing: 0.7, textTransform: "uppercase" }}>
        Models
      </h4>
      <div className="row" style={{ marginBottom: 8 }}>
        <input type="text" placeholder="Search by id, name or provider" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search models" style={{ minWidth: 0 }} />
        <button
          className={`btn ${filter === "free" ? "primary" : ""}`}
          onClick={() => setFilter("free")}
          title="Only models with verified zero pricing or a verified free tier (FreeLLMAPI's own catalog). Unknown pricing is never treated as free."
        >
          Find free models
        </button>
        <button className="btn" disabled={refreshing} onClick={onRefresh} title="Fetch the catalog again">
          <Icon name="refresh" size={13} /> {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      <div className="row" style={{ flexWrap: "wrap", gap: 4, marginBottom: 8 }}>
        {FREELLMAPI_FILTERS.map((f) => (
          <button key={f.id} className={`btn sm ${filter === f.id ? "primary" : ""}`} title={f.hint} onClick={() => setFilter(f.id)}>
            {f.label}
          </button>
        ))}
      </div>

      {error && <div className="notice error" style={{ marginBottom: 8 }}>{error}</div>}
      {!models ? (
        <div className="faint">No catalog yet. Save the key, then Test connection or Refresh.</div>
      ) : total === 0 ? (
        <div className="faint">The gateway lists no models. Add upstream provider keys in the FreeLLMAPI dashboard.</div>
      ) : list.length === 0 ? (
        <div className="notice" style={{ fontSize: 12 }}>
          {filter === "free" ? (
            <>
              No model is verified as free. FreeLLMAPI's <span className="mono">/v1/models</span> reports no pricing, and KingAgent never
              guesses from model names. With the FreeLLMAPI desktop app, use <b>Read free tiers</b> above to classify models from
              FreeLLMAPI's own catalog. Free tiers still have quotas, and they change over time.
            </>
          ) : filter === "paid" ? (
            <>No model has pricing reported as paid. The gateway reports per-token pricing for none of them.</>
          ) : query ? (
            <>No model matches “{query}” with this filter.</>
          ) : (
            <>No model in this category right now.</>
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
            {list.length > RENDER_CAP ? `Showing ${RENDER_CAP} of ${list.length} — refine the search.` : `${list.length} of ${total} models.`} Status is a snapshot from the last
            refresh, not live.
          </div>
        </>
      )}
    </div>
  );
}
