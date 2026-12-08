import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  AgentStatus,
  GitStatus,
  McpServerStatus,
  PermissionMode,
  ProviderConfig,
  SessionMode,
  SessionRecord,
  ToolPermissions,
  TranscriptItem,
} from "../../shared/types";
import { Icon, LogoMark } from "./brand";
import { useDismiss } from "./layout";
import { Markdown } from "./views";
import { useT } from "./i18n";
import type { MessageKey } from "../../shared/i18n";

export function toolSummary(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  if (typeof i.command === "string") return i.command;
  if (typeof i.path === "string") return i.path;
  if (typeof i.pattern === "string") return `/${i.pattern}/${i.glob ? ` in ${i.glob}` : ""}`;
  const json = JSON.stringify(input ?? {});
  return json === "{}" ? "" : json.slice(0, 160);
}

export function prettyToolName(name: string): string {
  const m = name.match(/^mcp__([^_]+(?:_[^_]+)*)__(.+)$/);
  return m ? `${m[1]} · ${m[2]}` : name;
}

const statusKey = (s: AgentStatus) => `chat.status.${s}` as MessageKey;

const OUTPUT_PREVIEW_LINES = 40;

function ToolCard({ item }: { item: Extract<TranscriptItem, { kind: "tool" }> }) {
  const { t } = useT();
  const [all, setAll] = useState(false);
  const chip =
    item.status === "running" ? (
      <span className="chip gold">
        <span className="spinner" /> {t("chat.tool.running")}
      </span>
    ) : item.status === "ok" ? (
      <span className="chip ok">{t("chat.tool.done")}</span>
    ) : item.status === "denied" ? (
      <span className="chip warn">{t("chat.tool.declined")}</span>
    ) : (
      <span className="chip err">{t("chat.tool.failed")}</span>
    );
  const input = JSON.stringify(item.input ?? {}, null, 2);
  const outLines = item.output?.split("\n") ?? [];
  const long = outLines.length > OUTPUT_PREVIEW_LINES;
  const output = long && !all ? outLines.slice(0, OUTPUT_PREVIEW_LINES).join("\n") : item.output;
  return (
    <details className={`toolcard ${item.status}`}>
      <summary>
        <Icon name="chevron" size={13} className="toolcard-chev flip-rtl" />
        {item.name.startsWith("mcp__rea") ? <Icon name="rea" size={14} /> : item.name === "run_command" ? <Icon name="terminal" size={14} /> : <Icon name="code" size={14} />}
        <span className="tname">{prettyToolName(item.name)}</span>
        <span className="targ mono">{toolSummary(item.name, item.input)}</span>
        {chip}
      </summary>
      <div className="toolcard-body">
        <div className="toolcard-label">{t("chat.tool.input")}</div>
        <pre className="mono">{input}</pre>
        <div className="toolcard-label">{t("chat.tool.output")}</div>
        {item.output !== undefined && item.output !== "" ? (
          <>
            <pre className={`mono ${item.status === "error" ? "error-text" : ""}`}>{output}</pre>
            {long && (
              <button className="btn ghost sm toolcard-more" onClick={() => setAll((a) => !a)}>
                {all ? t("chat.tool.showLess") : t("chat.tool.showAll", { n: outLines.length })}
              </button>
            )}
          </>
        ) : (
          <div className="faint fs-sm toolcard-empty">{item.status === "running" ? <span className="spinner" /> : null} {t("chat.tool.noOutput")}</div>
        )}
      </div>
    </details>
  );
}

function TranscriptView({ items }: { items: TranscriptItem[] }) {
  const { t } = useT();
  return (
    <>
      {items.map((item, i) => {
        switch (item.kind) {
          case "user":
            return (
              <div key={i} className="msg-user" dir="auto">
                {item.text}
              </div>
            );
          case "assistant":
            return (
              <div key={i} className="msg-assistant" dir="auto">
                <div className="who">
                  <LogoMark size={14} /> KingAgent
                </div>
                <Markdown text={item.text} />
              </div>
            );
          case "thinking":
            return item.text.trim() ? (
              <details key={i} className="msg-thinking">
                <summary>{t("chat.reasoning")}</summary>
                <div className="body-text" dir="auto">{item.text}</div>
              </details>
            ) : null;
          case "tool":
            return <ToolCard key={item.id || i} item={item} />;
          case "notice":
            return (
              <div key={i} className={`notice ${item.level}`} dir="auto">
                {item.text}
              </div>
            );
        }
      })}
    </>
  );
}

export interface ChatPanelProps {
  session: SessionRecord | null;
  running: boolean;
  status: AgentStatus;
  providers: ProviderConfig[];
  activeProviderId: string;
  onPickProvider: (id: string) => void;
  permissions: ToolPermissions;
  onOpenSettings: (tab: "providers" | "permissions") => void;
  onSend: (text: string) => void;
  onCancel: () => void;
  onSetMode: (mode: SessionMode) => void;
  onNewSession: () => void;
  draft: string;
  setDraft: (text: string) => void;
}

export function ChatPanel(p: ChatPanelProps) {
  const { t } = useT();
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const items = p.session?.transcript ?? [];
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });
  const lastAssistant = useMemo(() => [...items].reverse().find((t) => t.kind === "assistant"), [items]);
  const showPlanApproval = p.session?.mode === "plan" && !p.running && Boolean(lastAssistant);

  const send = () => {
    const text = p.draft.trim();
    if (!text || p.running) return;
    p.onSend(text);
    p.setDraft("");
    stick.current = true;
  };

  if (!p.session) {
    return (
      <div className="empty empty-hero">
        <LogoMark size={48} />
        <p>{t("chat.empty")}</p>
        <button className="btn primary" onClick={p.onNewSession}>
          <Icon name="plus" size={14} /> {t("chat.newSession")}
        </button>
      </div>
    );
  }

  return (
    <div className="chat">
      <div
        className="transcript"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        <div className="transcript-inner">
          {items.length === 0 && (
            <div className="card">
              <h3>{t("chat.howTitle")}</h3>
              <ol className="steps">
                <li>{t("chat.how1")}</li>
                <li>{t("chat.how2")}</li>
                <li>{t("chat.how3")}</li>
                <li>{t("chat.how4")}</li>
              </ol>
            </div>
          )}
          <TranscriptView items={items} />
          {p.running && (
            <div className="row muted" role="status" aria-live="polite">
              <span className="dot busy" /> {t(statusKey(p.status))}
            </div>
          )}
        </div>
      </div>
      <div className="composer">
        <div className="composer-inner">
          {showPlanApproval && (
            <div className="plan-banner">
              <Icon name="check" size={16} />
              <span className="grow">{t("chat.planReady")}</span>
              <span className="spacer" />
              <button
                className="btn primary sm"
                onClick={() => {
                  p.onSetMode("build");
                  p.onSend(t("chat.approvePlanMessage"));
                }}
              >
                {t("chat.approvePlan")}
              </button>
            </div>
          )}
          <div className="composer-box">
            <Composer {...p} onSubmit={send} />
          </div>
          <div className="composer-foot faint">
            <span className="truncate">{p.session.mode === "plan" ? t("chat.planHint") : t("chat.buildHint")}</span>
            <span className="spacer" />
            <span className="composer-keys">{t("chat.shortcuts")}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------- composer ---------- */

function Composer(p: ChatPanelProps & { onSubmit: () => void }) {
  const { t } = useT();
  const area = useRef<HTMLTextAreaElement>(null);
  // Grow with the text up to the CSS max-height, then scroll.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [p.draft]);
  const mode = p.session!.mode;
  return (
    <>
      <textarea
        ref={area}
        dir="auto"
        data-ui="composer"
        aria-label={t("chat.send")}
        value={p.draft}
        placeholder={p.running ? t("chat.working") : t("chat.placeholder")}
        onChange={(e) => p.setDraft(e.target.value)}
        onKeyDown={(e) => {
          // Never send while an input method (Arabic, CJK…) is composing.
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" && (!e.shiftKey || e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            p.onSubmit();
          } else if (e.key === "Escape" && p.running) {
            e.preventDefault();
            p.onCancel();
          }
        }}
        rows={2}
      />
      <div className="composer-controls">
        <div className="segmented" role="group" aria-label={t("chat.modeHint")} title={t("chat.modeHint")} data-ui="mode">
          <button className={mode === "plan" ? "active" : ""} aria-pressed={mode === "plan"} onClick={() => p.onSetMode("plan")} disabled={p.running}>
            {t("chat.mode.plan")}
          </button>
          <button className={mode === "build" ? "active" : ""} aria-pressed={mode === "build"} onClick={() => p.onSetMode("build")} disabled={p.running}>
            {t("chat.mode.build")}
          </button>
        </div>
        <ModelPicker {...p} />
        <PermissionChip permissions={p.permissions} onOpen={() => p.onOpenSettings("permissions")} />
        <span className="spacer" />
        {p.running ? (
          <button className="btn danger" onClick={p.onCancel} data-ui="stop" title="Esc">
            <Icon name="stop" size={14} /> {t("chat.stop")}
          </button>
        ) : (
          <button className="btn primary" onClick={p.onSubmit} disabled={!p.draft.trim()} data-ui="send" title={t("chat.shortcuts")}>
            <Icon name="send" size={14} className="flip-rtl" /> {t("chat.send")}
          </button>
        )}
      </div>
    </>
  );
}

/** Switches the active provider. Uses the same settings field the old top-bar select did. */
function ModelPicker(p: ChatPanelProps) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useDismiss(box, open, () => setOpen(false));
  const active = p.providers.find((x) => x.id === p.activeProviderId);
  return (
    <div className="picker" ref={box}>
      <button
        className="picker-btn"
        data-ui="model-picker"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t("chat.model.label")}
        title={p.running ? t("chat.model.busy") : t("chat.model.label")}
        disabled={p.running}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="cpu" size={13} />
        <span className="truncate" dir="auto">
          {active ? active.label : t("status.noProvider")}
        </span>
        {active?.model && (
          <span className="picker-model truncate" dir="ltr">
            {active.model}
          </span>
        )}
        <Icon name="chevron-down" size={12} />
      </button>
      {open && (
        <div className="popover picker-menu" role="listbox" aria-label={t("chat.model.label")}>
          {p.providers.map((x) => {
            const disabled = Boolean(x.disabled) && x.id !== p.activeProviderId;
            return (
              <button
                key={x.id}
                role="option"
                aria-selected={x.id === p.activeProviderId}
                className={`picker-item ${x.id === p.activeProviderId ? "active" : ""}`}
                disabled={disabled}
                onClick={() => {
                  setOpen(false);
                  if (x.id !== p.activeProviderId) p.onPickProvider(x.id);
                }}
              >
                <span className={`dot ${x.id === p.activeProviderId ? "ok" : ""}`} />
                <span className="grow minw-0">
                  <span className="picker-item-label truncate" dir="auto">
                    {x.label} {x.disabled && <span className="faint">{t("topbar.providerDisabled")}</span>}
                  </span>
                  <span className="picker-item-model truncate mono" dir="ltr">
                    {x.model || t("chat.model.none")}
                  </span>
                </span>
                {x.id === p.activeProviderId && <Icon name="check" size={14} />}
              </button>
            );
          })}
          <div className="popover-sep" />
          <button
            className="picker-item"
            onClick={() => {
              setOpen(false);
              p.onOpenSettings("providers");
            }}
          >
            <Icon name="settings" size={14} />
            <span className="grow">{t("chat.model.manage")}</span>
          </button>
        </div>
      )}
    </div>
  );
}

const PERM_SHORT: Record<PermissionMode, MessageKey> = { ask: "chat.perm.short.ask", allow: "chat.perm.short.allow", deny: "chat.perm.short.deny" };

/** Read-only summary of the permission settings; enforcement lives in the main process. */
function PermissionChip({ permissions, onOpen }: { permissions: ToolPermissions; onOpen: () => void }) {
  const { t } = useT();
  const risky = permissions.writeFiles === "allow" || permissions.runCommands === "allow";
  const detail = (["readFiles", "writeFiles", "runCommands", "mcpTools", "git"] as const).map((k) => `${t(`perm.${k}`)}: ${t(PERM_SHORT[permissions[k]])}`).join("\n");
  return (
    <button className={`perm-chip ${risky ? "risky" : ""}`} data-ui="permissions" onClick={onOpen} title={`${detail}\n\n${t("chat.perm.open")}`} aria-label={`${t("chat.perm.label")}. ${detail.replace(/\n/g, ", ")}`}>
      <Icon name="shield" size={13} />
      <span className="perm-chip-text">
        {t("chat.perm.edits", { mode: t(PERM_SHORT[permissions.writeFiles]) })} · {t("chat.perm.commands", { mode: t(PERM_SHORT[permissions.runCommands]) })}
      </span>
    </button>
  );
}

/* ---------- right-hand agent activity panel ---------- */

export function ActivityPanel(props: {
  session: SessionRecord | null;
  status: AgentStatus;
  running: boolean;
  usage: { input: number; output: number };
  git: GitStatus | null;
  mcp: McpServerStatus[];
  onOpenDiff: (path?: string) => void;
  onRefreshGit: () => void;
  onClose?: () => void;
}) {
  const { t, num, time } = useT();
  const tools = (props.session?.transcript ?? []).filter((t): t is Extract<TranscriptItem, { kind: "tool" }> => t.kind === "tool");
  const counts = {
    ok: tools.filter((t) => t.status === "ok").length,
    failed: tools.filter((t) => t.status === "error").length,
    denied: tools.filter((t) => t.status === "denied").length,
  };
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? tools : tools.slice(-25);
  return (
    <aside className="rightpanel" aria-label={t("activity.title")}>
      <div className="panel-head">
        <Icon name="chat" size={14} /> {t("activity.title")}
        <span className="spacer" />
        {props.onClose && (
          <button className="icon-btn" title={t("layout.closePanel")} aria-label={t("layout.closePanel")} onClick={props.onClose}>
            <Icon name="close" size={14} />
          </button>
        )}
      </div>
      <div className="panel-body">
        <div className="section">
          <div className="row mb-10">
            <span className={`dot ${props.running ? "busy" : props.status === "error" ? "err" : "ok"}`} />
            <b>{t(statusKey(props.status))}</b>
            <span className="spacer" />
            {props.session && <span className={`chip ${props.session.mode === "plan" ? "" : "gold"}`}>{t(`chat.mode.${props.session.mode}`)}</span>}
          </div>
          <div className="stat-grid">
            <div className="stat">
              <b>{tools.length}</b>
              <span>{t("activity.toolCalls")}</span>
            </div>
            <div className="stat">
              <b>
                {counts.failed + counts.denied > 0 ? (
                  <span style={{ color: "var(--warn)" }}>{counts.failed + counts.denied}</span>
                ) : (
                  0
                )}
              </b>
              <span>{t("activity.failedDeclined")}</span>
            </div>
            <div className="stat">
              <b>{num(props.usage.input)}</b>
              <span>{t("activity.inputTokens")}</span>
            </div>
            <div className="stat">
              <b>{num(props.usage.output)}</b>
              <span>{t("activity.outputTokens")}</span>
            </div>
          </div>
        </div>
        <div className="section">
          <div className="row mb-6">
            <h4 className="m-0">{t("activity.changedFiles")}</h4>
            <span className="spacer" />
            <button className="icon-btn" title={t("common.refresh")} onClick={props.onRefreshGit}>
              <Icon name="refresh" size={14} />
            </button>
          </div>
          {!props.git?.isRepo ? (
            <div className="faint">{t("activity.notRepo")}</div>
          ) : props.git.files.length === 0 ? (
            <div className="faint">{t("activity.clean")}</div>
          ) : (
            <>
              {props.git.files.slice(0, 40).map((f) => (
                <div key={f.path} className="tree-row" onClick={() => props.onOpenDiff(f.path)} title={t("activity.reviewDiff")}>
                  <span className={`git-badge ${f.index === "?" ? "U" : (f.worktree.trim() || f.index).trim()}`}>
                    {f.index === "?" ? "U" : (f.worktree.trim() || f.index).trim()}
                  </span>
                  <span className="name" dir="ltr">{f.path}</span>
                </div>
              ))}
              <button className="btn sm mt-8" onClick={() => props.onOpenDiff()}>
                <Icon name="diff" size={13} /> {t("activity.reviewAll")}
              </button>
            </>
          )}
        </div>
        <div className="section">
          <h4>{t("activity.timeline")}</h4>
          {tools.length === 0 ? (
            <div className="faint">{t("activity.noTools")}</div>
          ) : (
            <div className="timeline">
              {!showAll && tools.length > 25 && (
                <button className="btn ghost sm" onClick={() => setShowAll(true)}>
                  {t("activity.showAll", { n: tools.length })}
                </button>
              )}
              {shown.map((tc, i) => (
                <div key={`${tc.id}-${i}`} className="titem" title={toolSummary(tc.name, tc.input)}>
                  <span className={`dot ${tc.status === "running" ? "busy" : tc.status === "ok" ? "ok" : "err"}`} />
                  <span className="tname">{prettyToolName(tc.name)}</span>
                  <span className="faint">{time(tc.at)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="section">
          <h4>{t("activity.servers")}</h4>
          {props.mcp.length === 0 && <div className="faint">{t("activity.noServers")}</div>}
          {props.mcp.map((s) => (
            <div key={s.id} className="row" style={{ padding: "3px 0" }}>
              <span className={`dot ${s.state === "connected" ? "ok" : s.state === "connecting" ? "busy" : s.state === "error" ? "err" : ""}`} />
              <span className="grow truncate">
                {s.name}
              </span>
              <span className="faint">{s.state === "connected" ? t("common.toolsCount", { n: s.tools.length }) : t(`common.status.${s.state}` as MessageKey)}</span>
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}
