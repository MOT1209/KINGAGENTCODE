/**
 * Task pipeline (Phase 1): classify -> TaskSpec -> workspace -> capabilities ->
 * permissions -> strategy -> execute through the existing AgentManager (injected
 * executor) -> validate -> report. No second execution engine.
 */
import { validateTaskSpec, type TaskSpec } from "../../shared/task";
import type { PermissionMode } from "../../shared/types";
import { buildTaskSpec, classifyTask, type Classification, type ModelClassifier } from "./classifier";
import { evaluateCapability, type CapabilityRegistry, type PermissionContext } from "./capabilities";
import type { WorkspaceManager } from "./workspaces";

export interface TaskExecutor {
  /** Adapter over AgentManager; receives the spec and an abort signal. */
  execute(spec: TaskSpec, signal: AbortSignal): Promise<{ output: string }>;
}
export interface TaskRunResult {
  spec: TaskSpec;
  classification: Classification;
  capabilityDecisions: Array<{ capabilityId: string; decision: PermissionMode }>;
  status: "completed" | "failed" | "cancelled" | "needs_approval";
  output?: string;
  error?: string;
}
export interface TaskPipelineDeps {
  executor: TaskExecutor;
  capabilities: CapabilityRegistry;
  workspaces?: WorkspaceManager;
  permissions: PermissionContext;
  modelClassifier?: ModelClassifier;
  onProgress?: (stage: string, spec: TaskSpec) => void;
}

export async function runTask(userRequest: string, deps: TaskPipelineDeps, signal?: AbortSignal): Promise<TaskRunResult> {
  const classification = await classifyTask(userRequest, deps.modelClassifier);
  const workspaceRoot = deps.workspaces?.list()[0]?.root;
  const spec = buildTaskSpec(classification, { workspaceRoot });
  const v = validateTaskSpec(spec);
  if (!v.ok) return { spec, classification, capabilityDecisions: [], status: "failed", error: v.errors.join(" ") };
  deps.onProgress?.("classified", spec);
  const caps = deps.capabilities.list(spec.domain);
  spec.requiredCapabilities = caps.map((c) => c.capabilityId);
  const capabilityDecisions = caps.map((c) => ({ capabilityId: c.capabilityId, decision: evaluateCapability(c, deps.permissions) }));
  if (capabilityDecisions.some((d) => d.decision === "deny"))
    return { spec: { ...spec, status: "failed" }, classification, capabilityDecisions, status: "failed", error: "A required capability is denied by permission policy." };
  if (spec.approvalRequirements.required)
    return { spec: { ...spec, status: "ready" }, classification, capabilityDecisions, status: "needs_approval" };
  if (signal?.aborted) return { spec: { ...spec, status: "cancelled" }, classification, capabilityDecisions, status: "cancelled" };
  try {
    deps.onProgress?.("executing", spec);
    const { output } = await deps.executor.execute({ ...spec, status: "running" }, signal ?? new AbortController().signal);
    if (!output.trim()) return { spec: { ...spec, status: "failed" }, classification, capabilityDecisions, status: "failed", error: "Empty output failed validation." };
    return { spec: { ...spec, status: "completed" }, classification, capabilityDecisions, status: "completed", output };
  } catch (e) {
    const cancelled = signal?.aborted || (e instanceof Error && e.name === "AbortError");
    return { spec: { ...spec, status: cancelled ? "cancelled" : "failed" }, classification, capabilityDecisions,
      status: cancelled ? "cancelled" : "failed", error: e instanceof Error ? e.message : String(e) };
  }
}
