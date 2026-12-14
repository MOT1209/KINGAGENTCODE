# KINGAGENT — General-Purpose Risk Register (Phase 0)

Baseline: `main` at `535004f`, version `0.3.4`. Severity reflects the general-purpose target, not only today's coding product. "Existing mitigation" cites code/docs inspected in Phase 0.

## Security risks

| ID | Risk | Severity | Existing mitigation | Required action |
|---|---|---|---|---|
| S1 | Prompt injection from web pages, documents, email, MCP results steering the agent | High (grows with research/productivity) | External text tagged as data (`attachments.ts`, system prompt); approvals on actions | Untrusted-content containment design in Phase 2; injection fixtures in tests; external-send always approves |
| S2 | MCP tools unclassified: a "read" server may expose destructive tools | High | Default Ask; per-tool override; server read-only hints not trusted | Capability classification per server/tool, most-restrictive defaults (Phase 1–2) |
| S3 | Claude Code CLI / ACP agents partially bypass KingAgent approvals | High | Mode capping, never `bypassPermissions`; ACP permission routing | Re-review before non-coding domains; document per-provider control level in UI |
| S4 | Approved commands are unsandboxed (full user account) | High | Approval with exact command/cwd; Auto read-only AST classification (`psAst.ts`); env credential filtering (`childEnv.ts`) | Keep default Ask; consider restricted profiles for automation/unattended runs |
| S5 | Auto-mode pattern evasion (obfuscated commands) | Medium | Deterministic rules + real PowerShell AST; high-risk always asks; default mode is Ask-based | Regression corpus of bypass attempts in CI |
| S6 | Credential leakage via logs, errors, redirects, environment | Medium | DPAPI secrets; `redirect:"manual"`; `keyForDraft`; log masking (`toolLog.ts`); env filtering | Extend masking tests to new tool families; audit research/data outputs |
| S7 | Project-supplied instructions/commands/skills steering the model | Medium | Size limits, symlink refusal, user-picked only, approvals still apply | Mark provenance in UI; never auto-run project content in automation |
| S8 | Remote access compromise (stolen device token, LAN attacker) | Medium | Pairing code + desktop confirm, hashed tokens, scopes, allowlist, audit, rate limits | Push-approval hardening; cert UX; live verification on Windows/phone |
| S9 | Unsigned installer / SmartScreen; supply-chain trust | Medium | Pinned lockfile, CodeQL, postinstall patch for REA-bundled `cross-spawn` | Code-signing certificate (Phase 9); track REA upstream fix |
| S10 | `RunAsNode` fuse lets the exe act as Node runtime | Low–Medium | Accepted for REA; no access to running app/DPAPI secrets; debug switches guarded | Revisit if REA packaging changes |
| S11 | Computer control: unintended input, credential capture, UIA spoofing | Critical if built carelessly | Does not exist yet | Layered rollout, always-approve, per-app allowlist, no credential fields, global stop (Phase 5) |
| S12 | Memory privacy: cross-project leakage, false memories, retention | High if built carelessly | Does not exist yet | Provenance, inspect/delete, project boundaries, visible writes (Phase 7) |
| S13 | Voice privacy: hot mic, audio exfiltration | Medium | Mic denied for web content today | Gesture-gated capture, indicator, provider choice explicit (Phase 8) |
| S14 | Document/data parser exploits | Medium | Worker isolation with time/heap limits; capability honesty | Same isolation for writers/OCR/data workers; fuzz fixtures |
| S15 | Browser subsystem attack surface (SSRF, downloads, sessions) | High | Does not exist yet | Isolated partition, no preload, download denial, URL policy (Phase 2) |

## Architectural risks

| ID | Risk | Severity | Mitigation / action |
|---|---|---|---|
| A1 | Workspace = one git repo assumption baked into sessions/IPC/orchestrator | High | Phase 1 root generalization behind existing `resolveInWorkspace`, regression tests |
| A2 | Coding-only `TASK_KINDS`/roles/worktree integration limiting domains | Medium | Domain task model + artifact promotion (Phases 1, 6) |
| A3 | Prompt bloat/conflicts as domain blocks accumulate | Medium | Stable-prefix composition, per-domain snapshot tests |
| A4 | Provider capability differences (tools/vision/audio/context) causing silent failures | Medium | Capability metadata + verified-state routing (Phase 1) |
| A5 | Context trimming losing task-critical facts on long general tasks | Medium | Compaction artifacts, inspectable summaries |
| A6 | Orchestrator complexity/cost runaway (13 agents, token budgets) | Medium | Budgets enforced by scheduler; cost evidence before estimates |
| A7 | Settings schema growth breaking upgrades | Medium | Migrations + tests (existing project rule) |
| A8 | Electron/REA packaging coupling blocking upgrades | Medium | Budget upgrade work in Phase 9; keep REA unmodified |

## Compatibility / product risks

| ID | Risk | Severity | Mitigation / action |
|---|---|---|---|
| C1 | Integrations claimed but not live-verified (Gmail/Drive/Calendar/Slack/…) | High (trust) | Implemented/configured/authenticated/live-verified labels; per-vendor checklists (Phase 4) |
| C2 | Provider terms (coding-plan subscriptions, OpenCode free models) forbidding third-party clients | Medium | Existing terms warnings; never classify free without evidence |
| C3 | Windows-only verification; multi-agent/remote not run in Electron on Windows | Medium | Windows verification gates per phase; fix issue #24 |
| C4 | Documentation drift (stale test counts, modes, multi-agent/file-intelligence status) | Medium | Correction list in capability matrix; docs gate in Phase 9 |
| C5 | Model catalog staleness | Low | Fetch-models flow; Unknown pricing default |

## Performance / maintenance risks

| ID | Risk | Severity | Mitigation / action |
|---|---|---|---|
| P1 | REA startup 15–45 s, installer ~200 MB / ~7,800 unpacked files | Medium | Lazy start already; measure in Phase 9 |
| P2 | Renderer bundle size; dashboard update churn | Low | Existing throttling (250 ms); bundle split candidate |
| P3 | Test suite growth without Windows/live coverage keeping pace | Medium | Per-phase test gates; honest NOT VERIFIED labels |
| P4 | Single-maintainer bus factor across many subsystems | Medium | Role/module boundaries; decision records (this report set) |
| P5 | Dependency weight for writers/OCR/browser/data | Medium | Evaluate per phase; prefer worker-isolated, license-checked additions; update `THIRD_PARTY_LICENSES.md` |

## Open blockers / unknowns

- Baseline checks NOT VERIFIED in Phase 0 (`node_modules` absent; installs forbidden): typecheck/lint/test/build and latest CI status need an authorized run.
- Issue #24 (agent-activity errors) lacks reproduction details; triage before Phase 6.
- PR #40 documentation refresh unmerged; its 728/697 test claim is unverified by this audit.
- No live verification yet for: most cloud providers with real keys, OpenCode/FreeLLMAPI completions, ACP signed-in agents, MCP vendor integrations, agent-driven REA with a real model, multi-agent and remote control inside Electron on Windows 11.
