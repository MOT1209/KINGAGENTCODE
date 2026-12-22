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
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { AgentEvent, ProviderConfig, SessionMode, Settings } from "../../shared/types";
import { TASK_KINDS, effectiveSubagentCap, type AgentControl, type AgentDashboard, type AgentDetail, type AgentEventView, type AgentSettings, type AgentView, type RunView, type TaskKind } from "../../shared/agents";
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
import { runGit } from "../git";
import { RunStore, type PersistedRun } from "./runStore";
import { CheckpointStore, Integrator, type CheckpointRecord, type IntegrationResult } from "./integration";

/** What the orchestrator needs from AgentManager (which implements it as is). */
export interface AgentRunner {
  createChild(projectPath: string, mode: SessionMode, child: ChildSpec): { id: string };
  send(id: string, text: string): Promise<void>;
  cancel(id: string): void;
  lastRun(id: string): { reason: string | undefined; text: string };
  load(id: string): { mode: SessionMode; projectPath: string; usage?: { input: number; output: number }; transcript: Array<{ kind: string; text?: string; name?: string; status?: string }> };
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
  | "recovered"
  | "control"
  | "task-completed"
  | "task-failed"
  | "integration"
  | "rolled-back"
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

export interface RecoverySummary {
  runs: number;
  interrupted: Array<{ runId: string; agentId: string; name: string; started: boolean }>;
  /** `kingagent/*` branches no restored run knows about; listed, never deleted. */
  orphanBranches: string[];
  /** Projects that have an unfinished merge. */
  midMerge: string[];
  droppedRuns: number;
  corruptFiles: string[];
  removedTrialWorkspaces: number;
}

export interface OrchestratorDeps {
  runner: AgentRunner;
  getSettings: () => Settings;
  /** Whether a provider can run now (credential stored, local server up …). */
  isProviderUsable?: (p: ProviderConfig) => boolean;
  /** Base directory for agent worktrees (outside the project). */
  worktreeBase: string;
  /** Ask the user (Manual mode asks before an agent is started). */
  requestApproval?: (
    req: { title: string; detail: string; sessionId: string; mode: SessionMode; args?: unknown; kind?: "write" | "mcp"; diff?: string; risk?: "low" | "medium" | "high" },
    signal: AbortSignal,
  ) => Promise<{ approved: boolean; feedback?: string }>;
  /** Review/integration pipeline. Without it the integration tools are not offered. */
  integration?: {
    /** Where checkpoint records are kept. */
    stateDir: string;
    /** Policy decision for writing a workspace-relative path with the main session's current rights. */
    decideWrite: (sessionId: string, relPath: string) => "allow" | "ask" | "deny";
    /** Run a check command through the normal command policy and approvals, rooted at `cwd`. */
    runCommand: (sessionId: string, command: string, cwd: string, signal: AbortSignal) => Promise<{ status: "ok" | "error" | "denied"; content: string }>;
  };
  onEvent?: (e: OrchestratorEvent) => void;
  /** Something about a run changed (the dashboard should refresh). Called often: keep it cheap. */
  onChange?: (mainSessionId: string) => void;
  /** Where run state is kept so it survives a restart. Without it nothing is persisted. */
  runsDir?: string;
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
  /** Bumped on every (re)start so a late result of an older attempt is ignored. */
  epoch: number;
  /** Set when the application stopped while this agent was unfinished. Never restarted automatically. */
  interrupted?: boolean;
  manualRetries: number;
  /** Prepended to the task text of a restarted attempt. */
  resumeNote?: string;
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
  integrator?: Integrator;
  /** Integrations and rollbacks of one run never overlap. */
  integrationLock: Promise<unknown>;
  /** User pressed Pause: no new agent is started until Resume. Running agents are not interrupted. */
  paused: boolean;
}

const MAX_EVENTS = 2000;
/** Delegation tools every orchestrating agent (main and primary) has. */
const TOOL_NAMES = ["spawn_agent", "wait_agents", "agent_status", "cancel_agent", "retry_agent", "agent_diff"] as const;
const MAX_MANUAL_RETRIES = 3;
/** Only the main orchestrator integrates, rolls back and reports: primaries and subagents never merge. */
const MAIN_ONLY_TOOLS = ["integrate_agent", "list_checkpoints", "checkpoint_diff", "rollback_integration", "final_report"] as const;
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

/** The text handed to one agent never exceeds the configured size; a cut is announced, not silent. */
export function clampContext(text: string, max: number): string {
  if (text.length <= max) return text;
  const note = "\n\n[… cut: the context limit for agents was reached. Ask for the missing details if you need them.]";
  return text.slice(0, Math.max(0, max - note.length)) + note;
}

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
  private readonly runStore?: RunStore;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private readonly dirty = new Set<Run>();
  private disposed = false;

  constructor(private readonly deps: OrchestratorDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
    const s = deps.getSettings().agents;
    this.scheduler = deps.scheduler ?? new RequestScheduler({ maxConcurrent: s.maxConcurrentRequests, perProvider: s.perProviderConcurrency });
    if (deps.runsDir) {
      try {
        this.runStore = new RunStore(deps.runsDir);
      } catch {
        // an unwritable store only disables persistence
      }
    }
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
      // A primary's parent is the main session: once the user switches it to Plan, nothing new is delegated.
      try {
        if (this.deps.runner.load(child.run.mainSessionId).mode === "plan") return undefined;
      } catch {
        return undefined;
      }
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
    // The budget limits delegated agents only: the user's own session keeps working when it is used up.
    if (info.agentId && s.tokenBudget > 0 && this.tokensUsed() >= s.tokenBudget) {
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
    } else if (e.type === "transcript" && e.item.kind === "tool" && e.item.status === "ok" && ["write_file", "edit_file", "export_data"].includes(e.item.name)) {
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

  /**
   * The main session was deleted: its run can never be continued. Stop its agents, forget the
   * run (memory and disk) and remove the agents' worktrees. The `kingagent/*` branches are kept:
   * they may hold work that was never integrated, and deleting branches is the user's decision.
   */
  async onSessionDeleted(sessionId: string): Promise<void> {
    const run = this.runs.get(sessionId);
    if (!run) return;
    this.cancelAgent(run, run.registry.mainId, "the main session was deleted");
    this.runs.delete(sessionId);
    this.dirty.delete(run);
    for (const [sid, hit] of this.bySession) if (hit.run === run) this.bySession.delete(sid);
    try {
      this.runStore?.remove(sessionId);
    } catch {
      // nothing stored
    }
    for (const rt of run.agents.values()) {
      if (rt.workspace && fs.existsSync(rt.workspace.path)) await run.worktrees.remove(run.id, rt.agentId, false).catch(() => undefined);
    }
  }

  /* ------------------------------------------------------------------ dashboard */

  private agentView(run: Run, n: AgentNode): AgentView {
    const rt = run.agents.get(n.id);
    const task = rt ? run.graph.get(rt.taskId) : undefined;
    const dependsOn = (task?.dependsOn ?? []).map((tid) => run.graph.get(tid)?.agentId).map((aid) => (aid ? (run.registry.get(aid)?.name ?? aid) : "?"));
    const rep = this.report(run, n);
    const retryable = (n.status === "failed" || n.status === "cancelled") && n.level !== "main" && !!rt && rt.manualRetries < MAX_MANUAL_RETRIES;
    return {
      id: n.id,
      parentId: n.parentId,
      level: n.level,
      name: n.name,
      role: n.role,
      status: n.status,
      ...(n.providerId ? { providerId: n.providerId } : {}),
      ...(n.model ? { model: n.model } : {}),
      ...(task ? { taskId: task.id, taskState: task.state, taskKind: task.kind, task: task.description.slice(0, 600) } : {}),
      files: task?.files ?? [],
      attempts: task?.attempts ?? 0,
      dependsOn,
      ...(task?.startedAt ? { startedAt: task.startedAt } : {}),
      ...(n.endedAt ? { endedAt: n.endedAt } : {}),
      ...(rep.error ? { error: rep.error } : {}),
      ...(rep.summary ? { summary: rep.summary.slice(0, 4000) } : {}),
      changedFiles: rep.changedFiles ?? [],
      warnings: rep.warnings ?? [],
      ...(rep.branch ? { branch: rep.branch } : {}),
      ...(rep.tokens && rep.tokens.input + rep.tokens.output > 0 ? { tokens: rep.tokens } : {}),
      interrupted: rt?.interrupted === true,
      canCancel: n.level !== "main" && !isTerminalAgent(n.status),
      canRetry: retryable,
    };
  }

  private eventView(e: OrchestratorEvent): AgentEventView {
    return { at: e.at, type: e.type, ...(e.agentId ? { agentId: e.agentId } : {}), detail: e.detail };
  }

  /** Everything the dashboard shows for the run of a main session. */
  dashboard(mainSessionId: string): AgentDashboard {
    const enabled = this.settings.enabled;
    const run = this.runs.get(mainSessionId);
    if (!run) return { enabled, run: null };
    const agents = run.registry.all().map((n) => this.agentView(run, n));
    let input = 0;
    let output = 0;
    for (const a of agents) {
      input += a.tokens?.input ?? 0;
      output += a.tokens?.output ?? 0;
    }
    const view: RunView = {
      runId: run.id,
      paused: run.paused,
      progress: run.graph.progress(),
      tasks: run.graph.summary(),
      agents,
      events: run.events.slice(-300).map((e) => this.eventView(e)),
      liveAgents: run.registry.liveCount(),
      tokens: { input, output },
      checkpoints: this.checkpoints(run).length,
    };
    return { enabled, run: view };
  }

  /** One agent in detail: its report, its events, its workspace diff and the tail of its own conversation. */
  async detail(mainSessionId: string, agentId: string): Promise<AgentDetail | undefined> {
    const run = this.runs.get(mainSessionId);
    const node = run?.registry.get(agentId);
    if (!run || !node) return undefined;
    const rt = run.agents.get(agentId);
    let diff = "";
    if (rt?.workspace) {
      try {
        const d = fs.existsSync(rt.workspace.path) ? await run.worktrees.diff(rt.workspace) : await run.worktrees.branchDiff(rt.workspace.baseCommit, rt.workspace.branch);
        diff = d.length > DIFF_LIMIT ? `${d.slice(0, DIFF_LIMIT)}\n… (diff truncated)` : d;
      } catch (e) {
        diff = `(diff unavailable: ${(e as Error).message})`;
      }
    }
    const transcript: Array<{ kind: string; text: string }> = [];
    const sid = rt?.sessionIds[rt.sessionIds.length - 1];
    if (sid) {
      try {
        for (const it of this.deps.runner.load(sid).transcript.slice(-60)) {
          const text = it.kind === "tool" ? `${it.name ?? "tool"}${it.status ? ` (${it.status})` : ""}` : (it.text ?? "");
          if (text) transcript.push({ kind: it.kind, text: text.slice(0, 1500) });
        }
      } catch {
        // session gone
      }
    }
    return { agent: this.agentView(run, node), events: run.events.filter((e) => e.agentId === agentId).slice(-100).map((e) => this.eventView(e)), diff, transcript };
  }

  /** A user action from the dashboard. Pause only stops NEW agents from starting; running ones are not interrupted. */
  control(mainSessionId: string, action: AgentControl, agentId?: string): { ok: boolean; message: string } {
    const run = this.runs.get(mainSessionId);
    if (!run) return { ok: false, message: "No multi-agent run in this session." };
    switch (action) {
      case "pause":
        run.paused = true;
        this.emit(run, "control", "Paused by the user: no new agent starts until Resume. Running agents continue.");
        this.notify(run);
        return { ok: true, message: "Paused." };
      case "resume":
        run.paused = false;
        this.emit(run, "control", "Resumed by the user.");
        this.pump(run);
        return { ok: true, message: "Resumed." };
      case "cancel-all": {
        let n = 0;
        for (const p of run.registry.children(run.registry.mainId)) if (!isTerminalAgent(p.status)) n += this.cancelAgent(run, p.id, "cancelled by the user").length;
        return { ok: true, message: `Cancelled ${n} agent(s).` };
      }
      case "cancel": {
        const node = agentId ? run.registry.get(agentId) : undefined;
        if (!node || node.level === "main") return { ok: false, message: "Unknown agent." };
        const n = this.cancelAgent(run, node.id, "cancelled by the user").length;
        return { ok: n > 0, message: n > 0 ? `Cancelled ${n} agent(s).` : "That agent had already finished." };
      }
      case "retry": {
        if (!agentId) return { ok: false, message: "Unknown agent." };
        const r = this.retryAgent(run, agentId);
        return { ok: !r.isError, message: r.isError ? r.content : "Restarted." };
      }
    }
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
    const run = this.runs.get(mainSessionId);
    if (run) return run;
    let projectPath: string;
    try {
      projectPath = this.deps.runner.load(mainSessionId).projectPath;
    } catch {
      return undefined;
    }
    if (!projectPath) return undefined;
    const id = `run-${String(this.nextRun++).padStart(3, "0")}-${Math.random().toString(16).slice(2, 8)}`;
    const r = this.makeRun(id, mainSessionId, projectPath);
    this.emit(r, "run-started", `Run ${id} for ${projectPath}`);
    return r;
  }

  private makeRun(id: string, mainSessionId: string, projectPath: string): Run {
    const run: Run = {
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
      integrationLock: Promise.resolve(),
      paused: false,
    };
    run.locks.setConflictListener((c) => this.emit(run, "conflict-detected", `${c.requester} wants ${c.path}, held by ${c.holder.agentId}.`, c.requester));
    this.runs.set(mainSessionId, run);
    return run;
  }

  private emit(run: Run, type: OrchestratorEventType, detail: string, agentId?: string, taskId?: string): void {
    const ev: OrchestratorEvent = { at: this.now(), runId: run.id, type, detail: detail.slice(0, 500), ...(agentId ? { agentId } : {}), ...(taskId ? { taskId } : {}) };
    run.events.push(ev);
    if (run.events.length > MAX_EVENTS) run.events.splice(0, run.events.length - MAX_EVENTS);
    this.deps.onEvent?.(ev);
    this.touch(run);
  }

  private notify(run: Run): void {
    for (const w of [...run.waiters]) w();
    this.touch(run);
  }

  /* ------------------------------------------------------------------ persistence */

  /** Mark a run as changed; it is written shortly after (several changes share one write). */
  private touch(run: Run): void {
    if (this.disposed) return;
    if (this.runs.get(run.mainSessionId) !== run) return; // a deleted run is never written back
    this.deps.onChange?.(run.mainSessionId);
    if (!this.runStore) return;
    this.dirty.add(run);
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), 400);
    this.saveTimer.unref?.();
  }

  /** Write every changed run now. */
  flush(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    const runs = [...this.dirty];
    this.dirty.clear();
    for (const run of runs) this.saveRun(run);
  }

  private snapshotRun(run: Run): PersistedRun {
    return {
      version: 1,
      runId: run.id,
      mainSessionId: run.mainSessionId,
      projectPath: run.projectPath,
      savedAt: this.now(),
      agents: run.registry.snapshot(),
      tasks: run.graph.snapshot(),
      rt: [...run.agents.values()].map((a) => ({
        agentId: a.agentId,
        taskId: a.taskId,
        readOnly: a.readOnly,
        allowedTools: [...a.allowedTools],
        brief: a.brief,
        sessionIds: [...a.sessionIds],
        ...(a.workspace ? { workspace: { ...a.workspace } } : {}),
        excludeProviders: [...a.excludeProviders],
        requestedMode: a.requestedMode,
        report: { ...a.report },
        ...(a.interrupted ? { interrupted: true } : {}),
        manualRetries: a.manualRetries,
      })),
      events: run.events.slice(-500),
    };
  }

  private saveRun(run: Run): void {
    if (!this.runStore) return;
    // A run that never delegated anything has nothing worth restoring.
    if (run.registry.all().length <= 1) return;
    try {
      this.runStore.save(this.snapshotRun(run));
    } catch {
      // disk full or read-only: the run keeps working in memory
    }
  }

  /**
   * Called once at startup. Restores stored runs whose main session still exists and marks
   * every unfinished agent and task as INTERRUPTED. Nothing is restarted: an interrupted agent
   * may have been half-way through a command, so the user (or the orchestrator) decides with
   * retry_agent. Completed results and checkpoints are kept; locks are not restored (so no
   * stale lock survives); leftovers on disk are reported, never deleted.
   */
  async recover(): Promise<RecoverySummary> {
    const summary: RecoverySummary = { runs: 0, interrupted: [], orphanBranches: [], midMerge: [], droppedRuns: 0, corruptFiles: [], removedTrialWorkspaces: 0 };
    if (!this.runStore) return summary;
    const { runs: stored, corrupt } = this.runStore.loadAll();
    summary.corruptFiles = corrupt;
    const known = new Set<string>();
    for (const p of stored) {
      if (this.runs.has(p.mainSessionId)) continue;
      let projectPath: string;
      try {
        projectPath = this.deps.runner.load(p.mainSessionId).projectPath;
      } catch {
        // the session was deleted: its run can never be continued
        this.runStore.remove(p.mainSessionId);
        summary.droppedRuns += 1;
        continue;
      }
      const run = this.restoreRun(p, projectPath || p.projectPath, summary);
      if (!run) {
        summary.droppedRuns += 1;
        continue;
      }
      summary.runs += 1;
      known.add(run.projectPath);
      this.emit(run, "recovered", `Run restored after a restart: ${summary.interrupted.filter((i) => i.runId === run.id).length} interrupted agent(s). Nothing was restarted.`);
      await this.inspectRepository(run, summary);
    }
    this.flush();
    return summary;
  }

  private restoreRun(p: PersistedRun, projectPath: string, summary: RecoverySummary): Run | undefined {
    const run = this.makeRun(p.runId, p.mainSessionId, projectPath);
    try {
      run.registry.updateSettings(this.settings);
      run.registry.loadSnapshot(p.agents);
      run.graph.loadSnapshot(p.tasks);
    } catch {
      this.runs.delete(p.mainSessionId);
      return undefined;
    }
    run.events.push(...(p.events as OrchestratorEvent[]));
    for (const r of p.rt) {
      if (!run.registry.get(r.agentId) || !run.graph.get(r.taskId)) continue;
      const rt: AgentRt = {
        agentId: r.agentId,
        taskId: r.taskId,
        readOnly: r.readOnly,
        allowedTools: r.allowedTools,
        brief: r.brief,
        sessionIds: r.sessionIds,
        ...(r.workspace ? { workspace: r.workspace } : {}),
        excludeProviders: new Set(r.excludeProviders),
        cancelled: false,
        timedOut: false,
        report: r.report,
        requestedMode: r.requestedMode,
        epoch: 0,
        manualRetries: r.manualRetries ?? 0,
        ...(r.interrupted ? { interrupted: true } : {}),
      };
      run.agents.set(r.agentId, rt);
    }
    const why = "Interrupted by an application restart.";
    for (const n of run.registry.all()) {
      if (n.level === "main" || isTerminalAgent(n.status)) continue;
      const rt = run.agents.get(n.id);
      const task = rt ? run.graph.get(rt.taskId) : undefined;
      const started = task && ["running", "planning", "waiting", "needs-approval", "reviewing"].includes(task.state);
      if (task) {
        if (started) {
          run.graph.transition(task.id, "failed", { error: why });
          task.attempts = Math.max(0, task.attempts - 1); // the interrupted attempt does not count against the retry budget
        } else if (task.state === "pending" || task.state === "ready" || task.state === "blocked") {
          run.graph.transition(task.id, "cancelled", { error: "Not started before the application stopped." });
        }
      }
      run.registry.setStatus(n.id, started ? "failed" : "cancelled", started ? why : "Not started before the application stopped.");
      if (rt) {
        rt.interrupted = true;
        rt.report.error = n.error;
        if (rt.workspace) rt.resumeNote = "A previous attempt of this task was interrupted by an application restart. The workspace may already contain partial changes: inspect it (git status / git diff) first and continue from there. Do not repeat commands that may already have run unless you have checked their effect.";
      }
      summary.interrupted.push({ runId: run.id, agentId: n.id, name: n.name, started: !!started });
    }
    run.registry.setStatus(run.registry.mainId, "idle");
    delete (run.registry.get(run.registry.mainId) as AgentNode).endedAt;
    run.graph.refresh();
    return run;
  }

  /** Look at the repository for leftovers of an interrupted run; reports, never deletes user data. */
  private async inspectRepository(run: Run, summary: RecoverySummary): Promise<void> {
    try {
      const mh = await runGit(run.projectPath, ["rev-parse", "--git-path", "MERGE_HEAD"]);
      const file = mh.stdout.trim();
      if (mh.code === 0 && file && fs.existsSync(path.isAbsolute(file) ? file : path.join(run.projectPath, file))) {
        summary.midMerge.push(run.projectPath);
        this.emit(run, "error", "A merge is unfinished in the project (it may come from an interrupted integration). Resolve or abort it with git before integrating again.");
      }
      // Checkpoint attempts that never finished
      if (this.deps.integration) {
        const store = (this.store ??= new CheckpointStore(this.deps.integration.stateDir));
        for (const c of store.list(run.id)) if (c.status === "attempted") store.save({ ...c, status: "failed", note: `${c.note ? `${c.note} ` : ""}Interrupted by an application restart; check the repository state.`.trim() });
      }
      // Trial workspaces of an unfinished integration are temporary: remove them.
      const dir = path.join(this.deps.worktreeBase, run.id);
      if (fs.existsSync(dir)) {
        for (const e of fs.readdirSync(dir)) {
          if (!e.startsWith("_trial-")) continue;
          await runGit(run.projectPath, ["worktree", "remove", "--force", path.join(dir, e)]);
          fs.rmSync(path.join(dir, e), { recursive: true, force: true });
          summary.removedTrialWorkspaces += 1;
        }
        await runGit(run.projectPath, ["worktree", "prune"]);
      }
      const owned = new Set([...run.agents.values()].filter((a) => a.workspace).map((a) => a.workspace!.branch));
      for (const b of await run.worktrees.listAgentBranches()) if (!owned.has(b) && !summary.orphanBranches.includes(b)) summary.orphanBranches.push(b);
    } catch {
      // best effort: recovery must never stop the application from starting
    }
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
      handles: (name) => (TOOL_NAMES as readonly string[]).includes(name) || (level === "main" && this.deps.integration !== undefined && (MAIN_ONLY_TOOLS as readonly string[]).includes(name)),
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
            case "retry_agent": {
              const { id } = idSchema.parse(input);
              if (!this.isDescendant(run, callerId, id)) return err("You can only restart agents you created.");
              return this.retryAgent(run, id);
            }
            case "agent_diff": {
              const { id } = idSchema.parse(input);
              if (!this.isDescendant(run, callerId, id)) return err("You can only inspect agents you created.");
              return await this.toolDiff(run, id);
            }
            case "integrate_agent":
            case "list_checkpoints":
            case "checkpoint_diff":
            case "rollback_integration":
            case "final_report":
              if (callerId !== run.registry.mainId) return err("Only the main orchestrator can do this.");
              return await this.mainOnlyTool(run, name, input, signal);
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
    const base = this.baseSpecs(level);
    if (level !== "main" || !this.deps.integration) return base;
    return [
      ...base,
      {
        name: "integrate_agent",
        description:
          "Review and merge a COMPLETED agent's branch into the user's workspace. Order: conflict check by trial merge in a temporary workspace, optional check command run there (verify_command, e.g. the project's test command; it goes through the normal command approvals), security scan of the diff, then the USER approves, a checkpoint is saved, the merge is made, and the check is repeated in the workspace. Nothing is changed if any step fails. Without verify_command the result is reported as NOT TESTED. Integrate agents one at a time.",
        inputSchema: { type: "object", properties: { id: { type: "string" }, verify_command: { type: "string", description: "Command that must pass on the merged result, e.g. 'npm test'." } }, required: ["id"] },
        validatedLocally: true,
      },
      { name: "list_checkpoints", description: "Checkpoints of this run's integrations (what can be rolled back).", inputSchema: { type: "object", properties: {} }, validatedLocally: true },
      { name: "checkpoint_diff", description: "What changed in the workspace since a checkpoint.", inputSchema: { type: "object", properties: { checkpoint_id: { type: "string" } }, required: ["checkpoint_id"] }, validatedLocally: true },
      {
        name: "rollback_integration",
        description: "Undo an integration with a revert commit (history is kept). The user must approve. Refused if it would overwrite the user's uncommitted changes.",
        inputSchema: { type: "object", properties: { checkpoint_id: { type: "string" } }, required: ["checkpoint_id"] },
        validatedLocally: true,
      },
      {
        name: "final_report",
        description: "The structured execution report of this run: request, plan, agents and models, tasks, files, checks and their results, errors, approvals and an honest verification status. Use it as the basis of your final answer.",
        inputSchema: { type: "object", properties: {} },
        validatedLocally: true,
      },
    ];
  }

  private baseSpecs(level: "main" | "primary"): ToolSpec[] {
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
        name: "retry_agent",
        description: `Start a failed or cancelled agent again, in its existing workspace (partial work is kept). Use it for an agent marked interrupted after an application restart, or after fixing the cause of a failure. At most ${MAX_MANUAL_RETRIES} restarts per agent.`,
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
      let tools = toolsFor(readOnly, role);
      if (level === "primary") tools.push(...(TOOL_NAMES as readonly string[]));
      if (callerRt) tools = intersectTools(tools, callerRt.allowedTools);
      run.agents.set(node.id, {
        agentId: node.id,
        taskId: task.id,
        readOnly,
        allowedTools: tools,
        brief: buildBrief({ name: a.name, role: a.role, roleBrief: role?.brief ?? "Do the assigned task carefully.", task: a.task, files: a.files ?? [], level, readOnly }), // the paths as given: task.files is lower-cased for comparisons only
        sessionIds: [],
        excludeProviders: new Set(),
        cancelled: false,
        timedOut: false,
        report: {},
        requestedMode: callerMode,
        epoch: 0,
        manualRetries: 0,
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

  /** Restart a failed/cancelled agent (user- or parent-directed). Never automatic. */
  retryAgent(run: Run, id: string) {
    const node = run.registry.get(id);
    const rt = run.agents.get(id);
    if (!node || !rt || node.level === "main") return err(`Unknown agent ${id}.`);
    if (node.status !== "failed" && node.status !== "cancelled") return err(`${node.name} is ${node.status}; only a failed or cancelled agent can be restarted.`);
    if (rt.manualRetries >= MAX_MANUAL_RETRIES) return err(`${node.name} was already restarted ${MAX_MANUAL_RETRIES} times. Create a new agent instead.`);
    if (rt.workspace && !fs.existsSync(rt.workspace.path)) return err("Its workspace no longer exists (it was removed or integrated). Create a new agent instead.");
    const task = run.graph.get(rt.taskId);
    if (!task) return err("Its task is missing.");
    run.registry.updateSettings(this.settings);
    // Stop anything still attached to the old attempt, then start clean.
    rt.epoch += 1;
    for (const sid of rt.sessionIds) this.deps.runner.cancel(sid);
    this.scheduler.cancelAgent(id);
    run.registry.revive(id);
    run.graph.requeue(task.id);
    rt.cancelled = false;
    rt.timedOut = false;
    rt.excludeProviders.clear();
    delete rt.report.error;
    rt.manualRetries += 1;
    const wasInterrupted = rt.interrupted === true;
    rt.interrupted = false;
    if (!wasInterrupted && rt.workspace) rt.resumeNote = "A previous attempt of this task failed or was cancelled. The workspace may already contain partial changes: inspect it first and continue from there.";
    this.emit(run, "retry", `${node.name} restarted by its parent${wasInterrupted ? " (it was interrupted)" : ""}`, id, task.id);
    this.pump(run);
    return ok(JSON.stringify({ agentId: id, status: run.registry.get(id)?.status, taskState: run.graph.get(task.id)?.state }));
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
    // After integration the worktree is removed; the branch still has the work.
    let diff: string;
    try {
      diff = fs.existsSync(rt.workspace.path) ? await run.worktrees.diff(rt.workspace) : await run.worktrees.branchDiff(rt.workspace.baseCommit, rt.workspace.branch);
    } catch (e) {
      return err(`Could not read the agent's diff: ${(e as Error).message}`);
    }
    if (!diff.trim()) return ok("(no changes)");
    return ok(diff.length > DIFF_LIMIT ? `${diff.slice(0, DIFF_LIMIT)}\n… (diff truncated)` : diff);
  }

  /* ------------------------------------------------------------------ scheduling and execution */

  private pump(run: Run): void {
    const s = this.settings;
    const strategy = s.executionMode === "sequential" ? "sequential" : "parallel";
    for (const t of run.paused ? [] : run.graph.nextRunnable(strategy, 13)) {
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
      const epoch = rt.epoch;
      void this.execute(run, rt).catch((e) => {
        if (rt.epoch === epoch) this.failTask(run, rt, (e as Error).message || String(e), false);
      });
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
    const epoch = rt.epoch;
    if (!rt.workspace) rt.workspace = await run.worktrees.create(run.id, rt.agentId);
    if (rt.cancelled || rt.epoch !== epoch) return;
    const route = this.route(run, rt);

    if (rt.cancelled) return;
    const parentSessionId = node.parentId === run.registry.mainId ? run.mainSessionId : this.sessionOf(run, node.parentId);
    if (!parentSessionId) throw new Error("The parent agent has no session.");
    const child = this.deps.runner.createChild(rt.workspace.path, rt.requestedMode, {
      parentSessionId,
      agent: { id: node.id, name: node.name, role: node.role },
      providerId: route.providerId,
      allowedTools: rt.allowedTools,
      brief: clampContext(rt.brief, this.settings.maxContextChars),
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
      await this.deps.runner.send(child.id, clampContext(`${rt.resumeNote ? `${rt.resumeNote}\n\n` : ""}${task.description}\n\nWork in your workspace and finish with your final report.`, this.settings.maxContextChars));
    } catch (e) {
      sendError = e as Error;
    } finally {
      clearTimeout(timer);
    }
    if (rt.cancelled || rt.epoch !== epoch) return; // cancelAgent / a restart already settled everything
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

  /* ------------------------------------------------------------------ integration, checkpoints, report */

  private store?: CheckpointStore;

  private integratorFor(run: Run): Integrator {
    if (run.integrator) return run.integrator;
    const cfg = this.deps.integration!;
    this.store ??= new CheckpointStore(cfg.stateDir);
    const sessionId = run.mainSessionId;
    run.integrator = new Integrator({
      repoRoot: run.projectPath,
      tempBase: this.deps.worktreeBase,
      store: this.store,
      decideWrite: (rel) => cfg.decideWrite(sessionId, rel),
      requestApproval: async (req, signal) => {
        if (!this.deps.requestApproval) return { approved: false, feedback: "No way to ask the user is available." };
        return this.deps.requestApproval({ ...req, kind: "write", sessionId, mode: this.deps.runner.load(sessionId).mode }, signal);
      },
      runCommand: (command, cwd, signal) => cfg.runCommand(sessionId, command, cwd, signal),
      now: this.now,
    });
    return run.integrator;
  }

  /** Run `fn` after earlier integrations/rollbacks of this run have finished. */
  private serialized<T>(run: Run, fn: () => Promise<T>): Promise<T> {
    const next = run.integrationLock.then(fn, fn);
    run.integrationLock = next.catch(() => undefined);
    return next;
  }

  private async mainOnlyTool(run: Run, name: string, input: unknown, signal: AbortSignal) {
    const integrator = this.integratorFor(run);
    switch (name) {
      case "integrate_agent": {
        const a = z.object({ id: z.string().min(1), verify_command: z.string().min(1).max(500).optional() }).parse(input);
        const node = run.registry.get(a.id);
        const rt = run.agents.get(a.id);
        if (!node || !rt || node.level === "main") return err(`Unknown agent ${a.id}.`);
        if (node.status !== "completed") return err(`Only a completed agent can be integrated; ${node.name} is ${node.status}.`);
        if (!rt.workspace) return err("That agent has no workspace.");
        const ws = rt.workspace;
        const res = await this.serialized(run, async () => {
          run.registry.setStatus(node.id, "reviewing");
          this.emit(run, "integration", `Reviewing ${node.name}`, node.id, rt.taskId);
          try {
            return await integrator.integrate({ runId: run.id, agentId: node.id, agentName: node.name, taskId: rt.taskId, workspace: ws, ...(a.verify_command ? { verifyCommand: a.verify_command } : {}), readOnly: rt.readOnly }, signal);
          } finally {
            run.registry.setStatus(node.id, "completed");
          }
        });
        this.afterIntegration(run, rt, node, res);
        return { content: JSON.stringify(res, null, 1).slice(0, 20_000), isError: !res.ok };
      }
      case "list_checkpoints":
        return ok(JSON.stringify(this.checkpoints(run), null, 1));
      case "checkpoint_diff": {
        const { checkpoint_id } = z.object({ checkpoint_id: z.string().min(1) }).parse(input);
        if (!this.checkpoints(run).some((c) => c.id === checkpoint_id)) return err(`Unknown checkpoint ${checkpoint_id}.`);
        const d = await integrator.compare(checkpoint_id);
        return ok(!d?.trim() ? "(no changes since the checkpoint)" : d.length > DIFF_LIMIT ? `${d.slice(0, DIFF_LIMIT)}\n… (diff truncated)` : d);
      }
      case "rollback_integration": {
        const { checkpoint_id } = z.object({ checkpoint_id: z.string().min(1) }).parse(input);
        if (!this.checkpoints(run).some((c) => c.id === checkpoint_id)) return err(`Unknown checkpoint ${checkpoint_id}.`);
        const res = await this.serialized(run, () => integrator.rollback(checkpoint_id, signal));
        if (res.ok) this.emit(run, "rolled-back", res.message, res.checkpoint?.agentId);
        return { content: JSON.stringify(res, null, 1).slice(0, 20_000), isError: !res.ok };
      }
      default:
        return ok(JSON.stringify(this.finalReport(run.mainSessionId), null, 1).slice(0, 30_000));
    }
  }

  private afterIntegration(run: Run, rt: AgentRt, node: AgentNode, res: IntegrationResult): void {
    const c = res.checkpoint;
    this.emit(run, "integration", `${node.name}: ${res.ok ? "integrated" : `not integrated (${res.stage})`}`, node.id, rt.taskId);
    if (c) {
      run.graph.setVerification(rt.taskId, c.trialVerify === "passed" && (c.afterVerify === "passed" || c.afterVerify === "not-run") && res.ok ? "passed" : c.trialVerify === "failed" || c.afterVerify === "failed" ? "failed" : "unverified");
    }
    if (res.integrated && rt.workspace) {
      // The work is on the user's branch now; the temporary workspace is no longer needed (the agent branch stays for the record).
      void run.worktrees.remove(run.id, node.id, false).catch(() => undefined);
    }
  }

  checkpoints(run: Run): CheckpointRecord[] {
    return this.store ? this.store.list(run.id) : this.deps.integration ? new CheckpointStore(this.deps.integration.stateDir).list(run.id) : [];
  }

  /**
   * The execution report. Honest by construction: "verified" needs a recorded passing check on
   * every integrated change; work that was never integrated or never checked is listed as such.
   */
  finalReport(mainSessionId: string) {
    const run = this.runs.get(mainSessionId);
    if (!run) return { error: "No multi-agent run in this session." };
    const user = this.deps.runner.load(mainSessionId).transcript.find((i) => i.kind === "user");
    const agents = run.registry.all().filter((n) => n.level !== "main");
    const reports = this.reports(run);
    const ckpts = this.checkpoints(run);
    const integratedIds = new Set(ckpts.filter((c) => c.status === "integrated").map((c) => c.agentId));
    const completed = agents.filter((n) => n.status === "completed");
    const failed = agents.filter((n) => n.status === "failed");
    const tests = ckpts.filter((c) => c.verifyCommand).map((c) => ({ checkpoint: c.id, agent: c.agentName, command: c.verifyCommand!, inTrialWorkspace: c.trialVerify, inWorkspaceAfterMerge: c.afterVerify }));
    const integratedOk = ckpts.filter((c) => c.status === "integrated");
    const allChecked = integratedOk.length > 0 && integratedOk.every((c) => c.trialVerify === "passed" && c.afterVerify === "passed");
    const anyFailedCheck = ckpts.some((c) => c.trialVerify === "failed" || c.afterVerify === "failed");
    const requiresUser: string[] = [];
    for (const n of completed) if (!integratedIds.has(n.id)) requiresUser.push(`${n.name}: finished but not integrated (branch ${run.agents.get(n.id)?.workspace?.branch ?? "?"}).`);
    for (const n of failed) requiresUser.push(`${n.name}: failed (${run.agents.get(n.id)?.report.error ?? n.error ?? "unknown"}).`);
    for (const c of ckpts) if (c.status === "failed") requiresUser.push(`${c.agentName}: integration refused (${c.note ?? "see checkpoint"}).`);
    for (const c of ckpts) if (c.status === "integrated" && c.afterVerify === "failed") requiresUser.push(`${c.agentName}: integrated, but the check failed afterwards; consider rollback ${c.id}.`);
    const verification = anyFailedCheck ? "FAILED" : allChecked && requiresUser.length === 0 ? "VERIFIED" : integratedOk.length ? "PARTIAL: some changes are not tested or not integrated" : "NOT VERIFIED: nothing was integrated and tested";
    const report = {
      request: user?.text ?? "(unknown)",
      plan: run.graph.all().map((t) => ({ id: t.id, kind: t.kind, description: t.description, dependsOn: t.dependsOn, files: t.files, state: t.state, verification: t.verification, attempts: t.attempts })),
      agents: reports.map((r) => ({ name: r.name, role: r.role, level: r.level, status: r.status, provider: r.provider ?? "Unavailable", model: r.model ?? "Unavailable", tokens: r.tokens && r.tokens.input + r.tokens.output > 0 ? r.tokens : "Unavailable" })),
      tasks: { ...run.graph.summary(), progress: run.graph.progress() },
      filesChanged: [...new Set(reports.flatMap((r) => r.changedFiles ?? []))].sort(),
      integratedFiles: [...new Set(integratedOk.flatMap((c) => c.files))].sort(),
      tests,
      errors: [...failed.map((n) => `${n.name}: ${run.agents.get(n.id)?.report.error ?? n.error ?? "failed"}`), ...run.events.filter((e) => e.type === "error").map((e) => e.detail)],
      approvalsAndSecurity: {
        approvalRequests: run.events.filter((e) => e.type === "approval-requested").length,
        conflicts: run.events.filter((e) => e.type === "conflict-detected").map((e) => e.detail),
        securityFindings: ckpts.flatMap((c) => c.findings.map((f) => `${c.agentName}: ${f}`)),
        warnings: reports.flatMap((r) => (r.warnings ?? []).map((w) => `${r.name}: ${w}`)),
      },
      status: {
        implemented: completed.map((n) => n.name),
        tested: tests.map((x) => `${x.agent}: ${x.command}`),
        passed: integratedOk.filter((c) => c.trialVerify === "passed").map((c) => c.agentName),
        failed: [...failed.map((n) => n.name), ...ckpts.filter((c) => c.trialVerify === "failed" || c.afterVerify === "failed").map((c) => c.agentName)],
        notTested: completed.filter((n) => !ckpts.some((c) => c.agentId === n.id && c.trialVerify === "passed")).map((n) => n.name),
        requiresUserAction: requiresUser,
      },
      finalVerification: verification,
    };
    return report;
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
    // Save the state as it is NOW (agents still marked running), so the next start sees them as interrupted.
    this.flush();
    this.disposed = true;
    for (const run of this.runs.values()) this.cancelAgent(run, run.registry.mainId, "the application is closing");
  }
}

export { RequestCancelled };
