import type { Orchestrator } from "./orchestrator/orchestrator";
import { AGENT_CONTROLS, type AgentControl } from "../shared/agents";
import fs from "node:fs";
import path from "node:path";
import type { RemoteController } from "./remote/controller";
import type { UpdateController } from "./updater";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import type { ApprovalResponse, AppInfo, ProviderConfig, SessionMode, Settings } from "../shared/types";
import { EXECUTION_MODES, SESSION_MODES } from "../shared/modes";
import { detectLocalServers, listModels } from "./providerTools";
import {
  connectionResultFromError,
  fetchDashboardBudgets,
  freeLlmKeyFor,
  parseFreeLlmDraft,
  sanitizeErrorText,
  testFreeLlmConnection,
  type FreeLlmCatalogCache,
} from "./freellmapi";
import { DASHBOARD_PRICING_SOURCE, type FreeTiersResult, type ModelTestResult } from "../shared/freellmapi";
import { FreeLlmApiSession } from "./agent/providers/freellmapi";
import type { ProviderTestResult } from "../shared/modelCatalog";
import { isApiKind, keyForDraft, parseProviderDraft, testConnection, testSelectedModel, testToolSupport, type ModelCatalogCache } from "./modelDiscovery";
import { testResultFromError } from "./opencode";
import type { AgentManager } from "./agent/manager";
import type { ApprovalBroker } from "./approvals";
import { commitHooks, gitCommitAll, gitDiff, gitDiscard, gitLog, gitStatus, gitCreateBranch, gitPush, gitRemoteInfo } from "./git";
import type { McpManager } from "./mcp/manager";
import { canonicalize } from "./pathGuard";
import { searchRegistry } from "./mcp/registry";
import type { SessionStore } from "./sessions";
import type { SettingsStore } from "./settings";
import type { TerminalManager } from "./terminal";
import type { TerminalProfileId } from "../shared/types";
import { TERMINAL_PROFILE_IDS } from "./terminalProfiles";
import type { ToolLog } from "./toolLog";
import { transcriptMarkdown } from "../shared/transcriptExport";
import { listDir, readWorkspaceFile, searchText, summarizeProject } from "./workspace";
import { AttachmentError, findProjectFiles, listCustomCommands, listSkills, loadConversations, loadSkills, readMentionedFiles, validatePayload } from "./attachments";
import { composeMessage, type MentionedFile, type SendPayload, type TranscriptAttachment } from "../shared/attachments";
import { tm } from "./i18n";
import type { ComputerService } from "./windows/service";

export interface IpcDeps {
  window: () => BrowserWindow | null;
  /** Phone / browser access (off until the user turns it on). */
  remote?: RemoteController;
  updates: UpdateController;
  /** Multi-agent orchestrator (dashboard queries and controls); undefined until it is created. */
  orchestrator: () => Orchestrator | undefined;
  /** Computer Agent (desktop control); absent in tests that do not need it. */
  computer?: ComputerService;
  settings: SettingsStore;
  sessions: SessionStore;
  agent: AgentManager;
  approvals: ApprovalBroker;
  mcp: McpManager;
  log: ToolLog;
  terminals: TerminalManager;
  freellm: FreeLlmCatalogCache;
  /** Catalogs of the other API providers (Anthropic, OpenAI-compatible, OpenCode). */
  catalogs: ModelCatalogCache;
  info: () => AppInfo;
  /** Called after settings are saved (e.g. to rebuild the translated menu). */
  onSettingsSaved?: (saved: Settings) => void;
}

/* ---------- IPC argument validation: the renderer is trusted UI, but every input is still checked. ---------- */

export function str(v: unknown, name: string, max = 4096): string {
  if (typeof v !== "string" || v.length > max) throw new Error(`Invalid ${name}.`);
  return v;
}
export function optStr(v: unknown, name: string, max = 4096): string | undefined {
  return v === undefined || v === null ? undefined : str(v, name, max);
}
export function int(v: unknown, name: string, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new Error(`Invalid ${name}.`);
  return v;
}
/** A window handle as the Computer Workspace sends it: decimal digits only. */
export function windowId(v: unknown): string {
  const s = str(v, "window id", 12);
  if (!/^\d{1,12}$/.test(s)) throw new Error("Invalid window id.");
  return s;
}
export function obj(v: unknown, name: string): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`Invalid ${name}.`);
  return v as Record<string, unknown>;
}
export function oneOf<T extends string>(v: unknown, name: string, allowed: readonly T[]): T {
  if (typeof v !== "string" || !allowed.includes(v as T)) throw new Error(`Invalid ${name}.`);
  return v as T;
}

/** The parts of an IPC event and window that `isTrustedSender` looks at (fakes in tests). */
export interface SenderEvent {
  sender: unknown;
  senderFrame: unknown;
}
export interface SenderWindow {
  isDestroyed(): boolean;
  webContents: { mainFrame: unknown };
}

/**
 * Only the main frame of KingAgent's own window may call into main. The
 * renderer is the app's own UI, but this keeps an embedded frame, a window
 * opened some other way, or a page the window navigated to from reaching
 * file, git, terminal or settings handlers.
 */
export function isTrustedSender(e: SenderEvent, win: SenderWindow | null): boolean {
  if (!win || win.isDestroyed()) return false;
  return e.sender === win.webContents && e.senderFrame != null && e.senderFrame === win.webContents.mainFrame;
}

/** The only bridge between the renderer and the system. Every file path is confined to the open workspace. */
/** What registerIpc gives back: the handlers (for the remote server's allowlist) and the open project. */
export interface IpcRegistry {
  handlers: ReadonlyMap<string, (...args: unknown[]) => unknown>;
  currentRoot: () => string | null;
}

export function registerIpc(d: IpcDeps): IpcRegistry {
  let root: string | null = null;
  const requireRoot = (): string => {
    if (!root) throw new Error(tm("main.ipc.openProjectFirst"));
    return root;
  };
  const openRoot = async (dir: string) => {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(tm("main.ipc.folderNotFound", { dir }));
    root = canonicalize(dir);
    d.settings.addRecentProject(root);
    await d.mcp.reconcile(d.settings.get(), root).catch(() => {});
    return { root, summary: await summarizeProject(root) };
  };
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const handle = (channel: string, fn: (...args: never[]) => unknown) => {
    handlers.set(channel, fn as (...a: unknown[]) => unknown);
    ipcMain.handle(channel, (e, ...args) => {
      if (!isTrustedSender(e, d.window())) throw new Error(tm("main.ipc.untrustedSender"));
      return (fn as (...a: unknown[]) => unknown)(...args);
    });
  };

  handle("app:info", () => d.info());
  handle("update:status", () => d.updates.get());
  handle("update:check", () => d.updates.check());
  handle("update:download", () => d.updates.download());
  handle("update:install", () => d.updates.install());
  handle("app:openExternal", (url: string) => {
    if (typeof url === "string" && /^https:\/\//i.test(url)) return shell.openExternal(url);
    throw new Error(tm("main.ipc.httpsOnly"));
  });
  handle("app:openPath", (whichRaw: unknown) => {
    const which = oneOf(whichRaw, "location", ["logs", "userData", "licenses", "commands", "skills"] as const);
    if (which === "commands" || which === "skills") {
      const dir = path.join(app.getPath("userData"), which);
      fs.mkdirSync(dir, { recursive: true });
      return shell.openPath(dir);
    }
    const target =
      which === "logs"
        ? d.log.filePath()
        : which === "licenses"
          ? app.isPackaged
            ? `${process.resourcesPath}\\licenses`
            : app.getAppPath()
          : app.getPath("userData");
    return which === "logs" ? shell.showItemInFolder(target) : shell.openPath(target);
  });

  handle("settings:get", () => d.settings.get());
  handle("settings:update", async (next: Settings) => {
    const before = d.settings.get().providers.map((p) => p.id);
    const saved = d.settings.update(obj(next, "settings") as unknown as Settings); // normalizeSettings sanitizes fields
    // Forget cached catalogs of providers that were removed.
    const after = new Set(saved.providers.map((p) => p.id));
    if (before.some((id) => !after.has(id))) {
      d.freellm.prune(after);
      d.catalogs.prune(after);
    }
    void d.mcp.reconcile(saved, root ?? undefined);
    d.onSettingsSaved?.(saved);
    return saved;
  });
  handle("settings:setSecret", (providerId: unknown, secret: unknown) => {
    d.settings.setSecret(str(providerId, "provider id", 200), secret === null ? null : str(secret, "secret", 20_000));
    return d.settings.get();
  });

  // The renderer may pass an unsaved draft; the stored secret is looked up here and never leaves main,
  // and it is only released to the base URL that is saved for that provider.
  handle("providers:listModels", (cfgRaw: unknown) => {
    const cfg = obj(cfgRaw, "provider") as unknown as ProviderConfig;
    if (cfg.kind === "freellmapi") {
      const draft = parseFreeLlmDraft(cfgRaw);
      return listModels(draft, freeLlmKey(draft));
    }
    const draft = parseProviderDraft(cfgRaw);
    return listModels(draft, apiKey(draft));
  });
  handle("providers:detectLocal", () => detectLocalServers());

  /* Unified discovery and tests for API providers (Anthropic, OpenAI-compatible, OpenCode Zen / Go). */
  const apiKey = (draft: ProviderConfig) => keyForDraft(d.settings.get().providers, draft, (id) => d.settings.getSecret(id));
  const openCodeResolver = (draft: ProviderConfig, key: string | undefined) => (signal: AbortSignal) => d.catalogs.findModel(draft, key, signal);
  handle("providers:catalog", (raw: unknown) => {
    const draft = parseProviderDraft(raw);
    if (!isApiKind(draft.kind)) throw new Error(tm("main.ipc.noModelList"));
    return d.catalogs.refresh(draft, apiKey(draft));
  });
  handle("providers:cachedCatalog", (raw: unknown) => {
    const draft = parseProviderDraft(raw);
    return isApiKind(draft.kind) ? d.catalogs.cached(draft) : null;
  });
  const unifiedTest = async (raw: unknown, kind: ProviderTestResult["kind"]): Promise<ProviderTestResult> => {
    const draft = parseProviderDraft(raw);
    const started = Date.now();
    let key: string | undefined;
    try {
      key = apiKey(draft);
    } catch (err) {
      return testResultFromError(err, started, kind, draft.model || undefined);
    }
    if (kind === "connection") return testConnection(draft, key, isApiKind(draft.kind) ? d.catalogs : null);
    const opts = { cfg: draft, apiKey: key, openCodeModel: openCodeResolver(draft, key), cwd: app.getPath("temp") };
    return kind === "model" ? testSelectedModel(opts) : testToolSupport(opts);
  };
  // Explicit, user-clicked actions only. Connection is token-free; model and tools send one tiny request.
  handle("providers:testConnection", (raw: unknown) => unifiedTest(raw, "connection"));
  handle("providers:testModel", (raw: unknown) => unifiedTest(raw, "model"));
  handle("providers:testTools", (raw: unknown) => unifiedTest(raw, "tools"));

  /* FreeLLMAPI: the renderer sends a draft; the key stays here and only goes to the saved base URL. */
  const freeLlmKey = (draft: ProviderConfig) => freeLlmKeyFor(d.settings.get().providers, draft, (id) => d.settings.getSecret(id));
  const scopeOf = (v: unknown) => oneOf(v, "catalog scope", ["all", "available"] as const);
  handle("freellmapi:testConnection", async (raw: unknown) => {
    const draft = parseFreeLlmDraft(raw);
    let key: string | undefined;
    try {
      key = freeLlmKey(draft);
    } catch (err) {
      return connectionResultFromError(err);
    }
    const { result, catalog } = await testFreeLlmConnection(draft, key);
    if (catalog) d.freellm.store(draft.id, catalog, "all");
    return result;
  });
  handle("freellmapi:fetchModels", (raw: unknown, scope: unknown) => {
    const draft = parseFreeLlmDraft(raw);
    return d.freellm.refresh(draft, freeLlmKey(draft), scopeOf(scope));
  });
  handle("freellmapi:cachedModels", (raw: unknown, scope: unknown) => {
    const draft = parseFreeLlmDraft(raw);
    return d.freellm.cached(draft.id, draft.baseUrl, scopeOf(scope));
  });
  // "Test selected model": one tiny streamed completion through the FreeLLMAPI session itself,
  // only when the user clicks it. No tools, at most 16 output tokens, never another model.
  handle("freellmapi:testModel", async (raw: unknown): Promise<ModelTestResult> => {
    const draft = parseFreeLlmDraft(raw);
    const key = freeLlmKey(draft);
    const started = Date.now();
    const done = (ok: boolean, message: string, reply?: string): ModelTestResult => ({
      model: draft.model,
      ok,
      message,
      ...(reply !== undefined ? { reply: reply.slice(0, 200) } : {}),
      ms: Date.now() - started,
      checkedAt: new Date().toISOString(),
    });
    const session = new FreeLlmApiSession({ ...draft, maxTokens: 16 }, key, undefined, () => d.freellm.findModel(draft));
    session.addUserMessage("Reply with exactly the word: ok");
    let reply = "";
    try {
      const res = await session.runTurn({
        system: "This is a connectivity check. Reply with exactly the word: ok",
        tools: [],
        cwd: app.getPath("temp"),
        signal: AbortSignal.timeout(60_000),
        cb: { onText: (t) => (reply += t), onThinking: () => {}, onUsage: () => {}, onNotice: () => {} },
      });
      if (!reply.trim()) return done(false, tm("main.test.noText", { model: draft.model, stop: res.stop }), reply);
      return done(true, tm("main.test.answeredFree", { model: draft.model }), reply.trim());
    } catch (err) {
      const e = err as Error;
      return done(false, e.name === "TimeoutError" ? tm("main.test.timeout", { model: draft.model, seconds: 60 }) : sanitizeErrorText(e.message, [key]));
    }
  });
  // Free-tier evidence from FreeLLMAPI's own catalog via the desktop app's local sign-in.
  // The short-lived dashboard session never leaves fetchDashboardBudgets.
  handle("freellmapi:readFreeTiers", async (raw: unknown): Promise<FreeTiersResult> => {
    const draft = parseFreeLlmDraft(raw);
    freeLlmKey(draft); // same rule as the key: only for the saved base URL
    const got = await fetchDashboardBudgets(draft);
    d.freellm.storePricing(draft.id, got);
    const all = d.freellm.cached(draft.id, draft.baseUrl, "all")?.models ?? [];
    const models = all.filter((m) => m.entry === "model");
    return {
      checkedAt: got.checkedAt,
      rows: got.rows.length,
      catalogModels: models.length,
      classified: models.filter((m) => m.pricingSource === DASHBOARD_PRICING_SOURCE).length,
    };
  });

  handle("project:open", async () => {
    const win = d.window();
    const res = win
      ? await dialog.showOpenDialog(win, { title: tm("main.ipc.openProjectTitle"), properties: ["openDirectory"] })
      : await dialog.showOpenDialog({ title: tm("main.ipc.openProjectTitle"), properties: ["openDirectory"] });
    if (res.canceled || !res.filePaths[0]) return null;
    return openRoot(res.filePaths[0]);
  });
  handle("project:openRecent", (dir: unknown) => openRoot(str(dir, "folder")));
  handle("project:summary", async () => summarizeProject(requireRoot()));
  handle("project:pickTarget", async (kindRaw: unknown) => {
    const kind = oneOf(kindRaw, "target kind", ["file", "folder"] as const);
    const win = d.window();
    const opts: Electron.OpenDialogOptions = {
      title: tm(kind === "file" ? "main.ipc.chooseApp" : "main.ipc.chooseAppFolder"),
      properties: [kind === "file" ? "openFile" : "openDirectory"],
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  handle("fs:listDir", (rel: unknown) => listDir(requireRoot(), str(rel, "path")));
  handle("fs:readFile", (rel: unknown) => readWorkspaceFile(requireRoot(), str(rel, "path")));
  handle("fs:search", (pattern: unknown, glob: unknown) =>
    searchText(requireRoot(), str(pattern, "search pattern", 1000), { glob: optStr(glob, "glob", 500), maxResults: 300 }),
  );

  handle("git:status", () => gitStatus(requireRoot()));
  handle("git:diff", (rel: unknown) => gitDiff(requireRoot(), optStr(rel, "path")));
  handle("git:log", () => gitLog(requireRoot()));
  handle("git:commitHooks", () => commitHooks(requireRoot()));
  handle("git:commit", async (messageRaw: unknown, runHooksRaw: unknown) => {
    const message = str(messageRaw, "commit message", 20_000);
    if (!message.trim()) throw new Error(tm("main.ipc.commitMessageRequired"));
    // Hooks are programs from the repository: they run only when the user chose "run hooks".
    const r = await gitCommitAll(requireRoot(), message.trim(), { runHooks: runHooksRaw === true });
    if (r.code !== 0) throw new Error(r.stderr || r.stdout || tm("main.ipc.commitFailed"));
    return r.stdout;
  });
  handle("git:remote", () => gitRemoteInfo(requireRoot()));
  handle("git:createBranch", async (nameRaw: unknown) => {
    const r = await gitCreateBranch(requireRoot(), str(nameRaw, "branch name", 200).trim());
    if (r.code !== 0) throw new Error(r.stderr.trim() || tm("main.ipc.branchFailed"));
  });
  handle("git:push", async () => {
    const r = await gitPush(requireRoot());
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || tm("main.ipc.pushFailed"));
    return r.stdout;
  });
  // The page is computed here from origin's URL; the renderer cannot pass a URL to open.
  handle("git:openPullRequest", async () => {
    const info = await gitRemoteInfo(requireRoot());
    if (!info.prUrl) throw new Error(tm("main.ipc.noPullRequestHost"));
    await shell.openExternal(info.prUrl);
    return info.prUrl;
  });
  handle("git:discard", async (rel: unknown) => {
    const r = await gitDiscard(requireRoot(), str(rel, "path"));
    if (r.code !== 0) throw new Error(r.stderr || tm("main.ipc.discardFailed"));
  });

  handle("sessions:list", () => (root ? d.sessions.list(root) : []));
  // Only these values reach the agent; the renderer cannot invent a wider mode.
  const MODES = SESSION_MODES satisfies readonly SessionMode[];
  handle("sessions:create", (mode: unknown) => d.agent.create(requireRoot(), oneOf(mode, "mode", MODES)));
  handle("sessions:load", (idRaw: unknown) => {
    const id = str(idRaw, "session id", 100);
    return { record: d.agent.load(id), running: d.agent.isRunning(id) };
  });
  handle("sessions:search", (query: unknown) => (root ? d.sessions.search(root, str(query, "search", 200)) : []));
  handle("sessions:export", async (idRaw: unknown) => {
    const id = str(idRaw, "session id", 100);
    const record = d.sessions.load(id);
    if (!record || !root || path.resolve(record.projectPath).toLowerCase() !== path.resolve(root).toLowerCase()) return false;
    const name = record.title.replace(/[<>:"/\\|?*\x00-\x1f]+/g, " ").trim().slice(0, 60) || "conversation";
    const opts = { title: tm("main.export.title"), defaultPath: `${name}.md`, filters: [{ name: "Markdown", extensions: ["md"] }] };
    const win = d.window();
    const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    if (res.canceled || !res.filePath) return false;
    fs.writeFileSync(res.filePath, transcriptMarkdown(record, { user: tm("main.export.you"), agent: "KingAgent" }), "utf8");
    return true;
  });
  handle("sessions:delete", (id: unknown) => d.agent.delete(str(id, "session id", 100)));
  handle("sessions:setMode", (id: unknown, mode: unknown) => d.agent.setMode(str(id, "session id", 100), oneOf(mode, "mode", MODES)));
  const skillsDir = () => path.join(app.getPath("userData"), "skills");
  const bundledSkillsDir = () => (app.isPackaged ? path.join(process.resourcesPath, "skills") : path.join(app.getAppPath(), "skills"));
  handle("sessions:send", async (id: unknown, payloadRaw: unknown) => {
    const sessionId = str(id, "session id", 100);
    let payload: SendPayload;
    try {
      payload = validatePayload(payloadRaw);
    } catch (e) {
      throw new Error(e instanceof AttachmentError && /empty/i.test(e.message) ? tm("main.ipc.messageEmpty") : (e as Error).message, { cause: e });
    }
    const images = payload.images ?? [];
    if (images.length) d.agent.assertImageInput(sessionId);
    // @-mentioned files: read here, inside the project only. With file reading set to "deny"
    // in the permissions, they are named but their content is not sent.
    const mentioned: MentionedFile[] = payload.files?.length
      ? d.settings.get().permissions.readFiles === "deny"
        ? payload.files.map((p) => ({ path: p, note: "reading files is turned off in KingAgent's permissions" }))
        : await readMentionedFiles(requireRoot(), payload.files)
      : [];
    const skills = payload.skills?.length ? loadSkills(root, skillsDir(), payload.skills, bundledSkillsDir()) : [];
    // Earlier conversations: only this project's, never the one being sent to.
    const conversations = loadConversations((cid) => d.sessions.load(cid), root, payload.conversations ?? [], sessionId);
    const text = composeMessage(payload.text, payload.texts, mentioned, skills, conversations);
    const attachments: TranscriptAttachment[] = [
      ...skills.map((k) => ({ kind: "skill" as const, name: k.name })),
      ...conversations.map((c) => ({ kind: "conversation" as const, id: c.id, title: c.title })),
      ...images.map((i) => ({ kind: "image" as const, name: i.name, preview: i.preview })),
      ...(payload.texts ?? []).map((t) => ({ kind: "text" as const, name: t.name, chars: t.text.length })),
      ...mentioned.map((f) => ({ kind: "file" as const, path: f.path, included: f.content !== undefined, ...(f.note ? { note: f.note } : {}) })),
    ];
    // progress arrives as agent:event
    void d.agent.send(sessionId, text, {
      images: images.map((i) => ({ mediaType: i.mediaType, data: i.data })),
      attachments,
      display: (payload.display ?? payload.text).trim(),
    });
  });
  handle("fs:findFiles", (query: unknown) => findProjectFiles(requireRoot(), str(query ?? "", "search", 200)));
  handle("commands:list", () => listCustomCommands(root, path.join(app.getPath("userData"), "commands")));
  handle("skills:list", () => listSkills(root, skillsDir(), bundledSkillsDir()));
  handle("agents:dashboard", (id: unknown) => d.orchestrator()?.dashboard(str(id, "session id", 100)) ?? { enabled: false, run: null });
  handle("agents:detail", (id: unknown, agentId: unknown) => d.orchestrator()?.detail(str(id, "session id", 100), str(agentId, "agent id", 100)));
  handle("agents:report", (id: unknown) => d.orchestrator()?.finalReport(str(id, "session id", 100)));
  handle("agents:control", (id: unknown, action: unknown, agentId: unknown) => {
    const a = str(action, "action", 20);
    if (!(AGENT_CONTROLS as readonly string[]).includes(a)) throw new Error("Invalid action.");
    return d.orchestrator()?.control(str(id, "session id", 100), a as AgentControl, optStr(agentId, "agent id", 100)) ?? { ok: false, message: "Multi-agent mode is not available." };
  });
  handle("sessions:undo", (id: unknown, checkpoint: unknown, skipChanged: unknown, commands: unknown) =>
    d.agent.undoTurn(str(id, "session id", 100), str(checkpoint, "checkpoint", 100), skipChanged === true, commands === "restore" || commands === "keep" ? commands : undefined),
  );
  handle("sessions:cancel", (id: unknown) => d.agent.cancel(str(id, "session id", 100)));
  // Plan approval is its own explicit request; the agent cannot leave plan mode by itself.
  handle("sessions:approvePlan", (id: unknown, mode: unknown, textRaw: unknown) => {
    const text = str(textRaw, "message", 20_000);
    if (!text.trim()) throw new Error(tm("main.ipc.messageEmpty"));
    void d.agent.approvePlan(str(id, "session id", 100), oneOf(mode, "mode", EXECUTION_MODES), text.trim()).catch(() => {
      /* failures after the start are reported in the transcript */
    });
  });
  handle("sessions:rejectPlan", (id: unknown) => d.agent.rejectPlan(str(id, "session id", 100)));

  handle("approval:respond", (resRaw: unknown) => {
    const res = obj(resRaw, "approval response");
    return d.approvals.respond({
      id: str(res.id, "approval id", 100),
      approved: res.approved === true, // anything but an explicit true is a denial
      feedback: optStr(res.feedback, "feedback", 4000),
    } satisfies ApprovalResponse);
  });
  // Not in the remote method list: a paired phone can approve once, never for good.
  handle("approval:allowAlways", (id: unknown) => d.approvals.respondAlways(str(id, "approval id", 100)));
  handle("approval:pending", () => d.approvals.pendingRequests());

  handle("mcp:status", () => d.mcp.status());
  handle("mcp:restart", (id: unknown) => d.mcp.restart(str(id, "server id", 200)));
  handle("mcp:signIn", (id: unknown) => d.mcp.signIn(str(id, "server id", 200)));
  handle("mcp:cancelSignIn", (id: unknown) => d.mcp.cancelSignIn(str(id, "server id", 200)));
  handle("mcp:signOut", (id: unknown) => d.mcp.signOut(str(id, "server id", 200)));
  handle("mcp:registrySearch", (query: unknown, cursor: unknown) =>
    searchRegistry(d.settings.get().mcpRegistryUrl, str(query, "search", 200), optStr(cursor, "cursor", 500)),
  );
  handle("mcp:callTool", async (serverIdRaw: unknown, toolRaw: unknown, argsRaw: unknown) => {
    const serverId = str(serverIdRaw, "server id", 200);
    const tool = str(toolRaw, "tool name", 200);
    const args = argsRaw === undefined || argsRaw === null ? {} : obj(argsRaw, "tool arguments");
    // A manual call from the REA/MCP panel: the user clicked Run, which is the approval.
    const started = Date.now();
    try {
      const res = await d.mcp.callTool(serverId, tool, args ?? {});
      d.log.record({ source: "mcp", server: serverId, tool, input: args, ok: !res.isError, approved: true, output: res.text, durationMs: Date.now() - started });
      return res;
    } catch (err) {
      const message = (err as Error).message;
      d.log.record({ source: "mcp", server: serverId, tool, input: args, ok: false, approved: true, output: message, durationMs: Date.now() - started });
      throw err;
    }
  });

  handle("logs:recent", () => d.log.recent());

  // Computer Workspace: the user's own actions. The renderer never gets OS access, only these.
  const computer = () => {
    if (!d.computer) throw new Error("Computer control is not available.");
    return d.computer;
  };
  handle("computer:state", () => computer().snapshot());
  handle("computer:refresh", async () => {
    await computer().refreshWindows();
    return computer().snapshot();
  });
  handle("computer:selectTarget", (id: unknown) => {
    computer().selectTarget(windowId(id));
    return computer().snapshot();
  });
  handle("computer:capture", () => computer().captureTarget());
  handle("computer:screenshot", () => computer().screenshotDataUrl());
  handle("computer:instant", async (text: unknown) => {
    await computer().runInstant(str(text, "instant command", 100));
    return computer().snapshot();
  });
  handle("computer:stop", () => {
    computer().stop();
    return computer().snapshot();
  });
  handle("computer:reset", () => {
    computer().reset();
    return computer().snapshot();
  });

  handle("terminal:profiles", (refresh: unknown) => d.terminals.profiles(refresh === true).map((p) => ({ id: p.id, file: p.file })));
  handle("terminal:create", (cols: unknown, rows: unknown, profile: unknown) =>
    d.terminals.create(
      root ?? app.getPath("home"),
      int(cols, "columns", 1, 1000),
      int(rows, "rows", 1, 1000),
      typeof profile === "string" && (TERMINAL_PROFILE_IDS as readonly string[]).includes(profile) ? (profile as TerminalProfileId) : undefined,
    ),
  );
  handle("terminal:write", (id: unknown, data: unknown) => d.terminals.write(int(id, "terminal id", 1, 1e9), str(data, "terminal input", 1_000_000)));
  handle("terminal:resize", (id: unknown, cols: unknown, rows: unknown) =>
    d.terminals.resize(int(id, "terminal id", 1, 1e9), int(cols, "columns", 1, 1000), int(rows, "rows", 1, 1000)),
  );
  handle("terminal:kill", (id: unknown) => d.terminals.kill(int(id, "terminal id", 1, 1e9)));

  // Remote access (desktop only: none of these are in the remote allowlist).
  const remote = () => {
    if (!d.remote) throw new Error("Remote access is not available.");
    return d.remote;
  };
  handle("remote:status", () => remote().status());
  handle("remote:pairStart", () => remote().startPairing());
  handle("remote:pairDecide", (id: unknown, approved: unknown) => remote().decidePairing(str(id, "request id", 100), approved === true));
  handle("remote:setScopes", (id: unknown, scopes: unknown) =>
    remote().setScopes(str(id, "device id", 100), Array.isArray(scopes) ? scopes.filter((x): x is string => typeof x === "string") : []),
  );
  handle("remote:revoke", (id: unknown) => remote().revoke(str(id, "device id", 100)));
  handle("remote:disconnectAll", () => remote().disconnectAll());

  return { handlers, currentRoot: () => root };
}
