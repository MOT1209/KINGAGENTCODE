# Phase 5.2 — Pre-Implementation Audit (Gate A)

**Baseline:** `main` at `b538f4444f7136335417dd031865cba3b1ebde1e` (merge of PR #57, Phase 5.1).
**Branch:** `feat/phase-5-2-computer-agent-hardening`, created from that commit.
**Machine:** Windows 11 Pro 10.0.26300, the same machine later used for Gate D.

## What was inspected

`main/windows/{service,session,adapter,uia,vision,policy,agents}.ts`, `main/agent/builtins/computerTools.ts`, `main/agent/{tools,toolRegistry,permissionPolicy,manager}.ts`, `main/core/{capabilities,taskPipeline}.ts`, `main/orchestrator/{roles,modelRouter,permissionCeiling}.ts`, `main/approvals.ts`, `main/ipc.ts` (computer handlers, `isTrustedSender`), `preload/index.ts`, `renderer/src/computer.tsx`, `main/index.ts` (wiring, `before-quit`), all `reports/PHASE_5*` and `tests/phase5*`.

## Implemented and working (kept as is)

| Area | Evidence |
| --- | --- |
| Tools `computer_observe` (read) / `computer_act` (write, not offered in Plan) in `BUILTIN_TOOLS` | `agent/tools.ts:60`, tests `phase51Computer` |
| Permission Gateway: `decide()` case `computer` (deny setting, Plan refuses input, screenshots + input always ask) | `permissionPolicy.ts:341` |
| One-shot approvals (`ApprovalBroker`: one id, one answer, aborted on task cancel) | `approvals.ts` |
| Desktop lock (one owning agent session), Global Stop cancels the owning task | `service.ts` acquire/stop, `index.ts` `stopOwner` |
| Serialized session queue, per-phase timeouts, window identity re-check, protected-window/element check | `session.ts` |
| IPC sender validation for every handler (`isTrustedSender`), window id validation | `ipc.ts:111,137`, `windowId()` |
| UIA helper killed on abort and on app quit | `uia.ts:255,274`, `index.ts` `before-quit` |
| Computer role for the orchestrator (`computer_observe`, `computer_act`; read-only role gets observe only) | `orchestrator/roles.ts:31` |
| Vision via the session's own provider (no new provider, no hard-coded model), structured + validated output | `vision.ts`, `manager.ts:643` |

## Incomplete or broken (fixed in 5.2)

| # | Finding | Severity | Where |
| --- | --- | --- | --- |
| A1 | **No central CapabilityRegistry exists at runtime.** `registerDocumentCapabilities`, `registerResearchCapabilities`, `registerPhase4Capabilities` are called only in tests; `ComputerService` creates its own isolated `new CapabilityRegistry()`. The Phase 5.1 report's "capability registry reused" was not accurate. | Medium | `service.ts:23` |
| A2 | `CapabilityRegistry.fromToolRegistry` would describe the computer tools as `coding` / `readFiles`/`writeFiles` / low–medium risk: inaccurate metadata. | Medium | `core/capabilities.ts` |
| A3 | An approval was not bound to the window: `selectTarget()` from the panel is not queued, so a window selected while an agent approval waited was the one acted on (`perform` used `this.target`). | **High** | `session.ts` execute/perform |
| A4 | No approval expiry: an answer given long after the request ran against whatever the screen showed then. No re-check of the window (its title could have turned into a sign-in prompt) after approval. | Medium | `session.ts` |
| A5 | Stop during the post-action evidence screenshot: `guard(...).catch(() => lastShot)` swallowed the cancellation, then the status was set back to `idle` and the action reported success after Stop. | **High** | `session.ts` (verification block) |
| A6 | Late results after Stop: `capture_screen`/`inspect_ui` assigned `lastShot`/`elements` inside the adapter call, before `guard()` could drop a post-Stop result. | Medium | `session.ts` perform |
| A7 | A vision result arriving after Stop/reset was still written to the service (`setObservation`). | Medium | `computerTools.ts` |
| A8 | Vision state invisible to the user: failure/unavailability only reached the model; a panel capture kept the old screenshot's observations next to the new screenshot (contradictory UI). | Medium (UX, false-success risk) | `computer.tsx`, `service.ts` |
| A9 | Vision errors not classified (timeout vs provider error vs unsupported model); a provider message could carry secrets. | Low | `vision.ts` |
| A10 | Product described as "AI coding desktop" (root README, `package.json`); Phase 5.1 report still said "PR (not merged)". | Low (docs) | README, package.json, report |

## Not changed

Adapter/UIA helper, policy patterns, IPC surface, orchestrator role/ModelRouter, approval dialog. No duplicate functionality was added; every change extends an existing module. There is no separate application README (`apps/kingagent/README.md` does not exist); the root README is the product README.

## Baseline test state (before any 5.2 change)

`npm run typecheck`: pass. Full `vitest run`: pre-existing environment failures unrelated to the Computer Agent — `phase1Core` "symlink escape" (fails identically on a clean `main` worktree on this machine) and load-sensitive timing tests in `stability`/`composerStage3`/`core` that pass when re-run. See `PHASE_5_2_TEST_RESULTS.md`.
