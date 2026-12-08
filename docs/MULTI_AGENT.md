# Multi-agent orchestration (Gate 4N)

Status: **phase 1 complete — engine wired into the agent loop; no UI yet.**
Everything is off by default (`Settings.agents.enabled = false`), so KingAgent behaves exactly as before.
There is no settings screen yet: to try it, set `"agents": { "enabled": true }` in `settings.json` (userData).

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
The user's own session is the **main orchestrator**. When enabled (and the session is not in Plan mode) its model gets five tools: `spawn_agent`, `wait_agents`, `agent_status`, `cancel_agent`, `agent_diff` (`orchestrator/orchestrator.ts`). Each delegated agent is an ordinary `AgentManager` session (`createChild`) whose workspace is its own git worktree under `userData/agent-worktrees`, so tools, path confinement, permissions, persistence and approvals are the existing ones.

- **Permissions:** an agent's mode and permissions are re-derived from its parent at *every* operation (`AgentManager.effective`): never wider than the parent, and a parent switched to Plan makes its agents read-only. Approval dialogs show which agent asks (`ApprovalRequest.agent`). In Manual mode the user also approves each agent start.
- **Tools:** each agent gets only its role's built-in tools (offered *and* enforced in `executeTool`); no MCP tools by default. A child's tools are intersected with its parent's, so a read-only parent cannot create a writer.
- **Models:** `ModelRouter` picks from the configured providers per task kind, with retry on another provider after a provider failure.
- **Concurrency:** every model request of every agent passes `RequestScheduler` (global + per-provider caps, token budget).
- **Files:** tasks that declare the same file never run together (task graph + write locks); changes outside the declared files are reported as warnings.
- **Cancel:** cancelling a primary cancels its subagents, aborts their sessions, drops queued requests and releases locks; stopping the main session stops everything.

## Not done yet (phase 2–3)
- Review/integration pipeline (merge agent branches into the user's workspace, run tests, security checks), checkpoints/rollback, final execution report. **Agent work stays on its branch; nothing is merged automatically.** Worktrees are not cleaned up automatically yet.
- Persistence and recovery after an application restart (hierarchy and task graph are in memory; a restart drops running agents and their locks).
- A planner step beyond what the main model decides itself; user-defined roles; per-agent model override UI.
- Dashboard, hierarchy view, activity timeline, Agent Settings UI (the events exist: `Orchestrator.events()`), i18n for them.
- Subagents branch from the run's base commit, not from their primary's uncommitted work.
- Cost estimates are not shown (no reliable pricing data wired in); token usage is real where the provider reports it.
- Tested on Linux with unit tests and a scripted local model; nothing has run inside Electron on Windows 11.
