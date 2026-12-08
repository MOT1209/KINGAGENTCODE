/**
 * TaskGraph: the central task graph with dependency-aware scheduling.
 *
 * A task becomes "ready" only when every dependency has completed successfully (and was
 * verified, when verification is required). A failed/cancelled dependency blocks its
 * dependents. Duplicate tasks (same kind, description and parent) are refused. Cycles
 * are rejected when the task is added.
 */
import { randomUUID } from "node:crypto";
import type { TaskKind, TaskState, ExecutionStrategy } from "../../shared/agents";

export type Verification = "unverified" | "passed" | "failed" | "not-applicable";

export interface TaskNode {
  id: string;
  parentId: string | null;
  agentId: string | null;
  kind: TaskKind;
  description: string;
  dependsOn: string[];
  /** Repository-relative paths the task is expected to write (exclusive ownership). */
  files: string[];
  state: TaskState;
  priority: number;
  providerId?: string;
  model?: string;
  startedAt?: string;
  completedAt?: string;
  artifacts: string[];
  error?: string;
  verification: Verification;
  attempts: number;
}

export interface NewTask {
  parentId?: string | null;
  kind: TaskKind;
  description: string;
  dependsOn?: string[];
  files?: string[];
  priority?: number;
}

export class TaskGraphError extends Error {
  constructor(
    readonly code: "duplicate" | "unknown-dependency" | "cycle" | "not-found" | "bad-transition",
    message: string,
  ) {
    super(message);
  }
}

/** Allowed state transitions. Terminal states (completed, failed, cancelled) can only be left through `retry`. */
const TRANSITIONS: Record<TaskState, readonly TaskState[]> = {
  pending: ["planning", "ready", "blocked", "cancelled"],
  planning: ["ready", "blocked", "failed", "cancelled"],
  ready: ["running", "blocked", "cancelled"],
  running: ["waiting", "needs-approval", "reviewing", "completed", "failed", "cancelled"],
  waiting: ["running", "failed", "cancelled"],
  "needs-approval": ["running", "failed", "cancelled"],
  reviewing: ["completed", "failed", "running", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
  blocked: ["ready", "cancelled", "pending"],
};

const normKey = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const normPath = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();

export class TaskGraph {
  private readonly tasks = new Map<string, TaskNode>();

  constructor(
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly requireVerification = false,
  ) {}

  /** Plain copy of every task, for persistence. */
  snapshot(): TaskNode[] {
    return this.all().map((t) => ({ ...t, dependsOn: [...t.dependsOn], files: [...t.files], artifacts: [...t.artifacts] }));
  }

  /** Replace the graph with a stored one (recovery after a restart). */
  loadSnapshot(tasks: TaskNode[]): void {
    const ids = new Set(tasks.map((t) => t.id));
    if (ids.size !== tasks.length || tasks.some((t) => t.dependsOn.some((d) => !ids.has(d)))) throw new TaskGraphError("unknown-dependency", "The stored task graph is inconsistent.");
    this.tasks.clear();
    for (const t of tasks) this.tasks.set(t.id, { ...t, dependsOn: [...t.dependsOn], files: [...t.files], artifacts: [...t.artifacts] });
  }

  /** Put a task back to "pending" without counting it as a failed attempt (it was interrupted, not tried). */
  requeue(taskId: string): TaskNode {
    const t = this.require(taskId);
    if (t.state !== "failed" && t.state !== "cancelled") throw new TaskGraphError("bad-transition", "Only failed or cancelled tasks can be requeued.");
    t.state = "pending";
    delete t.error;
    delete t.completedAt;
    return t;
  }

  get(id: string): TaskNode | undefined {
    return this.tasks.get(id);
  }

  require(id: string): TaskNode {
    const t = this.tasks.get(id);
    if (!t) throw new TaskGraphError("not-found", `Unknown task ${id}.`);
    return t;
  }

  all(): TaskNode[] {
    return [...this.tasks.values()];
  }

  add(spec: NewTask): TaskNode {
    const parentId = spec.parentId ?? null;
    const key = `${spec.kind}|${normKey(spec.description)}|${parentId ?? ""}`;
    for (const t of this.tasks.values()) {
      if (`${t.kind}|${normKey(t.description)}|${t.parentId ?? ""}` === key && t.state !== "cancelled" && t.state !== "failed") {
        throw new TaskGraphError("duplicate", `Task already exists: ${t.id}.`);
      }
    }
    const deps = [...new Set(spec.dependsOn ?? [])];
    for (const d of deps) if (!this.tasks.has(d)) throw new TaskGraphError("unknown-dependency", `Unknown dependency ${d}.`);
    const task: TaskNode = {
      id: `task-${randomUUID()}`,
      parentId,
      agentId: null,
      kind: spec.kind,
      description: spec.description,
      dependsOn: deps,
      files: [...new Set((spec.files ?? []).map(normPath))],
      state: "pending",
      priority: spec.priority ?? 0,
      artifacts: [],
      verification: "unverified",
      attempts: 0,
    };
    // New tasks only depend on existing ones, so a cycle can only appear through a later edit.
    this.tasks.set(task.id, task);
    return task;
  }

  /** Add a dependency to an existing task; refused when it would create a cycle. */
  addDependency(taskId: string, dependsOn: string): void {
    const t = this.require(taskId);
    this.require(dependsOn);
    if (taskId === dependsOn || this.reaches(dependsOn, taskId)) throw new TaskGraphError("cycle", "That dependency would create a cycle.");
    if (!t.dependsOn.includes(dependsOn)) t.dependsOn.push(dependsOn);
  }

  /** True when `from` depends (directly or indirectly) on `target`. */
  private reaches(from: string, target: string, seen = new Set<string>()): boolean {
    if (from === target) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return this.require(from).dependsOn.some((d) => this.reaches(d, target, seen));
  }

  assign(taskId: string, agentId: string, providerId?: string, model?: string): void {
    const t = this.require(taskId);
    t.agentId = agentId;
    if (providerId) t.providerId = providerId;
    if (model) t.model = model;
  }

  transition(taskId: string, to: TaskState, info: { error?: string } = {}): TaskNode {
    const t = this.require(taskId);
    if (t.state === to) return t;
    if (!TRANSITIONS[t.state].includes(to)) throw new TaskGraphError("bad-transition", `Task cannot go from ${t.state} to ${to}.`);
    if (to === "ready" && !this.dependenciesSatisfied(t)) throw new TaskGraphError("bad-transition", "Dependencies have not completed successfully.");
    t.state = to;
    if (to === "running") {
      t.startedAt = t.startedAt ?? this.now();
      t.attempts += 1;
    }
    if (to === "completed" || to === "failed" || to === "cancelled") t.completedAt = this.now();
    if (info.error !== undefined) t.error = info.error;
    return t;
  }

  /** A failed or cancelled task goes back to pending for another attempt. Attempts are counted on start. */
  retry(taskId: string, maxRetries: number): TaskNode {
    const t = this.require(taskId);
    if (t.state !== "failed" && t.state !== "cancelled") throw new TaskGraphError("bad-transition", "Only failed or cancelled tasks can be retried.");
    if (t.attempts > maxRetries) throw new TaskGraphError("bad-transition", "No retries left.");
    t.state = "pending";
    delete t.error;
    delete t.completedAt;
    return t;
  }

  setVerification(taskId: string, v: Verification): void {
    this.require(taskId).verification = v;
  }

  addArtifact(taskId: string, ref: string): void {
    const t = this.require(taskId);
    if (!t.artifacts.includes(ref)) t.artifacts.push(ref);
  }

  private dependenciesSatisfied(t: TaskNode): boolean {
    return t.dependsOn.every((id) => {
      const d = this.tasks.get(id);
      if (!d || d.state !== "completed") return false;
      return !this.requireVerification || d.verification === "passed" || d.verification === "not-applicable";
    });
  }

  private dependencyBroken(t: TaskNode): boolean {
    return t.dependsOn.some((id) => {
      const d = this.tasks.get(id);
      return !d || d.state === "failed" || d.state === "cancelled" || d.state === "blocked";
    });
  }

  /**
   * Re-evaluate pending/blocked tasks: ready when dependencies completed, blocked when one
   * failed. Returns the tasks that changed state.
   */
  refresh(): TaskNode[] {
    const changed: TaskNode[] = [];
    let moved = true;
    while (moved) {
      moved = false;
      for (const t of this.tasks.values()) {
        if (t.state === "pending" || t.state === "blocked") {
          if (this.dependenciesSatisfied(t)) {
            t.state = "ready";
            changed.push(t);
            moved = true;
          } else if (t.state === "pending" && this.dependencyBroken(t)) {
            t.state = "blocked";
            changed.push(t);
            moved = true;
          }
        }
      }
    }
    return changed;
  }

  /** Paths two tasks both expect to write. */
  overlap(a: TaskNode, b: TaskNode): string[] {
    const set = new Set(a.files);
    return b.files.filter((f) => set.has(f));
  }

  /**
   * Ready tasks that may start now, best first (priority, then creation order). Under the
   * "sequential" strategy at most one task runs; otherwise tasks that share a file with a
   * running task or with an already chosen task wait, so no two agents write the same file.
   */
  nextRunnable(strategy: ExecutionStrategy, slots: number): TaskNode[] {
    this.refresh();
    const running = this.all().filter((t) => t.state === "running" || t.state === "reviewing" || t.state === "waiting" || t.state === "needs-approval");
    const maxParallel = strategy === "sequential" ? Math.max(0, 1 - running.length) : slots;
    const chosen: TaskNode[] = [];
    const ready = this.all()
      .filter((t) => t.state === "ready")
      .sort((a, b) => b.priority - a.priority);
    for (const t of ready) {
      if (chosen.length >= maxParallel) break;
      if ([...running, ...chosen].some((o) => this.overlap(t, o).length > 0)) continue;
      chosen.push(t);
    }
    return chosen;
  }

  /** The task and everything that depends on it, directly or not (for cancellation). */
  dependents(taskId: string): TaskNode[] {
    const out = new Set<string>();
    const walk = (id: string) => {
      for (const t of this.tasks.values()) {
        if (t.dependsOn.includes(id) && !out.has(t.id)) {
          out.add(t.id);
          walk(t.id);
        }
      }
    };
    walk(taskId);
    return [...out].map((id) => this.require(id));
  }

  summary(): Record<TaskState, number> {
    const s = Object.fromEntries((["pending", "planning", "ready", "running", "waiting", "needs-approval", "completed", "failed", "cancelled", "blocked", "reviewing"] as TaskState[]).map((k) => [k, 0])) as Record<TaskState, number>;
    for (const t of this.tasks.values()) s[t.state] += 1;
    return s;
  }

  /** Overall progress 0–1: finished tasks (completed) over all tasks that were not cancelled. */
  progress(): number {
    const all = this.all().filter((t) => t.state !== "cancelled");
    if (!all.length) return 0;
    return all.filter((t) => t.state === "completed").length / all.length;
  }
}
