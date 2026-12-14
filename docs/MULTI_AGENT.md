# Multi-agent orchestration (Gate 4N)

Status: **released in 0.3.4 — engine, delegation, review/integration, checkpoints, report, the Agents tab and Settings → Agents.**
Everything is off by default (`Settings.agents.enabled = false`), so KingAgent behaves exactly as before.
Turn it on in **Settings → Multi-agent** (see [Dashboard and settings](#dashboard-and-settings-ui)).

## Hierarchy (hard limits)
1 main orchestrator → 1–4 primary agents → 0–2 subagents each, at most 13 agents. Settings can lower the limits, never raise them (`src/shared/agents.ts`). Subagents cannot spawn.

## Modules (`apps/kingagent/src/main/orchestrator/`)
| File | Job | Reuses |
|---|---|---|
| `hierarchy.ts` | Agent tree, spawn rules, cascading cancel, model assignment only by the main | — |
| `taskGraph.ts` | Task states, dependency scheduling, duplicate/cycle refusal, file-overlap-aware runnable set | — |
| `fileLocks.ts` | Exclusive write / shared read locks, stale recovery, release-all per agent, conflict events | — |
| `scheduler.ts` | Global + per-provider request cap, priority queue, backoff retry on 429/5xx, cancel per agent | — |
| `permissionCeiling.ts` | A child is never more permissive than its parent; strictest decision in the chain wins | `agent/permissionPolicy.decide` (no second engine) |
| `modelRouter.ts` | Task kind → capability tier → configured provider, with fallbacks; no model names in code | `Settings.providers` |
| `worktrees.ts` | One git worktree + branch per agent, diff/changed files/commit, cleanup | `git.runGit` (hooks off, risky config refused) |

## How it runs
The user's own session is the **main orchestrator**. When enabled (and the session is not in Plan mode) its model gets six tools: `spawn_agent`, `wait_agents`, `agent_status`, `cancel_agent`, `retry_agent`, `agent_diff` (`orchestrator/orchestrator.ts`). Each delegated agent is an ordinary `AgentManager` session (`createChild`) whose workspace is its own git worktree under `userData/agent-worktrees`, so tools, path confinement, permissions, persistence and approvals are the existing ones.

- **Permissions:** an agent's mode and permissions are re-derived from its parent at *every* operation (`AgentManager.effective`): never wider than the parent, and a parent switched to Plan makes its agents read-only. Approval dialogs show which agent asks (`ApprovalRequest.agent`). In Manual mode the user also approves each agent start.
- **Tools:** each agent gets only its role's built-in tools (offered *and* enforced in `executeTool`); no MCP tools by default. A child's tools are intersected with its parent's, so a read-only parent cannot create a writer.
- **Models:** `ModelRouter` picks from the configured providers per task kind, with retry on another provider after a provider failure.
- **Concurrency:** every model request of every agent passes `RequestScheduler` (global + per-provider caps, token budget).
- **Files:** tasks that declare the same file never run together (task graph + write locks); changes outside the declared files are reported as warnings.
- **Cancel:** cancelling a primary cancels its subagents, aborts their sessions, drops queued requests and releases locks; stopping the main session stops everything.

## Review and integration (main orchestrator only)
Primary agents and subagents never merge; only the main orchestrator has `integrate_agent`, `list_checkpoints`, `checkpoint_diff`, `rollback_integration` and `final_report` (`orchestrator/integration.ts`). `integrate_agent` does, in order:
1. refuse if the repository is mid-merge/rebase, the agent is not completed, changed nothing, or is read-only but changed files;
2. policy check of every changed path (`decide`, a deny refuses);
3. refuse if the user has uncommitted changes in any of those files (never overwritten);
4. diff scan for credential-looking added lines and sensitive files (values are never echoed);
5. **trial merge in a temporary worktree**: conflicts are reported and nothing is touched; the optional `verify_command` runs there through the normal command policy and approval dialog; a failing or denied check refuses the integration;
6. **the user approves, always** (diff, check status and warnings shown; "NOT TESTED" if no check ran);
7. checkpoint (`refs/kingagent/checkpoints/<id>` + record in `userData/agent-checkpoints`), then a `--no-ff` merge commit on the current branch; aborted and left unchanged if it fails or if HEAD / the user's files moved meanwhile;
8. the check is repeated in the user's workspace; a failure is reported as failed and points to the rollback.

Rollback is `git revert -m 1` of our merge commit (history kept, later work stays), needs the user's approval, and aborts cleanly if it would overwrite uncommitted changes. `final_report` returns the request, plan, agents/models, tasks, files, checks and their results, errors, approval/security events and one honest status (VERIFIED only when every integrated change has a recorded passing check; otherwise PARTIAL / NOT VERIFIED / FAILED), with implemented / tested / passed / failed / not tested / requires-user-action lists.

Limits: the check runs in a fresh checkout of committed files, so it must work without installed dependencies (e.g. `npm ci && npm test`, which asks for approval as a high-risk command). Integrations of one run are serialized. Two agents that edited the same lines conflict at the second integration; resolving that is left to the orchestrator (for example, ask one agent to rework its change on top of the other).

## Persistence and restart recovery
Run state (hierarchy, task graph, per-agent bookkeeping, last 500 events) is written atomically to `userData/agent-runs/<mainSessionId>.json` shortly after every change and again when the application quits (`orchestrator/runStore.ts`). On the next start `Orchestrator.recover()`:
- restores runs whose main session still exists (others are dropped; a damaged file is renamed `*.corrupt`);
- keeps finished agents with their reports and branches, and keeps checkpoints;
- marks every unfinished agent **interrupted** (started ones: failed; never started ones: cancelled). **Nothing is restarted automatically**, since a command may have been half-way through. The interrupted attempt does not use up the retry budget;
- does not restore locks (so none can be stale);
- turns unfinished checkpoint records (`attempted`) into `failed` with a note, removes temporary `_trial-*` workspaces, and **reports** (never deletes) an unfinished merge in the project and `kingagent/*` branches that no run knows about.
The main model (or the user, through it) then decides with `retry_agent {id}`: it restarts a failed/cancelled agent in its existing workspace (partial work kept; the new attempt is told to inspect the workspace first), at most 3 times per agent, only by an ancestor, never for a finished parent. A late result from an older attempt is ignored.

## Dashboard and settings (UI)
- **Agents tab** (activity-bar button, CPU icon): progress, active agents (x / 13), tokens (shown only where the provider reports them, else "Unavailable"), checkpoints; the **hierarchy tree** (expand/collapse), **agent cards** (status, role, model/provider, task, tokens, Details / Cancel / Retry), the **activity timeline**, and a **detail view** per agent (task, owned files, dependencies, attempts, branch, changed files, output, workspace diff, log with events and the tail of its own conversation). It updates live from main-process change notifications (`agents:changed`, throttled to ~4/s).
- **Controls**: *Pause* (no new agent starts; running agents are **not** interrupted), *Resume*, *Cancel* (agent + its subtree), *Cancel all* (asks to click twice), *Retry* (failed/cancelled agents, max 3 restarts), *Report* (the final report as JSON). There is deliberately **no Start button**: agents start by themselves when their dependencies are done; pausing before delegating is the way to hold them.
- **Settings → Multi-agent**: enable, primary agents (1–4), subagents on/off and per primary (0–2), execution mode, simultaneous model requests (1–8), time limit per task, automatic retries (0–5), token budget, allowed providers. Invalid entries are rejected inline and never applied; values are clamped again by `normalizeAgentSettings` on save. Strings exist in English, Arabic and German (checked by `tests/i18n.test.ts`).
- IPC: `agents:dashboard`, `agents:detail`, `agents:report`, `agents:control` (arguments validated in `main/ipc.ts`).

`maxContextChars` is enforced on the instructions and brief handed to each agent (cut with a notice); it does not limit what an agent reads later with its tools. `perProviderConcurrency` is enforced by the scheduler but only editable in `settings.json`.
Execution modes: `sequential` runs one task at a time; `automatic`, `parallel` and `hybrid` currently behave the same (parallel, with tasks that share a file kept apart).

## Not done yet
- A separate planner step (the main model plans itself), user-defined roles, per-agent model override UI.
- The UI was checked in a browser with mocked data (English, Arabic, German); it has not been run inside Electron on Windows 11. Pause is per run, not per agent; the dashboard follows the open session only.
- Subagents branch from the run's base commit, not from their primary's uncommitted work.
- Cost estimates are not shown (no reliable pricing data wired in); token usage is shown only where the provider reports it, else "Unavailable".
- Tested on Linux with unit/integration tests, real git repositories and a scripted local model; nothing has run inside Electron on Windows 11.
