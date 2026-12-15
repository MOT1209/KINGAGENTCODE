/** Data workspace + productivity action preview panels (Phase 4).
 * RTL follows dir; strings via i18n ar/en/de. */
import type { ActionPreview, ChartSpec, DatasetProfile } from "../../shared/data";
import type { MessageKey } from "../../shared/i18n";
import { useT } from "./i18n";

export function DataWorkspacePanel(props: {
  profile?: DatasetProfile; chart?: ChartSpec; warnings?: string[];
}) {
  const { t } = useT();
  const k = (key: string) => t(key as MessageKey);
  return (
    <section className="data-workspace-panel" aria-label={k("data.title")}>
      <h3>{k("data.title")}</h3>
      {props.profile ? (
        <div>
          <p>{props.profile.name}: {props.profile.rowCount} × {props.profile.columnCount}</p>
          <ul>
            {props.profile.columns.map((c) => (
              <li key={c.name}>{c.name} ({c.type}) — {k("data.missing")}: {c.missing}
                {c.mean !== undefined ? `, ${k("data.mean")}: ${c.mean.toFixed(2)}` : ""}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {props.chart ? <p>{props.chart.title} — {props.chart.aggregation}</p> : null}
      {(props.warnings ?? props.profile?.warnings ?? []).map((w) => <p key={w}>⚠ {w}</p>)}
    </section>
  );
}

export function ActionPreviewPanel(props: {
  preview?: ActionPreview; onApprove?: () => void; onReject?: () => void;
}) {
  const { t } = useT();
  const k = (key: string) => t(key as MessageKey);
  const p = props.preview;
  if (!p) return null;
  return (
    <section className="action-preview-panel" aria-label={k("productivity.preview")}>
      <h3>{k("productivity.preview")}: {p.provider} / {p.actionType}</h3>
      <p>{p.targetAccount} — {p.approvalState}</p>
      <ul>{p.intendedChanges.map((c) => <li key={c}>{c}</li>)}</ul>
      <ul>{p.consequences.map((c) => <li key={c}>⚠ {c}</li>)}</ul>
      {p.approvalState === "pending" && props.onApprove
        ? <button onClick={props.onApprove}>{k("documents.approve")}</button> : null}
      {p.approvalState === "pending" && props.onReject
        ? <button onClick={props.onReject}>{k("documents.reject")}</button> : null}
    </section>
  );
}
