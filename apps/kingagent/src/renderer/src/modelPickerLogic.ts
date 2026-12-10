/** Pure helpers of the model picker (tested without a window). */
import type { CatalogModel } from "../../shared/modelCatalog";
import type { Effort, ProviderConfig } from "../../shared/types";

export const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

/** Kinds whose models come from a catalog the picker can list. */
export const hasModelList = (cfg: ProviderConfig) => cfg.kind === "anthropic" || cfg.kind === "openai-compatible" || cfg.kind === "opencode-zen" || cfg.kind === "opencode-go";

/** Anthropic effort levels apply when the endpoint supports them (api.anthropic.com by default). */
export const hasEffort = (cfg: ProviderConfig) => cfg.kind === "anthropic" && (cfg.anthropicFeatures?.effort ?? !cfg.baseUrl);

/** FreeLLMAPI picks the model itself: choosing it uses its router (auto) unless a model is set. */
export const FREELLM_ROUTER = "auto";

export const contextLabel = (n?: number) => (!n ? "" : n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : `${Math.round(n / 1000)}K`);

/** Short model name for the button: "claude-opus-5-5" → "Opus 5.5". */
export function shortModel(model: string): string {
  const m = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i.exec(model);
  if (m) return `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}`;
  return model.replace(/^[^/]+\//, "");
}

export function isChatModel(m: CatalogModel): boolean {
  return !m.type || /chat|text|language|llm|completion/i.test(m.type);
}

