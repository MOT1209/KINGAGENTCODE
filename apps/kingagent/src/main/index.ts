import path from "node:path";
import { autoUpdater } from "electron-updater";
import { UpdateController } from "./updater";
import { Notification, app, BrowserWindow, globalShortcut, Menu, powerMonitor, safeStorage, session, shell } from "electron";
import { STOP_SHORTCUT } from "../shared/computer";
import { debuggingSwitches, shouldRefuseDebugging } from "./debugGuard";
import { disposeSharedPowerShellAnalyzer } from "./agent/psAst";
import { ComputerService, setComputerService, setIdleProbe } from "./windows/service";
import { DEFAULT_LIMITS } from "./windows/session";
import { CapabilityRegistry } from "./core/capabilities";
import { registerDocumentCapabilities } from "./documents/capabilities";
import { BUILTIN_TOOLS } from "./agent/tools";
import { defaultDesktopAdapter } from "./windows/adapter";
import { disposeUia } from "./windows/uia";
import type { AppInfo, Settings } from "../shared/types";
import { resolveLang, translate, type MessageKey } from "../shared/i18n";
import { setMainLanguage } from "./i18n";
import { createNotifier } from "./notify";
import { resolveLaunch } from "../rea/main/reaLauncher";
import { AgentManager } from "./agent/manager";
import { Orchestrator } from "./orchestrator/orchestrator";
import { ApprovalBroker } from "./approvals";
import { registerIpc } from "./ipc";
import { RemoteController } from "./remote/controller";
import { FreeLlmCatalogCache } from "./freellmapi";
import { ModelCatalogCache } from "./modelDiscovery";
import { setClientVersion } from "./opencode";
import { McpManager } from "./mcp/manager";
import { SessionStore } from "./sessions";
import { CheckpointStore } from "./checkpoints";
import { renderPdf } from "./documents/renderPdf";
import { BrowserControl } from "./browser/control";
import { ElectronPageDriver } from "./browser/pageDriver";
import { SettingsStore } from "./settings";
import { TerminalManager } from "./terminal";
import { ToolLog } from "./toolLog";

export const BRAND = { name: "KingAgent", company: "Alking.ai", developer: "Rashid" } as const;

let mainWindow: BrowserWindow | null = null;
let splash: BrowserWindow | null = null;

/** Paired phones / browsers; created when the app is ready. */
let remote: RemoteController | null = null;

const send = (channel: string, ...args: unknown[]) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
  // Devices get the events their scopes allow (agent events, approvals); the server filters.
  remote?.broadcast(channel, ...args);
};

function load(win: BrowserWindow, page: "index" | "splash"): void {
  const dev = process.env.ELECTRON_RENDERER_URL;
  if (!app.isPackaged && dev) void win.loadURL(`${dev}/${page}.html`);
  else void win.loadFile(path.join(__dirname, `../renderer/${page}.html`));
}

function windowIcon(): string | undefined {
  return app.isPackaged ? undefined : path.join(app.getAppPath(), "build", "icon.ico");
}

function hardenContents(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    const dev = process.env.ELECTRON_RENDERER_URL;
    if (!(dev && url.startsWith(dev))) event.preventDefault();
  });
}

function createSplash(): void {
  splash = new BrowserWindow({
    width: 460,
    height: 300,
    frame: false,
    resizable: false,
    center: true,
    show: true,
    backgroundColor: "#0A0D14",
    icon: windowIcon(),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  hardenContents(splash);
  load(splash, "splash");
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1040,
    minHeight: 640,
    show: false,
    title: `${BRAND.name} — ${BRAND.company}`,
    backgroundColor: "#0A0D14",
    autoHideMenuBar: true,
    icon: windowIcon(),
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  hardenContents(win);
  const createdAt = Date.now();
  win.once("ready-to-show", () => {
    // Keep the splash up briefly so it does not just flash.
    setTimeout(
      () => {
        win.show();
        splash?.destroy();
        splash = null;
      },
      Math.max(0, 900 - (Date.now() - createdAt)),
    );
  });
  win.on("page-title-updated", (e) => e.preventDefault());
  load(win, "index");
  return win;
}

function buildMenu(language?: Settings["language"]): void {
  const lang = resolveLang(language, app.getLocale());
  const t = (key: MessageKey, vars?: Record<string, string>) => translate(lang, key, vars);
  const menuCommand = (command: string) => () => send("menu:command", command);
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: t("menu.file"),
      submenu: [
        { label: t("menu.openFolder"), accelerator: "CmdOrCtrl+O", click: menuCommand("open-folder") },
        { label: t("menu.newSession"), accelerator: "CmdOrCtrl+N", click: menuCommand("new-session") },
        { type: "separator" },
        { label: t("menu.settings"), accelerator: "CmdOrCtrl+,", click: menuCommand("settings") },
        { type: "separator" },
        { role: "quit", label: t("menu.quit") },
      ],
    },
    {
      label: t("menu.view"),
      submenu: [
        { label: t("menu.toggleTerminal"), accelerator: "CmdOrCtrl+`", click: menuCommand("toggle-terminal") },
        { type: "separator" },
        { role: "reload", label: t("menu.reload") },
        // Developer Tools only in development, or when KINGAGENT_DEVTOOLS=1 is set for support.
        ...(!app.isPackaged || process.env.KINGAGENT_DEVTOOLS === "1"
          ? [{ role: "toggleDevTools", label: t("menu.devTools") } as Electron.MenuItemConstructorOptions]
          : []),
        { type: "separator" },
        { role: "resetZoom", label: t("menu.resetZoom") },
        { role: "zoomIn", label: t("menu.zoomIn") },
        { role: "zoomOut", label: t("menu.zoomOut") },
        { role: "togglefullscreen", label: t("menu.fullscreen") },
      ],
    },
    {
      label: t("menu.help"),
      submenu: [
        { label: t("menu.about", { name: BRAND.name }), click: menuCommand("about") },
        { label: t("menu.licenses"), click: menuCommand("licenses") },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// An unrelated earlier app also named "KingAgent" uses %APPDATA%\KingAgent.
// Keep our settings, secrets, sessions and the single-instance lock separate.
// Must run before requestSingleInstanceLock(), which is tied to userData.
export const USER_DATA_DIR = "KingAgent-Alking";
// KINGAGENT_USER_DATA points the app at a separate profile (UI checks, tests, packaged E2E) so
// it neither touches nor locks the user's data. Packaged builds honour it only together with
// the explicit support switch KINGAGENT_DEVTOOLS=1, which already opens far more than this.
const devUserData = !app.isPackaged || process.env.KINGAGENT_DEVTOOLS === "1" ? process.env.KINGAGENT_USER_DATA : undefined;
app.setPath("userData", devUserData ? path.resolve(devUserData) : path.join(app.getPath("appData"), USER_DATA_DIR));

if (shouldRefuseDebugging(process.argv, app.isPackaged, process.env)) {
  // Quit before any window or IPC exists (see debugGuard.ts).
  console.error(`KingAgent refuses to start with debugging switches: ${debuggingSwitches(process.argv).join(" ")}`);
  app.exit(1);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setName(BRAND.name);
  app.setAppUserModelId("ai.alking.kingagent");

  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  void app.whenReady().then(() => {
    // The renderer never needs camera, microphone, notifications or similar.
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

    const userData = app.getPath("userData");
    const settings = new SettingsStore(userData, {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (s) => safeStorage.encryptString(s),
      decrypt: (b) => safeStorage.decryptString(b),
    });
    const sessions = new SessionStore(path.join(userData, "sessions"));
    const freellm = new FreeLlmCatalogCache(path.join(userData, "freellmapi-catalog.json"));
    const catalogs = new ModelCatalogCache(path.join(userData, "model-catalog.json"));
    setClientVersion(app.getVersion());
    const log = new ToolLog(path.join(userData, "logs"), (entry) => send("log:entry", entry));
    // Held until closed, or the click handler is lost when the object is collected.
    const open = new Set<Notification>();
    const notifier = createNotifier({
      enabled: () => settings.get().notifications !== false && Notification.isSupported(),
      focused: () => mainWindow?.isFocused() ?? false,
      show: (body) => {
        const n = new Notification({ title: BRAND.name, body });
        open.add(n);
        n.on("click", () => {
          if (!mainWindow) return;
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        });
        n.on("close", () => open.delete(n));
        n.show();
      },
    });
    const approvals = new ApprovalBroker(
      (req) => {
        send("approval:request", req);
        if (mainWindow && !mainWindow.isFocused()) mainWindow.flashFrame(true);
        notifier.approval();
      },
      (id) => send("approval:resolved", id),
    );
    const mcp = new McpManager((status) => send("mcp:status", status), app.getVersion(), resolveLaunch, {
      oauthStore: settings.encryptionAvailable()
        ? { load: (id) => settings.loadMcpOAuth(id), save: (id, data) => settings.saveMcpOAuth(id, data) }
        : undefined,
      // Only the authorization page of a server the user is signing in to; https was checked by the provider.
      openExternal: (url) => shell.openExternal(url),
    });
    const orch: { current?: Orchestrator } = {};
    // Computer Agent: one service owns the desktop. Global Stop also cancels the task that held it.
    let stopOwner: (sessionId: string) => void = () => {};
    // One app-wide CapabilityRegistry: built-in tools (with their own metadata), documents and the Computer Agent.
    const capabilities = CapabilityRegistry.fromToolRegistry(BUILTIN_TOOLS);
    registerDocumentCapabilities(capabilities);
    const computer = new ComputerService(defaultDesktopAdapter(), (snap) => send("computer:changed", snap), (id) => stopOwner(id), DEFAULT_LIMITS, capabilities);
    setComputerService(computer);
    setIdleProbe(() => powerMonitor.getSystemIdleTime());
    // Phase 5.3: Global Stop from any app. Only while the agent controls the desktop, so an idle
    // session is never put into the stopped state by a stray key press.
    const stopRegistered = globalShortcut.register(STOP_SHORTCUT, () => {
      const s = computer.snapshot();
      if (s.status === "running" || s.status === "awaiting_approval" || s.ownerSessionId !== null) computer.stop();
    });
    if (!stopRegistered) console.warn(`[computer] global Stop shortcut ${STOP_SHORTCUT} is taken by another app; use the Stop button.`);
    const browser = new BrowserControl(new ElectronPageDriver());
    const agent = new AgentManager({
      autoTitles: true,
      renderPdf,
      skillDirs: { user: path.join(app.getPath("userData"), "skills") },
      browser,
      addMemory: (note, project) => {
        const s = settings.get();
        const add = (old?: string) => [old, `- ${note}`].filter(Boolean).join("\n");
        settings.update(project ? { ...s, projectMemory: { ...s.projectMemory, [project]: add(s.projectMemory?.[project]) } } : { ...s, memory: add(s.memory) });
      },
      allowCommand: (command, project) => {
        const s = settings.get();
        settings.update({ ...s, allowedCommands: { ...s.allowedCommands, [project]: [...(s.allowedCommands?.[project] ?? []), command] } });
      },
      checkpoints: new CheckpointStore(path.join(userData, "checkpoints")),
      systemLocale: () => app.getLocale(),
      sessions,
      approvals,
      log,
      mcp,
      getSettings: () => settings.get(),
      getSecret: (id) => settings.getSecret(id),
      freeLlmModel: (cfg) => freellm.findModel(cfg),
      openCodeModel: (cfg, signal) => catalogs.findModel(cfg, settings.getSecret(cfg.id), signal),
      emit: (event) => {
        send("agent:event", event);
        orch.current?.onSessionEvent(event);
        // A task that ends (completed, failed or cancelled) releases the desktop lock.
        if (event.type === "done") {
          computer.release(event.sessionId);
          notifier.done(event.reason, agent.isDelegated(event.sessionId));
        }
      },
      delegation: (id) => orch.current?.delegation(id),
      turnGate: (info, run, signal) => (orch.current ? orch.current.turnGate(info, run, signal) : run(signal)),
      onSessionStopped: (id) => orch.current?.onMainSessionStopped(id),
      onSessionDeleted: (id) => void orch.current?.onSessionDeleted(id).catch((e) => console.warn("[multi-agent] cleanup after delete failed:", (e as Error).message)),
    });
    stopOwner = (id) => agent.cancel(id);
    // Multi-agent orchestration (off unless Settings.agents.enabled). Agents are ordinary sessions of `agent`,
    // each in its own git worktree under userData; see docs/MULTI_AGENT.md.
    orch.current = new Orchestrator({
      runner: agent,
      getSettings: () => settings.get(),
      isProviderUsable: (p) => !p.disabled && (p.kind === "claude-cli" || p.kind === "acp-agent" || p.authStyle === "none" || (p.kind === "anthropic" && !p.baseUrl) || Boolean(settings.getSecret(p.id))),
      worktreeBase: path.join(userData, "agent-worktrees"),
      runsDir: path.join(userData, "agent-runs"),
      onChange: () => send("agents:changed"),
      requestApproval: async (r, signal) => {
        const res = await approvals.request(
          { kind: r.kind ?? "mcp", title: r.title, detail: r.detail, ...(r.diff ? { diff: r.diff } : {}), ...(r.risk ? { risk: r.risk } : {}), ...(r.kind === "write" ? {} : { tool: "spawn_agent" }), args: r.args, mode: r.mode, sessionId: r.sessionId },
          signal,
        );
        return { approved: res.approved, feedback: res.feedback };
      },
      // Review/integration: check commands run through the normal command policy and approvals.
      integration: {
        stateDir: path.join(userData, "agent-checkpoints"),
        decideWrite: (sessionId, rel) => agent.decideWrite(sessionId, rel),
        runCommand: async (sessionId, command, cwd, signal) => {
          const o = await agent.runToolIn(sessionId, cwd, { id: `verify-${Date.now()}`, name: "run_command", input: { command, reason: "Verify an agent's work before it is integrated." } }, signal);
          return { status: o.status, content: o.content };
        },
      },
    });
    // Restore stored runs: unfinished agents are marked interrupted and never restarted automatically.
    void orch.current
      .recover()
      .then((r) => {
        if (r.runs || r.orphanBranches.length || r.midMerge.length) console.warn(`[multi-agent] recovered ${r.runs} run(s); ${r.interrupted.length} interrupted agent(s); ${r.orphanBranches.length} leftover branch(es); ${r.midMerge.length} unfinished merge(s).`);
      })
      .catch((e) => console.warn("[multi-agent] recovery failed:", (e as Error).message));
    const terminals = new TerminalManager(
      (id, data) => send("terminal:data", id, data),
      (id, code) => send("terminal:exit", id, code),
    );
    const info = (): AppInfo => ({
      name: BRAND.name,
      version: app.getVersion(),
      company: BRAND.company,
      developer: BRAND.developer,
      electron: process.versions.electron,
      node: process.versions.node,
      chrome: process.versions.chrome,
      platform: `${process.platform} ${process.arch}`,
      encryptionAvailable: safeStorage.isEncryptionAvailable(),
      userDataPath: userData,
      systemLocale: app.getLocale(),
    });

    // In-app updates (installed app only): notify, download and install only on the user's click.
    const updates = new UpdateController(app.isPackaged ? autoUpdater : null, (s) => send("update:status", s));

    let menuLanguage = settings.get().language;
    // Main-process messages (errors, notices, approvals) follow the UI language.
    setMainLanguage(resolveLang(menuLanguage, app.getLocale()));
    remote = new RemoteController({
      userData,
      logsDir: path.join(userData, "logs"),
      notify: (channel, ...args) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
      },
      sessionProject: (id) => sessions.load(id)?.projectPath ?? null,
      staticDir: path.join(__dirname, "../renderer"),
    });
    const onSettingsSaved = (saved: Settings) => {
      void remote?.apply(saved.remote);
      if (saved.language === menuLanguage) return;
      menuLanguage = saved.language;
      setMainLanguage(resolveLang(menuLanguage, app.getLocale()));
      buildMenu(menuLanguage);
    };
    const registry = registerIpc({ window: () => mainWindow, orchestrator: () => orch.current, computer, settings, sessions, agent, approvals, mcp, log, terminals, freellm, catalogs, info, updates, onSettingsSaved, remote });
    remote.attach(registry.handlers, registry.currentRoot);
    void remote.apply(settings.get().remote);
    buildMenu(menuLanguage);
    createSplash();
    mainWindow = createMainWindow();
    mainWindow.on("closed", () => {
      // The agent's browser windows must not keep the app running on their own.
      void browser.closeAll().catch(() => undefined);
      mainWindow = null;
    });

    // Start MCP servers (including REA) in the background; the UI shows their status.
    void mcp.reconcile(settings.get(), app.getPath("home"));
    updates.start();

    app.on("before-quit", () => {
      globalShortcut.unregisterAll();
      disposeSharedPowerShellAnalyzer();
      disposeUia();
      updates.stop();
      orch.current?.dispose();
      agent.cancelAll();
      terminals.killAll();
      void mcp.closeAll();
      void remote?.dispose();
    });
  });

  app.on("window-all-closed", () => app.quit());
}
