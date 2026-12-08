# Gate 4I — Native FreeLLMAPI Provider: Final Report

**Branch:** `gate-4i-freellmapi`. *Correction (Gate 4I.1):* this branch was later merged into `main` and released as the v0.2.0 pre-release (commit `b8f7aa0`). The statement originally written here, "Not merged, and no release was published", was true when this report was written and became outdated. Follow-up work is in `docs/archive/GATE4I1_FINAL_REPORT.md`.

> **Correction (Gate 4J, 2026-12-07).** Finding S3 below ("redirects could carry the key") was fixed for **FreeLLMAPI requests only**. The other API providers (OpenAI-compatible chat, Responses API, the Anthropic SDK, and model listing) still followed redirects. Node's `fetch` drops `Authorization` on a cross-origin redirect but keeps `x-api-key` and `api-key`. A Gate 4J probe confirmed that both headers reached a second server, so keys sent with those auth styles could leak through a redirect. Gate 4J fixed this for every provider; see `docs/archive/GATE4J_FINAL_REPORT.md`. The same applies to the key-release rule: only FreeLLMAPI released the stored key exclusively to the saved base URL. The generic model listing sent the stored key to an unsaved draft URL until Gate 4J.
**User guide:** [FREELLMAPI.md](../FREELLMAPI.md)

## Verification

The last run was on a clean `npm ci` install, in `apps/kingagent`.

| Check | Result |
|---|---|
| `npm ci` | OK. 475 packages added. 15 audit advisories exist; all predate this gate, and no dependency was added or changed. |
| `npm run typecheck` | OK |
| `npm test` | 197 passed and 8 skipped. The skipped tests are live tests that only run when opted in. Before this gate: 98 passed and 8 skipped. |
| `npm run build` | OK |

**Not verified:** the UI was not checked visually, and nothing was run against a live FreeLLMAPI server. Every HTTP test uses mocked `node:http` servers that mirror FreeLLMAPI v0.16.67, as read from its source and docs.

## Features delivered

| Area | Implementation |
|---|---|
| Provider identity | A new kind, `freellmapi`, with its own preset, its own category ("gateway") and its own session class, `FreeLlmApiSession`. Sessions are stored under `native.kind = "freellmapi"`. |
| Configuration | URL validation and normalization, two suggested URLs (no port is assumed), an encrypted key with Show/Hide, a timeout (1–120 s), auto-refresh, Enabled, Disconnect, Delete configuration. The selected model is remembered. |
| Discovery | `GET /v1/models` (all) and `?available=true`. `execution_status` is mapped to ready / needsKey / exhausted / unknown. Router entries are told apart from models. `supported_parameters` gives tool support. |
| Selector | Search, five filters, Show Free / Show All, status, tools and pricing chips, and a Routing mode section. |
| Free classification | Free / free-tier / trial / paid / unknown, taken only from pricing the gateway reports. Never from names. Everything is Unknown on v0.16.x. |
| Test connection | One GET of `/models`, no completion. Ten distinct outcomes, each with counts and notes. |
| Execution | Streaming, tools, history, system prompt, cancellation. The exact model id or alias is sent. Tool capability is enforced, with no silent downgrade. Errors are mapped clearly, including in-stream error frames. |
| Cache | Per provider, URL and scope, persisted atomically. Concurrent refreshes are deduped, a stale result never overwrites a newer one, the last good copy is kept on failure, and the cache is pruned when a provider is removed. |

## Architecture decisions

1. **A separate kind instead of reusing `openai-compatible`.** It gives FreeLLMAPI its own identity, migration, UI and enforcement, as the brief required. The wire transport is reused through small protected hooks on `OpenAICompatibleSession`: `beforeTurn`, `requestTarget`, `httpError` and `streamError`. Their defaults reproduce the previous behaviour exactly.
2. **The key is resolved in the main process only.** The renderer sends a draft config; the main process decides which key to use. `freeLlmKeyFor` releases the stored key only when the draft's normalized URL equals the saved one. Otherwise the result is `save-required`. This blocks key exfiltration by pointing a draft at another host.
3. **Capabilities come from the cache, read on every turn.** The manager receives `freeLlmModel(cfg)`. When nothing is cached, the session runs and lets the gateway answer; it never guesses.
4. **Shared parsing.** `src/shared/freellmapi.ts` holds the pure parsers and filters used by both main and renderer, so tests cover exactly what the UI shows.

## Files

**New**
- `src/shared/freellmapi.ts`
- `src/main/freellmapi.ts`
- `src/main/agent/providers/freellmapi.ts`
- `src/renderer/src/modelSelector.tsx`
- `tests/freellmapi.test.ts`, `tests/freellmapi.catalog.test.ts`, `tests/freellmapi.execution.test.ts`, `tests/freellmapi.regression.test.ts`
- `docs/FREELLMAPI.md`, `docs/archive/GATE4I_FINAL_REPORT.md`

**Changed**

| File | Change |
|---|---|
| `src/shared/types.ts` | Added the `freellmapi` kind and the optional fields `disabled`, `requestTimeoutMs`, `autoRefreshModels` |
| `src/shared/providerCatalog.ts` | Added the preset and the "gateway" category |
| `src/main/settings.ts` | Migration for the new kind; removed providers' secrets are pruned |
| `src/main/ipc.ts` | Three new channels; the cache is pruned when providers are removed |
| `src/preload/index.ts` | Exposes the three new channels |
| `src/main/index.ts` | Creates the catalog cache and passes it to the manager and IPC |
| `src/main/providerTools.ts` | Model listing for the new kind |
| `src/main/agent/manager.ts` | Refuses disabled providers; passes the model lookup to sessions |
| `src/main/agent/providers/index.ts` | Creates `FreeLlmApiSession` for the new kind |
| `src/main/agent/providers/openaiCompatible.ts` | Protected hooks; the `kind` constructor parameter |
| `src/renderer/src/providers.tsx` | FreeLLMAPI settings section |
| `src/renderer/src/App.tsx` | Disabled providers are greyed out in the header picker |
| `tests/providers.test.ts` | Category list now includes "gateway" |

## Security findings

| # | Finding | Status |
|---|---|---|
| S1 | Before this gate, removing a provider left its key in `secrets.json`. | **Fixed.** `SettingsStore.update` prunes removed providers' secrets. Draft and MCP secrets are untouched. |
| S2 | A draft config with a changed URL could have received the stored key. | **Fixed for FreeLLMAPI** with `freeLlmKeyFor`. Other kinds keep their earlier behaviour. |
| S3 | Redirects could carry the key to another host. | **Fixed.** All FreeLLMAPI requests use `redirect: "manual"`, and a 3xx is reported as an error. |
| S4 | Extra headers could override authentication. | **Fixed.** `authorization`, `cookie`, `host`, `x-api-key` and similar headers are dropped, as are invalid names and CR/LF. |
| S5 | Error text could echo the key. | **Fixed.** Every message passes through `sanitizeErrorText`: the stored key, bearer tokens and `sk-…` tokens are redacted, HTML is dropped and the length is capped. Tested with a server that echoes the key. |
| S6 | An oversized `/models` response could exhaust memory. | **Fixed** with a 20 MB cap and a capped number of catalog entries. |
| S7 | Logging. | The new code has no `console.*` calls. The renderer never receives the key, only `hasSecret`. |

No Electron security setting was changed: context isolation, sandbox and CSP are as they were.

## Limitations

- *(Superseded in Gate 4I.1 by "Read free tiers".)* **Free cannot be verified on FreeLLMAPI v0.16.x.** `/v1/models` carries no pricing, and `/api/free-tier` needs a dashboard session. Every model therefore shows Unknown.
- **Status is a snapshot from the last refresh**, not a live view. The gateway's live answer always wins.
- **Generic OpenAI-compatible providers still ignore in-stream `{error}` frames.** This behaviour predates the gate and was deliberately not changed here.
- **Not verified:** the UI visually, and a run against a live FreeLLMAPI instance.

## Remaining work (suggested)

1. A manual smoke test against a real FreeLLMAPI instance: test connection, fetch, run with `auto` and with a specific model.
2. A visual review of the settings panel at narrow widths.
3. If a future FreeLLMAPI version exposes pricing in `/v1/models`, `classifyPricing` already understands OpenRouter-style `pricing` and will switch on with no further changes.
4. Optionally, handle in-stream error frames for generic OpenAI-compatible providers too.
