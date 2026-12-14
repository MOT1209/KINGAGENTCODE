# KINGAGENT — General-Purpose Phase Roadmap (Phase 0 output)

Rules for every phase: no rewrite; REA source untouched; settings migrations + tests for schema changes; deterministic permissions only; no capability marketed before live verification; each phase ends at its gate — the next phase does not start on a failed gate. Complexity is Low/Medium/High. No completion percentages.

## Phase 0 — Repository audit and architecture baseline
- Objectives: evidence-based audit, capability matrix, target architecture, decisions, risks (this report set).
- Reuse: all existing docs/code as evidence. New modules: none (reports only).
- Dependencies: none. Tests: none run (dependencies absent; installs forbidden) — recorded NOT VERIFIED.
- Security gate: no code/dependency/version changes; no commit/push.
- Acceptance: six reports under `reports/`; user approval required before Phase 1.
- Risks: stale docs misleading the audit (mitigated by code inspection). Complexity: Low.

## Phase 1 — General agent core and task understanding
- Objectives: `TaskDomain`/`TaskSpec`, task classifier (deterministic + optional small-model), domain prompt blocks, workspace-root generalization (repo/documents/artifact roots), tool capability metadata, settings migration.
- Reuse: `AgentManager`, `buildSystemPrompt`, `ToolRegistry`/`defineTool`, `pathGuard`, `titles.ts` pattern, `shared/agents.ts`.
- New modules: `main/agent/taskClassifier.ts`, capability types in `toolRegistry.ts`, domain blocks in `systemPrompt.ts`.
- Dependencies: Phase 0 approval. Tests: classifier unit tests, prompt snapshots per domain, path-guard multi-root tests, settings migration tests, existing suite green on Windows CI.
- Security gate: classification never grants permissions; capability defaults most-restrictive for existing MCP tools; coding behavior unchanged (regression tests).
- Acceptance: a research/document task can be classified, rooted in an artifact folder, and run with existing tools under existing policy; coding flow byte-identical in behavior.
- Risks: root generalization touching IPC/sessions/orchestrator. Complexity: High.

## Phase 2 — Unified tools and browser research
- Objectives: capability-tagged MCP classification UI; research subsystem (`web_search`, `open_page`, `extract_text`, source records/citations); untrusted-content containment.
- Reuse: `McpManager`, `httpJson.ts`, document-worker isolation pattern, attachment data-tagging, `ToolLog`.
- New modules: `main/research/` (browser partition, extraction worker, source store), research tools in `builtins/`.
- Dependencies: Phase 1. Tests: extraction fixtures, citation integrity, prompt-injection fixtures (page instructing the agent), redirect/SSRF guards, download denial.
- Security gate: isolated browser partition (no preload/Node), form submission/login default-deny, per-tool approval for external actions.
- Acceptance: multi-step research task produces a report whose citations resolve to stored source records.
- Risks: prompt injection; site ToS/robots; browser attack surface. Complexity: High.

## Phase 3 — Specialized research and document agents
- Objectives: Research and Document roles as registered profiles; document writers (DOCX/XLSX/PPTX/PDF create), working-copy edit with backup/preview/approval, conversion, validation; OCR step.
- Reuse: `roles.ts` pattern, `files/handlers.ts` capability flags, readers, worker isolation, `Integrator` approval pattern.
- New modules: `main/files/write/`, OCR worker step, role registry extension.
- Dependencies: Phases 1–2. Tests: round-trip read-back validation per format, corrupt-file handling, backup/rollback, capability-flag honesty tests.
- Security gate: writes only to working copies until approval; originals never overwritten silently; macro/active content never generated or executed.
- Acceptance: create and edit each format with preview + approval + validated output; scanned PDF readable via OCR with warnings.
- Risks: format fidelity; dependency weight/licensing for writers/OCR. Complexity: High.

## Phase 4 — Data and productivity agents
- Objectives: data subsystem (CSV/XLSX/SQLite, typed transforms, charts, export); productivity action previews; live-verify Gmail/Drive/Calendar/Slack/Notion/GitHub connectors one by one.
- Reuse: `office.ts` readers, worker pattern, `connectors.ts`, OAuth, approval previews.
- New modules: `main/data/`, preview renderers for email/calendar actions.
- Dependencies: Phases 1, 3 (artifacts). Tests: transform correctness fixtures, formula/value honesty, per-vendor live smoke checklists recorded in docs.
- Security gate: external-send always approves with preview; per-integration scopes; least-privilege OAuth scopes reviewed per vendor.
- Acceptance: dataset → analysis → chart/report artifact; each claimed integration marked live-verified with date/evidence.
- Risks: vendor API/OAuth changes; data exfiltration via tools. Complexity: Medium–High.

## Phase 5 — Computer agent and desktop automation
- Objectives: layered Windows tools: app/window inventory → screenshot+vision → UI Automation inspection → input synthesis, each separately gated.
- Reuse: approval broker, cancellation, `exeResolve.ts`, remote device scopes as the scope model.
- New modules: `main/windows/` (inventory, capture, UIA, input), control indicator + global stop in renderer/main.
- Dependencies: Phases 1–2 (vision path, policy classes). Tests: VM-based Windows tests, focus/permission edge cases, stop-latency test.
- Security gate: `system` side-effect class, always-approve initially, per-app allowlist, no credential-field input, visible control indicator, audit per action.
- Acceptance: supervised multi-step task in one allowlisted app with per-action approval and reliable stop.
- Risks: highest in the program — unintended actions, credential capture, accessibility-tree spoofing. Complexity: High.

## Phase 6 — Advanced multi-agent orchestration
- Objectives: generalized task/artifact graph, domain isolation strategies, artifact promotion (not only git merge), user-defined roles, per-agent model override UI, distinct execution strategies, planner step, cost-aware scheduling; fix issue #24 and verify dashboard in Electron on Windows.
- Reuse: entire `orchestrator/` subsystem, `RunStore`, dashboard.
- New modules: artifact store/promotion, role file loader/validator.
- Dependencies: Phases 1–4. Tests: recovery, conflict, ceiling, and promotion tests per domain; Windows Electron run.
- Security gate: permission ceiling unchanged; children never gain MCP/computer tools without explicit allowlist.
- Acceptance: mixed-domain run (research + document + coding) completes with honest final report and recovery after restart.
- Risks: complexity creep; runaway cost (budgets enforced). Complexity: High.

## Phase 7 — Memory and knowledge base
- Objectives: project memory, persistent user memory (inspectable/deletable), document indexing, optional local vector search, retention policy.
- Reuse: file readers, `SessionStore`, settings/secrets patterns, tool gate for memory writes.
- New modules: `main/memory/` (stores, indexer, retrieval), memory UI.
- Dependencies: Phases 1, 3; embedding transport decision. Tests: provenance, deletion completeness, recall permission tests, index corruption recovery.
- Security gate: memory writes are visible tool calls; no silent learning from external content; per-memory source and delete; encryption at rest decision recorded.
- Acceptance: user can see, search, correct, and delete everything remembered; recall respects project boundaries.
- Risks: privacy leakage across projects; stale/false memories steering behavior. Complexity: High.

## Phase 8 — Voice and multilingual interaction
- Objectives: STT/TTS interfaces with local + provider implementations, voice commands, spoken replies, interruption, ar/de/en.
- Reuse: i18n dictionaries, `agentLanguage`, cancellation, provider catalog patterns.
- New modules: `main/voice/`, renderer capture/playback with explicit mic permission exception.
- Dependencies: Phase 1. Tests: language fixtures, interruption latency, permission UX, offline-mode behavior.
- Security gate: mic only on user gesture with indicator; audio never leaves device except to the configured provider the user chose; no paid provider mandatory.
- Acceptance: full voice turn in ar/de/en with barge-in stop and transcript in session.
- Risks: recognition quality for Arabic dialects; privacy expectations. Complexity: Medium.

## Phase 9 — Reliability, security and release
- Objectives: code signing, clean-VM install validation, live provider/REA/connector verification matrix, performance (renderer bundle, REA startup), documentation correction pass, dependency/supply-chain review (REA bundled deps), accessibility.
- Reuse: CI/release workflows, `SECURITY_REVIEW.md`, `KNOWN_LIMITATIONS.md`, release checklist.
- New modules: none expected.
- Dependencies: Phases 1–8 features to harden. Tests: full Windows CI + packaged smoke + live checklists; CodeQL clean.
- Security gate: signed installer; no NOT VERIFIED claim shipped as verified; secrets/permission regression suite green.
- Acceptance: signed release whose docs match code and whose verification matrix is current.
- Risks: certificate cost/process; Electron/REA upgrade coupling. Complexity: Medium.

## Phase 10 — Future web and mobile expansion
- Objectives: reuse desktop backend through the remote allowlist/scope model for richer web/mobile clients; push notifications for approvals; multi-project remote access.
- Reuse: `main/remote/*` (pairing, scopes, audit), phone UI.
- New modules: notification service integration, client apps.
- Dependencies: Phases 6, 9. Tests: scope-escalation, pairing, session-binding, audit completeness.
- Security gate: clients never receive secrets or direct tool access; per-device scopes default minimal.
- Acceptance: paired client completes supervised tasks with approvals and audit identical to desktop.
- Risks: expanding attack surface; store policies. Complexity: High.

## Recommended sequence note
Phases 1 → 2 → 3 → 4 are the critical path to a credible general-purpose agent. Phase 5 (computer) is deliberately after policy/capability foundations and should not be pulled forward. Phase 7 (memory) can start its project-memory slice after Phase 3, but persistent user memory waits for the full permission/provenance design. Phase 9 hardening items that are cheap now (documentation corrections, issue #24 triage, live-verification checklists) should be done opportunistically from Phase 1 onward rather than deferred.
