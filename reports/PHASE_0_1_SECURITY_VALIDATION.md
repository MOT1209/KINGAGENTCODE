# Phase 0.1 — Security Validation

No security boundary was changed in this phase. Existing suites passed on Linux:
- `permissions.test.ts` (35 passed): policy allow/ask/deny, modes, sensitive writes.
- `core.test.ts` (37 passed): tools, approvals, PathGuard workspace boundaries.
- `stability.test.ts` (33 tests, 4 skipped off-Windows): MCP lifecycle, command runner, git, terminal.
- `remote.test.ts` (21 passed): pairing, device scopes, RPC allowlist, WebSocket auth.
- `mcp.remote.test.ts` (31 passed): remote MCP OAuth and registry.
- `freellmapi.security.test.ts` (15 passed).
- Permission ceiling: child agents cannot exceed the parent (orchestrator suites); missing parent fails closed to Plan.
- Denied operations remain denied; integration refuses policy-denied files and read-only agents that changed files.

## Known environment limitation
The 9 git-config refusal tests (review/orchestrator/integration) cannot pass in this sandbox because its git wrapper strips the risky config keys the tests plant. The refusal code path is unchanged and covered on Windows CI. DPAPI secret storage and PowerShell AST hardening are Windows-only (their tests skip off Windows); they are covered by the Windows CI suite, which was green on PR #42. Manual verification inside the packaged Electron app remains NOT VERIFIED.
