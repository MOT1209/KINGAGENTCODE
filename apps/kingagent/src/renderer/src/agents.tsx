// Agent management: the live dashboard (hierarchy, cards, timeline, controls) and the
// Agents section of Settings. All data comes from the main process (`king.agents`); this
// file only renders it and sends the user's commands.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HARD_MAX_PRIMARY, HARD_MAX_SUBAGENTS_PER_PRIMARY, HARD_MAX_TOTAL_AGENTS, EXECUTION_STRATEGIES, maxAgentsFor, type AgentDashboard, type AgentDetail, type AgentSettings, type AgentStatus, type AgentView, type RunView } from "../../shared/agents";
import type { MessageKey } from "../../shared/i18n";
import type { Settings } from "../../shared/types";
import { errorText, king } from "./api";
import { Icon } from "./brand";
import { useT } from "./i18n";

const STATUS_BADGE: Record<AgentStatus, string> = {
  idle: "badge-muted",
  planning: "badge-info",
  running: "badge-info",
  waiting: "badge-muted",
  "needs-approval": "badge-warn",
  reviewing: "badge-info",
  completed: "badge-ok",
  failed: "badge-err",
  cancelled: "badge-muted",
};

function StatusBadge({ status }: { status: AgentStatus }) {
  const { t } = useT();
  return <span className={STATUS_BADGE[status]}>{t(`agents.status.${status}` as MessageKey)}</span>;
}

/* ------------------------------------------------------------------ dashboard */

export function AgentsDashboard({
  sessionId,
  onOpenSettings,
  onShowResult,
  notify,
}: {
  sessionId: string | null;
  onOpenSettings: () => void;
  onShowResult: (title: string, text: string, isError: boolean) => void;
  notify: (text: string, error?: boolean) => void;
}) {
  const { t, tx, num, time } = useT();
  const [data, setData] = useState<AgentDashboard | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<AgentDetail | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [confirmAll, setConfirmAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selected;

  const refresh = useCallback(async () => {
    if (!sessionId) return;
    try {
      const d = await king.agents.dashboard(sessionId);
      setData(d);
      const sel = selectedRef.current;
      if (sel && d.run?.agents.some((a) => a.id === sel)) setDetail((await king.agents.detail(sessionId, sel)) ?? null);
    } catch (e) {
      notify(errorText(e), true);
    }
  }, [sessionId, notify]);

  useEffect(() => {
    setData(null);
    setSelected(null);
    setDetail(null);
    void refresh();
  }, [sessionId, refresh]);

  // Live updates: the main process says "something changed"; refresh at most a few times per second.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = king.on("agents:changed", () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        void refresh();
      }, 250);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [refresh]);

  useEffect(() => {
    if (!confirmAll) return;
    const id = setTimeout(() => setConfirmAll(false), 4000);
    return () => clearTimeout(id);
  }, [confirmAll]);

  const run = data?.run ?? null;
  const byId = useMemo(() => new Map((run?.agents ?? []).map((a) => [a.id, a])), [run]);

  const control = async (action: "pause" | "resume" | "cancel" | "cancel-all" | "retry", agentId?: string) => {
    if (!sessionId || busy) return;
    setBusy(true);
    try {
      const r = await king.agents.control(sessionId, action, agentId);
      if (!r.ok) notify(r.message, true);
      await refresh();
    } catch (e) {
      notify(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };

  const openReport = async () => {
    if (!sessionId) return;
    try {
      onShowResult(t("agents.report.title"), JSON.stringify(await king.agents.report(sessionId), null, 2), false);
    } catch (e) {
      notify(errorText(e), true);
    }
  };

  const select = async (id: string | null) => {
    setSelected(id);
    setDetail(null);
    if (id && sessionId) setDetail((await king.agents.detail(sessionId, id).catch(() => undefined)) ?? null);
  };

  if (!sessionId) return <div className="ag-empty faint">{t("agents.noSession")}</div>;
  if (!data) return <div className="ag-empty faint">{t("agents.loading")}</div>;
  if (!data.enabled && !run) {
    return (
      <div className="ag-empty">
        <p>{t("agents.disabled")}</p>
        <button className="btn" onClick={onOpenSettings}>
          <Icon name="settings" size={14} /> {t("agents.openSettings")}
        </button>
      </div>
    );
  }
  if (!run) {
    return (
      <div className="ag-empty">
        <p>{t("agents.noRun")}</p>
        <button className="btn ghost" onClick={onOpenSettings}>
          <Icon name="settings" size={14} /> {t("agents.openSettings")}
        </button>
      </div>
    );
  }

  const main = run.agents.find((a) => a.level === "main");
  const helpers = run.agents.filter((a) => a.level !== "main");
  const anyLive = helpers.some((a) => a.canCancel);
  const pct = Math.round(run.progress * 100);
  const name = (id?: string) => (id ? (byId.get(id)?.name ?? "") : "");

  const renderNode = (a: AgentView, depth: number): React.ReactNode => {
    const kids = run.agents.filter((k) => k.parentId === a.id);
    const open = !collapsed.has(a.id);
    return (
      <li key={a.id} role="treeitem" aria-expanded={kids.length ? open : undefined} aria-selected={selected === a.id}>
        <div className={`ag-node ${selected === a.id ? "sel" : ""}`} style={{ paddingInlineStart: `${depth * 16 + 4}px` }}>
          {kids.length ? (
            <button
              className="icon-btn icon-btn-xs"
              aria-label={t(open ? "agents.collapse" : "agents.expand", { name: a.name })}
              onClick={() =>
                setCollapsed((s) => {
                  const n = new Set(s);
                  if (n.has(a.id)) n.delete(a.id);
                  else n.add(a.id);
                  return n;
                })
              }
            >
              <Icon name="chevron" size={12} className={`ag-chev ${open ? "open" : ""} flip-rtl`} />
            </button>
          ) : (
            <span className="ag-chev-gap" />
          )}
          <button className="ag-node-main" onClick={() => void select(a.level === "main" ? null : a.id)}>
            <span className="ag-node-name">
              <span className={`ag-dot ag-${a.status}`} aria-hidden="true" />
              <span className="truncate" dir="auto">{a.name}</span>
            </span>
            <span className="faint ag-role truncate">{t(`agents.level.${a.level}` as MessageKey)} · {a.role}</span>
          </button>
          <StatusBadge status={a.status} />
        </div>
        {kids.length > 0 && open && (
          <ul role="group" className="ag-tree-list">
            {kids.map((k) => renderNode(k, depth + 1))}
          </ul>
        )}
      </li>
    );
  };

  return (
    <div className="ag-dash" data-ui="agents-dashboard">
      <div className="ag-head">
        <h2>{t("agents.title")}</h2>
        <span className="spacer" />
        {run.paused ? (
          <button className="btn sm" disabled={busy} onClick={() => void control("resume")}>
            <Icon name="play" size={12} /> {t("agents.resume")}
          </button>
        ) : (
          <button className="btn sm" disabled={busy || !anyLive} onClick={() => void control("pause")}>
            <Icon name="stop" size={12} /> {t("agents.pause")}
          </button>
        )}
        <button
          className="btn sm danger"
          disabled={busy || !anyLive}
          onClick={() => {
            if (!confirmAll) return setConfirmAll(true);
            setConfirmAll(false);
            void control("cancel-all");
          }}
        >
          <Icon name="close" size={12} /> {confirmAll ? t("agents.cancelAll.confirm") : t("agents.cancelAll")}
        </button>
        <button className="btn sm" onClick={() => void openReport()}>
          <Icon name="doc" size={12} /> {t("agents.report")}
        </button>
      </div>

      {run.paused && <div className="ag-banner" role="status">{t("agents.paused")}</div>}

      <Stats run={run} pct={pct} num={num} />

      <div className="ag-grid">
        <section className="ag-panel" aria-label={t("agents.tree")}>
          <h3>{t("agents.tree")}</h3>
          {main && (
            <ul role="tree" className="ag-tree-list">
              {renderNode(main, 0)}
            </ul>
          )}
        </section>

        <section className="ag-panel ag-timeline" aria-label={t("agents.timeline")}>
          <h3>{t("agents.timeline")}</h3>
          {run.events.length === 0 ? (
            <div className="faint">{t("agents.timeline.empty")}</div>
          ) : (
            <ol className="ag-events">
              {[...run.events].reverse().slice(0, 120).map((e, i) => (
                <li key={`${e.at}-${i}`}>
                  <span className="faint ag-time" dir="ltr">{time(e.at)}</span>
                  <b>{e.agentId && byId.get(e.agentId) ? `${name(e.agentId)} · ` : ""}{tx(`agents.event.${e.type}`, e.type)}</b>
                  <span className="muted truncate" dir="auto" title={e.detail}>{e.detail}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>

      <section aria-label={t("agents.cards")}>
        <h3>{t("agents.cards")}</h3>
        <div className="ag-cards">
          {helpers.map((a) => (
            <article key={a.id} className={`ag-card ${selected === a.id ? "sel" : ""}`} data-agent={a.id}>
              <header>
                <span className={`ag-dot ag-${a.status}`} aria-hidden="true" />
                <b className="truncate" dir="auto">{a.name}</b>
                <span className="spacer" />
                <StatusBadge status={a.status} />
              </header>
              <div className="faint fs-sm">{t(`agents.level.${a.level}` as MessageKey)} · {a.role}</div>
              <dl>
                <dt>{t("agents.model")}</dt>
                <dd dir="ltr">{a.model ? `${a.providerId ?? ""} / ${a.model}` : t("agents.model.none")}</dd>
                {a.task && (
                  <>
                    <dt>{t("agents.task")}</dt>
                    <dd className="ag-task" dir="auto">{a.task}</dd>
                  </>
                )}
                <dt>{t("agents.tokens")}</dt>
                <dd>{a.tokens ? t("agents.tokens.value", { input: num(a.tokens.input), output: num(a.tokens.output) }) : t("agents.tokens.unavailable")}</dd>
              </dl>
              {a.interrupted && <div className="ag-warn">{t("agents.interrupted")}</div>}
              {a.error && <div className="error-text fs-sm" dir="auto">{a.error}</div>}
              <footer>
                <button className="btn sm" aria-expanded={selected === a.id} onClick={() => void select(selected === a.id ? null : a.id)}>
                  {selected === a.id ? t("agents.hideDetails") : t("agents.details")}
                </button>
                {a.canCancel && (
                  <button className="btn sm danger" disabled={busy} onClick={() => void control("cancel", a.id)}>
                    {t("agents.cancel")}
                  </button>
                )}
                {a.canRetry && (
                  <button className="btn sm" disabled={busy} onClick={() => void control("retry", a.id)}>
                    <Icon name="refresh" size={12} /> {t("agents.retry")}
                  </button>
                )}
              </footer>
            </article>
          ))}
        </div>
      </section>

      {selected && <DetailPane view={byId.get(selected)} detail={detail} />}
    </div>
  );
}

function Stats({ run, pct, num }: { run: RunView; pct: number; num: (n: number) => string }) {
  const { t } = useT();
  return (
    <div className="ag-stats">
      <div className="ag-stat ag-stat-wide">
        <span className="faint">{t("agents.progress")}</span>
        <div className="ag-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={t("agents.progress")}>
          <i style={{ width: `${pct}%` }} />
        </div>
        <span className="fs-sm">{t("agents.progressValue", { pct })}</span>
      </div>
      <div className="ag-stat">
        <span className="faint">{t("agents.live")}</span>
        <b>{run.liveAgents} / {HARD_MAX_TOTAL_AGENTS}</b>
      </div>
      <div className="ag-stat">
        <span className="faint">{t("agents.tokens")}</span>
        <b>{run.tokens.input + run.tokens.output > 0 ? t("agents.tokens.value", { input: num(run.tokens.input), output: num(run.tokens.output) }) : t("agents.tokens.unavailable")}</b>
      </div>
      <div className="ag-stat">
        <span className="faint">{t("agents.checkpoints")}</span>
        <b>{run.checkpoints}</b>
      </div>
    </div>
  );
}

function DetailPane({ view, detail }: { view: AgentView | undefined; detail: AgentDetail | null }) {
  const { t, tx, time } = useT();
  if (!view) return null;
  const a = detail?.agent ?? view;
  return (
    <section className="ag-detail" aria-label={t("agents.details")}>
      <h3 dir="auto">{a.name}</h3>
      {!detail && <div className="faint">{t("agents.loading")}</div>}
      <dl>
        {a.dependsOn.length > 0 && (
          <>
            <dt>{t("agents.dependsOn")}</dt>
            <dd dir="auto">{a.dependsOn.join(", ")}</dd>
          </>
        )}
        <dt>{t("agents.attempts")}</dt>
        <dd>{a.attempts}</dd>
        <dt>{t("agents.files")}</dt>
        <dd className="mono" dir="ltr">{a.files.length ? a.files.join(", ") : t("agents.empty")}</dd>
        {a.branch && (
          <>
            <dt>{t("agents.branch")}</dt>
            <dd className="mono" dir="ltr">{a.branch}</dd>
          </>
        )}
        <dt>{t("agents.changed")}</dt>
        <dd className="mono" dir="ltr">{a.changedFiles.length ? a.changedFiles.join(", ") : t("agents.noChanges")}</dd>
        {a.warnings.length > 0 && (
          <>
            <dt>{t("agents.warnings")}</dt>
            <dd dir="auto">{a.warnings.join(" · ")}</dd>
          </>
        )}
      </dl>
      {a.error && <div className="error-text" dir="auto">{a.error}</div>}
      <h4>{t("agents.output")}</h4>
      <pre className="ag-pre" dir="auto">{a.summary ?? t("agents.empty")}</pre>
      {detail && (
        <>
          <h4>{t("agents.diff")}</h4>
          <pre className="ag-pre mono" dir="ltr">{detail.diff.trim() ? detail.diff : t("agents.noChanges")}</pre>
          <h4>{t("agents.logs")}</h4>
          <ol className="ag-events ag-log">
            {detail.events.map((e, i) => (
              <li key={`e${i}`}>
                <span className="faint ag-time" dir="ltr">{time(e.at)}</span>
                <b>{tx(`agents.event.${e.type}`, e.type)}</b>
                <span className="muted" dir="auto">{e.detail}</span>
              </li>
            ))}
            {detail.transcript.map((x, i) => (
              <li key={`t${i}`}>
                <span className="faint ag-time">{x.kind}</span>
                <span className="muted ag-log-text" dir="auto">{x.text}</span>
              </li>
            ))}
          </ol>
        </>
      )}
          </section>
  );
}

/* ------------------------------------------------------------------ settings section */

/** A whole-number field that only commits valid values and says why an entry is rejected. */
function NumberField({ value, min, max, onCommit, label }: { value: number; min: number; max: number; onCommit: (n: number) => void; label: string }) {
  const { t } = useT();
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const n = Number(text);
  const valid = text.trim() !== "" && Number.isInteger(n) && n >= min && n <= max;
  return (
    <div className="ag-num">
      <input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        value={text}
        aria-label={label}
        aria-invalid={!valid}
        onChange={(e) => {
          setText(e.target.value);
          const v = Number(e.target.value);
          if (e.target.value.trim() !== "" && Number.isInteger(v) && v >= min && v <= max) onCommit(v);
        }}
        onBlur={() => setText(String(value))}
      />
      {!valid && <span className="error-text fs-sm" role="alert">{t("settings.agents.invalid", { min, max })}</span>}
    </div>
  );
}

export function AgentsSettingsPane({ draft, setDraft }: { draft: Settings; setDraft: (s: Settings) => void }) {
  const { t } = useT();
  const a = draft.agents;
  const set = (patch: Partial<AgentSettings>) => setDraft({ ...draft, agents: { ...a, ...patch } });
  const toggleProvider = (id: string, on: boolean) => set({ allowedProviderIds: on ? [...new Set([...a.allowedProviderIds, id])] : a.allowedProviderIds.filter((x) => x !== id) });
  const row = (label: MessageKey, hint: string, control: React.ReactNode) => (
    <div className="setting-row">
      <div>
        <div className="setting-label">{t(label)}</div>
        <div className="faint setting-hint">{hint}</div>
      </div>
      {control}
    </div>
  );
  return (
    <>
      <label className="check setting-row ag-master">
        <div>
          <div className="setting-label">{t("settings.agents.enabled")}</div>
          <div className="faint setting-hint">{t("settings.agents.enabled.hint")}</div>
        </div>
        <input type="checkbox" checked={a.enabled} onChange={(e) => set({ enabled: e.target.checked })} aria-label={t("settings.agents.enabled")} />
      </label>

      {row("settings.agents.maxPrimary", t("settings.agents.maxPrimary.hint", { max: HARD_MAX_PRIMARY }), <NumberField value={a.maxPrimaryAgents} min={1} max={HARD_MAX_PRIMARY} onCommit={(n) => set({ maxPrimaryAgents: n })} label={t("settings.agents.maxPrimary")} />)}
      <label className="check setting-row">
        <div>
          <div className="setting-label">{t("settings.agents.subagents")}</div>
          <div className="faint setting-hint">{t("settings.agents.subagents.hint")}</div>
        </div>
        <input type="checkbox" checked={a.subagentsEnabled} onChange={(e) => set({ subagentsEnabled: e.target.checked })} aria-label={t("settings.agents.subagents")} />
      </label>
      {a.subagentsEnabled &&
        row("settings.agents.maxSub", t("settings.agents.maxSub.hint", { max: HARD_MAX_SUBAGENTS_PER_PRIMARY }), <NumberField value={a.maxSubagentsPerPrimary} min={0} max={HARD_MAX_SUBAGENTS_PER_PRIMARY} onCommit={(n) => set({ maxSubagentsPerPrimary: n })} label={t("settings.agents.maxSub")} />)}
      <p className="faint fs-sm">{t("settings.agents.total", { n: maxAgentsFor(a), max: HARD_MAX_TOTAL_AGENTS })}</p>

      {row(
        "settings.agents.mode",
        t("settings.agents.mode.hint"),
        <select value={a.executionMode} aria-label={t("settings.agents.mode")} onChange={(e) => set({ executionMode: e.target.value as AgentSettings["executionMode"] })}>
          {EXECUTION_STRATEGIES.map((m) => (
            <option key={m} value={m}>
              {t(`settings.agents.mode.${m}` as MessageKey)}
            </option>
          ))}
        </select>,
      )}
      {row("settings.agents.concurrency", t("settings.agents.concurrency.hint"), <NumberField value={a.maxConcurrentRequests} min={1} max={8} onCommit={(n) => set({ maxConcurrentRequests: n })} label={t("settings.agents.concurrency")} />)}
      {row("settings.agents.minutes", t("settings.agents.minutes.hint"), <NumberField value={a.maxTaskMinutes} min={1} max={240} onCommit={(n) => set({ maxTaskMinutes: n })} label={t("settings.agents.minutes")} />)}
      {row("settings.agents.retries", t("settings.agents.retries.hint"), <NumberField value={a.maxRetries} min={0} max={5} onCommit={(n) => set({ maxRetries: n })} label={t("settings.agents.retries")} />)}
      {row("settings.agents.context", t("settings.agents.context.hint"), <NumberField value={a.maxContextChars} min={1000} max={400_000} onCommit={(n) => set({ maxContextChars: n })} label={t("settings.agents.context")} />)}
      {row("settings.agents.budget", t("settings.agents.budget.hint"), <NumberField value={a.tokenBudget} min={0} max={1_000_000_000} onCommit={(n) => set({ tokenBudget: n })} label={t("settings.agents.budget")} />)}

      <div className="setting-row ag-providers">
        <div>
          <div className="setting-label">{t("settings.agents.providers")}</div>
          <div className="faint setting-hint">{t("settings.agents.providers.hint")}</div>
          {draft.providers.length === 0 ? (
            <div className="faint fs-sm mt-8">{t("settings.agents.providers.none")}</div>
          ) : (
            <div className="ag-provider-list">
              {draft.providers.map((p) => (
                <label key={p.id} className="check">
                  <input type="checkbox" checked={a.allowedProviderIds.includes(p.id)} onChange={(e) => toggleProvider(p.id, e.target.checked)} />
                  <span dir="auto">{p.label || p.id}</span>
                  <span className="faint mono" dir="ltr">{p.model}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      </div>
      <p className="faint fs-sm">{t("settings.agents.note")}</p>
    </>
  );
}

/* ------------------------------------------------------------------ live summary (activity panel, activity bar) */

/**
 * The multi-agent run of a session, kept up to date through `agents:changed` (at most four
 * refreshes a second). Null while there is no session or no run. Real data only: this is the
 * same `king.agents.dashboard` the dashboard uses.
 */
export function useAgentRun(sessionId: string | null): RunView | null {
  const [run, setRun] = useState<RunView | null>(null);
  useEffect(() => {
    setRun(null);
    if (!sessionId) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      king.agents
        .dashboard(sessionId)
        .then((d) => alive && setRun(d.run))
        // A failed refresh keeps the last state; the dashboard tab shows the error itself.
        .catch(() => undefined);
    };
    load();
    const off = king.on("agents:changed", () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        load();
      }, 250);
    });
    return () => {
      alive = false;
      off();
      if (timer) clearTimeout(timer);
    };
  }, [sessionId]);
  return run;
}

/** Agents that have not finished, and those among them that wait for the user. */
export function agentCounts(run: RunView | null): { live: number; waiting: number } {
  const helpers = run?.agents.filter((a) => a.level !== "main") ?? [];
  return { live: helpers.filter((a) => a.canCancel).length, waiting: helpers.filter((a) => a.status === "needs-approval").length };
}

/** Compact agent list for the right activity panel. Renders nothing until a helper agent exists. */
export function AgentsActivity({ run, onOpen }: { run: RunView | null; onOpen: () => void }) {
  const { t } = useT();
  const helpers = run?.agents.filter((a) => a.level !== "main") ?? [];
  if (!run || !helpers.length) return null;
  const pct = Math.round(run.progress * 100);
  return (
    <div className="section ag-activity">
      <div className="row">
        <h4 className="m-0">{t("agents.cards")}</h4>
        <span className="spacer" />
        <button className="btn ghost sm" onClick={onOpen}>
          {t("agents.activity.open")}
        </button>
      </div>
      {run.paused && <div className="notice warn fs-sm">{t("agents.paused")}</div>}
      <div className="ag-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={t("agents.progress")}>
        <i style={{ width: `${pct}%` }} />
      </div>
      <div className="faint fs-xs">{t("agents.progressValue", { pct })}</div>
      <ul className="ag-mini" aria-label={t("agents.cards")}>
        {helpers.map((a) => (
          <li key={a.id} className={`ag-mini-row ag-mini-${a.level}`} title={a.task}>
            <span className="minw-0">
              <span className="truncate ag-mini-name" dir="auto">
                {a.name}
              </span>
              <span className="truncate faint fs-xs ag-mini-model">{a.model ?? t("agents.model.none")}</span>
            </span>
            <StatusBadge status={a.status} />
          </li>
        ))}
      </ul>
    </div>
  );
}
