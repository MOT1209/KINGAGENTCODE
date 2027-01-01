import fs from "node:fs";
import { normalizeSessionMode } from "../shared/modes";
import path from "node:path";
import type { CoreSettings, McpServerConfig, PermissionMode, ProviderConfig, RemoteSettings, Settings, ToolPermissions } from "../shared/types";
import { DEFAULT_CORE_SETTINGS } from "../shared/types";
import { isWorkspaceType } from "../shared/task";
import { cleanHeaders } from "../shared/mcpRemote";
import type { StoredOAuth } from "./mcp/oauth";
import { tm } from "./i18n";
import { isLang } from "../shared/i18n";
import { DEFAULT_AGENT_SETTINGS, normalizeAgentSettings } from "../shared/agents";
import { REA_SERVER_ID, defaultReaServer } from "../rea/shared/reaConfig";
import { FREELLMAPI_PRESET_ID, clampTimeoutMs, normalizeFreeLlmBaseUrl } from "../shared/freellmapi";
import { ANTHROPIC_COMPAT, ANTHROPIC_FULL, DEFAULT_PRESET_IDS, findPreset, providerFromPreset } from "../shared/providerCatalog";

/** Encryption backed by the OS (Electron safeStorage → DPAPI on Windows). */
export interface SecretCipher {
  available(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

export function defaultProviders(): ProviderConfig[] {
  return DEFAULT_PRESET_IDS.map((presetId) => providerFromPreset(findPreset(presetId)!, presetId));
}

/** Fill fields that providers saved by older versions lack. */
export function migrateProvider(p: ProviderConfig): ProviderConfig {
  const out = { ...p };
  if (out.kind === "anthropic" && !out.anthropicFeatures) {
    // Before presets existed every Anthropic provider pointed at api.anthropic.com.
    out.anthropicFeatures = out.baseUrl ? { ...ANTHROPIC_COMPAT } : { ...ANTHROPIC_FULL };
    if (!out.baseUrl) out.presetId ??= "anthropic";
  }
  if (out.kind === "openai-compatible") {
    out.wire ??= "chat-completions";
    out.authStyle ??= "bearer";
  }
  if (out.kind === "acp-agent") out.args = Array.isArray(out.args) ? out.args : [];
  if (out.kind === "freellmapi") {
    out.presetId ??= FREELLMAPI_PRESET_ID;
    out.wire = "chat-completions";
    out.authStyle = "bearer";
    out.requestTimeoutMs = clampTimeoutMs(out.requestTimeoutMs);
    out.autoRefreshModels = out.autoRefreshModels !== false;
    // Store the canonical form; an invalid URL is kept as typed so the UI can show the error.
    const base = normalizeFreeLlmBaseUrl(out.baseUrl);
    if (base.ok) out.baseUrl = base.url;
  }
  if (out.kind === "opencode-zen" || out.kind === "opencode-go") {
    // The endpoint is fixed by the service and each model's catalog entry; nothing user-set may redirect the key.
    out.presetId ??= out.kind;
    out.authStyle = "bearer";
    delete out.baseUrl;
    delete out.wire;
    delete out.extraBody;
  }
  if (out.disabled !== true) delete out.disabled;
  if (out.kind === "claude-cli") {
    if (out.cliPermissionMode !== undefined && !CLI_PERMISSION_MODES.includes(out.cliPermissionMode)) out.cliPermissionMode = "default";
    if (out.cliPath !== undefined && !isSafeCliPath(out.cliPath)) delete out.cliPath;
  }
  return out;
}

const CLI_PERMISSION_MODES = ["default", "acceptEdits", "plan"] as const;

/**
 * The Claude Code CLI starts through the shell on Windows (it is a .cmd shim),
 * so its path may not contain characters the shell would interpret. Spaces and
 * parentheses ("Program Files (x86)") are fine: the path is quoted when started.
 */
export function isSafeCliPath(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= 1024 && !/["'`$&|<>^%;!\r\n\0]/.test(v) && v.trim() === v;
}

const PERMISSION_MODES: readonly PermissionMode[] = ["ask", "allow", "deny"];

function permission(v: unknown, fallback: PermissionMode): PermissionMode {
  return PERMISSION_MODES.includes(v as PermissionMode) ? (v as PermissionMode) : fallback;
}

function permissions(raw: unknown, base: ToolPermissions): ToolPermissions {
  const r = raw && typeof raw === "object" ? (raw as Partial<Record<keyof ToolPermissions, unknown>>) : {};
  return {
    readFiles: permission(r.readFiles, base.readFiles),
    writeFiles: permission(r.writeFiles, base.writeFiles),
    runCommands: permission(r.runCommands, base.runCommands),
    mcpTools: permission(r.mcpTools, base.mcpTools),
    git: permission(r.git, base.git),
    web: permission(r.web, base.web ?? "ask"),
    computerUse: permission(r.computerUse, base.computerUse ?? "ask"),
  };
}

function stringList(v: unknown, max = 256): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, max) : [];
}

function stringMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === "string" && k.trim()) out[k.trim()] = val;
  }
  return out;
}

const MCP_ID = /^[A-Za-z0-9_.-]{1,100}$/;
export const MCP_TIMEOUT_MIN_MS = 5_000;
export const MCP_TIMEOUT_MAX_MS = 600_000;

/** One MCP server entry from settings.json or the UI, with every field checked; null when unusable. */
export function normalizeMcpServer(raw: unknown): McpServerConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !MCP_ID.test(r.id)) return null;
  const isRea = r.id === REA_SERVER_ID;
  const transport = !isRea && r.transport === "http" ? "http" : "stdio";
  const timeout = typeof r.startupTimeoutMs === "number" && Number.isFinite(r.startupTimeoutMs) ? r.startupTimeoutMs : 60_000;
  const toolPermissions: Record<string, PermissionMode> = {};
  for (const [tool, mode] of Object.entries(stringMap(r.toolPermissions))) {
    if (PERMISSION_MODES.includes(mode as PermissionMode)) toolPermissions[tool] = mode as PermissionMode;
  }
  const out: McpServerConfig = {
    id: r.id,
    name: typeof r.name === "string" && r.name.trim() ? r.name.slice(0, 200) : r.id,
    ...(transport === "http" ? { transport } : {}),
    command: typeof r.command === "string" ? r.command.slice(0, 1024) : "",
    args: stringList(r.args),
    enabled: r.enabled === true,
    disabledTools: stringList(r.disabledTools, 5000),
    toolPermissions,
    startupTimeoutMs: Math.min(MCP_TIMEOUT_MAX_MS, Math.max(MCP_TIMEOUT_MIN_MS, Math.round(timeout))),
  };
  const env = stringMap(r.env);
  if (Object.keys(env).length) out.env = env;
  // Only the bundled REA server is built in; no other entry can claim it.
  if (isRea) out.builtin = true;
  if (transport === "http") {
    // Kept as typed (even if invalid) so the UI can show what is wrong; the manager refuses bad URLs.
    out.url = typeof r.url === "string" ? r.url.trim().slice(0, 2048) : "";
    const headers = cleanHeaders(r.headers);
    if (Object.keys(headers).length) out.headers = headers;
    out.oauth = r.oauth !== false;
    if (out.oauth) {
      if (typeof r.oauthClientId === "string" && /^[\x21-\x7e]{1,300}$/.test(r.oauthClientId.trim())) out.oauthClientId = r.oauthClientId.trim();
      if (out.oauthClientId && typeof r.oauthClientSecret === "string" && /^[\x21-\x7e]{1,500}$/.test(r.oauthClientSecret.trim())) {
        out.oauthClientSecret = r.oauthClientSecret.trim();
      }
      if (typeof r.oauthScope === "string" && r.oauthScope.trim() && /^[\x21-\x7e ]{1,2000}$/.test(r.oauthScope.trim())) out.oauthScope = r.oauthScope.trim().replace(/\s+/g, " ");
      if (typeof r.oauthCallbackPort === "number" && Number.isInteger(r.oauthCallbackPort) && r.oauthCallbackPort >= 1024 && r.oauthCallbackPort <= 65535) {
        out.oauthCallbackPort = r.oauthCallbackPort;
      }
    }
  }
  const src = r.source as Record<string, unknown> | undefined;
  if (src && (src.kind === "connector" || src.kind === "registry") && typeof src.id === "string") {
    out.source = { kind: src.kind, id: src.id.slice(0, 300), ...(typeof src.version === "string" ? { version: src.version.slice(0, 100) } : {}) };
  }
  return out;
}

/** Backward-compatible core migration: unknown fields tolerated, no permission expansion. */
export function normalizeCoreSettings(raw: unknown): CoreSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<CoreSettings>;
  const roots: CoreSettings["workspaceRoots"] = {};
  if (r.workspaceRoots && typeof r.workspaceRoots === "object")
    for (const [k, v] of Object.entries(r.workspaceRoots))
      if (isWorkspaceType(k) && typeof v === "string" && v.trim()) roots[k] = v.trim().slice(0, 1024);
  return {
    classificationEnabled: r.classificationEnabled !== false,
    showTaskDomain: r.showTaskDomain !== false,
    workspaceRoots: roots,
  };
}

export function defaultSettings(): Settings {
  return {
    theme: "dark",
    language: "system",
    agentLanguage: "auto",
    fontScale: 1,
    defaultSessionMode: "plan",
    activeProviderId: "anthropic",
    providers: defaultProviders(),
    permissions: {
      readFiles: "allow",
      writeFiles: "ask",
      runCommands: "ask",
      mcpTools: "ask",
      git: "ask",
      computerUse: "ask",
      web: "ask",
    },
    mcpServers: [defaultReaServer()],
    recentProjects: [],
    agents: { ...DEFAULT_AGENT_SETTINGS },
    webSearch: { provider: "none" },
    remote: { ...DEFAULT_REMOTE },
    core: { ...DEFAULT_CORE_SETTINGS },
  };
}

export const DEFAULT_REMOTE: RemoteSettings = { enabled: false, route: "local", port: 47821, hostNames: [] };
const HOST_NAME = /^[a-z0-9.-]{1,253}(?::\d{1,5})?$/i;

export function normalizeRemote(raw: unknown): RemoteSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<RemoteSettings>;
  const port = typeof r.port === "number" && Number.isInteger(r.port) && r.port >= 1024 && r.port <= 65535 ? r.port : DEFAULT_REMOTE.port;
  return {
    enabled: r.enabled === true,
    route: r.route === "tailscale" || r.route === "lan" ? r.route : "local",
    port,
    hostNames: stringList(r.hostNames, 8).filter((h) => HOST_NAME.test(h)).map((h) => h.toLowerCase()),
  };
}

export const MAX_MEMORY = 8_000;

function projectMemory(raw: unknown): { projectMemory?: Record<string, string> } {
  const entries = Object.entries(stringMap(raw))
    .filter(([, note]) => note.trim())
    .slice(-50)
    .map(([root, note]) => [root, note.slice(0, MAX_MEMORY)] as const);
  return entries.length ? { projectMemory: Object.fromEntries(entries) } : {};
}

/** One command per project folder, typed by the user; never read from files of the project. */
function projectChecks(raw: unknown): { projectChecks?: Record<string, string> } {
  const entries = Object.entries(stringMap(raw))
    .map(([root, command]) => [root, command.trim().slice(0, 1_000)] as const)
    .filter(([, command]) => command)
    .slice(-50);
  return entries.length ? { projectChecks: Object.fromEntries(entries) } : {};
}

function allowedCommands(raw: unknown): { allowedCommands?: Record<string, string[]> } {
  const entries = Object.entries(raw && typeof raw === "object" ? raw : {})
    .map(([root, list]) => {
      const commands = (Array.isArray(list) ? list : []).filter((c): c is string => typeof c === "string").map((c) => c.trim()).filter((c) => c && c.length <= 2_000);
      return [root, [...new Set(commands)].slice(-100)] as const;
    })
    .filter(([, commands]) => commands.length)
    .slice(-50);
  return entries.length ? { allowedCommands: Object.fromEntries(entries) } : {};
}

function toolHooks(raw: unknown): { hooks?: import("../shared/types").ToolHook[] } {
  const hooks = (Array.isArray(raw) ? raw : [])
    .flatMap((h) => {
      const { event, tool, command } = (h ?? {}) as { event?: unknown; tool?: unknown; command?: unknown };
      if ((event !== "before" && event !== "after") || typeof tool !== "string" || typeof command !== "string") return [];
      const t = tool.trim();
      const c = command.trim();
      return t && c && t.length <= 200 && c.length <= 1_000 ? [{ event: event as "before" | "after", tool: t, command: c }] : [];
    })
    .slice(0, 50);
  return hooks.length ? { hooks } : {};
}

const amount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1_000_000;

function costSettings(rawPrices: unknown, rawLimit: unknown): { prices?: Record<string, { input: number; output: number }>; costLimit?: number } {
  const prices = Object.entries(rawPrices && typeof rawPrices === "object" ? rawPrices : {})
    .flatMap(([key, p]) => {
      const { input, output } = (p ?? {}) as { input?: unknown; output?: unknown };
      return amount(input) && amount(output) ? [[key, { input, output }] as const] : [];
    })
    .slice(-200);
  return { ...(prices.length ? { prices: Object.fromEntries(prices) } : {}), ...(amount(rawLimit) && rawLimit > 0 ? { costLimit: rawLimit } : {}) };
}

export function normalizeWebSearch(raw: unknown): NonNullable<Settings["webSearch"]> {
  const r = (raw && typeof raw === "object" ? raw : {}) as { provider?: unknown; baseUrl?: unknown };
  const provider = r.provider === "brave" || r.provider === "tavily" || r.provider === "searxng" ? r.provider : "none";
  const baseUrl = provider === "searxng" && typeof r.baseUrl === "string" && /^https?:\/\//i.test(r.baseUrl.trim()) ? r.baseUrl.trim().slice(0, 500) : undefined;
  return { provider, ...(baseUrl ? { baseUrl } : {}) };
}

export const FONT_SCALE_MIN = 0.9;
export const FONT_SCALE_MAX = 1.25;

export function clampFontScale(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : 1;
  return Math.round(Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, n)) * 100) / 100;
}

/** Merge a possibly old or partial settings file onto the current defaults. */
export function normalizeSettings(raw: unknown): Settings {
  const base = defaultSettings();
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Partial<Settings>;
  const saved = Array.isArray(r.providers)
    ? r.providers.filter((p): p is ProviderConfig => !!p && typeof p === "object" && typeof (p as ProviderConfig).id === "string" && typeof (p as ProviderConfig).kind === "string")
    : [];
  const providers = saved.length ? saved : base.providers;
  const servers: McpServerConfig[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(r.mcpServers) ? r.mcpServers : []) {
    const server = normalizeMcpServer(raw);
    if (!server || seen.has(server.id)) continue;
    seen.add(server.id);
    servers.push(server);
  }
  if (!seen.has(REA_SERVER_ID)) servers.unshift(defaultReaServer());
  const settings: Settings = {
    theme: r.theme === "light" ? "light" : "dark",
    language: isLang(r.language) ? r.language : "system",
    agentLanguage: isLang(r.agentLanguage) ? r.agentLanguage : "auto",
    fontScale: clampFontScale(r.fontScale),
    // "build" (before 0.3.3) becomes "manual", which asks exactly as "build" did.
    defaultSessionMode: normalizeSessionMode(r.defaultSessionMode),
    providers: providers.map((p) => {
      const { hasSecret: _ignored, ...rest } = p;
      return migrateProvider(rest);
    }),
    activeProviderId: typeof r.activeProviderId === "string" ? r.activeProviderId : base.activeProviderId,
    permissions: permissions(r.permissions, base.permissions),
    mcpServers: servers,
    ...(typeof r.mcpRegistryUrl === "string" && r.mcpRegistryUrl.trim() ? { mcpRegistryUrl: r.mcpRegistryUrl.trim().slice(0, 500) } : {}),
    recentProjects: stringList(r.recentProjects, 12),
    agents: normalizeAgentSettings(r.agents),
    webSearch: normalizeWebSearch(r.webSearch),
    ...(typeof r.memory === "string" && r.memory.trim() ? { memory: r.memory.slice(0, MAX_MEMORY) } : {}),
    ...projectMemory(r.projectMemory),
    ...projectChecks(r.projectChecks),
    ...allowedCommands(r.allowedCommands),
    ...costSettings(r.prices, r.costLimit),
    ...toolHooks(r.hooks),
    ...(r.notifications === false ? { notifications: false } : {}),
    remote: normalizeRemote(r.remote),
    core: normalizeCoreSettings(r.core),
  };
  if (!settings.providers.some((p) => p.id === settings.activeProviderId)) {
    settings.activeProviderId = settings.providers[0]!.id;
  }
  return settings;
}

/** Key prefixes in secrets.json for a server's encrypted MCP environment, HTTP headers and OAuth tokens. */
const MCP_ENV_PREFIX = "mcp-env:";
const MCP_HEADERS_PREFIX = "mcp-headers:";
const MCP_OAUTH_PREFIX = "mcp-oauth:";
const MCP_CLIENT_SECRET_PREFIX = "mcp-client-secret:";
const MCP_PREFIXES = [MCP_ENV_PREFIX, MCP_HEADERS_PREFIX, MCP_OAUTH_PREFIX, MCP_CLIENT_SECRET_PREFIX];

export class SettingsStore {
  private settings: Settings;
  private secrets: Record<string, string>;
  private readonly settingsFile: string;
  private readonly secretsFile: string;

  constructor(
    dir: string,
    private readonly cipher: SecretCipher,
  ) {
    fs.mkdirSync(dir, { recursive: true });
    this.settingsFile = path.join(dir, "settings.json");
    this.secretsFile = path.join(dir, "secrets.json");
    this.settings = normalizeSettings(readJson(this.settingsFile));
    const secrets = readJson(this.secretsFile);
    this.secrets = secrets && typeof secrets === "object" ? (secrets as Record<string, string>) : {};
    const hadPlaintextEnv = this.settings.mcpServers.some(
      (s) => (s.env && Object.keys(s.env).length > 0) || (s.headers && Object.keys(s.headers).length > 0) || !!s.oauthClientSecret,
    );
    this.restoreMcpEnv();
    // One-time migration: MCP environment values that older versions kept in
    // settings.json move into the encrypted secrets file (written first, so a
    // crash between the two writes cannot lose them).
    if (hadPlaintextEnv && this.cipher.available()) this.persist();
  }

  private decryptJson<T>(key: string): T | undefined {
    const stored = this.secrets[key];
    if (!stored || !this.cipher.available()) return undefined;
    try {
      return JSON.parse(this.cipher.decrypt(Buffer.from(stored, "base64"))) as T;
    } catch {
      // Undecryptable (e.g. copied from another Windows account).
      return undefined;
    }
  }

  /** Merge encrypted MCP environment values and HTTP headers into the in-memory settings. */
  private restoreMcpEnv(): void {
    for (const server of this.settings.mcpServers) {
      const env = this.decryptJson<Record<string, string>>(MCP_ENV_PREFIX + server.id);
      // Values still present in settings.json (older versions) win over the stored copy.
      if (env) server.env = { ...env, ...(server.env ?? {}) };
      if (server.transport === "http") {
        const headers = this.decryptJson<Record<string, unknown>>(MCP_HEADERS_PREFIX + server.id);
        if (headers) server.headers = { ...cleanHeaders(headers), ...(server.headers ?? {}) };
        const secret = this.decryptJson<{ secret?: unknown }>(MCP_CLIENT_SECRET_PREFIX + server.id);
        if (server.oauthClientId && !server.oauthClientSecret && typeof secret?.secret === "string") server.oauthClientSecret = secret.secret;
      }
    }
  }

  /** OAuth tokens and client registration of a remote MCP server (decrypted), if any. */
  loadMcpOAuth(serverId: string): StoredOAuth | undefined {
    return this.decryptJson<StoredOAuth>(MCP_OAUTH_PREFIX + serverId);
  }

  /** Store (encrypted) or forget a server's OAuth data. Refuses to store without OS encryption. */
  saveMcpOAuth(serverId: string, data: StoredOAuth | undefined): void {
    const key = MCP_OAUTH_PREFIX + serverId;
    if (!data) {
      if (!(key in this.secrets)) return;
      delete this.secrets[key];
    } else {
      if (!this.cipher.available()) throw new Error(tm("main.settings.noEncryption"));
      this.secrets[key] = this.cipher.encrypt(JSON.stringify(data)).toString("base64");
    }
    writeJsonAtomic(this.secretsFile, this.secrets);
  }

  /**
   * Write settings and secrets. With OS encryption, MCP environment values go to
   * secrets.json (encrypted) and are left out of settings.json; without it they
   * stay in settings.json as before, and the UI says so.
   */
  private persist(): void {
    const encrypt = this.cipher.available();
    // A removed server takes its stored environment, headers and sign-in with it.
    const ids = new Set(this.settings.mcpServers.map((s) => s.id));
    for (const key of Object.keys(this.secrets)) {
      const prefix = MCP_PREFIXES.find((p) => key.startsWith(p));
      if (prefix && !ids.has(key.slice(prefix.length))) delete this.secrets[key];
    }
    if (encrypt) {
      const put = (key: string, value: Record<string, string> | undefined) => {
        if (value && Object.keys(value).length > 0) this.secrets[key] = this.cipher.encrypt(JSON.stringify(value)).toString("base64");
        else delete this.secrets[key];
      };
      for (const s of this.settings.mcpServers) {
        put(MCP_ENV_PREFIX + s.id, s.env);
        put(MCP_HEADERS_PREFIX + s.id, s.transport === "http" ? s.headers : undefined);
        put(MCP_CLIENT_SECRET_PREFIX + s.id, s.transport === "http" && s.oauthClientSecret ? { secret: s.oauthClientSecret } : undefined);
      }
    }
    writeJsonAtomic(this.secretsFile, this.secrets);
    const { mcpEnvEncrypted: _flag, ...base } = this.settings;
    const onDisk: Settings = encrypt
      ? { ...base, mcpServers: base.mcpServers.map(({ env: _env, headers: _headers, oauthClientSecret: _secret, ...rest }) => rest) }
      : base;
    writeJsonAtomic(this.settingsFile, onDisk);
  }

  /** Settings for the renderer: secrets are reduced to a `hasSecret` flag. */
  get(): Settings {
    return {
      ...this.settings,
      providers: this.settings.providers.map((p) => ({ ...p, hasSecret: Boolean(this.secrets[p.id]) })),
      mcpEnvEncrypted: this.cipher.available(),
      webSearch: { ...normalizeWebSearch(this.settings.webSearch), hasKey: Boolean(this.secrets[`web-search:${this.settings.webSearch?.provider}`]) },
    };
  }

  update(next: Settings): Settings {
    const before = new Set(this.settings.providers.map((p) => p.id));
    this.settings = normalizeSettings(next);
    // A provider removed from the saved settings takes its stored key with it, so a
    // provider added later under the same id never inherits the old credential.
    // Only providers that were saved before are pruned: a key stored for a new,
    // not-yet-saved draft provider survives unrelated saves.
    const after = new Set(this.settings.providers.map((p) => p.id));
    let pruned = false;
    for (const id of before) {
      if (!after.has(id) && id in this.secrets) {
        delete this.secrets[id];
        pruned = true;
      }
    }
    if (pruned) writeJsonAtomic(this.secretsFile, this.secrets);
    this.persist();
    return this.get();
  }

  addRecentProject(root: string): void {
    const recent = [root, ...this.settings.recentProjects.filter((p) => p.toLowerCase() !== root.toLowerCase())];
    this.settings.recentProjects = recent.slice(0, 12);
    this.persist();
  }

  encryptionAvailable(): boolean {
    return this.cipher.available();
  }

  setSecret(providerId: string, secret: string | null): void {
    if (secret === null || secret === "") {
      delete this.secrets[providerId];
    } else {
      if (!this.cipher.available()) {
        throw new Error(tm("main.settings.noEncryption"));
      }
      this.secrets[providerId] = this.cipher.encrypt(secret).toString("base64");
    }
    writeJsonAtomic(this.secretsFile, this.secrets);
  }

  getSecret(providerId: string): string | undefined {
    const stored = this.secrets[providerId];
    if (!stored || !this.cipher.available()) return undefined;
    try {
      return this.cipher.decrypt(Buffer.from(stored, "base64"));
    } catch {
      return undefined;
    }
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

export function writeJsonAtomic(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(tmp, file);
}
