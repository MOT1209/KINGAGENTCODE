import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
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
import { AboutDialog, ApprovalDialog } from "./dialogs";
import { SettingsDialog } from "./settings";
import { I18nProvider, makeI18n, sessionTitle } from "./i18n";
import { resolveLang } from "../../shared/i18n";
import { isExecutionMode, isModeShortcut, nextMode } from "../../shared/modes";
import type { MessageKey } from "../../shared/i18n";
import { UpdateBanner, useUpdateStatus } from "./updates";
import { McpPanel } from "./mcp";
import { ExplorerPanel, GitPanel, LogsPanel, SessionsPanel } from "./panels";
import { CodeView, DiffView, TerminalPanel } from "./views";

type Side = "explorer" | "sessions" | "git" | "rea" | "mcp" | "logs";
type CenterTab =
  | { id: "chat"; kind: "chat" }
  | { id: string; kind: "file"; title: string; file: FileContent }
  | { id: string; kind: "diff"; title: string; diff: string }
  | { id: string; kind: "result"; title: string; text: string; isError: boolean };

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
  const [runningIds, setRunningIds] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<AgentStatus>("idle");
  const [usage, setUsage] = useState({ input: 0, output: 0 });
  const [git, setGit] = useState<GitStatus | null>(null);
  const [mcp, setMcp] = useState<McpServerStatus[]>([]);
  const [logs, setLogs] = useState<ToolLogEntry[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [dialog, setDialog] = useState<"settings" | "about" | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [toast, setToast] = useState<{ text: string; error: boolean } | null>(null);
  const [draft, setDraft] = useState("");
  /** Unsaved General-tab values previewed while the Settings dialog is open. */
  const [preview, setPreview] = useState<Partial<Settings> | null>(null);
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
      king.on("log:entry", (e) => setLogs((l) => [...l.slice(-499), e])),
      king.on("approval:request", (req) => {
        setApprovals((q) => (q.some((r) => r.id === req.id) ? q : [...q, req]));
        setStatus("awaiting-approval");
      }),
      // Settled elsewhere (task cancelled, or answered before a reload): close the dialog.
      king.on("approval:resolved", (id) => setApprovals((q) => q.filter((r) => r.id !== id))),
      king.on("agent:event", (ev) => {
        if (ev.type === "status" && ev.sessionId === sessionRef.current?.id) setStatus(ev.status);
        if (ev.type === "usage" && ev.sessionId === sessionRef.current?.id) {
          setUsage((u) => ({ input: u.input + ev.inputTokens, output: u.output + ev.outputTokens }));
        }
        if (ev.type === "transcript" || ev.type === "delta") {
          setSession((s) => (s && s.id === ev.sessionId ? applyEvent(s, ev) : s));
        }
        if (ev.type === "done") {
          setRunningIds((r) => {
            const n = new Set(r);
            n.delete(ev.sessionId);
            return n;
          });
          void refreshGit();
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
    setUsage(record.usage ?? { input: 0, output: 0 });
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
    setStatus("idle");
    setActiveTab("chat");
    setSessions(await king.sessions.list());
    return rec;
  };
  const send = async (text: string, target?: SessionRecord) => {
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

  const dialogs = (
    <>
      {approval && (
        <ApprovalDialog
          request={approval}
          queued={approvals.length - 1}
          onRespond={(a, f) => void respond(a, f)}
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
        <SettingsDialog
          settings={settings}
          info={info}
          update={update}
          onUpdate={setUpdate}
          encryptionAvailable={info?.encryptionAvailable ?? false}
          onPreview={setPreview}
          onClose={() => {
            setPreview(null);
            setDialog(null);
          }}
          onSaved={setSettings}
        />
      )}
      {dialog === "about" && <AboutDialog info={info} update={update} onUpdate={setUpdate} onClose={() => setDialog(null)} />}
      <UpdateBanner status={update} onChange={setUpdate} />
      {toast && <div className={`toast ${toast.error ? "error" : ""}`}>{toast.text}</div>}
    </>
  );

  const topbar = (
    <header className="topbar">
      <LogoMark size={26} />
      <Wordmark />
      <span className="faint" style={{ fontSize: 11.5 }}>
        {t("brand.by", { company: BRAND.company })}
      </span>
      {project && (
        <div className="project" title={project.root}>
          <Icon name="folder" size={14} />
          <b>{project.summary.name}</b>
          {git?.branch && (
            <span className="chip">
              <Icon name="git" size={11} /> {git.branch}
            </span>
          )}
          <button className="icon-btn" style={{ width: 22, height: 22 }} title={t("topbar.switchProject")} onClick={() => void openFolder()}>
            <Icon name="refresh" size={12} />
          </button>
        </div>
      )}
      <span className="spacer" />
      <select
        title={t("topbar.provider")}
        value={settings.activeProviderId}
        onChange={(e) => void saveSettings({ ...settings, activeProviderId: e.target.value })}
      >
        {settings.providers.map((p) => (
          <option key={p.id} value={p.id} disabled={p.disabled && p.id !== settings.activeProviderId}>
            {p.label}
            {p.model ? ` · ${p.model}` : ""}
            {p.disabled ? ` ${t("topbar.providerDisabled")}` : ""}
          </option>
        ))}
      </select>
      {project && (
        <button className={`icon-btn ${terminalOpen ? "active" : ""}`} title={t("topbar.toggleTerminal")} onClick={() => setTerminalOpen((o) => !o)}>
          <Icon name="terminal" />
        </button>
      )}
      <button
        className="icon-btn"
        title={t("topbar.toggleTheme")}
        onClick={() => void saveSettings({ ...settings, theme: settings.theme === "dark" ? "light" : "dark" })}
      >
        <Icon name={settings.theme === "dark" ? "sun" : "moon"} />
      </button>
      <button className="icon-btn" title={t("topbar.settings")} onClick={() => setDialog("settings")}>
        <Icon name="settings" />
      </button>
      <button className="icon-btn" title={t("topbar.about", { name: BRAND.name })} onClick={() => setDialog("about")}>
        <LogoMark size={18} />
      </button>
    </header>
  );

  const statusbar = (
    <footer className="statusbar">
      <span className="brand">
        {BRAND.name} {info?.version}
      </span>
      <span>{t("brand.developedBy", { company: BRAND.company, developer: BRAND.developer })}</span>
      <span className="spacer" />
      <span className="row" style={{ gap: 5 }}>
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
      <div className="shell" style={{ gridTemplateRows: "46px 1fr 24px" }}>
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
                <h3 style={{ marginTop: 18 }}>{t("welcome.recent")}</h3>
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
                <h3 style={{ marginTop: 14 }}>{t("welcome.status")}</h3>
                <div className="row" style={{ marginBottom: 4 }}>
                  <span className={`dot ${provider?.hasSecret || provider?.kind !== "anthropic" ? "ok" : ""}`} />
                  {provider?.label}
                  {provider?.kind === "anthropic" && !provider.hasSecret && <span className="faint">{t("welcome.usesEnvKey")}</span>}
                </div>
                <div className="row">
                  <span className={`dot ${reaServer?.state === "connected" ? "ok" : reaServer?.state === "connecting" ? "busy" : reaServer?.state === "error" ? "err" : ""}`} />
                  {t("welcome.reaStatus", { state: reaServer?.state === "connected" ? t("common.toolsCount", { n: reaServer.tools.length }) : stateWord(reaServer?.state) })}
                </div>
                <button className="btn ghost sm" style={{ marginTop: 10 }} onClick={() => setDialog("settings")}>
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
        return <ExplorerPanel projectName={project.summary.name} selected={tab.kind === "file" ? tab.file.path : null} onOpen={(p) => void openFile(p)} />;
      case "sessions":
        return (
          <SessionsPanel
            sessions={sessions}
            activeId={session?.id ?? null}
            onOpen={(id) => void openSession(id)}
            onNew={() => void newSession()}
            onDelete={async (id) => {
              await king.sessions.delete(id);
              if (session?.id === id) setSession(null);
              setSessions(await king.sessions.list());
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
      default:
        return <div />;
    }
  })();

  return wrap(
    <div className="shell">
      {topbar}
      <div className={`body ${side ? "" : "no-side"}`}>
        <nav className="activitybar">
          {SIDE_ITEMS.map((item) => (
            <button key={item.id} className={side === item.id ? "active" : ""} title={t(item.label)} onClick={() => setSide(side === item.id ? null : item.id)}>
              <Icon name={item.icon} size={20} />
              {item.id === "git" && git?.files.length ? <span className="badge">{git.files.length}</span> : null}
            </button>
          ))}
          <span className="spacer" />
          <button title={t("side.settings")} onClick={() => setDialog("settings")}>
            <Icon name="settings" size={20} />
          </button>
        </nav>
        {side ? sidePanel : <div />}
        <main className="center">
          <div className="tabs">
            {tabs.map((tb) => (
              <div key={tb.id} className={`tab ${tb.id === tab.id ? "active" : ""}`} onClick={() => setActiveTab(tb.id)}>
                <Icon name={tb.kind === "chat" ? "chat" : tb.kind === "diff" ? "diff" : tb.kind === "result" ? "rea" : "file"} size={14} />
                <span className="label" dir="auto">{tb.kind === "chat" ? (session ? sessionTitle(session.title, t) : t("tabs.agent")) : tb.title}</span>
                {tb.kind !== "chat" && (
                  <button
                    className="icon-btn"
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
                providerLabel={provider?.label ?? t("status.noProvider")}
                onSend={(t) => void send(t)}
                onCancel={() => session && void king.sessions.cancel(session.id)}
                onSetMode={(m) => void setMode(m)}
                onCycleMode={cycleMode}
                onApprovePlan={(m) => void approvePlan(m)}
                onRejectPlan={() => void rejectPlan()}
                defaultExecMode={settings && isExecutionMode(settings.defaultSessionMode) ? settings.defaultSessionMode : "manual"}
                modelLabel={provider ? `${provider.label}${provider.model ? ` · ${provider.model}` : ""}` : t("status.noProvider")}
                onNewSession={() => void newSession()}
                draft={draft}
                setDraft={setDraft}
              />
            )}
            {tab.kind === "file" && <CodeView file={tab.file} />}
            {tab.kind === "diff" && <DiffView diff={tab.diff} title={tab.title} />}
            {tab.kind === "result" && (
              <div className="codeview mono">
                <div className="meta" style={{ color: tab.isError ? "var(--err)" : undefined }}>
                  {tab.title}
                  {tab.isError ? t("tabs.toolError") : ""}
                </div>
                <pre style={{ margin: 0, padding: 12, whiteSpace: "pre-wrap" }}>{tab.text}</pre>
              </div>
            )}
          </div>
          {terminalOpen && <TerminalPanel height={260} cwdLabel={project.summary.name} onClose={() => setTerminalOpen(false)} />}
        </main>
        <ActivityPanel
          session={session}
          status={running ? status : status === "error" ? "error" : "idle"}
          running={running}
          usage={usage}
          git={git}
          mcp={mcp}
          onOpenDiff={(p) => void openDiff(p)}
          onRefreshGit={() => void refreshGit()}
          onStop={() => session && void king.sessions.cancel(session.id)}
        />
      </div>
      {statusbar}
      {dialogs}
    </div>,
  );
}
