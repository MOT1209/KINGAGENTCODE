# Phase 5.2 — Test Results (Gate I)

| Check | Command | Result |
| --- | --- | --- |
| TypeScript | `npm run typecheck` | pass |
| ESLint | `npm run lint` | pass (0 problems) |
| Computer Agent (5, 5.1, 5.2) | `vitest run tests/phase5*.test.ts` | **67 / 67 pass** (5.2 adds 25 tests) |
| Full suite | `vitest run` (52 files) | 830 passed, 29 skipped, 2 failed. `phase1Core` symlink escape **fails identically on a clean `main` worktree**, because creating symlinks is not permitted on this machine. `stability › command runner` fails on timing under load; it passes alone and on `main`. |
| Production build + packaging | `npm run dist:dir` | pass |
| Packaged smoke | `node scripts/check-packaged.mjs release/win-unpacked` | Packaged app: OK |
| Windows 11 packaged E2E | `node scripts/e2e-computer-packaged.mjs` | 17/18 recorded; the one failing check is a harness self-match (see `PHASE_5_2_WINDOWS_E2E_VALIDATION.md`) |
| REA runtime | packaged smoke (REA starts from `app.asar.unpacked`, 274 tools) | pass |

## New regression tests (`tests/phase52Computer.test.ts`)

- **Registry:** shared injection and accurate metadata; a delegated role discovers and executes the tools through `executeTool`.
- **Approval binding:**
  - the target changes while the approval waits;
  - TTL expiry leaves the session idle and keeps the target;
  - the window turns into a sign-in prompt;
  - a rejection is not reused.
- **Stop races:**
  - queued operations never start;
  - a late screenshot is dropped;
  - Stop during evidence capture stays cancelled;
  - evidence from the old window does not replace a new target;
  - Stop during vision shows failed;
  - a late vision result is dropped;
  - the lock is released.
- **Vision** (real provider stack against a local HTTP server):
  - success with an image;
  - missing provider;
  - unsupported model;
  - a 429 stays a provider error;
  - invalid reply;
  - timeout;
  - provider error without the key;
  - cancel.
- **UI:** the vision state is shown in en/de/ar; observations appear only when vision completed.

One existing test was adjusted without weakening it: `phase5Computer › identity changed`. It counted the adapter's `check()` calls, and the new post-approval re-check adds one. It now flips the window identity after setup; its assertions are unchanged.

CI and CodeQL: see the pull request.
