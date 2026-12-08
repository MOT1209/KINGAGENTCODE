/**
 * RunStore: persists the state of a multi-agent run (hierarchy, task graph, per-agent
 * bookkeeping, event log) so that it can be inspected after an application restart.
 *
 * One JSON file per main session under `<userData>/agent-runs`. Files are written
 * atomically; a file that cannot be read or fails validation is renamed to `*.corrupt`
 * and ignored — a damaged store never prevents the application from starting.
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { AGENT_STATUSES, TASK_KINDS, TASK_STATES } from "../../shared/agents";
import { writeJsonAtomic } from "../settings";
import type { AgentNode } from "./hierarchy";
import type { TaskNode } from "./taskGraph";
import type { OrchestratorEvent } from "./orchestrator";

const mode = z.enum(["manual", "acceptEdits", "auto", "plan"]);

const agentNode = z.object({
  id: z.string().min(1),
  level: z.enum(["main", "primary", "sub"]),
  parentId: z.string().nullable(),
  name: z.string(),
  role: z.string(),
  status: z.enum(AGENT_STATUSES),
  providerId: z.string().optional(),
  model: z.string().optional(),
  currentTaskId: z.string().optional(),
  createdAt: z.string(),
  endedAt: z.string().optional(),
  error: z.string().optional(),
});

const taskNode = z.object({
  id: z.string().min(1),
  parentId: z.string().nullable(),
  agentId: z.string().nullable(),
  kind: z.enum(TASK_KINDS),
  description: z.string(),
  dependsOn: z.array(z.string()),
  files: z.array(z.string()),
  state: z.enum(TASK_STATES),
  priority: z.number(),
  providerId: z.string().optional(),
  model: z.string().optional(),
  startedAt: z.string().optional(),
  completedAt: z.string().optional(),
  artifacts: z.array(z.string()),
  error: z.string().optional(),
  verification: z.enum(["unverified", "passed", "failed", "not-applicable"]),
  attempts: z.number().int().min(0),
});

const rtSchema = z.object({
  agentId: z.string().min(1),
  taskId: z.string().min(1),
  readOnly: z.boolean(),
  allowedTools: z.array(z.string()),
  brief: z.string(),
  sessionIds: z.array(z.string()),
  workspace: z.object({ agentKey: z.string(), path: z.string(), branch: z.string(), baseCommit: z.string() }).optional(),
  excludeProviders: z.array(z.string()),
  requestedMode: mode,
  report: z.object({ summary: z.string().optional(), changed: z.array(z.string()).optional(), warnings: z.array(z.string()).optional(), error: z.string().optional() }),
  interrupted: z.boolean().optional(),
  manualRetries: z.number().int().min(0).optional(),
});

const eventSchema = z.object({ at: z.string(), runId: z.string(), type: z.string(), agentId: z.string().optional(), taskId: z.string().optional(), detail: z.string() });

const runSchema = z.object({
  version: z.literal(1),
  runId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  mainSessionId: z.string().min(1),
  projectPath: z.string().min(1),
  savedAt: z.string(),
  agents: z.array(agentNode),
  tasks: z.array(taskNode),
  rt: z.array(rtSchema),
  events: z.array(eventSchema),
});

export type PersistedRt = z.infer<typeof rtSchema>;
export interface PersistedRun {
  version: 1;
  runId: string;
  mainSessionId: string;
  projectPath: string;
  savedAt: string;
  agents: AgentNode[];
  tasks: TaskNode[];
  rt: PersistedRt[];
  events: OrchestratorEvent[];
}

const safeName = (id: string) => id.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);

export class RunStore {
  constructor(private readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true });
  }

  private file(mainSessionId: string): string {
    return path.join(this.dir, `${safeName(mainSessionId)}.json`);
  }

  save(run: PersistedRun): void {
    writeJsonAtomic(this.file(run.mainSessionId), run);
  }

  remove(mainSessionId: string): void {
    fs.rmSync(this.file(mainSessionId), { force: true });
  }

  /** Every readable stored run. Damaged files are moved aside (`*.corrupt`) and reported in `corrupt`. */
  loadAll(): { runs: PersistedRun[]; corrupt: string[] } {
    const runs: PersistedRun[] = [];
    const corrupt: string[] = [];
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith(".json")) continue;
      const full = path.join(this.dir, f);
      try {
        const parsed = runSchema.parse(JSON.parse(fs.readFileSync(full, "utf8")));
        runs.push(parsed as unknown as PersistedRun);
      } catch {
        corrupt.push(f);
        try {
          fs.renameSync(full, `${full}.corrupt`);
        } catch {
          // leave it
        }
      }
    }
    return { runs, corrupt };
  }
}
