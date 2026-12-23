import type { ProviderConfig } from "../../../shared/types";
import { httpStatusError, requestHeaders } from "./openaiCompatible";
import { brokenOff, markConnection, markHttp, readSse } from "./retry";
import { tm } from "../../i18n";
import { ProviderError, estimateTokens, trimOutputs, type ProviderSession, type ToolCall, type ToolResult, type TurnArgs, type TurnResult, type UserImage } from "./types";

type InputItem = Record<string, unknown>;

interface ResponseObject {
  status?: string;
  output?: InputItem[];
  usage?: { input_tokens?: number; output_tokens?: number };
  incomplete_details?: { reason?: string } | null;
  error?: { message?: string; code?: string } | null;
}

/** Providers known to return encrypted reasoning for stateless (store: false) use. */
const ENCRYPTED_REASONING = new Set(["openai", "azure-openai", "xai", "custom-responses"]);

/**
 * Turn the output items of one response into input items for the next request.
 * With store: false the server keeps nothing, so item ids that point at stored
 * state are dropped; reasoning items travel with their encrypted content.
 */
export function outputToInput(output: InputItem[]): InputItem[] {
  const items: InputItem[] = [];
  for (const item of output) {
    if (item.type === "reasoning") {
      if (item.encrypted_content) items.push(item);
    } else if (item.type === "function_call" || item.type === "message") {
      const { id: _id, status: _status, ...rest } = item;
      items.push(rest);
    }
  }
  return items;
}

export interface ResponsesStreamState {
  completed: ResponseObject | null;
  failure: string | null;
  /** The API's error code, e.g. server_error. */
  failureCode?: string;
}

/** Apply one Responses streaming event. */
export function applyResponsesEvent(
  event: Record<string, unknown>,
  state: ResponsesStreamState,
  onText: (d: string) => void,
  onThinking: (d: string) => void,
): void {
  switch (event.type) {
    case "response.output_text.delta":
      if (typeof event.delta === "string") onText(event.delta);
      break;
    case "response.reasoning_summary_text.delta":
    case "response.reasoning_text.delta":
      if (typeof event.delta === "string") onThinking(event.delta);
      break;
    case "response.completed":
    case "response.incomplete":
      state.completed = (event.response as ResponseObject) ?? {};
      break;
    case "response.failed":
      state.failure = (event.response as ResponseObject)?.error?.message ?? "The response failed.";
      state.failureCode = (event.response as ResponseObject)?.error?.code;
      break;
    case "error":
      state.failure = String((event as { message?: string }).message ?? "Stream error.");
      state.failureCode = String((event as { code?: unknown }).code ?? "");
      break;
  }
}

/** OpenAI Responses API (`POST /responses`), required for tool calling on GPT-6.x; also xAI, Azure v1, Perplexity. */
export class OpenAIResponsesSession implements ProviderSession {
  readonly kind = "openai-compatible" as const;
  readonly runsOwnTools = false;
  readonly imageInput = true;
  private input: InputItem[];

  constructor(
    private readonly cfg: ProviderConfig,
    private readonly apiKey: string | undefined,
    state?: unknown,
  ) {
    const s = state as { responsesInput?: InputItem[] } | undefined;
    this.input = Array.isArray(s?.responsesInput) ? s.responsesInput : [];
  }

  serialize(): unknown {
    return { responsesInput: this.input };
  }

  /** Function calls in the history that never got an output (e.g. after a cancel). */
  private unanswered(): string[] {
    const answered = new Set(this.input.filter((i) => i.type === "function_call_output").map((i) => i.call_id));
    return this.input.filter((i) => i.type === "function_call" && !answered.has(i.call_id)).map((i) => String(i.call_id));
  }

  addUserMessage(text: string, images: UserImage[] = []): void {
    for (const callId of this.unanswered()) {
      this.input.push({ type: "function_call_output", call_id: callId, output: "Cancelled before this tool ran." });
    }
    const content: InputItem[] = images.map((img) => ({ type: "input_image", image_url: `data:${img.mediaType};base64,${img.data}` }));
    if (text) content.push({ type: "input_text", text });
    this.input.push({ role: "user", content });
  }

  trimHistory(maxTokens: number): number {
    const outputs = this.input
      .filter((i) => i.type === "function_call_output")
      .map((i) => ({ get: () => String(i.output ?? ""), set: (v: string) => (i.output = v) }));
    return trimOutputs(outputs, () => estimateTokens(this.input), maxTokens);
  }

  historyTokens(): number {
    return estimateTokens(this.input);
  }

  checkpoint(): () => void {
    const length = this.input.length;
    return () => void this.input.splice(length);
  }

  replaceHistory(text: string, images: UserImage[]): void {
    this.input = [];
    this.addUserMessage(text, images);
  }

  addToolResults(results: ToolResult[]): void {
    for (const r of results) {
      this.input.push({ type: "function_call_output", call_id: r.id, output: r.isError ? `ERROR: ${r.content}` : r.content });
    }
  }

  async runTurn({ system, tools, signal, cb }: TurnArgs): Promise<TurnResult> {
    if (!this.cfg.model) throw new ProviderError(tm("main.provider.setModelAi", { label: this.cfg.label }));
    const base = (this.cfg.baseUrl ?? "").replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(base)) throw new ProviderError(tm("main.provider.needsHttp", { label: this.cfg.label }), "INVALID_ENDPOINT");
    const body: Record<string, unknown> = {
      model: this.cfg.model,
      instructions: system,
      input: this.input,
      stream: true,
      store: false,
    };
    if (this.cfg.maxTokens > 0) body.max_output_tokens = this.cfg.maxTokens;
    if (ENCRYPTED_REASONING.has(this.cfg.presetId ?? "")) body.include = ["reasoning.encrypted_content"];
    if (tools.length) {
      body.tools = tools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: t.inputSchema }));
    }
    Object.assign(body, this.cfg.extraBody ?? {});

    let res: Response;
    try {
      res = await fetch(`${base}/responses`, {
        method: "POST",
        headers: requestHeaders(this.cfg, this.apiKey),
        body: JSON.stringify(body),
        signal,
        // Never follow redirects: fetch keeps api-key / x-api-key headers across origins.
        redirect: "manual",
      });
    } catch (err) {
      if (signal.aborted) throw err;
      throw markConnection(new ProviderError(tm("main.provider.cannotReach", { base, error: (err as Error).message }), "INVALID_ENDPOINT"), err);
    }
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "");
      throw markHttp(httpStatusError(this.cfg.label, res.status, text, this.apiKey), res.status, text, res.headers);
    }

    const state: ResponsesStreamState = { completed: null, failure: null };
    for await (const ev of readSse(res, this.cfg.label, signal)) {
      if (ev === "[DONE]") continue;
      try {
        applyResponsesEvent(JSON.parse(ev) as Record<string, unknown>, state, cb.onText, cb.onThinking);
      } catch {
        /* ignore malformed lines */
      }
    }
    if (state.failure) {
      const err = new ProviderError(`${this.cfg.label}: ${state.failure}`);
      if (state.failureCode === "server_error" || state.failureCode === "rate_limit_exceeded") err.retry = "yes";
      throw err;
    }
    const response = state.completed;
    if (!response) throw brokenOff(this.cfg.label);
    cb.onUsage(response.usage?.input_tokens ?? 0, response.usage?.output_tokens ?? 0);

    const output = response.output ?? [];
    this.input.push(...outputToInput(output));
    const calls: ToolCall[] = output
      .filter((i) => i.type === "function_call")
      .map((i) => {
        let input: unknown;
        try {
          input = JSON.parse(String(i.arguments ?? "{}"));
        } catch {
          input = { __invalid_json: i.arguments };
        }
        return { id: String(i.call_id), name: String(i.name), input };
      });

    if (response.status === "incomplete") {
      if (calls.length) {
        this.addToolResults(calls.map((c) => ({ id: c.id, content: "Not run: output limit reached mid tool call.", isError: true })));
      }
      return { stop: "max_tokens", toolCalls: [], detail: response.incomplete_details?.reason };
    }
    if (calls.length) return { stop: "tool_use", toolCalls: calls };
    return { stop: "end", toolCalls: [] };
  }
}
