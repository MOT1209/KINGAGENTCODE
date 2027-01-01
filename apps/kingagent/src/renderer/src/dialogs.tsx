import { useEffect, useRef, useState } from "react";
import type { UpdateStatus } from "../../shared/update";
import { UpdateSection } from "./updates";
import type { ApprovalRequest, AppInfo } from "../../shared/types";
import { king } from "./api";
import { useT } from "./i18n";
import { BRAND, Icon, LogoMark, Wordmark } from "./brand";
import { DiffView } from "./views";
import { useFocusTrap } from "./layout";

/* ---------- approval ---------- */

const KIND_ICON: Record<ApprovalRequest["kind"], string> = { web: "globe", read: "search", write: "file", command: "terminal", mcp: "plug", git: "git", computer: "cpu" };

/**
 * One pending approval. The main process waits for the answer; nothing runs before it.
 * Approving applies to this request only; declining never runs it. "Stop task" declines
 * and cancels the agent's task.
 */
export function ApprovalDialog({
  request,
  queued,
  onRespond,
  onAlwaysAllow,
  onStopTask,
}: {
  request: ApprovalRequest;
  queued: number;
  onRespond: (approved: boolean, feedback?: string) => void;
  onAlwaysAllow?: () => void;
  onStopTask?: () => void;
}) {
  const [feedback, setFeedback] = useState("");
  const [declining, setDeclining] = useState(false);
  const { t } = useT();
  const kindLabel = t(`approval.kind.${request.kind}`);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, dialogRef);
  useEffect(() => {
    setFeedback("");
    setDeclining(false);
    dialogRef.current?.focus(); // once per request, never on every keystroke
  }, [request.id]);
  return (
    <div className="overlay">
      {/* Focus lands on the dialog, not on Approve, so a stray Enter cannot approve anything. */}
      <div className="dialog" role="dialog" aria-modal="true" aria-label={t("approval.required")} tabIndex={-1} ref={dialogRef}>
        <div className="dialog-head">
          <span className="approval-kind">
            <Icon name={KIND_ICON[request.kind]} size={17} />
          </span>
          <div>
            <h2 dir="auto">{request.title}</h2>
            <div className="faint fs-sm">
              {t("approval.subtitle", { kind: kindLabel })}
              {queued > 0 ? t("approval.more", { n: queued }) : ""}
            </div>
          </div>
        </div>
        <div className="dialog-body">
          <p className="mt-0" dir="auto">{request.detail}</p>
          {request.agent && (
            <div className="approval-reason" dir="auto">
              <b>{t("approval.agent", { name: request.agent.name, role: request.agent.role })}</b>
            </div>
          )}
          {(request.reason || request.mode) && (
            <div className={`approval-reason risk-${request.risk ?? "medium"}`}>
              <div className="row" style={{ gap: 8, marginBottom: request.reason ? 4 : 0 }}>
                <b>{t("approval.reason")}</b>
                <span className="spacer" />
                {request.risk && <span className={`chip risk-chip risk-${request.risk}`}>{t(`approval.risk.${request.risk}`)}</span>}
                {request.mode && (
                  <span className={`chip mode-chip mode-${request.mode}`}>
                    <Icon name={`mode-${request.mode}`} size={12} /> {t("approval.modeLine", { mode: t(`chat.mode.${request.mode}`) })}
                  </span>
                )}
              </div>
              {request.reason && <div dir="auto">{request.reason}</div>}
            </div>
          )}
          {request.diff && (
            <div className="approval-diff">
              <DiffView diff={request.diff} />
            </div>
          )}
          {request.command && (
            <>
              <div className="faint fs-sm mb-4">
                {t("approval.runsIn", { cwd: request.cwd ?? "" })}
              </div>
              <div className="cmd-box mono">{request.command}</div>
            </>
          )}
          {request.tool && (
            <>
              <div className="faint fs-sm mt-8 mb-4">
                {t("approval.toolArgs", { tool: request.tool })}
              </div>
              <pre className="cmd-box mono cmd-args">
                {JSON.stringify(request.args ?? {}, null, 2)}
              </pre>
            </>
          )}
          {declining && (
            <label className="field mt-12">
              {t("approval.feedback")}
              <textarea rows={2} dir="auto" autoFocus value={feedback} onChange={(e) => setFeedback(e.target.value)} />
            </label>
          )}
        </div>
        <div className="dialog-foot">
          <Icon name="shield" size={15} className="faint" />
          <span className="faint fs-sm">
            {t("approval.nothingRuns")} {t("approval.onceNote")}
          </span>
          <span className="spacer" />
          {request.canAlwaysAllow && onAlwaysAllow && !declining && (
            <button className="btn ghost" title={t("approval.always.hint")} onClick={onAlwaysAllow}>
              {t("approval.always")}
            </button>
          )}
          {onStopTask && (
            <button className="btn ghost" onClick={onStopTask}>
              <Icon name="stop" size={13} /> {t("approval.stopTask")}
            </button>
          )}
          {declining ? (
            <button className="btn danger" onClick={() => onRespond(false, feedback.trim() || undefined)}>
              {t("approval.decline")}
            </button>
          ) : (
            <button className="btn" onClick={() => setDeclining(true)}>
              {t("approval.declineEllipsis")}
            </button>
          )}
          <button className="btn primary" onClick={() => onRespond(true)}>
            <Icon name="check" size={14} /> {t("approval.approveOnce")}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------- about ---------- */

/** Version, updates and system details; shown in the About dialog and the Settings "About" section. */
export function AboutContent({ info, update, onUpdate }: { info: AppInfo | null; update: UpdateStatus; onUpdate: (s: UpdateStatus) => void }) {
  const { t } = useT();
  return (
    <>
      <div className="about-hero mb-16">
        <LogoMark size={64} />
        <div>
          <div className="about-wordmark">
            <Wordmark />
          </div>
          <div className="muted">{t("brand.developedBy", { company: BRAND.company, developer: BRAND.developer })}</div>
          <div className="faint fs-sm">
            {t("brand.tagline")}
          </div>
        </div>
      </div>
      {info && (
        <dl className="kv">
          <dt>{t("about.version")}</dt>
          <dd>{info.version}</dd>
          <dt>{t("about.updates")}</dt>
          <dd>
            <UpdateSection status={update} onChange={onUpdate} />
          </dd>
          <dt>{t("about.electron")}</dt>
          <dd dir="ltr">
            {info.electron} / {info.chrome}
          </dd>
          <dt>{t("about.node")}</dt>
          <dd dir="ltr">{info.node}</dd>
          <dt>{t("about.platform")}</dt>
          <dd dir="ltr">{info.platform}</dd>
          <dt>{t("about.encryption")}</dt>
          <dd>{t(info.encryptionAvailable ? "about.encryption.on" : "about.encryption.off")}</dd>
          <dt>{t("about.dataFolder")}</dt>
          <dd className="mono">{info.userDataPath}</dd>
        </dl>
      )}
      <p className="faint fs-sm">
        {t("about.legal", { company: BRAND.company })}
      </p>
      <div className="row gap-6">
        <button className="btn ghost sm" onClick={() => void king.app.openPath("licenses")}>
          {t("about.licenses")}
        </button>
        <button className="btn ghost sm" onClick={() => void king.app.openPath("userData")}>
          {t("about.openData")}
        </button>
      </div>
    </>
  );
}

export function AboutDialog({
  info,
  update,
  onUpdate,
  onClose,
}: {
  info: AppInfo | null;
  update: UpdateStatus;
  onUpdate: (s: UpdateStatus) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog narrow" role="dialog" aria-modal="true" aria-label={t("about.title")} ref={ref}>
        <div className="dialog-body">
          <AboutContent info={info} update={update} onUpdate={onUpdate} />
        </div>
        <div className="dialog-foot">
          <span className="spacer" />
          <button className="btn primary" onClick={onClose}>
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
