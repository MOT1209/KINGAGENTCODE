/** Phase 2 research workspace panel: plan preview, progress, sources with
 * exclude/open actions, stop control, and report preview. RTL follows dir. */
import type { ResearchPlan, ResearchReport } from "../../shared/research";
import type { MessageKey } from "../../shared/i18n";
import { useT } from "./i18n";

export function ResearchPanel(props: {
  plan?: ResearchPlan; progress?: string; report?: ResearchReport;
  onStop?: () => void; onExcludeSource?: (sourceId: string) => void;
  onOpenSource?: (url: string) => void;
}) {
  const { t } = useT();
  return (
    <section className="research-panel" aria-label={t("research.title" as MessageKey)}>
      <h3>{t("research.title" as MessageKey)}</h3>
      {props.plan ? (
        <div>
          <strong>{t("research.plan" as MessageKey)}:</strong> {props.plan.objective}
          <ul>{props.plan.queries.map((q) => <li key={q}>{q}</li>)}</ul>
        </div>
      ) : null}
      {props.progress ? <p>{props.progress}</p> : null}
      {props.onStop ? <button onClick={props.onStop}>{t("research.stop" as MessageKey)}</button> : null}
      {props.report ? (
        <div>
          <strong>{t("research.sources" as MessageKey)}</strong>
          <ul>
            {props.report.sources.map((s) => (
              <li key={s.sourceId}>
                [{s.sourceId}] {s.title} — {s.verificationStatus}
                {props.onOpenSource ? <button onClick={() => props.onOpenSource!(s.url)}>↗</button> : null}
                {props.onExcludeSource
                  ? <button onClick={() => props.onExcludeSource!(s.sourceId)}>{t("research.exclude" as MessageKey)}</button>
                  : null}
              </li>
            ))}
          </ul>
          <strong>{t("research.report" as MessageKey)}</strong>
          <pre>{props.report.markdown}</pre>
        </div>
      ) : null}
    </section>
  );
}
