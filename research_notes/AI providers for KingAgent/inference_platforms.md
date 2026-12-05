# Third-party inference platforms and model routers for KingAgent (OpenAI-compatible presets)

Research date: 2026-12-05. All facts were fetched from official docs pages on this date unless marked **[OLDER/UNVERIFIED]**. The model IDs below are late-2026 IDs (for example GLM-5.3, Kimi K3, DeepSeek V4.1, gpt-oss). Many Qwen3-Coder / Kimi K2 era IDs are no longer on serverless catalogs. Every ID quoted appears in a cited page, but **always resolve IDs at runtime via GET /models where available**. Catalogs churn monthly.

## 1. Exact OpenAI-compatible base URL, auth header, and where to get keys

### Takeaway
Every platform uses `Authorization: Bearer <key>` on an OpenAI-style `/v1` base. The base path is not always plain `/v1`. DeepInfra uses `/v1/openai`, Novita uses `/openai` (+`/v1/...`), Groq uses `/openai/v1`, and Fireworks uses `/inference/v1`. Nebius AI Studio now appears under the "Token Factory" domain.

### Cited Findings
- **OpenRouter**: endpoints are `POST /api/v1/chat/completions` (also `/api/v1/responses`), so the base is `https://openrouter.ai/api/v1`. Auth is `Authorization: Bearer <OPENROUTER_API_KEY>`. — [OpenRouter API overview](https://openrouter.ai/docs/api-reference/overview)
- **Groq**: the models endpoint is `https://api.groq.com/openai/v1/models` with a Bearer token, so the base is `https://api.groq.com/openai/v1`. — [Groq models](https://console.groq.com/docs/models)
- **Together AI**: the base is `https://api.together.ai/v1`. A US-only base, `https://us-api.together.ai/v1`, costs 1.25x serverless rates on select models. Auth is `Authorization: Bearer $TOGETHER_API_KEY`. — [Together OpenAI compatibility](https://docs.together.ai/docs/openai-api-compatibility)
- **Fireworks AI**: the base is `https://api.fireworks.ai/inference/v1` and the API key goes in as a Bearer token. — [Fireworks OpenAI compatibility](https://docs.fireworks.ai/tools-sdks/openai-compatibility)
- **Cerebras**: the base is `https://api.cerebras.ai/v1`. The key comes from the console API Keys page (env `CEREBRAS_API_KEY`). — [Cerebras OpenAI compatibility](https://inference-docs.cerebras.ai/resources/openai)
- **DeepInfra**: the base is `https://api.deepinfra.com/v1/openai`, with the DeepInfra token as a Bearer key (env `DEEPINFRA_API_KEY`). The old `deepinfra.com/docs/openai_api` now 308-redirects to docs.deepinfra.com. — [DeepInfra chat overview](https://docs.deepinfra.com/chat/overview)
- **Hugging Face Inference Providers**: the base is `https://router.huggingface.co/v1`. Auth is `Authorization: Bearer $HF_TOKEN`, using a **fine-grained** token with the "Make calls to Inference Providers" permission (created at huggingface.co/settings/tokens). — [HF Inference Providers](https://huggingface.co/docs/inference-providers/index)
- **SambaNova Cloud**: the function-calling docs page only shows the placeholder `"your-sambanova-base-url"`. — [SambaNova function calling](https://docs.sambanova.ai/cloud/docs/capabilities/function-calling). **[OLDER/UNVERIFIED]** The historically documented base was `https://api.sambanova.ai/v1` (from prior knowledge, not re-confirmed today).
- **Nebius (Token Factory, formerly "AI Studio")**: the base is `https://api.tokenfactory.nebius.com/v1/` with a Bearer key (env `NEBIUS_API_KEY`). Keys come from tokenfactory.nebius.com (Google/GitHub sign-in). The page does not mention the old "AI Studio" name. — [Nebius Token Factory quickstart](https://docs.tokenfactory.nebius.com/quickstart)
- **Novita AI**: the base is `https://api.novita.ai/openai`, with routes `/v1/chat/completions` and `/v1/completions`, so for an SDK use `https://api.novita.ai/openai/v1`. Auth is a Bearer key. — [Novita LLM API](https://docs.novita.ai/guides/llm-api)
- **Vercel AI Gateway**: the base is `https://ai-gateway.vercel.sh/v1`. Auth is `Authorization: Bearer <AI Gateway API key>` or a Vercel OIDC token. If an API key is present it takes precedence over OIDC, even when invalid. — [Vercel AI Gateway OpenAI Chat Completions](https://vercel.com/docs/ai-gateway/openai-compat) (page last_updated 2026-11-17)
- **Requesty**: the base is `https://router.requesty.ai/v1` (EU: `https://router.eu.requesty.ai/v1`). Auth is `Authorization: Bearer $REQUESTY_API_KEY`. It also offers an Anthropic-compatible base, `https://router.requesty.ai` (for Claude Code). — [Requesty quickstart](https://docs.requesty.ai/quickstart)
- **LiteLLM proxy (self-hosted)**: it runs on port 4000 (`http://0.0.0.0:4000`) and is started with `litellm --config config.yaml`. The quickstart example uses `api_key="anything"`. Virtual keys need `database_url` under `general_settings`. — [LiteLLM proxy quick start](https://docs.litellm.ai/docs/proxy/quick_start)

### Inferences
- A preset schema needs a free-form `baseURL` field. You cannot derive it as `https://<host>/v1`.
- For LiteLLM, the preset should default to `http://localhost:4000` and let the user supply a master/virtual key. With no auth configured, any string works.

### Gaps
- SambaNova's current base URL could not be confirmed from today's docs (placeholder only).
- Exact key-creation URLs for Groq, Fireworks, DeepInfra, Novita and SambaNova were not captured. They are typically console pages; verify before hardcoding "Get key" links.
- LiteLLM master-key header details were not on the quickstart page. It is generally `Authorization: Bearer sk-...` [OLDER/UNVERIFIED].

## 2. Streaming and tool/function-calling support (and which models support tools)

### Takeaway
All platforms support `stream: true` SSE. Tool calling is supported on OpenRouter, Together, Cerebras, DeepInfra, HF router, SambaNova and Vercel. There are per-model caveats: OpenRouter silently ignores tools if no provider supports them, Cerebras gpt-oss rejects `tools` + `response_format` together, and SambaNova `strict: true` is a no-op.

### Cited Findings
- **OpenRouter**: SSE with `stream: true`. The stream "will occasionally contain a 'comment' payload, which you should ignore". Usage arrives in the final chunk before `[DONE]`. `tools`/`tool_choice` follow the OpenAI format and are passed as-is to OpenAI-style providers and transformed for others. `finish_reason: tool_calls`. — [OpenRouter API overview](https://openrouter.ai/docs/api-reference/overview)
- **OpenRouter tools routing**: `tools` is a soft preference. If only some providers support tools, OpenRouter routes to those. If none do, "the request still goes through and the tools parameter is ignored". Set `provider.require_parameters: true` to hard-exclude non-supporting providers. — [OpenRouter provider selection](https://openrouter.ai/docs/guides/routing/provider-selection)
- **Together**: streaming is supported. Function calling is supported via `tools` and `tool_choice`. Assistants/Threads/Runs are not supported. — [Together OpenAI compatibility](https://docs.together.ai/docs/openai-api-compatibility). All the listed DeepSeek, Kimi, GLM and MiniMax serverless chat models support function calling. — [Together serverless models](https://docs.together.ai/docs/serverless-models)
- **Together quirk**: some Qwen passthrough models (Qwen3.6 Plus, Qwen3.7 Max/Plus, Qwen3.8 Flash, Qwen4 Max) **require streaming** and don't work with zero data retention enabled. — [Together serverless models](https://docs.together.ai/docs/serverless-models)
- **Fireworks**: `stream: true`, and `usage` arrives in the final chunk (the one with `finish_reason`). It ends with `data: [DONE]`. In the TS SDK, read it as `(chunk as any).usage`. The compat page doesn't cover tool calling. — [Fireworks OpenAI compatibility](https://docs.fireworks.ai/tools-sdks/openai-compatibility)
- **Cerebras**: tool calling is supported and tool calls work with standard `stream: true`. Do NOT send `tool_stream`. `gpt-oss-120b` rejects requests with both `tools` and `response_format`. Only `n: 1` is allowed. External HTTPS image URLs aren't supported (use base64 data URIs). — [Cerebras OpenAI compatibility](https://inference-docs.cerebras.ai/resources/openai)
- **DeepInfra**: `stream` is supported, and `tools`/`tool_choice` are supported. The docs say it is not fully OpenAI-compatible: listed roles are system/user/assistant, and most models cap output at 16,384 tokens. — [DeepInfra chat overview](https://docs.deepinfra.com/chat/overview)
- **HF router**: LLMs "with tool-calling capabilities". The OpenAI-compatible chat endpoint is a drop-in replacement. — [HF Inference Providers](https://huggingface.co/docs/inference-providers/index)
- **SambaNova**: the function-calling models are `gpt-oss-120b`, `gemma-4-31B-it`, `GLM-5.3` and `MiniMax-M3.1-Flash`. `tool_choice` accepts auto, required, none or a specific function. For gpt-oss-120b, set `reasoning_effort: "high"` for better tool calls, and the Responses-format `allowed_tools` is not supported. JSON-schema `strict: true` is accepted but not enforced. — [SambaNova function calling](https://docs.sambanova.ai/cloud/docs/capabilities/function-calling)
- **Vercel AI Gateway**: chat completions support streaming, tool calling, structured outputs, file attachments and reasoning. — [Vercel AI Gateway OpenAI compat](https://vercel.com/docs/ai-gateway/openai-compat)
- **Novita**: `stream` true/false is documented. The LLM guide page doesn't cover function calling. — [Novita LLM API](https://docs.novita.ai/guides/llm-api)
- **Requesty**: send `stream_options: {"include_usage": true}` to get usage in streams. — [Requesty quickstart](https://docs.requesty.ai/quickstart)

### Inferences
- The SSE parser must tolerate comment lines (`: OPENROUTER PROCESSING`-style) and usage-only final chunks (OpenRouter, Fireworks).
- Always send `stream_options.include_usage: true`. It is required for usage on Requesty and harmless elsewhere (except possibly strict providers, so test per provider).
- For OpenRouter coding-agent use, default `provider.require_parameters: true` so tool calls never get silently dropped.

### Gaps
- Fireworks, Novita and Nebius tool-calling support was not confirmed on today's pages. Both have historically supported OpenAI `tools` on many models [OLDER/UNVERIFIED]. Verify per model.
- Groq tool-calling docs were not fetched today.

## 3. Model-list endpoint (GET .../models): exists? needs auth?

### Takeaway
GET `/models` exists on OpenRouter, Groq, Together, HF router, Vercel, Requesty and LiteLLM. DeepInfra, Novita and Nebius do not document one on the pages checked. HF and OpenRouter return rich metadata (pricing, context, supported params).

### Cited Findings
- **OpenRouter**: `GET /api/v1/models` returns text models by default. Use `?output_modalities=all` (or `image`, etc.) for others. Separate list endpoints exist for embeddings, speech and video. The page doesn't state the auth requirement. — [OpenRouter API overview](https://openrouter.ai/docs/api-reference/overview). An unauthenticated fetch of https://openrouter.ai/api/v1/models today returned content, but the parsed result was anomalous (no pricing fields, `capabilities: null`), so it is **unreliable**. Historically it was public with no auth needed [OLDER/UNVERIFIED].
- **Groq**: `https://api.groq.com/openai/v1/models` with a Bearer token. — [Groq models](https://console.groq.com/docs/models)
- **Together**: `GET /v1/models` (models.list/retrieve) is supported. — [Together OpenAI compatibility](https://docs.together.ai/docs/openai-api-compatibility)
- **HF router**: `GET /v1/models` returns models across all providers with per-provider pricing (including cache pricing), context length, max output, supported parameters, latency, throughput and reasoning options. — [HF Inference Providers](https://huggingface.co/docs/inference-providers/index)
- **Vercel AI Gateway**: `GET /v1/models` and `GET /v1/models/{model}`, with the Bearer key in the examples. — [Vercel AI Gateway OpenAI compat](https://vercel.com/docs/ai-gateway/openai-compat)
- **Requesty**: `GET https://router.requesty.ai/v1/models` and `GET .../v1/models/managed`. The docs advise fetching IDs instead of hardcoding them. — [Requesty quickstart](https://docs.requesty.ai/quickstart)
- **LiteLLM**: `GET /models`, with no `/v1` prefix shown in the quickstart. — [LiteLLM proxy quick start](https://docs.litellm.ai/docs/proxy/quick_start)
- **Cerebras**: model listing passed the OpenAI SDK compatibility tests, but the path isn't documented on that page. — [Cerebras OpenAI compatibility](https://inference-docs.cerebras.ai/resources/openai)
- **DeepInfra**: no `/models` endpoint is documented on the chat page; it points to deepinfra.com/models. — [DeepInfra chat overview](https://docs.deepinfra.com/chat/overview)
- **Novita**: no list endpoint is documented on the LLM page; it points to novita.ai/models. — [Novita LLM API](https://docs.novita.ai/guides/llm-api)
- **Nebius**: not specified on the quickstart page. — [Nebius quickstart](https://docs.tokenfactory.nebius.com/quickstart)

### Inferences
- Implement "fetch models" as a best-effort GET `{baseURL}/models` with the Bearer key, and fall back to a static list on 404. The OpenAI SDK compatibility pass suggests Cerebras `/v1/models` works.

### Gaps
- Whether DeepInfra, Novita, Nebius and SambaNova serve `/models` at their OpenAI base is undocumented on the pages checked. Probe at runtime.

## 4. Notable coding models and exact IDs, with approximate prices

### Takeaway
The late-2026 open-weight coding lineup centers on GLM-5.3, Kimi K3/K3.1 Pro/K2.7 Code, DeepSeek V4/V4.1 Flash, MiniMax M3/M3.1 Flash, gpt-oss-120b and Qwen3.8. Each platform spells IDs differently (case, `p` vs `.`, prefixes), so presets need per-provider IDs.

### Cited Findings
- **OpenRouter** (programming category, $/1M in/out, approximate): `z-ai/glm-5.3` $0.0697/$1.40 · `z-ai/glm-5.3-flash` $0.0356/$0.0815 · `moonshotai/kimi-k3.1-pro` $0.2403/$8.152 · `deepseek/deepseek-v4.1-flash` $0.0501/$0.2004 · `deepseek/deepseek-v4-flash` · `minimax/minimax-m3.1-flash` $0.075/$0.30 · `xiaomi/mimo-v2.6-flash` · free: `nvidia/nemotron-3-ultra-550b-a55b:free`. Proprietary: `anthropic/claude-opus-5.5` $4/$20, `anthropic/claude-sonnet-5.5` $2/$10, `openai/gpt-6.2-sol` $2/$10, `google/gemini-4-neon` $3/$15. — [OpenRouter programming models](https://openrouter.ai/models?categories=programming). (The fetch saw only 30 of 49 listings. No Qwen-coder, gpt-oss or Devstral entries were visible in that subset, and these prices look unusually low, so verify.)
- **Groq** production: `openai/gpt-oss-120b` $0.33/$0.71 (131k), `openai/gpt-oss-20b` $0.17/$0.36, `llama-3.3-70b-versatile`, `llama-3.1-8b-instant` (listed "Contact Sales"). Preview: `qwen/qwen3.8-27b` $0.80/$4.00, `minimaxai/minimax-m2.7` (196k), `meta-models/muse-spark-open`. No Kimi K2 or Qwen3-Coder in the current list. — [Groq models](https://console.groq.com/docs/models)
- **Together** (all with function calling): `zai-org/GLM-5.3` $1.40/$4.40 · `zai-org/GLM-5.3-Flash` $0.15/$0.50 · `zai-org/GLM-5.2` · `moonshotai/Kimi-K3` $3/$15 · `moonshotai/Kimi-K3.1-Pro` $2/$10 · `deepseek-ai/DeepSeek-V4.1-Flash` $0.30/$1.20 (1M ctx) · `MiniMaxAI/MiniMax-M3.1-Flash` $0.15/$0.60. No Qwen-coder, gpt-oss or Llama in the serverless chat list. — [Together serverless models](https://docs.together.ai/docs/serverless-models). The compat page also shows `openai/gpt-oss-120b`, `deepseek-ai/DeepSeek-V4-Pro-0813` and `Qwen/Qwen3.6-Plus` as examples. — [Together compat](https://docs.together.ai/docs/openai-api-compatibility) (this conflicts with the serverless list on gpt-oss)
- **Fireworks** (IDs derived from catalog URLs, unverified format; "Serverless" label as shown): serverless `accounts/fireworks/models/glm-5p3` $1.40/$4.40 · `glm-5p3-flash` $0.15/$0.50 · `kimi-k3` $3/$15 · `kimi-k3p1-pro` $2/$10 · `minimax-m3` $0.30/$1.20 · `minimax-m3p1-flash` $0.15/$0.60 · `accounts/deepseek-ai/models/deepseek-v4p1-flash` $0.30/$1.20. Non-serverless-labeled: `qwen3-coder-480b-a35b-instruct` $0.45/$1.80, `kimi-k2p7-code` $0.95/$4.00, `gpt-oss-120b` $0.15/$0.60, `deepseek-v4-pro`, `kat-coder`. — [Fireworks models](https://fireworks.ai/models)
- **Cerebras** shared inference: `gpt-oss-120b` (65k free / 131k paid, ~3000 tok/s), `qwen-3.8-27b` (64k/128k, ~1850 tok/s). — [Cerebras models](https://inference-docs.cerebras.ai/models/overview). `kimi-k2.7-code` is referenced as a Cerebras model in the compat notes. — [Cerebras OpenAI compat](https://inference-docs.cerebras.ai/resources/openai). Prices were not retrievable. Adding a payment method gives a one-time $5 credit, valid 30 days. — [Cerebras pricing](https://www.cerebras.ai/pricing)
- **SambaNova** (all Preview, "evaluation only"): `gpt-oss-120b` (128k), `MiniMax-M3.1-Flash` (1M), `gemma-4-31B-it`, `GLM-5.3` (1M). No prices shown. — [SambaNova supported models](https://docs.sambanova.ai/cloud/docs/get-started/supported-models)
- **DeepInfra**: example `deepseek-ai/DeepSeek-V4-Flash-0731`. IDs accept `MODEL:VERSION` or `deploy_id:...`. — [DeepInfra chat overview](https://docs.deepinfra.com/chat/overview)
- **HF router**: example `deepseek-ai/DeepSeek-V4.1-Flash` (Hub repo IDs). — [HF Inference Providers](https://huggingface.co/docs/inference-providers/index)
- **Novita**: example `deepseek/deepseek-v4.1-flash`. — [Novita LLM API](https://docs.novita.ai/guides/llm-api)
- **Nebius**: example `deepseek-ai/DeepSeek-R1-0528`. — [Nebius quickstart](https://docs.tokenfactory.nebius.com/quickstart)
- **Vercel AI Gateway**: `provider/model` IDs, e.g. `anthropic/claude-opus-5`, `openai/gpt-6-astra`. — [Vercel AI Gateway OpenAI compat](https://vercel.com/docs/ai-gateway/openai-compat)
- **Requesty**: bare (`deepseek-v4.1-flash`, managed policy), pinned (`deepseek/deepseek-v4.1-flash`), `policy/<name>`, `@eu` suffix. — [Requesty quickstart](https://docs.requesty.ai/quickstart)

### Inferences
- The same model has different IDs per host. GLM-5.3 is `z-ai/glm-5.3` (OpenRouter), `zai-org/GLM-5.3` (Together), `accounts/fireworks/models/glm-5p3` (Fireworks) and `GLM-5.3` (SambaNova). Store IDs per provider; don't map across.
- Fastest options for an agent loop: Cerebras (`gpt-oss-120b`, ~3000 tok/s) and Groq (gpt-oss). The strongest coding options: GLM-5.3 / Kimi K3.1 Pro via Together, Fireworks or OpenRouter.

### Gaps
- Qwen3-Coder availability: listed on Fireworks (not labeled serverless). Not found on Together, Groq, Cerebras or the visible OpenRouter subset today.
- DeepInfra, Novita and Nebius full coding catalogs and prices were not fetched.
- Cerebras per-token prices and any "Cerebras Code" plan were not found.

## 5. Special headers, routing params, and quirks

### Takeaway
OpenRouter and Requesty use attribution headers. OpenRouter, HF and Requesty offer provider routing, via a body object, model-ID suffixes and model-ID prefixes respectively. DeepInfra, Fireworks and Cerebras each have non-OpenAI behaviors worth handling.

### Cited Findings
- **OpenRouter headers**: `HTTP-Referer` (app URL), `X-OpenRouter-Title` (the legacy `X-Title` is also accepted) and `X-OpenRouter-Categories`. — [OpenRouter API overview](https://openrouter.ai/docs/api-reference/overview)
- **OpenRouter routing body**: `provider: { order, allow_fallbacks (default true), require_parameters (default false), data_collection: "allow"|"deny", zdr, enforce_distillable_text, only, ignore, quantizations, sort: "price"|"throughput"|"latency", preferred_min_throughput, preferred_max_latency, max_price }`. Also `models: [...]` with `route: "fallback"`, which falls back on 5xx or rate limits. Suffixes: `:nitro` (throughput plus priority tier) and `:floor` (price plus flex tier). — [OpenRouter provider selection](https://openrouter.ai/docs/guides/routing/provider-selection), [overview](https://openrouter.ai/docs/api-reference/overview)
- **HF router**: model-ID suffixes `:fastest`, `:cheapest` or `:<provider>` (e.g. `deepseek-ai/DeepSeek-V4.1-Flash:novita`). The default routing balances price, speed and reliability, and routing is now "powered by OpenRouter". There's no markup on provider rates, and PRO/Team/Enterprise plans get monthly credits. — [HF Inference Providers](https://huggingface.co/docs/inference-providers/index)
- **Requesty**: optional `HTTP-Referer` and `X-Title`. A `requesty` body object carries `tags`, `user_id`, `trace_id` and `extra`. Bare model names get managed failover. — [Requesty quickstart](https://docs.requesty.ai/quickstart)
- **Vercel AI Gateway**: `402` means no credit or a budget limit was hit. Provider options, fallbacks, BYOK and prompt caching are documented under "Advanced configuration". — [Vercel AI Gateway OpenAI compat](https://vercel.com/docs/ai-gateway/openai-compat)
- **DeepInfra**: `service_tier: "priority"` (+50%) or `"flex"` (−20%). Unsupported tiers silently fall back to standard. `fail_fast: true` returns 429 `engine_overloaded` instead of queuing. Output is capped at 16,384 tokens on most models. Gzipped bodies are accepted. — [DeepInfra chat overview](https://docs.deepinfra.com/chat/overview)
- **Fireworks**: if the prompt plus `max_tokens` exceeds the context, it silently lowers `max_tokens`. Control this with `context_length_exceeded_behavior: "truncate"|"error"`. Training data and responses use `reasoning_content`. — [Fireworks OpenAI compatibility](https://docs.fireworks.ai/tools-sdks/openai-compatibility)
- **Together**: OpenAI model names like `gpt-4o` return 404. — [Together compat](https://docs.together.ai/docs/openai-api-compatibility)
- **Cerebras**: `prediction` is unavailable for `qwen-3.8-27b` and `kimi-k2.7-code`. `service_tier` is not available on the Developer tier. — [Cerebras OpenAI compatibility](https://inference-docs.cerebras.ai/resources/openai)

### Inferences
- Provider presets should allow (a) extra static headers, (b) an extra-body JSON merge (for OpenRouter `provider`, DeepInfra `service_tier`, Fireworks `context_length_exceeded_behavior`), and (c) a list of params to strip (`tool_stream`, `n>1`, `response_format` when tools are present on Cerebras).
- Preset defaults for KingAgent: send `HTTP-Referer` and `X-OpenRouter-Title: KingAgent` on OpenRouter, and `HTTP-Referer`/`X-Title` on Requesty.

### Gaps
- OpenRouter `:free` and `:exacto` suffix semantics were not on the fetched page.
- Groq, Novita, Nebius and SambaNova special headers or quirks were not documented on the pages fetched.
- Other notable gateways (Portkey, Helicone, Cloudflare AI Gateway, Kilo/Zen gateways) were not researched because of the tool-call budget.
