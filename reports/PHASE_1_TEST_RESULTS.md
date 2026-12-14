# Gate 9 — Test Results (Linux, Node 24)

- `npm run typecheck`: exit 0
- `npm run lint`: exit 0
- `npm test`: **701 passed / 9 failed / 30 skipped (740)**. The 9 failures are the known local-environment git-wrapper artifacts from Phase 0.1 (dangerous config keys stripped before `riskyRepoConfig` sees them); they pass on Windows CI. No test weakened.
- `npm run build`: exit 0
- Windows CI, packaged app, manual Electron validation: **NOT VERIFIED** locally; PR CI is the Windows check.
