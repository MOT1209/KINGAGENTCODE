import { isRoutingAliasId, normalizeFreeLlmBaseUrl, type FreeLlmModel } from "../../../shared/freellmapi";
import type { ProviderConfig } from "../../../shared/types";
import { errorDetail, freeLlmHeaders } from "../../freellmapi";
import { OpenAICompatibleSession } from "./openaiCompatible";
import { ProviderError, type TurnArgs } from "./types";

/**
 * Runs turns through a FreeLLMAPI gateway: OpenAI Chat Completions (streaming, tools,
 * system prompt, history, cancellation) to the configured base URL with the unified key.
 * The model id — a catalog id or a routing alias such as auto:fast — is sent unchanged.
 */
export class FreeLlmApiSession extends OpenAICompatibleSession {
  constructor(
    cfg: ProviderConfig,
    apiKey: string | undefined,
    state: unknown,
    /** Catalog entry of the selected model, read fresh every turn (undefined when not cached). */
    private readonly modelInfo: () => FreeLlmModel | undefined = () => undefined,
  ) {
    super(cfg, apiKey, state, "freellmapi");
  }

  protected override missingModelMessage(): string {
    return `No model is selected for "${this.cfg.label}". In Settings → Providers, pick a model marked “tools” or a routing mode such as auto.`;
  }

  /** Router entries (auto, auto:<x>, fusion, gateway-owned aliases) pick a model per request. */
  private isRouter(info: FreeLlmModel | undefined): boolean {
    return info?.entry === "router" || isRoutingAliasId(this.cfg.model);
  }

  protected override beforeTurn(tools: TurnArgs["tools"]): void {
    if (!this.apiKey) {
      throw new ProviderError(`No unified API key is stored for "${this.cfg.label}". Copy it from the Keys page of the FreeLLMAPI dashboard into Settings → Providers.`);
    }
    // Never pretend tools worked: a model the gateway lists without "tools" support is refused
    // up front. Routers are exempt (by catalog entry or alias id): the router skips models
    // without tools when a request carries tools.
    const info = this.modelInfo();
    if (tools.length && info?.supportsTools === false && !this.isRouter(info)) {
      throw new ProviderError(
        `"${this.cfg.model}" does not support tool calls (FreeLLMAPI lists no "tools" in its supported_parameters), and KingAgent's agent needs tools. ` +
          `Choose a model marked “tools” or a routing mode such as auto in Settings → Providers.`,
      );
    }
  }

  protected override requestTarget(): { base: string; headers: Record<string, string>; redirect: RequestRedirect } {
    const base = normalizeFreeLlmBaseUrl(this.cfg.baseUrl);
    if (!base.ok) throw new ProviderError(`${this.cfg.label}: ${base.error}`);
    const { accept: _accept, ...rest } = freeLlmHeaders(this.cfg, this.apiKey);
    // Redirects are not followed, so the key only ever goes to the configured address.
    return { base: base.url, headers: { "content-type": "application/json", ...rest }, redirect: "manual" };
  }

  /**
   * After content has started (or after an early keep-alive flush), FreeLLMAPI reports a
   * failure as an in-band `{"error": …}` frame on an HTTP 200 stream (docs/en/architecture/
   * 03-streaming-pipeline.md). Surface it instead of ending the turn as if it had succeeded.
   */
  protected override streamError(chunk: unknown): ProviderError | null {
    const err = (chunk as { error?: unknown } | null)?.error;
    if (err === undefined || err === null) return null;
    const raw = typeof err === "string" ? err : typeof (err as { message?: unknown }).message === "string" ? (err as { message: string }).message : JSON.stringify(err);
    const detail = errorDetail(raw, this.apiKey) || "no details";
    return new ProviderError(`${this.cfg.label} stopped the response with an error: ${detail}`);
  }

  protected override httpError(status: number, body: string): ProviderError {
    const detail = errorDetail(body, this.apiKey);
    const said = detail ? ` Gateway said: ${detail}` : "";
    const label = this.cfg.label;
    if (status >= 300 && status < 400) {
      return new ProviderError(`${label} redirected the request (HTTP ${status}). Set the final address as the base URL; the key is not sent to redirects.`);
    }
    if (status === 401 || status === 403) return new ProviderError(`${label} rejected the unified API key (HTTP ${status}).${said}`);
    if (status === 400 && this.isRouter(this.modelInfo())) {
      return new ProviderError(
        `${label} cannot route "${this.cfg.model}" (HTTP 400): this routing mode or profile is not available on this gateway, or no enabled model can serve it. Refresh the catalog or use auto.${said}`,
      );
    }
    if (status === 404) return new ProviderError(`${label} does not know the model "${this.cfg.model}" (HTTP 404). Refresh the catalog and pick another model.${said}`);
    if (status === 429 || status === 503) {
      return new ProviderError(
        `${label} could not serve "${this.cfg.model}" right now (HTTP ${status}): its upstream keys are rate-limited, out of quota or missing. Try again later, pick another model, or use a routing mode such as auto.${said}`,
      );
    }
    return new ProviderError(`${label} returned HTTP ${status}.${said}`);
  }
}
