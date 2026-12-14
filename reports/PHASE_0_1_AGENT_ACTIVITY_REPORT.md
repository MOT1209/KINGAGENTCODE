# Phase 0.1 — Agent Activity Report (Issue #24)

Issue #24 («في اخطاء بل قسم نشط الوكيل») has a one-line body, so the whole activity path was audited: `AgentManager` transcript tool items → renderer activity panel (`chat.tsx` `ActivityPanel`) and the in-composer activity strip, external-tool events (Claude Code CLI / ACP), cancellation and error paths.

## Confirmed bugs fixed (`src/main/agent/manager.ts`)
1. **Tool stuck "running" forever.** External providers may never send a tool end event when cancelled or erroring mid-tool; the activity timeline kept a spinning "running" item and the panel never settled. Fix: `settleRunningTools()` in the `send` finally path marks every still-running tool item as `error` with an explanatory output (cancelled vs ended).
2. **Duplicate timeline entries.** A repeated external `start` event for the same id pushed a second item. Fix: dedupe by id.
3. **Missing timeline entries.** An external `end` event without a start was silently dropped. Fix: record it as a finished call.

## Verified correct by inspection/tests
- Internal tools always settle via `executeTool` outcome (ok/error/denied) and are updated in place, in order.
- Cancelled queued tool calls are reported as errors to the provider and never shown running.
- Activity counts (ok/failed/denied) derive from the same transcript items; ordering is transcript order.
- Regression test: `tests/activity.test.ts` seeds a running external tool, ends the task in error, and asserts the item settles to `error` and the session is not running.

## Not verified
Live Electron UI on Windows was NOT VERIFIED manually (this work ran in a Linux environment); the regression test passed locally and in the green Windows CI on PR #42 (merged to `main` at `ee02e54`). The exact symptom the reporter saw is unknown because the issue body is one line — if it persists, a screenshot/steps are needed. See the Issue #24 recommendation in `reports/PHASE_0_1_CLOSEOUT.md`.
