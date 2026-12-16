# Phase 5.2 — Vision Provider Integration (Gate C)

## Architecture (unchanged, verified)

Vision is one side request to **the session's own configured provider** (`AgentManager.visionFor` → `analyzeScreenshot`), built with the existing `createProviderSession`, the same factory used for every conversation and title request. There is no new provider and no hard-coded or paid model. It works with any configured provider whose model accepts images: Anthropic, OpenAI-compatible (including Ollama and LM Studio), OpenAI Responses, OpenCode and FreeLLMAPI. A delegated agent uses the model that the ModelRouter assigned to it.

## 5.2 changes

| Area | Change |
| --- | --- |
| Error classification (`vision.ts`) | `vision_unavailable` covers these cases: no provider or model; a CLI/ACP agent that cannot take side requests; a session without image input; **an HTTP 400/422 response whose text names image/vision/multimodal**. The other errors are `vision_timeout`, `vision_cancelled` (Stop), `vision_provider_error` and `vision_invalid` (the reply is not the observation JSON). `vision_provider_error` messages are redacted with `redactSecrets` and cut to 300 characters; rate limits and outages stay in this class even when their text mentions vision. `timeoutMs` can be injected (default 60 s). A partial reply after an abort is never parsed. |
| Validation (existing, kept) | `parseObservation` accepts JSON only, checks it against a zod shape, caps strings, clamps confidences to 0–1, drops unknown fields and removes `<think>`. The result reaches the model inside an untrusted-content wrapper. |
| Vision state (`shared/computer.ts`, `service.ts`) | The snapshot carries `vision = { state, detail }`, where `state` is one of `not_requested`, `running`, `completed`, `unavailable` or `failed`. Observations are stored **only** when the state is `completed`; every other state clears them. A new capture from the panel resets the state to `not_requested`. Global Stop during analysis sets `failed (vision_cancelled)`. |
| Late results (`computerTools.ts`) | A result that arrives after Stop or reset, or for an older screenshot, is dropped and the tool call is denied. |
| UI (`computer.tsx`, i18n en/de/ar) | A "Vision: …" status line shows the state and its detail. Observations are rendered only when the state is `completed`. |

**No false success:** when vision fails, the tool text says "Vision failed (no observations were produced): <code>" and the panel shows Failed or Unavailable. The only way to reach `completed` is a validated model reply.

## Tests (`tests/phase52Computer.test.ts`, real provider stack against a local OpenAI-compatible HTTP server)

| Case | Result |
| --- | --- |
| Successful analysis: the request carries `data:image/png;base64,…` and the observation is validated | pass |
| Missing provider, no model, or CLI provider: `vision_unavailable`, no request sent | pass |
| Unsupported model (HTTP 400 "does not support image input"): `vision_unavailable` | pass |
| Rate limit (HTTP 429) whose text mentions vision/image: `vision_provider_error` | pass |
| Invalid response (prose): `vision_invalid` | pass |
| Timeout (server never answers, 300 ms budget): `vision_timeout` | pass |
| Provider error (HTTP 500): `vision_provider_error`, API key not in the message | pass |
| Stop during the request: `vision_cancelled` | pass |
| Tool and panel: failed/unavailable states; Stop while running shows failed; a late result after Stop is dropped; a new capture clears stale observations; the UI never shows observations unless the state is completed (en/de/ar) | pass |

## Live evidence and its limit

Gate D ran vision **inside the packaged app**. The real screenshot of the Notepad window went through `AgentManager.visionFor` → `createProviderSession` (OpenAI-compatible wire) to a local scripted server, which received the PNG and answered. See `PHASE_5_2_WINDOWS_E2E_VALIDATION.md`.

**Not verified: image understanding by a real vision model.** This machine has no vision model installed: Ollama holds only `qwen2.5:1.5b`, which is text-only, and no paid provider key was used. A real model goes through the same code path, so what remains unverified is the model's answers, not the wiring. To verify it, configure any image-capable model (for example `ollama pull qwen2.5vl:3b`, free and local) and run `computer_observe screenshot analyze=true`.
