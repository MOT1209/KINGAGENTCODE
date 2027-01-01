import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  AgentStatus,
  ExecutionMode,
  GitStatus,
  McpServerStatus,
  PermissionMode,
  PermissionRecord,
  Effort,
  ProviderConfig,
  SessionMeta,
  SessionMode,
  SessionRecord,
  ToolPermissions,
  TranscriptItem,
} from "../../shared/types";
import { EXECUTION_MODES, isModeShortcut } from "../../shared/modes";
import { stateDot } from "./mcp";
import { ModeSelector } from "./modeSelector";
import { ContextRing, ModelPicker } from "./modelPicker";
import { Icon, LogoMark } from "./brand";
import { useDismiss, pressable } from "./layout";
import { Markdown } from "./views";
import { sessionTitle, useT } from "./i18n";
import type { MessageKey } from "../../shared/i18n";
import { ATTACH_LIMITS, conversationAt, isLongPaste, mentionAt, pastedName, skillAt, slashAt, type CustomCommand, type SendPayload, type SkillInfo, type TranscriptAttachment } from "../../shared/attachments";
import { king } from "./api";
import { classifyDeterministic } from "../../shared/classifier";
import { DOMAIN_WORKSPACE, type TaskDomain } from "../../shared/task";
import { TaskDomainBadge } from "./taskDomain";
import { AnnotateDialog } from "./annotate";
import { foldTurns, formatDuration, latestTasks, turnCharts, turnFiles, turnTables, type ResultTable } from "./transcriptFold";
import {
  AttachmentChips,
  ImageViewer,
  SuggestMenu,
  allCommands,
  builtinCommands,
  commandPrompt,
  hasAttachments,
  imageSrc,
  matchCommands,
  menuKey,
  parseSubmit,
  prepareImage,
  useFileSearch,
  type BuiltinAction,
  type DraftAttachments,
  type MenuItem,
  type SlashCommand,
} from "./composer";
import { formatCost } from "../../shared/cost";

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

function WorkedLine(p: { ms: number; steps: number; open: boolean; onToggle: () => void; files: string[]; onOpenDiff?: (path?: string) => void; undone?: boolean; onUndo?: (skipChanged: boolean, commands?: "restore" | "keep") => Promise<UndoQuestion> }) {
  const { t } = useT();
  const label = t("chat.worked", { time: formatDuration(p.ms) });
  return (
    <div className="worked-wrap">
      {p.steps ? (
        <button className="worked-line" aria-expanded={p.open} onClick={p.onToggle}>
          {label}
          <span className="faint">· {t("chat.workedSteps", { n: p.steps })}</span>
          <Icon name="chevron" size={12} className={p.open ? "rot90" : "flip-rtl"} />
        </button>
      ) : (
        <div className="worked-line static">{label}</div>
      )}
      {p.files.length > 0 && (
        <div className="worked-files" aria-label={t("chat.turnFiles")}>
          {p.files.map((f) =>
            p.onOpenDiff ? (
              <button key={f} className="chip attach-chip worked-file" title={t("activity.reviewDiff")} onClick={() => p.onOpenDiff!(f)}>
                <Icon name="diff" size={12} />
                <span className="mono truncate" dir="ltr">
                  {f}
                </span>
              </button>
            ) : (
              <span key={f} className="chip attach-chip mono" dir="ltr">
                {f}
              </span>
            ),
          )}
          {p.undone ? <span className="faint fs-sm">{t("chat.undone")}</span> : p.onUndo ? <UndoButton files={p.files.length} onUndo={p.onUndo} /> : null}
        </div>
      )}
    </div>
  );
}

/** What has to be asked before an undo can go on; both empty when it is done. */
type UndoQuestion = { changed: string[]; byCommand: string[] };

/** Undo a turn's file changes: asks once, and again about files changed since or by commands. */
function UndoButton({ files, onUndo }: { files: number; onUndo: (skipChanged: boolean, commands?: "restore" | "keep") => Promise<UndoQuestion> }) {
  const { t } = useT();
  const [step, setStep] = useState<"idle" | "ask" | "busy">("idle");
  const [{ changed, byCommand }, setQuestion] = useState<UndoQuestion>({ changed: [], byCommand: [] });
  if (step === "idle") {
    return (
      <button className="btn ghost sm" title={t("chat.undoHint")} onClick={() => setStep("ask")}>
        <Icon name="undo" size={12} /> {t("chat.undo")}
      </button>
    );
  }
  const run = async (commands?: "restore" | "keep") => {
    setStep("busy");
    const next = await onUndo(changed.length > 0, commands);
    setQuestion(next);
    setStep(next.changed.length || next.byCommand.length ? "ask" : "idle");
  };
  const names = (list: string[]) => `\u2068${list.join(", ")}\u2069`;
  const text = [
    changed.length ? t("chat.undoChanged", { files: names(changed) }) : "",
    byCommand.length ? t("chat.undoByCommand", { files: names(byCommand) }) : "",
  ].filter(Boolean).join(" ");
  return (
    <span className="undo-ask fs-sm" role="group" aria-label={t("chat.undo")}>
      <span dir="auto">{text || t("chat.undoAsk")}</span>
      {byCommand.length ? (
        <>
          <button className="btn danger sm" disabled={step === "busy"} onClick={() => void run("restore")}>
            {t("chat.undoAll")}
          </button>
          <button className="btn sm" disabled={step === "busy"} onClick={() => void run("keep")}>
            {t("chat.undoSkipCommand")}
          </button>
        </>
      ) : changed.length < files && (
        <button className="btn danger sm" disabled={step === "busy"} onClick={() => void run()}>
          {t(changed.length ? "chat.undoRest" : "chat.undo")}
        </button>
      )}
      <button className="btn sm" disabled={step === "busy"} onClick={() => { setStep("idle"); setQuestion({ changed: [], byCommand: [] }); }}>
        {t("chat.undoKeep")}
      </button>
    </span>
  );
}

type OnUndo = (checkpoint: string, skipChanged: boolean, commands?: "restore" | "keep") => Promise<UndoQuestion>;

function TranscriptView({ items, onOpenDiff, onUndo }: { items: TranscriptItem[]; onOpenDiff?: (path?: string) => void; onUndo?: OnUndo }) {
  const { t } = useT();
  const { lineAt, folded } = useMemo(() => foldTurns(items), [items]);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const toggle = (w: number) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(w)) n.delete(w);
      else n.add(w);
      return n;
    });
  return (
    <>
      {items.map((item, i) => {
        const w = lineAt.get(i);
        const done = w === undefined ? undefined : (items[w] as Extract<TranscriptItem, { kind: "worked" }>);
        const checkpoint = done?.checkpoint;
        const line =
          w === undefined || !done ? null : (
            <WorkedLine
              key={`w${w}`}
              ms={done.ms}
              undone={done.undone}
              onUndo={checkpoint && onUndo ? (skip, commands) => onUndo(checkpoint, skip, commands) : undefined}
              steps={[...folded.values()].filter((x) => x === w).length}
              open={open.has(w)}
              onToggle={() => toggle(w)}
              files={[...new Set([...turnFiles(items, w), ...(done.files ?? [])])]}
              onOpenDiff={onOpenDiff}
            />
          );
        // Results go right before the turn's "worked" mark, under its answer.
        if (item.kind === "worked") {
          const tables = turnTables(items, i);
          const charts = turnCharts(items, i);
          if (tables.length || charts.length) return [line, <Results key={`r${i}`} tables={tables} charts={charts} />];
        }
        const fw = folded.get(i);
        if (fw !== undefined && !open.has(fw)) return line;
        const body = renderItem(item, i, t);
        return line ? [line, body] : body;
      })}
    </>
  );
}

/** Tables of query results and the charts a turn saved, shown without opening the tool calls. */
function Results({ tables, charts }: { tables: ResultTable[]; charts: string[] }) {
  const { t } = useT();
  return (
    <div className="results">
      {tables.map((table, n) => (
        <div key={n} className="result-table">
          <table>
            <thead>
              <tr>{table.columns.map((c) => <th key={c} dir="auto">{c}</th>)}</tr>
            </thead>
            <tbody>
              {table.rows.slice(0, 50).map((r, i) => (
                <tr key={i}>{r.map((v, j) => <td key={j} dir="auto">{v === null ? "" : String(v)}</td>)}</tr>
              ))}
            </tbody>
          </table>
          {table.total > Math.min(50, table.rows.length) && <div className="faint fs-sm">{t("chat.moreRows", { shown: Math.min(50, table.rows.length), total: table.total })}</div>}
        </div>
      ))}
      {charts.map((c) => <Chart key={c} path={c} />)}
    </div>
  );
}

/** An exported SVG chart. Shown as an image, so nothing inside it can run. */
function Chart({ path }: { path: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    king.fs.readFile(path).then(
      (f) => alive && f.content && !f.truncated && setSrc(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(f.content)}`),
      () => {},
    );
    return () => void (alive = false);
  }, [path]);
  return src ? <img className="result-chart" src={src} alt={path} /> : null;
}

function renderItem(item: TranscriptItem, i: number, t: ReturnType<typeof useT>["t"]): ReactNode {
  switch (item.kind) {
    case "user":
      return (
        <div key={i} className="msg-user" dir="auto">
          {item.attachments?.length ? <SentAttachments items={item.attachments} /> : null}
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
    case "worked":
      return null;
  }
}

/** Attachments of a sent message: image previews (open in the viewer), pasted texts and files. */
function SentAttachments({ items }: { items: TranscriptAttachment[] }) {
  const { t } = useT();
  const [view, setView] = useState<number | null>(null);
  const images = items.filter((a): a is Extract<TranscriptAttachment, { kind: "image" }> => a.kind === "image");
  return (
    <div className="attach-row sent">
      {images.map((img, i) => (
        <button key={`i${i}`} className="attach-thumb-btn" onClick={() => setView(i)} title={img.name} aria-label={t("composer.viewImage", { name: img.name })}>
          <img src={img.preview} alt={img.name} />
        </button>
      ))}
      {items.map((a, i) =>
        a.kind === "text" ? (
          <span key={`t${i}`} className="chip attach-chip">
            <Icon name="doc" size={12} /> <span className="mono">{a.name}</span>
          </span>
        ) : a.kind === "conversation" ? (
          <span key={`c${i}`} className="chip attach-chip conversation">
            <Icon name="chat" size={12} />{" "}
            <span className="truncate" dir="auto">
              {a.title}
            </span>
          </span>
        ) : a.kind === "skill" ? (
          <span key={`s${i}`} className="chip attach-chip skill">
            <Icon name="spark" size={12} /> <span className="mono">${a.name}</span>
          </span>
        ) : a.kind === "file" ? (
          <span key={`f${i}`} className={`chip attach-chip ${a.included ? "" : "warn"}`} title={a.note ?? a.path}>
            <Icon name="file" size={12} />
            <span className="mono truncate" dir="ltr">
              {a.path}
            </span>
            {!a.included && <span className="faint">{t("composer.notIncluded")}</span>}
          </span>
        ) : null,
      )}
      {view !== null && <ImageViewer images={images.map((x) => ({ src: x.preview, name: x.name }))} start={view} onClose={() => setView(null)} />}
    </div>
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
  onSend: (payload: SendPayload) => void;
  onPickModel: (providerId: string, model: string) => void;
  onPickEffort: (providerId: string, effort: Effort | undefined) => void;
  /** Input tokens of the latest request: how full the context is. */
  contextUsed: number;
  /** Opens the diff of a file (the "Worked for" line lists the files a turn changed). */
  onOpenDiff?: (path?: string) => void;
  /** Undoes a turn's file changes; resolves to what has to be asked, when nothing was undone yet. */
  onUndo?: OnUndo;
  /** Toast for composer problems (an image that could not be read, a limit reached). */
  onNotify: (text: string, error?: boolean) => void;
  attachments: DraftAttachments;
  setAttachments: (a: DraftAttachments) => void;
  onCancel: () => void;
  onSetMode: (mode: SessionMode) => void;
  /** Shift+Tab in the composer. */
  onCycleMode: () => void;
  onApprovePlan: (mode: ExecutionMode) => void;
  onRejectPlan: () => void;
  /** Execution mode preselected in the plan banner. */
  defaultExecMode: ExecutionMode;
  /** Active model, shown beside the mode selector. */
  onNewSession: () => void;
  draft: string;
  setDraft: (text: string) => void;
}

export function ChatPanel(p: ChatPanelProps) {
  const { t } = useT();
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const items = useMemo(() => p.session?.transcript ?? [], [p.session?.transcript]);
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });
  // The plan is the agent's last reply in plan mode; it can be approved until the user answers or rejects it.
  const lastAssistantIndex = useMemo(() => items.findLastIndex((t) => t.kind === "assistant" && t.text.trim() !== ""), [items]);
  const lastUserIndex = useMemo(() => items.findLastIndex((t) => t.kind === "user"), [items]);
  const [rejected, setRejected] = useState<string | null>(null);
  const planKey = p.session ? `${p.session.id}:${lastAssistantIndex}` : "";
  const showPlanApproval =
    p.session?.mode === "plan" && !p.running && lastAssistantIndex > lastUserIndex && lastAssistantIndex >= 0 && rejected !== planKey;
  const [execMode, setExecMode] = useState<ExecutionMode>(p.defaultExecMode);
  useEffect(() => setExecMode(p.defaultExecMode), [p.defaultExecMode, planKey]);

  // Activity of the running task: tool calls since the last user message, and the one running now.
  const taskTools = useMemo(
    () => items.slice(lastUserIndex + 1).filter((t): t is Extract<TranscriptItem, { kind: "tool" }> => t.kind === "tool"),
    [items, lastUserIndex],
  );
  const currentTool = [...taskTools].reverse().find((t) => t.status === "running");

  const [customCommands, setCustomCommands] = useState<CustomCommand[]>([]);
  const reloadCommands = useCallback(() => {
    king.commands
      .list()
      .then(setCustomCommands)
      .catch(() => setCustomCommands([]));
  }, []);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const reloadSkills = useCallback(() => {
    king.skills
      .list()
      .then(setSkills)
      .catch(() => setSkills([]));
  }, []);
  useEffect(reloadCommands, [reloadCommands, p.session?.projectPath]);
  useEffect(reloadSkills, [reloadSkills, p.session?.projectPath]);
  const commands = useMemo(() => allCommands(builtinCommands(t), customCommands), [t, customCommands]);
  const [modelMenuSignal, setModelMenuSignal] = useState(0);

  const runAction = (a: BuiltinAction) => {
    if (a.kind === "new") p.onNewSession();
    else if (a.kind === "mode") p.onSetMode(a.mode);
    else if (a.kind === "model") setModelMenuSignal((n) => n + 1);
    else if (a.kind === "openSkills") void king.app.openPath("skills").then(reloadSkills);
    else void king.app.openPath("commands").then(reloadCommands);
  };

  const send = () => {
    if (p.running) return;
    const draft = p.draft.trim();
    const a = p.attachments;
    if (!draft && !hasAttachments(a)) return;
    const cmd = parseSubmit(draft, commands);
    if (cmd?.command.action) {
      runAction(cmd.command.action);
      p.setDraft("");
      return;
    }
    const text = cmd ? commandPrompt(cmd.command, cmd.args) : draft;
    p.onSend({
      text,
      ...(cmd ? { display: draft } : {}),
      ...(a.images.length ? { images: a.images } : {}),
      ...(a.texts.length ? { texts: a.texts } : {}),
      ...(a.files.length ? { files: a.files } : {}),
      ...(a.skills.length ? { skills: a.skills } : {}),
      ...(a.conversations.length ? { conversations: a.conversations.map((c) => c.id) } : {}),
    });
    p.setDraft("");
    p.setAttachments({ images: [], texts: [], files: [], skills: [], conversations: [] });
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
          <TranscriptView items={items} onOpenDiff={p.onOpenDiff} onUndo={p.running ? undefined : p.onUndo} />
        </div>
      </div>
      <div className="composer">
        <div className="composer-inner">
          {p.running && (
            <div className={`agent-activity ${p.status === "awaiting-approval" ? "waiting" : ""}`} role="status" aria-live="polite">
              <span className={`dot ${p.status === "awaiting-approval" ? "warn" : "busy"}`} />
              <b>
                {p.status === "awaiting-approval"
                  ? t("chat.activity.waiting")
                  : p.session.mode === "plan"
                    ? t("chat.activity.planning")
                    : t("chat.activity.executing")}
              </b>
              <span className="faint">·</span>
              <span className="activity-op mono" dir="auto">
                {currentTool ? t("chat.activity.tool", { tool: currentTool.name }) : t(statusKey(p.status))}
              </span>
              <span className="spacer" />
              <span className={`chip mode-chip mode-${p.session.mode}`}>
                <Icon name={`mode-${p.session.mode}`} size={12} /> {t(`chat.mode.${p.session.mode}`)}
              </span>
              <span className="faint activity-steps">{t("chat.activity.steps", { n: taskTools.length })}</span>
            </div>
          )}
          {showPlanApproval && (
            <div className="plan-banner" role="region" aria-label={t("chat.planReady")}>
              <Icon name="mode-plan" size={16} />
              <span className="grow">{t("chat.planReady")}</span>
              <span className="spacer" />
              <label className="plan-exec">
                <span className="faint">{t("chat.approvePlanIn")}</span>
                <select value={execMode} onChange={(e) => setExecMode(e.target.value as ExecutionMode)}>
                  {EXECUTION_MODES.map((m) => (
                    <option key={m} value={m}>
                      {t(`chat.mode.${m}`)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="btn sm"
                onClick={() => {
                  setRejected(planKey);
                  p.onRejectPlan();
                }}
              >
                {t("chat.rejectPlan")}
              </button>
              <button className="btn primary sm" onClick={() => p.onApprovePlan(execMode)}>
                <Icon name="check" size={13} /> {t("chat.approvePlan")}
              </button>
            </div>
          )}
          <Composer {...p} onSubmit={send} commands={commands} skills={skills} onAction={runAction} modelMenuSignal={modelMenuSignal} />
        </div>
      </div>
    </div>
  );
}

/* ---------- composer ---------- */

type ComposerProps = ChatPanelProps & {
  onSubmit: () => void;
  commands: SlashCommand[];
  skills: SkillInfo[];
  onAction: (a: BuiltinAction) => void;
  modelMenuSignal: number;
};

function Composer(p: ComposerProps) {
  const { t } = useT();
  const area = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  /** The menu trigger the user closed with Escape; it stays closed until the text changes. */
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [viewer, setViewer] = useState<number | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [domainOverride, setDomainOverride] = useState<TaskDomain | null>(null);
  const classification = useMemo(() => classifyDeterministic(p.draft), [p.draft]);
  const plainPaste = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  // Grow with the text up to the CSS max-height, then scroll.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [p.draft]);
  const mode = p.session!.mode;
  const a = p.attachments;

  const slash = slashAt(p.draft, caret);
  const mention = slash ? null : mentionAt(p.draft, caret);
  const skill = slash || mention ? null : skillAt(p.draft, caret);
  const convo = slash || mention || skill ? null : conversationAt(p.draft, caret);
  const trigger = slash
    ? `/${slash.query}`
    : mention
      ? `@${mention.start}:${mention.query}`
      : skill
        ? `$${skill.start}:${skill.query}`
        : convo
          ? `#${convo.start}:${convo.query}`
          : null;
  const [pastSessions, setPastSessions] = useState<SessionMeta[]>([]);
  useEffect(() => {
    if (!convo) return;
    king.sessions
      .list()
      .then(setPastSessions)
      .catch(() => setPastSessions([]));
  }, [convo !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  const convoMatches = convo
    ? pastSessions
        .filter((x) => x.id !== p.session?.id && !a.conversations.some((c) => c.id === x.id) && sessionTitle(x.title, t).toLowerCase().includes(convo.query.toLowerCase()))
        .slice(0, 30)
    : [];
  const menuOpen = trigger !== null && trigger !== dismissed;
  const files = useFileSearch(menuOpen && mention ? mention.query : null, king.fs.findFiles);
  const cmdMatches = useMemo(() => (slash ? matchCommands(p.commands, slash.query) : []), [slash?.query, p.commands]); // eslint-disable-line react-hooks/exhaustive-deps
  const skillMatches = skill ? p.skills.filter((k) => k.name.includes(skill.query) && !a.skills.includes(k.name)).sort((x, y) => Number(!x.name.startsWith(skill.query)) - Number(!y.name.startsWith(skill.query))) : [];
  const items: MenuItem[] = convo
    ? convoMatches.map((x) => ({ key: x.id, label: sessionTitle(x.title, t), detail: new Date(x.updatedAt).toLocaleDateString(), icon: "chat", plain: true }))
    : skill
    ? skillMatches.map((k) => ({ key: k.name, label: `$${k.name}`, detail: k.description, icon: "spark", badge: t(k.source === "project" ? "composer.cmd.project" : "composer.cmd.user") }))
    : slash
    ? cmdMatches.map((c) => ({
        key: c.name,
        label: `/${c.name}`,
        detail: c.description,
        icon: c.action ? "play" : c.source === "script" ? "terminal" : "spark",
        ...(c.source !== "builtin" ? { badge: t(c.source === "project" ? "composer.cmd.project" : c.source === "script" ? "composer.cmd.script" : "composer.cmd.user") } : {}),
      }))
    : files.map((f) => ({ key: f, label: f.slice(f.lastIndexOf("/") + 1), detail: f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : "", icon: "file" }));
  useEffect(() => setActive(0), [trigger]);

  const setText = (text: string, at: number) => {
    p.setDraft(text);
    requestAnimationFrame(() => {
      const el = area.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(at, at);
      setCaret(at);
    });
  };

  const pick = (i: number) => {
    if (slash) {
      const c = cmdMatches[i];
      if (!c) return;
      if (c.action) {
        p.onAction(c.action);
        setText("", 0);
      } else {
        const rest = p.draft.slice(caret);
        setText(`/${c.name} ${rest.trimStart()}`, c.name.length + 2);
      }
    } else if (convo) {
      const x = convoMatches[i];
      if (!x) return;
      const before = p.draft.slice(0, convo.start);
      const after = p.draft.slice(caret).replace(/^\s+/, "");
      setText(before + after, before.length);
      if (a.conversations.length >= ATTACH_LIMITS.conversations) p.onNotify(t("composer.tooManyConversations", { n: ATTACH_LIMITS.conversations }), true);
      else p.setAttachments({ ...a, conversations: [...a.conversations, { id: x.id, title: sessionTitle(x.title, t) }] });
    } else if (skill) {
      const k = skillMatches[i];
      if (!k) return;
      const before = p.draft.slice(0, skill.start);
      const after = p.draft.slice(caret).replace(/^\s+/, "");
      setText(before + after, before.length);
      if (a.skills.length >= ATTACH_LIMITS.skills) p.onNotify(t("composer.tooManySkills", { n: ATTACH_LIMITS.skills }), true);
      else p.setAttachments({ ...a, skills: [...a.skills, k.name] });
    } else if (mention) {
      const f = files[i];
      if (!f) return;
      const before = p.draft.slice(0, mention.start);
      const after = p.draft.slice(caret);
      const insert = `@${f} `;
      setText(before + insert + after.replace(/^\s+/, ""), before.length + insert.length);
      if (!a.files.includes(f)) {
        if (a.files.length >= ATTACH_LIMITS.files) p.onNotify(t("composer.tooManyFiles", { n: ATTACH_LIMITS.files }), true);
        else p.setAttachments({ ...a, files: [...a.files, f] });
      }
    }
  };

  const addImages = async (blobs: Array<{ blob: Blob; name: string }>) => {
    let images = a.images;
    for (const { blob, name } of blobs) {
      if (images.length >= ATTACH_LIMITS.images) {
        p.onNotify(t("composer.tooManyImages", { n: ATTACH_LIMITS.images }), true);
        break;
      }
      try {
        images = [...images, await prepareImage(blob, name)];
      } catch {
        p.onNotify(t("composer.badImage", { name }), true);
      }
    }
    p.setAttachments({ ...a, images });
  };

  const imageName = (n: number) => `image-${a.images.length + n + 1}.png`;
  const takeFiles = (list: FileList | File[]) => {
    const all = Array.from(list);
    const imgs = all.filter((f) => f.type.startsWith("image/"));
    if (imgs.length < all.length) p.onNotify(t("composer.onlyImages"), true);
    if (imgs.length) void addImages(imgs.map((f, n) => ({ blob: f, name: f.name || imageName(n) })));
  };

  return (
    <div
      className={`composer-drop ${dragging ? "dragging" : ""}`}
      onDragOver={(e) => {
        if (!Array.from(e.dataTransfer.types).includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        takeFiles(e.dataTransfer.files);
      }}
    >
      <div className="composer-box">
      <AttachmentChips value={a} onChange={p.setAttachments} onView={setViewer} />
      <div className="composer-field">
        {menuOpen && (slash ? items.length > 0 : true) && (
          <SuggestMenu
            items={items}
            active={active}
            onPick={pick}
            onHover={setActive}
            label={slash ? t("composer.commands") : skill ? t("composer.skills") : convo ? t("composer.conversations") : t("composer.files")}
            empty={convo ? t("composer.noConversations") : skill ? t("composer.noSkills") : mention ? (mention.query ? t("composer.noFiles") : t("composer.typeToSearch")) : undefined}
          />
        )}
        <textarea
          ref={area}
          dir="auto"
          data-ui="composer"
          aria-label={t("chat.send")}
          aria-autocomplete="list"
          aria-expanded={menuOpen}
          value={p.draft}
          placeholder={p.running ? t("chat.working") : t("composer.placeholder")}
          onChange={(e) => {
            p.setDraft(e.target.value);
            setCaret(e.target.selectionStart);
            setDismissed(null);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData.files);
            if (files.some((f) => f.type.startsWith("image/"))) {
              e.preventDefault();
              takeFiles(files);
              return;
            }
            const text = e.clipboardData.getData("text/plain");
            const inline = plainPaste.current;
            plainPaste.current = false;
            if (!inline && isLongPaste(text)) {
              e.preventDefault();
              if (a.texts.length >= ATTACH_LIMITS.texts) {
                p.onNotify(t("composer.tooManyTexts", { n: ATTACH_LIMITS.texts }), true);
                return;
              }
              p.setAttachments({ ...a, texts: [...a.texts, { name: pastedName(a.texts.map((x) => x.name)), text }] });
              p.onNotify(t("composer.pastedAsFile"));
            }
          }}
          onKeyDown={(e) => {
            // Never act while an input method (Arabic, CJK…) is composing.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "v") plainPaste.current = true;
            if (menuOpen && menuKey(e, items.length, active, setActive, pick, () => setDismissed(trigger))) return;
            if (isModeShortcut({ ...e, isComposing: false, target: { isComposer: true } })) {
              e.preventDefault();
              p.onCycleMode();
              return;
            }
            if (e.key === "Enter" && (!e.shiftKey || e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              p.onSubmit();
            } else if (e.key === "Escape" && p.running) {
              e.preventDefault();
              p.onCancel();
            }
          }}
          rows={1}
        />
        {p.running ? (
          <button className="send-btn stop" onClick={p.onCancel} data-ui="stop" title={`${t("chat.stop")} (Esc)`} aria-label={t("chat.stop")}>
            <span className="stop-square" />
          </button>
        ) : (
          <button className="send-btn" onClick={p.onSubmit} disabled={!p.draft.trim() && !hasAttachments(a)} data-ui="send" title={`${t("chat.send")} · ${t("chat.shortcuts")}`} aria-label={t("chat.send")}>
            <Icon name="arrow" size={15} className="send-arrow" />
          </button>
        )}
      </div>
      </div>
      <input
        ref={fileInput}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files) takeFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <div className="composer-bar">
        <PlusMenu
          onImages={() => fileInput.current?.click()}
          onInsert={(ch) => {
            const d = p.draft;
            const text = ch === "/" ? `/${d.replace(/^\/\S*\s?/, "")}` : `${d}${d && !/\s$/.test(d) ? " " : ""}${ch}`;
            setText(text, ch === "/" ? 1 : text.length);
            setDismissed(null);
          }}
          onPermissions={() => p.onOpenSettings("permissions")}
          permissions={p.permissions}
        />
        {p.draft.trim() ? (
          <TaskDomainBadge
            domain={domainOverride ?? classification.domain}
            secondaryDomains={classification.secondaryDomains}
            workspaceType={DOMAIN_WORKSPACE[domainOverride ?? classification.domain]}
            onCorrect={setDomainOverride}
          />
        ) : null}
        <span className="spacer" />
        <ModelPicker
          providers={p.providers}
          activeProviderId={p.activeProviderId}
          running={p.running}
          openSignal={p.modelMenuSignal}
          onPickProvider={p.onPickProvider}
          onPickModel={p.onPickModel}
          onPickEffort={p.onPickEffort}
          onManage={() => p.onOpenSettings("providers")}
        />
        {/* The mode can change while the agent works; the next operation uses the new mode. */}
        <ModeSelector mode={mode} onChange={p.onSetMode} compact />
        <ContextRing used={p.contextUsed} limit={p.providers.find((x) => x.id === p.activeProviderId)?.contextLimit ?? 0} />
      </div>
      {viewer !== null && (
        <ImageViewer
          images={a.images.map((x) => ({ src: imageSrc(x), name: x.name }))}
          start={viewer}
          onClose={() => setViewer(null)}
          onEdit={(i) => {
            setViewer(null);
            setEditing(i);
          }}
        />
      )}
      {editing !== null && a.images[editing] && (
        <AnnotateDialog
          image={a.images[editing]}
          onCancel={() => setEditing(null)}
          onDone={(img) => {
            p.setAttachments({ ...a, images: a.images.map((x, j) => (j === editing ? img : x)) });
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

/** Switches the active provider. Uses the same settings field the old top-bar select did. */
const PERM_SHORT: Record<PermissionMode, MessageKey> = { ask: "chat.perm.short.ask", allow: "chat.perm.short.allow", deny: "chat.perm.short.deny" };

/** Read-only summary of the permission settings; enforcement lives in the main process. */
/** The "+" under the message box: images, the / @ $ # menus, and the permissions (with a summary). */
function PlusMenu(p: { onImages: () => void; onInsert: (ch: "/" | "@" | "$" | "#") => void; onPermissions: () => void; permissions: ToolPermissions }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useDismiss(box, open, () => setOpen(false));
  const risky = p.permissions.writeFiles === "allow" || p.permissions.runCommands === "allow";
  const pick = (f: () => void) => () => {
    setOpen(false);
    f();
  };
  const items: Array<{ icon: string; label: string; hint?: string; run: () => void }> = [
    { icon: "image", label: t("composer.plus.images"), run: p.onImages },
    { icon: "file", label: t("composer.plus.files"), hint: "@", run: () => p.onInsert("@") },
    { icon: "play", label: t("composer.plus.commands"), hint: "/", run: () => p.onInsert("/") },
    { icon: "spark", label: t("composer.plus.skills"), hint: "$", run: () => p.onInsert("$") },
    { icon: "chat", label: t("composer.plus.conversations"), hint: "#", run: () => p.onInsert("#") },
  ];
  return (
    <div className="picker" ref={box}>
      <button
        className={`plus-btn ${risky ? "risky" : ""}`}
        data-ui="plus"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("composer.plus.label")}
        title={risky ? t("composer.plus.risky") : t("composer.plus.label")}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="plus" size={16} />
      </button>
      {open && (
        <div className="popover picker-menu plus-menu" role="menu">
          {items.map((it) => (
            <button key={it.label} role="menuitem" className="picker-item" onClick={pick(it.run)}>
              <Icon name={it.icon} size={14} />
              <span className="grow">{it.label}</span>
              {it.hint && <kbd className="mono">{it.hint}</kbd>}
            </button>
          ))}
          <div className="popover-sep" />
          <button role="menuitem" className="picker-item" data-ui="permissions" onClick={pick(p.onPermissions)}>
            <Icon name="shield" size={14} />
            <span className="grow minw-0">
              <span className="picker-item-label">{t("chat.perm.label")}</span>
              <span className={`picker-item-model truncate ${risky ? "warn-text" : ""}`}>
                {t("chat.perm.edits", { mode: t(PERM_SHORT[p.permissions.writeFiles]) })} · {t("chat.perm.commands", { mode: t(PERM_SHORT[p.permissions.runCommands]) })}
              </span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}

/* ---------- right-hand agent activity panel ---------- */

export function ActivityPanel(props: {
  session: SessionRecord | null;
  status: AgentStatus;
  running: boolean;
  usage: { input: number; output: number; cost?: number };
  git: GitStatus | null;
  mcp: McpServerStatus[];
  onOpenDiff: (path?: string) => void;
  onRefreshGit: () => void;
  onStop: () => void;
  onClose?: () => void;
  /** Live summary of delegated agents (rendered only while a run has helper agents). */
  agents?: ReactNode;
}) {
  const { t, num, time } = useT();
  const tasks = latestTasks(props.session?.transcript ?? []);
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
            <b>{props.running ? t(statusKey(props.status)) : props.status === "error" ? t(statusKey(props.status)) : t("chat.activity.idle")}</b>
            <span className="spacer" />
            {props.session && (
              <span className={`chip mode-chip mode-${props.session.mode}`} title={t("activity.mode")}>
                <Icon name={`mode-${props.session.mode}`} size={12} /> {t(`chat.mode.${props.session.mode}`)}
              </span>
            )}
            {props.running && (
              <button className="btn danger sm" onClick={props.onStop}>
                <Icon name="stop" size={12} /> {t("chat.stop")}
              </button>
            )}
          </div>
          <div className="stat-grid">
            <div className="stat">
              <b>{tools.length}</b>
              <span>{t("activity.toolCalls")}</span>
            </div>
            <div className="stat">
              <b>
                {counts.failed + counts.denied > 0 ? (
                  <span className="warn-text">{counts.failed + counts.denied}</span>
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
            {props.usage.cost !== undefined && (
              <div className="stat">
                <b dir="ltr">{formatCost(props.usage.cost)}</b>
                <span>{t("activity.cost")}</span>
              </div>
            )}
          </div>
        </div>
        {props.agents}
        {tasks.length > 0 && (
          <div className="section">
            <h4 className="m-0 mb-6">{t("activity.tasks")}</h4>
            <ul className="task-list">
              {tasks.map((task, i) => (
                <li key={i} className={task.status} dir="auto">
                  <span aria-hidden="true">{task.status === "done" ? "✓" : task.status === "in_progress" ? "▸" : "○"}</span> {task.text}
                </li>
              ))}
            </ul>
          </div>
        )}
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
                <div key={f.path} className="tree-row" {...pressable(() => props.onOpenDiff(f.path))} title={t("activity.reviewDiff")}>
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
                <div
                  key={`${tc.id}-${i}`}
                  className="titem"
                  title={[toolSummary(tc.name, tc.input), tc.permission && `${t(`chat.mode.${tc.permission.mode}`)} · ${tc.permission.reason}`].filter(Boolean).join("\n")}
                >
                  <span className={`dot ${tc.status === "running" ? "busy" : tc.status === "ok" ? "ok" : "err"}`} />
                  <span className="tname">{prettyToolName(tc.name)}</span>
                  {tc.permission && <PermissionTag p={tc.permission} />}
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
              <span className={`dot ${stateDot(s.state)}`} />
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

/** How the permission policy settled a tool call: allowed, asked (approved/declined) or blocked. */
function PermissionTag({ p }: { p: PermissionRecord }) {
  const { t } = useT();
  const label =
    p.action === "allow"
      ? t("activity.policy.allow")
      : p.action === "deny"
        ? t("activity.policy.deny")
        : p.approved === true
          ? t("activity.policy.approved")
          : p.approved === false
            ? t("activity.policy.declined")
            : t("activity.policy.ask");
  const tone = p.action === "deny" || p.approved === false ? "err" : p.action === "ask" ? "warn" : "ok";
  return <span className={`perm-tag ${tone} risk-${p.risk}`}>{label}</span>;
}
