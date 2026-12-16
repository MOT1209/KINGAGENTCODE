/**
 * Built-in tool registry. A built-in tool is one self-contained definition: what the model
 * sees (spec), how its input is validated (zod schema), whether it reads or writes, and a
 * handler. `tools.ts` owns execution and the permission gate; handlers never call the policy
 * directly but receive gate helpers, so every operation still passes through one place.
 *
 * Tool modules import only types from here, which keeps them free of import cycles and lets
 * new families (file intelligence, git, web …) live in their own files.
 */
import type { z } from "zod";
import type { ApprovalRequest, PermissionRecord } from "../../shared/types";
import type { Operation } from "./permissionPolicy";
import type { ToolSpec } from "./providers/types";
import type { Capability } from "../core/capabilities";
import type { ToolContext, ToolOutcome } from "./tools";

export type GateResult = ({ ok: true } | { ok: false; reason: string }) & { approved: boolean | null; permission: PermissionRecord };

/** What a handler may use. Each gate call is recorded for the activity log automatically. */
export interface ToolHelpers {
  /** Ask the permission policy (and, when it says "ask", the user). Nothing may run before it returns ok. */
  gate(op: Operation, req: Omit<ApprovalRequest, "id">): Promise<GateResult>;
  /** gate() for a read: the dialog only needs a title and the target. */
  gateRead(op: Operation, title: string, target?: string): Promise<GateResult>;
  /** gate() for writing text to `abs`: builds the diff the user reviews. */
  proposeWrite(abs: string, before: string | null, after: string, title: string): Promise<GateResult & { relPath: string }>;
  ok(content: string): ToolOutcome;
  fail(content: string): ToolOutcome;
  deny(content: string): ToolOutcome;
  finish(outcome: ToolOutcome): ToolOutcome;
}

/**
 * read:  offered in every mode.
 * write: offered outside Plan mode only; in Plan mode it is offered as `planSpec` when there
 *        is one, otherwise it is not offered and a call is refused by the policy.
 */
export type ToolAccess = "read" | "write";

export type ToolCapabilityMeta = Partial<Pick<Capability, "domain" | "riskLevel" | "requiredPermissions" | "approvalPolicy" | "supportedPlatforms">>;

export interface BuiltinTool {
  readonly spec: ToolSpec;
  readonly planSpec?: ToolSpec;
  readonly access: ToolAccess;
  readonly schema: z.ZodType;
  /** Operation used to refuse a write tool in Plan mode before anything is resolved. */
  planRefusal?(input: Record<string, unknown>): Operation;
  /** Capability metadata when the read/write default (coding, file permissions) would misdescribe it. */
  readonly capability?: ToolCapabilityMeta;
  run(input: unknown, ctx: ToolContext, h: ToolHelpers): Promise<ToolOutcome>;
}

/** Define a tool with a typed handler; the registry stores it type-erased. */
export function defineTool<S extends z.ZodType>(t: {
  spec: ToolSpec;
  planSpec?: ToolSpec;
  access: ToolAccess;
  schema: S;
  planRefusal?(input: z.infer<S>): Operation;
  capability?: ToolCapabilityMeta;
  run(input: z.infer<S>, ctx: ToolContext, h: ToolHelpers): Promise<ToolOutcome>;
}): BuiltinTool {
  return {
    spec: t.spec,
    ...(t.planSpec ? { planSpec: t.planSpec } : {}),
    access: t.access,
    schema: t.schema,
    ...(t.capability ? { capability: t.capability } : {}),
    ...(t.planRefusal ? { planRefusal: (input: Record<string, unknown>) => t.planRefusal!(input as z.infer<S>) } : {}),
    run: (input, ctx, h) => t.run(input as z.infer<S>, ctx, h),
  };
}

export class ToolRegistry {
  private readonly tools = new Map<string, BuiltinTool>();

  constructor(tools: BuiltinTool[] = []) {
    for (const t of tools) this.register(t);
  }

  register(tool: BuiltinTool): void {
    if (this.tools.has(tool.spec.name)) throw new Error(`Built-in tool ${tool.spec.name} is registered twice.`);
    if (tool.planSpec && tool.planSpec.name !== tool.spec.name) throw new Error(`Plan spec of ${tool.spec.name} must keep its name.`);
    this.tools.set(tool.spec.name, tool);
  }

  get(name: string): BuiltinTool | undefined {
    return this.tools.get(name);
  }

  names(access?: ToolAccess): string[] {
    return [...this.tools.values()].filter((t) => !access || t.access === access).map((t) => t.spec.name);
  }

  /** Specs offered in a mode, read tools first, in registration order. */
  specsFor(plan: boolean): ToolSpec[] {
    const all = [...this.tools.values()];
    const reads = all.filter((t) => t.access === "read").map((t) => t.spec);
    const writes = all
      .filter((t) => t.access === "write")
      .map((t) => (plan ? t.planSpec : t.spec))
      .filter((s): s is ToolSpec => s !== undefined);
    return [...reads, ...writes];
  }
}
