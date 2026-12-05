# Two clients reach almost every model

KingAgent's two existing clients, Anthropic Messages and OpenAI-compatible Chat Completions, can reach almost every model provider that matters as of December 2026. There is one important exception. **OpenAI now requires the Responses API for tool calling on GPT-6.x**, and xAI calls Responses its "preferred" interface, so a third Responses client is the one protocol addition KingAgent needs. Pay-per-token coverage is otherwise broad:
- Every router, inference platform and Chinese vendor checked uses `Authorization: Bearer` on an OpenAI-style base URL. Base paths are irregular (`/openai/v1`, `/inference/v1`, `/api/paas/v4`), so presets must store full URLs.
- Most Chinese vendors (DeepSeek, Alibaba, Z.ai, MiniMax, Kimi Code, BytePlus) also expose **Anthropic-compatible endpoints**, so the Anthropic client gets a second life beyond Claude.
- On the enterprise clouds, Claude is reached only through Anthropic-shaped endpoints (Foundry `/anthropic/v1`, Bedrock mantle, Claude Platform on AWS). **Bedrock's OpenAI-compatible APIs do not serve Claude.**

Subscription access is the legally delicate part:
- **Anthropic forbids third-party apps from using claude.ai login or routing requests through consumer plan credentials.** The one exception is the user's own unmodified `claude` binary, logged in through Anthropic's own flow.
- **Google forbids reusing Gemini CLI OAuth** in third-party software.
- **GitHub (Copilot SDK OAuth) and OpenAI (Sign in with ChatGPT, `codex app-server`) are the openly sanctioned subscription paths.**

Local servers all speak `/v1/chat/completions`, but two defaults break agents:
- **llama-server's default port moved from 8080 to 9931.**
- **Ollama defaults to a 4k context** on GPUs under 24 GiB.

## Frontier labs need three protocols, not two

The frontier labs have converged on Bearer auth and OpenAI-style paths, but they have diverged on protocol. **OpenAI states that "GPT-6 Astra and GPT-6.1 Sol require the Responses API for tool calling,"** and since GPT-5.4, Chat Completions refuses tool calls unless `reasoning_effort` is `none` ([OpenAI](https://developers.openai.com/api/docs/guides/migrate-to-responses)). For a coding agent, KingAgent's generic chat-completions client is therefore not enough for OpenAI's flagship models.

xAI's docs call Responses "the preferred way of interacting with our models," and grok-4.7 always returns `reasoning.encrypted_content` there, which must be round-tripped ([xAI](https://docs.grok.com/docs/guides/chat); [xAI models](https://docs.grok.com/docs/models)). Gemini and Cohere, by contrast, run working OpenAI-compatible Chat Completions layers with streaming and tools. Gemini's is still labelled beta ([Gemini](https://aistudio.google.com/docs/openai); [Cohere](https://docs.cohere.com/docs/compatibility-api)).

Anthropic's own API changed in two ways that touch KingAgent's existing client:
- **Auth:** the docs now list `Authorization: Bearer` as primary and `x-api-key` as a "legacy fallback". The required `anthropic-version` header's documented example is now `2026-10-21` ([Anthropic](https://platform.claude.com/docs/en/api/overview)).
- **Thinking:** extended thinking with `budget_tokens` is "not accepted on later models" than Opus/Sonnet 4.6. Fable 5.2 and Opus 5.5 run adaptive thinking that is always on. Sonnet 5.5 returns a 400 on `thinking: {type: "disabled"}` ([Anthropic models](https://platform.claude.com/docs/en/about-claude/models/overview)).

KingAgent should read `capabilities.thinking.types` from `GET /v1/models` rather than hard-code these rules. That endpoint also returns `max_input_tokens` and `max_tokens`, which makes it the richest model-picker source among the frontier labs.

| Provider | Base URL | Auth | Protocol for agent tool use | Model list | Current coding models (USD per 1M tokens, in/out) |
|---|---|---|---|---|---|
| Anthropic | `https://api.anthropic.com` (`/v1/messages`) | `Authorization: Bearer` (or legacy `x-api-key`) + `anthropic-version` | Messages | `GET /v1/models` with capability metadata | `claude-opus-5-5` $4/$20 (default pick); `claude-fable-5-2` $8/$40; `claude-sonnet-5-5` $2/$10; `claude-haiku-5-5` from $0.10/$0.50. All have 1M context and 128K output ([source](https://platform.claude.com/docs/en/about-claude/models/overview)) |
| OpenAI | `https://api.openai.com/v1` (not re-verified this pass) | Bearer | **Responses** (Chat Completions blocks tools at effort > none) | `GET /v1/models` (older sources) | `gpt-6.2-sol` $2/$10; `gpt-6.2-astra` $8/$40; `gpt-6.1-terra` $1/$5; `gpt-5.3-codex` $1.75/$14. All have 1.05M context ([models](https://developers.openai.com/api/docs/models), [pricing](https://developers.openai.com/api/docs/pricing)) |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai/` | Bearer `GEMINI_API_KEY` | Chat Completions (beta) | `GET .../openai/models` | `gemini-4-hydrogen` (recommended for new projects), `gemini-4-carbon` (hardest SWE). Both have 1M context ([source](https://aistudio.google.com/docs/models)) |
| xAI | `https://api.x.ai/v1` | Bearer `XAI_API_KEY` | Responses preferred | not verified | `grok-4.7`: 500k context, $2/$6 below 200k tokens ([source](https://docs.grok.com/docs/models)) |
| Mistral | `https://api.mistral.ai/v1` (not re-verified) | Bearer | Chat Completions, function calling | not verified | `mistral-large-4-0`: 1M context, $0.70/$2.10. Codestral and Devstral IDs are past their deprecation dates ([source](https://docs.mistral.ai/getting-started/models/models_overview/)) |
| Cohere | `https://api.cohere.ai/compatibility/v1` (the same page also shows `.com`) | Bearer | Chat Completions; `reasoning_effort` accepts only none/high | not verified | `command-a-plus-05-2026` ([source](https://docs.cohere.com/docs/compatibility-api)) |
| Perplexity | `https://api.perplexity.ai/v1` (Agent API); `/orchestrator/v1` (multi-format gateway) | Bearer | Responses (`/v1/responses`); the Orchestrator also accepts Chat Completions and Anthropic formats | `GET /v1/models` | A search/research provider rather than a coding default ([source](https://docs.perplexity.ai/docs/agent-api/openai-compatibility.md)) |

Reasoning controls differ by provider and need per-preset mapping:
- OpenAI's `reasoning_effort` runs `none` to `max`, and `none` exists only on Terra and Luna ([OpenAI](https://developers.openai.com/api/docs/models)).
- Gemini cannot turn reasoning off on Gemini 3 or 4. It rejects `reasoning_effort` combined with `thinking_config`, and it allows `xhigh` only on Neon and Hydrogen ([Gemini](https://aistudio.google.com/docs/openai)).
- Cohere ignores or rejects `parallel_tool_calls`, `n`, `logit_bias` and several other parameters ([Cohere](https://docs.cohere.com/docs/compatibility-api)).

## Routers and inference hosts share auth but not base paths or model IDs

The third-party platforms are uniformly Bearer-authenticated and OpenAI-compatible, but you cannot derive their base URLs from `https://<host>/v1`. The model ID for the same model also changes on every host. GLM-5.3, for example, is:
- `z-ai/glm-5.3` on OpenRouter
- `zai-org/GLM-5.3` on Together
- `accounts/fireworks/models/glm-5p3` on Fireworks
- `GLM-5.3` on SambaNova

([OpenRouter](https://openrouter.ai/models?categories=programming); [Together](https://docs.together.ai/docs/serverless-models); [Fireworks](https://fireworks.ai/models); [SambaNova](https://docs.sambanova.ai/cloud/docs/get-started/supported-models)). Presets must store IDs per provider and resolve them at runtime wherever a `/models` endpoint exists.

| Platform | Base URL | Tools | `GET /models` | Coding models seen (in/out per 1M) | Quirks to handle |
|---|---|---|---|---|---|
| OpenRouter | `https://openrouter.ai/api/v1` | Yes, but tools are **silently dropped** if no routed provider supports them | Yes | `z-ai/glm-5.3`, `moonshotai/kimi-k3.1-pro`, `deepseek/deepseek-v4.1-flash`, `anthropic/claude-opus-5.5` $4/$20, `openai/gpt-6.2-sol` $2/$10 | Send `provider.require_parameters: true`. Ignore SSE comment lines. Headers: `HTTP-Referer`, `X-OpenRouter-Title` ([overview](https://openrouter.ai/docs/api-reference/overview), [routing](https://openrouter.ai/docs/guides/routing/provider-selection)) |
| Groq | `https://api.groq.com/openai/v1` | Not verified this pass | Yes (Bearer) | `openai/gpt-oss-120b` $0.33/$0.71; preview `qwen/qwen3.8-27b` ([source](https://console.groq.com/docs/models)) | — |
| Together | `https://api.together.ai/v1` | Yes, on all listed DeepSeek/Kimi/GLM/MiniMax models | Yes | `zai-org/GLM-5.3` $1.40/$4.40; `moonshotai/Kimi-K3.1-Pro` $2/$10; `deepseek-ai/DeepSeek-V4.1-Flash` $0.30/$1.20 | Some Qwen passthrough models **require streaming** ([source](https://docs.together.ai/docs/serverless-models)) |
| Fireworks | `https://api.fireworks.ai/inference/v1` | Not on the compat page | Not documented | `glm-5p3`, `kimi-k3p1-pro`, `qwen3-coder-480b-a35b-instruct` $0.45/$1.80 | Silently lowers `max_tokens` on overflow; set `context_length_exceeded_behavior` ([source](https://docs.fireworks.ai/tools-sdks/openai-compatibility)) |
| Cerebras | `https://api.cerebras.ai/v1` | Yes, with standard streaming | Passes SDK tests | `gpt-oss-120b` (~3000 tok/s), `qwen-3.8-27b` ([models](https://inference-docs.cerebras.ai/models/overview)) | Don't send `tool_stream`. gpt-oss rejects `tools` + `response_format`. `n` must be 1 ([source](https://inference-docs.cerebras.ai/resources/openai)) |
| DeepInfra | `https://api.deepinfra.com/v1/openai` | Yes | Not documented | `deepseek-ai/DeepSeek-V4-Flash-0731` | Output capped at 16,384 tokens on most models; `service_tier`, `fail_fast` ([source](https://docs.deepinfra.com/chat/overview)) |
| Hugging Face router | `https://router.huggingface.co/v1` | Yes | Yes, with pricing, context and params | Hub IDs, e.g. `deepseek-ai/DeepSeek-V4.1-Flash` | Fine-grained token with the Inference Providers permission. Suffixes `:fastest`, `:cheapest`, `:<provider>` ([source](https://huggingface.co/docs/inference-providers/index)) |
| SambaNova | Placeholder only in docs (historically `https://api.sambanova.ai/v1`) | Yes; `strict: true` not enforced | — | `gpt-oss-120b`, `GLM-5.3`, `MiniMax-M3.1-Flash` (all Preview) ([source](https://docs.sambanova.ai/cloud/docs/capabilities/function-calling)) | — |
| Nebius Token Factory | `https://api.tokenfactory.nebius.com/v1/` | Not verified | Not documented | ([source](https://docs.tokenfactory.nebius.com/quickstart)) | Formerly "AI Studio" |
| Novita | `https://api.novita.ai/openai/v1` | Not on the guide page | Not documented | `deepseek/deepseek-v4.1-flash` ([source](https://docs.novita.ai/guides/llm-api)) | — |
| Vercel AI Gateway | `https://ai-gateway.vercel.sh/v1` | Yes | Yes | `provider/model` IDs | 402 means a budget or credit limit was hit ([source](https://vercel.com/docs/ai-gateway/openai-compat)) |
| Requesty | `https://router.requesty.ai/v1` (EU: `router.eu.requesty.ai`); Anthropic base `https://router.requesty.ai` | Yes | Yes | Bare, pinned or `policy/<name>` IDs | Needs `stream_options.include_usage` for usage ([source](https://docs.requesty.ai/quickstart)) |

The practical split for an agent loop is speed versus strength:
- **Speed:** Cerebras serves `gpt-oss-120b` at roughly 3000 tokens per second ([Cerebras](https://inference-docs.cerebras.ai/models/overview)).
- **Strength:** the strongest open-weight coding models (GLM-5.3, Kimi K3.1 Pro) sit on Together, Fireworks and OpenRouter.

OpenRouter's tool-dropping behaviour is the single most dangerous default for a coding agent. A request with `tools` "still goes through and the tools parameter is ignored" when no provider supports them ([OpenRouter](https://openrouter.ai/docs/guides/routing/provider-selection)).

## Chinese vendors double as Anthropic-compatible endpoints

Every active Chinese and Asian vendor offers an OpenAI-compatible endpoint, and most now also ship an **Anthropic Messages-compatible endpoint**. MiniMax labels its Anthropic route "recommended" ([MiniMax](https://platform.minimax.io/docs/guides/text-generation)). This makes KingAgent's Anthropic client the better transport for thinking and tool_use blocks on these models.

Model lineups have moved past the IDs most integrators know. The pricing page no longer mentions `deepseek-chat`, and Kimi is on K3.1, GLM on 5.4 and MiniMax on M4 ([DeepSeek](https://api-docs.deepseek.com/quick_start/pricing); [Z.ai](https://docs.z.ai/guides/overview/pricing)).

| Vendor | OpenAI-compatible base | Anthropic-compatible base | Current coding models and prices (per 1M) |
|---|---|---|---|
| DeepSeek | `https://api.deepseek.com` | `https://api.deepseek.com/anthropic` | `deepseek-flash` (V4.1-Flash, 1M context): $0.15/$0.60 off-peak, double at peak. `deepseek-v4-pro`: $0.66/$1.98 off-peak. Off-peak is half price ([source](https://api-docs.deepseek.com/quick_start/pricing)) |
| Alibaba Model Studio (Qwen) | Intl `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`; US `dashscope-us…`; CN `dashscope.aliyuncs.com…` | `…/apps/anthropic` on each regional host | `qwen4-max`, `qwen3.7-plus`, `qwen3.8-flash`; also hosts DeepSeek, GLM and Kimi. Keys are region- and plan-bound; a mismatch returns 401 ([base URLs](https://www.alibabacloud.com/help/en/model-studio/base-url), [models](https://www.alibabacloud.com/help/en/model-studio/models)) |
| Moonshot / Kimi | `https://api.moonshot.ai/v1` (console moved to platform.kimi.ai) | Pay-as-you-go: stated but URL not found | `kimi-k3.1-pro`; `reasoning_effort` low/high/max, default max ([source](https://platform.kimi.ai/docs/guide/agent-support)) |
| Z.ai (GLM) | `https://api.z.ai/api/paas/v4/` | `https://api.z.ai/api/anthropic` (Coding Plan) | `glm-5.4` $1.40/$4.40; `glm-5.3-flash` $0.15/$0.50; GLM-4.7-Flash is free ([pricing](https://docs.z.ai/guides/overview/pricing)) |
| MiniMax | `https://api.minimax.io/v1` | `https://api.minimax.io/anthropic` (recommended) | `MiniMax-M4`: 1M context, $0.80/$3.10. `MiniMax-M3.1-Flash`: $0.15/$0.60. **Thinking cannot be disabled; doing so returns 400** ([source](https://platform.minimax.io/docs/guides/text-generation)) |
| BytePlus ModelArk / Volcengine Ark | `https://ark.ap-southeast.bytepluses.com/api/v3` (CN: `ark.cn-beijing.volces.com/api/v3`) | Coding Plan `…/api/coding` | `ark-code-latest`, `doubao-seed-code` (256K) ([BytePlus](https://docs.byteplus.com/en/docs/ModelArk/2188959), [Volcengine](https://developer.volcengine.com/articles/7615528054736945158)) |
| Baidu Qianfan | `https://qianfan.baidubce.com/v2` (third-party source only) | Not found | ERNIE 5.x ([OpenClaw docs](https://docs.openclaw.ai/providers/qianfan)) |
| StepFun | CN `https://api.stepfun.com/v1`; intl `https://api.stepfun.ai/v1` (separate keys) | Not found | `step-3`; newer step-3.5/3.7-flash ([source](https://platform.stepfun.com/docs/zh/quickstart/overview)) |
| 01.AI | — | — | **Reported shut down**: self-serve API calls ended 3 Sept 2026, per secondary sources ([tracker](https://www.usagepricing.com/blueprint/activity/01-ai-2026-08-03-self-serve-api-shutdown)). Drop it. |

The research could not confirm several things:
- Model-list endpoints were not documented on any fetched Chinese-vendor page. Runtime probing with a fallback to a static list is required.
- The mainland hosts for Moonshot (`api.moonshot.cn`), Zhipu (`open.bigmodel.cn`) and MiniMax (`api.minimaxi.com`) were not re-verified.
- Baidu facts come only from third parties.

## Enterprise clouds route Claude through Anthropic-shaped endpoints only

On every major cloud, Claude must go through an Anthropic-shaped endpoint. AWS's compatibility table marks every Anthropic model with **Chat Completions = no, Responses = no** on Bedrock, while the Messages API works on bedrock-mantle for the 5.x generation ([AWS](https://docs.aws.amazon.com/bedrock/latest/userguide/models-api-compatibility.html)). Claude Platform on AWS explicitly has no OpenAI-compatible endpoints ([Anthropic](https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws)).

The good news for a desktop app is that every cloud except Google now has a **static bearer-key path that works with plain `fetch`**. Google still requires OAuth access tokens that expire hourly.

| Path | Endpoint | Desktop-friendly auth | KingAgent client | Model ID format |
|---|---|---|---|---|
| Claude in Microsoft Foundry | `https://{resource}.services.ai.azure.com/anthropic/v1/messages` | `api-key` or `x-api-key` header; Entra Bearer optional (required for Mythos) | Anthropic, base URL swap | **Deployment name** (defaults to the Claude ID) ([source](https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry)) |
| Azure OpenAI / Foundry v1 | `https://{res}.openai.azure.com/openai/v1/` | `api-key` header; no `api-version` needed | OpenAI (plain `OpenAI()` client) | Deployment name ([source](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/api-version-lifecycle)) |
| Bedrock mantle (Claude) | `https://bedrock-mantle.{region}.api.aws/anthropic/v1/messages` | Bedrock API key as Bearer or `x-api-key`; standard SSE | Anthropic, base URL swap | `anthropic.claude-opus-5-5` (no Fable 5.2 here) ([source](https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock)) |
| Bedrock runtime | `https://bedrock-runtime.{region}.amazonaws.com/model/{id}/converse`; OpenAI-compatible at `/openai/v1` for non-Claude models | Bedrock API key Bearer or SigV4; **AWS event-stream, not SSE** | SDK (`AnthropicBedrock`) | `global.anthropic.claude-opus-5-5` (a profile prefix is required) ([source](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy)) |
| Claude Platform on AWS | `https://aws-external-anthropic.{region}.api.aws` | AWS-console API key as Bearer + `anthropic-workspace-id` header | Anthropic, base URL + header | First-party Claude IDs ([source](https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws)) |
| Vertex / Agent Platform (Google-managed Claude) | `…/publishers/anthropic/models/{model}:streamRawPredict` | OAuth token (gcloud/ADC, ~1h) | `@anthropic-ai/vertex-sdk` (the body differs: model in the URL, `anthropic_version` in the body) | `claude-opus-5-5`; `@date` before 4.6 ([source](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)) |
| Claude on Google Cloud (Anthropic-managed) | `https://claude.googleapis.com/v1/projects/{P}/locations/global/workspaces/{W}/invoke/v1/messages` | OAuth token | Anthropic, base URL swap (inferred) | First-party IDs ([source](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/overview)) |
| Vertex Gemini (OpenAI-compatible) | `…/locations/{loc}/endpoints/openapi` | OAuth token passed as `api_key` | OpenAI | `google/gemini-3.5-flash` ([source](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/start/openai)) |

Bedrock API keys need careful handling:
- Short-term keys last at most 12 hours and work only in the region where they were generated. Long-term keys are "recommended only for exploration".
- `@aws/bedrock-token-generator` can mint and refresh short-term keys from AWS credentials.

([AWS](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html)). Model discovery is weak across the clouds. Anthropic's Models API is listed as unsupported on Bedrock (both endpoints), Vertex and Foundry, and Bedrock runtime returns 404 on `GET /models`. Only bedrock-mantle serves an OpenAI-style `GET /v1/models` with a bearer key ([AWS](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-chat-completions.html)).

Anthropic also warns of a **version trap**. The latest SDKs send `anthropic-version: 2026-10-21` by default, and Claude models numbered 4.6 or lower on Bedrock can return 400 on it ([Anthropic](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy)).

## Subscriptions are allowed only through the vendor's own binary or OAuth app

The defensible pattern for subscription access is the same everywhere: **let the vendor's unmodified binary or official OAuth program hold the credentials, and never touch the token files yourself.**

Anthropic's terms are the strictest:
- "Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users." Developers may not "collect, store, or intermediate Claude.ai credentials or session tokens."
- The same page carves out "an end user signing in to the unmodified Claude Code binary with their own Claude subscription."

([Anthropic legal](https://code.claude.com/docs/en/legal-and-compliance)). The Agent SDK docs repeat the ban for products built on the SDK unless Anthropic has approved them ([Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)). The ban was clarified in February 2026, and third-party harnesses such as OpenClaw were blocked ([The Register](https://www.theregister.com/2026/02/20/anthropic_clarifies_ban_third_party_claude_access)).

Google's Gemini CLI terms name the same pattern as a violation: "using OpenClaw with Gemini CLI OAuth … may be grounds for suspension or termination of your account" ([Gemini CLI ToS](https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/resources/tos-privacy.md)).

At the permissive end:
- **GitHub's Copilot SDK** documents an OAuth GitHub App method that "enables your application to make Copilot API requests on behalf of users who authorize your app" against the user's Copilot subscription ([GitHub](https://docs.github.com/en/copilot/how-tos/copilot-sdk/authenticate-copilot-sdk/authenticate-copilot-sdk)).
- **OpenAI** runs "Sign in with ChatGPT", which lets participating apps use a user's Go, Plus, Pro or Business plan with per-app consent ([OpenAI](https://learn.chatgpt.com/docs/sign-in-with-chatgpt)).

| Access path | Headless invocation | Output / protocol | Auth source | What the terms permit |
|---|---|---|---|---|
| Claude Code (Pro/Max/Ultra) | `claude -p "…" --output-format stream-json --verbose --include-partial-messages`, `--resume <id>` | NDJSON (`system/init`, `stream_event`, `result`) | The user runs `/login` interactively first; **`--bare` disables the subscription** | Spawning the user's own unmodified binary is allowed. Reading `~/.claude` tokens, or Agent SDK with subscription login, is not. Commercial bundling needs the Commercial Terms. Don't brand the feature "Claude Code" ([headless](https://code.claude.com/docs/en/headless), [legal](https://code.claude.com/docs/en/legal-and-compliance)) |
| OpenAI Codex (ChatGPT plan) | `codex exec --json`, `codex exec resume <id>`, `--sandbox workspace-write`; or `codex app-server` (JSON-RPC over stdio) | JSONL (`thread.started`, `item.*`, `turn.completed`) | Saved `codex login`; `auth.json` should be treated "like a password" | Reusing the saved login is the default. App plan usage is formalised via Sign in with ChatGPT ([non-interactive](https://learn.chatgpt.com/docs/non-interactive-mode), [auth](https://learn.chatgpt.com/docs/auth)) |
| Gemini CLI (Google account) | `gemini -p "…" -o stream-json --approval-mode auto_edit`; ACP `gemini --acp` | JSONL (`init`, `message`, `tool_use`, `result`); exit codes 0/1/42/53 | The CLI's own OAuth, or `GEMINI_API_KEY` | **Reusing its OAuth outside the CLI is forbidden**; spawning the binary is the only route ([headless](https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/headless.md)) |
| GitHub Copilot | `copilot -p "…" --output-format json --allow-all-tools`; ACP `copilot --acp --stdio` | JSONL (schema undocumented) | `COPILOT_GITHUB_TOKEN` > `GH_TOKEN` > `GITHUB_TOKEN`; or `@github/copilot-sdk` with an OAuth App | **Explicitly sanctioned** for third-party apps (SDK in public preview) ([CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference), [SDK](https://docs.github.com/en/copilot/how-tos/copilot-sdk/authenticate-copilot-sdk/authenticate-copilot-sdk)) |
| Grok Build (formerly Cursor CLI) | `grok -p "…" --output-format streaming-json --always-approve`; ACP `grok agent stdio` | JSON / ACP | `grok login` or `XAI_API_KEY` | No third-party terms stated. Cursor's CLI docs now redirect here after the SpaceX acquisition ([Grok docs](https://docs.grok.com/build/cli/headless-scripting), [Cursor](https://cursor.com/blog/joining-spacex)) |
| Z.ai GLM Coding Plan | API: `https://api.z.ai/api/coding/paas/v4` or `/api/anthropic` | OpenAI / Anthropic | Plan key (not interchangeable with API keys); Lite from $18/month | "Strictly limited to use within officially supported tools" ([devpack](https://docs.z.ai/devpack/quick-start), [overview](https://docs.z.ai/devpack/overview)) |
| Alibaba Coding Plan | `https://coding-intl.dashscope.aliyuncs.com/v1` or `/apps/anthropic` | OpenAI / Anthropic | Plan key, Singapore only | "Interactive coding tools only, not backend services" ([source](https://www.alibabacloud.com/help/en/model-studio/base-url)) |
| Kimi Code membership | `ANTHROPIC_BASE_URL=https://api.kimi.ai/coding/` (`.com` variants also seen) | Anthropic | Kimi Code key | **Altering the User-Agent is a violation** that can suspend benefits ([guide](https://www.kimi.com/code/docs/en/third-party-tools/claude-code.html), [benefits](https://www.kimi.com/code/docs/benefits.html)) |
| BytePlus / Volcengine / StepFun plans | `…/api/coding` (Anthropic), `…/api/coding/v3` (OpenAI); StepFun `https://api.stepfun.ai/step_plan/v1` | OpenAI / Anthropic | Plan keys; `/api/v3` bills separately | Coding-tool use ([BytePlus](https://docs.byteplus.com/en/docs/ModelArk/2188959), [StepFun](https://platform.stepfun.ai/docs/en/step-plan/quick-start)) |
| Qwen Code OAuth | — | — | — | **Free tier ended 2026-04-15**; no longer a subscription path ([source](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/)) |

The **Agent Client Protocol (ACP)** collapses most of this into one client. Its registry lists:
- Native launch commands: `gemini --acp`, `copilot --acp --stdio`, `grok agent stdio`, `kimi acp`, `opencode acp` and others.
- Adapters for Claude (`claude-agent-acp`) and Codex (`codex-acp`).

([ACP registry](https://agentclientprotocol.com/overview/agents)). ACP does not change the terms, though. The Claude adapter wraps the Agent SDK and "needs a Claude login" ([claude-agent-acp](https://github.com/zed-industries/claude-agent-acp)), so using it with a consumer subscription inside KingAgent falls into the same grey zone as direct SDK use.

One unresolved question matters commercially. Anthropic says running Claude Code "in your products" requires the Commercial Terms, but it does not say whether a desktop app that shells out to a user-installed CLI counts. Written confirmation from Anthropic is advisable before a paid release.

## Local servers agree on the API but disagree on ports and context

Every local server checked exposes OpenAI `/v1/chat/completions` and returns `tool_calls`. Several (Ollama, LM Studio, llama-server, Docker Model Runner) also serve Anthropic `/v1/messages`, so both KingAgent clients work locally.

Failures come from defaults rather than protocol:
- **llama-server now "by default listens on 127.0.0.1:9931"**. 8080 survives only in Docker examples ([llama.cpp](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)).
- **Ollama allocates only 4k context on GPUs under 24 GiB**, and it recommends at least 64,000 tokens for agents and coding tools ([Ollama](https://docs.ollama.com/context-length)). The OpenAI-compatible API "does not have a way of setting the context size" ([Ollama](https://docs.ollama.com/api/openai-compatibility)).

| Server | Default base URL | Key | Anthropic endpoint | Tool-calling caveat | Health / model probe | Windows |
|---|---|---|---|---|---|---|
| Ollama | `http://localhost:11434/v1` | Placeholder `ollama` ("required but ignored") | Yes, base `http://localhost:11434` (no `tool_choice`, no caching) | `tool_choice` unsupported | `/v1/models` ([source](https://docs.ollama.com/api/openai-compatibility)) | Native |
| LM Studio | `http://localhost:1234/v1` | Optional ("Require Authentication") | Yes, `http://localhost:1234` | Non-native models use a prompt-injection fallback; failed parses land in `content` ([source](https://lmstudio.ai/docs/developer/openai-compat/tools)) | `/v1/models`, `/api/v1` | Native |
| llama.cpp `llama-server` | `http://127.0.0.1:9931/v1` (**was 8080**) | None by default (`--api-key`) | Yes, `/v1/messages` (tools need `--jinja`, now on by default) | Unknown templates fall back to "Generic" format ([source](https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md)) | `GET /health`: 503 while loading, 200 when ready | Prebuilt zips |
| vLLM | `http://localhost:8000/v1` (not re-verified) | Optional | — | **Requires `--enable-auto-tool-choice --tool-call-parser <name>`**, e.g. `qwen3_xml` for Qwen3-Coder ([source](https://docs.vllm.ai/en/latest/features/tool_calling.html)) | `/health` (not re-verified) | WSL2 / Linux |
| SGLang | `http://localhost:30000/v1` (not re-verified) | Optional | — | `--tool-call-parser`; names differ from vLLM (`qwen3_coder` vs `qwen3_xml`) ([source](https://docs.sglang.io/advanced_features/tool_parser.html)) | — | WSL2 / Linux |
| Jan | `http://127.0.0.1:1337/v1` | Optional | — | Tool calls are returned to the client by default; a model must be loaded first ([source](https://docs.jan.ai/desktop/api-server)) | — | — |
| KoboldCpp | `http://localhost:5001/v1` | `--password` | — | Built-in "universal tool calling"; `--jinjatools` ([source](https://github.com/LostRuins/koboldcpp/wiki)) | `/api/extra/version` | `koboldcpp.exe` |
| text-generation-webui | `http://127.0.0.1:5000/v1` (`--api`) | Optional | — | Needs a tool-capable model ([source](https://github.com/oobabooga/text-generation-webui/wiki/12-%E2%80%90-OpenAI-API)) | `/v1/models` | Portable builds |
| LiteLLM proxy | `http://localhost:4000` | Any string unless keys are configured | Yes (Anthropic SDK) | Passes the backend's support through ([source](https://docs.litellm.ai/docs/proxy/quick_start)) | `GET /models` | Python |
| Docker Model Runner | `http://localhost:12434/engines/v1` (TCP must be enabled) | Ignored | `/anthropic/v1/messages` | llama.cpp-backed models only ([source](https://docs.docker.com/ai/model-runner/api-reference/)) | `/engines/v1/models`, `/api/tags` | Docker Desktop with the GPU option |
| LocalAI | `http://localhost:8080/v1` (not re-verified; **collides with old llama-server**) | Optional | — | Grammar-constrained functions | — | Docker / WSL |

For models, Ollama's library tags these tool-capable coding picks:

| Model | Size | Context |
|---|---|---|
| `gpt-oss:20b` | ~14 GB | 128K |
| `qwen3-coder:30b` | ~19 GB | 256K |
| `devstral-small-2:24b` | ~15 GB | 256K–384K |
| `glm-4.7-flash` | from 19 GB | 198K |

The larger models are realistic only through `-cloud` tags on a signed-in Ollama ([qwen3-coder](https://ollama.com/library/qwen3-coder); [gpt-oss](https://ollama.com/library/gpt-oss); [devstral-small-2](https://ollama.com/library/devstral-small-2)).

The stream parser must be defensive across all local servers:
- Accumulate argument fragments by `index`.
- Recover tool calls that leak into `content` as Hermes or Qwen XML text.
- Treat `tool_choice` as best effort, because vLLM `required` needs a parser and Ollama ignores it entirely.

## A preset schema with eight fields absorbs nearly every quirk

The evidence points to one provider architecture: a small set of transport adapters driven by data-only presets, rather than per-provider code.

**Transports.** KingAgent should run four transports:
- The existing Anthropic Messages client.
- The existing OpenAI Chat Completions client.
- **A new OpenAI Responses client.** Without it, tool calling on GPT-6.x and the preferred xAI path are blocked.
- **A new ACP/CLI subprocess transport for subscriptions.**

Two clouds need their SDKs: Bedrock runtime (event-stream framing, SigV4) and Vertex Google-managed Claude (URL and body rewrite). The `@anthropic-ai/bedrock-sdk` and `@anthropic-ai/vertex-sdk` packages handle both ([Anthropic](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy)). Every other cloud path is a base-URL swap on the existing Anthropic client.

**Preset fields.** Each preset should carry these fields:

| Field | Why it is needed | Example values from the research |
|---|---|---|
| `transport` | Protocol divergence | `anthropic`, `openai-chat`, `openai-responses`, `acp`, `cli-ndjson`, `bedrock-sdk`, `vertex-sdk` |
| `baseURL` (full, per region/plan) | Paths cannot be derived; intl, CN and plan hosts differ | Groq `/openai/v1`; Z.ai plan `/api/coding/paas/v4`; Alibaba intl/US/CN |
| `auth` | Header style and token lifetime | `bearer`, `x-api-key`, `api-key` (Azure), `oauth-refresh` (gcloud, ~1h), `expiring-key` (Bedrock, 12h, region-bound), `placeholder` (local) |
| `extraHeaders` | Attribution, workspaces, versions | OpenRouter `HTTP-Referer` / `X-OpenRouter-Title`; Claude Platform on AWS `anthropic-workspace-id`; `anthropic-version` |
| `extraBody` | Routing and tier controls | OpenRouter `provider.require_parameters: true`; DeepInfra `service_tier`; Fireworks `context_length_exceeded_behavior: "error"` |
| `stripParams` | Rejected parameters | Cerebras `tool_stream`, `n>1`, `response_format` with tools; Cohere `parallel_tool_calls`, `logit_bias` |
| `reasoning` | Effort mapping and "cannot disable" flags | Anthropic `effort` (no `budget_tokens`); OpenAI `none`–`max`; Gemini never with `thinking_config`; MiniMax and Gemini 3/4 can't disable; Cohere `none`/`high` |
| `modelSource` | Discovery differs | `GET /models` (Anthropic, Gemini, OpenRouter, Together, HF, Vercel, Requesty, mantle); `static` (Foundry deployments, Vertex, Bedrock runtime, DeepInfra, Novita); `free-text` fallback always |

**Defaults.** Ship these defaults:
- Opus 5.5 for Anthropic, `gpt-6.2-sol` over Responses, `gemini-4-hydrogen`, `grok-4.7` and `mistral-large-4-0`.
- `deepseek-flash`, `glm-5.4` and `MiniMax-M4` on their Anthropic-compatible bases.
- `gpt-oss:20b` or `qwen3-coder:30b` locally.

Resolve every ID against `/models` at startup, because catalogs churn monthly. **Pin or gate `anthropic-version`**: `2026-10-21` breaks Claude 4.6 and earlier on Bedrock, and it is not confirmed whether `2023-06-01` is still accepted on the first-party API.

**Subscription rules.** The subscription transport should follow strict rules:
- Detect the installed `claude`, `codex`, `gemini`, `copilot` or `grok` binary.
- Send the user to the vendor's own login in a terminal.
- Prefer ACP where a native command exists, and fall back to each CLI's NDJSON mode.
- Never read `~/.claude`, `~/.codex/auth.json` or `~/.gemini` credential files.
- Never pass `--bare` to Claude Code.
- Never spoof User-Agents.
- Never label the feature "Claude Code".
- For coding-plan keys (Z.ai, Alibaba, Kimi, BytePlus, StepFun), show a terms notice, because KingAgent is not on any vendor's officially supported list and no whitelisting process was found.
- For GitHub, implement "Sign in with GitHub" through `@github/copilot-sdk`, which is the one fully sanctioned in-app subscription path.
- For OpenAI, apply to the Sign in with ChatGPT program before marketing plan usage.

**Local onboarding.** On Windows, onboarding should prioritise Ollama, LM Studio and llama-server:
- Probe `:9931` and then `:8080`, and fingerprint the server via `/api/version`, `/api/extra/version` and `/health`.
- Warn when Ollama's loaded context (`ollama ps`) is under 64k, with a one-click `setx OLLAMA_CONTEXT_LENGTH 65536` hint.
- Treat vLLM and SGLang as remote servers on Linux or WSL2, with the exact launch line (including the tool-call parser) shown in the UI.

## Conclusion

The provider landscape has split along a line that matters more than API shape: **who holds the credential.** Pay-per-token access is now almost a solved interoperability problem, and the Anthropic Messages format has quietly become a second lingua franca for Chinese labs, local servers and cloud gateways alike. KingAgent's Anthropic client is therefore more valuable than its Claude-only origins suggest. The real engineering risk lies in the small, silent defaults: tools dropped by routers, context truncated by Ollama, a port that moved, a version header that breaks older Bedrock models. A data-driven preset schema catches these better than more provider-specific code.

Subscription access is where vendor strategy shows. Anthropic and Google are fencing consumer plans inside their own binaries, while GitHub and OpenAI are turning subscriptions into a platform that third-party apps can bill against. For KingAgent, the durable bet is an ACP-first subscription layer that never touches tokens, paired with GitHub's and OpenAI's formal OAuth programs. This keeps the app on the right side of every published term. Two questions remain open and should be settled before a commercial launch: whether spawning a user-installed `claude` binary counts as "offering Claude Code in your product," and how a new tool gets onto the supported lists for coding plans.
