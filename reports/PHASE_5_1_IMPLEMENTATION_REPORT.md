# Phase 5.1 — Implementation Report

Branch `feat/phase-5-1-computer-agent-completion` (from `main` @ `60f4e6f`). Starting point and defects: `PHASE_5_1_PRE_IMPLEMENTATION_AUDIT.md`.

## What changed, by gate

### Gate B — runtime integration (reuse, no parallel system)

| Existing component | How the Computer Agent uses it |
|---|---|
| ToolRegistry (`defineTool`, `BUILTIN_TOOLS`) | Two new tools in `agent/builtins/computerTools.ts`: `computer_observe` (read), `computer_act` (write ⇒ hidden in Plan). |
| AgentManager | Unchanged loop; `ToolContext.vision` added (side request to the session's own provider). The task's `done` event releases the desktop lock. |
| Permission Gateway (`gate` → `decide` → `ApprovalBroker`) | New operation kind `computer`; new setting `computerUse` (default `ask`); approval kind `computer` in the standard dialog. No second approval system. |
| Orchestrator / roles / TaskGraph | New role `computer` (task kind `computer-use`), the only role with these tools; other roles unchanged. |
| ModelRouter | `computer-use` → `balanced` tier. |
| Capability Registry | `ComputerService` registers the Phase 5 capability metadata through the existing `registerPhase5Capabilities`; no new registry. |
| Settings / permission ceiling | `computerUse` normalised (old settings ⇒ `ask`) and capped for subagents. |

### Gate C — Windows automation

- `windows/uia.ts`: one fixed PowerShell script (UI Automation + `user32`), run as a persistent helper fed JSON lines, serialized, killed on abort/quit (`disposeUia` on `before-quit`). Ops: list, check, inspect (≤300 elements), focus, click (Invoke → Toggle → SelectionItem → mouse fallback), type (SendKeys with escaping + ValuePattern verification), keys (allowlist), scroll.
- `windows/adapter.ts`: `WindowsDesktopAdapter` (id/pid validation, shortcut allowlist mapping) and screenshots via Electron `desktopCapturer` for the exact window (`window:<HWND>:0`); `UnavailableDesktopAdapter` elsewhere.
- `windows/vision.ts`: optional analysis by the configured provider (only if it accepts images), JSON validated/clamped with zod, 60 s timeout.

### Gate D — security

See `PHASE_5_1_SECURITY_REVIEW.md`. Policy additions in `windows/policy.ts`: credential stores and UAC processes protected, `wait` bounds, window-id validation, `approvalRequired` (list/wait only follow the setting).

### Gate E — Global Stop and lifecycle (`windows/session.ts`, `windows/service.ts`)

States idle → running → awaiting_approval → completed / failed / cancelled. Fixed audit defects: lock leak after Stop (lock is now owned by an agent session and released on `done` or Stop), no timeout (30 s per phase, approval excluded), late results after Stop (dropped), uncombined signals (`AbortSignal.any` of Stop, task and timeout), no target binding (authorised target, HWND+PID re-validated), capture of the wrong window (per-HWND source), protected check on caller data (now on the live title). Stop also cancels the owning agent task.

### Gate F — Computer Workspace UX

Side panel *Computer* (`renderer/src/computer.tsx`): status, steps, owner, pending approval, current step, target with Capture, screenshot, observations (marked untrusted, confidence, warnings), windows list with Refresh/Select, history, error, Stop (never disabled), New session after Stop, unavailable notice. Strings in en/de/ar (RTL handled by the existing provider). Settings → Permissions → *Computer use*.

### Gate G — tests

`tests/phase5Computer.test.ts` (rewritten for the new session API), `tests/phase51Computer.test.ts` (runtime integration through `executeTool` and the real gate), `tests/phase51Uia.live.test.ts` (live, opt-in), `tests/support/fakeDesktop.ts`, `tests/fixtures/uiaFixture.ps1`; `tests/toolRegistry.test.ts` updated for the two new tools. Results: `PHASE_5_1_TEST_RESULTS.md`.

## Files

New: `main/agent/builtins/computerTools.ts`, `main/windows/{uia,service,vision}.ts`, tests listed above, `reports/PHASE_5_1_*.md`.
Changed: `main/windows/{adapter,policy,session}.ts`, `shared/computer.ts`, `main/agent/{tools,manager,permissionPolicy}.ts`, `main/{index,ipc,settings}.ts`, `main/orchestrator/{roles,orchestrator,modelRouter,permissionCeiling}.ts`, `shared/{agents,types}.ts`, `preload/index.ts`, `renderer/src/{App,computer,dialogs,settings}.tsx`, `styles.css`, i18n en/de/ar, docs and reports.
Removed: `ElectronDesktopAdapter` and `acquire/releaseComputerSession` (unused Phase 5 code, replaced by the service lock).

Not changed: REA, providers, file tools, remote control (phones cannot reach `computer:*`), persisted data formats other than the optional `computerUse` setting.

## Deliberately not done

- No OCR or local vision model (vision uses the configured provider only).
- No coordinate-based clicking requested by the model (clicks target inspected elements; the mouse is only a fallback for an element's own centre).
- No multi-window workflows in one task (one authorised target at a time).
- No remote (phone) control of the desktop.
