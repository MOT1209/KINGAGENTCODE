/**
 * Orchestrator: runs delegated agents for a user's session.
 *
 * The user's own session is the main orchestrator (level "main"). Its model gets the
 * delegation tools (spawn_agent, wait_agents, agent_status, cancel_agent, agent_diff).
 * Each delegated agent is an ordinary AgentManager session whose workspace is its own git
 * worktree; permissions, tools, path confinement and persistence are therefore the
 * existing ones. This class adds what is new: the hierarchy, the task graph, locks,
 * model routing, the global request limit, cancellation and the event trail.
 *
 * Nothing here merges into the user's workspace: finished work stays on the agent's branch
 * for the main orchestrator to review (integration pipeline: next phase).
 */
import { z } from "zod";
import type { AgentEvent, ProviderConfig, SessionMode, Settings } from "../../shared/types";
import { TASK_KINDS, effectiveSubagentCap, type AgentSettings, type TaskKind } from "../../shared/agents";
import type { ChildSpec, TurnGate } from "../agent/manager";
import type { DelegationHost } from "../agent/tools";
import type { ToolSpec } from "../agent/providers/types";
import { AgentRegistry, HierarchyError, isTerminalAgent, type AgentNode } from "./hierarchy";
import { TaskGraph, TaskGraphError } from "./taskGraph";
import { FileLocks } from "./fileLocks";
import { RequestCancelled, RequestScheduler } from "./scheduler";
import { ModelRouter, NoModelAvailable, type Tier } from "./modelRouter";
import { WorktreeManager, type AgentWorkspace } from "./worktrees";
import { BUILTIN_ROLES, buildBrief, findRole, toolsFor } from "./roles";
import { intersectTools } from "./permissionCeiling";

/** What the orchestrator needs from AgentManager (which implements it as is). */
export interface AgentRunner {
  createChild(projectPath: string, mode: SessionMode, child: ChildSpec): { id: string };
  send(id: string, text: string): Promise<void>;
  cancel(id: string): void;
  lastRun(id: string): { reason: string | undefined; text: string };
  load(id: string): { mode: SessionMode; projectPath: string; usage?: { input: number; output: number } };
}

export type OrchestratorEventType =
  | "run-started"
  | "agent-created"
  | "subagent-created"
  | "task-assigned"
  | "model-selected"
  | "execution-started"
  | "file-modified"
  | "approval-requested"
  | "conflict-detected"
  | "retry"
  | "task-completed"
  | "task-failed"
  | "cancelled"
  | "error";

export interface OrchestratorEvent {
  at: string;
  runId: string;
  type: OrchestratorEventType;
  agentId?: string;
  taskId?: string;
  detail: string;
}

export interface AgentReport {
  agentId: string;
  name: string;
  role: string;
  level: string;
  status: string;
  taskId?: string;
  provider?: string;
  model?: string;
  summary?: string;
  changedFiles?: string[];
  warnings?: string[];
  branch?: string;
  error?: string;
  tokens?: { input: number; output: number };
}

export interface OrchestratorDeps {
  runner: AgentRunner;
  getSettings: () => Settings;
  /** Whether a provider can run now (credential stored, local server up …). */
  isProviderUsable?: (p: ProviderConfig) => boolean;
  /** Base directory for agent worktrees (outside the project). */
  worktreeBase: string;
  /** Ask the user (Manual mode asks before an agent is started). */
  requestApproval?: (req: { title: string; detail: string; sessionId: string; mode: SessionMode; args?: unknown }, signal: AbortSignal) => Promise<{ approved: boolean; feedback?: string }>;
  onEvent?: (e: OrchestratorEvent) => void;
  /** Tests inject a clock and a scheduler sleep. */
  now?: () => string;
  scheduler?: RequestScheduler;
}

interface AgentRt {
  agentId: string;
  taskId: string;
  readOnly: boolean;
  allowedTools: string[];
  brief: string;
  sessionIds: string[];
  workspace?: AgentWorkspace;
  excludeProviders: Set<string>;
  cancelled: boolean;
  timedOut: boolean;
  report: { summary?: string; changed?: string[]; warnings?: string[]; error?: string };
  requestedMode: SessionMode;
}

interface Run {
  id: string;
  mainSessionId: string;
  projectPath: string;
  registry: AgentRegistry;
  graph: TaskGraph;
  locks: FileLocks;
  worktrees: WorktreeManager;
  agents: Map<string, AgentRt>;
  events: OrchestratorEvent[];
  waiters: Set<() => void>;
}

const MAX_EVENTS = 2000;
const TOOL_NAMES = ["spawn_agent", "wait_agents", "agent_status", "cancel_agent", "agent_diff"] as const;
const DIFF_LIMIT = 20_000;

const spawnSchema = z.object({
  name: z.string().min(1).max(60),
  role: z.string().min(1).max(40),
  kind: z.enum(TASK_KINDS).optional(),
  task: z.string().min(1).max(8000),
  files: z.array(z.string().min(1).max(300)).max(50).optional(),
  depends_on: z.array(z.string()).max(12).optional(),
  read_only: z.boolean().optional(),
  priority: z.number().int().min(-10).max(10).optional(),
});
const idsSchema = z.object({ ids: z.array(z.string()).max(13).optional() });
const idSchema = z.object({ id: z.string().min(1) });

function ok(content: string) {
  return { content, isError: false };
}
function err(content: string) {
  return { content, isError: true };
}

export class Orchestrator {
  private readonly runs = new Map<string, Run>();
  private readonly bySession = new Map<string, { run: Run; agentId: string }>();
  private readonly router = new ModelRouter();
  private readonly scheduler: RequestScheduler;
  private readonly now: () => string;
  private nextRun = 1;

  constructor(private readonly deps: OrchestratorDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
    const s = deps.getSettings().agents;
    this.scheduler = deps.scheduler ?? new RequestScheduler({ maxConcurrent: s.maxConcurrentRequests, perProvider: s.perProviderConcurrency });
  }

  private get settings(): AgentSettings {
    return this.deps.getSettings().agents;
  }

  /* ------------------------------------------------------------------ hooks for AgentManager */

  /** AgentDeps.delegation: the delegation tools for a session, or undefined when it gets none. */
  delegation = (sessionId: string): DelegationHost | undefined => {
    if (!this.settings.enabled) return undefined;
    const child = this.bySession.get(sessionId);
    if (child) {
      const rt = child.run.agents.get(child.agentId);
      const node = child.run.registry.get(child.agentId);
      if (!rt || !node || node.level !== "primary") return undefined; // subagents get no delegation tools
      return this.hostFor(child.run, child.agentId, sessionId, "primary");
    }
    let mode: SessionMode;
    try {
      mode = this.deps.runner.load(sessionId).mode;
    } catch {
      return undefined;
    }
    if (mode === "plan") return undefined; // Plan mode is read-only: no delegation
    const run = this.ensureRun(sessionId);
    return run ? this.hostFor(run, run.registry.mainId, sessionId, "main") : undefined;
  };

  /** AgentDeps.turnGate: every model request of every agent passes the global limiter. */
  turnGate: TurnGate = async (info, run, signal) => {
    const s = this.settings;
    if (!s.enabled) return run(signal);
    this.scheduler.setLimits({ maxConcurrent: s.maxConcurrentRequests, perProvider: s.perProviderConcurrency });
    if (s.tokenBudget > 0 && this.tokensUsed() >= s.tokenBudget) {
      throw new Error(`The token budget of ${s.tokenBudget} for delegated agents is used up.`);
    }
    return this.scheduler.run({ agentId: info.agentId ?? info.sessionId, providerId: info.providerId }, () => run(signal));
  };

  /** Feed AgentManager's events here: tracks agent status, approvals and file changes. */
  onSessionEvent(e: AgentEvent): void {
    const hit = this.bySession.get(e.sessionId);
    if (!hit) return;
    const { run, agentId } = hit;
    const rt = run.agents.get(agentId);
    const node = run.registry.get(agentId);
    if (!rt || !node || isTerminalAgent(node.status)) return;
    if (e.type === "status") {
      const task = run.graph.get(rt.taskId);
      if (e.status === "awaiting-approval") {
        run.registry.setStatus(agentId, "needs-approval");
        if (task?.state === "running") run.graph.transition(task.id, "needs-approval");
        this.emit(run, "approval-requested", `${node.name} waits for the user's approval.`, agentId, rt.taskId);
      } else if (e.status === "thinking" || e.status === "running-tool") {
        if (node.status === "needs-approval") {
          run.registry.setStatus(agentId, "running");
          if (task?.state === "needs-approval") run.graph.transition(task.id, "running");
        }
      }
    } else if (e.type === "transcript" && e.item.kind === "tool" && e.item.status === "ok" && (e.item.name === "write_file" || e.item.name === "edit_file")) {
      const p = (e.item.input as { path?: unknown } | undefined)?.path;
      if (typeof p === "string") this.emit(run, "file-modified", p, agentId, rt.taskId);
    }
    this.notify(run);
  }

  /** The user cancelled or deleted the main session: stop everything it started. */
  onMainSessionStopped(sessionId: string): void {
    const run = this.runs.get(sessionId);
    if (run) this.cancelAgent(run, run.registry.mainId, "the main session was stopped");
  }

  /* ------------------------------------------------------------------ queries (dashboard, tests) */

  runFor(mainSessionId: string): Run | undefined {
    return this.runs.get(mainSessionId);
  }

  events(mainSessionId: string): OrchestratorEvent[] {
    return [...(this.runs.get(mainSessionId)?.events ?? [])];
  }

  reports(run: Run, ids?: string[]): AgentReport[] {
    const nodes = ids?.length ? ids.map((i) => run.registry.get(i)).filter((n): n is AgentNode => !!n) : run.registry.all().filter((n) => n.level !== "main");
    return nodes.map((n) => this.report(run, n));
  }

  tokensUsed(): number {
    let total = 0;
    for (const run of this.runs.values()) for (const rt of run.agents.values()) total += this.usageOf(rt).input + this.usageOf(rt).output;
    return total;
  }

  private usageOf(rt: AgentRt): { input: number; output: number } {
    let input = 0;
    let output = 0;
    for (const id of rt.sessionIds) {
      try {
        const u = this.deps.runner.load(id).usage;
        if (u) {
          input += u.input;
          output += u.output;
        }
      } catch {
        // session gone
      }
    }
    return { input, output };
  }

  private report(run: Run, n: AgentNode): AgentReport {
    const rt = run.agents.get(n.id);
    const task = rt ? run.graph.get(rt.taskId) : undefined;
    return {
      agentId: n.id,
      name: n.name,
      role: n.role,
      level: n.level,
      status: n.status,
      ...(task ? { taskId: task.id } : {}),
      ...(n.providerId ? { provider: n.providerId } : {}),
      ...(n.model ? { model: n.model } : {}),
      ...(rt?.report.summary ? { summary: rt.report.summary } : {}),
      ...(rt?.report.changed ? { changedFiles: rt.report.changed } : {}),
      ...(rt?.report.warnings?.length ? { warnings: rt.report.warnings } : {}),
      ...(rt?.workspace ? { branch: rt.workspace.branch } : {}),
      ...((rt?.report.error ?? n.error) ? { error: rt?.report.error ?? n.error } : {}),
      ...(rt ? { tokens: this.usageOf(rt) } : {}),
    };
  }

  /* ------------------------------------------------------------------ runs */

  private ensureRun(mainSessionId: string): Run | undefined {
    let run = this.runs.get(mainSessionId);
    if (run) return run;
    let projectPath: string;
    try {
      projectPath = this.deps.runner.load(mainSessionId).projectPath;
    } catch {
      return undefined;
    }
    if (!projectPath) return undefined;
    const id = `run-${String(this.nextRun++).padStart(3, "0")}-${Math.random().toString(16).slice(2, 8)}`;
    run = {
      id,
      mainSessionId,
      projectPath,
      registry: new AgentRegistry(this.settings, this.now),
      graph: new TaskGraph(this.now),
      locks: new FileLocks(),
      worktrees: new WorktreeManager(projectPath, `${this.deps.worktreeBase}`),
      agents: new Map(),
      events: [],
      waiters: new Set(),
    };
    const r = run;
    r.locks.setConflictListener((c) => this.emit(r, "conflict-detected", `${c.requester} wants ${c.path}, held by ${c.holder.agentId}.`, c.requester));
    this.runs.set(mainSessionId, r);
    this.emit(r, "run-started", `Run ${id} for ${projectPath}`);
    return r;
  }

  private emit(run: Run, type: OrchestratorEventType, detail: string, agentId?: string, taskId?: string): void {
    const ev: OrchestratorEvent = { at: this.now(), runId: run.id, type, detail: detail.slice(0, 500), ...(agentId ? { agentId } : {}), ...(taskId ? { taskId } : {}) };
    run.events.push(ev);
    if (run.events.length > MAX_EVENTS) run.events.splice(0, run.events.length - MAX_EVENTS);
    this.deps.onEvent?.(ev);
  }

  private notify(run: Run): void {
    for (const w of [...run.waiters]) w();
  }

  /* ------------------------------------------------------------------ delegation tools */

  private hostFor(run: Run, callerId: string, callerSessionId: string, level: "main" | "primary"): DelegationHost {
    const subCap = effectiveSubagentCap(this.settings);
    const specs = this.specs(level);
    const guidance =
      level === "main"
        ? `## Delegation (multi-agent)\nYou are the orchestrator. For a complex request, split it into independent tasks and delegate with spawn_agent (at most ${this.settings.maxPrimaryAgents} primary agents${subCap ? `, each may add up to ${subCap} subagents` : ""}); do small or sequential work yourself. Give every agent a precise task, the files it owns (agents must not share files), and dependencies. Then wait_agents, read each report, check agent_diff, and tell the user what was done and what was not verified. Never present an agent's claim as verified without checking it. Agents work in isolated branches; their changes are not in the user's workspace until integrated.`
        : `## Delegation\nYou may delegate small independent pieces with spawn_agent (up to ${subCap} subagents), then wait_agents and review with agent_diff.`;
    return {
      specs,
      guidance,
      handles: (name) => (TOOL_NAMES as readonly string[]).includes(name),
      call: async (name, input, signal) => {
        try {
          switch (name) {
            case "spawn_agent":
              return await this.toolSpawn(run, callerId, callerSessionId, input, signal);
            case "wait_agents":
              return await this.toolWait(run, callerId, input, signal);
            case "agent_status":
              return ok(JSON.stringify({ progress: run.graph.progress(), tasks: run.graph.summary(), agents: this.reports(run) }, null, 1).slice(0, 20_000));
            case "cancel_agent": {
              const { id } = idSchema.parse(input);
              if (!this.isDescendant(run, callerId, id)) return err("You can only cancel agents you created.");
              const changed = this.cancelAgent(run, id, "cancelled by its parent");
              return ok(`Cancelled ${changed.length} agent(s).`);
            }
            case "agent_diff": {
              const { id } = idSchema.parse(input);
              if (!this.isDescendant(run, callerId, id)) return err("You can only inspect agents you created.");
              return await this.toolDiff(run, id);
            }
            default:
              return err(`Unknown tool ${name}.`);
          }
        } catch (e) {
          if (e instanceof z.ZodError) return err(`Invalid input: ${e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
          if (e instanceof HierarchyError || e instanceof TaskGraphError || e instanceof NoModelAvailable) return err(e.message);
          return err((e as Error).message || String(e));
        }
      },
    };
  }

  private specs(level: "main" | "primary"): ToolSpec[] {
    const out: ToolSpec[] = [
      {
        name: "spawn_agent",
        description: `Start a delegated agent in its own isolated git workspace. ${level === "main" ? "It becomes a primary agent." : "It becomes your subagent (it cannot create agents)."} Returns its id immediately; it runs in the background when its dependencies are done. Roles: ${BUILTIN_ROLES.map((r) => r.id).join(", ")} (any other name works and gets standard tools). The model is chosen by KingAgent.`,
        inputSchema: {
          type: "object",
          properties: {
            name: { type: "string", description: "Short unique label, e.g. 'api-tests'." },
            role: { type: "string" },
            kind: { type: "string", enum: [...TASK_KINDS], description: "Type of work; defaults from the role. Drives model choice." },
            task: { type: "string", description: "Complete instructions: objective, context, deliverables, completion criteria." },
            files: { type: "array", items: { type: "string" }, description: "Repo-relative paths this agent will write. Tasks that share a file never run at the same time." },
            depends_on: { type: "array", items: { type: "string" }, description: "Agent ids that must complete successfully first." },
            read_only: { type: "boolean", description: "Give it read-only tools." },
            priority: { type: "integer" },
          },
          required: ["name", "role", "task"],
        },
        validatedLocally: true,
      },
      {
        name: "wait_agents",
        description: "Wait until the given agents (default: all you created) have finished, then return their reports. Returns early if the user cancels.",
        inputSchema: { type: "object", properties: { ids: { type: "array", items: { type: "string" } } } },
        validatedLocally: true,
      },
      { name: "agent_status", description: "Current hierarchy, task progress and reports of all agents (no waiting).", inputSchema: { type: "object", properties: {} }, validatedLocally: true },
      {
        name: "cancel_agent",
        description: "Cancel an agent you created and everything below it.",
        inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
        validatedLocally: true,
      },
      {
        name: "agent_diff",
        description: "The unified diff of everything an agent changed in its workspace.",
        inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
        validatedLocally: true,
      },
    ];
    return out;
  }

  private isDescendant(run: Run, ancestorId: string, id: string): boolean {
    if (ancestorId === id) return false;
    return run.registry.subtree(ancestorId).some((n) => n.id === id);
  }

  private async toolSpawn(run: Run, callerId: string, callerSessionId: string, input: unknown, signal: AbortSignal) {
    run.registry.updateSettings(this.settings);
    const a = spawnSchema.parse(input);
    const role = findRole(a.role);
    const kind: TaskKind = a.kind ?? role?.defaultKind ?? "coding";
    const caller = run.registry.require(callerId);
    // A child never gets more than its parent: a read-only parent only creates read-only children.
    const callerRt = run.agents.get(callerId);
    const readOnly = (a.read_only ?? role?.readOnly ?? false) || (callerRt?.readOnly ?? false);

    // Manual mode: the user approves each agent before it starts (its own actions are still gated one by one).
    const callerMode = this.deps.runner.load(callerSessionId).mode;
    if (callerMode === "manual" && this.deps.requestApproval) {
      const res = await this.deps.requestApproval(
        {
          title: `Start agent: ${a.name} (${a.role})`,
          detail: `${a.task.slice(0, 600)}${a.files?.length ? `\nFiles: ${a.files.join(", ")}` : ""}\nTools: ${readOnly ? "read-only" : "read and write"}`,
          sessionId: callerSessionId,
          mode: callerMode,
          args: { name: a.name, role: a.role, kind, files: a.files },
        },
        signal,
      );
      if (!res.approved) return err(`The user declined to start this agent.${res.feedback ? ` User feedback: ${res.feedback}` : ""}`);
    }

    const node = run.registry.spawn(callerId, callerId, { name: a.name, role: a.role });
    try {
      const deps: string[] = [];
      for (const d of a.depends_on ?? []) {
        const dep = run.agents.get(d);
        if (!dep) throw new TaskGraphError("unknown-dependency", `Unknown agent in depends_on: ${d}.`);
        deps.push(dep.taskId);
      }
      const parentTask = caller.currentTaskId ?? null;
      const task = run.graph.add({ parentId: parentTask, kind, description: a.task, dependsOn: deps, files: a.files ?? [], priority: a.priority ?? 0 });
      run.graph.assign(task.id, node.id);
      run.registry.setTask(node.id, task.id);
      const level = node.level === "primary" ? "primary" : "sub";
      let tools = toolsFor(readOnly);
      if (level === "primary") tools.push(...(TOOL_NAMES as readonly string[]));
      if (callerRt) tools = intersectTools(tools, callerRt.allowedTools);
      run.agents.set(node.id, {
        agentId: node.id,
        taskId: task.id,
        readOnly,
        allowedTools: tools,
        brief: buildBrief({ name: a.name, role: a.role, roleBrief: role?.brief ?? "Do the assigned task carefully.", task: a.task, files: task.files, level, readOnly }),
        sessionIds: [],
        excludeProviders: new Set(),
        cancelled: false,
        timedOut: false,
        report: {},
        requestedMode: callerMode,
      });
      this.emit(run, level === "primary" ? "agent-created" : "subagent-created", `${a.name} (${a.role}, ${kind})`, node.id, task.id);
      this.emit(run, "task-assigned", a.task.slice(0, 200), node.id, task.id);
    } catch (e) {
      run.registry.cancel(node.id);
      throw e;
    }
    this.pump(run);
    return ok(JSON.stringify({ agentId: node.id, taskId: run.registry.get(node.id)?.currentTaskId, status: "queued" }));
  }

  private async toolWait(run: Run, callerId: string, input: unknown, signal: AbortSignal) {
    const { ids } = idsSchema.parse(input);
    const targets = ids?.length ? ids : run.registry.children(callerId).map((n) => n.id);
    for (const id of targets) if (!this.isDescendant(run, callerId, id)) return err(`Unknown agent or not yours: ${id}.`);
    if (!targets.length) return ok("No agents to wait for.");
    const done = () => targets.every((id) => isTerminalAgent(run.registry.get(id)!.status) || run.graph.get(run.agents.get(id)?.taskId ?? "")?.state === "blocked");
    if (!done()) {
      await new Promise<void>((resolve) => {
        const check = () => {
          if (done() || signal.aborted) {
            run.waiters.delete(check);
            signal.removeEventListener("abort", check);
            resolve();
          }
        };
        run.waiters.add(check);
        signal.addEventListener("abort", check, { once: true });
        check();
      });
    }
    const reports = this.reports(run, targets);
    const pending = reports.filter((r) => !["completed", "failed", "cancelled"].includes(r.status)).length;
    return ok(JSON.stringify({ pending, reports }, null, 1).slice(0, 30_000));
  }

  private async toolDiff(run: Run, id: string) {
    const rt = run.agents.get(id);
    if (!rt?.workspace) return err("That agent has no workspace yet.");
    const diff = await run.worktrees.diff(rt.workspace);
    if (!diff.trim()) return ok("(no changes)");
    return ok(diff.length > DIFF_LIMIT ? `${diff.slice(0, DIFF_LIMIT)}\n… (diff truncated)` : diff);
  }

  /* ------------------------------------------------------------------ scheduling and execution */

  private pump(run: Run): void {
    const s = this.settings;
    const strategy = s.executionMode === "sequential" ? "sequential" : "parallel";
    for (const t of run.graph.nextRunnable(strategy, 13)) {
      const rt = [...run.agents.values()].find((a) => a.taskId === t.id);
      if (!rt) continue;
      const node = run.registry.get(rt.agentId);
      if (!node || isTerminalAgent(node.status)) continue;
      // Exclusive write locks on the files the task owns; a refusal is reported and retried on the next pump.
      let locked = true;
      for (const f of t.files) {
        const r = run.locks.acquireWrite(f, rt.agentId, t.id);
        if (!r.ok) {
          locked = false;
          break;
        }
      }
      if (!locked) {
        run.locks.releaseAll(rt.agentId);
        continue;
      }
      run.graph.transition(t.id, "running");
      run.registry.setStatus(rt.agentId, "planning");
      void this.execute(run, rt).catch((e) => this.failTask(run, rt, (e as Error).message || String(e), false));
    }
    // Tasks blocked by a failed dependency can never run: finish their agents so waiters return.
    for (const t of run.graph.all()) {
      if (t.state !== "blocked") continue;
      const rt = [...run.agents.values()].find((a) => a.taskId === t.id);
      const node = rt && run.registry.get(rt.agentId);
      if (rt && node && !isTerminalAgent(node.status)) {
        run.registry.setStatus(rt.agentId, "failed", "A task it depends on did not complete.");
        rt.report.error = "A task it depends on did not complete.";
      }
    }
    this.syncMain(run);
    this.notify(run);
  }

  private syncMain(run: Run): void {
    const live = run.registry.all().some((n) => n.level !== "main" && !isTerminalAgent(n.status));
    run.registry.setStatus(run.registry.mainId, live ? "running" : "idle");
  }

  private route(run: Run, rt: AgentRt): { providerId: string; model: string } {
    const task = run.graph.require(rt.taskId);
    const s = this.settings;
    const settings = this.deps.getSettings();
    const r = this.router.route(
      task.kind,
      { providers: settings.providers, allowedProviderIds: s.allowedProviderIds, ...(this.deps.isProviderUsable ? { isUsable: this.deps.isProviderUsable } : {}), tierHints: {} as Record<string, Tier> },
      rt.excludeProviders,
    );
    run.registry.assignModel(run.registry.mainId, rt.agentId, r.providerId, r.model);
    run.graph.assign(task.id, rt.agentId, r.providerId, r.model);
    this.emit(run, "model-selected", `${r.providerId} / ${r.model} (${r.tier})`, rt.agentId, task.id);
    return r;
  }

  private async execute(run: Run, rt: AgentRt): Promise<void> {
    const node = run.registry.require(rt.agentId);
    const task = run.graph.require(rt.taskId);
    if (!rt.workspace) rt.workspace = await run.worktrees.create(run.id, rt.agentId);
    if (rt.cancelled) return;
    const route = this.route(run, rt);

    if (rt.cancelled) return;
    const parentSessionId = node.parentId === run.registry.mainId ? run.mainSessionId : this.sessionOf(run, node.parentId);
    if (!parentSessionId) throw new Error("The parent agent has no session.");
    const child = this.deps.runner.createChild(rt.workspace.path, rt.requestedMode, {
      parentSessionId,
      agent: { id: node.id, name: node.name, role: node.role },
      providerId: route.providerId,
      allowedTools: rt.allowedTools,
      brief: rt.brief,
    });
    rt.sessionIds.push(child.id);
    this.bySession.set(child.id, { run, agentId: node.id });
    run.registry.setStatus(node.id, "running");
    this.emit(run, "execution-started", `${node.name} started in ${rt.workspace.branch}`, node.id, task.id);
    this.notify(run);

    const timer = setTimeout(
      () => {
        rt.timedOut = true;
        this.deps.runner.cancel(child.id);
      },
      this.settings.maxTaskMinutes * 60_000,
    );
    timer.unref?.();
    let sendError: Error | undefined;
    try {
      await this.deps.runner.send(child.id, `${task.description}\n\nWork in your workspace and finish with your final report.`);
    } catch (e) {
      sendError = e as Error;
    } finally {
      clearTimeout(timer);
    }
    if (rt.cancelled) return; // cancelAgent already settled everything
    const last = this.deps.runner.lastRun(child.id);
    if (rt.timedOut) return this.failTask(run, rt, `Timed out after ${this.settings.maxTaskMinutes} minutes.`, false);
    if (sendError || last.reason !== "completed") {
      const msg = sendError?.message ?? `The agent stopped early (${last.reason ?? "unknown"}).`;
      return this.failTask(run, rt, msg, last.reason === "error" || !!sendError, route.providerId);
    }
    await this.completeTask(run, rt, last.text);
  }

  private sessionOf(run: Run, agentId: string | null): string | undefined {
    if (!agentId) return undefined;
    const rt = run.agents.get(agentId);
    return rt?.sessionIds[rt.sessionIds.length - 1];
  }

  private async completeTask(run: Run, rt: AgentRt, text: string): Promise<void> {
    const task = run.graph.require(rt.taskId);
    const ws = rt.workspace!;
    const warnings: string[] = [];
    let changed: string[] = [];
    try {
      await run.worktrees.commitAll(ws, `agent ${run.registry.require(rt.agentId).name}: ${task.description.slice(0, 60)}`);
      changed = await this.committedFiles(run, ws);
    } catch (e) {
      warnings.push(`Could not read the agent's changes: ${(e as Error).message}`);
    }
    if (rt.readOnly && changed.length) warnings.push(`A read-only agent changed files: ${changed.join(", ")}.`);
    if (task.files.length) {
      const owned = new Set(task.files);
      const outside = changed.filter((f) => !owned.has(f.toLowerCase()));
      if (outside.length) {
        warnings.push(`Changed files outside its ownership: ${outside.join(", ")}.`);
        this.emit(run, "conflict-detected", `${rt.agentId} changed files it does not own: ${outside.join(", ")}`, rt.agentId, task.id);
      }
    }
    rt.report = { summary: text, changed, warnings };
    run.graph.addArtifact(task.id, `branch:${ws.branch}`);
    run.graph.transition(task.id, "completed");
    run.registry.setStatus(rt.agentId, "completed");
    run.locks.releaseAll(rt.agentId);
    this.emit(run, "task-completed", `${run.registry.require(rt.agentId).name}: ${changed.length} file(s) changed`, rt.agentId, task.id);
    this.pump(run);
  }

  private async committedFiles(run: Run, ws: AgentWorkspace): Promise<string[]> {
    return run.worktrees.changedFiles(ws);
  }

  private failTask(run: Run, rt: AgentRt, message: string, providerProblem: boolean, providerId?: string): void {
    const task = run.graph.get(rt.taskId);
    const node = run.registry.get(rt.agentId);
    if (!task || !node || isTerminalAgent(node.status) || rt.cancelled) return;
    if (providerProblem && providerId) {
      rt.excludeProviders.add(providerId);
      this.router.markUnavailable(providerId, Date.now() + 60_000);
    }
    if (task.state === "running" || task.state === "needs-approval" || task.state === "waiting" || task.state === "planning" || task.state === "reviewing") {
      run.graph.transition(task.id, "failed", { error: message });
    }
    if (task.attempts <= this.settings.maxRetries) {
      run.graph.retry(task.id, this.settings.maxRetries);
      run.registry.setStatus(rt.agentId, "idle");
      this.emit(run, "retry", `${node.name}: ${message} (attempt ${task.attempts + 1})`, rt.agentId, task.id);
      this.pump(run);
      return;
    }
    rt.report.error = message;
    run.registry.setStatus(rt.agentId, "failed", message);
    run.locks.releaseAll(rt.agentId);
    this.emit(run, "task-failed", `${node.name}: ${message}`, rt.agentId, task.id);
    run.graph.refresh();
    this.pump(run);
  }

  /** Cancel an agent and everything below it: runs stop, queued requests drop, locks are released. */
  cancelAgent(run: Run, agentId: string, why: string): AgentNode[] {
    const changed = run.registry.cancel(agentId);
    for (const n of changed) {
      const rt = run.agents.get(n.id);
      if (rt) {
        rt.cancelled = true;
        for (const sid of rt.sessionIds) this.deps.runner.cancel(sid);
        const t = run.graph.get(rt.taskId);
        if (t && t.state !== "completed" && t.state !== "failed" && t.state !== "cancelled") {
          try {
            run.graph.transition(t.id, "cancelled", { error: why });
          } catch {
            // a state that cannot be cancelled directly stays as is
          }
        }
      }
      this.scheduler.cancelAgent(n.id);
      run.locks.releaseAll(n.id);
      this.emit(run, "cancelled", `${n.name}: ${why}`, n.id, rt?.taskId);
    }
    run.graph.refresh();
    this.syncMain(run);
    this.notify(run);
    if (changed.length) this.pump(run);
    return changed;
  }

  /** Release everything this run holds (used when the application quits). */
  dispose(): void {
    for (const run of this.runs.values()) this.cancelAgent(run, run.registry.mainId, "the application is closing");
  }
}

export { RequestCancelled };
