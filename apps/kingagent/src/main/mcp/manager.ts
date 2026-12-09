import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { McpServerConfig, McpServerStatus, McpToolInfo, McpTransport, PermissionMode, Settings } from "../../shared/types";
import { checkMcpUrl } from "../../shared/mcpRemote";
import { scrubbedEnv } from "../childEnv";
import { safeCommand } from "../exeResolve";
import { tm } from "../i18n";
import { KingOAuthProvider, hasStoredTokens, startLoopback, type LoopbackListener, type OAuthStore, type StaticOAuthClient } from "./oauth";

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

function staticClientOf(c: McpServerConfig): StaticOAuthClient | undefined {
  if (!c.oauthClientId) return undefined;
  return {
    clientId: c.oauthClientId,
    ...(c.oauthClientSecret ? { clientSecret: c.oauthClientSecret } : {}),
    ...(c.oauthScope ? { scope: c.oauthScope } : {}),
  };
}

function transportOf(c: McpServerConfig): McpTransport {
  return c.transport === "http" ? "http" : "stdio";
}

function fingerprint(c: McpServerConfig): string {
  return transportOf(c) === "http"
    ? JSON.stringify(["http", c.url ?? "", c.headers ?? {}, c.oauth !== false, c.oauthClientId ?? "", c.oauthClientSecret ?? "", c.oauthScope ?? "", c.oauthCallbackPort ?? 0])
    : JSON.stringify([c.command, c.args, c.env ?? {}]);
}

/** A 401 from the server, whichever transport reported it. */
export function isAuthError(err: unknown): boolean {
  if (err instanceof UnauthorizedError) return true;
  const e = err as { code?: unknown; message?: unknown } | null;
  return !!e && (e.code === 401 || (typeof e.message === "string" && /\b401\b|unauthori[sz]ed/i.test(e.message)));
}

/** Errors after which an older SSE-only server is worth trying (Streamable HTTP not offered at that URL). */
function shouldTrySse(err: unknown): boolean {
  if (isAuthError(err)) return false;
  const e = err as { code?: unknown; message?: unknown } | null;
  const code = typeof e?.code === "number" ? e.code : undefined;
  if (code !== undefined) return code === 404 || code === 405 || code === 400;
  return typeof e?.message === "string" && /\b(404|405|400)\b/.test(e.message);
}

export interface McpManagerOptions {
  /** Encrypted storage for OAuth tokens; OAuth sign-in is unavailable without it. */
  oauthStore?: OAuthStore;
  /** Opens the authorization page in the user's browser. */
  openExternal?: (url: string) => Promise<void> | void;
  /** Delays of the automatic reconnects after a local server crashes (empty: never reconnect automatically). */
  reconnectDelaysMs?: readonly number[];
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

async function listAllTools(client: Client, timeout: number): Promise<RawTool[]> {
  const tools: RawTool[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined, { timeout });
    tools.push(...(page.tools as RawTool[]));
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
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

  private readonly signIns = new Map<string, LoopbackListener>();

  constructor(
    private readonly onChange: (status: McpServerStatus[]) => void,
    private readonly clientVersion: string,
    /** Maps a configured server to the process to start (the bundled REA server is resolved here). */
    private readonly resolveLaunch: (cfg: McpServerConfig) => { command: string; args: string[]; env: Record<string, string> },
    private readonly options: McpManagerOptions = {},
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
    if (transportOf(conn.config) === "http") return this.connectHttp(id, conn);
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
    // The server starts in the project folder; on Windows a bare name ("npx") would be looked
    // up there first, so it is resolved through PATH only (see exeResolve.ts).
    const command = safeCommand(launch.command, { env });
    if (!command) {
      conn.state = "error";
      conn.error = tm("main.exec.notFound", { command: launch.command });
      this.emit();
      return;
    }
    const transport = new StdioClientTransport({
      command,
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
      const tools = await listAllTools(client, cfg.startupTimeoutMs);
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
    const delays = this.options.reconnectDelaysMs ?? DEFAULT_RECONNECT_DELAYS_MS;
    const delay = delays[attempt];
    if (delay === undefined) return;
    conn.error = tm("main.mcp.reconnecting", { attempt: attempt + 1, total: delays.length });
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

  /* ---------- remote (HTTP) servers ---------- */

  private oauthEnabled(cfg: McpServerConfig): boolean {
    return cfg.oauth !== false && !!this.options.oauthStore;
  }

  private newClient(id: string, conn: Connection): Client {
    const client = new Client({ name: "kingagent", version: this.clientVersion }, { capabilities: {} });
    client.onclose = () => {
      if (this.connections.get(id) === conn && conn.client === client && conn.state === "connected") {
        conn.state = "error";
        conn.error = tm("main.mcp.disconnected");
        this.emit();
      }
    };
    return client;
  }

  /**
   * Connect to a remote server: Streamable HTTP first, then legacy SSE. Stored
   * OAuth tokens are used (and refreshed) when present; a server that asks for
   * sign-in without stored tokens is marked "needs-auth" and nothing opens.
   */
  private async connectHttp(id: string, conn: Connection, provider?: KingOAuthProvider): Promise<void> {
    const cfg = conn.config;
    const url = checkMcpUrl(cfg.url);
    if (!url.ok) {
      conn.state = "error";
      conn.error = tm(`main.mcp.url.${url.reason}`);
      this.emit();
      return;
    }
    const store = this.options.oauthStore;
    const authProvider =
      provider ??
      (this.oauthEnabled(cfg) && store && hasStoredTokens(store, cfg.id, url.url)
        ? new KingOAuthProvider(cfg.id, url.url, store, `KingAgent ${this.clientVersion}`, undefined, undefined, staticClientOf(cfg))
        : undefined);
    const requestInit: RequestInit = { headers: { ...(cfg.headers ?? {}) } };
    const attempt = async (make: () => Transport): Promise<Client> => {
      const client = this.newClient(id, conn);
      conn.client = client;
      try {
        await client.connect(make(), { timeout: cfg.startupTimeoutMs });
        return client;
      } catch (err) {
        try {
          await client.close();
        } catch {
          /* already closed */
        }
        throw err;
      }
    };
    try {
      let client: Client;
      try {
        client = await attempt(() => new StreamableHTTPClientTransport(new URL(url.url), { authProvider, requestInit }));
      } catch (err) {
        if (!shouldTrySse(err)) throw err;
        client = await attempt(() => new SSEClientTransport(new URL(url.url), { authProvider, requestInit }));
      }
      const tools = await listAllTools(client, cfg.startupTimeoutMs);
      if (this.connections.get(id) !== conn) {
        await client.close().catch(() => {});
        return;
      }
      conn.tools = tools;
      conn.state = "connected";
      conn.error = undefined;
    } catch (err) {
      if (this.connections.get(id) !== conn) return;
      conn.client = null;
      if (isAuthError(err) && this.oauthEnabled(cfg)) {
        conn.state = "needs-auth";
        conn.error = tm("main.mcp.needsSignIn");
      } else if (isAuthError(err)) {
        conn.state = "error";
        conn.error = tm("main.mcp.unauthorized");
      } else {
        conn.state = "error";
        conn.error = (err as Error).message;
      }
    }
    this.emit();
  }

  /**
   * Interactive OAuth sign-in: a loopback listener starts, the authorization
   * page opens in the browser, and the code that comes back is exchanged for
   * tokens. Then the server is connected with them.
   */
  async signIn(id: string): Promise<void> {
    const conn = this.connections.get(id);
    const store = this.options.oauthStore;
    if (!conn || transportOf(conn.config) !== "http") throw new Error(tm("main.mcp.notRemote"));
    if (!store || conn.config.oauth === false) throw new Error(tm("main.mcp.oauthUnavailable"));
    if (!conn.config.enabled) throw new Error(tm("main.mcp.enableFirst"));
    const url = checkMcpUrl(conn.config.url);
    if (!url.ok) throw new Error(tm(`main.mcp.url.${url.reason}`));
    this.signIns.get(id)?.close();

    const stored = store.load(id);
    const fixedPort = conn.config.oauthCallbackPort;
    const previousPort = fixedPort ?? (stored?.serverUrl === url.url ? stored.port : undefined);
    let provider!: KingOAuthProvider;
    const listener = await startLoopback(() => provider.expectedState(), previousPort ?? 0, undefined, fixedPort !== undefined);
    this.signIns.set(id, listener);
    try {
      if (previousPort !== undefined && listener.port !== previousPort && stored) {
        // The registered redirect port is taken: register this client again for the new one.
        store.save(id, { ...stored, client: undefined, port: undefined });
      }
      provider = new KingOAuthProvider(
        id,
        url.url,
        store,
        `KingAgent ${this.clientVersion}`,
        listener.port,
        (u) => this.options.openExternal?.(u.toString()),
        staticClientOf(conn.config),
      );
      conn.state = "needs-auth";
      conn.error = tm("main.mcp.signingIn");
      this.emit();

      const transport = new StreamableHTTPClientTransport(new URL(url.url), {
        authProvider: provider,
        requestInit: { headers: { ...(conn.config.headers ?? {}) } },
      });
      const probe = new Client({ name: "kingagent", version: this.clientVersion }, { capabilities: {} });
      try {
        await probe.connect(transport, { timeout: conn.config.startupTimeoutMs });
        // Already authorized (tokens were still valid): nothing to sign in.
        await probe.close().catch(() => {});
      } catch (err) {
        if (!isAuthError(err) || !provider.authorizationUrl) throw err;
        const code = await listener.code;
        await transport.finishAuth(code);
      }
    } catch (err) {
      if (this.connections.get(id) === conn) {
        conn.state = "needs-auth";
        conn.error = (err as Error).message;
        this.emit();
      }
      throw err;
    } finally {
      listener.close();
      if (this.signIns.get(id) === listener) this.signIns.delete(id);
    }
    if (this.connections.get(id) !== conn) return;
    conn.state = "connecting";
    conn.error = undefined;
    this.emit();
    await this.connectHttp(id, conn);
  }

  /** Stop a sign-in that is waiting for the browser. */
  cancelSignIn(id: string): void {
    this.signIns.get(id)?.close();
  }

  /** Forget the server's OAuth tokens and registration, and disconnect it. */
  async signOut(id: string): Promise<void> {
    this.signIns.get(id)?.close();
    this.options.oauthStore?.save(id, undefined);
    await this.restart(id);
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
    for (const l of this.signIns.values()) l.close();
    await Promise.all([...this.connections.keys()].map((id) => this.close(id)));
  }

  private permissionFor(cfg: McpServerConfig, tool: string): PermissionMode {
    return cfg.toolPermissions[tool] ?? this.globalPermission;
  }

  status(): McpServerStatus[] {
    const store = this.options.oauthStore;
    return [...this.connections.values()].map((c) => ({
      id: c.config.id,
      name: c.config.name,
      state: c.state,
      error: c.error,
      stderrTail: [...c.stderrTail],
      transport: transportOf(c.config),
      signedIn:
        transportOf(c.config) === "http" && !!store && checkMcpUrl(c.config.url).ok
          ? hasStoredTokens(store, c.config.id, (checkMcpUrl(c.config.url) as { url: string }).url)
          : undefined,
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
