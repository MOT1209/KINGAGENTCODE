# Phase 0.1 — CI Failure Analysis

## CI run 49362503889 (Windows)
- TypeScript: passed. ESLint: passed. Tests: **1 failed of 728** (703 passed, 24 skipped, 38/39 files). Build/packaging: skipped because tests failed.
- Failing test: `tests/orchestrator.recovery.test.ts > dashboard data and controls > cancel and cancel-all work on the whole subtree and release the agents`, line 336: `await waitFor(() => expect(w.runner.n).toBe(2))` — received `1`.

## Root cause
`runner.n` increments in `createChild`, which `Orchestrator.execute` calls only **after** `worktrees.create()` finishes. Two parallel agents therefore ran `git worktree add` concurrently against the same repository. Concurrent worktree mutations contend on shared `.git` locks; on Windows (antivirus, slower git processes) one creation can fail or stall past the 15 s `waitFor` timeout, so the second agent never starts and the count stays 1. This is a real concurrency bug, not only a flaky assertion: a parallel agent could fail to start in the product.

## Fix
- `WorktreeManager` now serializes mutating operations (`create`/`remove`, incl. prune) per repository through a promise queue; reads stay parallel. (`apps/kingagent/src/main/orchestrator/worktrees.ts`)
- Regression test: concurrent create/remove of 4 worktrees (`tests/orchestrator.test.ts`).
- Shared test `waitFor` timeout raised 15 s → 30 s (test timeout is 90 s), because serialized creation makes the second agent legitimately wait for the first one's git processes. No assertion was weakened.

## Local reproduction (Linux, Node 24.22.1)
The recovery suite passes locally before and after the fix (13/13), including the cancel/cancel-all test. The Windows lock contention itself was not reproduced locally; verification was Windows CI on PR #42, which was green (typecheck/test/build and CodeQL passed, CodeRabbit skipped) and the fix merged to `main` at `ee02e54`.
