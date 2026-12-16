# Phase 5.1 — Pre-Implementation Audit (Gate A)

Baseline: `origin/main` @ `60f4e6f` (PR #55, Phase 5 merged). Branch: `feat/phase-5-1-computer-agent-completion`.
Audited on Windows 11 Pro 10.0.26300.

## 1. What Phase 5 actually contains (verified against code)

Phase 5 added 442 lines in 8 files (`0e40a36`) plus i18n strings and 8 two-line reports.

| File | Content | Wired into the app? |
|---|---|---|
| `src/main/windows/adapter.ts` | `DesktopAdapter` interface; `UnavailableDesktopAdapter`; `ElectronDesktopAdapter` (window list + thumbnail via `desktopCapturer`; UIA/input throw "not bundled") | **No** — imported only by its test |
| `src/main/windows/session.ts` | `ComputerSession` (serialized queue, approver callback, protected check, Stop, verification hook, step limit) + module-level lock | **No** |
| `src/main/windows/policy.ts` | protected-text regexes (ar/en/de), shortcut allowlist, input bounds | **No** |
| `src/main/windows/agents.ts` | `COMPUTER_AGENT_PROFILE`, `registerPhase5Capabilities` | **No** — never called |
| `src/renderer/src/computer.tsx` | `ComputerWorkspacePanel` (status, list, approve/reject, Stop) | **No** — never rendered |
| `src/shared/computer.ts` | types | test only |
| `tests/phase5Computer.test.ts` | 10 unit tests with a fake adapter | — |

Grep evidence: no file outside `src/main/windows/` imports `windows/*`; nothing renders `ComputerWorkspacePanel`; no IPC channel or preload API mentions computer.

### Report claims vs. code
- "Computer Agent profile + roles" — data constants only; not an orchestrator role, not a tool.
- "Computer Workspace UI" — component exists but is not mounted.
- "Electron: sandbox, contextIsolation…; renderer has no OS automation access" — true, trivially (there is no automation path at all).
- "PR opened; not merged" (PHASE_5_FINAL_REPORT) — **outdated**: PR #55 is merged into `main` (`60f4e6f`).
- "Windows 11 validation NOT VERIFIED" — accurate.

## 2. How the real runtime works (where Computer Agent must plug in)

- **Execution engine**: `AgentManager.send` → provider turn → `executeTool()` (`src/main/agent/tools.ts`) for every tool call.
- **ToolRegistry**: `BUILTIN_TOOLS` (`WORKSPACE_TOOLS` + `FILE_TOOLS`), each a `defineTool` with zod schema, `access: read|write` (write tools are not offered in Plan mode).
- **Permission Gateway (enforcing)**: `gate()` in `tools.ts` → `decide()` in `permissionPolicy.ts` → `ApprovalBroker` → renderer approval dialog. Every decision is logged in `ToolLog`. Cancellation resolves pending approvals as denied.
- **Capability Registry** (`core/capabilities.ts`) and `taskPipeline.ts` are metadata-only: **not instantiated anywhere at runtime** for any phase (Phases 1–4 included). The enforcing gateway is `decide()`; Phase 5 capability metadata must stay consistent with it but cannot be "registered" in a live registry that does not exist without inventing a second system.
- **Orchestrator** (`orchestrator/`): delegated agents get tools by role (`roles.ts` → `toolsFor(readOnly)`); least privilege (no MCP by default).
- **ModelRouter**: tier routing between configured providers for delegated agents only. Side requests (titles) use the session's own provider (`titles.ts`), with `ProviderSession.imageInput` telling if images are accepted.
- **Classifier**: `computer_use` domain already recognised (ar/en/de keywords) and shown as a badge in chat.
- **IPC**: `ipc.ts` `handle()` checks the sender (`isTrustedSender`) and validates args (`str`/`int`/`obj`); preload exposes typed `invoke` wrappers. CSP allows `img-src data:`.
- **Settings → Permissions**: `ToolPermissions` (`readFiles, writeFiles, runCommands, mcpTools, git`), normalised in `settings.ts`, capped for subagents in `permissionCeiling.ts`.
- **PowerShell**: `psAst.ts` already runs a fixed helper script via `windowsPowerShell()` + `-EncodedCommand` with `scrubbedEnv()` and `cwd: tmpdir` — the pattern reused for UI Automation.

## 3. Missing features

1. No tool the model can call → Computer Agent unusable from a conversation.
2. No permission-policy operation for desktop actions; no setting to disable computer use.
3. No IPC/preload API; panel not mounted; no screenshot delivery to the renderer.
4. No UI Automation or input at all (click/type/scroll/shortcut/focus/wait/inspect).
5. Window list has id+title only: no process, pid, active flag; no identity revalidation (HWND reuse undetected).
6. No vision analysis.
7. No orchestrator role for a Computer Agent.
8. Status model does not match the required lifecycle (idle/running/awaiting_approval/completed/failed/cancelled).

## 4. Integration blockers / defects found in the Phase 5 session

- `stop()` aborts the controller but `ComputerSession` never resets: after Stop **and** after the step limit the lock check (`status !== completed/failed`) treats a "paused" session as active forever → **lock leak** (second session refused until restart).
- No per-operation timeout; a hung adapter call holds the queue forever.
- Late results: after `stop()` an in-flight adapter promise that resolves still records `executed` and runs verification — **late result mutates a cancelled session**.
- Caller's AbortSignal (agent task cancel) is not combined with the session signal.
- No target binding: any `windowId` can be acted on; nothing prevents the target from changing between approval and execution.
- `capture_screen` with no `windowId` captures `src[0]` — an arbitrary window, possibly a protected one.
- Protected check runs on the caller-supplied `ctx.window`, not on the window actually resolved from the OS.

## 5. Security requirements (hardening)

- All desktop operations through `decide()`; state-changing actions and screen capture **always ask** (cannot be set to allow); `computerUse: deny` disables everything; Plan mode refuses input.
- Protected windows/elements (auth, payment, security, UAC, password fields) blocked before approval and again after re-resolving the live window; password elements refused inside the helper too.
- Target window bound per session; identity = HWND + PID revalidated before every operation.
- Fixed helper script; the model never supplies script text; inputs passed as JSON over stdin, validated (ids numeric, text bounded, keys allowlisted).
- Screen text/vision output returned as **untrusted data** with an explicit marker; never merged into system prompts.
- Typed text redacted in approval dialogs only for token patterns (the user must see what will be typed); never logged into settings.
- Timeouts, step limits, AbortSignal propagation, helper process killed on abort.

## 6. Relevant files

`src/main/windows/{adapter,session,policy,agents}.ts`, `src/shared/computer.ts`, `src/renderer/src/computer.tsx`, `src/main/agent/{tools,toolRegistry,permissionPolicy,manager,titles,psAst}.ts`, `src/main/orchestrator/{roles,orchestrator,modelRouter,permissionCeiling}.ts`, `src/main/{ipc,index,settings,approvals}.ts`, `src/preload/index.ts`, `src/renderer/src/{App,dialogs,settings,brand}.tsx`, `src/shared/{types,agents}.ts`, `src/shared/i18n/{en,de,ar}.ts`.

## 7. Implementation plan (incremental, no rewrite)

1. **Policy**: add `computerUse` permission (default `ask`) and `{kind:"computer"}` operation in `decide()`; `ApprovalKind` `computer`.
2. **Windows layer**: `windows/uia.ts` — fixed PowerShell script using .NET `System.Windows.Automation` + `user32` for list/inspect/focus/click/type/keys/scroll/check, one process per operation, killed on abort/timeout. `WindowsDesktopAdapter` = UIA helper + `desktopCapturer` for pixels (source id `window:<hwnd>:0`).
3. **Session**: fix lifecycle (6 states), combine signals, per-op timeout, ignore late results, release lock on every exit, target binding + identity revalidation, post-action verification (window alive + screenshot).
4. **Service**: one `ComputerService` in main: lock owner (agent session), target, last screenshot, history, change events, Global Stop (also cancels the owning agent task).
5. **Tools**: `computer_observe` (read: list/select/screenshot/inspect/wait) and `computer_act` (write: click/type/key/scroll) in `BUILTIN_TOOLS`, gated by `h.gate()`.
6. **Vision**: one side request to the session's own provider (titles pattern) when it accepts images; zod-validated JSON observations with confidence; marked untrusted.
7. **Orchestrator**: `computer` role (task kind `computer-use`) with the computer tools; lock prevents two agents driving the desktop.
8. **IPC/UI**: `computer:*` channels (validated), preload API, panel mounted as a side panel; ar/en/de, RTL.
9. **Capabilities**: `registerPhase5Capabilities` reflects the real adapter; listed by the panel.

## 8. Test plan

Unit: policy decisions, protected detection, identity mismatch, session lifecycle, cancel races, late results, timeouts, step limit, lock release on all paths, vision parsing/clamping/injection, IPC arg validation. Integration: `executeTool` with the computer tools through the real `gate()`/`ApprovalBroker` (approve/deny/plan/deny-setting), role registration, tool registry. Windows-only (skipped elsewhere): real UIA helper against a Notepad window launched by the test. Regression: full existing suite.

## 9. Risks / compatibility

- PowerShell start-up adds ~0.5–1.5 s per action (acceptable for supervised, approved actions; a persistent helper is a later optimisation).
- `SendKeys`/`SendInput` need the target in the foreground; Windows may refuse `SetForegroundWindow` → reported as failure, not success.
- UIA cannot reach elevated (admin) windows from a non-elevated app (UIPI) → reported honestly.
- Vision requires an image-capable configured provider; otherwise the tool returns the screenshot metadata and says vision is unavailable.
- New `computerUse` setting: old settings files normalise to `ask` (no migration needed).
