import { Suspense, lazy, useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type {
  ExecutionMode,
  AgentEvent,
  AgentStatus,
  ApprovalRequest,
  AppInfo,
  FileContent,
  GitStatus,
  McpServerStatus,
  ProjectSummary,
  RemotePairRequest,
  SessionMeta,
  SessionMode,
  SessionRecord,
  Settings,
  ToolLogEntry,
  TranscriptItem,
} from "../../shared/types";
import { ReaPanel } from "../../rea/renderer/ReaPanel";
import { basename, errorText, king } from "./api";
import { BRAND, Icon, LogoMark, Wordmark } from "./brand";
import { ActivityPanel, ChatPanel } from "./chat";
import { NO_ATTACHMENTS, type DraftAttachments } from "./composer";
import { PairRequestDialog } from "./remoteSettings";
import type { SendPayload } from "../../shared/attachments";
import { AboutDialog, ApprovalDialog } from "./dialogs";
import type { SettingsTab } from "./settings";
import { I18nProvider, makeI18n, sessionTitle } from "./i18n";
import { resolveLang } from "../../shared/i18n";
import { isExecutionMode, isModeShortcut, nextMode } from "../../shared/modes";
import type { MessageKey } from "../../shared/i18n";
import { UpdateBanner, useUpdateStatus } from "./updates";
import { McpPanel } from "./mcp";
import { ComputerWorkspacePanel } from "./computer";
import { ExplorerPanel, GitPanel, LogsPanel, SessionsPanel } from "./panels";
import { CodeView, DiffView } from "./views";
import { AgentsActivity, AgentsDashboard, agentCounts, useAgentRun } from "./agents";

// Loaded on first use: the terminal brings xterm.js, and Settings the provider
// catalog and MCP screens. Neither is needed to show the first window.
const SettingsDialog = lazy(() => import("./settings").then((m) => ({ default: m.SettingsDialog })));
const TerminalPanel = lazy(() => import("./terminal").then((m) => ({ default: m.TerminalPanel })));
import { LIMITS, Resizer, useLayoutPrefs, useMediaQuery, pressable } from "./layout";

type Side = "explorer" | "sessions" | "git" | "rea" | "mcp" | "logs" | "computer";
type CenterTab =
  | { id: "chat"; kind: "chat" }
  | { id: string; kind: "file"; title: string; file: FileContent }
  | { id: string; kind: "diff"; title: string; diff: string }
  | { id: string; kind: "result"; title: string; text: string; isError: boolean }
  | { id: "agents"; kind: "agents"; title: string };

interface Project {
  root: string;
  summary: ProjectSummary;
}

const SIDE_ITEMS: Array<{ id: Side; icon: string; label: MessageKey }> = [
  { id: "explorer", icon: "files", label: "side.explorer" },
  { id: "sessions", icon: "history", label: "side.sessions" },
  { id: "git", icon: "git", label: "side.git" },
  { id: "rea", icon: "rea", label: "side.rea" },
  { id: "mcp", icon: "plug", label: "side.mcp" },
  { id: "logs", icon: "logs", label: "side.logs" },
  { id: "computer", icon: "cpu", label: "side.computer" },
];

function applyEvent(record: SessionRecord, ev: AgentEvent): SessionRecord {
  if (ev.type === "transcript") {
    const transcript = record.transcript.slice();
    transcript[ev.index] = ev.item;
    return { ...record, transcript };
  }
  if (ev.type === "delta") {
    const transcript = record.transcript.slice();
    const item = transcript[ev.index];
    if (item && (item.kind === "assistant" || item.kind === "thinking")) {
      transcript[ev.index] = { ...item, text: item.text + ev.text } as TranscriptItem;
    }
    return { ...record, transcript };
  }
  return record;
}

/** Built-in agent tools that can change files on disk. */
const FILE_CHANGING_TOOLS = new Set(["write_file", "edit_file", "run_command", "export_data"]);

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [update, setUpdate] = useUpdateStatus();
  const [project, setProject] = useState<Project | null>(null);
  const [side, setSide] = useState<Side | null>("explorer");
  const [tabs, setTabs] = useState<CenterTab[]>([{ id: "chat", kind: "chat" }]);
  const [activeTab, setActiveTab] = useState("chat");
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [session, setSession] = useState<SessionRecord | null>(null);
  const agentRun = useAgentRun(session?.id ?? null);
  const [runningIds, setRunningIds] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<AgentStatus>("idle");
  const [usage, setUsage] = useState<{ input: number; output: number; cost?: number }>({ input: 0, output: 0 });
  const [contextUsed, setContextUsed] = useState(0);
  const [pairRequest, setPairRequest] = useState<RemotePairRequest | null>(null);
  const [git, setGit] = useState<GitStatus | null>(null);
  const [mcp, setMcp] = useState<McpServerStatus[]>([]);
  const [logs, setLogs] = useState<ToolLogEntry[]>([]);
  /** Bumped when files may have changed outside the explorer (agent tools), so it reloads. */
  const [fsVersion, setFsVersion] = useState(0);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [dialog, setDialog] = useState<"settings" | "about" | null>(null);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | undefined>(undefined);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [toast, setToast] = useState<{ text: string; error: boolean } | null>(null);
  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState<DraftAttachments>(NO_ATTACHMENTS);
  /** Unsaved General-tab values previewed while the Settings dialog is open. */
  const [preview, setPreview] = useState<Partial<Settings> | null>(null);
  const [layout, setLayout] = useLayoutPrefs();
  /** Below 860px the side panel floats over the editor; below 1100px so does the activity panel. */
  const compact = useMediaQuery("(max-width: 859px)");
  const narrow = useMediaQuery("(max-width: 1099px)");
  const [rightOverlay, setRightOverlay] = useState(false);
  const sessionRef = useRef<SessionRecord | null>(null);
  const tabTitleAll = useRef("Δ All changes");
  sessionRef.current = session;

  const notify = useCallback((text: string, error = false) => {
    setToast({ text, error });
    window.setTimeout(() => setToast((t) => (t?.text === text ? null : t)), error ? 7000 : 3500);
  }, []);

  /* ---------- boot ---------- */
  useEffect(() => {
    void king.settings.get().then(setSettings);
    void king.app.info().then(setInfo);
    void king.mcp.status().then(setMcp);
    void king.logs.recent().then(setLogs);
    // Approvals still waiting in the main process survive a renderer reload.
    void king.approvals.pending().then((pending) => {
      if (!pending.length) return;
      setApprovals((q) => [...q, ...pending.filter((p) => !q.some((r) => r.id === p.id))]);
      setStatus("awaiting-approval");
    });
    const offs = [
      king.on("mcp:status", setMcp),
      king.on("log:entry", (e) => {
        setLogs((l) => [...l.slice(-499), e]);
        // A tool may have created, changed or deleted files: the explorer reloads what is open.
        if (e.ok && (FILE_CHANGING_TOOLS.has(e.tool) || e.source !== "builtin")) setFsVersion((v) => v + 1);
      }),
      king.on("remote:pairRequest", (req) => setPairRequest(req)),
      king.on("approval:request", (req) => {
        setApprovals((q) => (q.some((r) => r.id === req.id) ? q : [...q, req]));
        setStatus("awaiting-approval");
      }),
      // Settled elsewhere (task cancelled, or answered before a reload): close the dialog.
      king.on("approval:resolved", (id) => setApprovals((q) => q.filter((r) => r.id !== id))),
      king.on("agent:event", (ev) => {
        if (ev.type === "status" && ev.sessionId === sessionRef.current?.id) setStatus(ev.status);
        if (ev.type === "usage" && ev.sessionId === sessionRef.current?.id) {
          setUsage((u) => ({ input: u.input + ev.inputTokens, output: u.output + ev.outputTokens, cost: ev.cost ?? u.cost }));
          if (ev.contextTokens) setContextUsed(ev.contextTokens);
        }
        if (ev.type === "transcript" || ev.type === "delta") {
          setSession((s) => (s && s.id === ev.sessionId ? applyEvent(s, ev) : s));
        }
        if (ev.type === "title") {
          setSession((s) => (s && s.id === ev.sessionId ? { ...s, title: ev.title } : s));
          setSessions((list) => list.map((x) => (x.id === ev.sessionId ? { ...x, title: ev.title } : x)));
        }
        if (ev.type === "done") {
          setRunningIds((r) => {
            const n = new Set(r);
            n.delete(ev.sessionId);
            return n;
          });
          void refreshGit();
          setFsVersion((v) => v + 1);
          void king.sessions.list().then(setSessions);
        }
      }),
    ];
    return () => offs.forEach((off) => off());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const theme = preview?.theme ?? settings?.theme;
  useEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme;
  }, [theme]);

  const refreshGit = useCallback(async () => {
    try {
      setGit(await king.git.status());
    } catch {
      setGit(null);
    }
  }, []);

  /* ---------- project ---------- */
  const enterProject = useCallback(
    async (p: Project | null) => {
      if (!p) return;
      setProject(p);
      setSession(null);
      setUsage({ input: 0, output: 0 });
      setContextUsed(0);
      setTabs([{ id: "chat", kind: "chat" }]);
      setActiveTab("chat");
      void refreshGit();
      const list = await king.sessions.list();
      setSessions(list);
      if (list[0]) void openSession(list[0].id);
      void king.settings.get().then(setSettings);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const openFolder = useCallback(async () => {
    try {
      await enterProject(await king.project.open());
    } catch (e) {
      notify(errorText(e), true);
    }
  }, [enterProject, notify]);
  const openRecent = async (dir: string) => {
    try {
      await enterProject(await king.project.openRecent(dir));
    } catch (e) {
      notify(errorText(e), true);
    }
  };

  /* ---------- sessions ---------- */
  const openSession = async (id: string) => {
    const { record, running } = await king.sessions.load(id);
    setSession(record);
    setUsage({ ...(record.usage ?? { input: 0, output: 0 }), cost: record.cost });
    setContextUsed(record.contextTokens ?? 0);
    // A task may still be running (e.g. after a reload): keep the Stop button available.
    setRunningIds((r) => {
      const n = new Set(r);
      if (running) n.add(id);
      else n.delete(id);
      return n;
    });
    setStatus(running ? "thinking" : "idle");
    setActiveTab("chat");
  };
  const newSession = async (mode?: SessionMode) => {
    if (!project) return null;
    mode ??= settings?.defaultSessionMode ?? "plan";
    const rec = await king.sessions.create(mode);
    setSession(rec);
    setUsage({ input: 0, output: 0 });
    setContextUsed(0);
    setStatus("idle");
    setActiveTab("chat");
    setSessions(await king.sessions.list());
    return rec;
  };
  const send = async (text: SendPayload | string, target?: SessionRecord) => {
    const s = target ?? session;
    if (!s) return;
    setRunningIds((r) => new Set(r).add(s.id));
    setStatus("thinking");
    try {
      await king.sessions.send(s.id, text);
    } catch (e) {
      notify(errorText(e), true);
      setRunningIds((r) => {
        const n = new Set(r);
        n.delete(s.id);
        return n;
      });
    }
  };
  /** Ask the main process to change the mode (it enforces it); the reply is the session's real mode. */
  const setMode = async (mode: SessionMode) => {
    if (!session) return;
    try {
      const rec = await king.sessions.setMode(session.id, mode);
      setSession((s) => (s && s.id === rec.id ? { ...s, mode: rec.mode, transcript: rec.transcript } : s));
      notify(t("chat.modeChanged", { mode: t(`chat.mode.${rec.mode}`) }));
    } catch (e) {
      notify(errorText(e), true);
    }
  };
  const cycleMode = () => {
    if (session) void setMode(nextMode(session.mode));
  };
  const approvePlan = async (mode: ExecutionMode) => {
    if (!session) return;
    const s = session;
    setRunningIds((r) => new Set(r).add(s.id));
    setStatus("thinking");
    try {
      await king.sessions.approvePlan(s.id, mode, t("chat.approvePlanMessage"));
      setSession((cur) => (cur && cur.id === s.id ? { ...cur, mode } : cur));
    } catch (e) {
      notify(errorText(e), true);
      setRunningIds((r) => {
        const n = new Set(r);
        n.delete(s.id);
        return n;
      });
      setStatus("idle");
    }
  };
  const rejectPlan = async () => {
    if (!session) return;
    try {
      const rec = await king.sessions.rejectPlan(session.id);
      setSession((cur) => (cur && cur.id === rec.id ? { ...cur, transcript: rec.transcript } : cur));
      notify(t("chat.planRejectedToast"));
    } catch (e) {
      notify(errorText(e), true);
    }
  };
  const askAgent = async (prompt: string) => {
    // REA tasks need MCP tools, which plan mode only allows when pre-approved: leave plan for Manual
    // (asks as the settings say). Auto and Accept Edits sessions keep their mode.
    let s = session && !runningIds.has(session.id) ? session : null;
    if (!s) s = await newSession(settings && settings.defaultSessionMode !== "plan" ? settings.defaultSessionMode : "manual");
    else if (s.mode === "plan") {
      const rec = await king.sessions.setMode(s.id, "manual");
      s = { ...s, mode: rec.mode, transcript: rec.transcript };
      setSession(s);
    }
    if (s) await send(prompt, s);
  };

  // Shift+Tab cycles the mode when focus is not in another input, a dialog or the terminal.
  // The composer handles it itself (and marks the event handled).
  const cycleRef = useRef(cycleMode);
  cycleRef.current = cycleMode;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const el = e.target instanceof HTMLElement ? e.target : null;
      const hit = isModeShortcut({
        key: e.key,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        isComposing: e.isComposing,
        target: el && el !== document.body
          ? {
              tagName: el.tagName,
              isContentEditable: el.isContentEditable,
              inTerminal: Boolean(el.closest(".xterm, .terminal-panel")),
              inDialog: Boolean(el.closest("[role=dialog], .overlay, [role=listbox]")),
            }
          : null,
      });
      if (!hit) return;
      e.preventDefault();
      cycleRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ---------- center tabs ---------- */
  const openTab = (tab: CenterTab) => {
    setTabs((t) => (t.some((x) => x.id === tab.id) ? t.map((x) => (x.id === tab.id ? tab : x)) : [...t, tab]));
    setActiveTab(tab.id);
    // On small windows the side panel is an overlay; get it out of the way of what was opened.
    if (compact) setSide(null);
  };
  const closeTab = (id: string) => {
    setTabs((t) => t.filter((x) => x.id !== id));
    if (activeTab === id) setActiveTab("chat");
  };
  const openFile = async (path: string) => {
    try {
      const file = await king.fs.readFile(path);
      openTab({ id: `file:${path}`, kind: "file", title: basename(path), file });
    } catch (e) {
      notify(errorText(e), true);
    }
  };
  const openDiff = async (path?: string) => {
    try {
      const diff = await king.git.diff(path);
      openTab({ id: `diff:${path ?? "*"}`, kind: "diff", title: path ? `Δ ${basename(path)}` : tabTitleAll.current, diff });
    } catch (e) {
      notify(errorText(e), true);
    }
  };

  /* ---------- layout ---------- */
  useEffect(() => {
    if (compact) setSide(null);
  }, [compact]);
  useEffect(() => {
    if (!narrow) setRightOverlay(false);
  }, [narrow]);
  const rightShown = narrow ? rightOverlay : layout.rightOpen;
  // On small windows the side and activity panels are overlays: Escape closes them (after any
  // popover, which handles Escape first and stops it; never while a dialog or approval is open).
  const overlayOpen = (compact && side !== null) || (narrow && rightOverlay);
  const modalOpen = dialog !== null || approvals.length > 0;
  useEffect(() => {
    if (!overlayOpen || modalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      setSide((v) => (compact ? null : v));
      setRightOverlay(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overlayOpen, modalOpen, compact]);
  const toggleRight = () => (narrow ? setRightOverlay((o) => !o) : setLayout({ rightOpen: !layout.rightOpen }));
  const toggleSide = () => setSide((s) => (s ? null : "explorer"));

  /* ---------- keyboard ---------- */
  // Ctrl+N, Ctrl+, Ctrl+O and Ctrl+` are Electron menu accelerators (main/index.ts): not handled here.
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || dialog || approvals.length) return;
    const k = e.key.toLowerCase();
    if (k === "b" && e.altKey) toggleRight();
    else if (k === "b") toggleSide();
    else if (k === "j" && project && !e.altKey) setTerminalOpen((o) => !o);
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  /* ---------- menu ---------- */
  const menuRef = useRef<(cmd: string) => void>(() => {});
  menuRef.current = (cmd: string) => {
    if (cmd === "open-folder") void openFolder();
    else if (cmd === "new-session") void newSession();
    else if (cmd === "settings") setDialog("settings");
    else if (cmd === "about") setDialog("about");
    else if (cmd === "licenses") void king.app.openPath("licenses");
    else if (cmd === "toggle-terminal" && project) setTerminalOpen((o) => !o);
  };
  useEffect(() => king.on("menu:command", (c) => menuRef.current(c)), []);

  const saveSettings = async (next: Settings) => {
    try {
      setSettings(await king.settings.update(next));
    } catch (e) {
      notify(errorText(e), true);
    }
  };

  if (!settings) return null;

  const lang = resolveLang(preview?.language ?? settings.language, info?.systemLocale ?? navigator.language);
  const fontScale = preview?.fontScale ?? settings.fontScale;
  const { t } = makeI18n(lang);
  // Activity-bar badge: running agents, highlighted while any waits for the user's approval.
  const counts = agentCounts(agentRun);
  const agentBadge =
    counts.live > 0 ? (
      <span className={`badge ${counts.waiting ? "warn" : ""}`} role="status" aria-label={t("agents.activity.badge", { live: counts.live, waiting: counts.waiting })}>
        {counts.waiting || counts.live}
      </span>
    ) : null;
  tabTitleAll.current = t("tabs.allChanges");
  const stateWord = (state: string | undefined) => t(`common.status.${state ?? "off"}` as MessageKey);
  const provider = settings.providers.find((p) => p.id === settings.activeProviderId);
  const running = session ? runningIds.has(session.id) : false;
  const approval = approvals[0];
  const reaServer = mcp.find((s) => s.id === "rea");

  const respond = async (approved: boolean, feedback?: string) => {
    if (!approval) return;
    setApprovals((q) => q.filter((r) => r.id !== approval.id));
    if (approvals.length <= 1) setStatus("running-tool");
    await king.approvals.respond({ id: approval.id, approved, feedback });
  };
  const allowAlways = async () => {
    if (!approval) return;
    setApprovals((q) => q.filter((r) => r.id !== approval.id));
    if (approvals.length <= 1) setStatus("running-tool");
    await king.approvals.allowAlways(approval.id);
    // The saved list changed in the main process; a later save from Settings must not drop it.
    setSettings(await king.settings.get());
  };

  const dialogs = (
    <>
      {approval && (
        <ApprovalDialog
          request={approval}
          queued={approvals.length - 1}
          onRespond={(a, f) => void respond(a, f)}
          onAlwaysAllow={() => void allowAlways()}
          onStopTask={
            approval.sessionId
              ? () => {
                  // Declines this request (nothing runs) and stops the task, which settles any other waiting requests.
                  void respond(false, undefined);
                  void king.sessions.cancel(approval.sessionId!);
                }
              : undefined
          }
        />
      )}
      {dialog === "settings" && (
        <Suspense fallback={null}>
          <SettingsDialog
            projectRoot={project?.root}
            settings={settings}
            info={info}
            update={update}
            onUpdate={setUpdate}
            encryptionAvailable={info?.encryptionAvailable ?? false}
            onPreview={setPreview}
            initialTab={settingsTab}
            onClose={() => {
              setPreview(null);
              setSettingsTab(undefined);
              setDialog(null);
            }}
            onSaved={setSettings}
          />
        </Suspense>
      )}
      {dialog === "about" && <AboutDialog info={info} update={update} onUpdate={setUpdate} onClose={() => setDialog(null)} />}
      <UpdateBanner status={update} onChange={setUpdate} />
      <div className="sr-live" aria-live="polite" role="status">
        {toast && !toast.error ? toast.text : ""}
      </div>
      {/* Last, so it is above Settings and every other dialog. */}
      {pairRequest && <PairRequestDialog req={pairRequest} onClose={() => setPairRequest(null)} />}
      {toast && (
        <div className={`toast ${toast.error ? "error" : ""}`} role={toast.error ? "alert" : undefined}>
          {toast.text}
        </div>
      )}
    </>
  );

  const topbar = (
    <header className="topbar">
      <LogoMark size={26} />
      <Wordmark />
      <span className="faint fs-xs topbar-by">
        {t("brand.by", { company: BRAND.company })}
      </span>
      {project && (
        <div className="project" title={project.root} data-ui="project">
          <Icon name="folder" size={14} />
          <b className="truncate">{project.summary.name}</b>
          {git?.branch && (
            <span className="chip branch" title={git.branch} dir="ltr">
              <Icon name="git" size={11} /> {git.branch}
            </span>
          )}
          <button className="icon-btn icon-btn-xs" title={t("topbar.switchProject")} aria-label={t("topbar.switchProject")} onClick={() => void openFolder()}>
            <Icon name="refresh" size={12} />
          </button>
        </div>
      )}
      <span className="spacer" />
      <div className="topbar-actions">
        {project && (
          <>
            <button
              className={`icon-btn ${side ? "active" : ""}`}
              data-ui="toggle-side"
              title={t("topbar.toggleSide")}
              aria-label={t("topbar.toggleSide")}
              aria-pressed={!!side}
              onClick={toggleSide}
            >
              <Icon name="panel-left" size={17} className="flip-rtl" />
            </button>
            <button
              className={`icon-btn ${terminalOpen ? "active" : ""}`}
              data-ui="terminal"
              title={t("topbar.toggleTerminal")}
              aria-label={t("topbar.toggleTerminal")}
              aria-pressed={terminalOpen}
              onClick={() => setTerminalOpen((o) => !o)}
            >
              <Icon name="terminal" size={17} />
            </button>
            <button
              className={`icon-btn ${rightShown ? "active" : ""}`}
              data-ui="toggle-activity"
              title={t("topbar.toggleActivity")}
              aria-label={t("topbar.toggleActivity")}
              aria-pressed={rightShown}
              onClick={toggleRight}
            >
              <Icon name="panel-right" size={17} className="flip-rtl" />
            </button>
            <span className="topbar-sep" />
          </>
        )}
        <button
          className="icon-btn"
          data-ui="theme"
          title={t("topbar.toggleTheme")}
          aria-label={t("topbar.toggleTheme")}
          onClick={() => void saveSettings({ ...settings, theme: settings.theme === "dark" ? "light" : "dark" })}
        >
          <Icon name={settings.theme === "dark" ? "sun" : "moon"} size={17} />
        </button>
        <button className="icon-btn" data-ui="settings" title={t("topbar.settings")} aria-label={t("topbar.settings")} onClick={() => setDialog("settings")}>
          <Icon name="settings" size={17} />
        </button>
        <button className="icon-btn" data-ui="about" title={t("topbar.about", { name: BRAND.name })} aria-label={t("topbar.about", { name: BRAND.name })} onClick={() => setDialog("about")}>
          <LogoMark size={18} />
        </button>
      </div>
    </header>
  );

  const statusbar = (
    <footer className="statusbar">
      <span className="brand">
        {BRAND.name} {info?.version}
      </span>
      <span>{t("brand.developedBy", { company: BRAND.company, developer: BRAND.developer })}</span>
      <span className="spacer" />
      <span className="row gap-4">
        <span className={`dot ${reaServer?.state === "connected" ? "ok" : reaServer?.state === "connecting" ? "busy" : reaServer?.state === "error" ? "err" : ""}`} />
        {reaServer?.state === "connected" ? t("status.reaTools", { n: reaServer.tools.length }) : t("status.rea", { state: stateWord(reaServer?.state) })}
      </span>
      <span dir="auto">{provider ? `${provider.label}${provider.model ? ` · ${provider.model}` : ""}` : t("status.noProvider")}</span>
    </footer>
  );

  const wrap = (node: ReactNode) => (
    <I18nProvider lang={lang} fontScale={fontScale}>
      {node}
    </I18nProvider>
  );

  if (!project) {
    return wrap(
      <div className="shell">
        {topbar}
        <div className="welcome">
          <div className="welcome-card">
            <div className="welcome-hero">
              <LogoMark size={72} />
              <div>
                <h1>
                  <Wordmark />
                </h1>
                <p>{t("brand.tagline")}</p>
              </div>
            </div>
            <div className="welcome-grid">
              <div className="card">
                <h3>{t("welcome.start")}</h3>
                <button className="btn primary" onClick={() => void openFolder()}>
                  <Icon name="folder" size={15} /> {t("welcome.openFolder")}
                </button>
                <h3 className="mt-18">{t("welcome.recent")}</h3>
                <div className="recent">
                  {settings.recentProjects.length === 0 && <span className="faint">{t("welcome.noRecent")}</span>}
                  {settings.recentProjects.map((r) => (
                    <button key={r} onClick={() => void openRecent(r)} title={r}>
                      {basename(r)}
                      <span className="path" dir="ltr">{r}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="card">
                <h3>{t("welcome.howItWorks")}</h3>
                <ol className="steps">
                  <li>{t("welcome.step1")}</li>
                  <li>{t("welcome.step2")}</li>
                  <li>{t("welcome.step3")}</li>
                  <li>{t("welcome.step4")}</li>
                  <li>{t("welcome.step5")}</li>
                </ol>
                <h3 className="mt-14">{t("welcome.status")}</h3>
                <div className="row mb-4">
                  <span className={`dot ${provider?.hasSecret || provider?.kind !== "anthropic" ? "ok" : ""}`} />
                  {provider?.label}
                  {provider?.kind === "anthropic" && !provider.hasSecret && <span className="faint">{t("welcome.usesEnvKey")}</span>}
                </div>
                <div className="row">
                  <span className={`dot ${reaServer?.state === "connected" ? "ok" : reaServer?.state === "connecting" ? "busy" : reaServer?.state === "error" ? "err" : ""}`} />
                  {t("welcome.reaStatus", { state: reaServer?.state === "connected" ? t("common.toolsCount", { n: reaServer.tools.length }) : stateWord(reaServer?.state) })}
                </div>
                <button className="btn ghost sm mt-10" onClick={() => setDialog("settings")}>
                  <Icon name="settings" size={13} /> {t("welcome.configure")}
                </button>
              </div>
            </div>
          </div>
        </div>
        {statusbar}
        {dialogs}
      </div>,
    );
  }

  const tab = tabs.find((t) => t.id === activeTab) ?? tabs[0]!;
  const sidePanel = (() => {
    switch (side) {
      case "explorer":
        return <ExplorerPanel projectName={project.summary.name} selected={tab.kind === "file" ? tab.file.path : null} onOpen={(p) => void openFile(p)} externalVersion={fsVersion} />;
      case "sessions":
        return (
          <SessionsPanel
            sessions={sessions}
            activeId={session?.id ?? null}
            onOpen={(id) => void openSession(id)}
            onNew={() => void newSession()}
            onSearch={king.sessions.search}
            onExport={(id) => void king.sessions.export(id).then((saved) => { if (saved) notify(t("sessions.exported")); }, (e) => notify(errorText(e), true))}
            onDelete={async (id) => {
              try {
                await king.sessions.delete(id);
                if (session?.id === id) setSession(null);
              } catch (e) {
                notify(errorText(e), true);
              }
              setSessions(await king.sessions.list().catch(() => sessions));
            }}
          />
        );
      case "git":
        return <GitPanel status={git} onRefresh={() => void refreshGit()} onOpenDiff={(p) => void openDiff(p)} notify={notify} />;
      case "rea":
        return (
          <ReaPanel
            server={reaServer}
            hasProject
            onAskAgent={(prompt) => void askAgent(prompt)}
            onRestart={() => void king.mcp.restart("rea")}
            onShowResult={(title, text, isError) => openTab({ id: `result:${Date.now()}`, kind: "result", title, text, isError })}
          />
        );
      case "mcp":
        return <McpPanel status={mcp} settings={settings} saveSettings={saveSettings} openSettings={() => setDialog("settings")} notify={notify} />;
      case "logs":
        return <LogsPanel entries={logs} />;
      case "computer":
        return <ComputerWorkspacePanel />;
      default:
        return <div />;
    }
  })();

  return wrap(
    <div className="shell">
      {topbar}
      <div
        className={`body ${side ? "" : "no-side"} ${rightShown ? "" : "no-right"} ${compact ? "compact" : ""} ${narrow ? "narrow" : ""}`}
        style={{ "--side-w": `${layout.sideW}px`, "--right-w": `${layout.rightW}px` } as CSSProperties}
      >
        <nav className="activitybar" aria-label={t("side.explorer")}>
          {SIDE_ITEMS.map((item) => (
            <button
              key={item.id}
              className={side === item.id ? "active" : ""}
              title={t(item.label)}
              aria-label={t(item.label)}
              aria-pressed={side === item.id}
              data-ui={`side-${item.id}`}
              onClick={() => setSide(side === item.id ? null : item.id)}
            >
              <Icon name={item.icon} size={20} />
              {item.id === "git" && git?.files.length ? (
                // More than two digits would cover the icon: the exact count stays in the name.
                <span className="badge" dir="ltr" aria-label={t("git.changes", { n: git.files.length })} title={t("git.changes", { n: git.files.length })}>
                  {git.files.length > 99 ? "99+" : git.files.length}
                </span>
              ) : null}
            </button>
          ))}
          <button
            className={tab.kind === "agents" ? "active" : ""}
            title={t("side.agents")}
            aria-label={t("side.agents")}
            aria-pressed={tab.kind === "agents"}
            data-ui="side-agents"
            onClick={() => openTab({ id: "agents", kind: "agents", title: t("tabs.agents") })}
          >
            <Icon name="cpu" size={20} />
            {agentBadge}
          </button>
          <span className="spacer" />
          <button title={t("side.settings")} aria-label={t("side.settings")} onClick={() => setDialog("settings")}>
            <Icon name="settings" size={20} />
          </button>
        </nav>
        {side && sidePanel}
        {side && compact && <div className="scrim" onClick={() => setSide(null)} />}
        {side && !compact && (
          <Resizer
            className="resizer-side"
            label={t("layout.resizeSide")}
            value={layout.sideW}
            min={LIMITS.sideW[0]}
            max={LIMITS.sideW[1]}
            grow="end"
            scale={fontScale}
            onChange={(v) => setLayout({ sideW: v })}
          />
        )}
        <main className="center">
          <div className="tabs" role="tablist" aria-label={t("tabs.list")}>
            {tabs.map((tb) => (
              <div key={tb.id} className={`tab ${tb.id === tab.id ? "active" : ""}`} {...pressable(() => setActiveTab(tb.id))} role="tab" aria-selected={tb.id === tab.id}>
                <Icon name={tb.kind === "chat" ? "chat" : tb.kind === "diff" ? "diff" : tb.kind === "result" ? "rea" : tb.kind === "agents" ? "cpu" : "file"} size={14} />
                <span className="label" dir="auto">{tb.kind === "chat" ? (session ? sessionTitle(session.title, t) : t("tabs.agent")) : tb.kind === "agents" ? t("tabs.agents") : tb.title}</span>
                {tb.kind !== "chat" && (
                  <button
                    className="icon-btn"
                    title={t("layout.closeTab")}
                    aria-label={t("layout.closeTab")}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(tb.id);
                    }}
                  >
                    <Icon name="close" size={12} />
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="tab-content">
            {tab.kind === "chat" && (
              <ChatPanel
                session={session}
                running={running}
                status={status}
                providers={settings.providers}
                activeProviderId={settings.activeProviderId}
                onPickProvider={(id) => void saveSettings({ ...settings, activeProviderId: id })}
                onPickModel={(id, model) =>
                  void saveSettings({ ...settings, activeProviderId: id, providers: settings.providers.map((x) => (x.id === id ? { ...x, model } : x)) })
                }
                onPickEffort={(id, effort) =>
                  void saveSettings({ ...settings, providers: settings.providers.map((x) => (x.id === id ? { ...x, effort } : x)) })
                }
                contextUsed={contextUsed}
                permissions={settings.permissions}
                onOpenSettings={(tab) => {
                  setSettingsTab(tab);
                  setDialog("settings");
                }}
                onSend={(payload) => void send(payload)}
                onNotify={notify}
                onOpenDiff={(path) => void openDiff(path)}
                onUndo={async (checkpoint, skipChanged, commands) => {
                  const nothing = { changed: [], byCommand: [] };
                  if (!session) return nothing;
                  try {
                    const r = await king.sessions.undo(session.id, checkpoint, skipChanged, commands);
                    if ((r.changed.length && !skipChanged) || r.byCommand) return { changed: r.changed, byCommand: r.byCommand ?? [] };
                    notify(t("chat.undoneToast", { n: r.restored.length }));
                    void refreshGit();
                  } catch (err) {
                    notify(errorText(err), true);
                  }
                  return nothing;
                }}
                attachments={attachments}
                setAttachments={setAttachments}
                onCancel={() => session && void king.sessions.cancel(session.id)}
                onSetMode={(m) => void setMode(m)}
                onCycleMode={cycleMode}
                onApprovePlan={(m) => void approvePlan(m)}
                onRejectPlan={() => void rejectPlan()}
                defaultExecMode={settings && isExecutionMode(settings.defaultSessionMode) ? settings.defaultSessionMode : "manual"}
                onNewSession={() => void newSession()}
                draft={draft}
                setDraft={setDraft}
              />
            )}
            {tab.kind === "file" && <CodeView file={tab.file} />}
            {tab.kind === "diff" && <DiffView diff={tab.diff} title={tab.title} />}
            {tab.kind === "agents" && (
              <AgentsDashboard
                sessionId={session?.id ?? null}
                notify={notify}
                onOpenSettings={() => {
                  setSettingsTab("agents");
                  setDialog("settings");
                }}
                onShowResult={(title, text, isError) => openTab({ id: `result:${Date.now()}`, kind: "result", title, text, isError })}
              />
            )}
            {tab.kind === "result" && (
              <div className="codeview mono">
                <div className={`meta ${tab.isError ? "error-text" : ""}`}>
                  {tab.title}
                  {tab.isError ? t("tabs.toolError") : ""}
                </div>
                <pre className="result-text">{tab.text}</pre>
              </div>
            )}
          </div>
          {terminalOpen && (
            <>
              <Resizer
                label={t("layout.resizeTerminal")}
                value={layout.termH}
                min={LIMITS.termH[0]}
                max={LIMITS.termH[1]}
                grow="up"
                scale={fontScale}
                onChange={(v) => setLayout({ termH: v })}
              />
              <Suspense fallback={<div className="terminal-loading faint" style={{ height: layout.termH }} />}>
                <TerminalPanel height={layout.termH} cwdLabel={project.summary.name} onClose={() => setTerminalOpen(false)} />
              </Suspense>
            </>
          )}
        </main>
        {rightShown && !narrow && (
          <Resizer
            className="resizer-right"
            label={t("layout.resizeActivity")}
            value={layout.rightW}
            min={LIMITS.rightW[0]}
            max={LIMITS.rightW[1]}
            grow="start"
            scale={fontScale}
            onChange={(v) => setLayout({ rightW: v })}
          />
        )}
        {rightShown && narrow && <div className="scrim scrim-right" onClick={() => setRightOverlay(false)} />}
        {rightShown && (
        <ActivityPanel
          onClose={toggleRight}
          session={session}
          status={running ? status : status === "error" ? "error" : "idle"}
          running={running}
          usage={usage}
          git={git}
          mcp={mcp}
          onOpenDiff={(p) => void openDiff(p)}
          onRefreshGit={() => void refreshGit()}
          onStop={() => session && void king.sessions.cancel(session.id)}
          agents={<AgentsActivity run={agentRun} onOpen={() => openTab({ id: "agents", kind: "agents", title: t("tabs.agents") })} />}
        />
        )}
      </div>
      {statusbar}
      {dialogs}
    </div>,
  );
}
