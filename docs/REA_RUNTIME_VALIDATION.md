# KingAgent — REA Runtime Validation (Gate 4G, Phase 4)

Date: 2026-12-06 · REA: bundled `rea-agents` 7.0.0 · App: installed build B4 (`%LOCALAPPDATA%\Programs\KingAgent-Alking`, published `v0.1.0`) unless noted · Machine: Windows 11 x64, 8 GB RAM (0.6–1.5 GB free during the tests).

Status words: **PASS** · **FAIL** · **BLOCKED** · **NOT TESTED**.

## 1. Lifecycle (code review)

- Launch: `src/rea/main/reaLauncher.ts` runs `rea-agents/scripts/rea.mjs` with the app's own executable and `ELECTRON_RUN_AS_NODE=1` (no system Node needed).
- Connection: `McpManager` (stdio transport) — `initialize` and paged `tools/list` with REA's `startupTimeoutMs` = 180 s; a process exit while connected sets the state to `error`.
- Tool calls: 600 s timeout, reset on progress notifications.
- Shutdown: `before-quit` cancels agents, kills terminals and closes all MCP clients.

## 2. Results

| # | Test | Result | Status |
|---|---|---|---|
| 1 | Opt-in runtime tests (dev, `KINGAGENT_REA_TEST=1`) | 4/4 passed: server start + tool listing, `guided_workflows`, `inspect_artifact` on a real PE, backslash-path call (new) | PASS |
| 2 | Start REA from the packaged app | connected, **274 tools**; ~33 s on the first launch of the session, 6 s on later launches. One earlier launch (B4, Gate 4F, <1 GB free RAM) timed out (`MCP error -32001`) and connected after **Restart** | PASS (with limitation) |
| 3 | Tool discovery | 274 tools with input schemas, incl. 9 Frida tools | PASS |
| 4 | Representative tools | `guided_workflows {action:list}`; `inspect_binary_hardening`, `inspect_pe_load_config`, `inspect_pe_imports`, `inspect_pe_resources`, `inspect_pe_certificates`, `inspect_byte_entropy`, `inspect_native_exports` on `C:/Windows/System32/notepad.exe` → `isError: false` with evidence records | PASS |
| 5 | Invalid arguments | missing `path`, `path: 12345`, malformed `session_id` → structured `invalid_input` errors naming the field; unknown tool → MCP error -32602 with suggestions; no hang | PASS |
| 6 | **Windows backslash paths** | all 14 probed path tools rejected `C:\Windows\System32\notepad.exe` ("must be an absolute local filesystem path") and accepted `C:/Windows/...` | **FAIL → FIXED** (§3) |
| 7 | Server failure | REA process killed → status `error: Server process exited`; a tool call while down fails immediately with "MCP server "rea" is not connected" | PASS |
| 8 | Recovery | **Restart** → connected, 274 tools; tool call works again | PASS |
| 9 | Application restart | relaunch → REA connected in 6 s | PASS |
| 10 | Orphans after normal quit | REA process gone ≤ 5 s after closing the window (checked at 5, 15, 30 s) | PASS |
| 11 | Orphans after app crash | main process force-killed → REA process gone ≤ 5 s (checked at 5, 15, 45 s) | PASS |

## 3. Fix: backslash paths

`src/rea/shared/reaPaths.ts` (new) rewrites absolute Windows paths (`C:\…`, `\\server\…`) to forward slashes in top-level arguments named `path`, `paths`, `program` or `*_path`, for calls to the REA server only (`McpManager.callTool`). Other arguments and relative paths are unchanged.

- Unit tests: 2 in `tests/fixes.test.ts`.
- Real REA: `tests/rea.runtime.test.ts` "accepts a Windows backslash path" — passed.
- **Not yet in an installer:** the published `v0.1.0` (B4) does not contain this fix.

## 4. Frida

| Check | Result | Status |
|---|---|---|
| Native binding | loads in the packaged app (`list_frida_devices` → local, socket, barebone) | PASS |
| Process enumeration | `list_frida_processes` (local) returned processes | PASS |
| Attach + script | `start_frida_session {mode: attach}` on a `ping.exe` started for the test → `load_frida_script` (inline `send(...)`) → `frida_session_status` showed `KINGAGENT_FRIDA_OK x64 pid=…` → `close_frida_session` OK | PASS |
| Spawn mode, `instrument_with_frida`, remote devices, script unload | not run | NOT TESTED |

The remaining Frida tools are not claimed as working beyond what is listed.

## 5. Not covered

- Native decompilers (Ghidra, IDA, Hopper, Cutter): not installed on this machine — **BLOCKED**.
- Agent-driven REA analysis with a live model — **NOT TESTED** (planned for Phase 9).
- Tool timeout (600 s) was not provoked — **NOT TESTED**.

## 6. Files changed in Phase 4

- `apps/kingagent/src/rea/shared/reaPaths.ts` (new)
- `apps/kingagent/src/main/mcp/manager.ts` (applies it for the REA server)
- `apps/kingagent/tests/fixes.test.ts` (+2 tests)
- `apps/kingagent/tests/rea.runtime.test.ts` (+1 opt-in test)
- `docs/REA_RUNTIME_VALIDATION.md` (new)

Default run after the change: **103 tests — 95 passed, 0 failed, 8 skipped** (4 opt-in REA runtime + 4 opt-in live provider). Opt-in REA runtime: 4/4 passed. `npm run typecheck`: exit 0.
