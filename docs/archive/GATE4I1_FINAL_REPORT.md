# Gate 4I.1 — FreeLLMAPI Live Validation, Critical Fixes & Stabilization: Final Report

## 1. Repository commit inspected

`main` at `9cd15d8` ("Gate 4I.1 phase 2"), which includes v0.2.0 (`b8f7aa0`). Phases 3–7 are uncommitted changes on top of it. Nothing was pushed and no release was published.

> **Corrections (Gate 4J, 2026-12-07).**
> 1. *Commit status:* phases 3–7 were later committed as `b11a2b6`. That commit is on `origin/main` and is part of the `v0.3.0` tag (`76f83bd`, "Release 0.3.0"). "Uncommitted" and "no release" above were true when this was written and are now outdated.
> 2. *Scope of the security results (section 10):* "the key is released only to the saved provider and saved URL" and "does not follow redirects" applied to **FreeLLMAPI only**. Anthropic, OpenAI-compatible and Responses requests and model listing still followed redirects, and `x-api-key` / `api-key` keys survive a cross-origin redirect in Node's `fetch`. Model listing could also send the stored key to an unsaved draft URL. Both are fixed in Gate 4J (`docs/archive/GATE4J_FINAL_REPORT.md`).
> 3. *Test counts:* at `76f83bd` (v0.3.0) the suite measured **257 passed, 15 skipped** (15 files). Section 13's 249 / 15 describes the earlier tree.
> 4. *Section 8:* the FreeLLMAPI live suite still has no recorded run with a real key. Gate 4J ran only the new key-free check (a fake key against the local desktop app, which returned `auth-failed`, HTTP 401).

## 2. Audit findings (Phase 1)

FreeLLMAPI was already a separate provider kind (`freellmapi`) with its own session (`FreeLlmApiSession`), catalog client, cache and settings section. Gaps found:

| Id | Finding |
|---|---|
| D1 | `GATE4I_FINAL_REPORT.md` said "not merged, no release", which became false after v0.2.0. |
| D2 | No evidence-based free detection: every model was Unknown. |
| D3 | No way to test the selected model. |
| D4 | The tool-support exemption keyed on the alias *name*, so gateway-owned aliases (e.g. Claude-family aliases) were wrongly refused. |
| D5 | No model selected produced the generic "Set a model name" message. |
| D6 | Unify mode showed `owned_by: freellmapi` as if it were a platform. |
| D7 | `npm ci` skips Electron's postinstall (`allow-scripts`); `node node_modules/electron/install.js` is needed before `npm run dev`. Dev-environment note, not a product defect. |
| D8 | No FreeLLMAPI-specific live test. |
| — | The UI had never been inspected visually. |

## 3. Defects discovered during the gate

Beyond D1–D8, found while testing:

- **Stale-gateway race (Phase 5):** changing the base URL while a catalog fetch was running could show the old gateway's answer under the new URL.
- **Trusted cache file (Phase 5):** the on-disk catalog cache was read without per-field validation; a hand-edited file could mark a model free.
- **Settings overflow (Phase 6):** once the model list loaded, the providers grid (`200px 1fr`) could not shrink, so the editor overflowed horizontally and clipped its right edge.
- **Stale catalog error (Phase 6):** a "Fetch all models" error stayed visible after a later successful Test connection refreshed the catalog.
- **Repeated pricing label (Phase 6):** "Trial / credits trial".
- **Truncated model ids had no tooltip (Phase 6).**

## 4. Files changed

Phase 2 (committed in `9cd15d8`) plus phases 3–7 (uncommitted):

| File | Change |
|---|---|
| `src/shared/freellmapi.ts` | budget classification, dashboard pricing overlay, filters, `ModelTestResult` |
| `src/main/freellmapi.ts` | `fetchDashboardBudgets`, pricing cache, draft `model` field, validated cache loading |
| `src/main/agent/providers/openaiCompatible.ts` | `missingModelMessage()` hook (default text unchanged) |
| `src/main/agent/providers/freellmapi.ts` | router exemption by catalog entry, clear no-model message, routing-mode HTTP 400 message |
| `src/main/ipc.ts` | `freellmapi:readFreeTiers`, `freellmapi:testModel` |
| `src/preload/index.ts` | `readFreeTiers`, `testModel` |
| `src/main/index.ts` | dev-only `KINGAGENT_USER_DATA` (ignored when packaged) |
| `src/renderer/src/providers.tsx` | Read free tiers, race fix, stale-error fix, grid overflow fix |
| `src/renderer/src/modelSelector.tsx` | pricing chips, Test selected model, Unify label, id tooltip |
| `tests/freellmapi.pricing.test.ts` | new (Phase 2) |
| `tests/freellmapi.security.test.ts` | new |
| `tests/freellmapi.live.test.ts` | new, opt-in |
| `tests/freellmapi.execution.test.ts`, `tests/freellmapi.catalog.test.ts` | extended |
| `docs/FREELLMAPI.md`, `docs/archive/GATE4I_FINAL_REPORT.md` | updated, D1 corrected |

## 5. Fixes implemented

All of D1–D6 and D8, and every defect in section 3. D7 is documented here, not changed: it comes from the repository's npm `allow-scripts` policy.

## 6. Pricing source and verification method

- `/v1/models` on FreeLLMAPI 0.16.66 carries **no pricing**. Its `owned_by`, `execution_status` and `supported_parameters` fields are used for platform, availability and tool support only.
- Free-tier evidence comes from **FreeLLMAPI's own model catalog**, the `monthlyTokenBudget` column of `GET /api/models`. It is read only on an explicit **Read free tiers** click, through the desktop app's loopback sign-in (`POST /api/auth/desktop-session`), and the session is always signed out afterwards. Loopback hosts only, redirects are not followed, and the token is never stored or returned.
- Labels: `~6M`, `~50-100M` and `free·…` → **Free tier (quota)**; `credits`, `trial` and `promo` → **Trial / credits**; anything else → **Unknown pricing**.
- Matching is by model id **and** platform. Routers are never classified. Source and read time are stored with each result and shown in the chip tooltip.
- `model-pricing.ts` in FreeLLMAPI (paid-equivalent prices used for its savings analytics) is **not** used as free evidence.
- Nothing is inferred from model names. The verbatim label is kept: a free tier has quotas, and upstream keys on paid plans are still billed.

## 7. Free-model detection results (live, Phase 2)

Against the user's FreeLLMAPI 0.16.66 at `127.0.0.1:31415`: 437 catalog rows read; **202 free-tier, 126 trial/credits, 109 unknown**. Run automatically through `tests/freellmapi.pricing.test.ts` with `KINGAGENT_LIVE_FREELLMAPI_URL` set; that path needs no unified key.

## 8. Live test results

- `tests/freellmapi.live.test.ts` (connection, catalogs, chat, streaming, tool round trip with session restore, `auto`, cancellation, wrong-key rejection with no key leak) needs the unified key in `KINGAGENT_LIVE_FREELLMAPI_KEY`.
- **The user ran it on their machine and reported that it works. Its output was not shown to me**, so pass counts and timings are **not recorded here**. It is reported as *user-confirmed, not independently observed*.
- Earlier (Gate 4I), a manual chat through KingAgent with `auto` streamed a reply and ran tools (transcript pasted by the user).
- **Test selected model** has not been run against the real gateway. It was verified against a local demo stand-in only (see 12).

## 9. Streaming and tool-calling results

Automated, against a mock SSE gateway (`tests/freellmapi.execution.test.ts`):

- Streaming deltas, usage, and the `{error}` frame after streaming started.
- A single tool call and **several tool calls in one response**.
- **Malformed tool arguments** (kept as `__invalid_json`), and a failed tool returned to the model as an error, after which the turn continues.
- Continuation and restore after a tool result; cancellation; routing aliases sent unchanged.

Live: see 8.

## 10. Security test results

`tests/freellmapi.security.test.ts` (15) plus the existing catalog, key and pricing tests:

- Extra headers can neither override auth (8 dangerous names) nor inject CR/LF.
- The key is released only to the saved provider and saved URL; equivalent URL spellings are accepted.
- Errors redact the key and dashboard tokens.
- The cache file is untrusted: fields are re-validated, pricing on disk is not trusted unless the gateway itself reported it, and corrupt or foreign files start empty.
- Deleting a provider removes its catalog and pricing evidence, and both are tied to the base URL.
- The dashboard sign-in does not follow redirects and sends no session anywhere.

Electron security settings were not changed.

## 11. Provider regression results

`tests/freellmapi.regression.test.ts` checks that the 59 built-in presets are unchanged (SHA-256 pinned), that each kind gets its own session class, the settings round-trip, and the default providers. The rest of the suite (agent loop, MCP, sessions, stability, fixes) still passes. The new `missingModelMessage()` hook keeps the original text for every other provider.

Live tests for the other providers (`tests/providers.live.test.ts`) are opt-in and were **skipped**: no credentials for them were provided.

## 12. UI inspection results (Phase 6)

Real screenshots of the dev build, taken over the DevTools protocol, using an isolated profile (`KINGAGENT_USER_DATA`) so the installed app and its data were not touched.

- **Against the real FreeLLMAPI with no key:** clear "No unified API key is stored" message. Test selected model shows *Failed* with the reason and sends nothing.
- **Against a local demo stand-in (fake data, for layout only):**
  - Status chips (Ready, Exhausted, Needs key); tools / no tools.
  - Free tier, Trial / credits and Unknown pricing chips; the Verified Free filter.
  - Test selected model success ("OK in 0.1 s", reply `ok`).
- **Widths:**
  - 1040×640 (the app's minimum window size), 1280 and 1920.
  - After the fix, no horizontal overflow (`scrollWidth == clientWidth`).
  - 640 px is below the app's minimum window size and was not treated as a defect.
- **Not changed (out of scope):** number inputs follow the Windows locale and show Arabic-Indic digits (٨١٩٢) while the rest of the UI uses Latin digits. This affects every provider.

## 13. Typecheck, test and build results

Environment: Windows 11 Pro, Node v24.19.0, `apps/kingagent`.

| Command | Result |
|---|---|
| `npm ci` | exit 0 (warns that `allow-scripts` skipped install scripts, see D7) |
| `node node_modules/electron/install.js` | exit 0 |
| `npm run typecheck` | exit 0 |
| `npm test` | exit 0 — **249 passed, 15 skipped, 0 failed** (14 files: 11 passed, 3 skipped) |
| `npm run build` | exit 0 (main, preload, renderer built) |

The 15 skipped tests are the opt-in live suites: `freellmapi.live.test.ts` (6), `providers.live.test.ts`, and the live case in `freellmapi.pricing.test.ts`. They run only with real servers and credentials in environment variables.

A first full run with default parallelism stalled when the machine had about 450 MB of free RAM. The failure was a timeout in `fixes.test.ts > B7`, unrelated to FreeLLMAPI. Earlier, one `stability.test.ts` terminal test also timed out under load and passed 31/31 when rerun alone. The recorded run above used `npx vitest run --maxWorkers=2` and passed cleanly.

## 14. Remaining limitations

- The full live run (section 8) was not observed directly; its numbers are not recorded.
- Test selected model has not been run against a real gateway.
- Free-tier labels are FreeLLMAPI's catalog estimates, read on demand; they can go stale. Server or Docker installs without the desktop sign-in keep everything Unknown.
- Availability is a snapshot from the last refresh, not live.
- Generic OpenAI-compatible providers still ignore in-stream `{error}` frames (unchanged on purpose).
- The `v0.2.0` installer was never install-tested.
- D7 (`npm ci` skips Electron's postinstall) remains a dev-environment step.
- Number inputs show locale digits (see 12).

## 15. Recommended next engineering phase

1. Re-run `tests/freellmapi.live.test.ts` and record its output in this report, then try Test selected model on a real ready model.
2. Install-test the release installer on a clean Windows user.
3. Decide on locale-independent digits in number inputs app-wide.
4. Optionally handle in-stream error frames for generic OpenAI-compatible providers.
5. Commit phases 3–7 after review (not pushed without authorization).
