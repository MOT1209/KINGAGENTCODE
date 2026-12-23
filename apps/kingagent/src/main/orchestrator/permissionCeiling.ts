/**
 * Permission ceiling for child agents.
 *
 * There is no second permission engine: every agent's operation still goes through
 * `decide()` from agent/permissionPolicy.ts. This file only makes sure a child can never
 * be *more* permissive than its parent (and the parent never more than the global policy):
 *
 *  - `capMode(requested, ceiling)`: the effective session mode is the stricter of the two;
 *  - `capPermissions(requested, ceiling)`: per category the stricter of the two;
 *  - `decideForAgent(op, chain)`: evaluates the operation for every level of the chain
 *    (global → … → the agent) and returns the strictest answer. A "deny" anywhere wins.
 *
 * Strictness order: deny > ask > allow, and plan > manual > acceptEdits > auto.
 */
import type { PermissionMode, ToolPermissions } from "../../shared/types";
import type { SessionMode } from "../../shared/modes";
import { decide, type Operation, type PolicyAction, type PolicyDecision } from "../agent/permissionPolicy";

const ACTION_RANK: Record<PolicyAction, number> = { allow: 0, ask: 1, deny: 2 };
const MODE_RANK: Record<SessionMode, number> = { auto: 0, acceptEdits: 1, manual: 2, plan: 3 };

const stricterPerm = (a: PermissionMode, b: PermissionMode): PermissionMode => (ACTION_RANK[a] >= ACTION_RANK[b] ? a : b);

export function capMode(requested: SessionMode, ceiling: SessionMode): SessionMode {
  return MODE_RANK[requested] >= MODE_RANK[ceiling] ? requested : ceiling;
}

export function capPermissions(requested: ToolPermissions, ceiling: ToolPermissions): ToolPermissions {
  return {
    readFiles: stricterPerm(requested.readFiles, ceiling.readFiles),
    writeFiles: stricterPerm(requested.writeFiles, ceiling.writeFiles),
    runCommands: stricterPerm(requested.runCommands, ceiling.runCommands),
    mcpTools: stricterPerm(requested.mcpTools, ceiling.mcpTools),
    git: stricterPerm(requested.git, ceiling.git),
    web: stricterPerm(requested.web ?? "ask", ceiling.web ?? "ask"),
    computerUse: stricterPerm(requested.computerUse ?? "ask", ceiling.computerUse ?? "ask"),
  };
}

/** What one level of the chain grants: a session mode and tool permissions. */
export interface PermissionScope {
  mode: SessionMode;
  permissions: ToolPermissions;
}

/** The scope a child really gets: never wider than its parent's effective scope. */
export function childScope(parent: PermissionScope, requested: PermissionScope): PermissionScope {
  return { mode: capMode(requested.mode, parent.mode), permissions: capPermissions(requested.permissions, parent.permissions) };
}

/**
 * Decide an operation for an agent. `chain` runs from the global/session scope down to the
 * agent itself. The strictest decision wins; on a tie the earlier (higher) level's reason is kept.
 */
export function decideForAgent(op: Operation, chain: PermissionScope[]): PolicyDecision {
  if (chain.length === 0) throw new Error("decideForAgent needs at least the global scope.");
  let best: PolicyDecision | undefined;
  for (const scope of chain) {
    const d = decide(op, scope.mode, scope.permissions);
    if (!best || ACTION_RANK[d.action] > ACTION_RANK[best.action]) best = d;
  }
  return best!;
}

/** Tools an agent may be offered: the intersection of what its role asks for and what its parent has. */
export function intersectTools(requested: readonly string[], parentAllowed: readonly string[]): string[] {
  const allowed = new Set(parentAllowed);
  return requested.filter((t) => allowed.has(t));
}
