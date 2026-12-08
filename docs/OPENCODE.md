# OpenCode Zen and OpenCode Go in KingAgent

KingAgent has two **API providers** for OpenCode's hosted model gateways:

| Provider | Kind | What it is | Billing |
|---|---|---|---|
| **OpenCode Zen (pay-as-you-go)** | `opencode-zen` | OpenCode's curated model gateway | Prepaid balance, per token |
| **OpenCode Go (subscription)** | `opencode-go` | Subscription access to a set of open models | $10 or $40 a month (Teams $20 per member), with 5-hour, weekly and monthly usage limits |

These are **not** the existing **OpenCode (ACP agent)** provider (`opencode-acp`). That provider runs the local `opencode acp` CLI as an agent. Zen and Go are HTTP APIs that KingAgent calls directly, using KingAgent's own agent loop, tools and approvals. All three providers can be configured side by side.

Sources (read 2026-12-07): <https://opencode.ai/docs/zen/>, <https://opencode.ai/docs/go/>, and the public catalogs at `https://opencode.ai/inference/v1/models` (Zen) and `https://opencode.ai/inference/go/v1/models` (Go).

## Setup

1. Settings → Providers → Add → *Gateways* → **OpenCode Zen** or **OpenCode Go**.
2. Create an API key: <https://opencode.ai/console> (Zen) or <https://opencode.ai/console/go> (Go). Paste it into *API key* and **Save**. The key is encrypted with Windows DPAPI and never reaches the renderer.
3. Click **Test connection**. This uses no tokens:
   - **Zen:** an authenticated read of the catalog.
   - **Go:** first `GET /inference/go/v1/usage`, which checks the subscription and shows the 5-hour, weekly and monthly meters, then the catalog.
4. Pick a model in the **Model** list. The list is read from OpenCode's public catalog when the editor opens. Use **Test selected model** (at most 16 output tokens) and **Test tool support** if you want to check before chatting.

There is no base-URL field. The endpoint is fixed, and each model is called over the API its catalog entry names.

## How a request is routed

Every catalog row is self-describing. It carries `api.<wire>.base_url` and `recommended_api`. KingAgent picks the recommended wire if it supports it, otherwise the first one it supports:

| Wire | Zen root | Go root | KingAgent transport |
|---|---|---|---|
| `chat-completions` | `https://opencode.ai/inference/openai/v1` | `https://opencode.ai/inference/go/openai/v1` | OpenAI-compatible SSE |
| `responses` | same as above | same as above | OpenAI Responses API |
| `messages` | `https://opencode.ai/inference/anthropic/v1` | `https://opencode.ai/inference/go/anthropic/v1` | Anthropic SDK (bearer auth) |

Models served only over `generate-content` / `interactions` (Google), `systemone`, embeddings, images, video, live audio or transcription are **listed but marked "Not usable here"**, together with the reason. Decision, embedding and image models are not chat models.

**Guards:**

- **Fixed origin.** A base URL from the catalog is used only if it is `https://opencode.ai` and sits under the service's own path (`/inference/…` for Zen but not `/inference/go`; `/inference/go/…` for Go). It must have no credentials, query, fragment or `..`. Any other row becomes unusable, and the key is not sent. Saved settings cannot override the endpoint: migration strips any `baseUrl`, `wire` or `extraBody`.
- **Go requests** carry the `x-opencode-session` header that Go requires: `kingagent-<conversation id>`, stable for each conversation. They also carry a `KingAgent/<version>` User-Agent.
- **Wire changes.** Switching a conversation to a model on another wire keeps the visible history, but the new wire starts fresh, and KingAgent shows a notice.
- **Output cap.** `max_tokens` is capped at the model's catalog `limit.output`.
- **No tools, no run.** A model whose catalog says it has no tools is refused before any request is sent, because KingAgent's agent needs tools.

## Pricing, and what "free" means here

Pricing comes only from the catalog's `cost.text.{input,output}.price` (USD per 1M tokens):

| Catalog cost | KingAgent class | Why |
|---|---|---|
| `> 0` | **Paid** (Go: drawn from your subscription allowance) | price reported by OpenCode |
| `0` | **Trial / promo**, "free for a limited time" | OpenCode documents its free models as free for a limited time |
| missing | **Unknown** | no evidence |

No OpenCode model is ever classed **Free**, so **Find free models** shows none for OpenCode. Model names such as `…-free` are ignored. OpenCode's documentation also says Zen's free models are meant for the OpenCode client, and that other apps should use paid models or Go. Zen trial chat models therefore carry a **restricted** chip and a one-time warning in the conversation: OpenCode may refuse those requests from KingAgent.

## Limitations

- **No live keyed validation.** No OpenCode key was available for Gate 4J. Completions over each wire are covered by offline tests only. The public catalogs and the invalid-key rejection were validated live (see `docs/archive/GATE4J_FINAL_REPORT.md`).
- **Not on the validated-client list.** OpenCode documents validated clients for Go, and KingAgent is not one of them. Go usage from KingAgent may be limited or refused by OpenCode.
- **Catalog drift.** The catalog changes often. Refresh the list if a model disappears. A saved model that is no longer listed is reported as *model not found*, not silently replaced.
- **Google-only models** (Gemini over `generate-content`) cannot be used. KingAgent has no Gemini transport.
