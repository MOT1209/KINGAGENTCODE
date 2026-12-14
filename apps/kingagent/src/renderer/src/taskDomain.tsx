/** Phase 1: task domain indicator with user correction. RTL follows the app dir. */
import { FOUNDATION_ONLY_DOMAINS, TASK_DOMAINS, type TaskDomain, type WorkspaceType } from "../../shared/task";
import type { MessageKey } from "../../shared/i18n";
import { useT } from "./i18n";

export function TaskDomainBadge(props: {
  domain: TaskDomain;
  secondaryDomains?: TaskDomain[];
  workspaceType?: WorkspaceType;
  capabilityCount?: number;
  progress?: string;
  onCorrect?: (domain: TaskDomain) => void;
}) {
  const { t } = useT();
  const label = (d: TaskDomain) => t(`task.domain.${d}` as MessageKey);
  const foundation = FOUNDATION_ONLY_DOMAINS.includes(props.domain);
  return (
    <span className="task-domain-badge" title={foundation ? t("task.foundationOnly") : undefined}>
      <span>{t("task.domain")}: {label(props.domain)}
        {props.secondaryDomains?.length ? ` + ${props.secondaryDomains.map(label).join(", ")}` : ""}</span>
      {props.workspaceType ? <span> · {t("task.workspace")}: {props.workspaceType}</span> : null}
      {props.capabilityCount !== undefined ? <span> · {t("task.capabilities")}: {props.capabilityCount}</span> : null}
      {props.progress ? <span> · {props.progress}</span> : null}
      {foundation ? <span> · {t("task.foundationOnly")}</span> : null}
      {props.onCorrect ? (
        <select aria-label={t("task.correct")} value={props.domain}
          onChange={(e) => props.onCorrect!(e.target.value as TaskDomain)}>
          {TASK_DOMAINS.map((d) => <option key={d} value={d}>{label(d)}</option>)}
        </select>
      ) : null}
    </span>
  );
}
