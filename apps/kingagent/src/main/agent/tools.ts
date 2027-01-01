import { createTwoFilesPatch } from "diff";
import type { ApprovalRequest, PermissionRecord, SessionMode, ToolPermissions } from "../../shared/types";
import type { ApprovalBroker } from "../approvals";
import type { AgentMcpTool, McpManager } from "../mcp/manager";
import { toWorkspaceRelative } from "../pathGuard";
import type { ToolLog } from "../toolLog";
import type { ToolCall, ToolSpec } from "./providers/types";
import { tm } from "../i18n";
import { decide, redactArgs, redactSecrets, type Operation, type PolicyDecision } from "./permissionPolicy";
import { ToolRegistry, type GateResult, type ToolHelpers } from "./toolRegistry";
import { WORKSPACE_TOOLS } from "./builtins/workspaceTools";
import { FILE_TOOLS } from "./builtins/fileTools";
import { DATA_TOOLS } from "./builtins/dataTools";
import { COMPUTER_TOOLS } from "./builtins/computerTools";
import { DOCUMENT_TOOLS } from "./builtins/documentTools";
import { NOTE_TOOLS } from "./builtins/noteTools";
import { WEB_TOOLS } from "./builtins/webTools";
import { EXTRA_TOOLS } from "./builtins/extraTools";
import type { BrowserControl } from "../browser/control";
import type { LoadedSkill } from "../../shared/attachments";
import type { SearchConfig } from "../web/search";
import type { FetchOptions } from "../web/fetch";
import type { BackgroundCommands } from "../backgroundCommands";
import type { VisionFn } from "../windows/vision";

export { applyEdit, numberLines, CHANGED_DURING_APPROVAL } from "./builtins/workspaceTools";

export const RESULT_LIMIT = 30_000;

export interface ToolContext {
  root: string;
  /** Read at every call, so a mode change applies to the next operation. */
  mode: SessionMode;
  /** Session that runs the tool (lets the approval dialog stop its task). */
  sessionId?: string;
  permissions: ToolPermissions;
  approvals: ApprovalBroker;
  log: ToolLog;
  mcp: McpManager;
  signal: AbortSignal;
  /** Set for delegated agents: shown in approval dialogs and logs. */
  agent?: { id: string; name: string; role: string };
  /** Delegated agents may only call these tools (offering is filtered too; this is the enforcement). */
  allowedTools?: readonly string[];
  /** Delegation tools (spawn_agent …) of the multi-agent system; absent when it is off. */
  delegation?: DelegationHost;
  /** Saves a file's current state right before a write tool changes it, for "Undo". */
  recordWrite?: (abs: string, content: string | Uint8Array) => Promise<void>;
  /** Search service from the settings; absent: the web tools are unavailable. */
  web?: { search: SearchConfig; fetchOptions?: FetchOptions };
  /** Background commands of the running task. */
  background?: BackgroundCommands;
  /** Prints HTML to PDF (needs the app; absent in tests and tools run elsewhere). */
  renderPdf?: (html: string) => Promise<Uint8Array>;
  /** Commands the user always allows in this project, and how to add one. */
  allowedCommands?: readonly string[];
  rememberCommand?: (command: string) => void;
  /** Skills the agent may load itself. */
  skills?: { load(name: string): LoadedSkill | undefined };
  /** The agent's browser (absent in delegated agents). */
  browser?: BrowserControl;
  /** Keeps a note for later conversations. */
  addMemory?: (note: string, project?: string) => void;
  /** Copies the project before a command so its changes can be undone; null when too large. */
  watchFiles?: () => Promise<(() => Promise<void>) | null>;
  /** Screenshot understanding with the session's own provider (absent: vision unavailable). */
  vision?: VisionFn;
}

/** The multi-agent system's tools for one session. Implemented by the orchestrator. */
export interface DelegationHost {
  /** Tool definitions offered to the model (in addition to the built-in tools). */
  specs: ToolSpec[];
  /** Extra system-prompt guidance for these tools. */
  guidance?: string;
  handles(name: string): boolean;
  call(name: string, input: unknown, signal: AbortSignal): Promise<{ content: string; isError: boolean }>;
}

export interface ToolOutcome {
  content: string;
  isError: boolean;
  status: "ok" | "error" | "denied";
  /** How the permission policy settled the call (absent when it failed before reaching the policy). */
  permission?: PermissionRecord;
}

/** Every built-in tool KingAgent offers. New tool families register here. */
export const BUILTIN_TOOLS = new ToolRegistry([...WORKSPACE_TOOLS, ...FILE_TOOLS, ...DATA_TOOLS, ...WEB_TOOLS, ...DOCUMENT_TOOLS, ...NOTE_TOOLS, ...COMPUTER_TOOLS]);

/** Tools offered to the model. Plan mode is read-only: no edits, inspection commands only. */
export function toolSpecsFor(mode: SessionMode, mcpTools: AgentMcpTool[], extra: ToolSpec[] = [], allowed?: readonly string[]): ToolSpec[] {
  const specs = BUILTIN_TOOLS.specsFor(mode === "plan");
  for (const t of mcpTools) {
    specs.push({
      name: t.qualifiedName,
      description: `[${t.serverName}] ${t.description}`.slice(0, 4000),
      inputSchema: t.inputSchema,
      deferrable: true,
    });
  }
  specs.push(...extra);
  if (allowed) {
    const ok = new Set(allowed);
    return specs.filter((s) => ok.has(s.name));
  }
  return specs;
}

export function truncate(text: string, limit = RESULT_LIMIT): string {
  if (text.length <= limit) return text;
  const head = text.slice(0, Math.floor(limit * 0.7));
  const tail = text.slice(-Math.floor(limit * 0.25));
  return `${head}\n\n… [${text.length - head.length - tail.length} characters omitted] …\n\n${tail}`;
}

function record(ctx: ToolContext, dec: PolicyDecision, approved?: boolean): PermissionRecord {
  return { mode: ctx.mode, action: dec.action, risk: dec.risk, rule: dec.rule, reason: tm(dec.reasonKey, dec.reasonVars), approved };
}

/**
 * Every agent operation passes through here: the policy decides, and only "ask" reaches
 * the user. Nothing runs before this returns ok.
 */
async function gate(op: Operation, req: Omit<ApprovalRequest, "id">, ctx: ToolContext): Promise<GateResult> {
  const dec = decide(op, ctx.mode, ctx.permissions);
  if (dec.action === "allow") return { ok: true, approved: null, permission: record(ctx, dec) };
  if (dec.action === "deny") return { ok: false, reason: dec.reason, approved: null, permission: record(ctx, dec) };
  // Never for high-risk commands, nor for one carrying a secret, which would be saved in plain text.
  const remember =
    op.kind === "command" && ctx.rememberCommand && ctx.mode !== "plan" && !dec.rule.startsWith("command:high") && redactSecrets(op.command) === op.command
      ? () => ctx.rememberCommand!(op.command.trim())
      : undefined;
  const res = await ctx.approvals.request(
    {
      ...req,
      command: req.command === undefined ? undefined : redactSecrets(req.command),
      args: req.args === undefined ? undefined : redactArgs(req.args),
      reason: tm(dec.reasonKey, dec.reasonVars),
      risk: dec.risk,
      mode: ctx.mode,
      sessionId: ctx.sessionId,
      ...(ctx.agent ? { agent: ctx.agent } : {}),
    },
    ctx.signal,
    remember,
  );
  if (res.approved) return { ok: true, approved: true, permission: record(ctx, dec, true) };
  const note = res.feedback ? ` User feedback: ${res.feedback}` : "";
  return { ok: false, reason: `The user declined this action.${note}`, approved: false, permission: record(ctx, dec, false) };
}

/** A read operation needs no dialog content beyond its title; it only asks when settings or a credential file require it. */
function gateRead(op: Operation, title: string, ctx: ToolContext, target?: string): Promise<GateResult> {
  return gate(op, { kind: "read", title, detail: target ? tm("main.approval.readPath", { path: target }) : title, tool: op.kind === "read" || op.kind === "git-read" ? op.tool : undefined }, ctx);
}

async function proposeWrite(
  ctx: ToolContext,
  abs: string,
  before: string | null,
  after: string,
  title: string,
): Promise<GateResult & { relPath: string }> {
  const relPath = toWorkspaceRelative(ctx.root, abs);
  const diff = createTwoFilesPatch(
    before === null ? "/dev/null" : `a/${relPath}`,
    `b/${relPath}`,
    before ?? "",
    after,
    "",
    "",
    { context: 3 },
  );
  const g = await gate(
    { kind: "write", tool: title, path: relPath },
    { kind: "write", title, detail: tm(before === null ? "main.approval.createPath" : "main.approval.modifyPath", { path: relPath }), diff },
    ctx,
  );
  return { ...g, relPath };
}

export async function executeTool(call: ToolCall, ctx: ToolContext, mcpTools: AgentMcpTool[]): Promise<ToolOutcome> {
  const started = Date.now();
  const mcpTool = mcpTools.find((t) => t.qualifiedName === call.name);
  let approved: boolean | null = null;
  let permission: PermissionRecord | undefined;
  const settle = <G extends GateResult>(g: G): G => {
    approved = g.approved;
    permission = g.permission;
    return g;
  };
  const finish = (outcome: ToolOutcome): ToolOutcome => {
    ctx.log.record({
      source: mcpTool ? "mcp" : "builtin",
      server: mcpTool?.serverId,
      tool: mcpTool ? mcpTool.toolName : call.name,
      input: call.input,
      ok: outcome.status === "ok",
      approved,
      output: outcome.content,
      durationMs: Date.now() - started,
      permission: permission && { mode: permission.mode, action: permission.action, rule: permission.rule, risk: permission.risk },
    });
    return { ...outcome, content: truncate(outcome.content), permission };
  };
  const fail = (content: string) => finish({ content, isError: true, status: "error" });
  const deny = (content: string) => finish({ content, isError: true, status: "denied" });

  try {
    if (ctx.allowedTools && !ctx.allowedTools.includes(call.name)) {
      return deny(`Tool ${call.name} is not available to this agent.`);
    }
    if (ctx.delegation?.handles(call.name)) {
      const r = await ctx.delegation.call(call.name, call.input, ctx.signal);
      return finish({ content: r.content, isError: r.isError, status: r.isError ? "error" : "ok" });
    }
    if (mcpTool) {
      if (call.input !== undefined && call.input !== null && (typeof call.input !== "object" || Array.isArray(call.input))) {
        return fail(`Invalid input for ${call.name}: arguments must be a JSON object.`);
      }
      const args = (call.input ?? {}) as Record<string, unknown>;
      const g = settle(
        await gate(
          { kind: "mcp", tool: `${mcpTool.serverId}/${mcpTool.toolName}`, permission: mcpTool.permission },
          {
            kind: "mcp",
            title: tm("main.approval.mcpTool", { server: mcpTool.serverName, tool: mcpTool.toolName }),
            detail: mcpTool.description.slice(0, 600),
            tool: `${mcpTool.serverId}/${mcpTool.toolName}`,
            args,
          },
          ctx,
        ),
      );
      if (!g.ok) return deny(g.reason);
      const res = await ctx.mcp.callTool(mcpTool.serverId, mcpTool.toolName, args, ctx.signal);
      return finish({ content: res.text || "(no output)", isError: res.isError, status: res.isError ? "error" : "ok" });
    }

    const tool = BUILTIN_TOOLS.get(call.name) ?? EXTRA_TOOLS.get(call.name);
    if (!tool) return fail(`Unknown tool: ${call.name}`);
    const parsed = tool.schema.safeParse(call.input);
    if (!parsed.success) {
      return fail(`Invalid input for ${call.name}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    }
    const input = parsed.data as Record<string, unknown>;
    if (ctx.mode === "plan" && tool.planRefusal) {
      // Refused before the path is even resolved; the policy would refuse it too.
      const g = settle(await gate(tool.planRefusal(input), { kind: "write", title: call.name, detail: "" }, ctx));
      return deny(g.ok ? "Plan mode is read-only." : g.reason);
    }
    const helpers: ToolHelpers = {
      gate: async (op, req) => settle(await gate(op, req, ctx)),
      gateRead: async (op, title, target) => settle(await gateRead(op, title, ctx, target)),
      proposeWrite: async (abs, before, after, title) => settle(await proposeWrite(ctx, abs, before, after, title)),
      ok: (content) => finish({ content, isError: false, status: "ok" }),
      fail,
      deny,
      finish,
    };
    return await tool.run(input, ctx, helpers);
  } catch (err) {
    if (ctx.signal.aborted) return deny("Task was cancelled.");
    return fail((err as Error).message);
  }
}
