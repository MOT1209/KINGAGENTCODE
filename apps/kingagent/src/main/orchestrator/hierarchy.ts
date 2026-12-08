/**
 * AgentRegistry: the agent tree and its hard rules.
 *
 *  - exactly one main orchestrator (level "main"), the only root;
 *  - at most `maxPrimaryAgents` primaries (≤ 4) under it;
 *  - at most `effectiveSubagentCap` subagents (≤ 2) under each primary;
 *  - subagents can never spawn;
 *  - at most 13 agents in total.
 *
 * Only the main orchestrator creates primaries; only a primary creates its own
 * subagents. Pure data structure: it starts no model request and touches no files.
 */
import { randomUUID } from "node:crypto";
import {
  HARD_MAX_PRIMARY,
  HARD_MAX_SUBAGENTS_PER_PRIMARY,
  HARD_MAX_TOTAL_AGENTS,
  effectiveSubagentCap,
  type AgentLevel,
  type AgentSettings,
  type AgentStatus,
} from "../../shared/agents";

export class HierarchyError extends Error {
  constructor(
    readonly code: "limit-primary" | "limit-sub" | "limit-total" | "sub-cannot-spawn" | "not-found" | "not-allowed" | "subagents-disabled",
    message: string,
  ) {
    super(message);
  }
}

export interface AgentNode {
  id: string;
  level: AgentLevel;
  parentId: string | null;
  name: string;
  role: string;
  status: AgentStatus;
  /** Provider id and model chosen by the orchestrator for this agent. */
  providerId?: string;
  model?: string;
  currentTaskId?: string;
  createdAt: string;
  endedAt?: string;
  error?: string;
}

export interface SpawnSpec {
  name: string;
  role: string;
  providerId?: string;
  model?: string;
}

const TERMINAL: readonly AgentStatus[] = ["completed", "failed", "cancelled"];
export const isTerminalAgent = (s: AgentStatus): boolean => TERMINAL.includes(s);

export class AgentRegistry {
  private readonly nodes = new Map<string, AgentNode>();
  mainId: string;

  constructor(
    private settings: AgentSettings,
    private readonly now: () => string = () => new Date().toISOString(),
    mainName = "Main Orchestrator",
  ) {
    const main: AgentNode = { id: `agent-${randomUUID()}`, level: "main", parentId: null, name: mainName, role: "orchestrator", status: "idle", createdAt: this.now() };
    this.mainId = main.id;
    this.nodes.set(main.id, main);
  }

  /** Plain copy of every agent, for persistence. */
  snapshot(): AgentNode[] {
    return this.all().map((n) => ({ ...n }));
  }

  /** Replace the tree with a stored one (recovery after a restart). Needs exactly one main agent. */
  loadSnapshot(nodes: AgentNode[]): void {
    const mains = nodes.filter((n) => n.level === "main" && n.parentId === null);
    if (mains.length !== 1) throw new HierarchyError("not-found", "A stored hierarchy needs exactly one main agent.");
    const ids = new Set(nodes.map((n) => n.id));
    if (ids.size !== nodes.length || nodes.some((n) => n.parentId !== null && !ids.has(n.parentId))) throw new HierarchyError("not-found", "The stored hierarchy is inconsistent.");
    this.nodes.clear();
    for (const n of nodes) this.nodes.set(n.id, { ...n });
    this.mainId = mains[0]!.id;
  }

  /**
   * Bring a finished agent back to "idle" (user-directed retry). The same limits apply as for
   * a new agent, and its parent must still be alive.
   */
  revive(id: string): AgentNode {
    const n = this.require(id);
    if (n.level === "main") throw new HierarchyError("not-allowed", "The main orchestrator cannot be retried.");
    if (!isTerminalAgent(n.status)) return n;
    const parent = this.require(n.parentId!);
    if (isTerminalAgent(parent.status)) throw new HierarchyError("not-allowed", "Its parent agent has finished, so it cannot be restarted.");
    if (this.live().length >= HARD_MAX_TOTAL_AGENTS) throw new HierarchyError("limit-total", `At most ${HARD_MAX_TOTAL_AGENTS} agents are allowed in total.`);
    const siblings = this.children(parent.id).filter((c) => c.id !== n.id && !isTerminalAgent(c.status)).length;
    const cap = n.level === "primary" ? Math.min(HARD_MAX_PRIMARY, this.settings.maxPrimaryAgents) : Math.min(HARD_MAX_SUBAGENTS_PER_PRIMARY, effectiveSubagentCap(this.settings));
    if (siblings >= cap) throw new HierarchyError(n.level === "primary" ? "limit-primary" : "limit-sub", `At most ${cap} ${n.level === "primary" ? "primary agents" : "subagents"} can be active at once.`);
    n.status = "idle";
    delete n.endedAt;
    delete n.error;
    return n;
  }

  /** Apply new settings. Existing agents are never removed; new limits apply to later spawns. */
  updateSettings(settings: AgentSettings): void {
    this.settings = settings;
  }

  get(id: string): AgentNode | undefined {
    return this.nodes.get(id);
  }

  require(id: string): AgentNode {
    const n = this.nodes.get(id);
    if (!n) throw new HierarchyError("not-found", `Unknown agent ${id}.`);
    return n;
  }

  all(): AgentNode[] {
    return [...this.nodes.values()];
  }

  children(id: string): AgentNode[] {
    return this.all().filter((n) => n.parentId === id);
  }

  /** Agents that still count against the limits (not finished). */
  private live(): AgentNode[] {
    return this.all().filter((n) => !isTerminalAgent(n.status));
  }

  /** Number of agents that are not finished, main included. */
  liveCount(): number {
    return this.live().length;
  }

  /**
   * Create an agent under `parentId` on behalf of `requesterId`. The requester must be the
   * parent: the main creates primaries, a primary creates its own subagents.
   */
  spawn(requesterId: string, parentId: string, spec: SpawnSpec): AgentNode {
    const requester = this.require(requesterId);
    const parent = this.require(parentId);
    if (requester.level === "sub") throw new HierarchyError("sub-cannot-spawn", "Subagents cannot create agents.");
    if (requester.id !== parent.id) throw new HierarchyError("not-allowed", "An agent can only create agents directly below itself.");
    if (isTerminalAgent(parent.status)) throw new HierarchyError("not-allowed", "A finished agent cannot create agents.");
    if (this.live().length >= HARD_MAX_TOTAL_AGENTS) throw new HierarchyError("limit-total", `At most ${HARD_MAX_TOTAL_AGENTS} agents are allowed in total.`);

    let level: AgentLevel;
    if (parent.level === "main") {
      level = "primary";
      const primaries = this.children(parent.id).filter((c) => !isTerminalAgent(c.status)).length;
      const cap = Math.min(HARD_MAX_PRIMARY, this.settings.maxPrimaryAgents);
      if (primaries >= cap) throw new HierarchyError("limit-primary", `At most ${cap} primary agents are allowed.`);
    } else {
      level = "sub";
      if (!this.settings.subagentsEnabled) throw new HierarchyError("subagents-disabled", "The subagent system is disabled in the settings.");
      const subs = this.children(parent.id).filter((c) => !isTerminalAgent(c.status)).length;
      const cap = Math.min(HARD_MAX_SUBAGENTS_PER_PRIMARY, effectiveSubagentCap(this.settings));
      if (subs >= cap) throw new HierarchyError("limit-sub", `A primary agent can have at most ${cap} subagents.`);
    }

    const node: AgentNode = {
      id: `agent-${randomUUID()}`,
      level,
      parentId: parent.id,
      name: spec.name.slice(0, 80),
      role: spec.role.slice(0, 80),
      status: "idle",
      createdAt: this.now(),
      ...(spec.providerId ? { providerId: spec.providerId } : {}),
      ...(spec.model ? { model: spec.model } : {}),
    };
    this.nodes.set(node.id, node);
    return node;
  }

  setStatus(id: string, status: AgentStatus, error?: string): AgentNode {
    const n = this.require(id);
    n.status = status;
    if (isTerminalAgent(status)) n.endedAt = this.now();
    if (error !== undefined) n.error = error;
    return n;
  }

  setTask(id: string, taskId: string | undefined): void {
    const n = this.require(id);
    if (taskId === undefined) delete n.currentTaskId;
    else n.currentTaskId = taskId;
  }

  /**
   * Change an agent's model. Only the main orchestrator may do it; a primary can *request*
   * a change for itself or its subagents but the decision stays with the orchestrator.
   */
  assignModel(requesterId: string, targetId: string, providerId: string, model: string): AgentNode {
    const requester = this.require(requesterId);
    if (requester.level !== "main") throw new HierarchyError("not-allowed", "Only the main orchestrator can change an agent's model.");
    const t = this.require(targetId);
    t.providerId = providerId;
    t.model = model;
    return t;
  }

  /** The agent and everything below it, parents before children. */
  subtree(id: string): AgentNode[] {
    const out: AgentNode[] = [];
    const walk = (n: AgentNode) => {
      out.push(n);
      for (const c of this.children(n.id)) walk(c);
    };
    walk(this.require(id));
    return out;
  }

  /**
   * Cancel an agent and, with it, every unfinished agent below it. Returns the agents that
   * changed (children first), so the caller can abort their runs and release their locks.
   * The main orchestrator is only cancelled when asked for it explicitly by id.
   */
  cancel(id: string): AgentNode[] {
    const changed: AgentNode[] = [];
    for (const n of this.subtree(id).reverse()) {
      if (isTerminalAgent(n.status)) continue;
      this.setStatus(n.id, "cancelled");
      delete n.currentTaskId;
      changed.push(n);
    }
    return changed;
  }

  /** Agents that are not finished although every ancestor is: nothing should be orphaned. */
  orphans(): AgentNode[] {
    return this.all().filter((n) => {
      if (isTerminalAgent(n.status) || !n.parentId) return false;
      const p = this.nodes.get(n.parentId);
      return !p || (p.status === "cancelled" || p.status === "failed");
    });
  }
}
