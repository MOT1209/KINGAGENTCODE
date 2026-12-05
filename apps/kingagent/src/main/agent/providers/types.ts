import type { ProviderKind } from "../../../shared/types";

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
}

export class ProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderError";
  }
}
