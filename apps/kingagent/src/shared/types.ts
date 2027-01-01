import type { SessionMode } from "./modes";
import type { AgentSettings } from "./agents";
import type { TranscriptAttachment } from "./attachments";
// Types shared by the main process, the preload bridge and the renderer.

/**
 * opencode-zen / opencode-go: the hosted OpenCode model APIs (pay-as-you-go / subscription).
 * Not the opencode CLI, which runs as an "acp-agent".
 */
export type ProviderKind = "anthropic" | "openai-compatible" | "claude-cli" | "acp-agent" | "freellmapi" | "opencode-zen" | "opencode-go";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
/** How the API key is sent. */
export type AuthStyle = "bearer" | "x-api-key" | "api-key" | "none";
/** OpenAI-compatible wire protocol. */
export type OpenAIWire = "chat-completions" | "responses";

/** Anthropic Messages features that third-party Anthropic-compatible endpoints may reject. */
export interface AnthropicFeatures {
  adaptiveThinking: boolean;
  effort: boolean;
  promptCaching: boolean;
  toolSearch: boolean;
  eagerToolStreaming: boolean;
}

export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  /** Catalog preset this provider was created from (see providerCatalog.ts). */
  presetId?: string;
  label: string;
  model: string;
  /** API root. OpenAI-compatible: the /v1 root. Anthropic: omit for api.anthropic.com. */
  baseUrl?: string;
  authStyle?: AuthStyle;
  wire?: OpenAIWire;
  /** Extra static request headers (e.g. OpenRouter attribution, AWS workspace id). */
  headers?: Record<string, string>;
  /** JSON merged into every request body (e.g. OpenRouter provider routing). */
  extraBody?: Record<string, unknown>;
  /** Anthropic only; missing means "all on" for api.anthropic.com. */
  anthropicFeatures?: AnthropicFeatures;
  /** ACP agent: executable and arguments that start it in ACP (stdio) mode. */
  command?: string;
  args?: string[];
  maxTokens: number;
  /** Advisory context budget, shown in the UI and used to trim tool output. */
  contextLimit: number;
  effort?: Effort;
  /** Anthropic: omit `thinking` (needed for models without adaptive thinking). */
  disableAdaptiveThinking?: boolean;
  /** Anthropic: server-side refusal fallback (beta). */
  refusalFallback?: boolean;
  /** Claude Code CLI: executable name or path. */
  cliPath?: string;
  /** Claude Code CLI: permission mode passed to `--permission-mode`. */
  cliPermissionMode?: "default" | "acceptEdits" | "plan";
  /** A disabled provider stays configured but cannot run turns. */
  disabled?: boolean;
  /** FreeLLMAPI: timeout for connection tests and catalog requests, in ms. */
  requestTimeoutMs?: number;
  /** FreeLLMAPI: refresh the model catalog automatically when its settings open. */
  autoRefreshModels?: boolean;
  /** Filled in by the main process: whether a credential is stored. Never the secret itself. */
  hasSecret?: boolean;
}

export type PermissionMode = "ask" | "allow" | "deny";

export interface ToolPermissions {
  readFiles: PermissionMode;
  writeFiles: PermissionMode;
  runCommands: PermissionMode;
  mcpTools: PermissionMode;
  git: PermissionMode;
  /** Web search and page reading. Missing in older settings: treated as "ask". */
  web?: PermissionMode;
  /** Computer Agent (desktop control). Missing in older settings: treated as "ask". */
  computerUse?: PermissionMode;
}

/** How KingAgent reaches an MCP server: a local process (stdio) or a remote URL (Streamable HTTP, SSE fallback). */
export type McpTransport = "stdio" | "http";

export interface McpServerConfig {
  id: string;
  name: string;
  /** Missing means "stdio" (settings saved before 0.3.3). */
  transport?: McpTransport;
  /** stdio: the program to start. Unused for "http". */
  command: string;
  args: string[];
  env?: Record<string, string>;
  /** http: the server's MCP endpoint (https://, or http:// on this computer only). */
  url?: string;
  /** http: request headers such as `Authorization: Bearer …`; stored encrypted like `env`. */
  headers?: Record<string, string>;
  /** http: sign in with OAuth when the server asks for it. */
  oauth?: boolean;
  /**
   * http + OAuth: a client registered by the user with the provider, for servers whose
   * authorization server has no dynamic client registration (Google Workspace, Slack).
   */
  oauthClientId?: string;
  /** Its secret, if the provider issued one; stored encrypted like headers. */
  oauthClientSecret?: string;
  /** Space-separated scopes to request (some providers require them). */
  oauthScope?: string;
  /** Fixed loopback port for the redirect, when the provider needs the exact redirect URL registered. */
  oauthCallbackPort?: number;
  /** Where this server came from (a connection card or the MCP Registry), shown in Settings. */
  source?: { kind: "connector" | "registry"; id: string; version?: string };
  enabled: boolean;
  builtin?: boolean;
  disabledTools: string[];
  /** Per-tool override of the global `mcpTools` permission. */
  toolPermissions: Record<string, PermissionMode>;
  startupTimeoutMs: number;
}

/** Remote control from a phone or browser (docs/REMOTE_CONTROL_PLAN.md). Off by default. */
export interface RemoteSettings {
  enabled: boolean;
  /** local: this computer only (127.0.0.1); tailscale: 127.0.0.1 behind `tailscale serve`; lan: the home network. */
  route: "local" | "tailscale" | "lan";
  port: number;
  /** Names a browser may use to reach the server (tailnet name, LAN address). */
  hostNames: string[];
}

/** A paired phone or browser, as the desktop sees it. */
export interface RemoteDeviceView {
  id: string;
  name: string;
  scopes: Array<"sessions:read" | "chat:send" | "approvals:respond" | "mode:auto">;
  createdAt: string;
  lastSeenAt: string;
  connected: boolean;
}

/** A device asking to pair: the desktop shows the code and Allow / Deny. */
export interface RemotePairRequest {
  id: string;
  deviceName: string;
  code: string;
  from: string;
  at: string;
}

export interface RemoteStatus {
  enabled: boolean;
  running: boolean;
  route: RemoteSettings["route"];
  port: number;
  /** Addresses a device can open. */
  urls: string[];
  error: string | null;
  devices: RemoteDeviceView[];
  pending: RemotePairRequest[];
  /** For tailscale: the command that publishes the server on the tailnet. */
  serveCommand: string | null;
  /** For the home network: the self-signed certificate the phone is asked to accept. */
  certificate: { fingerprint: string; notAfter: string } | null;
}

/** Phase 1 general-agent core settings. Safe defaults; migration never widens permissions. */
export interface CoreSettings {
  classificationEnabled: boolean;
  /** Show the classified task domain in the composer and allow correcting it. */
  showTaskDomain: boolean;
  /** Configurable workspace roots by type (absolute paths chosen by the user). */
  workspaceRoots: Partial<Record<"code_repository"|"document_workspace"|"data_workspace"|"research_workspace"|"artifact_workspace"|"general_workspace", string>>;
}
export const DEFAULT_CORE_SETTINGS: CoreSettings = { classificationEnabled: true, showTaskDomain: true, workspaceRoots: {} };

export interface Settings {
  remote: RemoteSettings;
  theme: "dark" | "light";
  /** Interface language; "system" follows the OS locale. */
  language: "system" | "en" | "ar" | "de";
  /** Language the agent replies in; "auto" follows the interface language. */
  agentLanguage: "auto" | "en" | "ar" | "de";
  /** Interface text scale (0.9–1.25). */
  fontScale: number;
  /** Mode new sessions start in. */
  defaultSessionMode: SessionMode;
  activeProviderId: string;
  providers: ProviderConfig[];
  permissions: ToolPermissions;
  mcpServers: McpServerConfig[];
  /** MCP Registry to browse (the official one when missing); any registry with the same API works. */
  mcpRegistryUrl?: string;
  /** Filled in by the main process: MCP environment values are stored encrypted (OS encryption available). */
  mcpEnvEncrypted?: boolean;
  recentProjects: string[];
  /** Search service for web_search; its key is stored as the secret "web-search:<provider>". */
  webSearch?: { provider: "none" | "brave" | "tavily" | "searxng"; baseUrl?: string; hasKey?: boolean };
  /** Notes the agent gets in every conversation; the user edits them in Settings. */
  memory?: string;
  /** Notes for one project, by its folder. */
  projectMemory?: Record<string, string>;
  /** Project folder → command that checks the agent's edits (tests, lint). */
  projectChecks?: Record<string, string>;
  /** The user's model prices, by `providerId/model`. */
  prices?: Record<string, { input: number; output: number }>;
  /** A task stops once its estimated cost reaches this many US dollars. */
  costLimit?: number;
  /** The user's own commands around the agent's tool calls. */
  hooks?: ToolHook[];
  /** Desktop notifications while the window is in the background; on unless false. */
  notifications?: boolean;
  /** Project folder → commands that run without asking, matched letter for letter. */
  allowedCommands?: Record<string, string[]>;
  /** Multi-agent orchestration (off by default). */
  agents: AgentSettings;
  /** Phase 1 core; absent in 0.3.4 settings files. */
  core?: CoreSettings;
}

export interface DirEntry {
  name: string;
  path: string;
  type: "file" | "dir";
}

export interface FileContent {
  path: string;
  content: string;
  binary: boolean;
  truncated: boolean;
  size: number;
  /** Text that is not valid UTF-8 (shown with replacement characters; agent edits are refused). */
  notUtf8?: boolean;
}

export interface ProjectSummary {
  root: string;
  name: string;
  fileCount: number;
  truncated: boolean;
  topExtensions: Array<{ ext: string; count: number }>;
  manifests: string[];
  readmeExcerpt: string;
  isGitRepo: boolean;
  branch: string | null;
}

export interface GitFileStatus {
  path: string;
  index: string;
  worktree: string;
}

export interface GitStatus {
  isRepo: boolean;
  branch: string | null;
  ahead: number;
  behind: number;
  files: GitFileStatus[];
}

export interface RemoteInfo {
  /** Hosting site of origin, when KingAgent knows how to open a pull request there. */
  host: "github" | "gitlab" | null;
  /** https page of the repository. */
  webUrl: string | null;
  /** https page that starts a pull / merge request for the current branch. */
  prUrl: string | null;
  branch: string | null;
}

export interface GitCommit {
  hash: string;
  author: string;
  date: string;
  subject: string;
}

export type ApprovalKind = "read" | "write" | "command" | "mcp" | "git" | "computer" | "web";

export interface ApprovalRequest {
  id: string;
  kind: ApprovalKind;
  title: string;
  detail: string;
  /** Unified diff for file changes. */
  diff?: string;
  command?: string;
  cwd?: string;
  /** The user may allow exactly this command in this project from now on. */
  canAlwaysAllow?: boolean;
  tool?: string;
  args?: unknown;
  /** Why this needs approval, in the interface language. */
  reason?: string;
  risk?: "low" | "medium" | "high";
  /** Mode of the session that asks, and the session itself (so the dialog can stop its task). */
  mode?: SessionMode;
  sessionId?: string;
  /** Set when a delegated agent (not the user's own session) asks. */
  agent?: { id: string; name: string; role: string };
}

export interface ApprovalResponse {
  id: string;
  approved: boolean;
  /** Optional note returned to the agent with a denial. */
  feedback?: string;
}

export type { SessionMode, ExecutionMode } from "./modes";

/** How the permission policy settled one agent operation (shown in the activity log). */
export interface PermissionRecord {
  mode: SessionMode;
  /** What the policy decided before asking anyone. */
  action: "allow" | "ask" | "deny";
  risk: "low" | "medium" | "high";
  /** Stable rule id from the policy, e.g. "write:acceptEdits" or "command:high:delete". */
  rule: string;
  /** The reason, in the interface language at the time of the decision. */
  reason: string;
  /** For "ask": whether the user approved. */
  approved?: boolean;
}

export interface ToolHook {
  /** Before: a non-zero exit blocks the call. After: what it prints is added to the result. */
  event: "before" | "after";
  /** A tool name, or "*" for every tool. */
  tool: string;
  command: string;
}

export type TranscriptItem =
  | { kind: "user"; text: string; at: string; attachments?: TranscriptAttachment[] }
  | { kind: "assistant"; text: string; at: string }
  | { kind: "thinking"; text: string; at: string }
  | {
      kind: "tool";
      id: string;
      name: string;
      input: unknown;
      status: "running" | "ok" | "error" | "denied";
      output?: string;
      at: string;
      /** How the permission policy settled this call. */
      permission?: PermissionRecord;
    }
  | { kind: "notice"; level: "info" | "warn" | "error"; text: string; at: string }
  /** End of a turn: how long it took. The chat folds the turn's tool calls behind it. */
  | { kind: "worked"; ms: number; at: string; /** Set when files were changed: undoes them. */ checkpoint?: string; /** What the checkpoint holds, commands' changes too. */ files?: string[]; undone?: boolean };

export interface SessionMeta {
  id: string;
  title: string;
  projectPath: string;
  providerId: string;
  mode: SessionMode;
  createdAt: string;
  updatedAt: string;
}

export interface SessionRecord extends SessionMeta {
  /** Input tokens of the latest request (how full the context window is). */
  contextTokens?: number;
  transcript: TranscriptItem[];
  /** Token usage accumulated over the whole session. */
  usage?: { input: number; output: number };
  /** Estimated US dollars so far, at the prices set when each request ran. */
  cost?: number;
  /** Files the user put back since the last message; the model is told with the next one. */
  undoneFiles?: string[];
  /** Provider-native conversation state, opaque to the renderer. */
  native: { kind: ProviderKind; state: unknown } | null;
}

export type AgentStatus = "idle" | "thinking" | "running-tool" | "awaiting-approval" | "error";

export type AgentEvent =
  | { type: "status"; sessionId: string; status: AgentStatus }
  | { type: "transcript"; sessionId: string; item: TranscriptItem; index: number }
  | { type: "delta"; sessionId: string; index: number; text: string }
  | { type: "usage"; sessionId: string; inputTokens: number; outputTokens: number; contextTokens?: number; cost?: number }
  | { type: "done"; sessionId: string; reason: string }
  | { type: "title"; sessionId: string; title: string };

export interface ToolLogEntry {
  id: string;
  time: string;
  source: "builtin" | "mcp" | "claude-cli";
  server?: string;
  tool: string;
  input: unknown;
  ok: boolean;
  approved: boolean | null;
  output: string;
  durationMs: number;
  /** Mode, rule and decision of the permission policy, when it ran. */
  permission?: { mode: string; action: string; rule: string; risk: string };
}

/** "needs-auth": a remote server asked for OAuth sign-in; the user starts it from the MCP panel. */
export type McpServerState = "disabled" | "connecting" | "connected" | "error" | "needs-auth";

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: unknown;
  enabled: boolean;
  permission: PermissionMode;
}

export interface McpServerStatus {
  id: string;
  name: string;
  state: McpServerState;
  error?: string;
  tools: McpToolInfo[];
  stderrTail: string[];
  transport: McpTransport;
  /** http + OAuth: tokens are stored for this server. */
  signedIn?: boolean;
}

export interface AppInfo {
  name: string;
  version: string;
  company: string;
  developer: string;
  electron: string;
  node: string;
  chrome: string;
  platform: string;
  encryptionAvailable: boolean;
  userDataPath: string;
  /** OS locale (app.getLocale()), used when the language setting is "system". */
  systemLocale: string;
}

/** Shells the integrated terminal can start ("default" is $SHELL outside Windows). */
export type TerminalProfileId = "default" | "pwsh" | "powershell" | "cmd" | "gitbash";

export interface TerminalProfileInfo {
  id: TerminalProfileId;
  /** Absolute path of the program (shown as a tooltip). */
  file: string;
}
