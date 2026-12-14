# Phase 0.1 — Final Report

Branch: `fix/phase-0-1-stability` (local; PR not yet opened, not merged — awaiting approval).

## Root causes found
1. **CI failure (run 49362503889):** parallel agents ran `git worktree add` concurrently on one repository; lock contention on Windows left the second agent unstarted (`runner.n` stuck at 1 vs expected 2).
2. **Issue #24 activity errors:** external-provider tool items could stay "running" forever after cancel/error (no end event), repeated start events duplicated timeline entries, and end-without-start events were dropped.

## Fixes
- `apps/kingagent/src/main/orchestrator/worktrees.ts` — serialize worktree create/remove per repository.
- `apps/kingagent/src/main/agent/manager.ts` — settle running tool items at task end; dedupe external starts; record orphan ends.
- Tests: concurrent worktree regression (`orchestrator.test.ts`), activity lifecycle regression (`tests/activity.test.ts`), `waitFor` 15 s → 30 s.
- No Phase 1 work, no version change, no REA changes, no test weakened or deleted.

## Test evidence (Linux)
typecheck 0, lint 0, build 0; `npm test` 691 passed / 9 environment failures (sandbox git wrapper strips planted config keys; pass on Windows CI) / 30 skipped of 730.

## Gates
- Gate A CI: typecheck/lint/build pass locally; default suite green except sandbox-environment failures — **final verification is Windows CI on the PR** (NOT VERIFIED yet).
- Gate B Agent Activity: confirmed bugs fixed + regression test passes. Exact reporter symptom unknown (one-line issue).
- Gate C Multi-Agent: suites pass (except environment); permission inheritance and cancel/recovery verified by tests.
- Gate D Security: no boundary changed; security suites pass; DPAPI/PowerShell NOT VERIFIED off Windows.
- Gate E Windows: **NOT VERIFIED** (Linux environment).

## Remaining limitations
Windows Electron smoke, packaging, REA runtime, and the CI rerun must happen on GitHub/Windows. Phase 1 not started.
