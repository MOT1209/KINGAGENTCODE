# Phase 3 Test Results

Baseline main 8208e43. No REA changes, no version change (0.3.4). Windows/packaged app NOT VERIFIED locally; Windows CI is the deciding check.

Commands (apps/kingagent): `npx tsc --noEmit` exit 0; `npm run lint` exit 0; `npm run build` exit 0; `npx vitest run tests/phase3Documents.test.ts` 14/14 passed; `npm test` **738 passed / 9 failed / 30 skipped of 777**. The 9 failures are the known Linux environmental git-config-wrapper failures (riskyRepoConfig) that pass on Windows CI; no test weakened or deleted. Skipped: 30 pre-existing (live/provider suites).
