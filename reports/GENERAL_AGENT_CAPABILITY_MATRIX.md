# KINGAGENT — General-Purpose Capability Matrix (Phase 0)

Baseline: `main` at `535004f`, version `0.3.4`. Statuses: IMPLEMENTED / PARTIALLY IMPLEMENTED / NOT IMPLEMENTED / BLOCKED / NOT VERIFIED. "Verification" records evidence type; this audit ran no tests (`node_modules` absent, installs forbidden in Phase 0), so runtime claims rely on code inspection plus the repository's own documented test/live evidence, marked as such.

| Capability | Status | Existing files | Missing functionality | Reusable components | Required work | Priority | Verification |
|---|---|---|---|---|---|---|---|
| Agent execution loop | IMPLEMENTED | `main/agent/manager.ts` (`AgentManager`) | Domain task specs; verification hooks | Loop, streaming, cancel, persistence | Additive `TaskSpec` + hooks | P0 | Code; repo e2e tests documented |
| Tool registry & gate | IMPLEMENTED | `main/agent/toolRegistry.ts`, `tools.ts`, `builtins/*` | Capability metadata (domain/side-effect/sensitivity) | `defineTool`, zod schemas, single `gate()` | Metadata + policy mapping | P0 | Code; `toolRegistry.test.ts` documented |
| Permission modes & policy | IMPLEMENTED | `main/agent/permissionPolicy.ts`, `shared/modes.ts`, `approvals.ts` | Non-coding action classes; per-integration scopes | Deterministic `decide`, approval broker, diffs | Extend operation types | P0 | Code; `permissions.test.ts` documented |
| Workspace confinement | IMPLEMENTED | `main/pathGuard.ts`, `workspace.ts`, `git.ts` | Non-repo roots; multi-root tasks | `resolveInWorkspace`, git defenses | Root generalization | P0 | Code; review tests documented |
| Sessions & context | PARTIALLY IMPLEMENTED | `main/sessions.ts`, `manager.ts` trimming | Compaction/summarization; cross-session retrieval | JSON sessions, native history | Compaction service | P1 | Code; crash limits documented |
| System prompts | PARTIALLY IMPLEMENTED | `main/agent/systemPrompt.ts`, `orchestrator/roles.ts` | Domain prompt composition; classification | Stable-prefix builder, role briefs | Domain blocks | P0 | Code |
| Anthropic transport | IMPLEMENTED | `providers/anthropic.ts` | Audio; live verification with real key | SDK session, tool search/defer | Capability metadata | P1 | NOT VERIFIED live (no key, per docs) |
| OpenAI-compatible transport | IMPLEMENTED | `providers/openaiCompatible.ts` | Audio; `reasoning_content` round-trip | Streaming, images, auth styles | Capability metadata | P1 | Scripted/e2e documented; live partial |
| OpenAI Responses transport | IMPLEMENTED | `providers/openaiResponses.ts` | Live verification | Stateless + encrypted reasoning | Capability metadata | P1 | Offline tests documented |
| FreeLLMAPI | PARTIALLY IMPLEMENTED | `providers/freellmapi.ts`, `main/freellmapi.ts` | Live verification with real key | Catalog/pricing/budgets | Live smoke test | P2 | NOT VERIFIED live (per docs) |
| OpenCode Zen/Go | PARTIALLY IMPLEMENTED | `providers/opencode.ts`, `shared/opencode.ts` | Real-key validation; Gemini-wire models unusable | Wire delegation, catalog guard | Live smoke test | P2 | Catalog live; completions offline only |
| Claude Code CLI provider | PARTIALLY IMPLEMENTED | `providers/claudeCli.ts` | KingAgent approvals bypassed; no images | Mode capping | Containment review for new domains | P1 | Live in Gate 4G per docs |
| ACP agents | PARTIALLY IMPLEMENTED | `providers/acp.ts` | Signed-in live agents | Permission routing, diffs | Live verification | P2 | BLOCKED live (no signed-in agent, per docs) |
| Provider catalog & discovery | IMPLEMENTED | `shared/providerCatalog.ts`, `main/modelDiscovery.ts`, `shared/modelCatalog.ts` | Capability fields for routing | ~50 presets, tests, pricing evidence | Capability schema | P0 | Code; discovery tests documented |
| Model routing | PARTIALLY IMPLEMENTED | `orchestrator/modelRouter.ts`, `scheduler.ts` | Capability/cost/latency matching; hybrid UX | Tiers, fallbacks, availability | Capability router | P0 | Code; orchestrator tests documented |
| MCP local (stdio) | IMPLEMENTED | `main/mcp/manager.ts` | Per-tool capability classification | Lifecycle, reconnect, per-tool permission | Classification UI/defaults | P1 | Code + tests documented |
| MCP remote + OAuth | IMPLEMENTED | `main/mcp/manager.ts`, `oauth.ts`, `shared/mcpRemote.ts` | Real-vendor sign-in | PKCE, encrypted tokens, loopback | Live verification | P1 | Local test servers only; NOT VERIFIED live |
| MCP Registry | IMPLEMENTED | `main/mcp/registry.ts`, `shared/mcpRegistry.ts` | Auto-install for NuGet/MCPB/Docker entries | Sanitized entries, disabled-by-default | Keep as is | P3 | Tests documented |
| Productivity connectors | PARTIALLY IMPLEMENTED | `shared/connectors.ts` (Gmail/Drive/Calendar/Slack/Notion/Linear/GitHub/Figma/Canva/Composio…) | Live verification; action previews; scopes | Cards, OAuth/token/url auth | Per-vendor verification + previews | P1 | NOT VERIFIED live (per docs) |
| REA integration | IMPLEMENTED | `src/rea/*`, `reaConfig.ts`, `reaLauncher.ts` | Role allowlists for delegated agents | Core-tool subset, tool budget, panel | Allowlist mechanism | P1 | REA runtime documented; agent-driven live NOT VERIFIED |
| Multi-agent orchestration | PARTIALLY IMPLEMENTED | `main/orchestrator/*`, `shared/agents.ts`, `renderer/src/agents.tsx` | Planner step; user roles; model override UI; distinct strategies; Windows/Electron run; issue #24 | Hierarchy, task graph, locks, scheduler, recovery, dashboard | Generalize task/artifact model | P0 | Linux scripted tests documented; NOT VERIFIED on Windows |
| File detection/inspection | IMPLEMENTED | `files/detect.ts`, `handlers.ts`, `inspect.ts` | — | Capability declarations | Reuse for writers | P1 | Code; file-intelligence tests documented |
| PDF reading | IMPLEMENTED | `files/pdf.ts`, `pdfText.ts`, worker | OCR; password PDFs; preview | Worker isolation | OCR step | P1 | Real ar/de PDFs documented |
| Office/ODF reading | IMPLEMENTED | `files/office.ts`, `xml.ts`, `zip.ts` | Images/charts; formula recalculation; legacy formats | Parsers, warnings model | Writer layer | P1 | Tests documented |
| Archive listing | IMPLEMENTED | `files/zip.ts`, `builtins/fileTools.ts` | Extraction; other formats' listing | Traversal/ratio flags | Safe extraction design | P2 | Tests documented |
| Document create/edit/convert | NOT IMPLEMENTED | — (handlers declare unavailable) | All writers, previews, validation | Detection, capability flags, worker | `files/write/` + approval flow | P1 | Code inspection (absence) |
| Image input (vision) | PARTIALLY IMPLEMENTED | `main/attachments.ts`, `shared/attachments.ts`, `renderer/src/annotate.tsx` | Tool-side image understanding; OCR | Attachments, markup, provider images | OCR + preview pipeline | P2 | Code; provider-dependent |
| Web search & browsing | NOT IMPLEMENTED | — (`httpJson.ts` is API-only) | Search, navigation, extraction, citations | HTTP guards, untrusted-data tagging | `main/research/` subsystem | P0 | Code inspection (absence) |
| Computer/desktop control | IMPLEMENTED (Phase 5.1, preview) | `computer_observe` / `computer_act`, `main/windows/` (UIA helper, desktopCapturer, session, service), Computer panel | Persistent helper start-up cost; elevated windows unreachable | Approval per action, Stop, protected-screen blocks | — | P2 | Unit + integration tests; live Windows 11 UIA tests (reports/PHASE_5_1_WINDOWS_VALIDATION.md) |
| Data analysis | NOT IMPLEMENTED | XLSX/CSV read as text only | Transforms, charts, SQL, Python sandbox, export | Readers, worker pattern | `main/data/` | P1 | Code inspection (absence) |
| Automation/scheduling | NOT IMPLEMENTED | Custom commands/skills/scripts only | Workflows, triggers, unattended runs, history | Task graph, run store, remote approvals | `main/automation/` | P1 | Code inspection (absence) |
| Voice (STT/TTS) | NOT IMPLEMENTED | Mic permission denied in `main/index.ts`; MCP audio omitted | Capture, STT, TTS, interruption, ar/de/en | i18n, cancel path | `main/voice/` interfaces | P2 | Code inspection (absence) |
| Long-term memory / KB | NOT IMPLEMENTED | Sessions + project instructions only | User/project memory, indexing, vector search, retention | Readers, session store | `main/memory/` + embedding decision | P1 | Code inspection (absence) |
| Learning assistance | PARTIALLY IMPLEMENTED | General chat + documents + i18n ar/de/en | Tutoring modes, exercises, progress | Prompts, roles | Domain role + artifacts | P3 | Code |
| Phone remote control | IMPLEMENTED | `main/remote/*`, `renderer/remote/*` | Push notifications; multi-project; live Windows/phone verification | Pairing, scopes, allowlist, audit | Harden + verify | P1 | Tests documented; NOT VERIFIED live in this audit |
| Terminal & commands | IMPLEMENTED | `terminal.ts`, `commandRunner.ts`, `psAst.ts`, `exeResolve.ts`, `childEnv.ts` | Sandboxing of approved commands | ConPTY, AST policy, env filtering | Keep; scope for automation | P1 | Windows tests documented |
| Git integration | IMPLEMENTED | `main/git.ts`, composer push/PR | Agent push (deliberately absent) | Hook/filter defenses, checkpoints | Keep | P2 | Tests documented |
| Settings & secrets | IMPLEMENTED | `main/settings.ts` (`SettingsStore`) | Schema growth for domains/memory | DPAPI, migrations, `hasSecret` | Migrations + tests per change | P0 | Code; secret tests documented |
| Audit logging | PARTIALLY IMPLEMENTED | `main/toolLog.ts`, remote audit | Unified action history across domains/devices | JSONL logs, masking | Unified history view | P1 | Code |
| Cost/usage tracking | PARTIALLY IMPLEMENTED | Token usage in `manager.ts`; pricing classes | Money estimates; per-task budgets enforced by cost | Token budget in scheduler | Cost model from evidence only | P2 | Code |
| Updates & packaging | PARTIALLY IMPLEMENTED | `main/updater.ts`, electron-builder config | Code signing; clean-VM validation | NSIS, in-app update, fuses | Signing certificate | P1 | Unsigned documented |
| i18n ar/de/en + RTL | IMPLEMENTED | `shared/i18n/*`, `renderer/src/i18n.tsx`, `main/i18n.ts` | Voice languages; catalog notes untranslated | Type-enforced dictionaries | Reuse for voice | P2 | `i18n.test.ts` documented |
| Baseline validation (this audit) | NOT VERIFIED | — | `node_modules` absent; installs forbidden in Phase 0 | CI definition inspected | Run typecheck/lint/test/build with authorization | P0 | Not run — no counts claimed |

## Documentation inconsistencies (proposed corrections, not applied)

1. `docs/TEST_RESULTS.md`: replace stale v0.3.1 "current status" and unmerged-branch multi-agent section with current `main` results after a real run; reconcile with PR #40's 728/697 claim by running the suite, not by copying either number.
2. `docs/MULTI_AGENT.md`: fix header ("no UI yet", "no settings screen yet") to match dashboard/settings sections and code.
3. `docs/FILE_INTELLIGENCE.md`: move PDF/Office/archive/image-input from "Not yet implemented" to implemented; keep OCR/preview/edit as missing.
4. `docs/ARCHITECTURE.md`: four session modes; remote MCP/OAuth/registry/connectors; orchestrator/files/remote modules; full persistence table.
5. `docs/IMPLEMENTATION_ROADMAP.md`: mark shipped recommendations (auto-update, Arabic UI, image input) done; refresh counts/version.
6. `docs/KNOWN_LIMITATIONS.md`: update header date/version; add German to UI languages.
7. `README.md`: mention document reading, multi-agent, phone remote; point test history at corrected results.
8. `AGENT.md`: add `orchestrator/`, `files/`, `remote/`, tool registry to structure; add `npm run lint` to commands.
