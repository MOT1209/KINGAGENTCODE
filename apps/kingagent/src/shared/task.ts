// General-purpose task foundation (Phase 1). Shared by main, preload and renderer.
// Classification describes intent only: it never grants permissions.
export const TASK_DOMAINS = ["coding","research","documents","data_analysis","browser","computer_use","automation","general"] as const;
export type TaskDomain = (typeof TASK_DOMAINS)[number];
export const WORKSPACE_TYPES = ["code_repository","document_workspace","data_workspace","research_workspace","artifact_workspace","general_workspace"] as const;
export type WorkspaceType = (typeof WORKSPACE_TYPES)[number];
export type RiskLevel = "low" | "medium" | "high";
export type TaskStatus = "draft" | "classified" | "ready" | "running" | "completed" | "failed" | "cancelled";
export type ExecutionStrategy = "single_agent" | "multi_step" | "multi_agent" | "manual_review";

export interface TaskWorkspaceRef { type: WorkspaceType; root: string; }
export interface ApprovalRequirements { required: boolean; reasons: string[]; }
export interface TaskSpec {
  taskId: string;
  domain: TaskDomain;
  /** Additional domains for mixed-domain requests; empty for single-domain tasks. */
  secondaryDomains: TaskDomain[];
  objective: string;
  userRequest: string;
  constraints: string[];
  expectedOutputs: string[];
  workspace: TaskWorkspaceRef | null;
  requiredCapabilities: string[];
  riskLevel: RiskLevel;
  approvalRequirements: ApprovalRequirements;
  executionStrategy: ExecutionStrategy;
  status: TaskStatus;
  createdAt: string;
}
export const isTaskDomain = (v: unknown): v is TaskDomain => typeof v === "string" && (TASK_DOMAINS as readonly string[]).includes(v);
export const isWorkspaceType = (v: unknown): v is WorkspaceType => typeof v === "string" && (WORKSPACE_TYPES as readonly string[]).includes(v);

export interface TaskSpecValidation { ok: boolean; errors: string[]; }
export function validateTaskSpec(spec: unknown): TaskSpecValidation {
  const errors: string[] = [];
  if (!spec || typeof spec !== "object") return { ok: false, errors: ["TaskSpec must be an object."] };
  const s = spec as Partial<TaskSpec>;
  if (typeof s.taskId !== "string" || !s.taskId.trim()) errors.push("taskId is required.");
  if (!isTaskDomain(s.domain)) errors.push(`domain must be one of: ${TASK_DOMAINS.join(", ")}.`);
  if (!Array.isArray(s.secondaryDomains) || s.secondaryDomains.some((d) => !isTaskDomain(d))) errors.push("secondaryDomains must contain valid task domains.");
  if (typeof s.objective !== "string" || !s.objective.trim()) errors.push("objective is required.");
  if (typeof s.userRequest !== "string" || !s.userRequest.trim()) errors.push("userRequest is required.");
  for (const k of ["constraints","expectedOutputs","requiredCapabilities"] as const)
    if (!Array.isArray(s[k]) || s[k]!.some((x) => typeof x !== "string")) errors.push(`${k} must be a string array.`);
  if (s.workspace !== null && s.workspace !== undefined) {
    if (!isWorkspaceType(s.workspace.type)) errors.push("workspace.type is invalid.");
    if (typeof s.workspace.root !== "string" || !s.workspace.root.trim()) errors.push("workspace.root is required.");
  }
  if (!["low","medium","high"].includes(s.riskLevel ?? "")) errors.push("riskLevel is invalid.");
  if (!s.approvalRequirements || typeof s.approvalRequirements.required !== "boolean" || !Array.isArray(s.approvalRequirements.reasons))
    errors.push("approvalRequirements is invalid.");
  if (!["single_agent","multi_step","multi_agent","manual_review"].includes(s.executionStrategy ?? "")) errors.push("executionStrategy is invalid.");
  if (!["draft","classified","ready","running","completed","failed","cancelled"].includes(s.status ?? "")) errors.push("status is invalid.");
  if (typeof s.createdAt !== "string" || Number.isNaN(Date.parse(s.createdAt))) errors.push("createdAt must be an ISO date string.");
  return { ok: errors.length === 0, errors };
}
export function serializeTaskSpec(spec: TaskSpec): string {
  const v = validateTaskSpec(spec);
  if (!v.ok) throw new Error(`Invalid TaskSpec: ${v.errors.join(" ")}`);
  return JSON.stringify(spec);
}
export function deserializeTaskSpec(json: string): TaskSpec {
  const parsed: unknown = JSON.parse(json);
  const v = validateTaskSpec(parsed);
  if (!v.ok) throw new Error(`Invalid TaskSpec: ${v.errors.join(" ")}`);
  return parsed as TaskSpec;
}
/** Domains whose specialized agents are not implemented yet (Phase 1 foundation only). */
export const FOUNDATION_ONLY_DOMAINS: readonly TaskDomain[] = ["browser","computer_use"];
export const DOMAIN_WORKSPACE: Record<TaskDomain, WorkspaceType> = {
  coding: "code_repository", research: "research_workspace", documents: "document_workspace",
  data_analysis: "data_workspace", browser: "research_workspace", computer_use: "general_workspace",
  automation: "general_workspace", general: "general_workspace",
};
