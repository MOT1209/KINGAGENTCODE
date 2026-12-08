import type { ProviderKind, SessionMode } from "../../../shared/types";
import type { ProviderTestStatus } from "../../../shared/modelCatalog";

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
  onUsage(inputTokens: number, outputTokens: number): void;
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
  addUserMessage(text: string): void;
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
}

export const TRIMMED_OUTPUT = "[Older tool output removed to keep the conversation within the model's context window. Re-run the tool if you need it again.]";
/** The most recent tool outputs are always kept whole. */
export const KEEP_RECENT_OUTPUTS = 8;

/** Rough token estimate for a provider history (about 4 characters per token). */
export function estimateTokens(value: unknown): number {
  return Math.ceil(JSON.stringify(value).length / 4);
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
