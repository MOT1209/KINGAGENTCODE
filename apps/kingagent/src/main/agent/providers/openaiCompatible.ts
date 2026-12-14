import type { ProviderConfig, ProviderKind } from "../../../shared/types";
import { ProviderError, estimateTokens, trimOutputs, type ProviderSession, type ToolCall, type ToolResult, type TurnArgs, type TurnResult, type UserImage } from "./types";
import { errorDetail } from "../../freellmapi";
import { statusFromHttp } from "../../../shared/modelCatalog";
import { tm } from "../../i18n";

interface OaiToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
  /**
   * Provider-specific data attached to a tool call that must be sent back
   * unchanged, e.g. Gemini's `{ google: { thought_signature } }` — Gemini
   * rejects the next request with HTTP 400 when it is missing.
   */
  extra_content?: Record<string, unknown>;
}

type OaiUserPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

type OaiMessage =
  | { role: "user"; content: string | OaiUserPart[] }
  | { role: "assistant"; content: string | null; tool_calls?: OaiToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

interface StreamChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: Array<{
        index: number;
        id?: string;
        function?: { name?: string; arguments?: string };
        extra_content?: Record<string, unknown>;
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
}

/** Parse one SSE buffer; returns complete `data:` payloads and the unconsumed remainder. */
export function splitSse(buffer: string): { events: string[]; rest: string } {
  const events: string[] = [];
  const lines = buffer.split(/\r?\n/);
  const rest = lines.pop() ?? "";
  for (const line of lines) {
    if (line.startsWith("data:")) events.push(line.slice(5).trim());
  }
  return { events, rest };
}

/** Accumulates streamed chat-completion chunks into text and tool calls. */
export class ChunkAccumulator {
  text = "";
  finishReason: string | null = null;
  inputTokens = 0;
  outputTokens = 0;
  private readonly calls = new Map<
    number,
    { id: string; name: string; args: string; extra?: Record<string, unknown> }
  >();

  push(chunk: StreamChunk, onText: (d: string) => void, onThinking: (d: string) => void): void {
    if (chunk.usage) {
      this.inputTokens = chunk.usage.prompt_tokens ?? this.inputTokens;
      this.outputTokens = chunk.usage.completion_tokens ?? this.outputTokens;
    }
    for (const choice of chunk.choices ?? []) {
      const d = choice.delta;
      if (d?.content) {
        this.text += d.content;
        onText(d.content);
      }
      const reasoning = d?.reasoning_content ?? d?.reasoning;
      if (reasoning) onThinking(reasoning);
      for (const tc of d?.tool_calls ?? []) {
        const entry = this.calls.get(tc.index) ?? { id: "", name: "", args: "" };
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) entry.name += tc.function.name;
        if (tc.function?.arguments) entry.args += tc.function.arguments;
        if (tc.extra_content && typeof tc.extra_content === "object") {
          entry.extra = { ...entry.extra, ...tc.extra_content };
        }
        this.calls.set(tc.index, entry);
      }
      if (choice.finish_reason) this.finishReason = choice.finish_reason;
    }
  }

  toolCalls(): OaiToolCall[] {
    return [...this.calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([i, c]) => ({
        id: c.id || `call_${i}_${Date.now()}`,
        type: "function" as const,
        function: { name: c.name, arguments: c.args || "{}" },
        ...(c.extra ? { extra_content: c.extra } : {}),
      }));
  }
}

/** Request headers for an OpenAI-compatible endpoint, honoring the provider's auth style. */
export function requestHeaders(cfg: ProviderConfig, apiKey: string | undefined): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json", ...(cfg.headers ?? {}) };
  const style = cfg.authStyle ?? "bearer";
  // Local servers often require *some* key; send a placeholder rather than nothing.
  const key = apiKey || (style === "bearer" ? "kingagent-no-key" : undefined);
  if (key && style === "bearer") headers.authorization = `Bearer ${key}`;
  else if (key && style === "api-key") headers["api-key"] = key;
  else if (key && style === "x-api-key") headers["x-api-key"] = key;
  return headers;
}

/**
 * A readable, key-free error for a non-2xx response of an OpenAI-style endpoint.
 * Server text is reduced to its message and scrubbed of the key and bearer tokens.
 */
export function httpStatusError(label: string, status: number, body: string, apiKey: string | undefined): ProviderError {
  const detail = errorDetail(body, apiKey);
  if (status >= 300 && status < 400) {
    return new ProviderError(tm("main.provider.redirect", { label, status }), "INVALID_ENDPOINT");
  }
  if (status === 401 || status === 403) return new ProviderError(tm("main.provider.rejectedKey", { label, status, detail: detail ? ` ${detail}` : "" }), "INVALID_API_KEY");
  return new ProviderError(
    detail ? tm("main.provider.httpStatusDetail", { label, status, detail }) : tm("main.provider.httpStatus", { label, status }),
    statusFromHttp(status, detail),
  );
}

export function parseToolArguments(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return { __invalid_json: raw };
  }
}

/** Any server that implements the OpenAI chat-completions API: OpenAI, OpenRouter, Ollama, LM Studio, vLLM… */
export class OpenAICompatibleSession implements ProviderSession {
  readonly runsOwnTools = false;
  readonly imageInput = true;
  private messages: OaiMessage[];

  constructor(
    protected readonly cfg: ProviderConfig,
    protected readonly apiKey: string | undefined,
    state?: unknown,
    /** Providers that reuse this transport (FreeLLMAPI) keep their own identity. */
    readonly kind: ProviderKind = "openai-compatible",
  ) {
    const s = state as { messages?: OaiMessage[] } | undefined;
    this.messages = Array.isArray(s?.messages) ? s.messages : [];
  }

  serialize(): unknown {
    return { messages: this.messages };
  }

  addUserMessage(text: string, images: UserImage[] = []): void {
    const last = this.messages[this.messages.length - 1];
    if (last?.role === "assistant" && last.tool_calls?.length) {
      for (const tc of last.tool_calls) {
        this.messages.push({ role: "tool", tool_call_id: tc.id, content: "Cancelled before this tool ran." });
      }
    }
    if (!images.length) {
      this.messages.push({ role: "user", content: text });
      return;
    }
    const parts: OaiUserPart[] = images.map((img) => ({ type: "image_url", image_url: { url: `data:${img.mediaType};base64,${img.data}` } }));
    if (text) parts.push({ type: "text", text });
    this.messages.push({ role: "user", content: parts });
  }

  trimHistory(maxTokens: number): number {
    const outputs = this.messages
      .filter((m): m is Extract<OaiMessage, { role: "tool" }> => m.role === "tool")
      .map((m) => ({ get: () => m.content, set: (v: string) => (m.content = v) }));
    return trimOutputs(outputs, () => estimateTokens(this.messages), maxTokens);
  }

  addToolResults(results: ToolResult[]): void {
    for (const r of results) {
      this.messages.push({ role: "tool", tool_call_id: r.id, content: r.isError ? `ERROR: ${r.content}` : r.content });
    }
  }

  /* Hooks for providers that reuse this transport (FreeLLMAPI). */

  /** The message when no model is configured. */
  protected missingModelMessage(): string {
    return tm("main.provider.setModel", { label: this.cfg.label });
  }

  /** Checks before any request; throw a ProviderError to refuse the turn. */
  protected beforeTurn(_tools: TurnArgs["tools"]): void {}

  /**
   * Base URL (without /chat/completions), headers and redirect policy for the request.
   * Redirects are never followed: fetch keeps x-api-key / api-key headers on a cross-origin
   * redirect, which would hand the key to another host.
   */
  protected requestTarget(): { base: string; headers: Record<string, string>; redirect?: RequestRedirect } {
    const base = (this.cfg.baseUrl ?? "").replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(base)) throw new ProviderError(tm("main.provider.needsHttp", { label: this.cfg.label }), "INVALID_ENDPOINT");
    return { base, headers: requestHeaders(this.cfg, this.apiKey), redirect: "manual" };
  }

  /** The error for a non-2xx response; `body` is the raw response text. */
  protected httpError(status: number, body: string): ProviderError {
    return httpStatusError(this.cfg.label, status, body, this.apiKey);
  }

  /** An in-stream error frame to raise instead of continuing; generic providers ignore such frames. */
  protected streamError(_chunk: unknown): ProviderError | null {
    return null;
  }

  async runTurn({ system, tools, signal, cb }: TurnArgs): Promise<TurnResult> {
    if (!this.cfg.model) throw new ProviderError(this.missingModelMessage());
    this.beforeTurn(tools);
    const { base, headers, redirect } = this.requestTarget();
    const body: Record<string, unknown> = {
      model: this.cfg.model,
      stream: true,
      stream_options: { include_usage: true },
      messages: [{ role: "system", content: system }, ...this.messages],
    };
    if (this.cfg.maxTokens > 0) body.max_tokens = this.cfg.maxTokens;
    if (tools.length) {
      body.tools = tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.inputSchema },
      }));
    }
    Object.assign(body, this.cfg.extraBody ?? {});

    let res: Response;
    try {
      res = await fetch(`${base}/chat/completions`, { method: "POST", headers, body: JSON.stringify(body), signal, ...(redirect ? { redirect } : {}) });
    } catch (err) {
      if (signal.aborted) throw err;
      throw new ProviderError(tm("main.provider.cannotReach", { base, error: (err as Error).message }), "INVALID_ENDPOINT");
    }
    if (!res.ok || !res.body) {
      throw this.httpError(res.status, await res.text().catch(() => ""));
    }

    const acc = new ChunkAccumulator();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { events, rest } = splitSse(buffer);
      buffer = rest;
      for (const ev of events) {
        if (ev === "[DONE]") continue;
        let chunk: StreamChunk;
        try {
          chunk = JSON.parse(ev) as StreamChunk;
        } catch {
          continue; // keep-alive or malformed line
        }
        const failed = this.streamError(chunk);
        if (failed) {
          await reader.cancel().catch(() => {});
          throw failed;
        }
        acc.push(chunk, cb.onText, cb.onThinking);
      }
    }
    cb.onUsage(acc.inputTokens, acc.outputTokens);

    const calls = acc.toolCalls();
    this.messages.push({ role: "assistant", content: acc.text || null, ...(calls.length ? { tool_calls: calls } : {}) });

    if (acc.finishReason === "length") {
      if (calls.length) {
        this.addToolResults(calls.map((c) => ({ id: c.id, content: "Not run: output limit reached mid tool call.", isError: true })));
      }
      return { stop: "max_tokens", toolCalls: [] };
    }
    if (calls.length) {
      const toolCalls: ToolCall[] = calls.map((c) => ({
        id: c.id,
        name: c.function.name,
        input: parseToolArguments(c.function.arguments),
      }));
      return { stop: "tool_use", toolCalls };
    }
    return { stop: "end", toolCalls: [] };
  }
}
