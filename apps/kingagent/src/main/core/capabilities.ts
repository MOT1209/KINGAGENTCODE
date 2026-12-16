/**
 * Capability Registry (Phase 1): metadata adapters over the existing ToolRegistry,
 * MCP and REA tools. Metadata describes tools; it never overrides the permission
 * policy. MCP tools without metadata get the most restrictive safe policy.
 */
import type { PermissionMode } from "../../shared/types";
import type { TaskDomain } from "../../shared/task";
import type { ToolRegistry } from "../agent/toolRegistry";

export type ApprovalPolicy = "never" | "ask" | "always_ask";
export interface Capability {
  capabilityId: string;
  name: string;
  description: string;
  domain: TaskDomain;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  riskLevel: "low" | "medium" | "high";
  requiredPermissions: string[];
  approvalPolicy: ApprovalPolicy;
  executionEnvironment: "builtin" | "mcp" | "rea" | "external";
  availability: "available" | "unavailable" | "foundation_only";
  supportedPlatforms: Array<"win32" | "darwin" | "linux">;
}

const ALL_PLATFORMS: Capability["supportedPlatforms"] = ["win32", "darwin", "linux"];

export class CapabilityRegistry {
  private readonly caps = new Map<string, Capability>();
  register(cap: Capability): void {
    if (this.caps.has(cap.capabilityId)) throw new Error(`Capability ${cap.capabilityId} is registered twice.`);
    this.caps.set(cap.capabilityId, cap);
  }
  get(id: string): Capability | undefined { return this.caps.get(id); }
  list(domain?: TaskDomain): Capability[] {
    return [...this.caps.values()].filter((c) => !domain || c.domain === domain);
  }
  /** Adapter: existing built-in tools keep their implementation and gate. A tool's own
   * `capability` metadata replaces the file-tool defaults (e.g. computer tools). */
  static fromToolRegistry(registry: ToolRegistry, out = new CapabilityRegistry()): CapabilityRegistry {
    for (const name of registry.names()) {
      const tool = registry.get(name)!;
      const write = tool.access === "write";
      out.register({
        capabilityId: `builtin:${name}`, name, description: tool.spec.description ?? name,
        domain: "coding", inputSchema: (tool.spec.inputSchema as Record<string, unknown>) ?? {},
        outputSchema: { type: "string" }, riskLevel: write ? "medium" : "low",
        requiredPermissions: [write ? "writeFiles" : "readFiles"],
        approvalPolicy: write ? "ask" : "never", executionEnvironment: "builtin",
        availability: "available", supportedPlatforms: ALL_PLATFORMS,
        ...tool.capability,
      });
    }
    return out;
  }
  /** Adapter: MCP/REA tools. Missing metadata defaults to most restrictive. */
  registerExternalTool(serverId: string, toolName: string, meta?: Partial<Capability>): Capability {
    const isRea = serverId === "rea" || toolName.startsWith("mcp__rea__");
    const cap: Capability = {
      capabilityId: `${isRea ? "rea" : "mcp"}:${serverId}:${toolName}`,
      name: toolName, description: meta?.description ?? toolName,
      domain: meta?.domain ?? "general", inputSchema: meta?.inputSchema ?? {},
      outputSchema: meta?.outputSchema ?? {}, riskLevel: meta?.riskLevel ?? "high",
      requiredPermissions: meta?.requiredPermissions ?? ["mcpTools"],
      approvalPolicy: meta?.approvalPolicy ?? "always_ask",
      executionEnvironment: isRea ? "rea" : "mcp",
      availability: meta?.availability ?? "available",
      supportedPlatforms: meta?.supportedPlatforms ?? ALL_PLATFORMS,
    };
    this.register(cap);
    return cap;
  }
}

export interface PermissionContext {
  /** User's configured permission modes; the policy remains the authority. */
  modes: Record<string, PermissionMode>;
  /** Parent agent ceiling: a subagent can never exceed it. */
  parentCeiling?: Record<string, PermissionMode>;
}
const MODE_RANK: Record<PermissionMode, number> = { deny: 0, ask: 1, allow: 2 };

/**
 * Central permission gateway. Classification and capability metadata can only
 * restrict, never elevate: the result is the most restrictive of the user's
 * mode, the parent ceiling, and the capability's approval policy.
 */
export function evaluateCapability(cap: Capability, ctx: PermissionContext): PermissionMode {
  let result: PermissionMode = cap.approvalPolicy === "never" ? "allow" : "ask";
  for (const perm of cap.requiredPermissions) {
    const mode = ctx.modes[perm] ?? "ask";
    if (MODE_RANK[mode] < MODE_RANK[result]) result = mode;
    const ceiling = ctx.parentCeiling?.[perm];
    if (ceiling && MODE_RANK[ceiling] < MODE_RANK[result]) result = ceiling;
  }
  if (cap.approvalPolicy === "always_ask" && result === "allow") result = "ask";
  return result;
}
