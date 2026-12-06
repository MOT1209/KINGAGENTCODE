# KingAgent — Final Stabilization Audit (Gate 1)

Audit of commit `90c730d` on `main` (https://github.com/MOT1209/KINGAGENTCODE), 2026-12-05. Scope: the whole repository (≈7,700 lines of TypeScript in `apps/kingagent/src`, tests, build and packaging config, docs). No code was changed in this phase.

Status words: **PASS** = exercised and worked; **FAIL** = exercised and broken; **BLOCKED** = cannot be exercised here; **NOT TESTED** = not exercised yet. "Code review" means confirmed by reading the code, not by running it.

> **Status update (Gate 4B):** B1–B7 and S2 were fixed in Gate 3 (commit `db3c5f9`). Evidence per bug is in `docs/TEST_RESULTS.md` §6: B2, B4–B7 and S2 by automated tests; B1, B2 and B3 also in the running app (live UI test). REA tool execution, listed below as not observed, was verified in Gate 2 (`rea.runtime.test.ts`). Packaging risks P1 (installer never built) and P3 (Frida) were resolved in Gate 4; P2, P4–P7 remain (see `docs/KNOWN_LIMITATIONS.md`). The tables below are the original Gate 1 findings, kept unchanged for traceability.
>
> **Status update (Gate 4G, 2026-12-06):** user data now lives in `%APPDATA%\KingAgent-Alking` (not `%APPDATA%\KingAgent` as in the Persistence row below) and the app installs to `%LOCALAPPDATA%\Programs\KingAgent-Alking` — changed in `75b0db8`/`85bb2b9`. Current test totals: 108 (100 default + 8 opt-in), see `docs/TEST_RESULTS.md`. Gate 4G security changes: `docs/SECURITY_REVIEW.md` §9.

## 1. Architecture as implemented

| Area | Where | Notes |
|---|---|---|
| Main process | `src/main/index.ts` | Single-instance lock, splash, main window, menu, wiring of all services. |
| Preload | `src/preload/index.ts` | One `contextBridge` object `window.king`; every call is an `ipcRenderer.invoke` on a named channel; event subscriptions limited to 7 channels. |
| Renderer | `src/renderer/src/*` | React 19, no router; Welcome, Explorer, Sessions, Git, REA, MCP, Logs panels, chat, activity panel, dialogs. |
| Agent | `src/main/agent/manager.ts`, `tools.ts`, `systemPrompt.ts` | Sequential tool loop, plan/build modes, 80-turn cap, transcript persisted after each task. |
| Providers | `src/main/agent/providers/*` | Anthropic SDK (with base URL), OpenAI Chat Completions, OpenAI Responses, Claude Code CLI, ACP; ~50 presets in `src/shared/providerCatalog.ts`. |
| REA | `src/rea/*` | Bundled `rea-agents@7.0.0` started as an MCP server on Electron's Node runtime (`ELECTRON_RUN_AS_NODE`). |
| MCP | `src/main/mcp/manager.ts` | Official SDK stdio client; reconcile with settings; per-tool enable/permission. |
| Files & workspace | `src/main/pathGuard.ts`, `workspace.ts` | realpath-based confinement to the open folder; `.git/` writes refused. |
| Commands | `src/main/commandRunner.ts` | PowerShell, timeout (≤10 min), process-tree kill on cancel. |
| Terminal | `src/main/terminal.ts` | node-pty/ConPTY, user-driven (no approval by design). |
| Git | `src/main/git.ts` | status, diff (incl. untracked), log, discard, local commit; never pushes. |
| Persistence | `settings.ts`, `sessions.ts`, `toolLog.ts` | `%APPDATA%\KingAgent`: settings.json, DPAPI secrets.json, sessions/*.json, logs/tool-log.jsonl. |
| Packaging | `electron-builder.yml` | NSIS x64, `asar: false`, icons, license page, REA notices. |

## 2. Is REA genuinely used at runtime?

Yes, by code and by observation:

- `settings.ts` always contains the built-in server `rea` (sentinel command `kingagent:bundled-rea`); `reaLauncher.resolveLaunch` turns it into `KingAgent.exe <node_modules>/rea-agents/scripts/rea.mjs mcp` with `ELECTRON_RUN_AS_NODE=1`.
- `index.ts` calls `mcp.reconcile()` at startup, so REA starts with the app; `agent/manager.ts` offers REA's tools to the model (`mcp__rea__*`), with tool search on Anthropic and the `REA_CORE_TOOLS` subset elsewhere; `systemPrompt.ts` adds REA guidance when REA tools are present.
- Observed during development: the bundled server connected in ~45 s and listed **274 tools**; the running app showed "REA · 274 tools".
- **Not yet observed:** a REA tool *executing* (manual console or agent-driven). Gate 2 must run at least one REA tool end to end.

## 3. Verified working features (from earlier runs)

| Feature | Evidence | Status |
|---|---|---|
| TypeScript strict type check | `tsc --noEmit` clean | PASS |
| Production build (main, preload, renderer) | `electron-vite build` | PASS |
| Unit + integration tests | 50/50 Vitest tests | PASS |
| App launch, splash, welcome screen, branding | screenshot via CDP | PASS |
| REA server start + tool discovery on Electron's runtime | probe script and app status bar | PASS |
| Agent loop: read → edit (approved, diff) → run tests → report | `agent.e2e.test.ts` (scripted model) | PASS |
| Decline path, plan mode, cancel during approval | `agent.e2e.test.ts` | PASS |
| Path confinement, `.git` protection, deny/ask/allow gates | `core.test.ts` | PASS |
| DPAPI-style secret storage never returned to renderer | `core.test.ts` (fake cipher) | PASS |
| OpenAI Responses tool round trip, model listing | `providers.test.ts` | PASS |
| ACP agent through the loop (approval with diff, plan refusal, permission setting) | `providers.test.ts` (scripted agent) | PASS |
| ACP handshake with a real agent (opencode 2.2.6) | `initialize` matched; `session/new` failed (agent not signed in) | PASS (handshake only) |

Everything above that depends on a model used a **scripted** server or agent; no real paid model has been called.

## 4. Incomplete features

| Feature | Status |
|---|---|
| Real model calls (Anthropic, OpenAI, Gemini, …) | NOT TESTED — no API key on this machine |
| Claude Code CLI provider in the app | NOT TESTED |
| REA tool execution (console or agent) | NOT TESTED |
| Integrated terminal in the running app | NOT TESTED |
| Git discard/commit from the UI | NOT TESTED (git functions only partly unit-tested) |
| New provider UI (catalog, fetch models, detect local) in the running app | NOT TESTED — app not relaunched since it was added |
| Context-window management for long sessions | Missing: history grows without trimming or compaction |
| MCP reconnect after a server crash | Manual only (Restart button); no automatic retry |
| Windows installer | NOT TESTED — never built |
| ESLint | Not configured (no lint script) |
| UI end-to-end tests | Missing (no Playwright/Spectron suite) |

## 5. Confirmed bugs (by code review)

| # | Severity | Bug | Location |
|---|---|---|---|
| B1 | High (safety) | The **Approve** button has `autoFocus`. If the user is typing (e.g. pressing Enter in the composer) when an approval dialog opens, the keypress can approve a file change or command unintentionally. | `renderer/src/dialogs.tsx:86` |
| B2 | High | Pending approvals are lost if the renderer reloads (View → Reload, crash recovery): the main process keeps waiting, the dialog never reappears, the agent hangs until cancelled. There is no IPC to fetch pending requests. | `approvals.ts` (has `pendingIds()` but no channel), `App.tsx` boot |
| B3 | Medium | Re-opening a session whose task is still running sets the status but not `runningIds`, so the UI shows **Send** instead of **Stop**; the task cannot be stopped from the UI and sending fails with "already working". | `renderer/src/App.tsx:175-181` |
| B4 | Medium (privacy/disk) | The tool log truncates `output` but stores `input` in full: every `write_file` puts the whole file content into `tool-log.jsonl`, which also has no size limit or rotation. | `main/toolLog.ts` |
| B5 | Medium | No context management: very long sessions eventually exceed the model's context window and fail with a provider error. | `agent/manager.ts`, providers |
| B6 | Low | `.git` write protection only covers the top-level `.git/`; nested repositories' `.git` folders (submodules) are writable through agent tools (still approval-gated). | `pathGuard.ts assertWritable` |
| B7 | Low | Usage counters reset when a session is reopened; they show per-view, not per-session totals. | `App.tsx openSession` |

## 6. Security concerns

| # | Concern | Assessment |
|---|---|---|
| S1 | Electron hardening | Good: `sandbox`, `contextIsolation`, no `nodeIntegration`, strict CSP, navigation/new-window blocked, permission requests denied. |
| S2 | Renderer is a trusted boundary | Any code in the renderer can change settings (including permissions to "allow", MCP/ACP commands), run MCP tools via the REA console channel, and type into terminals. Acceptable because only bundled local UI is loaded, but IPC arguments are barely validated (3 type checks in `ipc.ts`). Recommend schema validation on IPC inputs. |
| S3 | Approval bypass | None found in agent paths: writes, commands and MCP calls all go through `gate()`; ACP permission requests go through `externalApproval()`. Claude Code CLI provider bypasses KingAgent approvals by design (documented; Claude Code's own `--permission-mode` applies). B1 weakens the dialog. |
| S4 | Secrets | Keys stored with DPAPI; refused when encryption is unavailable; never sent to the renderer; third-party Anthropic-compatible URLs never receive `ANTHROPIC_API_KEY`. MCP server `env` values are stored in plain settings (labelled in UI). |
| S5 | Environment inheritance | Agent commands, MCP servers and ACP agents inherit KingAgent's environment, including any `*_API_KEY` variables. An approved command could print them. Document; consider an env allow-list. |
| S6 | Logs | B4: file contents in logs. |
| S7 | Path traversal | `resolveInWorkspace` canonicalizes symlinks/junctions and rejects escapes (tested). Residual TOCTOU between check and write is theoretical. |

## 7. Missing tests

- MCP manager lifecycle against a real stdio MCP server (connect, list, call, crash, restart).
- REA tool execution through `McpManager.callTool`.
- `commandRunner` timeout and cancel (process-tree kill) on Windows.
- `git.ts` diff/discard/commit on a temp repository.
- Anthropic provider `runTurn` against a mock Messages stream (tool use, refusal, max_tokens, pause_turn).
- Claude Code CLI provider spawn path.
- Session restore after restart with provider-native state.
- IPC handlers (path confinement through the IPC layer).
- Renderer/UI smoke tests.

## 8. Build and packaging risks

| # | Risk |
|---|---|
| P1 | The installer has never been built; `electron-builder` must download NSIS and winCodeSign tools (slow network here). |
| P2 | `asar: false` ships `node_modules` loose, including `rea-agents` and its dependencies: large installer and long install time. |
| P3 | npm 11 blocked install scripts: **`frida@17.23.2`** (REA dependency — Frida-based REA tools will likely fail until approved) and `electron-winstaller` (unused by the NSIS target). Electron's own download script was also skipped and run by hand. |
| P4 | REA depends on Electron's `RunAsNode` fuse staying enabled; enabling fuse hardening later would silently break REA. |
| P5 | Native modules (`@lydell/node-pty`, `@napi-rs/lzma`) use prebuilt binaries; not yet verified from an installed copy. |
| P6 | No code signing configured (SmartScreen warnings). |
| P7 | Docs cite `rea.tools` as REA's site; the task brief names `https://rea.best/`. Needs verification before publishing docs. |

## 9. Gate 1 conclusion

The architecture is complete and REA is wired in genuinely (server start and tool discovery observed). The main gaps are runtime verification with real models, REA tool execution, the installer, and seven confirmed bugs (two high: B1 accidental approval, B2 lost approvals after reload). Recommended Gate 2: run type check, tests, build, a REA tool execution test, and new tests for MCP/command runner/git, then record results in `docs/TEST_RESULTS.md`.
