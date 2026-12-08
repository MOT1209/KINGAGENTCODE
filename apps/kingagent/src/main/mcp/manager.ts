import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { McpServerConfig, McpServerStatus, McpToolInfo, PermissionMode, Settings } from "../../shared/types";
import { scrubbedEnv } from "../childEnv";
import { tm } from "../i18n";

interface RawTool {
  name: string;
  description?: string;
  inputSchema: unknown;
}

interface Connection {
  config: McpServerConfig;
  fingerprint: string;
  client: Client | null;
  state: McpServerStatus["state"];
  error?: string;
  tools: RawTool[];
  stderrTail: string[];
  /** Automatic reconnects since the server last ran stably. */
  reconnects: number;
  /** When the connection last became ready (ms since epoch). */
  connectedAt?: number;
}

export interface AgentMcpTool {
  /** Name exposed to the model: `mcp__<server>__<tool>`, at most 64 safe characters. */
  qualifiedName: string;
  serverId: string;
  serverName: string;
  toolName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  permission: PermissionMode;
}

const STDERR_LINES = 200;
/** Waits before each automatic reconnect after a server crashes; then it stays in the error state. */
export const DEFAULT_RECONNECT_DELAYS_MS = [2_000, 5_000, 15_000];
/** A server that ran this long before crashing gets the full set of reconnect attempts again. */
const STABLE_RUN_MS = 5 * 60_000;

export function qualifyToolName(serverId: string, toolName: string): string {
  const safe = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_");
  const full = `mcp__${safe(serverId)}__${safe(toolName)}`;
  if (full.length <= 64) return full;
  const hash = createHash("sha1").update(full).digest("hex").slice(0, 8);
  return `${full.slice(0, 55)}_${hash}`;
}

function fingerprint(c: McpServerConfig): string {
  return JSON.stringify([c.command, c.args, c.env ?? {}]);
}

/** Text rendering of an MCP `CallToolResult` for the agent transcript. */
export function renderToolResult(result: unknown): { text: string; isError: boolean } {
  const r = result as { content?: unknown[]; isError?: boolean; structuredContent?: unknown; toolResult?: unknown };
  const parts: string[] = [];
  for (const item of r.content ?? []) {
    const c = item as { type?: string; text?: string; mimeType?: string; uri?: string; resource?: { uri?: string; text?: string } };
    if (c.type === "text" && typeof c.text === "string") parts.push(c.text);
    else if (c.type === "image") parts.push(`[image ${c.mimeType ?? ""} omitted]`);
    else if (c.type === "audio") parts.push(`[audio ${c.mimeType ?? ""} omitted]`);
    else if (c.type === "resource") parts.push(c.resource?.text ?? `[resource ${c.resource?.uri ?? ""}]`);
    else if (c.type === "resource_link") parts.push(`[resource link ${c.uri ?? ""}]`);
    else parts.push(JSON.stringify(item));
  }
  if (!parts.length && r.structuredContent !== undefined) parts.push(JSON.stringify(r.structuredContent, null, 2));
  if (!parts.length && r.toolResult !== undefined) parts.push(JSON.stringify(r.toolResult, null, 2));
  return { text: parts.join("\n"), isError: r.isError === true };
}

function freshConnection(cfg: McpServerConfig, reconnects = 0): Connection {
  return {
    config: cfg,
    fingerprint: fingerprint(cfg),
    client: null,
    state: cfg.enabled ? "connecting" : "disabled",
    tools: [],
    stderrTail: [],
    reconnects,
  };
}

/** Owns every MCP client connection, including the built-in REA server. */
export class McpManager {
  private readonly connections = new Map<string, Connection>();
  private globalPermission: PermissionMode = "ask";
  private cwd: string | undefined;

  constructor(
    private readonly onChange: (status: McpServerStatus[]) => void,
    private readonly clientVersion: string,
    /** Maps a configured server to the process to start (the bundled REA server is resolved here). */
    private readonly resolveLaunch: (cfg: McpServerConfig) => { command: string; args: string[]; env: Record<string, string> },
    /** Delays of the automatic reconnects after a crash (empty: never reconnect automatically). */
    private readonly reconnectDelaysMs: readonly number[] = DEFAULT_RECONNECT_DELAYS_MS,
  ) {}

  /** Bring connections in line with settings: connect new/changed servers, close removed/disabled ones. */
  async reconcile(settings: Settings, cwd?: string): Promise<void> {
    this.globalPermission = settings.permissions.mcpTools;
    if (cwd) this.cwd = cwd;
    const wanted = new Map(settings.mcpServers.map((s) => [s.id, s]));
    for (const [id, conn] of [...this.connections]) {
      const next = wanted.get(id);
      if (!next || next.enabled !== (conn.state !== "disabled") || fingerprint(next) !== conn.fingerprint) {
        await this.close(id);
      } else {
        conn.config = next; // tool toggles and permissions apply without reconnecting
      }
    }
    const starts: Promise<void>[] = [];
    for (const cfg of settings.mcpServers) {
      if (this.connections.has(cfg.id)) continue;
      this.connections.set(cfg.id, freshConnection(cfg));
      if (cfg.enabled) starts.push(this.connect(cfg.id));
    }
    this.emit();
    await Promise.all(starts);
  }

  async restart(id: string): Promise<void> {
    const conn = this.connections.get(id);
    if (!conn) return;
    const cfg = conn.config;
    await this.close(id);
    this.connections.set(id, freshConnection(cfg));
    this.emit();
    if (cfg.enabled) await this.connect(id);
  }

  private async connect(id: string): Promise<void> {
    const conn = this.connections.get(id);
    if (!conn) return;
    const cfg = conn.config;
    let launch: { command: string; args: string[]; env: Record<string, string> };
    try {
      launch = this.resolveLaunch(cfg);
    } catch (err) {
      conn.state = "error";
      conn.error = (err as Error).message;
      this.emit();
      return;
    }
    // Inherited AI-provider credentials are removed; values configured for this server are added back.
    const env = scrubbedEnv();
    Object.assign(env, launch.env);
    const transport = new StdioClientTransport({
      command: launch.command,
      args: launch.args,
      env,
      cwd: this.cwd,
      stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split(/\r?\n/)) {
        if (!line.trim()) continue;
        conn.stderrTail.push(line);
        if (conn.stderrTail.length > STDERR_LINES) conn.stderrTail.shift();
      }
    });
    const client = new Client({ name: "kingagent", version: this.clientVersion }, { capabilities: {} });
    conn.client = client;
    client.onclose = () => {
      if (this.connections.get(id) === conn && conn.state === "connected") {
        conn.state = "error";
        conn.error = tm("main.mcp.exited");
        this.scheduleReconnect(id, conn);
        this.emit();
      }
    };
    try {
      await client.connect(transport, { timeout: cfg.startupTimeoutMs });
      const tools: RawTool[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: cfg.startupTimeoutMs });
        tools.push(...(page.tools as RawTool[]));
        cursor = page.nextCursor;
      } while (cursor);
      if (this.connections.get(id) !== conn) return; // replaced while starting
      conn.tools = tools;
      conn.state = "connected";
      conn.error = undefined;
      conn.connectedAt = Date.now();
    } catch (err) {
      if (this.connections.get(id) !== conn) return;
      conn.state = "error";
      conn.error = (err as Error).message;
      try {
        await client.close();
      } catch {
        /* already closed */
      }
    }
    this.emit();
  }

  /**
   * After a crash, start the server again a few times with growing waits. A server that
   * ran stably for a while gets all attempts again; one that keeps crashing stays in the
   * error state until the user restarts it. Removing, disabling or restarting it cancels this.
   */
  private scheduleReconnect(id: string, conn: Connection): void {
    const stable = conn.connectedAt !== undefined && Date.now() - conn.connectedAt >= STABLE_RUN_MS;
    const attempt = stable ? 0 : conn.reconnects;
    const delay = this.reconnectDelaysMs[attempt];
    if (delay === undefined) return;
    conn.error = tm("main.mcp.reconnecting", { attempt: attempt + 1, total: this.reconnectDelaysMs.length });
    const timer = setTimeout(() => {
      if (this.connections.get(id) !== conn || !conn.config.enabled) return; // removed, disabled or restarted meanwhile
      const next = freshConnection(conn.config, attempt + 1);
      next.stderrTail = conn.stderrTail; // keep the crash output visible
      this.connections.set(id, next);
      this.emit();
      void this.connect(id);
    }, delay);
    timer.unref?.();
  }

  private async close(id: string): Promise<void> {
    const conn = this.connections.get(id);
    this.connections.delete(id);
    if (!conn?.client) return;
    try {
      await conn.client.close();
    } catch {
      /* the process may already be gone */
    }
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.connections.keys()].map((id) => this.close(id)));
  }

  private permissionFor(cfg: McpServerConfig, tool: string): PermissionMode {
    return cfg.toolPermissions[tool] ?? this.globalPermission;
  }

  status(): McpServerStatus[] {
    return [...this.connections.values()].map((c) => ({
      id: c.config.id,
      name: c.config.name,
      state: c.state,
      error: c.error,
      stderrTail: [...c.stderrTail],
      tools: c.tools.map(
        (t): McpToolInfo => ({
          name: t.name,
          description: t.description ?? "",
          inputSchema: t.inputSchema,
          enabled: !c.config.disabledTools.includes(t.name),
          permission: this.permissionFor(c.config, t.name),
        }),
      ),
    }));
  }

  /** Enabled tools from connected servers, ready to offer to the model. */
  agentTools(): AgentMcpTool[] {
    const out: AgentMcpTool[] = [];
    for (const c of this.connections.values()) {
      if (c.state !== "connected") continue;
      for (const t of c.tools) {
        if (c.config.disabledTools.includes(t.name)) continue;
        const permission = this.permissionFor(c.config, t.name);
        if (permission === "deny") continue;
        const schema =
          t.inputSchema && typeof t.inputSchema === "object"
            ? (t.inputSchema as Record<string, unknown>)
            : { type: "object", properties: {} };
        out.push({
          qualifiedName: qualifyToolName(c.config.id, t.name),
          serverId: c.config.id,
          serverName: c.config.name,
          toolName: t.name,
          description: (t.description ?? "").slice(0, 4000),
          inputSchema: { type: "object", ...schema },
          permission,
        });
      }
    }
    return out;
  }

  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ text: string; isError: boolean }> {
    const conn = this.connections.get(serverId);
    if (!conn?.client || conn.state !== "connected") {
      throw new Error(`MCP server "${serverId}" is not connected.`);
    }
    const result = await conn.client.callTool({ name: toolName, arguments: args }, undefined, {
      signal,
      timeout: 600_000,
      resetTimeoutOnProgress: true,
    });
    return renderToolResult(result);
  }

  private emit(): void {
    this.onChange(this.status());
  }
}
