# Phase 0.1 — Multi-Agent Validation

Validated by the existing suites on Linux (full run: see PHASE_0_1_TEST_RESULTS.md):
- `orchestrator.test.ts` (40 tests, 1 environment failure — see below): hierarchy caps (13), permission ceiling (child never exceeds parent; capMode/capPermissions), scheduler, file locks, worktree isolation, **new concurrent worktree create/remove regression**.
- `orchestrator.run.test.ts` (24 passed): parent/child lifecycle, delegation, cancellation, integration tools only for main.
- `orchestrator.recovery.test.ts` (13 passed): crash recovery, interrupted agents, dashboard controls, cancel/cancel-all subtree, retry cap, pause/resume.
- `orchestrator.manager.test.ts` (7 passed): manager integration, permission inheritance re-checked per operation, missing parent fails closed (Plan).
- `orchestrator.integration.test.ts` (17 tests, 3 environment failures): integration review, denied files refused, read-only agents that changed files refused.

## Change made
Worktree mutations serialized per repository (CI root-cause fix). No architecture redesign.

## Environment failures (not product bugs)
3 integration tests + 1 worktree test assert refusal when an agent adds a git filter to config. In this sandbox `/usr/bin/git` is a wrapper (`hatch-git`) that strips untrusted config keys on write, so the risky key never lands and `riskyRepoConfig` correctly returns []. These tests pass on Windows CI (only 1 unrelated failure in run 49362503889).

## NOT VERIFIED
Manual multi-agent run inside Electron on Windows 11, and worktree cleanup under real antivirus file locking, were not done. Automated coverage is verified: the orchestrator suites, including the concurrent-worktree regression, passed on Windows CI for PR #42 (merged to `main` at `ee02e54`).
