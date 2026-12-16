# Phase 5.2 — Independent Code Review (Gate J)

A separate, read-only reviewer agent reviewed the final diff. It covered architecture, security, permission boundaries, races, cleanup, error handling and compatibility.

**Verdict: no critical or high findings.** The reviewer traced each action and found that it runs only after all of these:
- approval for that exact action and window
- a check that the target is unchanged (`target === bound`)
- the approval TTL
- a fresh live check and protected-window check

| # | Finding | Severity | Status |
| --- | --- | --- | --- |
| 1 | Evidence capture could overwrite the screenshot of a newly selected target | Medium | **Fixed**, with a test |
| 2 | `/image|vision/` on any provider error turned 429/500 into "unavailable" | Medium | **Fixed**: only HTTP 400/422 with that wording; 429 test added |
| 3 | An expired approval set the session to `failed` and lost the user's target | Medium | **Fixed**: `refuse()` returns to idle (also for `target_changed`); the test asserts the target is kept |
| 4 | E2E script: `taskkill` could throw, an early exit left processes running, the temp dir was kept | Medium | **Fixed** |
| 7 | The vision state stayed `running` after Stop without a reset | Low | **Fixed**: Stop sets `failed (vision_cancelled)`; test added |
| 5 | `guard()` clears the target on window-gone even if the user meanwhile selected another window | Low | Open (pre-existing, narrow) |
| 6 | Evidence capture swallows an abort of the task's own signal; Global Stop is still caught | Low | Open (harmless) |
| 8 | Nothing else reads the shared registry yet; a second `ComputerService` on it would throw on duplicate ids | Low | Open (documented) |

**Compatibility:**
- The `ComputerService` constructor gained an optional last parameter.
- `ComputerSnapshot.vision` is a new required field; its only producer is `snapshot()`.
- The IPC surface is unchanged.

**Performance:** each action makes one extra `check()` UIA round-trip, after approval.
