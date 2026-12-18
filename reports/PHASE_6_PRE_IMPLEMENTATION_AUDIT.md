# Phase 6 — Pre-Implementation Audit (Gate A)

| | |
| --- | --- |
| Baseline | `main` = `origin/main` = `dfe1eaf5ac8d764d42c6668e4e0b2f4b08fe39f2` (merge of PR #61), app version `0.3.5` |
| Branch | `feat/phase-6-release-validation` |
| Machine | Windows 11 Pro 10.0.26300 |
| Date | 2026-12-18 |
| Method | Code inspection (import graph, registrations, tool list), previous reports, and commands actually run (see `PHASE_6_TEST_RESULTS.md`) |

## 1. Summary

KingAgent 0.3.5 is a solid **coding agent with supervised desktop control, document reading, REA and MCP**.
It is **not yet a general-purpose agent in the running app**: the Research, Browser, Data and Productivity
modules built in Phases 2–4 exist as code and unit tests only. Nothing in the app imports them, and no agent
tool exposes them. The task-domain classifier is shown as a badge in the composer but does not change routing,
tools or model. This is the main release finding of this audit.

## 2. Architecture as built

| Layer | Where | State |
| --- | --- | --- |
| Electron main | `src/main/index.ts` | `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false` on all windows; navigation and window-open handlers set; debugging switches refused in packaged builds |
| IPC | `src/main/ipc.ts` | Every handler checks `isTrustedSender` (main frame of the main window) |
| Agent loop | `src/main/agent/manager.ts` (`AgentManager`) | Streaming, cancel, approvals, session persistence, context trimming |
| Tools | `src/main/agent/toolRegistry.ts`, `builtins/{workspace,file,computer}Tools.ts` | 15 built-in tools (below) + MCP/REA tools |
| Permissions | `agent/permissionPolicy.ts`, `approvals.ts`, `shared/modes.ts` | Deterministic rules, per-action approval, 4 session modes |
| CapabilityRegistry | `core/capabilities.ts` | One app registry built from built-in tools + document capabilities; consumed by the Computer service. `core/taskPipeline.ts` (`runTask`) is **not called by the app** |
| Classifier | `shared/classifier.ts` | Used by `renderer/src/chat.tsx` for the domain badge only |
| Multi-agent | `orchestrator/*` (Orchestrator, TaskGraph, ModelRouter, RunStore, worktrees, file locks) | Wired; off by default (`Settings.agents.enabled`) |
| Providers | `agent/providers/*` | Anthropic, OpenAI-compatible (chat + responses), FreeLLMAPI, OpenCode, ACP agents, Claude Code CLI |
| MCP / REA | `mcp/*`, `src/rea/` | Wired; REA bundled as an MCP server |
| Computer Agent | `windows/*` | Wired (Phase 5.1–5.3) |
| Remote control | `remote/*`, `renderer/remote/*` | Wired; off until enabled |
| Persistence | `sessions.ts`, `settings.ts` (DPAPI secrets), `toolLog.ts`, `orchestrator/runStore.ts` | Wired |

Built-in agent tools: `list_directory`, `read_file`, `search_files`, `project_overview`, `git_status`, `git_diff`,
`write_file`, `edit_file`, `run_command`, `inspect_file`, `read_document`, `list_archive`, `computer_observe`,
`computer_act`.

## 3. Capability status (by reachability, not by code presence)

| Domain | Code | Reachable in the app | Evidence |
| --- | --- | --- | --- |
| Coding | yes | **yes** | built-in tools |
| Document reading (PDF/DOCX/XLSX/PPTX/text/archives/images) | `files/*` | **yes** (`read_document`, `inspect_file`, `list_archive`) | `fileTools.ts` |
| Document create/edit/convert/promote | `documents/{editing,writers,convert}.ts` | **no** — registered in the CapabilityRegistry as `available`, but no tool or IPC executes them | `documents/capabilities.ts`; no importer of `editing/writers/convert` outside tests and `data/ingest.ts` |
| OCR | `documents/ocr.ts` | no; `OCR_ENGINE_AVAILABLE = false`, registered as `unavailable` (honest) | |
| Research Agent | `research/*` | **no** (only `documents/editing.ts` imports a type) | import graph |
| Browser Agent | `browser/*` | **no** importer | import graph |
| Data Agent | `data/*` | **no** importer | import graph |
| Productivity (email/calendar) | `productivity/actions.ts` (previews, provider matrix) | **no** importer; real email/calendar only possible through a user-added MCP server | import graph |
| Renderer panels `research.tsx`, `data.tsx`, `documents.tsx` | yes | **not rendered** (no importer in the renderer) | grep |
| Domain routing | `shared/classifier.ts`, `core/taskPipeline.ts` | badge only; no routing | `chat.tsx:503,758` |
| Computer Agent | `windows/*` | yes | Phase 5.2 packaged E2E |
| Multi-agent | `orchestrator/*` | yes (opt-in) | tests; never run in Electron on Windows (`KNOWN_LIMITATIONS.md`) |
| REA / MCP | `mcp/*` | yes | REA runtime tests |
| Remote control | `remote/*` | yes (opt-in) | tests; not verified on a real phone |
| Long-term memory | — | not implemented (sessions + project instruction files only) | |

## 4. Known bugs / open items carried over

1. Phase 5.2: real vision model never verified — **a local `qwen2.5vl:3b` is now installed on this machine**, so this can be closed in Phase 6.
2. Phase 5.2: packaged `click`/`type` on UI elements and the NSIS installer not exercised.
3. Phase 5.3: Ctrl+Alt+Esc and "user input wins" have no live check.
4. Multi-agent never run inside Electron on Windows.
5. Full suite had 2 environmental failures in 5.2; a `phase1Core` PathGuard test fails again in this run (to be analysed, see test results).

## 5. Security concerns (to review in Gate M)

- Electron hardening and IPC sender validation are in place (verified by inspection).
- Commands are not sandboxed once approved (documented).
- Claude Code CLI provider bypasses KingAgent approvals (documented).
- Project instruction files can steer the agent (documented).
- Productivity send/delete gating exists only in unreachable code; real email actions today go through MCP tools, which default to `always_ask` (high risk) — acceptable.

## 6. Documentation inconsistencies

1. **README line 9/35** claims research, documents and data as capabilities of the app; research and data are not reachable, documents are read-only. **Unsupported capability claim.**
2. `docs/KNOWN_LIMITATIONS.md` header still says "Gate 4G … last update 0.3.2"; "UI language: English and Arabic" omits German.
3. `reports/PHASE_4_FINAL_REPORT.md` and `PHASE_3/PHASE_2` reports describe agents as "implemented" without stating they are not wired — same pattern Phase 5.1 found for Phase 5.
4. `documents/capabilities.ts` registers create/edit/convert/promote as `available` with no executor (registry overstates).
5. Items 1–8 of `GENERAL_AGENT_CAPABILITY_MATRIX.md` "Documentation inconsistencies" — to recheck in Gate Q.

## 7. Release blockers

| # | Blocker | Severity |
| --- | --- | --- |
| B1 | Research, Browser, Data, Productivity and document-writing capabilities are not reachable by the user or the agent, while the README presents KingAgent as handling research, documents and data | **Critical for a "general-purpose" release**; not a blocker for a coding-agent release with corrected docs |
| B2 | Domain classification does not route (badge only) | High (same root as B1) |
| B3 | CapabilityRegistry reports unexecutable document capabilities as `available` | Medium |
| B4 | Multi-agent and remote control never validated on Windows / a real phone | Medium (opt-in features) |

## 8. Decision required before implementation

Closing B1 means building agent tools (and IPC/UI) for four domains — a feature phase, not a validation phase.
The prompt says "do not rebuild" and "implement only improvements that fit the existing architecture and can be validated".
Two honest paths:

- **(a) Correct the claims** (README, registry availability, limitations) and release 0.3.6 as *ready with documented limitations* for coding + documents (read) + computer + REA/MCP.
- **(b) Wire the existing modules** as agent tools through the existing `ToolRegistry` + permission gate (research/web fetch, data, document write), then validate them — a multi-PR effort.

This audit recommends (a) first, (b) as Phase 6.1+, but the choice belongs to the product owner.
