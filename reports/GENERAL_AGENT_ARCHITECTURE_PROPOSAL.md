# KINGAGENT — General-Purpose Target Architecture Proposal (Phase 0)

Baseline: `main` at `535004f`, version `0.3.4`. Principle: **extend, do not rewrite**. Every proposed module names the existing files it reuses; a new service is proposed only where no existing component can be extended safely.

## 1. Target structure

```text
KINGAGENT CORE (existing AgentManager, generalized)
  Intent understanding · Task classification · Planning · Context · Verification
AGENT ORCHESTRATOR (existing orchestrator/, generalized task model)
  Decomposition · Task graph · Delegation · Model routing · Scheduling · Aggregation
SPECIALIZED AGENTS (roles as data, existing roles.ts pattern)
  Coding · Research · Document · Data · Computer · Automation · Productivity · Learning · Voice
UNIFIED TOOL LAYER (existing ToolRegistry + MCP + REA, capability-tagged)
  Built-ins · MCP · REA · Browser · Windows · Document-write · Data · External APIs
SHARED FOUNDATION (existing settings/sessions/logs, extended)
  Memory · Knowledge base · Permissions · Security · Audit · Sessions · Providers · Cost
```

## 2. Core generalization

### 2.1 Task model (new, small)
- Reuse: `TaskKind`/`TaskState` in `src/shared/agents.ts`, `TaskGraph` in `orchestrator/taskGraph.ts`.
- Add: `TaskDomain` (`coding | research | document | data | computer | automation | productivity | learning | voice | general`) and a `TaskSpec` (goal, domain, inputs, expected artifacts, verification method, permission profile, budget). `TASK_KINDS` grows domain kinds; existing kinds keep working.
- Workspace generalization: today a session is bound to one repository root enforced by `pathGuard.resolveInWorkspace`. Introduce a **workspace root per task** that may be a repo, a documents folder, or an app-managed artifact folder under userData. `resolveInWorkspace` already takes a root; the change is who chooses the root and how many roots a task may declare (read roots vs one write root). Git/worktree behavior applies only when the root is a repo.

### 2.2 Intent understanding and classification (new module, thin)
- New: `src/main/agent/taskClassifier.ts` — deterministic first pass (attachments, `@` files, slash commands, selected domain in UI) plus an optional small-model classification using the existing provider transports and the `titles.ts` pattern (one small request, capped output). Output is a `TaskSpec` draft the user can see and correct; classification never grants permissions.
- Prompt composition: extend `buildSystemPrompt()` (`systemPrompt.ts`) with domain blocks selected by `TaskSpec.domain`, keeping stable-text-first ordering for prompt caching. The coding workflow block becomes the coding domain block, not the universal one.

### 2.3 AgentManager evolution
- Keep `AgentManager` as the single execution loop for every domain. Changes are additive: `send()` accepts a `TaskSpec`; tool specs come from the registry filtered by role/domain allowlists; verification hooks run after the loop (tests for coding, citation check for research, file validation for documents).
- `createChild()`/`effective()` remain the delegation and permission-ceiling mechanism for all specialized agents.
- Context: add a summarization/compaction step beside existing `trimHistory` (provider-native where available, else a capped summarization request), stored as a session artifact so it is inspectable and deletable.

## 3. Orchestrator generalization

- Keep `Orchestrator`, `AgentRegistry`, `TaskGraph`, `RequestScheduler`, `ModelRouter`, `RunStore`, dashboard. Generalize:
  - Task nodes carry `TaskSpec` + artifact references, not only owned files. File-overlap scheduling stays for coding; artifact-overlap (same output document/dataset) reuses `FileLocks` semantics.
  - Isolation per domain: git worktree (coding, existing `WorktreeManager`); artifact folder copy (documents/data); browser profile partition (research); none/shared-read (productivity reads). Integration becomes "promote artifacts": trial-merge for code (existing `Integrator`), diff/preview + approval for documents, report acceptance for research.
  - Roles become registered profiles (extend `BUILTIN_ROLES`/`RoleProfile` with domain, tool allowlist incl. named MCP servers, model tier, permission profile). User-defined roles are data files validated like custom commands in `attachments.ts`.
- Execution strategies: make `automatic`/`parallel`/`hybrid` actually distinct or remove the distinction; today they behave the same (documented).

## 4. Unified tool layer

Extend `BuiltinTool` (`toolRegistry.ts`) with capability metadata, enforced in `tools.ts` at the same single gate:

```ts
interface ToolCapability {
  domain: TaskDomain[];
  sideEffect: "none" | "read" | "write-local" | "external-send" | "system" | "financial";
  dataSensitivity: "public" | "user" | "credential";
  reversible: boolean;
  requiresApproval: "never" | "policy" | "always";
}
```

- MCP tools get capability records per server/tool in settings (default: `external-send`/`always` until the user classifies them; server hints are advisory only, as today).
- REA tools keep their existing budget/core-subset logic (`reaConfig.ts`, `MCP_TOOL_BUDGET`) and gain a role allowlist so a research or security agent can be granted named REA tools explicitly.
- New tool families register through the same `defineTool` path: browser, windows, document-write, data. No family bypasses `gate()`.

## 5. Domain subsystems

### 5.1 Research (new `src/main/research/`)
- Browser: an isolated Electron `BrowserWindow`/`WebContentsView` partition (no preload, no Node, separate session partition, downloads denied by default) driven from main; or a user-configured search API. Page text extraction in a worker (reuse document-worker pattern), with source records (URL, title, fetched-at, excerpt hash) so citations are data, not model claims.
- Tools: `web_search`, `open_page`, `extract_text`, `compare_sources`, `save_research_report`. All page content wrapped as untrusted data (existing attachment-tagging pattern).
- Reuse: `httpJson.ts` guards for API search, `ToolLog`, approval gate for any form submission/login (default deny).

### 5.2 Computer (new `src/main/windows/`, last and most gated)
- Layers in order of risk: launch/activate apps and window list (read-mostly) → screenshot + vision → UI Automation tree inspection → mouse/keyboard synthesis. Each layer is a separate tool family with `sideEffect:"system"`, `requiresApproval:"always"` initially, per-app allowlists, a visible "agent is controlling" indicator, and a global stop shortcut wired to existing cancellation.
- No implementation in early phases; architecture reserves the tool-family slot and permission scopes now so later work does not retrofit policy.

### 5.3 Documents (extend `src/main/files/`)
- Keep readers untouched. Add writers beside them (`files/write/`): create DOCX/XLSX/PPTX/PDF from structured specs, edit via working copies with backup + diff/preview + approval, convert via the same capability declarations in `handlers.ts` (flip `edit`/`convert`/`validate` to available only when implemented and tested, as the current design already enforces).
- OCR as an optional worker step for scanned PDFs/images; previews rendered to images for the existing vision attachment path.

### 5.4 Data (new `src/main/data/`)
- CSV/XLSX/SQLite readers reusing `office.ts`/`detect.ts`; analysis in a resource-limited worker (document-worker pattern) with a small typed operation set first (filter, aggregate, join, chart spec), Python only as an approved `run_command` profile, never silent. Outputs are artifacts (tables, chart images, reports) with provenance.

### 5.5 Automation (new `src/main/automation/`)
- Workflow = saved `TaskSpec` graph (reuse `TaskGraph`) + trigger (schedule via a main-process timer service; file/event triggers later) + permission profile + run history (reuse `RunStore` shape). Unattended runs inherit the strictest profile: no external-send/financial/system actions without a fresh approval, which queues for the user (remote approval path already exists).
- Reuse custom commands/skills as workflow steps; `kingagent.json` scripts remain project-scoped.

### 5.6 Voice (new `src/main/voice/` + renderer capture)
- Provider-independent `SpeechToText`/`TextToSpeech` interfaces; implementations: local/offline where practical, configured provider APIs, OS speech where available. No paid provider mandatory. Microphone permission is currently denied for all web content (`main/index.ts`); voice capture must be an explicit, user-gesture-gated exception with a visible indicator.
- Languages ar/de/en align with existing i18n (`shared/i18n/{en,ar,de}.ts`) and `agentLanguage`. Interruption = existing cancel path.

### 5.7 Memory and knowledge (new `src/main/memory/`)
- Four distinct stores: temporary context (existing trimming), session history (existing `SessionStore`), project memory (per-workspace notes/index), persistent user memory (explicit, inspectable, deletable). Document indexing reuses file readers; vector search is optional and local-first; embedding models are currently listed-but-unusable in catalogs, so an embedding transport is a prerequisite decision.
- Memory writes are tool calls through the gate (`write-local`, user-visible), never silent model side effects. Retention/deletion UI and per-memory provenance (source session/document) are required before any automatic recall.

### 5.8 Productivity (extend connectors)
- Keep MCP as the transport (`connectors.ts`, `McpManager`, OAuth). Add per-integration capability classification and action previews (draft email, calendar invite) rendered by KingAgent before the MCP call, so approval shows the real-world effect, not raw tool JSON. Live-verify each vendor integration before marketing it; status per integration: implemented / configured / authenticated / live-verified.

## 6. Model routing (HYBRID)

- Preserve manual selection (`Settings.activeProviderId`, composer model picker) as authoritative. Automatic routing only recommends or, when the user enables it, selects among **configured and verified** models; it never silently replaces an explicit choice.
- Extend `ModelRouter` from task-kind→tier to capability matching: required tools, vision, audio, context size, latency class, cost evidence (existing pricing classes; Unknown stays Unknown, never inferred from names), availability (`markUnavailable` exists), user tier hints (exist).
- Tiers remain `fast`/`balanced`/`strong` (`Tier` in `modelRouter.ts`); domain defaults: classification/titles/extraction = fast; research synthesis, documents, data, coding = balanced; architecture, security, code review, complex planning = strong. Fallbacks and scheduler caps already exist.
- Verification state per model (connection/model/tool tests in `modelDiscovery.ts`) becomes a routing input: unverified models are routable only when the user pinned them.

## 7. Autonomy and permissions (SUPERVISED)

- One policy engine remains: extend `permissionPolicy.decide` operation types beyond read/write/command/MCP/git to the `sideEffect` classes in §4, with scopes: per-domain, per-integration, per-device (remote `REMOTE_SCOPES` already exist), per-agent ceiling (existing `permissionCeiling.ts`).
- Always-approve classes regardless of mode: external send (email/message/publish), financial, delete important data, install software, system settings, share private information, upload files, external account modification, computer-control input. Auto mode may only auto-run `none`/`read` and narrowly allowlisted `write-local` inside the task workspace (today's Auto behavior, generalized).
- Every approval shows an action preview (diff today; email draft, calendar invite, document preview, browser form summary tomorrow), is single-action (no "always allow" creep; remembered rules are explicit settings), is audit-logged (`ToolLog` + remote audit), and is cancellable with recovery (checkpoints for code; backups for documents; undo where the integration supports it).
- Deterministic rules decide; the model never classifies its own action's safety. ACP/Claude-CLI partial bypass is contained by mode capping today and must be re-examined before those providers drive non-coding domains.

## 8. Clients

- Desktop remains the backend: main process owns providers, tools, permissions, memory. The phone remote (`remote/server.ts` allowlist + scopes) is the template for future web/mobile clients: fixed method allowlist, device pairing, scoped approvals, audit. No client gets direct tool or secret access.

## 9. Migration risks

- Workspace-root generalization touches `pathGuard`, IPC, sessions, orchestrator worktrees: do it behind the existing root parameter with tests first.
- Tool capability metadata must default safely for existing MCP servers (most restrictive) to avoid silently widening permissions on upgrade.
- Settings schema changes require migration in `settings.ts` + tests (existing project rule).
- Prompt composition changes affect every provider; keep stable-prefix ordering and snapshot-test prompts per domain.
- REA packaging (`RunAsNode`, unpacked deps, postinstall patch) constrains Electron upgrades; budget for it in release phases.
