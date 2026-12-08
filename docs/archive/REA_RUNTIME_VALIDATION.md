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
| 1 | Opt-in runtime tests (dev, `KINGAGENT_REA_TEST=1`) | 4/4 passed: server start + tool listing, `guided_workflows`, `inspect_artifact` on a real PE, `inspect_binary_hardening` with a native backslash path | PASS |
| 2 | Start REA from the packaged app | connected, **274 tools**; ~33 s on the first launch of the session, 6 s on later launches. One earlier launch (B4, Gate 4F, <1 GB free RAM) timed out (`MCP error -32001`) and connected after **Restart** | PASS (with limitation) |
| 3 | Tool discovery | 274 tools with input schemas, incl. 9 Frida tools | PASS |
| 4 | Representative tools | `guided_workflows {action:list}`; `inspect_binary_hardening`, `inspect_pe_load_config`, `inspect_pe_imports`, `inspect_pe_resources`, `inspect_pe_certificates`, `inspect_byte_entropy`, `inspect_native_exports` on `C:/Windows/System32/notepad.exe` → `isError: false` with evidence records | PASS |
| 5 | Invalid arguments | missing `path`, `path: 12345`, malformed `session_id` → structured `invalid_input` errors naming the field; unknown tool → MCP error -32602 with suggestions; no hang | PASS |
| 6 | Windows backslash paths | REA accepts `C:\Windows\System32\notepad.exe` (direct MCP call without rewriting, and in the installed app B5). The original Phase 4 result ("rejected") came from a broken probe script — see §3 | PASS |
| 7 | Server failure | REA process killed → status `error: Server process exited`; a tool call while down fails immediately with "MCP server "rea" is not connected" | PASS |
| 8 | Recovery | **Restart** → connected, 274 tools; tool call works again | PASS |
| 9 | Application restart | relaunch → REA connected in 6 s | PASS |
| 10 | Orphans after normal quit | REA process gone ≤ 5 s after closing the window (checked at 5, 15, 30 s) | PASS |
| 11 | Orphans after app crash | main process force-killed → REA process gone ≤ 5 s (checked at 5, 15, 45 s) | PASS |

## 3. Correction

**Correction (Gate 4G, Phase 9):** the Phase 4 finding "REA rejects Windows backslash paths" was wrong. The probe script lost its backslashes when the shell wrote it, so REA received malformed strings (e.g. `C:WindowsSystem32` + a newline). A direct MCP call with a correct path `C:\Windows\System32\notepad.exe` (31 characters) and no KingAgent rewriting returned `isError: false`. The path-rewriting code added in Phase 4 was removed again; the real-REA test that passes a native backslash path is kept as a regression guard.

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

## 6. Files changed (net, after the Phase 9 correction)

- `apps/kingagent/tests/rea.runtime.test.ts` (+1 opt-in test: native backslash path)
- `docs/archive/REA_RUNTIME_VALIDATION.md` (new)

Default run after the correction: **106 tests — 98 passed, 0 failed, 8 skipped** (4 opt-in REA runtime + 4 opt-in live provider). Opt-in REA runtime: 4/4 passed. `npm run typecheck`: exit 0.
