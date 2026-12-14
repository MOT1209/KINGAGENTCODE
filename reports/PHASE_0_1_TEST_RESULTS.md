# Phase 0.1 — Test Results

Environment: Linux (not Windows), Node v24.22.1, npm 10.9.4. Dependencies installed with `npm ci` (572 packages, exit 0). Branch `fix/phase-0-1-stability` from `main` 71f986a.

| Command | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0 |
| `npm test` (before fixes) | 689 passed, **9 failed**, 30 skipped (728) |
| `npm test` (after fixes) | 691 passed, **9 failed**, 30 skipped (730; +2 new tests) |
| `npm run build` | exit 0 (renderer/main/preload built) |
| Targeted: `orchestrator.recovery` + `orchestrator` | 52 passed, 1 environment failure |
| Targeted: `activity` + `agent.e2e` | 12 passed |

## The 9 local failures are environmental
All 9 are git-config refusal tests (`review.test.ts` ×5, `orchestrator.integration.test.ts` ×3, `orchestrator.test.ts` ×1). This sandbox's git is a wrapper that strips untrusted `.git/config` keys (e.g. `filter.evil.clean`) when tests plant them, so `riskyRepoConfig` sees a clean config. Verified manually: `git config filter.evil.clean ...` is dropped with a `hatch-git` notice. On Windows CI these tests pass (run 49362503889 had exactly 1 failure, the cancel test fixed here).

## Skipped (not passed)
30 skipped: live providers, real REA runtime (runs in CI), Windows/PowerShell-only tests.

## NOT VERIFIED
Manual verification inside Electron on Windows 11 (launch/smoke, packaging/installer) was not done. Automated Windows verification is complete: Windows CI on PR #42 was green (typecheck/test/build, CodeQL; CodeRabbit skipped) and the branch merged to `main` at `ee02e54`. REA runtime was not run locally in this phase (it runs in CI).
