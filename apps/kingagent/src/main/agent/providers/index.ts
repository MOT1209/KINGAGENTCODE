import type { ProviderConfig } from "../../../shared/types";
import { AnthropicSession } from "./anthropic";
import { ClaudeCliSession } from "./claudeCli";
import { OpenAICompatibleSession } from "./openaiCompatible";
import { OpenAIResponsesSession } from "./openaiResponses";
import { AcpAgentSession } from "./acp";
import { FreeLlmApiSession } from "./freellmapi";
import type { FreeLlmModel } from "../../../shared/freellmapi";
import type { ProviderSession } from "./types";

/** Build a provider session, restoring native state when it belongs to the same provider kind. */
export function createProviderSession(
  cfg: ProviderConfig,
  apiKey: string | undefined,
  native: { kind: string; state: unknown } | null,
  opts: { freeLlmModel?: () => FreeLlmModel | undefined } = {},
): ProviderSession {
  const state = native && native.kind === cfg.kind ? native.state : undefined;
  switch (cfg.kind) {
    case "anthropic":
      return new AnthropicSession(cfg, apiKey, state);
    case "openai-compatible":
      return cfg.wire === "responses"
        ? new OpenAIResponsesSession(cfg, apiKey, state)
        : new OpenAICompatibleSession(cfg, apiKey, state);
    case "claude-cli":
      return new ClaudeCliSession(cfg, state);
    case "acp-agent":
      return new AcpAgentSession(cfg, state);
    case "freellmapi":
      // FreeLLMAPI serves the OpenAI Chat Completions wire (streaming, tools); the
      // transport is shared, the provider identity and its native state are its own.
      return new FreeLlmApiSession(cfg, apiKey, state, opts.freeLlmModel);
  }
}
