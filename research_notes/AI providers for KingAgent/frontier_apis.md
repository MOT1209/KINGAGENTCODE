# Frontier-lab first-party APIs for KingAgent provider presets (as of 2026-12-05)

Scope: Anthropic, OpenAI (Chat Completions + Responses), Google Gemini (AI Studio + OpenAI-compat), xAI (Grok), Mistral (incl. Codestral), Cohere (incl. Compatibility API), Perplexity.
Method: fetched official docs pages on 2026-12-05 (about 20 fetches and searches). Several provider docs domains now redirect: ai.google.dev to aistudio.google.com, docs.x.ai to docs.grok.com, platform.openai.com/docs to developers.openai.com/api/docs. Anything not confirmed in this session is listed under Gaps, not guessed.

## 1. Base URLs, auth header format, and API-key console

### Takeaway
Every provider except Anthropic and native Gemini uses `Authorization: Bearer <key>` on an OpenAI-style `/v1` base. Anthropic now documents `Authorization: Bearer` as primary, keeps `x-api-key` as a legacy fallback, and requires an `anthropic-version` header.

### Cited Findings
- **Anthropic**
  - Base URL `https://api.anthropic.com`. Endpoints: `POST /v1/messages`, `POST /v1/messages/count_tokens`, `POST /v1/messages/batches`, `GET /v1/models`. — [Anthropic API overview](https://platform.claude.com/docs/en/api/overview)
  - Headers: `Authorization: Bearer <token>`, where the token is an access token or a Developer API key, "Yes, unless `x-api-key` is set". `x-api-key` is a "Legacy fallback for `Authorization`". `anthropic-version` is required, with doc example value `2026-10-21`. `content-type: application/json` is required. `anthropic-workspace-id` is required with an org-scoped Developer API key. — [Anthropic API overview](https://platform.claude.com/docs/en/api/overview)
  - Keys come from the Claude Console (https://platform.claude.com/); see the "Get your Claude API key" page at https://platform.claude.com/docs/en/get-api-key. — [Anthropic API overview](https://platform.claude.com/docs/en/api/overview)
  - Response headers: `request-id`, `anthropic-organization-id`, and `anthropic-workspace-id`. Rate-limit headers are documented on a separate page (https://platform.claude.com/docs/en/api/rate-limits#response-headers). — [Anthropic API overview](https://platform.claude.com/docs/en/api/overview)
  - Request size limits: Messages and Token Counting 128 MB; Batches 256 MB. Exceeding them returns 413 `request_too_large`. — [Anthropic API overview](https://platform.claude.com/docs/en/api/overview)
- **OpenAI**
  - Docs moved to `developers.openai.com/api/docs` (301 from platform.openai.com/docs). — [OpenAI models](https://developers.openai.com/api/docs/models)
  - Base URL `https://api.openai.com/v1` and Bearer auth were not re-fetched this session (see Gaps).
- **Google Gemini (OpenAI-compat)**
  - Base `https://generativelanguage.googleapis.com/v1beta/openai/`. Chat endpoint `.../v1beta/openai/chat/completions`. Header `Authorization: Bearer $GEMINI_API_KEY`. Keys come from Google AI Studio. — [Gemini OpenAI compatibility](https://aistudio.google.com/docs/openai)
- **xAI**
  - `base_url="https://api.x.ai/v1"`, `Authorization: Bearer $XAI_API_KEY`. — [xAI overview](https://docs.grok.com/docs/overview)
  - Key console: `https://console.x.ai/team/default/api-keys`. — [xAI chat guide](https://docs.grok.com/docs/guides/chat)
- **Cohere Compatibility API**
  - Base `https://api.cohere.ai/compatibility/v1`, but the audio example on the same page uses `https://api.cohere.com/compatibility/v1`. The page is internally inconsistent. Auth is `Authorization: Bearer COHERE_API_KEY`. — [Cohere Compatibility API](https://docs.cohere.com/docs/compatibility-api)
- **Perplexity**
  - All APIs share one key and the host `api.perplexity.ai`. Keys come from `console.perplexity.ai`. — [Perplexity docs home](https://docs.perplexity.ai/)
  - Agent API base `https://api.perplexity.ai/v1`. — [Perplexity OpenAI compatibility](https://docs.perplexity.ai/docs/agent-api/openai-compatibility.md)
  - Orchestrator API base `https://api.perplexity.ai/orchestrator/v1`. — [Perplexity docs home](https://docs.perplexity.ai/)
  - Bearer token in the `Authorization` header. — [Perplexity models page](https://docs.perplexity.ai/getting-started/models)
- **Mistral**
  - The official model page for Mistral Large 4 lists "Chat Completions" as a capability but shows no endpoint URL. — [Mistral Large 4](https://docs.mistral.ai/models/mistral-large-4-0.md)

### Inferences
- Since Anthropic's own docs now show `Authorization: Bearer` with `x-api-key` as a legacy fallback, KingAgent's Anthropic client should keep sending `x-api-key` (still accepted per the docs) or switch to Bearer. No change is strictly required.
- The `anthropic-version` example shown is `2026-10-21`. Whether `2023-06-01` is still accepted was not confirmed here; check https://platform.claude.com/docs/en/api/versioning before changing the hard-coded value.

### Gaps
- Not re-fetched this session (all well-known from older sources, unconfirmed for late 2026):
  - OpenAI base URL `https://api.openai.com/v1` with `Authorization: Bearer`, plus optional `OpenAI-Organization` / `OpenAI-Project` headers.
  - Mistral base `https://api.mistral.ai/v1` with Bearer auth.
  - Codestral dedicated endpoint `https://codestral.mistral.ai/v1`. A web search found no current official mention of codestral.mistral.ai, so treat it as unverified.
  - Native Gemini `x-goog-api-key` header.
  - Cohere native `https://api.cohere.com/v2/chat`.
- Exact Anthropic rate-limit header names were not fetched. Older sources list `anthropic-ratelimit-requests-remaining`, `anthropic-ratelimit-tokens-remaining`, and `retry-after`; these are unconfirmed for 2026.
- Console URLs for OpenAI, Mistral, Google and Cohere were not confirmed this session.

## 2. OpenAI-compatible chat/completions endpoints: streaming, tools, incompatibilities

### Takeaway
Gemini and Cohere have working OpenAI-compatible chat/completions layers with streaming and tools, each with documented quirks. OpenAI and xAI now push the Responses API. On OpenAI, tool calling on Chat Completions is restricted for newer models. Perplexity's OpenAI-compatible surface is `/v1/responses` (Agent API) plus an Orchestrator that speaks Chat Completions, Responses and Anthropic Messages formats.

### Cited Findings
- **OpenAI**
  - "While Chat Completions remains supported, Responses is recommended for all new projects." — [OpenAI migrate to Responses](https://developers.openai.com/api/docs/guides/migrate-to-responses)
  - "GPT-6 Astra and GPT-6.1 Sol require the Responses API for tool calling." Starting with GPT-5.4, Chat Completions "does not support tool calling with `reasoning_effort` values other than `none`." — [OpenAI migrate to Responses](https://developers.openai.com/api/docs/guides/migrate-to-responses)
  - Hosted tools (web search, file search, code interpreter, remote MCP) are not available natively on Chat Completions. `previous_response_id` and encrypted reasoning are part of Responses. — [OpenAI migrate to Responses](https://developers.openai.com/api/docs/guides/migrate-to-responses)
  - "The Assistants API was officially sunset on August 26, 2026." No deprecation date is given for Chat Completions. — [OpenAI migrate to Responses](https://developers.openai.com/api/docs/guides/migrate-to-responses)
  - The models page says the latest models are available "through the Responses API and the client SDKs". — [OpenAI models](https://developers.openai.com/api/docs/models)
- **Gemini OpenAI-compat**
  - Supports: chat completions; streaming (`stream: true`); function calling (`tools`, `tool_choice: "auto"`); image and audio input; structured output (`parse` with Pydantic/Zod); `/embeddings`; Batch (no upload/download); `service_tier` `priority`/`flex`; `GET .../openai/models` and `GET .../openai/models/{model}`. — [Gemini OpenAI compatibility](https://aistudio.google.com/docs/openai)
  - The page does not mention a Responses API. — [Gemini OpenAI compatibility](https://aistudio.google.com/docs/openai)
  - Quirks:
    - "Support for the OpenAI libraries is still in beta."
    - Unsupported image params "will be silently ignored."
    - `reasoning_effort` and `thinking_level`/`thinking_budget` "can't be used at the same time."
    - "Reasoning cannot be turned off for Gemini 3 or Gemini 4 models."
    - Thinking config goes in `extra_body.google.thinking_config` (`thinking_level`, `include_thoughts`). The Python sample nests `extra_body` twice, which looks like a doc bug; the JS and REST samples use one level.
    - Thought signatures are supported in chat completions for Gemini 3.
    — [Gemini OpenAI compatibility](https://aistudio.google.com/docs/openai)
  - `reasoning_effort` mapping:
    - `minimal`/`low` map to `low` on Gemini 4.
    - `xhigh` is available only for `gemini-4-neon` and `gemini-4-hydrogen`.
    - Gemini 2.5 budgets: 1,024 (minimal/low), 8,192 (medium), 24,576 (high). `none` disables thinking on 2.5 only.
    — [Gemini OpenAI compatibility](https://aistudio.google.com/docs/openai)
- **xAI**
  - "The Responses API is the preferred way of interacting with our models via API." The chat guide does not mention `/v1/chat/completions` status. — [xAI chat guide](https://docs.grok.com/docs/guides/chat)
  - The overview Python example uses the OpenAI SDK with `client.responses.create` against `https://api.x.ai/v1`. — [xAI overview](https://docs.grok.com/docs/overview)
  - "grok-4.7 always returns `reasoning.encrypted_content` on the Responses API." grok-4.20 and newer ignore `logprobs`/`top_logprobs`. — [xAI models](https://docs.grok.com/docs/models)
- **Cohere Compatibility API**
  - Supported: `chat.completions.create` with `stream=True`; `tools` (with `strict: true`); `response_format` JSON Schema; embeddings; audio transcriptions. — [Cohere Compatibility API](https://docs.cohere.com/docs/compatibility-api)
  - `reasoning_effort` supports only `none` and `high`. — [Cohere Compatibility API](https://docs.cohere.com/docs/compatibility-api)
  - Unsupported chat params: `store`, `metadata`, `logit_bias`, `top_logprobs`, `n`, `modalities`, `prediction`, `audio`, `service_tier`, `parallel_tool_calls`. — [Cohere Compatibility API](https://docs.cohere.com/docs/compatibility-api)
- **Perplexity**
  - Agent API canonical endpoint `POST /v1/agent`, with OpenAI-compatible alias `POST /v1/responses` (`client.responses.create`). Streaming emits `response.output_text.delta` events. — [Perplexity OpenAI compatibility](https://docs.perplexity.ai/docs/agent-api/openai-compatibility.md)
  - Tools in Python must go through `extra_body`; in TypeScript, as a cast top-level `tools`. If `require_approval` is omitted, MCP tools default to `"never"`, unlike OpenAI. — [Perplexity OpenAI compatibility](https://docs.perplexity.ai/docs/agent-api/openai-compatibility.md)
  - The Agent API supports built-in `web_search`, `fetch_url` and `sandbox` tools plus your own custom functions. — [Perplexity docs home](https://docs.perplexity.ai/)
  - The Orchestrator API "accepts requests in the OpenAI or Anthropic format and returns Chat Completions, Responses, or Messages responses". Base `https://api.perplexity.ai/orchestrator/v1`. — [Perplexity docs home](https://docs.perplexity.ai/)
  - Gateway reference pages exist for chat-completions, responses, and messages. — [Perplexity llms.txt](https://docs.perplexity.ai/llms.txt)
  - The docs index has "no standalone Sonar chat completions reference page", only "migrate-from-sonar" pages under the Agent API. — [Perplexity llms.txt](https://docs.perplexity.ai/llms.txt)
- **Mistral**
  - Mistral Large 4 lists Function Calling, Structured Outputs, Chat Completions, Batching, Agents & Conversations, and Built-In Tools. — [Mistral Large 4](https://docs.mistral.ai/models/mistral-large-4-0.md)

### Inferences
- **OpenAI:** KingAgent's generic chat-completions client is not enough for tool-calling agents on GPT-6.x. A Responses API client (or Responses adapter) is effectively required.
- **xAI:** Responses is "preferred". Whether `/v1/chat/completions` still works for grok-4.7 is unconfirmed, so a Responses client also benefits xAI.
- **Perplexity:** The legacy Sonar `/chat/completions` endpoint appears to be superseded by the Agent API (the docs only offer "migrate-from-sonar" pages). For a chat-completions client, use the Orchestrator base `https://api.perplexity.ai/orchestrator/v1` (it exposes a Chat Completions gateway). Exact path and tool support there are unverified.
- **Gemini and Cohere:** These can likely reuse the existing OpenAI-compatible client directly. Map reasoning settings per provider and strip unsupported params; Cohere rejects or ignores `parallel_tool_calls`.

### Gaps
- Not confirmed whether Mistral's chat/completions request format is fully OpenAI-identical; the docs page fetched did not say.
- Not confirmed whether Perplexity's Orchestrator Chat Completions endpoint supports `tools`/function calling; the reference page was not fetched.
- No deprecation date was found for the Perplexity Sonar endpoint, and no 2026 statement on the status of xAI's Chat Completions endpoint.

## 3. Model-listing endpoints

### Takeaway
All providers checked expose a `GET .../models` endpoint at their compatible base. Anthropic's includes rich capability metadata that is useful for a model picker.

### Cited Findings
- **Anthropic** `GET /v1/models` returns `max_input_tokens`, `max_tokens`, and a `capabilities` object, which includes:
  - `thinking.types.disabled` / `between_tools`
  - `server_tools`
  - `line`

  Pagination uses `after_id`/`before_id` with `has_more`/`first_id`/`last_id`. — [Anthropic models overview](https://platform.claude.com/docs/en/about-claude/models/overview); [Anthropic API overview](https://platform.claude.com/docs/en/api/overview)
- **Gemini compat** `GET https://generativelanguage.googleapis.com/v1beta/openai/models` and `.../models/{model}`. — [Gemini OpenAI compatibility](https://aistudio.google.com/docs/openai)
- **Perplexity** `GET /v1/models` (`client.models.list()`). The page says it "needs no authentication", but its cURL sends a bearer token. Separate Orchestrator models endpoint: `gateway-models-get`. — [Perplexity OpenAI compatibility](https://docs.perplexity.ai/docs/agent-api/openai-compatibility.md); [Perplexity llms.txt](https://docs.perplexity.ai/llms.txt)

### Inferences
- Send the bearer key on every `/models` call regardless of provider. It is harmless where it is not needed.

### Gaps
- OpenAI, xAI, Mistral and Cohere model-list endpoints were not confirmed this session. Older sources: `GET /v1/models` on OpenAI, xAI and Mistral; `GET /v1/models` on Cohere's native API.

## 4. Recommended coding/agentic models: IDs, context, prices (USD per 1M tokens)

### Takeaway
Late-2026 flagships are Claude Opus 5.5 / Fable 5.2, GPT-6.2 Astra / Sol, Gemini 4 Carbon / Neon / Hydrogen, Grok 4.7, Mistral Large 4 and Cohere Command A Plus. Prices range from cents (Haiku 5.5, GPT-6 Luna) to $8 in / $40 out (Fable 5.2, GPT-6.2 Astra).

### Cited Findings
- **Anthropic** (all have 1M context, 128K max output, adaptive thinking) — [Anthropic models overview](https://platform.claude.com/docs/en/about-claude/models/overview)

  | Model ID | Input / Output | Default effort | Notes |
  |---|---|---|---|
  | `claude-fable-5-2` | $8 / $40 | high | "demanding reasoning and long-horizon agentic work" |
  | `claude-opus-5-5` | $4 / $20 | medium | "long-running agentic coding"; the doc's default recommendation |
  | `claude-sonnet-5-5` | $2 / $10 | high | |
  | `claude-haiku-5-5` | from $0.10 / from $0.50 | medium | |

  - Cache reads cost 10% of base input; 2.5% on Fable 5.2/5.1; 5% on Opus 5.5 and Sonnet 5.5. Batch is 50% off.
  - Extended thinking (`thinking.type: "enabled"` + `budget_tokens`) is "deprecated on Claude Opus 4.6 and Claude Sonnet 4.6 and not accepted on later models". Use adaptive thinking plus the `effort` parameter.
  - Older models still listed: `claude-opus-5`, `claude-sonnet-5`, Opus 4.8/4.7/4.6, Sonnet 4.6, Haiku 4.5. Sonnet 4.5, Sonnet 4, Opus 4 and 4.1 are retired on the Claude API.
- **OpenAI** (all 1.05M context, 128K max output) — [OpenAI models](https://developers.openai.com/api/docs/models); [OpenAI pricing](https://developers.openai.com/api/docs/pricing)

  | Model ID | Input / Cached / Output | Reasoning effort | Notes |
  |---|---|---|---|
  | `gpt-6.2-astra` | $8 / $0.40 / $40 | low–max | "Hardest projects, complex reasoning and coding" |
  | `gpt-6.2-sol` | $2 / $0.10 / $10 | low–max | "Everyday work, coding, and agents at scale" |
  | `gpt-6.1-terra` | $1 / $0.05 / $5 | none–max | |
  | `gpt-6-luna` | $0.10 / $0.01 / $0.50 | none–max | |
  | `gpt-5.3-codex` | $1.75 / $0.175 / $14 | — | Fast tier $3.50 / $28. The only Codex model on the pricing page. |

  - Long context (>272K input tokens) costs more: Astra $16 / $0.80 / $60; Sol $4 / $0.20 / $15.
- **Google Gemini** — [Gemini models](https://aistudio.google.com/docs/models)

  | Model ID | Context | Max output | Notes |
  |---|---|---|---|
  | `gemini-4-carbon` | 1M | "64K / 1M" (unexplained) | "strongest reasoning… complex software engineering" |
  | `gemini-4-neon` | 1M | "64K / 1M" | |
  | `gemini-4-hydrogen` | 1M | "64K / 1M" | everyday coding/agentic; recommended for new projects |
  | `gemini-3.8-flash` | — | — | previous generation |

  - `gemini-4-argon` is deprecated; from 2026-12-15 its requests route to `gemini-4-carbon`.
  - Prices were not shown on the models page.
- **xAI** (prompts of 200k tokens or more bill at the higher rate for all tokens) — [xAI models](https://docs.grok.com/docs/models)

  | Model ID | Context | Input (<200k / ≥200k) | Cached input | Output (<200k / ≥200k) | Notes |
  |---|---|---|---|---|---|
  | `grok-4.7` | 500k | $2 / $4 | $0.50 | $6 / $12 | recommended for code; "the most capable model we've built" |
  | `grok-4.3` | 1M | $1.25 | — | $2.50 | |
  | `grok-4.20-0309-reasoning`, `grok-4.20-0309-non-reasoning`, `grok-4.20-multi-agent-0309` | 1M | $1.25 | — | $2.50 | |
- **Mistral**
  - Mistral Large 4: ID `mistral-large-4-0` (version label v26.10), status GA, 1M context. Prices: input $0.70, cached input $0.07, output $2.10. Open-weight MoE (1050B total / 52B active). Described elsewhere as "Our most capable model for agentic coding and cybersecurity". — [Mistral Large 4](https://docs.mistral.ai/models/mistral-large-4-0.md); [Mistral models overview](https://docs.mistral.ai/getting-started/models/models_overview/)
  - Search results also cite the ID `mistral-large-4` and a 2026-10-06 Public Preview, which conflicts with "GA" on the model page. — [WebSearch summary citing docs.mistral.ai changelog](https://docs.mistral.ai/resources/changelogs)
  - The deprecation table lists `codestral-2508`/`codestral-latest` (deprecates 2026-11-30), `devstral-2512`/`devstral-latest`/`devstral-medium-latest` (retires 2026-07-31), `devstral-small-latest` (retirement 2026-03-31), `mistral-medium-3-5`/`mistral-medium-latest` (deprecates 2026-10-31), and `mistral-large-2512` (deprecates 2026-10-31). Those dates are already in the past as of 2026-12-05. — [Mistral models overview](https://docs.mistral.ai/getting-started/models/models_overview/)
  - The models page's "Code models" section is empty. Mistral also hosts third-party models: DeepSeek V4.1 Flash (1M), GLM 5.3 / 5.3 Flash (1M). — [Mistral models overview](https://docs.mistral.ai/getting-started/models/models_overview/)
- **Cohere**
  - Chat example ID `command-a-plus-05-2026`. Embeddings: `embed-v5.0-pro`. Transcription: `cohere-transcribe-03-2026`. — [Cohere Compatibility API](https://docs.cohere.com/docs/compatibility-api)
- **Perplexity**
  - `perplexity/sonar` costs $0.25 input, $2.50 output, $0.0625 cache read. — [Perplexity models](https://docs.perplexity.ai/getting-started/models)
  - The Agent API routes provider-prefixed IDs, for example `openai/gpt-6.2-sol` and `openai/gpt-6-luna`. — [Perplexity OpenAI compatibility](https://docs.perplexity.ai/docs/agent-api/openai-compatibility.md)
  - The Orchestrator offers `perplexity/auto`, which picks a model per request. — [Perplexity docs home](https://docs.perplexity.ai/)
  - Other hosted models include GLM-5.3, DeepSeek V4 Pro, Kimi K3 and Nemotron 3.5 Super. — [Perplexity models](https://docs.perplexity.ai/getting-started/models)

### Inferences
- **Suggested default presets:** Anthropic `claude-opus-5-5`; OpenAI `gpt-6.2-sol` (via Responses); Gemini `gemini-4-hydrogen`, with `gemini-4-carbon` for hard tasks; xAI `grok-4.7`; Mistral `mistral-large-4-0`; Cohere `command-a-plus-05-2026`; Perplexity as a search/research provider rather than a coding model.
- **Mistral:** Codestral and Devstral IDs should not be preset defaults. Their listed deprecation dates have passed, and no current code-specific successor was found.

### Gaps
- Gemini 4 prices were not on the models page; the pricing page was not fetched.
- Cohere context window and pricing for `command-a-plus-05-2026` were not found.
- Context window for `perplexity/sonar` was not stated.
- Mistral: whether `mistral-large-latest` aliases Large 4 is unconfirmed (third-party sites disagree), and the current Codestral/Devstral successor is unknown.
- OpenAI cached prices come from the pricing page; context and max output figures come from the models page.

## 5. Special client handling (versions, reasoning params, rate limits, quirks)

### Takeaway
Provider presets need per-provider reasoning-parameter mapping and param stripping:
- Anthropic: `effort` plus adaptive thinking; no `budget_tokens` on new models.
- OpenAI: `reasoning_effort` up to `max`; Responses needed for tools.
- Gemini: `reasoning_effort` or `extra_body.google.thinking_config`, never both.
- Cohere: `none`/`high` only.
- xAI: Responses preferred; encrypted reasoning content must be round-tripped.

### Cited Findings
- **Anthropic**
  - Required `anthropic-version` (example `2026-10-21`). Beta features use beta headers, for example `output-300k-2026-03-24` for 300k output on Batches. — [Anthropic API overview](https://platform.claude.com/docs/en/api/overview); [Anthropic models overview](https://platform.claude.com/docs/en/about-claude/models/overview)
  - Thinking is "Adaptive (always on)" for Fable 5.2 and Opus 5.5. Sonnet 5.5 rejects `thinking: {type: "disabled"}` with a 400 but accepts `between_tools`. Clients should read `capabilities.thinking.types.*` from `/v1/models` rather than hard-code this. — [Anthropic models overview](https://platform.claude.com/docs/en/about-claude/models/overview)
  - Every Claude model ID is a pinned snapshot, "including the dateless IDs used from the 4.6 generation on". — [Anthropic models overview](https://platform.claude.com/docs/en/about-claude/models/overview)
- **OpenAI**
  - `reasoning_effort` levels are `none`, `low`, `medium`, `high`, `xhigh`, `max`. `none` is only on Terra and Luna. — [OpenAI models](https://developers.openai.com/api/docs/models)
  - On Chat Completions, tool calling is only allowed with `reasoning_effort: none` from GPT-5.4 on. — [OpenAI migrate to Responses](https://developers.openai.com/api/docs/guides/migrate-to-responses)
- **Gemini**
  - Reasoning cannot be disabled on Gemini 3 or 4. `xhigh` is only for neon and hydrogen. Thought signatures must be preserved (Gemini 3). — [Gemini OpenAI compatibility](https://aistudio.google.com/docs/openai)
- **xAI**
  - grok-4.7 always returns `reasoning.encrypted_content` on Responses. `logprobs` is ignored on grok-4.20 and newer. — [xAI models](https://docs.grok.com/docs/models)
- **Cohere**
  - `reasoning_effort` accepts only `none`/`high`, and many OpenAI params are unsupported (see section 2). — [Cohere Compatibility API](https://docs.cohere.com/docs/compatibility-api)
- **Perplexity**
  - MCP `require_approval` defaults to `"never"`. The Python SDK needs `extra_body` for tools. — [Perplexity OpenAI compatibility](https://docs.perplexity.ai/docs/agent-api/openai-compatibility.md)
  - Rate-limit docs are at https://docs.perplexity.ai/docs/admin/rate-limits-usage-tiers.md (not fetched). — [Perplexity llms.txt](https://docs.perplexity.ai/llms.txt)

### Inferences
- **Reasoning settings:** Add a per-preset `reasoningParam` mapping:
  - Anthropic: `effort`
  - OpenAI and xAI: `reasoning_effort` / `reasoning.effort`
  - Gemini: `reasoning_effort`
  - Cohere: `reasoning_effort` (none/high)
- **Param stripping:** Add a per-preset `unsupportedParams` list (Cohere: `parallel_tool_calls`, `n`, `logit_bias`, and so on).
- **Retries:** Implement generic 429 handling with `retry-after`, since exact rate-limit header names were not verified for most providers.

### Gaps
- Rate-limit header names were not verified for OpenAI (`x-ratelimit-*` per older sources), Anthropic (`anthropic-ratelimit-*` per older sources), Gemini, xAI, Mistral, Cohere and Perplexity.
- Mistral reasoning parameter names (for example `prompt_mode` or `reasoning_effort`) for the hybrid Large 4 model were not found.
- Whether Anthropic still offers an OpenAI-SDK compatibility endpoint (historically `https://api.anthropic.com/v1/` with the OpenAI SDK) was not checked this session.
