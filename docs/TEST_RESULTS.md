# KingAgent — Test Results

## Phase 0.1 stability — merged (2026-12-14, PR #42, merge commit `ee02e54`; `main` now at `84200d5`)

CI run 49362503889 failed one Windows test (parallel-agent worktree creation lock contention; 703 passed, 24 skipped, 1 failed, of 728); fixed by serializing worktree mutations, plus Issue #24 activity fixes and 2 new regression tests (suite now 730). **Windows CI on PR #42 was green: typecheck, test, and build passed, CodeQL passed, CodeRabbit skipped** — the full suite passed on Windows. Exact passed/skipped counts for that run are not recorded in this repository, so no count is claimed for it here. Local Linux: typecheck/lint/build clean; `npm test` 691 passed, 30 skipped, 9 environment failures (sandbox git wrapper strips planted risky config keys; those tests pass on Windows CI) of 730. Automated Windows verification is done; manual verification inside Electron on Windows (launch/smoke, activity panel) remains NOT VERIFIED. Details: `reports/PHASE_0_1_*.md`, closeout in `reports/PHASE_0_1_CLOSEOUT.md`.

## Current status — `main` after the composer and remote-control merges (2026-12-14, revision `535004f`)

| Run | Result |
|---|---|
| CI on Windows for every merged pull request (#32 – #39) and on `feat/remote-r1` with everything merged ([run 49344827196](https://github.com/MOT1209/KINGAGENTCODE/actions/runs/49344827196)) | typecheck, tests, build and REA runtime tests: green; CodeQL green |
| Local, Linux, same code | `tsc` and `eslint` clean; `npm test` **697 passed, 31 skipped, 0 failed** (43 files, 728 tests) |
| Packaged build (`electron-builder --dir`, Linux) | the document worker reads a PDF from inside `app.asar`; the phone page and its assets are served from `app.asar`, other files get 404; a paired device connects over the WebSocket |
| Real app (Electron + Playwright, Arabic and English UI) | composer, automatic title, "Worked for" folding; remote control: pairing by QR link and 4-digit code, conversations, new conversation, mode, sending, approving a file write from the phone; home Wi-Fi route over HTTPS with the certificate whose fingerprint Settings shows |

Skipped by default: live providers (`*.live.test.ts`, 17), the real REA server (`rea.runtime.test.ts`, 4, runs in CI), tests for another platform or an optional setup (10: mostly PowerShell, terminal and Windows execution tests off Windows).

| Suite | Tests | What it covers |
|---|---|---|
| `core.test.ts`, `permissions.test.ts`, `hardening.test.ts` | 75 | tools, approvals, path guard, session modes, permission policy |
| `stability.test.ts`, `windowsExec.test.ts`, `psAst.test.ts`, `terminalProfiles.test.ts` | 58 | MCP, commands, git, terminal, providers; PowerShell parser and Windows execution |
| `agent.e2e.test.ts` | 11 | the real agent loop against a scripted provider |
| `attachments.test.ts`, `composerStage2.test.ts`, `composerStage3.test.ts`, `modelPicker.test.ts` | 55 | composer: `/` `@` `$` `#`, images, titles, "Worked for", push and pull requests, `kingagent.json`, model picker |
| `remote.test.ts` | 21 | remote control: devices, pairing, allowlist, server over a real WebSocket, phone page files, controller, certificate, home Wi-Fi over HTTPS |
| `fileIntelligence.test.ts`, `documentReaders.test.ts`, `documentWorker.test.ts`, `toolRegistry.test.ts` | 54 | file detection, PDF/Office/archive readers, the worker thread, tool registry |
| `orchestrator*.test.ts` (5 files) | 100 | multi-agent mode |
| `mcp.remote.test.ts` | 31 | remote MCP servers, OAuth, registry |
| `providers.test.ts`, `modelDiscovery.test.ts`, `opencode.test.ts`, `freellmapi*.test.ts` (6 files) | 223 | providers, model discovery, OpenCode, FreeLLMAPI |
| `review.test.ts`, `fixes.test.ts`, `updater.test.ts`, `packaging.test.ts` | 43 | review fixes, IPC validation, in-app updates, asar packaging |
| `i18n.test.ts`, `renderer.ui.test.ts`, `styles.test.ts` | 36 | translations (en/ar/de), renderer UI, stylesheet |
| `rea.runtime.test.ts` | 4 | real REA server (`KINGAGENT_REA_TEST=1`; runs in CI) |
| `providers.live.test.ts`, `opencode.live.test.ts`, `freellmapi.live.test.ts` | 17 | real providers (`KINGAGENT_LIVE_*`) |
| **Total** | **728** | |

History of the default-suite totals: Gate 4G 98 → v0.3.0 257 → Gate 4J 308 → v0.3.1 321 → multi-agent 537 → `main` 697. Sections below are historical and keep their own numbers.

## Multi-agent work (unreleased, branch `claude/kingagent-multi-agent-hierarchy-gljdum`)

Local, Linux: `tsc`, `eslint` and `electron-vite build` clean; `npm test` **537 passed, 26 skipped, 0 failed** (30 files). New files: `orchestrator.test.ts`, `orchestrator.run.test.ts`, `orchestrator.manager.test.ts`, `orchestrator.integration.test.ts`, `orchestrator.recovery.test.ts`. Not run on Windows or inside Electron; CI has not yet run on this branch.

## Current status — v0.3.1 (2026-12-07, revision `1f8b42c`)

| Run | Result |
|---|---|
| Release workflow on Windows ([run 47917774096](https://github.com/MOT1209/KINGAGENTCODE/actions/runs/47917774096), tag `v0.3.1`) | typecheck, `npm test` (**321 passed, 23 skipped, 0 failed**; 19 files), build and installer: all green |
| CI on `main` at `1f8b42c` ([run 47903282409](https://github.com/MOT1209/KINGAGENTCODE/actions/runs/47903282409)) | typecheck, tests, build and REA runtime tests: green |
| Local, Linux | `npm test`: **318 passed, 26 skipped, 0 failed**. The 4 PowerShell tests in `stability.test.ts` are skipped off Windows; the file-mode test in `review.test.ts` is skipped on Windows. |

| Suite | Tests | Default run | Notes |
|---|---|---|---|
| `core.test.ts` | 32 | yes | tools, approvals, path guard |
| `stability.test.ts` | 31 | yes | MCP, commands, git, terminal, providers; 4 PowerShell tests run on Windows only |
| `providers.test.ts` | 20 | yes | |
| `fixes.test.ts` | 11 | yes | Gate 3 regressions, IPC validation |
| `agent.e2e.test.ts` | 4 | yes | |
| `updater.test.ts` | 8 | yes | in-app updates (0.3.0) |
| `review.test.ts` | 14 | yes | repository-review fixes (0.3.1): git config, approval race, search time limit, IPC sender, file mode |
| `modelDiscovery.test.ts` | 26 | yes | Gate 4J |
| `opencode.test.ts` | 25 | yes | Gate 4J |
| `freellmapi*.test.ts` (6 files) | 152 | yes (1 skipped) | Gate 4I / 4I.1 |
| `rea.runtime.test.ts` | 4 | no (`KINGAGENT_REA_TEST=1`) | real REA server; runs in CI |
| `providers.live.test.ts`, `opencode.live.test.ts`, `freellmapi.live.test.ts` | 17 | no (`KINGAGENT_LIVE_*`) | real providers |
| **Total** | **344** | | |

History of the default-suite totals: Gate 4G 98 → v0.3.0 257 → Gate 4J 308 → v0.3.1 321 on Windows. Sections below are historical and keep their own numbers.

## Gate 4G status (2026-12-06, revision `d529471`)

| Suite | Tests | Runs by default | Result |
|---|---|---|---|
| `core.test.ts` | 32 | yes | PASS |
| `stability.test.ts` | 31 | yes | PASS |
| `providers.test.ts` | 20 | yes | PASS |
| `fixes.test.ts` | 11 | yes | PASS |
| `agent.e2e.test.ts` | 4 | yes | PASS |
| `rea.runtime.test.ts` (opt-in, `KINGAGENT_REA_TEST=1`, real REA) | 4 | no | PASS (local and CI, Gate 4G) |
| `providers.live.test.ts` (opt-in, `KINGAGENT_LIVE_*`, real model) | 4 | no | Ollama 3/3, Claude Code CLI 1/1 PASS; ACP BLOCKED (`PROVIDER_VALIDATION.md`) |
| **Total** | **106** | **98** | `npm test`: **98 passed, 0 failed, 8 skipped** (local, Gate 4G Phase 9). CI run [47667606497](https://github.com/MOT1209/KINGAGENTCODE/actions/runs/47667606497) ran the earlier 108/100 set, all green |

History of the Gate 2–4G totals: Gate 2 baseline 84 → Gate 3 95 (92 default + 3 REA) → Gate 4F 96 (93 + 3; Gemini thought-signature test) → Gate 4G 108 (100 + 8) → after the Phase 9 correction 106 (98 + 8; net Gate 4G additions: +5 security, +1 REA runtime, +4 live provider). Sections below are historical and keep their own numbers.

---

# Gate 2 baseline

Run on 2026-12-05, Windows 11 Pro (10.0.26200), commit `90c730d` plus the new test files listed below. System Node 24.19.0; Electron 45.6.1 (embedded Node 24.23.0). Every result here was actually executed; nothing is inferred.

Statuses: **PASS**, **FAIL**, **BLOCKED** (cannot run here), **NOT TESTED**.

## 1. Existing scripts

| Check | Command | Result |
|---|---|---|
| Dependency installation | `npm ls --depth=0` | PASS — no missing/invalid packages |
| ESLint | — | BLOCKED — no lint script or ESLint config exists in the project |
| TypeScript | `npm run typecheck` | PASS — 0 errors |
| Unit + integration tests (existing) | `npm test` | PASS — 50/50 before new tests were added |
| Production build | `npm run build` | PASS — main, preload, renderer built |
| UI end-to-end tests | — | BLOCKED — no UI test framework in the project |
| Windows installer | `npm run dist:win` | NOT TESTED (Gate 4) |

## 2. New tests added in Gate 2 (test code only, no product code changed)

| File | What it adds |
|---|---|
| `tests/stability.test.ts` | MCP lifecycle against a real SDK server, command runner, git on temp repos, terminal (node-pty), Anthropic provider against a mock Messages stream, OpenAI-compatible failures, session restore, file-tool errors |
| `tests/fixtures/fake-mcp-server.mjs` | Real stdio MCP server built with `@modelcontextprotocol/sdk` (`echo`, `fail`, `crash` tools; optional start failure) |
| `tests/rea.runtime.test.ts` | Starts the **real bundled REA** on Electron's runtime and executes REA tools. Opt-in: `KINGAGENT_REA_TEST=1` (first start takes 15–45 s) |

Two test-side corrections were needed and are recorded honestly:
- Git tests exceeded Vitest's 5 s default because every git process takes ~0.5 s on this machine (measured: status 466 ms, diff 492 ms, checkout 606 ms, log 455 ms). Timeout raised to 30 s for that group; no product change.
- `git checkout` restored a file with CRLF because of `core.autocrlf` on this machine; the assertion now compares content, not line endings.

## 3. Final run

| Suite | Tests | Result |
|---|---|---|
| `core.test.ts` | 26 | PASS |
| `agent.e2e.test.ts` | 4 | PASS |
| `providers.test.ts` | 20 | PASS |
| `stability.test.ts` | 31 | PASS |
| `rea.runtime.test.ts` (`KINGAGENT_REA_TEST=1`) | 3 | PASS |
| **Total** | **84** | **84 PASS, 0 FAIL** |

Default `npm test`: 81 passed, 3 skipped (the opt-in REA runtime tests). Type check after adding tests: PASS.

## 4. Results by area

### Agent system
| Test | Result | Evidence |
|---|---|---|
| Session creation, transcript, title | PASS | e2e + stability |
| Session restore after restart (new manager, same store; history resent to provider) | PASS | `restores a session with its conversation after a restart` |
| Provider error shown in transcript, session stays usable | PASS | stability |
| Second message while running is refused | PASS | stability |
| Cancel during approval, cancel during model call | PASS | e2e, stability |
| Shutdown (`cancelAll` disposes agent processes) | PASS | providers (ACP), stability |
| REA runtime integration (see below) | PASS | rea.runtime |

### REA runtime (real server, real tools)
| Test | Result | Evidence |
|---|---|---|
| Bundled `rea-agents@7.0.0` starts on Electron's Node and connects over MCP | PASS | connected in 17.6 s (warm); >200 tools; all 22 `REA_CORE_TOOLS` present |
| `guided_workflows {action:"list"}` | PASS | returned workflows, e.g. `investigate_feature` |
| `inspect_artifact` on a real PE binary shipped with KingAgent (`conpty_console_list.node`) | PASS | REA returned an `evidence_id`, SHA-256 `6f780d0a…`, format `pe`, architecture `x86_64`, provider "REA safe artifact graph provider" |
| `inspect_artifact` on `icon.ico` | Expected rejection | REA: "Cannot open artifact: unsupported binary format" (an earlier, looser assertion would have counted this as success; the test was tightened) |
| Agent-driven REA analysis with a real model | NOT TESTED — no model API key on this machine |

### File system
| Test | Result |
|---|---|
| Read, numbered lines, offset/limit | PASS |
| Create file after approval, with diff | PASS |
| Modify file after approval; LF edit on CRLF file | PASS |
| Declined edit leaves file unchanged | PASS |
| Workspace boundary: `../`, absolute paths outside, other drive | PASS (refused) |
| `.git/` writes refused | PASS |
| Missing file, binary file, edit of non-existent file | PASS (clear errors) |

### Terminal and commands
| Test | Result |
|---|---|
| Command approval request shows exact command and cwd | PASS |
| Approved command runs, exit code + output captured | PASS |
| Denied command (`deny` permission) never runs, no dialog | PASS |
| Non-zero exit reported as error | PASS (`exit 3` → 3) |
| Timeout stops the process tree | PASS (1.5 s timeout on a 30 s sleep) |
| Cancel kills the process tree | PASS |
| Interactive terminal (PowerShell via node-pty/ConPTY): start, input, output, kill | PASS |

### MCP
| Test | Result |
|---|---|
| Connect + tool discovery | PASS |
| Tool execution, tool error (`isError`) | PASS |
| Disabled / denied tools hidden without reconnect | PASS |
| Server crash detected → `error`, calls refused | PASS |
| Recovery with Restart | PASS |
| Automatic reconnect after crash | NOT IMPLEMENTED (manual restart only) |
| Server that fails to start (stderr captured) | PASS |
| Missing executable | PASS (`error` state) |
| Disable/remove disconnects | PASS |

### AI providers
| Test | Result |
|---|---|
| Provider configuration, presets, migration of old settings | PASS |
| Anthropic: streaming text + tool call (mock) | PASS |
| Anthropic: feature switches (thinking, caching, effort sent only when enabled) | PASS |
| Anthropic: refusal handling | PASS |
| Anthropic: invalid credentials → readable error | PASS |
| Anthropic: network failure | PASS |
| OpenAI-compatible: missing model, invalid key (401), unreachable server, HTTP 500 | PASS |
| OpenAI Responses: tool round trip, stateless reasoning | PASS (mock) |
| Model listing (`/models`), placeholder URLs refused | PASS (mock) |
| ACP agent: streaming, permission → approval dialog, plan mode, permission setting, missing executable | PASS (scripted agent) |
| ACP handshake with real opencode 2.2.6 | PASS (handshake); `session/new` failed because opencode is not signed in |
| Missing API key on a real provider | PASS by mock (401) |
| Any real paid model call | NOT TESTED — no API key available |

### Git
| Test | Result |
|---|---|
| Non-repository detection | PASS |
| Status, diff incl. untracked files, single-file diff | PASS |
| Discard tracked and untracked changes | PASS |
| Local commit + log | PASS |
| Paths outside the workspace refused | PASS |
| Commit without a git identity surfaces git's error | PASS (this machine has no global identity) |

## 5. Not covered in Gate 2

| Area | Status | Why |
|---|---|---|
| Running app UI (new provider pane, REA panel console, approval dialog behaviour, reload) | NOT TESTED | The app window was stopped earlier for low system memory; relaunching needs your go-ahead |
| Confirmed bugs B1–B7 from the audit | Still open | Not reproduced by automated tests (UI-level); scheduled for Gate 3 |
| Frida-based REA tools | NOT TESTED | npm blocked `frida`'s install script (audit P3) |
| Windows installer | NOT TESTED | Gate 4 |

## 6. Gate 3 — fixes and regression run

| Bug | Fix | Verification | Status |
|---|---|---|---|
| B1 Approve button had autofocus (stray Enter could approve) | Focus goes to the dialog itself, once per request; Approve needs an explicit click or Tab | Live app (CDP): focus is on the dialog `DIV`; two real Enter key presses left the dialog open and created no file | FIXED — PASS (live UI) |
| B2 Pending approvals lost on renderer reload | Broker keeps full requests; `approval:pending` IPC; renderer restores the queue on boot | `fixes.test.ts` (pending list, settlement events); live app: reloading the window mid-approval brought the dialog back | FIXED — PASS (unit + live UI) |
| B2b (found while fixing) A dialog stayed open after its task was cancelled | Broker emits `approval:resolved`; renderer closes the dialog | `fixes.test.ts` | FIXED — PASS |
| B3 Re-opened running session showed Send instead of Stop | `openSession` restores `runningIds` | Live app: after a reload mid-task the composer shows **Stop**, status "Waiting for your approval" | FIXED — PASS (live UI) |
| B4 Tool log stored whole file contents, no size limit | Inputs summarized (strings > 300 chars), rotation at 10 MB to `tool-log.1.jsonl` | `fixes.test.ts` | FIXED — PASS |
| B5 No context management | Oldest tool outputs (beyond the 8 most recent) shortened when history exceeds 70 % of the provider's context limit; OpenAI chat, Responses, and Anthropic without thinking. Anthropic with adaptive thinking is not trimmed, because thinking blocks are bound to the exact history | `fixes.test.ts` | FIXED (partial by design) — PASS |
| B6 `.git` protection only at the top level | Any `.git` path segment is refused (submodules, nested repos) | `fixes.test.ts` | FIXED — PASS |
| B7 Usage counters reset on reopen | Usage accumulated on the session record and persisted | `fixes.test.ts` | FIXED — PASS |
| S2 IPC inputs barely validated | Every handler validates types, ranges and enums (`str`, `int`, `obj`, `oneOf`); approvals accept only an explicit `true` | `fixes.test.ts` | FIXED — PASS |

Regression run after all fixes:

| Suite | Tests | Result |
|---|---|---|
| core / e2e / providers / stability | 26 / 4 / 20 / 31 | PASS |
| `fixes.test.ts` (new) | 11 | PASS |
| `rea.runtime.test.ts` (real REA) | 3 | PASS |
| **Total** | **95** | **95 PASS, 0 FAIL** |
| Type check, production build | — | PASS |

Not changed in Gate 3 (documented instead): S5 environment inheritance by agent commands.

Gate 4 progress (in progress):
- Frida install script approved (`allowScripts` in `package.json`); `frida_binding.node` downloaded and **loads on Electron's Node** — PASS.
- Live UI run (isolated user data, REA disabled to save memory on a machine with 0.6 GB free): project open, session, approval dialog with diff, real Enter keys, reload mid-approval — PASS.
- One write in the live run was approved 67 s after the dialog appeared by a click that did not come from the test automation (most likely a manual click in the visible window); the tool log recorded it as `approved: true`, i.e. the approval gate worked.
- Installer build and installed-app test: NOT TESTED yet.

## 7. How to reproduce

```powershell
cd apps\kingagent
npm run typecheck
npm test                                   # 81 tests, REA runtime skipped
$env:KINGAGENT_REA_TEST = "1"; npx vitest run tests/rea.runtime.test.ts   # real REA
npm run build
```

## 8. Gate 4J (2026-12-07)

Base commit `76f83bd` plus the uncommitted Gate 4J changes. Full numbers and commands are in `docs/archive/GATE4J_FINAL_REPORT.md`.

| Command | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm test` | 18 files (14 passed, 4 skipped); 330 tests: **308 passed, 22 skipped (opt-in live), 0 failed**. Baseline at `76f83bd`: 257 passed, 15 skipped. |
| `npm run build` | exit 0 |
| `KINGAGENT_REA_TEST=1 npx vitest run tests/rea.runtime.test.ts` | 4 passed |
| `KINGAGENT_LIVE_OPENCODE=1 KINGAGENT_LIVE_FREELLMAPI_URL=http://127.0.0.1:31415/v1 npx vitest run tests/opencode.live.test.ts tests/freellmapi.live.test.ts` | 5 passed (live, no credentials), 8 skipped (need keys) |

## Agent evaluation

Ten fixed tasks, run with a real model, show whether a change made the agent better or worse: `KINGAGENT_EVAL=1 KINGAGENT_EVAL_MODEL=<model> npx vitest run tests/agentEval.live.test.ts` in `apps/kingagent` (local Ollama by default; see the file header for other providers; paid providers cost money). The checks themselves are tested in the normal suite (`tests/evalTasks.test.ts`). No model has been evaluated yet.
