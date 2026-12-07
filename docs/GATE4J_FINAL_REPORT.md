# Gate 4J — Provider Ecosystem Completion, OpenCode Integration & Full Regression: Final Report

**Commit tested:** `76f83bdc3da6839f21db5b6f3dea5dddc0a6eeae` (`main`, v0.3.0) plus the uncommitted Gate 4J changes listed below. **Date:** 2026-12-07. **Platform:** Windows 11 Pro (10.0.26300).

**Nothing was committed, pushed or released, and the version was not changed (still 0.3.0).** The pre-existing uncommitted change to `.github/workflows/release.yml` (a `gh release create` step) was not made in this gate. It was left untouched.

**Gate status: PARTIALLY COMPLETE.** Everything that can be verified without credentials or a push has been implemented and verified. Two items are **BLOCKED** (keyed live API tests, visual UI inspection). Windows CI has since passed; see section 8.

## 1. Summary

| Area | Status | Evidence |
|---|---|---|
| Audit and capability matrix (Phase 1) | DONE | Section 2 |
| OpenCode Zen provider (Phase 2) | IMPLEMENTED, offline-tested; public endpoints live-validated; **keyed calls BLOCKED** | `tests/opencode.test.ts` (25 passed); `tests/opencode.live.test.ts` public part (4 passed, live) |
| OpenCode Go provider (Phase 3) | IMPLEMENTED, offline-tested; public endpoints live-validated; **keyed calls BLOCKED** | same; Go `x-opencode-session` header and `/usage` check covered by tests |
| Model discovery: pagination, dedupe, metadata, cache, manual entry (Phase 4) | PASS (offline) | `tests/modelDiscovery.test.ts` "discovery…", "catalog cache" |
| Unified tests: connection, model, tools; 8 statuses (Phase 5) | PASS (offline); live only for invalid-key paths | `modelDiscovery.test.ts` "unified provider tests"; live invalid-key checks for OpenCode Zen, OpenCode Go and FreeLLMAPI |
| Free-model UX: filters, Find free models, no auto-select (Phase 6) | IMPLEMENTED; logic tested; **visual check NOT PERFORMED** | `filterCatalog` / `findFreeModels` tests; typecheck and build |
| FreeLLMAPI validation (Phase 7) | Offline suites PASS; fake-key live check PASS; **keyed live suite BLOCKED** (no key) | `freellmapi.*.test.ts`; `[live] FreeLLMAPI fake key → auth-failed (HTTP 401)` |
| UI audit (Phase 8) | Code review only; **visual inspection at different window sizes BLOCKED** (no UI automation in this session) | Section 6 |
| Security audit (Phase 9) | 1 High, 1 Medium and 1 Low **fixed** | Section 5; `SECURITY_REVIEW.md` §10 |
| Regression (Phase 10) | PASS locally and on **Windows CI** (after the user authorized the merge to `main`) | Section 4; CI run [47898963672](https://github.com/MOT1209/KINGAGENTCODE/actions/runs/47898963672) on `7d4d5f1` |
| Documentation (Phase 11) | DONE | Section 7 |

## 2. Capability matrix (after Gate 4J)

| Provider kind | Discovery | Pricing evidence | Tools flag | Connection test | Model test | Tool test |
|---|---|---|---|---|---|---|
| Anthropic (first party) | SDK `/v1/models` (paginated) | none, so Unknown | not reported | model-list GET | yes | yes |
| Anthropic-compatible URL | same, if the server offers it | none | not reported | model-list GET | yes | yes |
| OpenAI (Responses) | `/models` | none | not reported | model-list GET | yes | yes |
| OpenAI-compatible (OpenRouter, Groq, local …) | `/models` + `has_more`/`last_id` | OpenRouter-style `pricing` → Free / Paid | `supported_parameters` | model-list GET | yes | yes |
| **OpenCode Zen** (new) | public catalog | `cost` → Paid / Trial / Unknown | `capabilities.tools` | catalog GET with key | yes (per-model wire) | yes |
| **OpenCode Go** (new) | public catalog | `cost` → Paid (allowance) / Trial | `capabilities.tools` | `/usage` + catalog | yes (with session header) | yes |
| FreeLLMAPI | own catalog panel | own catalog → Free tier / Unknown | `/v1/models` | own test | own test | via chat |
| Claude Code CLI / ACP agents (incl. `opencode-acp`) | none (agent chooses) | — | — | UNSUPPORTED (local agent) | UNSUPPORTED | UNSUPPORTED |

OpenCode contract (verified against the live endpoints, without a key, on 2026-12-07):

- Catalogs are at `GET https://opencode.ai/inference/v1/models` (Zen, 111 models, 75 usable in KingAgent) and `…/inference/go/v1/models` (Go, 36 models, 29 usable).
- Every row names its wire and base URL.
- An invalid key gets HTTP 401.
- A Go chat request without `x-opencode-session` gets 400 MissingSessionID.

Docs: <https://opencode.ai/docs/zen/>, <https://opencode.ai/docs/go/>. Details: `docs/OPENCODE.md`.

## 3. Files changed (paths under `apps/kingagent` unless noted)

**New:**
- `src/shared/modelCatalog.ts`
- `src/shared/opencode.ts`
- `src/main/httpJson.ts`
- `src/main/opencode.ts`
- `src/main/modelDiscovery.ts`
- `src/main/agent/providers/opencode.ts`
- `src/renderer/src/catalogPicker.tsx`
- `tests/opencode.test.ts`
- `tests/modelDiscovery.test.ts`
- `tests/opencode.live.test.ts`
- `tests/fixtures/opencode-{zen,go}-catalog.json`: 8 rows each, copied verbatim from the real public catalogs
- `docs/OPENCODE.md`
- `docs/MODEL_DISCOVERY.md`
- this report

**Modified:**
- `src/shared/types.ts`: two new `ProviderKind`s.
- `src/shared/providerCatalog.ts`: two presets appended. The 59 original presets are byte-identical; their SHA-256 test still passes.
- `src/main/settings.ts`: OpenCode migration.
- `src/main/agent/providers/{index,anthropic,openaiCompatible,openaiResponses}.ts`: OpenCode dispatch, `redirect: "manual"`, sanitized HTTP errors.
- `src/main/agent/manager.ts`: OpenCode model resolver, session id.
- `src/main/providerTools.ts`: listing goes through guarded discovery.
- `src/main/ipc.ts`: five new channels; the key rule is applied to listing.
- `src/main/index.ts`: catalog cache, client version.
- `src/preload/index.ts`: five new API methods.
- `src/renderer/src/providers.tsx`: picker and tests for every API provider; OpenCode fields.
- `src/renderer/src/modelSelector.tsx`: Find free models.
- `tests/providers.test.ts`, `tests/freellmapi.regression.test.ts`: expectations updated for the deliberate changes (`fetchOptions.redirect`; two new presets excluded from the pinned-hash set).
- `tests/freellmapi.live.test.ts`: URL-only fake-key check.
- Docs: `ARCHITECTURE.md`, `FREELLMAPI.md`, `KNOWN_LIMITATIONS.md`, `PROVIDER_VALIDATION.md`, `SECURITY_REVIEW.md`, `TEST_RESULTS.md`, and the corrected `GATE4I_FINAL_REPORT.md` and `GATE4I1_FINAL_REPORT.md`.

No dependencies were added.

## 4. Commands run and results (in `apps/kingagent`)

| Command | Result |
|---|---|
| Baseline at `76f83bd`: `npm run typecheck`; `npx vitest run` | exit 0; 15 files (12 passed, 3 skipped); **257 passed, 15 skipped** |
| `npx tsc --noEmit -p tsconfig.json` | **exit 0** |
| `npx vitest run` | **exit 0**; 18 files (14 passed, 4 skipped); 330 tests: **308 passed, 22 skipped, 0 failed** (80.3 s) |
| `npm run build` | **exit 0** (main, preload, renderer) |
| `KINGAGENT_REA_TEST=1 npx vitest run tests/rea.runtime.test.ts` | **4 passed** (real bundled REA server) |
| `KINGAGENT_LIVE_OPENCODE=1 KINGAGENT_LIVE_FREELLMAPI_URL=http://127.0.0.1:31415/v1 npx vitest run tests/opencode.live.test.ts tests/freellmapi.live.test.ts` | **5 passed (live)**, 8 skipped (need keys) |

The live output, verbatim:

```
[live] FreeLLMAPI fake key → auth-failed (HTTP 401)
[live] zen: 111 models, 75 usable in KingAgent, wires: chat-completions, messages, responses
[live] zen invalid key → INVALID_API_KEY (HTTP 401)
[live] go: 36 models, 29 usable in KingAgent, wires: chat-completions, responses, messages
[live] go invalid key → INVALID_API_KEY (HTTP 401)
```

**Skipped tests in the default run (22, all opt-in):**
- `providers.live.test.ts` (4: no Anthropic or OpenAI keys)
- `freellmapi.live.test.ts` (6: no FreeLLMAPI key)
- the URL-only FreeLLMAPI check (1; run separately above and passed)
- `freellmapi.pricing.test.ts` live case (1)
- `rea.runtime.test.ts` (4; run separately above: 4 passed)
- `opencode.live.test.ts` (6: 4 public cases, run separately above and passed; 2 keyed cases BLOCKED)

**Failed tests:** none.

**Mock vs live:** everything in `opencode.test.ts` and `modelDiscovery.test.ts` uses stubbed `fetch` or local `127.0.0.1` servers. **These are not live API validation.** The only live validation is the five checks quoted above.

## 5. Security results

| # | Finding | Status | Evidence |
|---|---|---|---|
| S1 (High) | `x-api-key` / `api-key` keys followed cross-origin redirects in OpenAI-compatible chat, Responses, the Anthropic SDK and listing. A probe showed both headers arriving at a second server; Node `fetch` drops only `Authorization`. | Fixed: `redirect: "manual"` everywhere a key is sent | 6 tests in "redirects never forward the key", each asserting that the second server received **0** requests |
| S2 (Medium) | Model listing sent the stored key to an unsaved draft URL. | Fixed: `keyForDraft` for listing, catalog and all tests | "the stored key only goes to the saved base URL" (4 tests) |
| S3 (Low) | Raw provider error bodies were shown and could echo the key. | Fixed: `httpStatusError` / `getJson` sanitize them | 401 tests assert the key is absent from results |
| — | OpenCode catalog base URLs are external data. | Guarded: origin and path allow-list, re-checked when the cache loads | root-validation tests (11 bad inputs) |
| — | New IPC surface | Drafts validated by `parseProviderDraft`; no secret crosses IPC | draft tests |

## 6. UI audit (code review)

What the code does:

- The picker and the tests panel use `minWidth: 0`, wrapping rows, `overflowWrap: anywhere` for long ids and errors, a 320 px scroll list, and a 300-row render cap.
- They have `aria-label`, `aria-pressed`, `role=listbox/option/status` and `aria-disabled` for unusable models.
- Stale responses are dropped when the provider, URL or model changes (ticket counters).
- Buttons are disabled while a test runs, and there is no auto-retry.
- The selection changes only on a click or on manual entry. The previous auto-select of the first fetched model was removed.

**Not performed:** visual inspection of the running app at different window sizes. Chrome DevTools and the browser MCP servers were unavailable in this session. Status: **BLOCKED**, to do manually (`npm run dev` → Settings → Providers → add OpenCode Zen).

## 7. Documentation

- New: `docs/OPENCODE.md` and `docs/MODEL_DISCOVERY.md`.
- Updated: `ARCHITECTURE.md`, `FREELLMAPI.md`, `KNOWN_LIMITATIONS.md`, `PROVIDER_VALIDATION.md`, `SECURITY_REVIEW.md` §10 and `TEST_RESULTS.md` §8.
- **Corrections added** to `GATE4I_FINAL_REPORT.md` (the S3 redirect fix and the key rule covered FreeLLMAPI only) and to `GATE4I1_FINAL_REPORT.md`:
  - commit and release status (`b11a2b6` is on `origin/main` and in `v0.3.0`);
  - the scope of the security claims;
  - the baseline counts;
  - the live suite never having run with a real key.

## 8. Blockers and what is needed to close them

| Blocker | Needed |
|---|---|
| OpenCode Zen and Go keyed live tests (completion on each wire, tool round trip, Go usage meters) | Set `KINGAGENT_LIVE_OPENCODE_KEY` (and `KINGAGENT_LIVE_OPENCODE_SERVICE=go` for Go), then run `npx vitest run tests/opencode.live.test.ts` |
| FreeLLMAPI keyed live suite | `KINGAGENT_LIVE_FREELLMAPI_URL` + `KINGAGENT_LIVE_FREELLMAPI_KEY` |
| Anthropic / OpenAI live tests | `KINGAGENT_LIVE_KIND`, `KINGAGENT_LIVE_MODEL`, `KINGAGENT_LIVE_KEY` (and `KINGAGENT_LIVE_BASEURL`) |
| ~~Windows CI~~ | **Resolved:** merged to `main` as `7d4d5f1` (Gate 4J commit `b632706` + PR #1). CI passed: https://github.com/MOT1209/KINGAGENTCODE/actions/runs/47898963672 |
| Visual UI audit | A manual run, or a session with UI automation |

## 9. Known limitations

See `docs/KNOWN_LIMITATIONS.md` (Gate 4J section) and `docs/OPENCODE.md`. In short:

- No OpenCode model is classed Free (zero cost is Trial).
- Zen's free models may be refused for non-OpenCode clients.
- KingAgent is not on Go's validated-client list.
- Google-only models are unusable.
- Most providers report no pricing, so their models show Unknown.

## 10. Follow-up after merge (2026-12-07)

- With the user's authorization, Gate 4J (`b632706`) was merged with `origin/main` (PR #1: review and security fixes) into `7d4d5f1` and pushed. There were no conflicts.
- Local run on the merged tree: typecheck exit 0, build exit 0, 320 passed and 1 failed. The failure was `review.test.ts` › R5 "finds matches across many files…": a timeout of about 5.2 s against vitest's 5 s default. It failed the same way on `24fb5e8` without Gate 4J, and it passes on the GitHub runner. Fix: that test now has a 60 s limit, and the git test "works normally in an ordinary repository" (which also timed out once, at 5.4 s) has a 30 s limit. On this machine, reading 450 small files took 3.1 s outside KingAgent (measured), so this is disk or antivirus slowness, not a search bug.
- Windows CI on `7d4d5f1`: **success** (typecheck, tests, build; 2 min 14 s).
- The previously uncommitted `release.yml` step ("create the GitHub release once per tag") was committed at the user's request. Its tag is passed through `env` instead of being spliced into the script, matching the rest of the hardened workflow. It runs only when a version tag is pushed; no tag or release was created.
