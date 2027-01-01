import Anthropic from "@anthropic-ai/sdk";
import type { AnthropicFeatures, ProviderConfig } from "../../../shared/types";
import { ANTHROPIC_FULL } from "../../../shared/providerCatalog";
import { statusFromHttp } from "../../../shared/modelCatalog";
import { tm } from "../../i18n";
import { markConnection, markHttp } from "./retry";
import { ProviderError, estimateTokens, trimOutputs, type ProviderSession, type ToolResult, type TurnArgs, type TurnResult, type UserImage } from "./types";

type MessageParam = Anthropic.Beta.BetaMessageParam;

const MAX_PARSE_RETRIES = 2;
const STREAM_TEMPORARY = new Set<string>(["overloaded_error", "api_error", "rate_limit_error", "timeout_error"]);
/** More deferrable (MCP) tools than this switches on tool search. */
const DEFER_THRESHOLD = 20;

/**
 * SDK options for api.anthropic.com or any Anthropic-compatible endpoint
 * (Bedrock mantle, Foundry, DeepSeek, Z.ai, MiniMax, Ollama, LM Studio…).
 */
export function clientOptions(cfg: ProviderConfig, apiKey: string | undefined): NonNullable<ConstructorParameters<typeof Anthropic>[0]> {
  const opts: NonNullable<ConstructorParameters<typeof Anthropic>[0]> = {};
  if (cfg.baseUrl) opts.baseURL = cfg.baseUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = { ...(cfg.headers ?? {}) };
  if (apiKey) {
    if (cfg.authStyle === "bearer") {
      opts.authToken = apiKey;
      opts.apiKey = null;
    } else {
      opts.apiKey = apiKey;
      if (cfg.authStyle === "api-key") headers["api-key"] = apiKey;
    }
  } else if (cfg.baseUrl) {
    // Third-party endpoints without a key (local servers): never fall back to the
    // user's ANTHROPIC_API_KEY, which must not be sent to another host.
    opts.apiKey = "kingagent-no-key";
  }
  // With no key and no base URL the SDK resolves ANTHROPIC_API_KEY,
  // ANTHROPIC_AUTH_TOKEN or an `ant auth login` profile for api.anthropic.com.
  if (Object.keys(headers).length) opts.defaultHeaders = headers;
  // Never follow redirects: fetch keeps the x-api-key header on a cross-origin redirect,
  // which would hand the key to another host. A 3xx surfaces as an API error instead.
  opts.fetchOptions = { redirect: "manual" };
  return opts;
}

/** Anthropic Messages API via the official SDK, with a KingAgent-owned tool loop. */
export class AnthropicSession implements ProviderSession {
  readonly kind = "anthropic" as const;
  readonly runsOwnTools = false;
  readonly imageInput = true;
  private messages: MessageParam[];
  private readonly client: Anthropic;
  private readonly features: AnthropicFeatures;

  constructor(
    private readonly cfg: ProviderConfig,
    apiKey: string | undefined,
    state?: unknown,
  ) {
    // With no stored key the SDK resolves ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN
    // or an `ant auth login` profile from the environment.
    this.features = cfg.anthropicFeatures ?? ANTHROPIC_FULL;
    this.client = new Anthropic(clientOptions(cfg, apiKey));
    const s = state as { messages?: MessageParam[] } | undefined;
    this.messages = Array.isArray(s?.messages) ? s.messages : [];
  }

  serialize(): unknown {
    return { messages: this.messages };
  }

  addUserMessage(text: string, images: UserImage[] = []): void {
    const pending = this.unansweredToolUses();
    const content: Anthropic.Beta.BetaContentBlockParam[] = pending.map((id) => ({
      type: "tool_result" as const,
      tool_use_id: id,
      content: "Cancelled before this tool ran.",
      is_error: true,
    }));
    for (const img of images) content.push({ type: "image", source: { type: "base64", media_type: img.mediaType, data: img.data } });
    if (text) content.push({ type: "text", text });
    this.messages.push({ role: "user", content });
  }

  /**
   * With adaptive thinking on, thinking blocks are bound to the exact history and
   * editing earlier turns can be rejected, so history is only trimmed when thinking
   * is off. Claude models offer a 1M-token context window.
   */
  trimHistory(maxTokens: number): number {
    if (this.features.adaptiveThinking && !this.cfg.disableAdaptiveThinking) return 0;
    const outputs: Array<{ get(): string; set(v: string): void }> = [];
    for (const m of this.messages) {
      if (m.role !== "user" || typeof m.content === "string") continue;
      for (const block of m.content) {
        if (block.type !== "tool_result" || typeof block.content !== "string") continue;
        const b = block as { content: string };
        outputs.push({ get: () => b.content, set: (v: string) => (b.content = v) });
      }
    }
    return trimOutputs(outputs, () => estimateTokens(this.messages), maxTokens);
  }

  historyTokens(): number {
    return estimateTokens(this.messages);
  }

  checkpoint(): () => void {
    const length = this.messages.length;
    return () => void this.messages.splice(length);
  }

  replaceHistory(text: string, images: UserImage[]): void {
    this.messages = [];
    this.addUserMessage(text, images);
  }

  addToolResults(results: ToolResult[]): void {
    this.messages.push({
      role: "user",
      content: results.map((r) => ({
        type: "tool_result" as const,
        tool_use_id: r.id,
        content: r.content,
        is_error: r.isError,
      })),
    });
  }

  /** tool_use ids in the last assistant turn that never got a tool_result (e.g. after a cancel). */
  private unansweredToolUses(): string[] {
    const last = this.messages[this.messages.length - 1];
    if (!last || last.role !== "assistant" || typeof last.content === "string") return [];
    return last.content
      .filter((b): b is Anthropic.Beta.BetaToolUseBlockParam => b.type === "tool_use")
      .map((b) => b.id);
  }

  async runTurn({ system, tools, signal, cb }: TurnArgs): Promise<TurnResult> {
    // Large MCP catalogs (REA alone has ~270 tools) load on demand via server-side
    // tool search instead of filling every request.
    const f = this.features;
    const defer = f.toolSearch && tools.filter((t) => t.deferrable).length > DEFER_THRESHOLD;
    const toolParams: Anthropic.Beta.BetaToolUnion[] = tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
      ...(f.eagerToolStreaming && t.validatedLocally ? { eager_input_streaming: true } : {}),
      ...(defer && t.deferrable ? { defer_loading: true } : {}),
    }));
    if (defer) toolParams.push({ type: "tool_search_tool_bm25_20251119", name: "tool_search_tool_bm25" });
    const params: Anthropic.Beta.MessageCreateParamsStreaming = {
      model: this.cfg.model,
      max_tokens: this.cfg.maxTokens,
      stream: true,
      system: [{ type: "text", text: system }],
      messages: this.messages,
      ...(f.promptCaching ? { cache_control: { type: "ephemeral" as const } } : {}),
      tools: toolParams,
    };
    if (f.adaptiveThinking && !this.cfg.disableAdaptiveThinking) params.thinking = { type: "adaptive", display: "summarized" };
    if (f.effort && this.cfg.effort) params.output_config = { effort: this.cfg.effort };
    if (this.cfg.refusalFallback) {
      params.betas = ["server-side-fallback-2026-07-01"];
      params.fallbacks = "default";
    }

    let message: Anthropic.Beta.BetaMessage;
    for (let attempt = 0; ; attempt++) {
      const stream = this.client.beta.messages.stream(params, { signal });
      stream.on("text", (delta) => cb.onText(delta));
      stream.on("thinking", (delta) => cb.onThinking(delta));
      try {
        message = await stream.finalMessage();
        break;
      } catch (err) {
        if (signal.aborted) throw err;
        if (err instanceof Anthropic.AuthenticationError) {
          throw new ProviderError(
            this.cfg.baseUrl ? tm("main.provider.badCredentialsCustom", { label: this.cfg.label }) : tm("main.provider.badCredentialsAnthropic"),
            "INVALID_API_KEY",
          );
        }
        if (err instanceof Anthropic.RateLimitError) throw markHttp(new ProviderError(tm("main.provider.anthropicRateLimit"), "RATE_LIMITED"), 429, err.message, err.headers);
        if (err instanceof Anthropic.APIError) {
          const failure = new ProviderError(tm("main.provider.anthropicApiError", { status: err.status ?? "", error: err.message }), err.status ? statusFromHttp(err.status, err.message) : undefined);
          if (err.status) throw markHttp(failure, err.status, err.message, err.headers);
          // No status: an error event inside the stream, or the connection itself failed.
          if (err.type && STREAM_TEMPORARY.has(err.type)) failure.retry = "yes";
          throw markConnection(failure, err);
        }
        // An unparseable streamed tool input or a dropped connection: re-issue the turn.
        if (attempt >= MAX_PARSE_RETRIES) throw err;
        cb.onNotice("warn", tm("main.agent.streamRetry"));
      }
    }

    const u = message.usage;
    const read = u.cache_read_input_tokens ?? 0;
    const written = u.cache_creation_input_tokens ?? 0;
    // Anthropic bills a cache write at 1.25x the input price and a cache read at 0.1x.
    cb.onUsage(u.input_tokens, u.output_tokens, u.input_tokens + read + written, u.input_tokens + written * 1.25 + read * 0.1);

    if (message.stop_reason === "refusal") {
      const details = message.stop_details;
      const why = details?.type === "refusal" ? [details.category, details.explanation].filter(Boolean).join(": ") : "";
      return { stop: "refusal", toolCalls: [], detail: why };
    }

    this.messages.push({ role: "assistant", content: message.content as Anthropic.Beta.BetaContentBlockParam[] });

    if (message.stop_reason === "pause_turn") return { stop: "continue", toolCalls: [] };

    const toolCalls = message.content
      .filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use")
      .map((b) => ({ id: b.id, name: b.name, input: b.input }));

    if (message.stop_reason === "max_tokens") {
      // Tool inputs cut off at max_tokens may be truncated: never run them.
      if (toolCalls.length) {
        this.addToolResults(
          toolCalls.map((c) => ({ id: c.id, content: "Not run: output limit reached mid tool call.", isError: true })),
        );
      }
      return { stop: "max_tokens", toolCalls: [] };
    }
    if (toolCalls.length) return { stop: "tool_use", toolCalls };
    return { stop: "end", toolCalls: [] };
  }
}
