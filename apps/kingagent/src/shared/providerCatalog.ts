// Provider presets researched 2026-12-05 (see reports/AI providers for KingAgent.md).
// Model IDs change fast: they are editable suggestions; use "Fetch models" where supported.
import { FREELLMAPI_DEFAULT_TIMEOUT_MS, FREELLMAPI_DOCS_URL, FREELLMAPI_PRESET_ID, FREELLMAPI_SUGGESTED_BASE_URLS } from "./freellmapi";
import { OPENCODE_GO_PRESET_ID, OPENCODE_SERVICES, OPENCODE_ZEN_PRESET_ID } from "./opencode";
import type { AnthropicFeatures, AuthStyle, OpenAIWire, ProviderConfig, ProviderKind } from "./types";

export type ProviderCategory = "api" | "gateway" | "platform" | "cloud" | "asia" | "subscription" | "local" | "custom";

export const CATEGORY_LABELS: Record<ProviderCategory, string> = {
  api: "Model labs (API key)",
  gateway: "AI gateways & model aggregators",
  platform: "Inference platforms & routers",
  cloud: "Enterprise cloud",
  asia: "China & Asia",
  subscription: "Subscriptions (official CLIs)",
  local: "Local & self-hosted",
  custom: "Custom / manual",
};

export interface ProviderPreset {
  presetId: string;
  category: ProviderCategory;
  name: string;
  kind: ProviderKind;
  wire?: OpenAIWire;
  /** May contain {placeholders} the user must fill (e.g. {resource}, {region}). */
  baseUrl?: string;
  authStyle?: AuthStyle;
  needsKey: boolean;
  headers?: Record<string, string>;
  extraBody?: Record<string, unknown>;
  anthropicFeatures?: AnthropicFeatures;
  /** Suggested model IDs; the first is the default. */
  models: string[];
  /** GET {base}/models is documented. */
  modelList: boolean;
  maxTokens: number;
  contextLimit: number;
  command?: string;
  args?: string[];
  docsUrl: string;
  keyUrl?: string;
  install?: string;
  login?: string;
  notes?: string;
  /** Terms the user must respect; shown prominently. */
  terms?: string;
}

/** Features for api.anthropic.com. */
export const ANTHROPIC_FULL: AnthropicFeatures = {
  adaptiveThinking: true,
  effort: true,
  promptCaching: true,
  toolSearch: true,
  eagerToolStreaming: true,
};
/** Conservative set for third-party Anthropic-compatible endpoints. */
export const ANTHROPIC_COMPAT: AnthropicFeatures = {
  adaptiveThinking: false,
  effort: false,
  promptCaching: false,
  toolSearch: false,
  eagerToolStreaming: false,
};
/** Claude served by a cloud (Bedrock/Foundry/AWS): Claude models, but beta features vary. */
const ANTHROPIC_CLOUD: AnthropicFeatures = { ...ANTHROPIC_FULL, toolSearch: false, eagerToolStreaming: false };

const PLAN_TERMS =
  "Coding-plan subscriptions are limited to the vendor's officially supported coding tools. Check that KingAgent is allowed before using a plan key; KingAgent never disguises itself as another client.";
const CLI_TERMS =
  "KingAgent runs the vendor's own, unmodified CLI after you sign in with that CLI. It never reads or reuses the CLI's saved login tokens.";

const oa = (
  p: Omit<ProviderPreset, "kind" | "authStyle" | "wire" | "needsKey" | "maxTokens" | "contextLimit"> &
    Partial<Pick<ProviderPreset, "authStyle" | "wire" | "needsKey" | "maxTokens" | "contextLimit">>,
): ProviderPreset => ({
  kind: "openai-compatible",
  wire: "chat-completions",
  authStyle: "bearer",
  needsKey: true,
  maxTokens: 16_000,
  contextLimit: 128_000,
  ...p,
});

const local = (presetId: string, name: string, baseUrl: string, docsUrl: string, notes: string, models: string[] = []): ProviderPreset =>
  oa({ presetId, category: "local", name, baseUrl, docsUrl, notes, models, modelList: true, authStyle: "bearer", needsKey: false, maxTokens: 8_192, contextLimit: 32_768 });

const acp = (presetId: string, name: string, command: string, args: string[], docsUrl: string, install: string, login: string, notes?: string): ProviderPreset => ({
  presetId,
  category: "subscription",
  name,
  kind: "acp-agent",
  needsKey: false,
  command,
  args,
  models: [],
  modelList: false,
  maxTokens: 0,
  contextLimit: 1_000_000,
  docsUrl,
  install,
  login,
  notes,
  terms: CLI_TERMS,
});

export const PROVIDER_PRESETS: ProviderPreset[] = [
  /* ---------- model labs ---------- */
  {
    presetId: "anthropic",
    category: "api",
    name: "Anthropic (Claude API)",
    kind: "anthropic",
    authStyle: "x-api-key",
    needsKey: true,
    anthropicFeatures: ANTHROPIC_FULL,
    models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"],
    modelList: true,
    maxTokens: 64_000,
    contextLimit: 1_000_000,
    docsUrl: "https://platform.claude.com/docs",
    keyUrl: "https://platform.claude.com/",
    notes: "Without a stored key KingAgent uses ANTHROPIC_API_KEY or an `ant auth login` profile.",
  },
  oa({
    presetId: "openai",
    category: "api",
    name: "OpenAI",
    wire: "responses",
    baseUrl: "https://api.openai.com/v1",
    models: ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-5.3-codex", "gpt-6-luna"],
    modelList: true,
    maxTokens: 32_000,
    contextLimit: 1_050_000,
    docsUrl: "https://platform.openai.com/docs",
    keyUrl: "https://platform.openai.com/api-keys",
    notes: "GPT-6.x requires the Responses API for tool calling.",
  }),
  oa({
    presetId: "gemini",
    category: "api",
    name: "Google Gemini (AI Studio)",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    models: ["gemini-4-hydrogen", "gemini-4-carbon", "gemini-4-neon"],
    modelList: true,
    maxTokens: 32_000,
    contextLimit: 1_000_000,
    docsUrl: "https://ai.google.dev/gemini-api/docs/openai",
    keyUrl: "https://aistudio.google.com/apikey",
    notes: "OpenAI-compatible layer (beta). Reasoning cannot be turned off on Gemini 3/4.",
  }),
  oa({
    presetId: "xai",
    category: "api",
    name: "xAI (Grok)",
    wire: "responses",
    baseUrl: "https://api.x.ai/v1",
    models: ["grok-4.7"],
    modelList: true,
    maxTokens: 32_000,
    contextLimit: 500_000,
    docsUrl: "https://docs.x.ai",
    keyUrl: "https://console.x.ai/team/default/api-keys",
  }),
  oa({
    presetId: "mistral",
    category: "api",
    name: "Mistral AI",
    baseUrl: "https://api.mistral.ai/v1",
    models: ["mistral-large-4-0"],
    modelList: true,
    contextLimit: 1_000_000,
    docsUrl: "https://docs.mistral.ai",
    keyUrl: "https://console.mistral.ai/api-keys",
  }),
  oa({
    presetId: "cohere",
    category: "api",
    name: "Cohere",
    baseUrl: "https://api.cohere.ai/compatibility/v1",
    models: ["command-a-plus-05-2026"],
    modelList: false,
    docsUrl: "https://docs.cohere.com/docs/compatibility-api",
    keyUrl: "https://dashboard.cohere.com/api-keys",
    notes: "Compatibility API: no parallel_tool_calls, n, logit_bias or service_tier.",
  }),
  oa({
    presetId: "perplexity",
    category: "api",
    name: "Perplexity (search & research)",
    wire: "responses",
    baseUrl: "https://api.perplexity.ai/v1",
    models: ["perplexity/sonar"],
    modelList: true,
    docsUrl: "https://docs.perplexity.ai",
    keyUrl: "https://console.perplexity.ai",
    notes: "Best for web research, not as the main coding model. Tool calling is not confirmed.",
  }),

  /* ---------- AI gateways & model aggregators ---------- */
  {
    presetId: FREELLMAPI_PRESET_ID,
    category: "gateway",
    name: "FreeLLMAPI",
    kind: "freellmapi",
    wire: "chat-completions",
    baseUrl: FREELLMAPI_SUGGESTED_BASE_URLS[0]!.url,
    authStyle: "bearer",
    needsKey: true,
    // No hardcoded catalog: models are discovered from the gateway's GET /v1/models.
    models: [],
    modelList: true,
    maxTokens: 8_192,
    contextLimit: 128_000,
    docsUrl: FREELLMAPI_DOCS_URL,
    notes:
      "A gateway you install and run yourself: it routes requests over the upstream provider keys you add in its dashboard. Use the unified API key from its Keys page. Not every model it lists is free or usable right now.",
  },

  {
    presetId: OPENCODE_ZEN_PRESET_ID,
    category: "gateway",
    name: "OpenCode Zen (pay-as-you-go)",
    kind: "opencode-zen",
    authStyle: "bearer",
    needsKey: true,
    // No hardcoded catalog: models, their API and pricing come from GET /inference/v1/models.
    models: [],
    modelList: true,
    maxTokens: 16_000,
    contextLimit: 200_000,
    docsUrl: OPENCODE_SERVICES.zen.docsUrl,
    keyUrl: OPENCODE_SERVICES.zen.keyUrl,
    notes:
      "OpenCode's hosted model API, billed per request from your OpenCode console balance. Each model is called over the API its catalog entry names (Chat Completions, Responses or Anthropic Messages). Gemini, image and embedding models are listed but cannot be used here. Not the opencode CLI — that is the “opencode” ACP agent.",
    terms:
      "OpenCode documents its free Zen models as for the OpenCode client only; KingAgent marks them and does not offer them as free. KingAgent identifies itself with its own User-Agent.",
  },
  {
    presetId: OPENCODE_GO_PRESET_ID,
    category: "gateway",
    name: "OpenCode Go (subscription)",
    kind: "opencode-go",
    authStyle: "bearer",
    needsKey: true,
    models: [],
    modelList: true,
    maxTokens: 16_000,
    contextLimit: 200_000,
    docsUrl: OPENCODE_SERVICES.go.docsUrl,
    keyUrl: OPENCODE_SERVICES.go.keyUrl,
    notes:
      "OpenCode's subscription plan (Go / Go Plus / Go Teams). Usage draws from the plan's 5-hour, weekly and monthly allowances; Test connection shows them. Models and their APIs come from GET /inference/go/v1/models.",
    terms:
      "OpenCode Go is designed for OpenCode and similar coding agents and monitors abuse. KingAgent sends its own User-Agent and one stable x-opencode-session id per conversation, as OpenCode asks; it is not on OpenCode's list of validated clients.",
  },

  /* ---------- inference platforms & routers ---------- */
  oa({
    presetId: "openrouter",
    category: "platform",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    headers: { "HTTP-Referer": "https://alking.ai", "X-OpenRouter-Title": "KingAgent" },
    extraBody: { provider: { require_parameters: true } },
    models: ["z-ai/glm-5.3"],
    modelList: true,
    docsUrl: "https://openrouter.ai/docs",
    keyUrl: "https://openrouter.ai/keys",
    notes: "require_parameters keeps OpenRouter from silently dropping tools. Hundreds of models: use Fetch models.",
  }),
  oa({ presetId: "groq", category: "platform", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", models: ["openai/gpt-oss-120b"], modelList: true, docsUrl: "https://console.groq.com/docs", keyUrl: "https://console.groq.com/keys" }),
  oa({ presetId: "together", category: "platform", name: "Together AI", baseUrl: "https://api.together.ai/v1", models: ["zai-org/GLM-5.3"], modelList: true, docsUrl: "https://docs.together.ai", keyUrl: "https://api.together.ai/settings/api-keys" }),
  oa({
    presetId: "fireworks",
    category: "platform",
    name: "Fireworks AI",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    models: ["accounts/fireworks/models/glm-5p3"],
    modelList: true,
    docsUrl: "https://docs.fireworks.ai",
    keyUrl: "https://app.fireworks.ai/settings/users/api-keys",
    notes: "Fireworks silently lowers max_tokens when a request exceeds the context window.",
  }),
  oa({ presetId: "cerebras", category: "platform", name: "Cerebras", baseUrl: "https://api.cerebras.ai/v1", models: ["gpt-oss-120b"], modelList: true, docsUrl: "https://inference-docs.cerebras.ai", keyUrl: "https://cloud.cerebras.ai" }),
  oa({ presetId: "deepinfra", category: "platform", name: "DeepInfra", baseUrl: "https://api.deepinfra.com/v1/openai", models: [], modelList: false, docsUrl: "https://deepinfra.com/docs", keyUrl: "https://deepinfra.com/dash/api_keys", notes: "Most models cap output at 16,384 tokens." }),
  oa({
    presetId: "huggingface",
    category: "platform",
    name: "Hugging Face Inference Providers",
    baseUrl: "https://router.huggingface.co/v1",
    models: [],
    modelList: true,
    docsUrl: "https://huggingface.co/docs/inference-providers",
    keyUrl: "https://huggingface.co/settings/tokens",
    notes: "Use a fine-grained token with “Make calls to Inference Providers”. Suffix a model with :fastest or :cheapest to pick a host.",
  }),
  oa({ presetId: "nebius", category: "platform", name: "Nebius Token Factory", baseUrl: "https://api.tokenfactory.nebius.com/v1", models: [], modelList: false, docsUrl: "https://docs.tokenfactory.nebius.com" }),
  oa({ presetId: "novita", category: "platform", name: "Novita AI", baseUrl: "https://api.novita.ai/openai/v1", models: [], modelList: false, docsUrl: "https://novita.ai/docs" }),
  oa({ presetId: "sambanova", category: "platform", name: "SambaNova Cloud", baseUrl: "https://api.sambanova.ai/v1", models: ["gpt-oss-120b"], modelList: false, docsUrl: "https://docs.sambanova.ai", notes: "Base URL taken from older docs; verify it." }),
  oa({ presetId: "vercel", category: "platform", name: "Vercel AI Gateway", baseUrl: "https://ai-gateway.vercel.sh/v1", models: [], modelList: true, docsUrl: "https://vercel.com/docs/ai-gateway" }),
  oa({ presetId: "requesty", category: "platform", name: "Requesty", baseUrl: "https://router.requesty.ai/v1", headers: { "HTTP-Referer": "https://alking.ai", "X-Title": "KingAgent" }, models: [], modelList: true, docsUrl: "https://docs.requesty.ai" }),

  /* ---------- enterprise cloud ---------- */
  {
    presetId: "foundry-claude",
    category: "cloud",
    name: "Microsoft Foundry — Claude",
    kind: "anthropic",
    baseUrl: "https://{resource}.services.ai.azure.com/anthropic",
    authStyle: "x-api-key",
    needsKey: true,
    anthropicFeatures: ANTHROPIC_CLOUD,
    models: [],
    modelList: false,
    maxTokens: 64_000,
    contextLimit: 1_000_000,
    docsUrl: "https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry",
    notes: "Model = your deployment name. Replace {resource} with your Foundry resource name.",
  },
  oa({
    presetId: "azure-openai",
    category: "cloud",
    name: "Azure OpenAI (v1 API)",
    wire: "responses",
    baseUrl: "https://{resource}.openai.azure.com/openai/v1",
    authStyle: "api-key",
    models: [],
    modelList: false,
    docsUrl: "https://learn.microsoft.com/azure/ai-foundry/openai/",
    notes: "Model = your deployment name. No api-version needed on /openai/v1.",
  }),
  {
    presetId: "bedrock-claude",
    category: "cloud",
    name: "AWS Bedrock — Claude (API key)",
    kind: "anthropic",
    baseUrl: "https://bedrock-mantle.{region}.api.aws/anthropic",
    authStyle: "x-api-key",
    needsKey: true,
    anthropicFeatures: ANTHROPIC_CLOUD,
    models: ["anthropic.claude-opus-5-5", "anthropic.claude-sonnet-5-5", "anthropic.claude-haiku-5-5"],
    modelList: false,
    maxTokens: 64_000,
    contextLimit: 1_000_000,
    docsUrl: "https://docs.aws.amazon.com/bedrock/",
    notes: "Uses a Bedrock API key (short-term keys expire within 12 h and are region-bound). Replace {region}, e.g. us-east-1.",
  },
  oa({
    presetId: "bedrock-openai",
    category: "cloud",
    name: "AWS Bedrock — other models (OpenAI-compatible)",
    baseUrl: "https://bedrock-runtime.{region}.amazonaws.com/openai/v1",
    models: [],
    modelList: false,
    docsUrl: "https://docs.aws.amazon.com/bedrock/",
    notes: "Non-Claude models only; Claude on Bedrock uses the Claude preset.",
  }),
  {
    presetId: "claude-platform-aws",
    category: "cloud",
    name: "Claude Platform on AWS",
    kind: "anthropic",
    baseUrl: "https://aws-external-anthropic.{region}.api.aws",
    authStyle: "bearer",
    needsKey: true,
    headers: { "anthropic-workspace-id": "wrkspc_REPLACE_ME" },
    anthropicFeatures: ANTHROPIC_CLOUD,
    models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
    modelList: true,
    maxTokens: 64_000,
    contextLimit: 1_000_000,
    docsUrl: "https://platform.claude.com/docs",
    notes: "Anthropic-operated, billed through AWS Marketplace. Set your workspace id header and region.",
  },
  oa({
    presetId: "vertex-gemini",
    category: "cloud",
    name: "Google Vertex AI — Gemini",
    baseUrl: "https://aiplatform.googleapis.com/v1/projects/{project}/locations/global/endpoints/openapi",
    models: ["google/gemini-3.5-flash"],
    modelList: false,
    docsUrl: "https://cloud.google.com/vertex-ai/generative-ai/docs/start/openai",
    notes: "Needs an OAuth access token (e.g. `gcloud auth print-access-token`), which expires after about an hour. Claude on Vertex is not supported in KingAgent yet.",
  }),

  /* ---------- China & Asia ---------- */
  oa({ presetId: "deepseek", category: "asia", name: "DeepSeek", baseUrl: "https://api.deepseek.com", models: ["deepseek-v4-pro", "deepseek-flash"], modelList: true, maxTokens: 32_000, contextLimit: 1_000_000, docsUrl: "https://api-docs.deepseek.com", keyUrl: "https://platform.deepseek.com/api_keys", notes: "Peak hours cost double." }),
  oa({ presetId: "qwen", category: "asia", name: "Alibaba Model Studio (Qwen, international)", baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", models: ["qwen4-max", "qwen3.7-plus", "qwen3.8-flash"], modelList: true, docsUrl: "https://www.alibabacloud.com/help/en/model-studio", notes: "Other regions: dashscope-us, dashscope (Beijing), cn-hongkong.dashscope." }),
  {
    presetId: "qwen-coding-plan",
    category: "asia",
    name: "Alibaba Coding Plan (Anthropic-compatible)",
    kind: "anthropic",
    baseUrl: "https://coding-intl.dashscope.aliyuncs.com/apps/anthropic",
    authStyle: "x-api-key",
    needsKey: true,
    anthropicFeatures: ANTHROPIC_COMPAT,
    models: ["qwen3-coder-plus"],
    modelList: false,
    maxTokens: 32_000,
    contextLimit: 256_000,
    docsUrl: "https://www.alibabacloud.com/help/en/model-studio",
    terms: PLAN_TERMS,
  },
  oa({ presetId: "kimi", category: "asia", name: "Moonshot AI (Kimi)", baseUrl: "https://api.moonshot.ai/v1", models: ["kimi-k3.1-pro"], modelList: true, contextLimit: 256_000, docsUrl: "https://platform.kimi.ai/docs" }),
  oa({ presetId: "zai", category: "asia", name: "Z.ai (GLM)", baseUrl: "https://api.z.ai/api/paas/v4", models: ["glm-5.4"], modelList: true, contextLimit: 200_000, docsUrl: "https://docs.z.ai" }),
  {
    presetId: "zai-coding-plan",
    category: "asia",
    name: "Z.ai GLM Coding Plan (Anthropic-compatible)",
    kind: "anthropic",
    baseUrl: "https://api.z.ai/api/anthropic",
    authStyle: "x-api-key",
    needsKey: true,
    anthropicFeatures: ANTHROPIC_COMPAT,
    models: ["glm-5.4"],
    modelList: false,
    maxTokens: 32_000,
    contextLimit: 200_000,
    docsUrl: "https://docs.z.ai",
    terms: PLAN_TERMS,
  },
  {
    presetId: "minimax",
    category: "asia",
    name: "MiniMax (Anthropic-compatible)",
    kind: "anthropic",
    baseUrl: "https://api.minimax.io/anthropic",
    authStyle: "x-api-key",
    needsKey: true,
    anthropicFeatures: ANTHROPIC_COMPAT,
    models: ["MiniMax-M4", "MiniMax-M3.1-Flash"],
    modelList: false,
    maxTokens: 32_000,
    contextLimit: 1_000_000,
    docsUrl: "https://platform.minimax.io/docs",
    notes: "MiniMax recommends its Anthropic-compatible API. Its thinking cannot be disabled.",
  },
  oa({ presetId: "byteplus-coding", category: "asia", name: "BytePlus ModelArk Coding Plan", baseUrl: "https://ark.ap-southeast.bytepluses.com/api/coding/v3", models: ["ark-code-latest", "doubao-seed-code"], modelList: false, contextLimit: 256_000, docsUrl: "https://docs.byteplus.com", terms: PLAN_TERMS }),
  oa({ presetId: "stepfun", category: "asia", name: "StepFun", baseUrl: "https://api.stepfun.ai/v1", models: [], modelList: true, docsUrl: "https://platform.stepfun.ai" }),
  oa({ presetId: "qianfan", category: "asia", name: "Baidu Qianfan (ERNIE)", baseUrl: "https://qianfan.baidubce.com/v2", models: ["ernie-5.1"], modelList: false, docsUrl: "https://cloud.baidu.com/doc/qianfan", notes: "Details from secondary sources; verify." }),

  /* ---------- subscriptions through official CLIs ---------- */
  {
    presetId: "claude-cli",
    category: "subscription",
    name: "Claude Code CLI (Claude subscription)",
    kind: "claude-cli",
    needsKey: false,
    models: [],
    modelList: false,
    maxTokens: 0,
    contextLimit: 1_000_000,
    command: "claude",
    docsUrl: "https://code.claude.com/docs/en/headless",
    install: "Install Claude Code from code.claude.com",
    login: "claude",
    terms: `${CLI_TERMS} Anthropic permits signing in to the unmodified Claude Code binary with your own subscription; using it inside a commercial product needs Anthropic's Commercial Terms.`,
  },
  acp("gemini-acp", "Gemini CLI (Google account)", "gemini", ["--experimental-acp"], "https://github.com/google-gemini/gemini-cli", "npm install -g @google/gemini-cli", "gemini", "Google forbids third-party apps from using Gemini CLI's login directly — only the official binary is used here."),
  acp("copilot-acp", "GitHub Copilot CLI (Copilot subscription)", "copilot", ["--acp", "--stdio"], "https://docs.github.com/copilot/how-tos/use-copilot-agents/use-copilot-cli", "npm install -g @github/copilot", "copilot (then /login)", "ACP mode is in preview."),
  acp("codex-acp", "OpenAI Codex (ChatGPT plan)", "codex-acp", [], "https://developers.openai.com/codex", "npm install -g @openai/codex  (and the codex-acp adapter)", "codex login", "Runs through the codex-acp adapter, which drives your signed-in Codex."),
  acp("claude-acp", "Claude Agent (ACP adapter)", "npx", ["-y", "@agentclientprotocol/claude-agent-acp"], "https://agentclientprotocol.com", "Uses npx", "claude", "With a subscription login the Agent SDK needs Anthropic's approval; otherwise set ANTHROPIC_API_KEY."),
  acp("grok-acp", "Grok CLI (xAI)", "grok", ["agent", "stdio"], "https://docs.grok.com", "See docs.grok.com", "grok login"),
  acp("kimi-acp", "Kimi CLI", "kimi", ["acp"], "https://platform.kimi.ai/docs", "See Kimi docs", "kimi"),
  acp("opencode-acp", "opencode", "opencode", ["acp"], "https://opencode.ai/docs", "npm install -g opencode-ai", "opencode auth login"),
  acp("qwen-acp", "Qwen Code", "qwen", ["--experimental-acp"], "https://github.com/QwenLM/qwen-code", "npm install -g @qwen-code/qwen-code", "qwen", "The free Qwen OAuth tier ended on 2026-04-15; configure an API key in Qwen Code."),

  /* ---------- local & self-hosted ---------- */
  local("ollama", "Ollama", "http://localhost:11434/v1", "https://docs.ollama.com", "Raise the context to at least 64k for agent work (OLLAMA_CONTEXT_LENGTH or the app slider); the default can be as low as 4k.", ["qwen3-coder:30b", "gpt-oss:20b", "devstral-small-2:24b", "glm-4.7-flash"]),
  local("lmstudio", "LM Studio", "http://localhost:1234/v1", "https://lmstudio.ai/docs", "Start the local server in LM Studio (or `lms server start`). Load models with a large context: `lms load <model> --context-length=65536`."),
  local("llamacpp", "llama.cpp server", "http://127.0.0.1:9931/v1", "https://github.com/ggml-org/llama.cpp/tree/master/tools/server", "Current llama-server listens on 9931 by default (8080 in Docker examples)."),
  local("vllm", "vLLM", "http://localhost:8000/v1", "https://docs.vllm.ai", "Start with --enable-auto-tool-choice --tool-call-parser <parser>. No native Windows build: run on Linux/WSL2 or a remote GPU."),
  local("sglang", "SGLang", "http://localhost:30000/v1", "https://docs.sglang.ai", "Needs a tool-call parser for tools. Linux/WSL2."),
  local("jan", "Jan", "http://127.0.0.1:1337/v1", "https://jan.ai/docs", "Enable the local API server in Jan."),
  local("localai", "LocalAI", "http://localhost:8080/v1", "https://localai.io", "Port from older docs; verify."),
  local("koboldcpp", "KoboldCpp", "http://localhost:5001/v1", "https://github.com/LostRuins/koboldcpp", "Use --jinjatools for tool calls."),
  local("textgen", "text-generation-webui", "http://localhost:5000/v1", "https://github.com/oobabooga/text-generation-webui", "Start with --api."),
  local("docker-model-runner", "Docker Model Runner", "http://localhost:12434/engines/v1", "https://docs.docker.com/ai/model-runner/", "Enable host-side TCP support in Docker Desktop first."),
  local("litellm", "LiteLLM proxy", "http://localhost:4000", "https://docs.litellm.ai", "Use the proxy's virtual key if it requires one."),

  /* ---------- custom ---------- */
  oa({ presetId: "custom-openai", category: "custom", name: "Custom OpenAI-compatible (Chat Completions)", baseUrl: "", models: [], modelList: true, docsUrl: "https://platform.openai.com/docs/api-reference/chat", notes: "Any server that implements /chat/completions with tools." }),
  oa({ presetId: "custom-responses", category: "custom", name: "Custom OpenAI-compatible (Responses API)", wire: "responses", baseUrl: "", models: [], modelList: true, docsUrl: "https://platform.openai.com/docs/api-reference/responses" }),
  {
    presetId: "custom-anthropic",
    category: "custom",
    name: "Custom Anthropic-compatible (Messages API)",
    kind: "anthropic",
    baseUrl: "",
    authStyle: "x-api-key",
    needsKey: true,
    anthropicFeatures: ANTHROPIC_COMPAT,
    models: [],
    modelList: true,
    maxTokens: 32_000,
    contextLimit: 200_000,
    docsUrl: "https://platform.claude.com/docs",
    notes: "For any /v1/messages endpoint. Turn on Anthropic features only if the server supports them.",
  },
  {
    presetId: "custom-acp",
    category: "custom",
    name: "Custom ACP agent",
    kind: "acp-agent",
    needsKey: false,
    command: "",
    args: [],
    models: [],
    modelList: false,
    maxTokens: 0,
    contextLimit: 1_000_000,
    docsUrl: "https://agentclientprotocol.com",
    notes: "Any agent that speaks the Agent Client Protocol over stdio.",
  },
];

export function findPreset(presetId: string | undefined): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((p) => p.presetId === presetId);
}

/** Placeholders like {resource} that the user still has to fill in. */
export function unfilledPlaceholders(value: string | undefined): string[] {
  return [...(value ?? "").matchAll(/\{([a-zA-Z]+)\}/g)].map((m) => m[1]!);
}

/** A new provider instance from a preset. */
export function providerFromPreset(preset: ProviderPreset, id: string): ProviderConfig {
  return {
    id,
    presetId: preset.presetId,
    kind: preset.kind,
    label: preset.name,
    model: preset.models[0] ?? "",
    baseUrl: preset.baseUrl,
    authStyle: preset.authStyle,
    wire: preset.wire,
    headers: preset.headers ? { ...preset.headers } : undefined,
    extraBody: preset.extraBody ? structuredClone(preset.extraBody) : undefined,
    anthropicFeatures: preset.anthropicFeatures ? { ...preset.anthropicFeatures } : undefined,
    maxTokens: preset.maxTokens,
    contextLimit: preset.contextLimit,
    effort: preset.kind === "anthropic" && preset.anthropicFeatures?.effort ? "high" : undefined,
    refusalFallback: preset.presetId === "anthropic" ? true : undefined,
    cliPath: preset.kind === "claude-cli" ? preset.command : undefined,
    cliPermissionMode: preset.kind === "claude-cli" ? "default" : undefined,
    command: preset.kind === "acp-agent" ? preset.command : undefined,
    args: preset.kind === "acp-agent" ? [...(preset.args ?? [])] : undefined,
    requestTimeoutMs: preset.kind === "freellmapi" ? FREELLMAPI_DEFAULT_TIMEOUT_MS : undefined,
    autoRefreshModels: preset.kind === "freellmapi" ? true : undefined,
  };
}

/** Providers present in a fresh installation. */
export const DEFAULT_PRESET_IDS = ["anthropic", "openai", "ollama", "claude-cli"];
