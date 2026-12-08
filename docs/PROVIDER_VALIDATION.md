# KingAgent — AI Provider Validation (Gate 4G, Phase 3)

Date: 2026-12-06 · Machine: Windows 11 x64 (build machine) · Code: `85bb2b9` + Gate 4G working tree.

Status words: **PASS** · **FAIL** · **BLOCKED** (environment prevents the test) · **NOT TESTED** (no credentials).
No API key was printed, logged or written to a file. Environment variables `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `OPENROUTER_API_KEY`: **not set** on this machine.

## 1. How the live checks run

`tests/providers.live.test.ts` (new, opt-in; skipped unless `KINGAGENT_LIVE_KIND` is set) drives KingAgent's real provider classes through `createProviderSession` against a real endpoint. Credentials come only from environment variables.

- **API providers** (`anthropic`, `openai-compatible`, `responses`), 3 tests:
  1. streamed text, a tool call whose arguments are parsed (`vault` = 7), the tool result fed back, a multi-turn answer that uses it, token usage reported, then the history serialized → restored into a **new** session → the model recalls the earlier tool result (context + session restoration);
  2. cancellation: abort after 1.5 s must end the turn within 15 s;
  3. error handling: an unknown model id must raise an error.
- **Agents that run their own tools** (`claude-cli`, `acp-agent`), 1 test: an answer, then a second turn in the same session that must recall a code word.

## 2. Results

| Provider | Authentication | Streaming | Tool calling | Multi-turn / restore | Cancel / errors | Status | Evidence |
|---|---|---|---|---|---|---|---|
| Ollama (OpenAI-compatible, local, `qwen2.5:1.5b`) | n/a (local) | PASS | PASS (args parsed) | PASS | PASS / PASS | **PASS** | live test, 3/3 passed, 97.8 s (4G) |
| Google Gemini (AI Studio, OpenAI-compatible) | PASS | PASS | PASS (after the thought-signature fix) | PASS (in-app session restore) | NOT TESTED | **PASS** (Gate 4F, build B2) — not re-run in 4G | `WINDOWS_RELEASE_REPORT.md` §5. Re-run needs the key re-entered (data folder moved to `%APPDATA%\KingAgent-Alking`). |
| Claude Code CLI (`claude-haiku-5-5`) | PASS (signed-in CLI) | PASS | n/a (runs its own tools) | PASS (`--resume`) | NOT TESTED | **PASS** | live agent test passed (4G). First attempt hit the 180 s test timeout; the CLI alone took 20–30 s per turn under low free memory; passed with `KINGAGENT_LIVE_TIMEOUT_MS=480000`. |
| ACP agent (opencode 2.2.6, `opencode acp`) | — | — | — | — | — | **BLOCKED** | ACP `initialize` succeeded; `session/new` failed: "Internal service failure … Run `opencode auth login`" — opencode has no signed-in provider here. KingAgent reported the clear error (PASS for error handling). |
| Anthropic API | — | — | — | — | — | **NOT TESTED** | no API key |
| OpenAI (Chat Completions / Responses) | — | — | — | — | — | **NOT TESTED** | no API key |
| Other OpenAI-compatible clouds (OpenRouter, DeepSeek, Kimi, …) | — | — | — | — | — | **NOT TESTED** | no API keys |
| Gemini / Copilot / Codex ACP agents | — | — | — | — | — | **NOT TESTED** | CLIs not installed / not signed in |

Automated (scripted-server) coverage of the same paths remains in `providers.test.ts` and `agent.e2e.test.ts` (part of the default suite); those prove protocol handling, not a real model.

## 3. Provider-specific metadata preservation (code review + tests)

| Provider path | Metadata that must survive between turns | Implementation | Verified |
|---|---|---|---|
| OpenAI-compatible Chat Completions | Gemini `tool_calls[].extra_content.google.thought_signature` | kept from the stream and sent back unchanged (`ChunkAccumulator`, fix `75b0db8`) | unit test (`core.test.ts`) + real Gemini task (4F) |
| Anthropic Messages | thinking blocks with `signature`, redacted thinking, tool_use ids | the full assistant `content` array is stored and replayed (`anthropic.ts`); history is not trimmed while adaptive thinking is on | code review only (no key) |
| OpenAI Responses | reasoning items with `encrypted_content` (stateless, `store: false`) | reasoning items replayed with encrypted content; server-side item ids dropped (`outputToInput`) | scripted test; no live key |
| OpenAI-compatible Chat Completions | `reasoning_content` on assistant messages (DeepSeek / Kimi thinking models) | **not** sent back — streamed to the UI only | **Risk, NOT TESTED**: some thinking models may require it during tool-call loops. No change made without a live endpoint to verify against. |
| Claude Code CLI | CLI session id | stored and passed with `--resume` | live test (4G) |
| ACP | ACP session id / agent process | kept per session | scripted test; live BLOCKED |

## 4. Findings

| # | Finding | Severity | Status |
|---|---|---|---|
| P1 | Gemini thought signatures dropped (HTTP 400 on the second turn) | High | Fixed in Gate 4F, regression test |
| P2 | `reasoning_content` not replayed for OpenAI-compatible thinking models | Medium (provider-specific) | Open — needs a live DeepSeek/Kimi key to verify before changing |
| P3 | Claude Code CLI turns take 20–30 s each on this machine; long tasks feel slow | Low | Documented |
| P4 | Only Ollama, Gemini and the Claude Code CLI are verified against real models | — | Documented; run `providers.live.test.ts` with a key to extend |

## 5. Files changed in Phase 3

- `apps/kingagent/tests/providers.live.test.ts` (new, opt-in, 4 tests)
- `docs/PROVIDER_VALIDATION.md` (new)

Default run at the end of Phase 3: **100 tests total — 93 passed, 0 failed, 7 skipped** (current totals: `TEST_RESULTS.md`) (3 opt-in REA runtime + 4 opt-in live provider). `npm run typecheck`: exit 0.

## 6. Gate 4J update (2026-12-07)

The provider capability matrix, the unified connection / model / tool tests, and the OpenCode Zen and Go providers are described in `docs/archive/GATE4J_FINAL_REPORT.md`, `docs/MODEL_DISCOVERY.md` and `docs/OPENCODE.md`. Live tests with real keys were not run for any provider (no credentials). Credential-free live checks (OpenCode public catalogs, OpenCode and FreeLLMAPI invalid-key rejection) passed.
