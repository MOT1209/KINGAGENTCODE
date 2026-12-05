import fs from "node:fs";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import type { ApprovalResponse, AppInfo, ProviderConfig, SessionMode, Settings } from "../shared/types";
import { detectLocalServers, listModels } from "./providerTools";
import type { AgentManager } from "./agent/manager";
import type { ApprovalBroker } from "./approvals";
import { gitCommitAll, gitDiff, gitDiscard, gitLog, gitStatus } from "./git";
import type { McpManager } from "./mcp/manager";
import { canonicalize } from "./pathGuard";
import type { SessionStore } from "./sessions";
import type { SettingsStore } from "./settings";
import type { TerminalManager } from "./terminal";
import type { ToolLog } from "./toolLog";
import { listDir, readWorkspaceFile, searchText, summarizeProject } from "./workspace";

export interface IpcDeps {
  window: () => BrowserWindow | null;
  settings: SettingsStore;
  sessions: SessionStore;
  agent: AgentManager;
  approvals: ApprovalBroker;
  mcp: McpManager;
  log: ToolLog;
  terminals: TerminalManager;
  info: () => AppInfo;
}

/** The only bridge between the renderer and the system. Every file path is confined to the open workspace. */
export function registerIpc(d: IpcDeps): void {
  let root: string | null = null;
  const requireRoot = (): string => {
    if (!root) throw new Error("Open a project folder first.");
    return root;
  };
  const openRoot = async (dir: string) => {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`Folder not found: ${dir}`);
    root = canonicalize(dir);
    d.settings.addRecentProject(root);
    await d.mcp.reconcile(d.settings.get(), root).catch(() => {});
    return { root, summary: await summarizeProject(root) };
  };
  const handle = (channel: string, fn: (...args: never[]) => unknown) =>
    ipcMain.handle(channel, (_e, ...args) => (fn as (...a: unknown[]) => unknown)(...args));

  handle("app:info", () => d.info());
  handle("app:openExternal", (url: string) => {
    if (typeof url === "string" && /^https:\/\//i.test(url)) return shell.openExternal(url);
    throw new Error("Only https links can be opened.");
  });
  handle("app:openPath", (which: "logs" | "userData" | "licenses") => {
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
    const saved = d.settings.update(next);
    void d.mcp.reconcile(saved, root ?? undefined);
    return saved;
  });
  handle("settings:setSecret", (providerId: string, secret: string | null) => {
    d.settings.setSecret(providerId, secret);
    return d.settings.get();
  });

  // The renderer may pass an unsaved draft; the stored secret is looked up here and never leaves main.
  handle("providers:listModels", (cfg: ProviderConfig) => listModels(cfg, d.settings.getSecret(cfg.id)));
  handle("providers:detectLocal", () => detectLocalServers());

  handle("project:open", async () => {
    const win = d.window();
    const res = win
      ? await dialog.showOpenDialog(win, { title: "Open project folder", properties: ["openDirectory"] })
      : await dialog.showOpenDialog({ title: "Open project folder", properties: ["openDirectory"] });
    if (res.canceled || !res.filePaths[0]) return null;
    return openRoot(res.filePaths[0]);
  });
  handle("project:openRecent", (dir: string) => openRoot(dir));
  handle("project:summary", async () => summarizeProject(requireRoot()));
  handle("project:pickTarget", async (kind: "file" | "folder") => {
    const win = d.window();
    const opts: Electron.OpenDialogOptions = {
      title: kind === "file" ? "Choose an application or binary" : "Choose an application folder",
      properties: [kind === "file" ? "openFile" : "openDirectory"],
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  handle("fs:listDir", (rel: string) => listDir(requireRoot(), rel));
  handle("fs:readFile", (rel: string) => readWorkspaceFile(requireRoot(), rel));
  handle("fs:search", (pattern: string, glob?: string) => searchText(requireRoot(), pattern, { glob, maxResults: 300 }));

  handle("git:status", () => gitStatus(requireRoot()));
  handle("git:diff", (rel?: string) => gitDiff(requireRoot(), rel));
  handle("git:log", () => gitLog(requireRoot()));
  handle("git:commit", async (message: string) => {
    if (typeof message !== "string" || !message.trim()) throw new Error("A commit message is required.");
    const r = await gitCommitAll(requireRoot(), message.trim());
    if (r.code !== 0) throw new Error(r.stderr || r.stdout || "git commit failed");
    return r.stdout;
  });
  handle("git:discard", async (rel: string) => {
    const r = await gitDiscard(requireRoot(), rel);
    if (r.code !== 0) throw new Error(r.stderr || "git discard failed");
  });

  handle("sessions:list", () => (root ? d.sessions.list(root) : []));
  handle("sessions:create", (mode: SessionMode) => d.agent.create(requireRoot(), mode));
  handle("sessions:load", (id: string) => ({ record: d.agent.load(id), running: d.agent.isRunning(id) }));
  handle("sessions:delete", (id: string) => d.agent.delete(id));
  handle("sessions:setMode", (id: string, mode: SessionMode) => d.agent.setMode(id, mode === "plan" ? "plan" : "build"));
  handle("sessions:send", (id: string, text: string) => {
    if (typeof text !== "string" || !text.trim()) throw new Error("Message is empty.");
    void d.agent.send(id, text.trim()); // progress arrives as agent:event
  });
  handle("sessions:cancel", (id: string) => d.agent.cancel(id));

  handle("approval:respond", (res: ApprovalResponse) => d.approvals.respond(res));

  handle("mcp:status", () => d.mcp.status());
  handle("mcp:restart", (id: string) => d.mcp.restart(id));
  handle("mcp:callTool", async (serverId: string, tool: string, args: Record<string, unknown>) => {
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

  handle("terminal:create", (cols: number, rows: number) => d.terminals.create(root ?? app.getPath("home"), cols, rows));
  handle("terminal:write", (id: number, data: string) => d.terminals.write(id, data));
  handle("terminal:resize", (id: number, cols: number, rows: number) => d.terminals.resize(id, cols, rows));
  handle("terminal:kill", (id: number) => d.terminals.kill(id));
}
