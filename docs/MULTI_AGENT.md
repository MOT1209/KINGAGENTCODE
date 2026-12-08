# Multi-agent orchestration (Gate 4N)

Status: **phase 1 of 3 — core engine, not yet wired into the agent loop or the UI.**
Everything is off by default (`Settings.agents.enabled = false`), so KingAgent behaves exactly as before.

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

## Not done yet (phase 1b–3)
- Delegation tools in `AgentManager` (spawn/await/report) and running a real model loop per agent.
- Tool-call → file-lock wiring, approval requests that name the requesting agent.
- Planner, review/integration pipeline, checkpoints/rollback, persistence and restart recovery, final report.
- Dashboard, hierarchy view, activity timeline, Agent Settings UI, i18n (en/ar/de) strings.
- Tested only on Linux with unit tests; nothing here has run inside Electron on Windows 11.
