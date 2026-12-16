/**
 * Multi-agent orchestration: shared types and the hard limits of the hierarchy.
 *
 * Hierarchy: 1 main orchestrator → 1–4 primary agents → 0–2 subagents each, at most
 * 13 agents in all. The limits are hard: settings can lower them, never raise them.
 */

export const HARD_MAX_PRIMARY = 4;
export const HARD_MAX_SUBAGENTS_PER_PRIMARY = 2;
export const HARD_MAX_TOTAL_AGENTS = 1 + HARD_MAX_PRIMARY + HARD_MAX_PRIMARY * HARD_MAX_SUBAGENTS_PER_PRIMARY; // 13

export const EXECUTION_STRATEGIES = ["automatic", "parallel", "sequential", "hybrid"] as const;
export type ExecutionStrategy = (typeof EXECUTION_STRATEGIES)[number];

export const AGENT_LEVELS = ["main", "primary", "sub"] as const;
export type AgentLevel = (typeof AGENT_LEVELS)[number];

export const AGENT_STATUSES = ["idle", "planning", "running", "waiting", "needs-approval", "reviewing", "completed", "failed", "cancelled"] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

export const TASK_STATES = [
  "pending",
  "planning",
  "ready",
  "running",
  "waiting",
  "needs-approval",
  "completed",
  "failed",
  "cancelled",
  "blocked",
  "reviewing",
] as const;
export type TaskState = (typeof TASK_STATES)[number];

export const TASK_KINDS = [
  "research",
  "repo-analysis",
  "architecture",
  "coding",
  "refactoring",
  "debugging",
  "testing",
  "code-review",
  "documentation",
  "security",
  "ui-ux",
  "computer-use",
] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export interface AgentSettings {
  /** Master switch for the whole multi-agent system. Off: KingAgent behaves as before. */
  enabled: boolean;
  /** 1–4. */
  maxPrimaryAgents: number;
  /** 0–2. */
  maxSubagentsPerPrimary: number;
  /** Subagent system on/off (off ≙ maxSubagentsPerPrimary 0 at spawn time). */
  subagentsEnabled: boolean;
  executionMode: ExecutionStrategy;
  /** Global cap on simultaneous model requests across all agents (1–8). */
  maxConcurrentRequests: number;
  /** Cap per provider id; missing = only the global cap applies. */
  perProviderConcurrency: Record<string, number>;
  /** Wall-clock limit for one task, minutes (1–240). */
  maxTaskMinutes: number;
  /** Retries of a failed task (0–5). */
  maxRetries: number;
  /** Max context handed to one agent, in characters (1k–400k). */
  maxContextChars: number;
  /** Optional token budget for a whole run; 0 = no budget. */
  tokenBudget: number;
  /** Provider ids agents may use; empty = every configured provider. */
  allowedProviderIds: string[];
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  enabled: false,
  maxPrimaryAgents: 2,
  maxSubagentsPerPrimary: 1,
  subagentsEnabled: true,
  executionMode: "automatic",
  maxConcurrentRequests: 3,
  perProviderConcurrency: {},
  maxTaskMinutes: 30,
  maxRetries: 2,
  maxContextChars: 120_000,
  tokenBudget: 0,
  allowedProviderIds: [],
};

function int(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(v)));
}

/** Validate and clamp agent settings. Unknown or out-of-range values fall back to safe ones. */
export function normalizeAgentSettings(raw: unknown): AgentSettings {
  const base = DEFAULT_AGENT_SETTINGS;
  const r = raw && typeof raw === "object" ? (raw as Partial<Record<keyof AgentSettings, unknown>>) : {};
  const per: Record<string, number> = {};
  if (r.perProviderConcurrency && typeof r.perProviderConcurrency === "object" && !Array.isArray(r.perProviderConcurrency)) {
    for (const [k, v] of Object.entries(r.perProviderConcurrency as Record<string, unknown>)) {
      if (k.trim() && typeof v === "number") per[k.trim()] = int(v, 1, 8, 1);
    }
  }
  return {
    enabled: r.enabled === true,
    maxPrimaryAgents: int(r.maxPrimaryAgents, 1, HARD_MAX_PRIMARY, base.maxPrimaryAgents),
    maxSubagentsPerPrimary: int(r.maxSubagentsPerPrimary, 0, HARD_MAX_SUBAGENTS_PER_PRIMARY, base.maxSubagentsPerPrimary),
    subagentsEnabled: r.subagentsEnabled !== false,
    executionMode: (EXECUTION_STRATEGIES as readonly unknown[]).includes(r.executionMode) ? (r.executionMode as ExecutionStrategy) : base.executionMode,
    maxConcurrentRequests: int(r.maxConcurrentRequests, 1, 8, base.maxConcurrentRequests),
    perProviderConcurrency: per,
    maxTaskMinutes: int(r.maxTaskMinutes, 1, 240, base.maxTaskMinutes),
    maxRetries: int(r.maxRetries, 0, 5, base.maxRetries),
    maxContextChars: int(r.maxContextChars, 1_000, 400_000, base.maxContextChars),
    tokenBudget: int(r.tokenBudget, 0, 1_000_000_000, 0),
    allowedProviderIds: Array.isArray(r.allowedProviderIds) ? r.allowedProviderIds.filter((x): x is string => typeof x === "string").slice(0, 64) : [],
  };
}

/** Effective subagent cap per primary after the on/off switch. */
export function effectiveSubagentCap(s: AgentSettings): number {
  return s.subagentsEnabled ? s.maxSubagentsPerPrimary : 0;
}

/** Largest hierarchy the settings allow, main orchestrator included (never above 13). */
export function maxAgentsFor(s: AgentSettings): number {
  return Math.min(HARD_MAX_TOTAL_AGENTS, 1 + s.maxPrimaryAgents * (1 + effectiveSubagentCap(s)));
}

/* ------------------------------------------------------------------ dashboard (main → renderer) */

export const AGENT_CONTROLS = ["pause", "resume", "cancel", "cancel-all", "retry"] as const;
export type AgentControl = (typeof AGENT_CONTROLS)[number];

export interface AgentView {
  id: string;
  parentId: string | null;
  level: AgentLevel;
  name: string;
  role: string;
  status: AgentStatus;
  providerId?: string;
  model?: string;
  taskId?: string;
  taskState?: TaskState;
  taskKind?: TaskKind;
  task?: string;
  files: string[];
  attempts: number;
  /** Names of the agents whose tasks this one waits for. */
  dependsOn: string[];
  startedAt?: string;
  endedAt?: string;
  error?: string;
  summary?: string;
  changedFiles: string[];
  warnings: string[];
  branch?: string;
  tokens?: { input: number; output: number };
  /** The application stopped while it was unfinished; it was NOT restarted. */
  interrupted: boolean;
  canCancel: boolean;
  canRetry: boolean;
}

export interface AgentEventView {
  at: string;
  type: string;
  agentId?: string;
  detail: string;
}

export interface RunView {
  runId: string;
  paused: boolean;
  /** 0–1: completed tasks over all tasks that were not cancelled. */
  progress: number;
  tasks: Record<TaskState, number>;
  agents: AgentView[];
  events: AgentEventView[];
  liveAgents: number;
  tokens: { input: number; output: number };
  checkpoints: number;
}

export interface AgentDashboard {
  enabled: boolean;
  run: RunView | null;
}

export interface AgentDetail {
  agent: AgentView;
  events: AgentEventView[];
  /** Unified diff of the agent's workspace (may be truncated). */
  diff: string;
  /** Last items of the agent's own conversation: what it said and which tools it used. */
  transcript: Array<{ kind: string; text: string }>;
}
