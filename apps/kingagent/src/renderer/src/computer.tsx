/** Computer Workspace (Phase 5, completed in 5.1): windows, target, screenshot, vision
 * observations, current step, history, status, errors and the always-visible Stop.
 * Approvals use the app's standard approval dialog (the same Permission Gateway as every
 * other tool). ar (RTL) / en / de through i18n; screen text is shown with dir="auto". */
import { useCallback, useEffect, useState } from "react";
import type { ComputerSnapshot } from "../../shared/computer";
import type { MessageKey } from "../../shared/i18n";
import { errorText, king } from "./api";
import { useT } from "./i18n";

const ACTIVE = new Set(["running", "awaiting_approval"]);

export function ComputerWorkspaceView(props: {
  snap: ComputerSnapshot;
  screenshot: string | null;
  busy?: boolean;
  uiError?: string | null;
  onRefresh?: () => void;
  onSelect?: (id: string) => void;
  onCapture?: () => void;
  onStop?: () => void;
  onReset?: () => void;
  /** Phase 5.3: an instant command on the selected window. */
  onInstant?: (text: string) => void;
}) {
  const { t, time } = useT();
  const k = (key: string, vars?: Record<string, string | number>) => t(key as MessageKey, vars);
  const { snap } = props;
  const usable = snap.available.inventory;
  const stopped = snap.status === "cancelled";
  const canStop = ACTIVE.has(snap.status) || snap.ownerSessionId !== null;
  const error = props.uiError ?? snap.error;
  return (
    <div className="sidepanel computer-workspace-panel" aria-label={k("computer.title")}>
      <div className="panel-head">
        {k("computer.title")}
        <span className="spacer" />
        {canStop ? (
          <button className="btn danger sm computer-stop" onClick={props.onStop} data-ui="computer-stop" title={k("computer.stopShortcut")}>
            {k("computer.stop")}
          </button>
        ) : null}
      </div>
      <div className="panel-body">
        <div className="list-item" role="status" aria-live="polite">
          <span className={`dot ${snap.status === "failed" ? "err" : ACTIVE.has(snap.status) ? "busy" : "ok"}`} />
          <div className="grow">
            <div className="title">
              {k("computer.status")}: {k(`computer.status.${snap.status}`)}
            </div>
            <div className="faint fs-xs">
              {k("computer.steps", { n: snap.steps, max: snap.maxSteps })}
              {snap.ownerSessionId ? ` · ${k("computer.owner")}` : ""}
            </div>
            {snap.status === "awaiting_approval" ? <div className="fs-xs">{k("computer.pendingApproval")}</div> : null}
            {snap.currentStep ? (
              <div className="fs-xs">
                {k("computer.currentStep")}: <span dir="auto">{snap.currentStep}</span>
              </div>
            ) : null}
          </div>
        </div>

        {!usable ? <div className="empty">{k("computer.unavailable")}</div> : null}
        {error ? (
          <div className="computer-error fs-sm" role="alert">
            {k("computer.error")}: <span dir="auto">{error}</span>
          </div>
        ) : null}
        {stopped ? (
          <button className="btn sm" onClick={props.onReset} data-ui="computer-reset">
            {k("computer.reset")}
          </button>
        ) : null}

        <div className="panel-head-sub">{k("computer.target")}</div>
        {snap.target ? (
          <div className="list-item">
            <div className="grow">
              <div className="title" dir="auto">{snap.target.title}</div>
              <div className="faint fs-xs" dir="auto">{snap.target.appName}</div>
            </div>
            <button className="btn ghost sm" disabled={props.busy || stopped} onClick={props.onCapture} data-ui="computer-capture">
              {k("computer.capture")}
            </button>
          </div>
        ) : (
          <div className="empty fs-sm">{k("computer.noTarget")}</div>
        )}

        {snap.target && !stopped ? (
          <form
            className="row computer-instant"
            onSubmit={(e) => {
              e.preventDefault();
              const input = e.currentTarget.elements.namedItem("instant") as HTMLInputElement;
              const text = input.value.trim();
              if (text) { props.onInstant?.(text); input.value = ""; }
            }}
          >
            <input
              name="instant"
              className="grow"
              dir="auto"
              maxLength={100}
              placeholder={k("computer.instantPlaceholder")}
              aria-label={k("computer.instant")}
              disabled={props.busy || canStop}
              data-ui="computer-instant"
            />
            <button className="btn ghost sm" type="submit" disabled={props.busy || canStop}>{k("computer.instantRun")}</button>
          </form>
        ) : null}

        <div className="panel-head-sub">{k("computer.screenshot")}</div>
        {props.screenshot && snap.screenshot ? (
          <figure className="computer-shot">
            <img src={props.screenshot} alt={k("computer.screenshot")} width={snap.screenshot.width} height={snap.screenshot.height} />
            <figcaption className="faint fs-xs">
              {snap.screenshot.width}×{snap.screenshot.height} · {time(new Date(snap.screenshot.capturedAt).toISOString())}
            </figcaption>
          </figure>
        ) : (
          <div className="empty fs-sm">{k("computer.noScreenshot")}</div>
        )}

        <div className="fs-xs" role="status" data-ui="computer-vision">
          {k("computer.vision")}: {k(`computer.vision.${snap.vision.state}`)}
          {snap.vision.detail ? <span className="faint" dir="auto"> ({snap.vision.detail})</span> : null}
        </div>
        {snap.observation && snap.vision.state === "completed" ? (
          <>
            <div className="panel-head-sub">{k("computer.observations")}</div>
            <div className="faint fs-xs">{k("computer.untrusted")}</div>
            <p className="fs-sm" dir="auto">
              {snap.observation.summary} ({k("computer.confidence", { n: Math.round(snap.observation.confidence * 100) })})
            </p>
            <ul className="fs-xs">
              {snap.observation.elements.map((e, i) => (
                <li key={i} dir="auto">
                  {e.role}: {e.label} ({Math.round(e.confidence * 100)}%)
                </li>
              ))}
              {snap.observation.warnings.map((w, i) => (
                <li key={`w${i}`} className="computer-warning" dir="auto">⚠ {w}</li>
              ))}
            </ul>
          </>
        ) : null}

        <div className="panel-head-sub">
          {k("computer.windows")}
          <span className="spacer" />
          <button className="btn ghost sm" disabled={!usable || props.busy || stopped} onClick={props.onRefresh} data-ui="computer-refresh">
            {k("computer.refresh")}
          </button>
        </div>
        {snap.windows.length === 0 ? <div className="empty fs-sm">{k("computer.noWindows")}</div> : null}
        {snap.windows.map((w) => (
          <div key={w.id} className={`list-item ${snap.target?.id === w.id ? "active" : ""}`}>
            <div className="grow">
              <div className="title" dir="auto">{w.title}{w.isActive ? " ●" : ""}</div>
              <div className="faint fs-xs" dir="auto">{w.appName}</div>
            </div>
            {snap.target?.id !== w.id ? (
              <button className="btn ghost sm" disabled={props.busy || stopped} onClick={() => props.onSelect?.(w.id)}>
                {k("computer.select")}
              </button>
            ) : null}
          </div>
        ))}

        <div className="panel-head-sub">{k("computer.history")}</div>
        <ul className="fs-xs computer-history">
          {[...snap.history].reverse().map((h, i) => (
            <li key={i}>
              <span className="mono">{time(new Date(h.at).toISOString())}</span> {h.action} — {h.outcome}
              {h.ms !== undefined ? <span className="faint mono"> · {h.ms} ms</span> : null}
              {h.detail ? <span className="faint" dir="auto"> ({h.detail})</span> : null}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function ComputerLoading(props: { error: string | null }) {
  const { t } = useT();
  return (
    <div className="sidepanel" aria-busy={!props.error}>
      <div className="empty" role={props.error ? "alert" : "status"}>{props.error ?? t("common.loading")}</div>
    </div>
  );
}

/** Mounted in the side bar: loads the state, follows changes, performs the user's actions. */
export function ComputerWorkspacePanel() {
  const [snap, setSnap] = useState<ComputerSnapshot | null>(null);
  const [shot, setShot] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uiError, setUiError] = useState<string | null>(null);

  useEffect(() => {
    void king.computer.state().then(setSnap, (e) => setUiError(errorText(e)));
    return king.on("computer:changed", setSnap);
  }, []);
  // A new screenshot (agent action or user capture) is fetched only when its timestamp changes.
  const shotAt = snap?.screenshot?.capturedAt;
  useEffect(() => {
    if (shotAt === undefined) return setShot(null);
    void king.computer.screenshot().then(setShot, () => setShot(null));
  }, [shotAt]);

  const act = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setUiError(null);
    try {
      await fn();
    } catch (e) {
      setUiError(errorText(e));
    } finally {
      setBusy(false);
    }
  }, []);

  if (!snap) return <ComputerLoading error={uiError} />;
  return (
    <ComputerWorkspaceView
      snap={snap}
      screenshot={shot}
      busy={busy}
      uiError={uiError}
      onRefresh={() => void act(() => king.computer.refresh().then(setSnap))}
      onSelect={(id) => void act(() => king.computer.selectTarget(id).then(setSnap))}
      onCapture={() => void act(() => king.computer.capture().then(setShot))}
      // Stop is never blocked by a busy UI.
      onStop={() => void king.computer.stop().then(setSnap, (e) => setUiError(errorText(e)))}
      onReset={() => void act(() => king.computer.reset().then(setSnap))}
      onInstant={(text) => void act(() => king.computer.instant(text).then(setSnap))}
    />
  );
}
