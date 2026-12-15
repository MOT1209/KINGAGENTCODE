/** Computer Workspace (Phase 5): session status, plan/history, approvals,
 * and the always-visible global Stop control. ar RTL / en / de via i18n. */
import type { ActionRecord, ComputerStatus, WindowInfo } from "../../shared/computer";
import type { MessageKey } from "../../shared/i18n";
import { useT } from "./i18n";

export function ComputerWorkspacePanel(props: {
  status: ComputerStatus; windows?: WindowInfo[]; history?: ActionRecord[];
  pendingApproval?: string; onStop?: () => void; onApprove?: () => void; onReject?: () => void;
}) {
  const { t } = useT();
  const k = (key: string) => t(key as MessageKey);
  const active = !["idle", "completed", "cancelled", "failed"].includes(props.status);
  return (
    <section className="computer-workspace-panel" aria-label={k("computer.title")}>
      <h3>{k("computer.title")}</h3>
      <p>{k("computer.status")}: {k(`computer.status.${props.status}`)}</p>
      {(props.windows ?? []).map((w) => <p key={w.id}>{w.title}{w.isActive ? " ●" : ""}</p>)}
      {props.pendingApproval ? (
        <div>
          <p>{k("computer.pendingApproval")}: {props.pendingApproval}</p>
          {props.onApprove ? <button onClick={props.onApprove}>{k("documents.approve")}</button> : null}
          {props.onReject ? <button onClick={props.onReject}>{k("documents.reject")}</button> : null}
        </div>
      ) : null}
      <ul>{(props.history ?? []).map((h, i) => <li key={i}>{h.action} — {h.outcome}</li>)}</ul>
      {active && props.onStop
        ? <button className="computer-stop" onClick={props.onStop}>{k("computer.stop")}</button> : null}
    </section>
  );
}
