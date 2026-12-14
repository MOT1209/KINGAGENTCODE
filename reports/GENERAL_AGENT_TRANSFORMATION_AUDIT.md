# KINGAGENT — General-Purpose Agent Transformation Audit (Phase 0)

- Repository: `MOT1209/KINGAGENTCODE`
- Audited baseline: local `main` at `535004f` (merge of PR #39, remote control R1)
- Version in `apps/kingagent/package.json`: `0.3.4`
- Open at audit time: PR #40 (documentation refresh), issue #24 (errors in the agent-activity section)
- Platform: Windows 11 desktop; Electron 45 + React 19 + TypeScript 6
- Scope: audit and architecture planning only. No production code, REA source, version, or dependencies were changed; nothing was committed or pushed.

## 1. Executive conclusion

KingAgent is not a thin chat shell. It already has the hard foundations a general-purpose agent needs: a main-process agent loop (`AgentManager`), a typed built-in tool registry (`ToolRegistry`/`defineTool`), a deterministic permission policy (`permissionPolicy.decide`), an approval broker (`ApprovalBroker`), workspace path confinement (`pathGuard.resolveInWorkspace`), DPAPI-encrypted secrets (`SettingsStore`), persistent sessions (`SessionStore`), a tool audit log (`ToolLog`), many provider transports behind one `ProviderSession` interface, local and remote MCP with OAuth (`McpManager`, `KingOAuthProvider`), REA integration, a real multi-agent orchestrator, document reading in an isolated worker, and a paired-phone remote-control server with device scopes.

The transformation gap is therefore **not** "build an agent". It is: (1) generalize the task/workspace model beyond one local git repository, (2) add capability domains that do not exist yet (web research, computer control, document writing, data analysis, scheduling/automation, voice, long-term memory), (3) generalize permissions from file/command/MCP categories to action scopes across integrations and devices, and (4) make model routing capability-aware for non-coding work. All four can be done incrementally on the existing core. A rewrite would discard the most valuable and hardest-to-rebuild parts: the permission engine, provider transports, MCP/OAuth, orchestrator recovery, and REA packaging.

## 2. Repository state observed

- Source: 134 files under `apps/kingagent/src` (75 main, 1 preload, 39 renderer, 16 shared, 3 REA integration) and 43 Vitest test files. A static count finds ~706 `it(`/`test(` declarations; loops generate more, so this is not an exact test count.
- Recent merges on `main`: PR #34–#36 (composer stages 1–3: `/` commands, `@` files, images, skills, push/PR, `#` conversations, `kingagent.json` scripts), PR #38 (composer design, provider→model picker), PR #39 (phone remote control R1). PR #37 is absent from the merge list seen; PR #40 (docs refresh) is open and unmerged.
- CI (`.github/workflows/ci.yml`) runs on Windows: `npm ci`, typecheck, lint, `npm test`, production build, REA runtime tests, packaged-app smoke test. CodeQL runs on Ubuntu. Release workflow builds the NSIS installer on a version tag.
- Validation in this audit: **not run**. `apps/kingagent/node_modules` is absent and Phase 0 forbids installing dependencies, so `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` are recorded as NOT VERIFIED here (see §11). No test result in this report comes from this audit session.

## 3. Existing system audit

### 3.1 Agent core

- `src/main/agent/manager.ts` — `AgentManager.send()` runs the loop: build system prompt, stream a provider turn, execute requested tools sequentially (approvals arrive one at a time), feed results back, repeat until end/refusal/max-tokens/cancel or `MAX_TURNS = 80`. It persists transcript + provider-native history per session, saves a running transcript about every 2 s, tracks token usage and context occupancy, trims history to ~70% of the provider context limit where the provider supports `trimHistory`, and cancels by aborting the model call, denying pending approvals, and killing command process trees.
- `createChild()` + private `effective()` implement delegated sessions whose mode/permissions are re-derived from the parent at every operation and can never exceed the parent. This is the single most reusable mechanism for specialized agents.
- `src/main/agent/toolRegistry.ts` — `ToolRegistry`, `defineTool`, `BuiltinTool` (spec, zod schema, `read`/`write` access, optional Plan-mode spec/refusal, handler). `src/main/agent/tools.ts` owns execution: schema validation, the single permission gate (`gate()` → `permissionPolicy.decide()`), activity logging, output truncation. Handlers receive `gate`/`gateRead`/`proposeWrite` helpers and never import `tools.ts` at runtime. This is already a unified tool layer in embryo; it lacks capability metadata (domain, side-effect class, data sensitivity, reversibility) needed for general-purpose routing and policy.
- Built-in tools today (12): `list_directory`, `read_file`, `search_files`, `project_overview`, `git_status`, `git_diff`, `inspect_file`, `read_document`, `list_archive` (read) and `write_file`, `edit_file`, `run_command` (write), in `builtins/workspaceTools.ts` and `builtins/fileTools.ts`. Every one is workspace-scoped and coding-oriented.
- `src/main/agent/systemPrompt.ts` — `buildSystemPrompt()` hard-codes a coding workflow (understand → plan → implement → validate → fix → report), repository-relative paths, and document/REA guidance. Stable text first for prompt caching; project instructions (`AGENTS.md`/`KINGAGENT.md`/`CLAUDE.md`, ≤16,000 chars) and role briefs are appended. There is no task-classification step and no domain prompt composition.
- Sessions (`sessions.ts`, `SessionStore`): JSON per session with metadata, transcript, provider-native history. Context handling is trimming only; no summarization/compaction service, no cross-session retrieval.
- Cancellation/recovery: strong for a single run (abort, approval denial, process-tree kill, crash transcript save). Provider state after a crash does not include the interrupted task's tool calls (documented limitation).

### 3.2 Providers

One interface, `ProviderSession` in `src/main/agent/providers/types.ts`, with native-format history per provider. Transports:

| Transport | File | Notes |
|---|---|---|
| Anthropic Messages | `providers/anthropic.ts` (`AnthropicSession`) | Official SDK; Anthropic-compatible endpoints via base URL/auth style; per-provider feature switches; `defer_loading` + `tool_search_tool_bm25` for large MCP catalogs |
| OpenAI Chat Completions | `providers/openaiCompatible.ts` (`OpenAICompatibleSession`, `ChunkAccumulator`) | Most vendors and all local servers; auth styles, extra headers/body; image input |
| OpenAI Responses | `providers/openaiResponses.ts` (`OpenAIResponsesSession`) | Stateless (`store:false`), encrypted reasoning carried between turns |
| FreeLLMAPI | `providers/freellmapi.ts` (`FreeLlmApiSession extends OpenAICompatibleSession`) + `src/main/freellmapi.ts` (`FreeLlmCatalogCache`) | Catalog, pricing evidence, budgets; free status only from provider evidence |
| OpenCode Zen/Go | `providers/opencode.ts` (`OpenCodeSession`) | Resolves model wire, delegates to the three transports above; no duplicated transport code |
| Claude Code CLI | `providers/claudeCli.ts` (`ClaudeCliSession`) | User's signed-in CLI; **bypasses KingAgent approval dialogs** (its `--permission-mode` is capped by session mode, never `bypassPermissions`) |
| ACP agents | `providers/acp.ts` (`AcpAgentSession`, `JsonRpcPeer`) | Vendor binaries over JSON-RPC/stdio; `session/request_permission` routed through KingAgent policy + approval dialog |

Supporting systems: ~50 researched presets in `src/shared/providerCatalog.ts`; discovery, catalog cache, key-release rule (`keyForDraft`) and unified connection/model/tool tests in `src/main/modelDiscovery.ts` (`ModelCatalogCache`); guarded JSON GET in `httpJson.ts` (manual redirects, size cap, timeout); pricing classes in `src/shared/modelCatalog.ts` (Free/Free tier/Trial/Paid/Unknown, evidence-based, default Unknown).

General-purpose implication: **no new provider system is needed**. What is missing is capability metadata per model (tool use verified, vision, audio in/out, context, latency, cost evidence) in a form the router can consume, and transports for audio (none today; MCP audio content is explicitly omitted in `mcp/manager.ts`).

### 3.3 MCP and REA

- `src/main/mcp/manager.ts` (`McpManager`): stdio and remote (Streamable HTTP) servers, reconcile-with-settings lifecycle, crash reconnect (3 attempts, backoff), tool discovery with pagination, exposure as `mcp__<server>__<tool>` (≤64 chars), per-tool permission overrides, stderr tails, state reporting.
- `src/main/mcp/oauth.ts` (`KingOAuthProvider`): PKCE S256, dynamic client registration or user-supplied client, one-shot loopback redirect with exact `state` match, encrypted token storage bound to server URL, sign-in-needed state without background browser opens.
- `src/main/mcp/registry.ts` + `src/shared/mcpRegistry.ts`: official MCP Registry search; entries reduced to typed, length-limited fields; exact command/URL shown before adding; added servers start disabled.
- `src/shared/connectors.ts` (`CONNECTORS`): ready-made cards for Gmail, Google Drive, Google Calendar, Slack (OAuth-client), Notion, Linear, Sentry, Supabase, Vercel, GitLab, Figma, Canva (OAuth), GitHub and PostHog (token), Composio (user URL). **Implemented ≠ configured ≠ authenticated ≠ live-verified**: per `KNOWN_LIMITATIONS.md`, no integration has been signed in to from KingAgent against the real vendor yet; coverage is automated tests against local test servers.
- REA: built-in MCP server via sentinel `kingagent:bundled-rea`, launched by `src/rea/main/reaLauncher.ts` on Electron's Node (`ELECTRON_RUN_AS_NODE=1`); ~270 tools, reduced to `REA_CORE_TOOLS` (`src/rea/shared/reaConfig.ts`) for non-Anthropic providers when the tool budget (`MCP_TOOL_BUDGET`) would be exceeded; guided analyses and a tool console in `src/rea/renderer/ReaPanel.tsx`. REA source in `rea/` is unmodified and must stay that way.
- Delegated agents get **no MCP tools by default** (least privilege). Exposing MCP/REA tools to specialized agents therefore needs an explicit per-role allowlist mechanism, not a blanket grant.

### 3.4 Multi-agent

`src/main/orchestrator/` is a complete, tested subsystem (off by default, `Settings.agents.enabled`):

- `hierarchy.ts` (`AgentRegistry`): 1 main → 1–4 primaries → 0–2 subagents each, hard cap 13; settings can only lower limits (`src/shared/agents.ts`).
- `taskGraph.ts` (`TaskGraph`): task states, dependency scheduling, duplicate/cycle refusal, file-overlap-aware runnable set.
- `fileLocks.ts` (`FileLocks`): exclusive write/shared read locks, stale recovery, conflict events.
- `scheduler.ts` (`RequestScheduler`): global + per-provider concurrency caps, priority queue, 429/5xx backoff, per-agent cancel, token budget.
- `modelRouter.ts` (`ModelRouter`): task kind → tier (`fast`/`balanced`/`strong`) → configured provider with fallbacks; no model names in code; `guessTier` uses effort/context, never the name.
- `roles.ts` (`BUILTIN_ROLES`, `toolsFor`, `buildBrief`): 7 roles (research, architecture, coding, testing, code-review, debugging, documentation); unknown roles get a standard profile; role decides built-in tools, offered **and** enforced.
- `worktrees.ts` (`WorktreeManager`), `integration.ts` (`Integrator`, `CheckpointStore`): per-agent git worktree/branch, trial merge in a temporary worktree, credential-diff scan, mandatory user approval, checkpoint refs, `--no-ff` merge, `git revert -m 1` rollback, honest `final_report` statuses.
- `permissionCeiling.ts`: a child is never more permissive than its parent; strictest decision wins; reuses `permissionPolicy.decide` (no second engine).
- `runStore.ts` (`RunStore`) + `Orchestrator.recover()`: atomic run persistence, interrupted agents marked failed/cancelled, nothing auto-restarted, corrupt files renamed, orphan branches reported not deleted.
- UI: Agents dashboard (`renderer/src/agents.tsx`), activity summary, Settings → Agents; IPC `agents:dashboard/detail/report/control`.

Coding-specific parts: worktrees, file locks keyed to paths, integration/merge/checkpoints, file-ownership briefs, `TASK_KINDS` (all 11 are software kinds). Generalizable parts: hierarchy, task graph, scheduler, router, permission ceiling, run store/recovery, dashboard. Known limits: no separate planner step, no user-defined roles or per-agent model override UI, `automatic`/`parallel`/`hybrid` behave the same, no cost estimates, tested on Linux with a scripted model, **not run inside Electron on Windows 11**; issue #24 reports errors in the agent-activity section and is still open with a one-line description.

### 3.5 File intelligence

- Detection: `files/detect.ts` (`detectFileType`) — signature bytes → extension → content; `extensionMismatch` flags misleading names. Handlers: `files/handlers.ts` (`HANDLERS`, `handlerFor`) declare `read`/`visualPreview`/`edit`/`convert`/`validate` as available only when a tool implements them. Inspection: `files/inspect.ts` (`inspectFile`), bounded reads, workspace confinement, credential files always ask.
- Reading implemented (`read_document`, worker-isolated via `files/documentRunner.ts` + `documentWorker.ts`, 30 s / 1 GB limits): PDF text per page with metadata/outline/annotations (`files/pdf.ts`, `pdfText.ts`; scanned pages reported, no OCR, password PDFs unreadable); DOCX headings/lists/tables/headers/comments/footnotes; XLSX cells with formulas and saved values (not recalculated); PPTX slide text/tables/notes; ODT/ODS/ODP basic (`files/office.ts`, `xml.ts`, `zip.ts`). `list_archive` lists ZIP-family entries and flags path traversal and >200:1 compression ratio.
- Not implemented: any document **creation/editing/conversion**, visual preview, OCR, image understanding in tools (images can be attached to messages for vision-capable providers via `attachments.ts`, max 6 × 5 MB, downscaled), legacy DOC/XLS/PPT, archive extraction/modification, SQLite/data reading (detected only).
- The read/write split is clean: parsing is isolated and capability-declared, so a future document-writing layer can reuse detection, handlers, and the worker pattern without touching readers.

### 3.6 Desktop, terminal, remote

- Electron hardening (`main/index.ts`): `sandbox:true`, `contextIsolation:true`, `nodeIntegration:false`, strict CSP, navigation/new-window denial, all web permission requests denied (camera/microphone included — relevant for voice), trusted-sender IPC checks (`ipc.ts` `isTrustedSender`), argument validation on every handler, debug-switch guard (`debugGuard.ts`), fuses off except `RunAsNode` (required for REA).
- Preload (`src/preload/index.ts`): one `window.king` object, named invokes, fixed event channels; no Node APIs reach the renderer.
- Terminal: `terminal.ts` (`TerminalManager`, node-pty/ConPTY), `terminalProfiles.ts`; the interactive terminal intentionally keeps the full environment (user's own shell). Agent commands go through `commandRunner.ts` (PowerShell, timeout/cancel, process-tree kill), `exeResolve.ts` (absolute PATH resolution; planted-executable defense), `psAst.ts` (`PowerShellAnalyzer`, real PowerShell AST classification for Auto mode), `childEnv.ts` (credential-name environment filtering).
- Remote control (`src/main/remote/`): `RemoteServer` (WebSocket, host/origin checks, rate limits, audit log `logs/remote-audit.jsonl`), `Pairing` (one-time 256-bit link, 5 min, 4-digit code confirmed on desktop), `DeviceStore` (SHA-256 token hashes, 30-day idle expiry, per-device scopes in `REMOTE_SCOPES`), `RemoteController`, `cert.ts` (local ECDSA P-256 self-signed cert for home Wi-Fi; Tailscale route binds loopback). RPC is a fixed 14-method allowlist (`rpc.ts`); settings/secrets/providers/MCP/Git/terminal/folders are unreachable from a phone; approvals and Auto mode are off per new device. Phone UI: `renderer/remote/RemoteApp.tsx`.
- No desktop automation exists: no screenshot capture for the agent, no window management, no mouse/keyboard synthesis, no UI Automation. `run_command` + PowerShell is the only path to the OS, and it is approval-gated and unsandboxed once approved.

## 4. General-purpose capability gaps

| Domain | Exists today | Missing |
|---|---|---|
| Research | MCP connectors could in principle reach web tools; REA website analysis; attachments/`#` conversation references | No web search, no browser navigation/reading, no source extraction/citation model, no research report pipeline. A dedicated browser/search subsystem is required; MCP alone gives unscoped, unverified tools with no citation or prompt-injection containment design |
| Computer | PowerShell via `run_command`, terminal, remote phone control of KingAgent itself | App launching/windowing, UI inspection, screenshot+vision loop, mouse/keyboard, multi-step app workflows — all absent; needs a new Windows tool layer with hard approval boundaries |
| Documents | Strong read side (PDF/Office/ODF/ZIP) in isolated worker; capability declarations | Create/edit/convert/validate for PDF/DOCX/XLSX/PPTX, previews, OCR, working-copy/backup/approval write flow |
| Data | XLSX/CSV reading as text/tables | Analysis engine, transforms, charts, SQL, Python sandbox, export; formulas not recalculated |
| Automation | Custom `/` commands, skills (`$`), `kingagent.json` scripts, orchestrator task graph | Reusable workflows, scheduling/triggers, run history/recovery for unattended tasks, cross-app flows |
| Voice | Nothing (microphone permission denied by design; MCP audio omitted) | STT/TTS, voice commands, interruption, ar/de/en speech; needs provider-independent interfaces |
| Memory | Sessions, project instructions, tool log, run store | Long-term user/project memory, searchable knowledge base, document indexing, vector search, retention/deletion policy, memory permissions |
| Productivity | MCP connector cards (Gmail/Drive/Calendar/Slack/Notion/…) implemented but not live-verified; Composio URL card | Live verification per integration, per-integration permission scopes, email/calendar/task domain agents and previews |

Cross-cutting gaps: task classification/intent understanding; a workspace model that is not "one git repo" (research/data/document tasks need artifact folders, not worktrees); capability metadata on tools and models; cost/usage accounting beyond token counts; result verification outside code tests; per-integration and per-device permission scopes unified with the existing policy.

## 5. Documentation consistency findings

Detailed in the capability matrix; headline items:

1. `docs/TEST_RESULTS.md` on `main` is stale: "Current status — v0.3.1" (321 passed) and a multi-agent section describing an unmerged branch (537 passed), while the tree has 43 test files and PR #40 claims 728 tests (697 by default). Neither number is verified by this audit.
2. `docs/MULTI_AGENT.md` header says "phases 1–2 complete … no UI yet" and "no settings screen yet", contradicted by its own later sections, `agents.tsx`, and Settings → Agents.
3. `docs/FILE_INTELLIGENCE.md` "Not yet implemented" lists PDF/Office content, archive listing, and image input as missing; all three are implemented (`read_document`, `list_archive`, image attachments). `FILE_FORMAT_SUPPORT_MATRIX.md` is the accurate document.
4. `docs/ARCHITECTURE.md` describes only Plan/Build modes and stdio-only MCP; the code has four session modes (`auto`/`acceptEdits`/`plan`/`manual` in `shared/modes.ts`) and remote MCP + OAuth + registry + connectors. Persistence table omits orchestrator runs, checkpoints, remote devices/certs, catalog caches.
5. `docs/IMPLEMENTATION_ROADMAP.md` is frozen at 2026-12-06 (106 tests, v0.1.0 pre-release) and recommends work that has since shipped (auto-update, Arabic UI, image input).
6. `docs/KNOWN_LIMITATIONS.md` header says last update 0.3.2/2026-12-08 but contains later Unreleased sections; its UI-language line omits German (`shared/i18n/de.ts` exists and is type-enforced).
7. `README.md` is broadly accurate for the coding product (unsigned installer, REA 270+ tools, 50+ presets, permission modes) but does not mention document reading, multi-agent, or phone remote control as headline features, and links test history to the stale `TEST_RESULTS.md`.
8. `AGENT.md` structure table omits `orchestrator/`, `files/`, `remote/`, `attachments.ts`, and the tool registry; its command list omits `npm run lint`.

No documentation was rewritten in Phase 0; proposed corrections are listed in the decisions/roadmap reports.

## 6. Security posture relevant to the transformation

Strengths to preserve: main-process enforcement of every permission; deterministic policy (no model-based risk classifier); credential files always ask; high-risk command patterns always ask; secrets DPAPI-encrypted and never sent to the renderer; keyed requests use `redirect:"manual"`; environment credential filtering for agent commands/MCP; git hooks/filters/textconv defenses; planted-executable defense; document parsing in a resource-limited worker; remote allowlist + device scopes + audit log; external content treated as data in prompts and attachment wrapping.

Risks that grow with general-purpose scope (full register in `GENERAL_AGENT_RISK_REGISTER.md`): prompt injection from web pages/documents/email once research and productivity tools exist; MCP tools are unclassified (Ask/Allow/Deny only, server "read-only" hints not trusted — good, but coarse); Claude Code CLI and ACP agents partially bypass KingAgent approvals; approved commands are unsandboxed; Auto-mode pattern rules can be evaded by obfuscation (bounded by default Ask); unsigned installer; `RunAsNode` fuse; REA-bundled `cross-spawn` patched at postinstall; tool-log masking is pattern-based; project instructions/commands/skills from cloned repos can steer the model (bounded by approvals); remote home-Wi-Fi self-signed certificate UX.

## 7. Validation record

| Check | Command | Result in this audit |
|---|---|---|
| Typecheck | `npm run typecheck` (from `apps/kingagent`) | NOT VERIFIED — `node_modules` absent; installing is forbidden in Phase 0 |
| Lint | `npm run lint` | NOT VERIFIED — same |
| Tests | `npm test` | NOT VERIFIED — same; no passed/skipped/failed counts are claimed |
| Build | `npm run build` | NOT VERIFIED — same |
| CI | `.github/workflows/ci.yml` inspected | Windows job defined (typecheck, lint, tests, build, REA runtime, packaged smoke); latest run status not inspected from GitHub in this audit |
| Static inspection | `find`/`grep`/file reads | 134 source files, 43 test files, ~706 static test declarations |

Mocked/scripted tests in the repo (scripted provider, local MCP/OAuth servers, mocked dashboard data) must not be described as real Windows or live-provider verification; `KNOWN_LIMITATIONS.md` already states the live-verification gaps honestly.

## 8. Companion reports

- `GENERAL_AGENT_ARCHITECTURE_PROPOSAL.md` — target architecture on the existing core.
- `GENERAL_AGENT_CAPABILITY_MATRIX.md` — capability-by-capability status with files.
- `GENERAL_AGENT_PHASE_ROADMAP.md` — Phases 0–10 with gates.
- `GENERAL_AGENT_RISK_REGISTER.md` — security/architecture/maintenance risks.
- `GENERAL_AGENT_DECISIONS.md` — 11 architectural decisions with rejected alternatives.
