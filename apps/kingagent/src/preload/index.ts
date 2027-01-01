import { contextBridge, ipcRenderer } from "electron";
import type {
  AgentEvent,
  ApprovalRequest,
  ApprovalResponse,
  AppInfo,
  DirEntry,
  FileContent,
  GitCommit,
  GitStatus,
  McpServerStatus,
  ProjectSummary,
  ProviderConfig,
  ExecutionMode,
  SessionMeta,
  SessionMode,
  SessionRecord,
  Settings,
  ToolLogEntry,
} from "../shared/types";
import type { UpdateStatus } from "../shared/update";
import type { AgentControl, AgentDashboard, AgentDetail } from "../shared/agents";
import type { RegistrySearchResult } from "../shared/mcpRegistry";
import type { RemoteInfo, RemotePairRequest, RemoteStatus, TerminalProfileId, TerminalProfileInfo } from "../shared/types";
import type { ConnectionResult, FreeLlmCatalogScope, FreeLlmCatalogView, FreeTiersResult, ModelTestResult } from "../shared/freellmapi";
import type { CatalogView, ProviderTestResult } from "../shared/modelCatalog";
import type { CustomCommand, SendPayload, SkillInfo } from "../shared/attachments";
import type { ComputerSnapshot } from "../shared/computer";

const invoke = <T>(channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args) as Promise<T>;

interface EventMap {
  "agent:event": [AgentEvent];
  "approval:request": [ApprovalRequest];
  "approval:resolved": [string];
  "mcp:status": [McpServerStatus[]];
  "log:entry": [ToolLogEntry];
  "terminal:data": [number, string];
  "terminal:exit": [number, number];
  "menu:command": [string];
  "update:status": [UpdateStatus];
  "agents:changed": [];
  "computer:changed": [ComputerSnapshot];
  "remote:changed": [];
  "remote:pairRequest": [RemotePairRequest];
}

const api = {
  app: {
    info: () => invoke<AppInfo>("app:info"),
    openExternal: (url: string) => invoke<void>("app:openExternal", url),
    openPath: (which: "logs" | "userData" | "licenses" | "commands" | "skills") => invoke<void>("app:openPath", which),
  },
  updates: {
    status: () => invoke<UpdateStatus>("update:status"),
    check: () => invoke<UpdateStatus>("update:check"),
    download: () => invoke<UpdateStatus>("update:download"),
    install: () => invoke<void>("update:install"),
  },
  settings: {
    get: () => invoke<Settings>("settings:get"),
    update: (s: Settings) => invoke<Settings>("settings:update", s),
    setSecret: (providerId: string, secret: string | null) => invoke<Settings>("settings:setSecret", providerId, secret),
  },
  providers: {
    listModels: (cfg: ProviderConfig) => invoke<string[]>("providers:listModels", cfg),
    detectLocal: () =>
      invoke<Array<{ presetId: string; name: string; baseUrl: string; models: string[] }>>("providers:detectLocal"),
    /** Full catalog with metadata (refreshes; on failure returns the saved copy with refreshError). */
    catalog: (cfg: ProviderConfig) => invoke<CatalogView>("providers:catalog", cfg),
    cachedCatalog: (cfg: ProviderConfig) => invoke<CatalogView | null>("providers:cachedCatalog", cfg),
    testConnection: (cfg: ProviderConfig) => invoke<ProviderTestResult>("providers:testConnection", cfg),
    testModel: (cfg: ProviderConfig) => invoke<ProviderTestResult>("providers:testModel", cfg),
    testTools: (cfg: ProviderConfig) => invoke<ProviderTestResult>("providers:testTools", cfg),
  },
  freellmapi: {
    testConnection: (cfg: ProviderConfig) => invoke<ConnectionResult>("freellmapi:testConnection", cfg),
    fetchModels: (cfg: ProviderConfig, scope: FreeLlmCatalogScope) => invoke<FreeLlmCatalogView>("freellmapi:fetchModels", cfg, scope),
    cachedModels: (cfg: ProviderConfig, scope: FreeLlmCatalogScope) => invoke<FreeLlmCatalogView | null>("freellmapi:cachedModels", cfg, scope),
    readFreeTiers: (cfg: ProviderConfig) => invoke<FreeTiersResult>("freellmapi:readFreeTiers", cfg),
    testModel: (cfg: ProviderConfig) => invoke<ModelTestResult>("freellmapi:testModel", cfg),
  },
  project: {
    open: () => invoke<{ root: string; summary: ProjectSummary } | null>("project:open"),
    openRecent: (dir: string) => invoke<{ root: string; summary: ProjectSummary }>("project:openRecent", dir),
    summary: () => invoke<ProjectSummary>("project:summary"),
    pickTarget: (kind: "file" | "folder") => invoke<string | null>("project:pickTarget", kind),
  },
  fs: {
    listDir: (rel: string) => invoke<DirEntry[]>("fs:listDir", rel),
    findFiles: (query: string) => invoke<string[]>("fs:findFiles", query),
    readFile: (rel: string) => invoke<FileContent>("fs:readFile", rel),
    search: (pattern: string, glob?: string) =>
      invoke<{ hits: Array<{ path: string; line: number; text: string }>; truncated: boolean }>("fs:search", pattern, glob),
  },
  git: {
    status: () => invoke<GitStatus>("git:status"),
    diff: (rel?: string) => invoke<string>("git:diff", rel),
    log: () => invoke<GitCommit[]>("git:log"),
    commitHooks: () => invoke<string[]>("git:commitHooks"),
    commit: (message: string, runHooks = false) => invoke<string>("git:commit", message, runHooks),
    remote: () => invoke<RemoteInfo>("git:remote"),
    createBranch: (name: string) => invoke<void>("git:createBranch", name),
    push: () => invoke<string>("git:push"),
    openPullRequest: () => invoke<string>("git:openPullRequest"),
    discard: (rel: string) => invoke<void>("git:discard", rel),
  },
  commands: {
    list: () => invoke<CustomCommand[]>("commands:list"),
  },
  remote: {
    status: () => invoke<RemoteStatus>("remote:status"),
    pairStart: () => invoke<{ link: string; expiresAt: string }>("remote:pairStart"),
    pairDecide: (id: string, approved: boolean) => invoke<boolean>("remote:pairDecide", id, approved),
    setScopes: (id: string, scopes: string[]) => invoke<boolean>("remote:setScopes", id, scopes),
    revoke: (id: string) => invoke<boolean>("remote:revoke", id),
    disconnectAll: () => invoke<void>("remote:disconnectAll"),
  },
  skills: {
    list: () => invoke<SkillInfo[]>("skills:list"),
  },
  sessions: {
    list: () => invoke<SessionMeta[]>("sessions:list"),
    search: (query: string) => invoke<Array<SessionMeta & { snippet?: string }>>("sessions:search", query),
    export: (id: string) => invoke<boolean>("sessions:export", id),
    create: (mode: SessionMode) => invoke<SessionRecord>("sessions:create", mode),
    load: (id: string) => invoke<{ record: SessionRecord; running: boolean }>("sessions:load", id),
    delete: (id: string) => invoke<void>("sessions:delete", id),
    setMode: (id: string, mode: SessionMode) => invoke<SessionRecord>("sessions:setMode", id, mode),
    send: (id: string, payload: SendPayload | string) => invoke<void>("sessions:send", id, payload),
    cancel: (id: string) => invoke<void>("sessions:cancel", id),
    /** Undo a turn's file changes. With files changed since, nothing happens unless skipChanged is set. */
    undo: (id: string, checkpoint: string, skipChanged = false, commands?: "restore" | "keep") => invoke<{ restored: string[]; changed: string[]; byCommand?: string[]; kept?: string[] }>("sessions:undo", id, checkpoint, skipChanged, commands),
    approvePlan: (id: string, mode: ExecutionMode, message: string) => invoke<void>("sessions:approvePlan", id, mode, message),
    rejectPlan: (id: string) => invoke<SessionRecord>("sessions:rejectPlan", id),
  },
  agents: {
    dashboard: (sessionId: string) => invoke<AgentDashboard>("agents:dashboard", sessionId),
    detail: (sessionId: string, agentId: string) => invoke<AgentDetail | undefined>("agents:detail", sessionId, agentId),
    report: (sessionId: string) => invoke<unknown>("agents:report", sessionId),
    control: (sessionId: string, action: AgentControl, agentId?: string) => invoke<{ ok: boolean; message: string }>("agents:control", sessionId, action, agentId),
  },
  approvals: {
    respond: (res: ApprovalResponse) => invoke<boolean>("approval:respond", res),
    allowAlways: (id: string) => invoke<boolean>("approval:allowAlways", id),
    pending: () => invoke<ApprovalRequest[]>("approval:pending"),
  },
  mcp: {
    status: () => invoke<McpServerStatus[]>("mcp:status"),
    restart: (id: string) => invoke<void>("mcp:restart", id),
    /** Remote server: sign in with OAuth in the browser. Resolves once connected (or rejects). */
    signIn: (id: string) => invoke<void>("mcp:signIn", id),
    cancelSignIn: (id: string) => invoke<void>("mcp:cancelSignIn", id),
    signOut: (id: string) => invoke<void>("mcp:signOut", id),
    /** Search the MCP Registry (Settings → MCP servers → Browse). */
    registrySearch: (query: string, cursor?: string) => invoke<RegistrySearchResult>("mcp:registrySearch", query, cursor),
    callTool: (serverId: string, tool: string, args: Record<string, unknown>) =>
      invoke<{ text: string; isError: boolean }>("mcp:callTool", serverId, tool, args),
  },
  computer: {
    state: () => invoke<ComputerSnapshot>("computer:state"),
    refresh: () => invoke<ComputerSnapshot>("computer:refresh"),
    selectTarget: (windowId: string) => invoke<ComputerSnapshot>("computer:selectTarget", windowId),
    capture: () => invoke<string | null>("computer:capture"),
    screenshot: () => invoke<string | null>("computer:screenshot"),
    /** Phase 5.3: an instant command on the selected window ("scroll down", "مرر لتحت"). */
    instant: (text: string) => invoke<ComputerSnapshot>("computer:instant", text),
    stop: () => invoke<ComputerSnapshot>("computer:stop"),
    reset: () => invoke<ComputerSnapshot>("computer:reset"),
  },
  logs: {
    recent: () => invoke<ToolLogEntry[]>("logs:recent"),
  },
  terminal: {
    /** Installed shells; the first is the default. */
    profiles: (refresh = false) => invoke<TerminalProfileInfo[]>("terminal:profiles", refresh),
    create: (cols: number, rows: number, profile?: TerminalProfileId) => invoke<number>("terminal:create", cols, rows, profile),
    write: (id: number, data: string) => invoke<void>("terminal:write", id, data),
    resize: (id: number, cols: number, rows: number) => invoke<void>("terminal:resize", id, cols, rows),
    kill: (id: number) => invoke<void>("terminal:kill", id),
  },
  on<K extends keyof EventMap>(channel: K, listener: (...args: EventMap[K]) => void): () => void {
    const wrapped = (_e: Electron.IpcRendererEvent, ...args: unknown[]) => listener(...(args as EventMap[K]));
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
};

export type KingApi = typeof api;

contextBridge.exposeInMainWorld("king", api);
