# Local & Self-Hosted Model Servers for KingAgent (Electron/TS, OpenAI-compatible client, streaming + tool calling) — as of 2026-12-05

Notes on verification: facts below were fetched live on 2026-12-05 unless marked **[UNVERIFIED this session]**. Those come from prior knowledge because the doc page could not be fetched or parsed; confirm them before hard-coding.

## Q1. Default host/port, OpenAI-compatible base URL, API key

### Takeaway
Every server speaks OpenAI `/v1/chat/completions`, but default ports differ and one changed recently. **llama-server's default port is now 9931, not 8080.** Most local servers ignore the API key or make it optional, so KingAgent must still send a placeholder key.

### Cited Findings
**Ollama**
- Local OpenAI base URL is `http://localhost:11434/v1/`. Clients must send a placeholder key; examples use `'ollama'`, described as "required but ignored". Ollama Cloud direct is `https://ollama.com/v1` with `OLLAMA_API_KEY`. — [Ollama OpenAI compat](https://docs.ollama.com/api/openai-compatibility)
- Supported OpenAI endpoints: `/v1/chat/completions`, `/v1/completions`, `/v1/models`, `/v1/models/{model}`, `/v1/embeddings`, audio endpoints, and `POST /v1/responses` (added in v0.13.3). `/v1/responses` is non-stateful: there is no `previous_response_id` and no `conversation`. — [Ollama OpenAI compat](https://docs.ollama.com/api/openai-compatibility)
- Ollama also has an Anthropic-compatible Messages API:
  - Local: `ANTHROPIC_BASE_URL=http://localhost:11434` and `ANTHROPIC_AUTH_TOKEN=ollama` ("required but ignored").
  - Cloud: `https://ollama.com/v1/messages`, with `OLLAMA_API_KEY` sent as Bearer (`x-api-key` is accepted as a fallback).
  - Supported: streaming, tools, tool results, thinking, and base64 vision.
  - Not supported: `tool_choice`, `metadata`, `/v1/messages/count_tokens`, prompt caching, batches, citations, and PDFs.
  - `budget_tokens` is accepted but not enforced.
  - Source: [Ollama Anthropic compat](https://docs.ollama.com/api/anthropic-compatibility)
- Ollama cloud models:
  - A signed-in local server can use cloud model names such as `gemma4:cloud` with no pull; direct cloud uses hosted IDs such as `gemma4:31b`. — [Ollama Anthropic compat](https://docs.ollama.com/api/anthropic-compatibility)
  - The local server reaches cloud models only after you sign in to Ollama. — [Ollama OpenAI compat](https://docs.ollama.com/api/openai-compatibility)
  - Cloud tags such as `qwen3-coder:480b-cloud`, `gpt-oss:120b-cloud`, `gpt-oss:20b-cloud` and `devstral-small-2:24b-cloud` exist in the library. — [ollama.com/library/qwen3-coder](https://ollama.com/library/qwen3-coder), [gpt-oss](https://ollama.com/library/gpt-oss), [devstral-small-2](https://ollama.com/library/devstral-small-2)
  - Cloud models use their maximum context length by default. — [Ollama context length](https://docs.ollama.com/context-length)

**LM Studio**
- OpenAI base URL is `http://localhost:1234/v1`; examples use `api_key="lm-studio"`. — [LM Studio tool use](https://lmstudio.ai/docs/developer/openai-compat/tools)
- Anthropic-compatible `POST /v1/messages` is on `http://localhost:1234`. Claude Code is pointed at it with `ANTHROPIC_BASE_URL=http://localhost:1234`, `ANTHROPIC_AUTH_TOKEN=lmstudio`, and `claude --model openai/gpt-oss-20b`. — [LM Studio Anthropic compat](https://lmstudio.ai/docs/developer/anthropic-compat)
- Authentication:
  - With "Require Authentication" on, LM Studio accepts `x-api-key` or `Authorization: Bearer <token>`; with it off, the key is optional. — [LM Studio Anthropic compat](https://lmstudio.ai/docs/developer/anthropic-compat)
  - The docs fetched did not state the default for that setting. — [LM Studio Anthropic compat](https://lmstudio.ai/docs/developer/anthropic-compat); auth page: [LM Studio auth](https://lmstudio.ai/docs/developer/core/authentication)
- The native REST API is at `/api/v1` (for example `http://localhost:1234/api/v1/chat`, using a Bearer `$LM_API_TOKEN`). The OpenAI-compat layer also covers Responses, Embeddings, List Models and Structured Output. — [LM Studio developer](https://lmstudio.ai/docs/developer)
- `lms` CLI:
  - `lms daemon up` (headless daemon), `lms server start`, `lms server stop`, `lms get <model>`, `lms ls` (models on disk), `lms ps` (models loaded).
  - `lms load [--gpu=max|auto|0.0-1.0] [--context-length=1-N] [--identifier name]`, and `lms unload [--all]`.
  - `lms log stream` shows the raw prompt and tool format.
  - Sources: [LM Studio CLI](https://lmstudio.ai/docs/cli), [LM Studio developer](https://lmstudio.ai/docs/developer), [LM Studio tool use](https://lmstudio.ai/docs/developer/openai-compat/tools)

**llama.cpp `llama-server`**
- Defaults are `--host 127.0.0.1` and `--port 9931` (env `LLAMA_ARG_PORT`). The README says it "by default listens on `127.0.0.1:9931`". Port 8080 now appears only in the Docker examples. **This is a change from the historical default of 8080**, so KingAgent presets should probe both ports. — [llama.cpp server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)
- Endpoints and auth:
  - Covers OpenAI chat completions, responses, and embeddings routes; `/v1/rerank`; Anthropic `POST /v1/messages` and `POST /v1/messages/count_tokens`; and a Realtime-style conversation API.
  - `--api-key` accepts a comma-separated list (env `LLAMA_API_KEY`; there is also `--api-key-file`). The default is no key.
  - Source: [llama.cpp server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)
- Router (multi-model) mode exists via `--models-dir`, `--models-preset`, `--models-max` (default 4) and `--models-autoload` (default on). In this mode `/v1/models` is forwarded per loaded model. — [llama.cpp server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)

**vLLM** [UNVERIFIED this session]
- `vllm serve <model>` listens on port 8000 by default, so the base URL is `http://localhost:8000/v1`. `--api-key` (or the `VLLM_API_KEY` env var) is optional. Docs: [vLLM OpenAI server](https://docs.vllm.ai/en/latest/serving/openai_compatible_server.html)

**SGLang**
- [UNVERIFIED this session] The default port is 30000, so the base URL is `http://localhost:30000/v1`, and `--api-key` is optional. The parsed docs page used dynamic ports instead.
- The examples do confirm the base URL shape `http://localhost:{port}/v1`. — [SGLang tool parser](https://docs.sglang.io/advanced_features/tool_parser.html)

**Jan**
- The default is `127.0.0.1:1337`, so the base URL is `http://127.0.0.1:1337/v1`. The prefix is configurable and can be set to `/`.
- The API key is optional: "Leave the field empty to disable authentication". When set, it is sent as Bearer.
- CORS is on by default, and there is a "Trusted hosts" list.
- A model must be loaded before the server starts, and a model ID mismatch returns 404.
- Source: [Jan API server](https://docs.jan.ai/desktop/api-server)

**LocalAI** [UNVERIFIED this session; the docs pages redirected/moved and could not be parsed]
- Default port 8080, so the base URL is `http://localhost:8080/v1`. The `API_KEY` env var is optional. Docs: [LocalAI functions](https://localai.io/docs/features/openai-functions/)

**KoboldCpp**
- The default port is 5001 (`--port` changes it). It exposes OpenAI-compatible `/v1/completions` and `/v1/chat/completions`, plus Ollama-compatible APIs.
- `--password` makes it require an API key.
- The API reference is at `http://localhost:5001/api`.
- Source: [KoboldCpp wiki](https://github.com/LostRuins/koboldcpp/wiki)

**text-generation-webui (oobabooga)**
- Start it with `--api`. The default port is 5000 (`--api-port` changes it), so the base URL is `http://127.0.0.1:5000/v1`.
- `--api-key` is optional and sent as Bearer.
- Docs are served at `http://127.0.0.1:5000/docs`.
- Source: [TGW OpenAI API wiki](https://github.com/oobabooga/text-generation-webui/wiki/12-%E2%80%90-OpenAI-API)

**LiteLLM proxy**
- Logs "Proxy running on http://0.0.0.0:4000", so the default port is 4000.
- Clients use `http://0.0.0.0:4000` (OpenAI) or `http://localhost:4000` (Anthropic SDK); the examples pass a placeholder `api_key="anything"`.
- Virtual keys need `database_url` set in `general_settings`.
- A local backend is configured like this:
  ```yaml
  model_list:
    - model_name: vllm-model
      litellm_params:
        model: openai/<name>
        api_base: http://host:port/v1
  ```
  Then run `litellm --config`. There is also a CLI shortcut, `litellm --model ollama/<name>`.
- Source: [LiteLLM proxy quick start](https://docs.litellm.ai/docs/proxy/quick_start)

**Docker Model Runner (DMR)**
- Host TCP is `http://localhost:12434`, so the OpenAI base URL is `http://localhost:12434/engines/v1`. From containers use `http://model-runner.docker.internal` (Docker Desktop) or `http://172.17.0.1:12434` (Docker Engine). — [DMR API reference](https://docs.docker.com/ai/model-runner/api-reference/)
- Host TCP must be enabled, either in the Docker Desktop GUI or with `docker desktop enable model-runner --tcp <port>`. On Windows, also enable GPU-backed inference. — [DMR API reference](https://docs.docker.com/ai/model-runner/api-reference/)
- No API key is needed: DMR ignores the `Authorization` header. — [DMR API reference](https://docs.docker.com/ai/model-runner/api-reference/)
- It also serves:
  - Anthropic-compatible `POST /anthropic/v1/messages` and `/anthropic/v1/messages/count_tokens`. The page's examples call `/v1/messages` instead, which is inconsistent within the page.
  - Ollama-compatible `/api/tags`, `/api/show`, `/api/chat`, `/api/generate` and `/api/embeddings`.
  - Source: [DMR API reference](https://docs.docker.com/ai/model-runner/api-reference/)

### Inferences
- KingAgent should treat the API key as optional for every local preset and send a non-empty placeholder (for example `"local"`), because several OpenAI SDKs reject an empty key.
- Suggested preset table:

  | Server | Base URL |
  |---|---|
  | Ollama | `http://localhost:11434/v1` |
  | LM Studio | `http://localhost:1234/v1` |
  | llama-server | `http://127.0.0.1:9931/v1` (fall back to `:8080`) |
  | vLLM | `http://localhost:8000/v1` |
  | SGLang | `http://localhost:30000/v1` |
  | Jan | `http://127.0.0.1:1337/v1` |
  | LocalAI | `http://localhost:8080/v1` |
  | KoboldCpp | `http://localhost:5001/v1` |
  | text-generation-webui | `http://127.0.0.1:5000/v1` |
  | LiteLLM | `http://localhost:4000/v1` |
  | Docker Model Runner | `http://localhost:12434/engines/v1` |

- LiteLLM and LocalAI both use or default near 8080 or 4000, and old llama-server builds use 8080. Port collisions between LocalAI and older llama-server are likely, so detection should check the response shape, not just the port.

### Gaps
- Exact LM Studio default for "Require Authentication" (I believe it is off by default; unverified).
- The vLLM, SGLang and LocalAI ports and key flags could not be re-fetched this session.
- Which llama.cpp release changed the default port to 9931 is not documented in the README.

## Q2. Tool/function calling support and requirements

### Takeaway
All listed servers can return OpenAI-style `tool_calls`. Reliability depends on the server having a native parser for the model's chat template. vLLM needs explicit flags; llama-server now enables `--jinja` by default. `tool_choice` is ignored or unsupported on Ollama, so KingAgent must not depend on `tool_choice: "required"` there.

### Cited Findings
- **Ollama**
  - OpenAI `/v1/chat/completions` supports `tools`, but `tool_choice` is not supported. `/v1/responses` supports function calling.
  - Streaming works, and usage is reported via `stream_options.include_usage`.
  - Source: [Ollama OpenAI compat](https://docs.ollama.com/api/openai-compatibility)
- **LM Studio**
  - "Native" tool support applies when the model's template plus LM Studio's parser support it; those models show a hammer badge. Otherwise LM Studio uses a "Default" fallback: it injects a system prompt, and `tool` messages are converted to `user` role. "Results will vary".
  - Native support is listed for Qwen2.5-Instruct, Llama 3.1/3.2 and Ministral-8B (the list is "subject to change").
  - If parsing fails, the tool call text lands in `message.content` instead of `tool_calls`.
  - When streaming, the function name comes in an early chunk and arguments arrive in fragments keyed by `index`.
  - `tool_choice` is not mentioned.
  - Source: [LM Studio tool use](https://lmstudio.ai/docs/developer/openai-compat/tools)
- **llama-server**
  - `--jinja` is now "default: enabled". OpenAI-style tool calling "is supported with the `--jinja` flag (and may require a `--chat-template-file` override...; worst case, `--chat-template chatml` may also work)".
  - Anthropic `/v1/messages` `tools` "requires `--jinja`".
  - `--skip-chat-parsing` forces raw content output, so tool calls are not parsed.
  - `parallel_tool_calls` is opt-in per request and works only on some templates.
  - Source: [llama.cpp server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)
- **llama.cpp format handlers**
  - Native formats: Llama 3.x, Functionary, Hermes 2/3, Qwen 2.5 / Qwen 2.5 Coder, Mistral Nemo, Firefunction, Command R7B, DeepSeek R1 ("WIP"), and GPT-OSS (Harmony).
  - Unrecognized templates fall back to "Generic" (the log shows `Chat format: Generic`), which "may consume more tokens and be less efficient".
  - Parallel calls are disabled by default.
  - Source: [llama.cpp function-calling.md](https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md)
- **vLLM flags and parsers**
  - `--enable-auto-tool-choice` is mandatory for auto tool calling, together with `--tool-call-parser <name>`.
  - Parser names:

    | Model | Parser |
    |---|---|
    | Qwen3-Coder (`Qwen/Qwen3-Coder-30B-A3B-Instruct`, `-480B-A35B-Instruct`) | `qwen3_xml` |
    | gpt-oss-20b/120b | `openai` |
    | Mistral / Devstral-family official format | `mistral` |
    | GLM-4.5/4.6 | `glm45` |
    | GLM-4.7 | `glm47` |
    | Kimi-K2 | `kimi_k2` |
    | Qwen2.5 | `hermes` |
    | Llama 3.1/3.2 | `llama3_json` |
    | Llama 4 | `llama4_pythonic` |
    | DeepSeek V3 / V3.1 | `deepseek_v3` / `deepseek_v31` |
    | Qwen4 | `qwen4`, paired with `--reasoning-parser qwen4` |

  - Source: [vLLM tool calling](https://docs.vllm.ai/en/latest/features/tool_calling.html) (also verified against the raw docs/features/tool_calling.md on GitHub main)
- **vLLM tool_choice and caveats**
  - `tool_choice`: `auto`, `required` (vllm>=0.8.3, and needs a parser, otherwise HTTP 400), `none`, and named function (needs a parser).
  - Under `auto`, unless a tool sets `strict: true`, arguments may be malformed and markup can leak.
  - Llama 3 does not support parallel tool calls.
  - With the Mistral official format, `required`/named choice may not produce a call (`finish_reason="length"`).
  - Source: [vLLM tool calling](https://docs.vllm.ai/en/latest/features/tool_calling.html)
- **SGLang**
  - Uses `--tool-call-parser`. Names include `qwen3_coder` (Qwen3-Coder only), `qwen` (other Qwen models), `gpt-oss`, `mistral`, `kimi_k2`, `glm`, `llama3`, `pythonic`, `deepseekv3`, `deepseekv31` and `deepseekv32`.
  - `tool_choice` `required` and named function are fully supported with the default xgrammar backend, but may not be with others such as outlines.
  - Streaming delivers argument fragments indexed per call, so wait for `finish_reason` before using them.
  - Source: [SGLang tool parser](https://docs.sglang.io/advanced_features/tool_parser.html)
- **Jan**: tool calls from the chat completions endpoint are returned to the client by default. "Execute Tools on Server" (its MCP tools) is disabled by default. — [Jan API server](https://docs.jan.ai/desktop/api-server)
- **KoboldCpp**: it has a built-in "universal tool calling". The `--jinjatools` flag replaces this with the model's Jinja template tool handling. — [KoboldCpp wiki](https://github.com/LostRuins/koboldcpp/wiki)
- **text-generation-webui**: `tools` are supported on `/v1/chat/completions` and return `finish_reason: "tool_calls"`. This requires a tool-capable model such as Qwen, Mistral or GPT-OSS. — [TGW OpenAI API wiki](https://github.com/oobabooga/text-generation-webui/wiki/12-%E2%80%90-OpenAI-API)
- **Docker Model Runner**: tool calling is "supported with llama.cpp for compatible models". — [DMR API reference](https://docs.docker.com/ai/model-runner/api-reference/)
- **LocalAI** [UNVERIFIED this session]: supports OpenAI functions via grammar-constrained output on the llama.cpp backend, with per-model function templates in YAML. — [LocalAI functions](https://localai.io/docs/features/openai-functions/)
- **LiteLLM**: the quick-start page does not cover tool calling. It is a pass-through, so support equals the backend's. For Ollama, the commonly recommended prefix is `ollama_chat/` (unverified this session). — [LiteLLM proxy quick start](https://docs.litellm.ai/docs/proxy/quick_start)

### Inferences
- KingAgent's stream parser must handle three cases:
  - (a) Accumulate tool-call argument fragments by `index`.
  - (b) Handle a tool call that arrives as plain text in `content` when the server's parser fails (LM Studio fallback, the vLLM `auto` leak). Consider a text-based fallback extractor for Hermes `<tool_call>` and Qwen XML formats.
  - (c) Treat `tool_choice` as best-effort.
- For vLLM, KingAgent's docs should show the exact launch line, for example `vllm serve Qwen/Qwen3-Coder-30B-A3B-Instruct --enable-auto-tool-choice --tool-call-parser qwen3_xml`.
- **Parser names differ between vLLM and SGLang** for the same model (`qwen3_xml` vs `qwen3_coder`, `openai` vs `gpt-oss`).

### Gaps
- A Devstral-specific vLLM parser is not listed; Devstral likely uses `mistral`, which is unconfirmed.
- LocalAI's current tool-call mechanics and LiteLLM tool passthrough caveats were not fetched.
- KoboldCpp's tool-calling reliability with streaming is undocumented in what I read.

## Q3. Model-list endpoint and health/running detection

### Takeaway
`GET {base}/models` (OpenAI style) works on all servers and is the safest universal probe. Some servers add a dedicated health route that is better for "loading vs ready" status.

### Cited Findings
- **Ollama**: `GET /v1/models` and `/v1/models/{model}`. Cloud identifiers are listed at `https://ollama.com/api/tags`. — [Ollama OpenAI compat](https://docs.ollama.com/api/openai-compatibility)
- **llama-server**
  - `GET /health` (also `/v1/health`) is public with no API-key check. It returns 503 `{"error":{"code":503,"message":"Loading model",...}}` while loading and 200 `{"status":"ok"}` when ready.
  - `GET /v1/models` includes capability info such as `multimodal`.
  - Source: [llama.cpp server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)
- **LM Studio**: an OpenAI "List Models" endpoint plus the REST "List your models" endpoint under `/api/v1`. — [LM Studio developer](https://lmstudio.ai/docs/developer), [REST list](https://lmstudio.ai/docs/developer/rest/list)
- **Docker Model Runner**: `GET /engines/v1/models` (OpenAI) and `GET /api/tags` (Ollama style). — [DMR API reference](https://docs.docker.com/ai/model-runner/api-reference/)
- **text-generation-webui**: `/v1/models` lists the loaded model first. There are also `/v1/internal/model/list` and `/v1/internal/model/load`. — [TGW OpenAI API wiki](https://github.com/oobabooga/text-generation-webui/wiki/12-%E2%80%90-OpenAI-API)
- **KoboldCpp**: `/api/extra/version` returns version info (useful to fingerprint KoboldCpp) and `/api/v1/model` returns the loaded model. No dedicated health route was found. — [KoboldCpp wiki](https://github.com/LostRuins/koboldcpp/wiki)
- **LiteLLM**: the quick start lists `GET /models`. — [LiteLLM proxy quick start](https://docs.litellm.ai/docs/proxy/quick_start)
- **Unverified this session**:
  - vLLM `GET /health` and `/v1/models`. — [vLLM server docs](https://docs.vllm.ai/en/latest/serving/openai_compatible_server.html)
  - LiteLLM `/health/liveliness` and `/health/readiness` (and `/health`, which calls the backends).
  - LocalAI `/readyz` and `/healthz`.
  - SGLang `/health` and `/v1/models`.
  - Ollama native `GET /` returns "Ollama is running", `/api/tags` lists models, `/api/version` gives the version, and `/api/show` gives model capabilities.

### Inferences
- Detection algorithm:
  1. `GET {base}/models` with a short timeout. Success plus a `data[]` array means the server is up.
  2. Then fingerprint the server: `/api/version` means Ollama, `/api/extra/version` means KoboldCpp, `/health` returning 503 means llama-server is still loading, and the `:12434/engines` path means DMR.
- Use Ollama `/api/show` (capabilities include `tools`, and thinking values are exposed per the Anthropic-compat doc) to gate tool use per model. — [Ollama Anthropic compat](https://docs.ollama.com/api/anthropic-compatibility)

### Gaps
- The exact `/api/show` capabilities field format was not fetched.
- The vLLM, SGLang, LocalAI and LiteLLM health routes need re-verification.

## Q4. Context-length defaults that break agents, and how to raise them

### Takeaway
Ollama's VRAM-based default (4k on GPUs under 24 GiB) silently truncates agent system prompts and tool schemas. This is the single most common local-agent failure. llama-server now defaults to the model's trained context. Other servers depend on load-time settings.

### Cited Findings
- **Ollama default and fix**
  - Default context by VRAM: under 24 GiB gives **4k**, 24–48 GiB gives 32k, and 48 GiB or more gives 256k. Cloud models default to their maximum.
  - Ollama recommends **at least 64,000 tokens** "for tasks like web search, agents, and coding tools".
  - Raise it with the app's context slider or `OLLAMA_CONTEXT_LENGTH=64000 ollama serve`.
  - Verify with `ollama ps`: the CONTEXT column shows the length, and the PROCESSOR column should read `100% GPU`.
  - Source: [Ollama context length](https://docs.ollama.com/context-length)
- **Ollama via the OpenAI API**: "The OpenAI API does not have a way of setting the context size". The workaround is a Modelfile with `FROM <model>` and `PARAMETER num_ctx <n>`, then `ollama create mymodel`. — [Ollama OpenAI compat](https://docs.ollama.com/api/openai-compatibility)
- **Ollama native API** [UNVERIFIED this session]: `/api/chat` accepts `options.num_ctx` per request.
- **llama-server**
  - `-c, --ctx-size` defaults to 0, meaning "loaded from model". The 4096 figure is only the `--fit-ctx` minimum.
  - The context is shared across parallel slots: `-np` defaults to -1 (auto), and unified KV is on by default with auto slots. `--kv-unified-per-slot N` caps context per slot.
  - Source: [llama.cpp server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)
- **LM Studio**: set at load time with `lms load <model> --context-length=N` (or in the GUI). — [LM Studio CLI](https://lmstudio.ai/docs/cli)
- **KoboldCpp**: `--contextsize` sets it, and the default is not stated on the page. — [KoboldCpp wiki](https://github.com/LostRuins/koboldcpp/wiki)
- **text-generation-webui**: set via `ctx_size` at model load (the example uses 32768). — [TGW OpenAI API wiki](https://github.com/oobabooga/text-generation-webui/wiki/12-%E2%80%90-OpenAI-API)
- **Docker Model Runner**: context size is set on the "Configuration options" page, not the API reference. [UNVERIFIED] The command is `docker model configure --context-size <n> <model>`. — [DMR API reference](https://docs.docker.com/ai/model-runner/api-reference/)
- **vLLM** [UNVERIFIED]: `--max-model-len` defaults to the model config maximum, and the server fails at startup if the KV cache cannot fit.

### Inferences
- KingAgent should do three things:
  - For Ollama, prefer the native `/api/chat` with `options.num_ctx`. Otherwise detect the loaded context with `ollama ps` (or `/api/ps`) and warn when it is under 64k.
  - Show a one-click hint: "set `OLLAMA_CONTEXT_LENGTH=65536`" (on Windows: `setx OLLAMA_CONTEXT_LENGTH 65536`, then restart the Ollama app).
  - Size its system prompt and tool list to fit 32k for small local models.
- With llama-server, a model with a trained context of 256k may try to allocate a huge KV cache. Users with small GPUs should pass `-c 65536`.

### Gaps
- Default context for Jan, LocalAI, KoboldCpp and DMR is not confirmed.
- Whether Ollama's `/v1` honours an `options` extension body field is not documented.

## Q5. Recommended local coding models with tool support (tags and hardware)

### Takeaway
As of December 2026 the mainstream tool-capable local coding picks are below. All are tagged "tools" in Ollama's library:

| Model | Size | Context | Fits on |
|---|---|---|---|
| `gpt-oss:20b` | about 14 GB | 128K | 16 GB machines |
| `qwen3-coder:30b` | about 19 GB, 30B MoE with about 3B active | 256K | 24 GB VRAM, or CPU+RAM offload |
| `devstral-small-2:24b` | about 15 GB | 256K–384K | 24 GB GPUs |
| `glm-4.7-flash` | 19 GB smallest tag | 198K | — |
| `qwen3-coder-next` | 52 GB or more | 256K | — |

Larger models (`gpt-oss:120b` at about 65 GB, `qwen3-coder:480b`) are realistic only through `-cloud` tags.

### Cited Findings
- **qwen3-coder**: tags `qwen3-coder:30b`, `:480b`, `:480b-cloud` and `:latest`. Sizes are 19 GB (30b) and about 250–290 GB (480b); 256K context window. — [ollama.com/library/qwen3-coder](https://ollama.com/library/qwen3-coder)
- **gpt-oss**: tags `gpt-oss:20b`, `:120b`, `:20b-cloud` and `:120b-cloud`. Sizes are 14 GB (20b) and 65 GB (120b), with 16 GB/80 GB also listed; 128K context. — [ollama.com/library/gpt-oss](https://ollama.com/library/gpt-oss)
- **devstral-small-2**: tags `devstral-small-2:24b` and `:24b-cloud`, 15 GB, 256K/384K context window. — [ollama.com/library/devstral-small-2](https://ollama.com/library/devstral-small-2)
- **qwen3-coder-next**: 52 GB / 85 GB variants, 256K context. — [ollama.com/library/qwen3-coder-next](https://ollama.com/library/qwen3-coder-next)
- **glm-4.7-flash**: 19 GB / 32 GB / 60 GB variants, 198K context. — [ollama.com/library/glm-4.7-flash](https://ollama.com/library/glm-4.7-flash)
- **Hardware guidance (third-party, lower reliability)**: qwen3-coder 30B needs at least 24 GB VRAM to run smoothly, and gpt-oss:20b runs in 16 GB RAM at MXFP4. These come from SEO-style guides — [morphllm best Ollama models](https://www.morphllm.com/best-ollama-models). Ollama's own [tools catalog](https://ollama.com/search?c=tools) lists tool-capable models.
- **Examples in official docs**:
  - Ollama's Anthropic-compat page uses `qwen3-coder` as the local example and `gemma4` as the cloud example. — [Ollama Anthropic compat](https://docs.ollama.com/api/anthropic-compatibility)
  - LM Studio's Claude Code example uses `openai/gpt-oss-20b`. — [LM Studio Anthropic compat](https://lmstudio.ai/docs/developer/anthropic-compat)
- **vLLM HF IDs**: `Qwen/Qwen3-Coder-30B-A3B-Instruct`, `openai/gpt-oss-20b`, and new `Qwen/Qwen4-35B-A3B` (with `-FP8`). — [vLLM tool calling](https://docs.vllm.ai/en/latest/features/tool_calling.html)

### Inferences
- A sensible default ladder for KingAgent:

  | Hardware | Model |
  |---|---|
  | 16 GB | `gpt-oss:20b` |
  | 24 GB | `qwen3-coder:30b` or `devstral-small-2:24b` |
  | 48 GB+ | `qwen3-coder-next` or `glm-4.7-flash` larger tags |
  | No GPU | `*-cloud` tags via a signed-in Ollama |

- The full context of these models costs far more memory than the file size, so pair them with 64k context, not their maximum.
- Qwen4-35B-A3B appears in vLLM docs. It may be a newer strong option, but its Ollama tag was not verified.

### Gaps
- No authoritative SWE-bench or tool-call-accuracy comparison was fetched.
- No Ollama tag was verified for Qwen4.
- Per-model VRAM at 64k context was not measured in any primary source.

## Q6. Windows availability

### Takeaway
Native Windows options: Ollama, LM Studio, Jan, llama.cpp (prebuilt binaries), KoboldCpp (`koboldcpp.exe`), text-generation-webui, LiteLLM (Python), and Docker Model Runner (Docker Desktop). vLLM and SGLang are effectively Linux/WSL2-only.

### Cited Findings
- **KoboldCpp**: a prebuilt `koboldcpp.exe` is "the easiest option for Windows". — [KoboldCpp wiki](https://github.com/LostRuins/koboldcpp/wiki)
- **Docker Model Runner on Windows**: requires enabling GPU-backed inference in Docker Desktop to use host TCP. The Diffusers engine is Linux-only and NVIDIA-only. — [DMR API reference](https://docs.docker.com/ai/model-runner/api-reference/)
- **Jan**: the API server page discusses only macOS requirements; Windows is not mentioned there. — [Jan API server](https://docs.jan.ai/desktop/api-server)
- **Unverified this session**:
  - Ollama and LM Studio ship native Windows installers ([Ollama](https://docs.ollama.com), [LM Studio](https://lmstudio.ai)).
  - llama.cpp publishes Windows CUDA, Vulkan and CPU release zips.
  - vLLM has no official native Windows support (use WSL2 or Docker) ([vLLM install](https://docs.vllm.ai/en/latest/getting_started/installation/)), and the same holds for SGLang.
  - LocalAI on Windows runs via Docker or WSL.
  - text-generation-webui offers Windows portable builds.

### Inferences
- For a Windows-first Electron app, prioritize Ollama, LM Studio and llama-server in the onboarding UI. Treat vLLM and SGLang as "remote/self-hosted server" presets, for example a Linux box on the LAN or WSL2 reached via localhost forwarding.

### Gaps
- Windows support pages for Jan, LocalAI, vLLM and SGLang were not fetched in this session.
