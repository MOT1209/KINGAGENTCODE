# Phase 5.1 — Test Results

Machine: Windows 11 Pro 10.0.26300, Node from `C:\Program Files\nodejs`, repository path containing spaces. The machine had well under 1 GB of free RAM during this work; that limited what could be run locally (see "Not run").

## Results

| Check | Command | Result |
|---|---|---|
| TypeScript | `npm run typecheck` | **exit 0** (whole project incl. tests). Run before the last small change (`ComputerSession.beginTask`, 5 lines); that change is covered by the test run below, CI re-runs tsc. |
| ESLint | `npx eslint .` | **exit 0**, after all changes |
| Computer Agent + registry tests | `npx vitest run tests/phase5Computer.test.ts tests/phase51Computer.test.ts tests/toolRegistry.test.ts` | **3 files, 52 tests passed** |
| Live Windows UI Automation | `KINGAGENT_LIVE_DESKTOP=1 npx vitest run tests/phase51Uia.live.test.ts` | **5/5 passed** on the real desktop (see WINDOWS_VALIDATION) |
| Live test without the opt-in | `npx vitest run tests/phase51Uia.live.test.ts` | skipped (by design: it moves the mouse) |

## What the tests cover

- **Policy/unit** (`phase5Computer.test.ts`): approval requirements, protected windows in ar/en/de, credential stores, UAC processes, password fields, action validation, shortcut allowlist.
- **Session / regression for cancellation races** (`phase5Computer.test.ts`): approval and refusal, target binding, unknown elements, live title turning protected, handle reuse (`identity_changed`), window closed after an action, Stop during approval, Stop while the adapter is in flight with the late result dropped, caller abort, timeout releasing the queue, approval time not counted in the timeout, serialization, step limit.
- **Runtime integration** (`phase51Computer.test.ts`): tools through `executeTool` with the real `decide()` and `ApprovalBroker`; Plan mode and `computerUse: deny`; approval dialog content and token masking; protected/password blocked before any dialog; schema rejection of invalid ids, forbidden keys and unknown actions; desktop lock between tasks; Global Stop during an approval cancelling the owning task; authorised target kept for the next task; panel actions; snapshots without image bytes; vision parsing, clamping, prompt-injection content kept as untrusted data and never acted on; "vision unavailable" reported; Computer role/tier/classifier; `capPermissions`; IPC window-id validator; panel rendering in en/de/ar.
- **Registry invariants** (`toolRegistry.test.ts`): tool order, Plan mode does not offer `computer_act`, standard roles never receive computer tools.

## Not run locally (honest gaps)

- **Full default suite (`npm test`)**: two attempts did not complete. The first was distorted by the machine sleeping overnight (tests reported 10,000+ s timeouts in git/MCP/orchestrator files); the second was stopped by the host because memory was critically low. Before any change, the baseline on `main` already failed 18 tests in this checkout for environmental reasons (path with spaces → module not found, git timeouts, symlink EPERM). The path-with-spaces cause is fixed in `vitest.config.mts` (same fix as branch `fix/provider-settings-save-key`). The failures seen in the distorted run are in files Phase 5.1 does not touch (git, MCP stability, orchestrator worktrees, symlinks). **The Windows CI job is the authoritative full run.**
- `npm run build`, REA runtime test, `electron-builder --dir` and `check-packaged.mjs`: not run locally (memory); run by CI on the PR.
