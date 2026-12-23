import { isRoutingAliasId, normalizeFreeLlmBaseUrl, type FreeLlmModel } from "../../../shared/freellmapi";
import type { ProviderConfig } from "../../../shared/types";
import { statusFromErrorMessage, statusFromHttp } from "../../../shared/modelCatalog";
import { errorDetail, freeLlmHeaders } from "../../freellmapi";
import { OpenAICompatibleSession } from "./openaiCompatible";
import { ProviderError, type TurnArgs } from "./types";
import { tm } from "../../i18n";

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
    return tm("main.provider.freeNoModel", { label: this.cfg.label });
  }

  /** Router entries (auto, auto:<x>, fusion, gateway-owned aliases) pick a model per request. */
  private isRouter(info: FreeLlmModel | undefined): boolean {
    return info?.entry === "router" || isRoutingAliasId(this.cfg.model);
  }

  protected override beforeTurn(tools: TurnArgs["tools"]): void {
    if (!this.apiKey) {
      throw new ProviderError(tm("main.provider.freeNoKey", { label: this.cfg.label }), "INVALID_API_KEY");
    }
    // Never pretend tools worked: a model the gateway lists without "tools" support is refused
    // up front. Routers are exempt (by catalog entry or alias id): the router skips models
    // without tools when a request carries tools.
    const info = this.modelInfo();
    if (tools.length && info?.supportsTools === false && !this.isRouter(info)) {
      throw new ProviderError(tm("main.provider.freeNoTools", { model: this.cfg.model }), "UNSUPPORTED");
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
    const detail = errorDetail(raw, this.apiKey) || tm("main.provider.noDetails");
    const failure = new ProviderError(tm("main.provider.freeStreamError", { label: this.cfg.label, detail }));
    const status = statusFromErrorMessage(raw);
    if (status === "RATE_LIMITED" || status === "SERVICE_UNAVAILABLE") failure.retry = "yes";
    return failure;
  }

  protected override httpError(status: number, body: string): ProviderError {
    const detail = errorDetail(body, this.apiKey);
    const said = detail ? tm("main.provider.gatewaySaid", { detail }) : "";
    const label = this.cfg.label;
    if (status >= 300 && status < 400) {
      return new ProviderError(tm("main.provider.freeRedirect", { label, status }), "INVALID_ENDPOINT");
    }
    if (status === 401 || status === 403) return new ProviderError(tm("main.provider.freeRejectedKey", { label, status, said }), "INVALID_API_KEY");
    if (status === 400 && this.isRouter(this.modelInfo())) {
      return new ProviderError(tm("main.provider.freeCannotRoute", { label, model: this.cfg.model, said }), "MODEL_NOT_FOUND");
    }
    if (status === 404) return new ProviderError(tm("main.provider.freeUnknownModel", { label, model: this.cfg.model, said }), "MODEL_NOT_FOUND");
    if (status === 429 || status === 503) {
      return new ProviderError(
        tm("main.provider.freeUnavailable", { label, model: this.cfg.model, status, said }),
        status === 429 ? "RATE_LIMITED" : "SERVICE_UNAVAILABLE",
      );
    }
    return new ProviderError(tm("main.provider.freeHttp", { label, status, said }), statusFromHttp(status, detail));
  }
}
