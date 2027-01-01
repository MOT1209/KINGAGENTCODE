import type { ProviderKind, SessionMode } from "../../../shared/types";
import type { ProviderTestStatus } from "../../../shared/modelCatalog";
import type { ImageMediaType } from "../../../shared/attachments";

/** An image the user attached to a message. */
export interface UserImage {
  mediaType: ImageMediaType;
  /** Base64, no data: prefix. */
  data: string;
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Input is validated locally before execution, so it may stream eagerly. */
  validatedLocally?: boolean;
  /** May be loaded on demand through server-side tool search (large MCP catalogs). */
  deferrable?: boolean;
}

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResult {
  id: string;
  content: string;
  isError: boolean;
}

/** A tool that ran inside the provider itself (Claude Code CLI); shown, not executed by KingAgent. */
export interface ExternalToolEvent {
  phase: "start" | "end";
  id: string;
  name: string;
  input?: unknown;
  output?: string;
  isError?: boolean;
}

export interface TurnCallbacks {
  onText(delta: string): void;
  onThinking(delta: string): void;
  /** contextTokens: the whole input including cached parts, when inputTokens leaves them out. */
  /** `billedInput` weighs cached tokens by what they cost, where that differs from `inputTokens`. */
  onUsage(inputTokens: number, outputTokens: number, contextTokens?: number, billedInput?: number): void;
  onNotice(level: "info" | "warn", text: string): void;
  onExternalTool?(event: ExternalToolEvent): void;
}

export type StopKind = "end" | "tool_use" | "continue" | "max_tokens" | "refusal";

export interface TurnResult {
  stop: StopKind;
  toolCalls: ToolCall[];
  detail?: string;
}

/** A permission request raised by an agent that runs its own tools (ACP). */
export interface ExternalApproval {
  category: "readFiles" | "writeFiles" | "runCommands" | "mcpTools";
  /** For writeFiles: the kind of change, when the agent says so. */
  operation?: "edit" | "delete" | "move";
  /** Files the request touches, as the agent reports them (absolute or relative). */
  paths?: string[];
  title: string;
  detail: string;
  command?: string;
  diff?: string;
  args?: unknown;
}

export interface TurnArgs {
  system: string;
  tools: ToolSpec[];
  signal: AbortSignal;
  cwd: string;
  cb: TurnCallbacks;
  /** The session's permission mode when the turn starts (external agents map it to their own modes). */
  mode?: SessionMode;
  /** Routes an external agent's permission request through KingAgent's permissions and approval dialog. */
  approve?: (req: ExternalApproval) => Promise<{ approved: boolean; feedback?: string }>;
}

/** One conversation with one provider. Each provider keeps history in its own native format. */
export interface ProviderSession {
  readonly kind: ProviderKind;
  /** True when the provider runs its own tools (KingAgent's tools are not offered). */
  readonly runsOwnTools: boolean;
  /**
   * Whether images can be sent at all. ACP agents say so only when they start; they answer
   * true here and refuse in runTurn if the agent does not accept images.
   */
  readonly imageInput: boolean;
  addUserMessage(text: string, images?: UserImage[]): void;
  addToolResults(results: ToolResult[]): void;
  runTurn(args: TurnArgs): Promise<TurnResult>;
  serialize(): unknown;
  /** Release long-lived resources such as an agent process. */
  dispose?(): void;
  /**
   * Shorten the oldest tool outputs until the history fits `maxTokens` (estimated).
   * Returns how many outputs were shortened. Not implemented where editing history is unsafe.
   */
  trimHistory?(maxTokens: number): number;
  /** Rough size of the history in tokens. */
  historyTokens?(): number;
  /** Remembers the current history; the returned function drops everything added since. */
  checkpoint?(): () => void;
  /** Start over with this one user message (a summary of what came before). */
  replaceHistory?(text: string, images: UserImage[]): void;
}

export const TRIMMED_OUTPUT = "[Older tool output removed to keep the conversation within the model's context window. Re-run the tool if you need it again.]";
/** The most recent tool outputs are always kept whole. */
export const KEEP_RECENT_OUTPUTS = 8;

/** Tokens counted for one image (a 1568 px image is about 1,600 tokens). */
export const IMAGE_TOKENS = 1_600;
const IMAGE_PLACEHOLDER = "x".repeat(IMAGE_TOKENS * 4);

/**
 * Rough token estimate for a provider history (about 4 characters per token). Image data
 * (base64 or data: URLs) counts as a fixed amount: counted as text, one photo would look like
 * 100,000 tokens and push every tool output out of the history.
 */
export function estimateTokens(value: unknown): number {
  const json = JSON.stringify(value, (key, v: unknown) => {
    if (typeof v !== "string" || v.length < 1_000) return v;
    if (v.startsWith("data:image/")) return IMAGE_PLACEHOLDER;
    if (key === "data" && /^[A-Za-z0-9+/]{200}/.test(v)) return IMAGE_PLACEHOLDER;
    return v;
  });
  return Math.ceil((json ?? "").length / 4);
}

/**
 * Shared trimming loop: `outputs` are setters/getters for tool outputs, oldest first.
 * Replaces the oldest ones (beyond the most recent few) until `size()` fits.
 */
export function trimOutputs(
  outputs: Array<{ get(): string; set(v: string): void }>,
  size: () => number,
  maxTokens: number,
): number {
  let trimmed = 0;
  const candidates = outputs.slice(0, Math.max(0, outputs.length - KEEP_RECENT_OUTPUTS));
  for (const o of candidates) {
    if (size() <= maxTokens) break;
    if (o.get() === TRIMMED_OUTPUT || o.get().length < 400) continue;
    o.set(TRIMMED_OUTPUT);
    trimmed++;
  }
  return trimmed;
}

export class ProviderError extends Error {
  /** Set for temporary failures (see retry.ts): ask again, or only when the server answered before in this task. */
  retry?: "yes" | "if-reached";
  /** How long the server asked to wait. */
  retryAfterMs?: number;

  /**
   * The test status this error stands for, when known. Messages are translated for the
   * user, so callers must not classify them by their text; this field is the reliable signal.
   */
  constructor(
    message: string,
    readonly status?: ProviderTestStatus,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}
