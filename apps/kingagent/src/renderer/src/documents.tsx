/** Document Workspace panel (Phase 3): file, status, validation, change
 * summary, approve/reject. RTL follows dir; strings via i18n ar/en/de. */
import type { ChangeSummary } from "../../shared/documents";
import type { MessageKey } from "../../shared/i18n";
import { useT } from "./i18n";

export function DocumentWorkspacePanel(props: {
  fileName?: string; format?: string; status?: string; validationOk?: boolean;
  summary?: ChangeSummary; warnings?: string[];
  onApprove?: () => void; onReject?: () => void;
}) {
  const { t } = useT();
  const k = (key: string) => t(key as MessageKey);
  return (
    <section className="document-workspace-panel" aria-label={k("documents.title")}>
      <h3>{k("documents.title")}</h3>
      {props.fileName ? <p>{props.fileName} {props.format ? `(${props.format})` : ""}</p> : null}
      {props.status ? <p>{k("documents.status")}: {props.status}</p> : null}
      {props.validationOk !== undefined
        ? <p>{k("documents.validation")}: {props.validationOk ? "✓" : "✗"}</p> : null}
      {props.summary ? (
        <div>
          <strong>{k("documents.changes")}</strong>
          <ul>{props.summary.addedLines.map((l) => <li key={`a-${l}`}>+ {l}</li>)}</ul>
          <ul>{props.summary.removedLines.map((l) => <li key={`r-${l}`}>− {l}</li>)}</ul>
        </div>
      ) : null}
      {(props.warnings ?? props.summary?.warnings ?? []).map((w) => <p key={w}>⚠ {w}</p>)}
      {props.onApprove ? <button onClick={props.onApprove}>{k("documents.approve")}</button> : null}
      {props.onReject ? <button onClick={props.onReject}>{k("documents.reject")}</button> : null}
    </section>
  );
}
