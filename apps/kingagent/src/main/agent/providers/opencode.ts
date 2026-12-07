import { ANTHROPIC_COMPAT } from "../../../shared/providerCatalog";
import type { CatalogModel } from "../../../shared/modelCatalog";
import { OPENCODE_SERVICES, openCodeSessionId, serviceOfKind, validateOpenCodeApiRoot, type OpenCodeService } from "../../../shared/opencode";
import type { ProviderConfig } from "../../../shared/types";
import { openCodeUserAgent } from "../../opencode";
import { AnthropicSession } from "./anthropic";
import { OpenAICompatibleSession } from "./openaiCompatible";
import { OpenAIResponsesSession } from "./openaiResponses";
import { ProviderError, type ProviderSession, type ToolResult, type TurnArgs, type TurnResult } from "./types";

type Wire = NonNullable<CatalogModel["wire"]>;

/** Looks up the selected model in the service catalog (cache first, then a fresh fetch). */
export type OpenCodeModelResolver = (signal: AbortSignal) => Promise<CatalogModel | undefined>;

interface SavedState {
  wire: Wire;
  state: unknown;
}

/**
 * OpenCode Zen / Go. Each model is served over the API its catalog entry names, so a turn
 * runs through the matching existing transport — Chat Completions, Responses or Anthropic
 * Messages — pointed at the catalog's API root, which must lie under this service's root
 * on https://opencode.ai (checked again here, not only when the catalog was parsed).
 */
export class OpenCodeSession implements ProviderSession {
  readonly runsOwnTools = false;
  readonly kind: "opencode-zen" | "opencode-go";
  private readonly service: OpenCodeService;
  private inner: ProviderSession | null = null;
  private wire: Wire | null = null;
  private readonly pending: string[] = [];
  private restored: SavedState | null;
  private warned = false;

  constructor(
    private readonly cfg: ProviderConfig,
    private readonly apiKey: string | undefined,
    state: unknown,
    private readonly resolve: OpenCodeModelResolver,
    /** KingAgent session id: Go needs one stable x-opencode-session per conversation. */
    private readonly sessionId?: string,
  ) {
    const service = serviceOfKind(cfg.kind);
    if (!service) throw new ProviderError(`"${cfg.label}" is not an OpenCode provider.`);
    this.service = service;
    this.kind = cfg.kind as "opencode-zen" | "opencode-go";
    const s = state as Partial<SavedState> | undefined;
    this.restored = s && (s.wire === "chat-completions" || s.wire === "responses" || s.wire === "messages") ? { wire: s.wire, state: s.state } : null;
  }

  serialize(): unknown {
    if (this.inner && this.wire) return { wire: this.wire, state: this.inner.serialize() };
    return this.restored;
  }

  addUserMessage(text: string): void {
    if (this.inner) this.inner.addUserMessage(text);
    else this.pending.push(text);
  }

  addToolResults(results: ToolResult[]): void {
    if (!this.inner) throw new ProviderError("Tool results arrived before the first turn.");
    this.inner.addToolResults(results);
  }

  trimHistory(maxTokens: number): number {
    return this.inner?.trimHistory?.(maxTokens) ?? 0;
  }

  /** Headers OpenCode asks clients to send: their own User-Agent; for Go a stable session id. */
  private headers(): Record<string, string> {
    return {
      "user-agent": openCodeUserAgent(),
      ...(this.service === "go" ? { "x-opencode-session": openCodeSessionId(this.sessionId) } : {}),
    };
  }

  private build(model: CatalogModel, notice: TurnArgs["cb"]["onNotice"]): void {
    const label = this.cfg.label;
    const wire = model.wire;
    const root = validateOpenCodeApiRoot(model.apiBaseUrl, this.service);
    if (!wire || !root) throw new ProviderError(`${label}: the catalog gives "${model.id}" no API that KingAgent can use. Pick another model.`);
    const maxTokens = model.maxOutput && this.cfg.maxTokens > 0 ? Math.min(this.cfg.maxTokens, model.maxOutput) : this.cfg.maxTokens;
    const base: ProviderConfig = {
      ...this.cfg,
      maxTokens,
      authStyle: "bearer",
      headers: this.headers(),
      extraBody: undefined,
    };
    let state: unknown;
    if (this.restored && this.restored.wire === wire) state = this.restored.state;
    else if (this.restored) {
      notice("warn", `"${model.id}" uses a different API than the model this conversation started with; earlier messages stay visible but are not sent.`);
    }
    if (wire === "messages") {
      // The Anthropic SDK appends /v1/messages itself.
      const anthropicRoot = root.replace(/\/v1$/, "");
      this.inner = new AnthropicSession({ ...base, kind: "anthropic", baseUrl: anthropicRoot, anthropicFeatures: { ...ANTHROPIC_COMPAT } }, this.apiKey, state);
    } else if (wire === "responses") {
      this.inner = new OpenAIResponsesSession({ ...base, kind: "openai-compatible", wire: "responses", baseUrl: root }, this.apiKey, state);
    } else {
      this.inner = new OpenAICompatibleSession({ ...base, kind: "openai-compatible", wire: "chat-completions", baseUrl: root }, this.apiKey, state, this.kind);
    }
    this.wire = wire;
    this.restored = null;
    for (const text of this.pending.splice(0)) this.inner.addUserMessage(text);
  }

  async runTurn(args: TurnArgs): Promise<TurnResult> {
    const info = OPENCODE_SERVICES[this.service];
    if (!this.cfg.model) throw new ProviderError(`No model is selected for "${this.cfg.label}". Pick one in Settings → Providers.`);
    if (!this.apiKey) throw new ProviderError(`No API key is stored for "${this.cfg.label}". Create one at ${info.keyUrl} and save it in Settings → Providers.`);
    if (!this.inner) {
      let model: CatalogModel | undefined;
      try {
        model = await this.resolve(args.signal);
      } catch (err) {
        if (args.signal.aborted) throw err;
        throw new ProviderError(`${this.cfg.label}: could not read the model catalog to find "${this.cfg.model}": ${(err as Error).message}`);
      }
      if (!model) {
        throw new ProviderError(`"${this.cfg.model}" is not in the ${info.label} catalog (model not found). Refresh the models in Settings → Providers and pick another.`);
      }
      if (!model.usable) throw new ProviderError(`"${model.id}" cannot be used in KingAgent: ${model.unusableReason ?? "unsupported model."}`);
      if (args.tools.length && model.supportsTools === false) {
        throw new ProviderError(`"${model.id}" does not support tool calls (per the ${info.label} catalog), and KingAgent's agent needs tools. Pick a model marked “tools”.`);
      }
      if (model.restriction && !this.warned) {
        this.warned = true;
        args.cb.onNotice("warn", model.restriction);
      }
      this.build(model, args.cb.onNotice);
    }
    return this.inner!.runTurn(args);
  }
}
