import { createTwoFilesPatch } from "diff";
import { classifyPsAst, sharedPowerShellAnalyzer } from "./psAst";
import { z } from "zod";
import type { ApprovalRequest, PermissionRecord, SessionMode, ToolPermissions } from "../../shared/types";
import type { ApprovalBroker } from "../approvals";
import { runShellCommand } from "../commandRunner";
import { gitDiff, gitStatus } from "../git";
import type { AgentMcpTool, McpManager } from "../mcp/manager";
import { assertWritable, resolveInWorkspace, toWorkspaceRelative } from "../pathGuard";
import type { ToolLog } from "../toolLog";
import { listDir, readTextIfExists, readTextForEdit, readWorkspaceFile, searchText, summarizeProject, writeTextAtomic } from "../workspace";
import type { ToolCall, ToolSpec } from "./providers/types";
import { tm } from "../i18n";
import { decide, isSecretPath, redactArgs, redactSecrets, type Operation, type PolicyDecision } from "./permissionPolicy";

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

const schemas = {
  list_directory: z.object({ path: z.string().default(".") }),
  read_file: z.object({
    path: z.string(),
    offset: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).max(5000).optional(),
  }),
  search_files: z.object({
    pattern: z.string().min(1),
    glob: z.string().optional(),
    max_results: z.number().int().min(1).max(1000).optional(),
  }),
  project_overview: z.object({}),
  git_status: z.object({}),
  git_diff: z.object({ path: z.string().optional() }),
  write_file: z.object({ path: z.string().min(1), content: z.string() }),
  edit_file: z.object({
    path: z.string().min(1),
    old_string: z.string().min(1),
    new_string: z.string(),
    replace_all: z.boolean().optional(),
  }),
  run_command: z.object({
    command: z.string().min(1),
    timeout_ms: z.number().int().min(1000).max(600_000).optional(),
    reason: z.string().optional(),
  }),
};

type BuiltinName = keyof typeof schemas;

const READ_TOOLS: ToolSpec[] = [
  {
    name: "list_directory",
    description: "List files and folders in a workspace directory (paths are relative to the workspace root).",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Directory relative to the workspace root. Default '.'" } },
      required: [],
    },
  },
  {
    name: "read_file",
    description:
      "Read a text file from the workspace. Returns numbered lines. Use offset/limit (1-based lines) for large files.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        offset: { type: "integer", description: "First line to return (1-based)." },
        limit: { type: "integer", description: "Maximum lines to return (default 2000)." },
      },
      required: ["path"],
    },
  },
  {
    name: "search_files",
    description:
      "Search file contents in the workspace with a JavaScript regular expression (case-insensitive). Optionally filter paths with a glob such as 'src/**/*.ts' or '*.py'.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string" },
        glob: { type: "string" },
        max_results: { type: "integer" },
      },
      required: ["pattern"],
    },
  },
  {
    name: "project_overview",
    description: "Summarize the workspace: file counts by extension, build manifests, README excerpt and git branch.",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "git_status",
    description: "Show the git branch and changed files of the workspace.",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "git_diff",
    description: "Show the unified diff of the working tree against HEAD, optionally for one path.",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: [] },
  },
];

const WRITE_TOOLS: ToolSpec[] = [
  {
    name: "write_file",
    description:
      "Create or overwrite a text file in the workspace with the full new content. Depending on the session's permission mode the user reviews a diff and approves it first.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"],
    },
    validatedLocally: true,
  },
  {
    name: "edit_file",
    description:
      "Replace an exact string in a workspace file. old_string must match exactly once unless replace_all is true. Read the file first. Depending on the session's permission mode the user reviews a diff and approves it first.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        old_string: { type: "string" },
        new_string: { type: "string" },
        replace_all: { type: "boolean" },
      },
      required: ["path", "old_string", "new_string"],
    },
    validatedLocally: true,
  },
  {
    name: "run_command",
    description:
      "Run one PowerShell command (Windows) or sh command in the workspace root, e.g. tests, builds or linters. Commands need the user's approval unless the permission mode recognises them as read-only. Never use it to publish, upload or deploy.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string" },
        timeout_ms: { type: "integer", description: "Default 120000, max 600000." },
        reason: { type: "string", description: "One sentence: why this command is needed." },
      },
      required: ["command"],
    },
    validatedLocally: true,
  },
];

/** run_command as offered in plan mode: read-only inspection only. */
const PLAN_COMMAND: ToolSpec = {
  name: "run_command",
  description:
    "Plan mode: run one read-only inspection command in the workspace root (listing, reading or searching files, git status/diff/log, --version). Anything that changes files or state is refused. The user approves each command.",
  inputSchema: {
    type: "object",
    properties: {
      command: { type: "string" },
      timeout_ms: { type: "integer", description: "Default 120000, max 600000." },
      reason: { type: "string", description: "One sentence: why this command is needed." },
    },
    required: ["command"],
  },
  validatedLocally: true,
};

/** Tools offered to the model. Plan mode is read-only: no edits, inspection commands only. */
export function toolSpecsFor(mode: SessionMode, mcpTools: AgentMcpTool[], extra: ToolSpec[] = [], allowed?: readonly string[]): ToolSpec[] {
  const specs = [...READ_TOOLS];
  if (mode === "plan") specs.push(PLAN_COMMAND);
  else specs.push(...WRITE_TOOLS);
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

export function numberLines(text: string, offset = 1, limit = 2000): { text: string; total: number } {
  const lines = text.split(/\r?\n/);
  const slice = lines.slice(offset - 1, offset - 1 + limit);
  const width = String(offset + slice.length).length;
  return {
    text: slice.map((l, i) => `${String(offset + i).padStart(width)}| ${l}`).join("\n"),
    total: lines.length,
  };
}

/** Apply an exact-string edit, tolerating CRLF files when the model sent LF. */
export function applyEdit(
  original: string,
  oldString: string,
  newString: string,
  replaceAll: boolean,
): { ok: true; content: string; count: number } | { ok: false; error: string } {
  let oldS = oldString;
  let newS = newString;
  if (!original.includes(oldS) && original.includes("\r\n") && !oldS.includes("\r\n")) {
    oldS = oldS.replace(/\n/g, "\r\n");
    newS = newS.replace(/\r?\n/g, "\r\n");
  }
  const count = original.split(oldS).length - 1;
  if (count === 0) return { ok: false, error: "old_string was not found in the file. Read the file and copy the text exactly." };
  if (count > 1 && !replaceAll) {
    return { ok: false, error: `old_string occurs ${count} times. Add surrounding context to make it unique, or set replace_all.` };
  }
  const content = replaceAll ? original.split(oldS).join(newS) : original.replace(oldS, () => newS);
  return { ok: true, content, count: replaceAll ? count : 1 };
}

/** Message when a file changed while its diff waited for approval; nothing is written then. */
export const CHANGED_DURING_APPROVAL =
  "The file changed on disk while this change waited for approval, so it was not written (that would discard the newer content). Read the file again and redo the change.";

/** True when the file no longer has the content the approved diff was made from. */
async function changedSince(abs: string, before: string | null): Promise<boolean> {
  return (await readTextIfExists(abs)) !== before;
}

type GateResult = ({ ok: true } | { ok: false; reason: string }) & { approved: boolean | null; permission: PermissionRecord };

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
  );
  if (res.approved) return { ok: true, approved: true, permission: record(ctx, dec, true) };
  const note = res.feedback ? ` User feedback: ${res.feedback}` : "";
  return { ok: false, reason: `The user declined this action.${note}`, approved: false, permission: record(ctx, dec, false) };
}

/** A read operation needs no dialog content beyond its title; it only asks when settings or a credential file require it. */
async function gateRead(op: Operation, title: string, ctx: ToolContext, target?: string): Promise<GateResult> {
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
  const settle = (g: GateResult) => {
    approved = g.approved;
    permission = g.permission;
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
      const g = await gate(
        { kind: "mcp", tool: `${mcpTool.serverId}/${mcpTool.toolName}`, permission: mcpTool.permission },
        {
          kind: "mcp",
          title: tm("main.approval.mcpTool", { server: mcpTool.serverName, tool: mcpTool.toolName }),
          detail: mcpTool.description.slice(0, 600),
          tool: `${mcpTool.serverId}/${mcpTool.toolName}`,
          args,
        },
        ctx,
      );
      settle(g);
      if (!g.ok) return deny(g.reason);
      const res = await ctx.mcp.callTool(mcpTool.serverId, mcpTool.toolName, args, ctx.signal);
      return finish({ content: res.text || "(no output)", isError: res.isError, status: res.isError ? "error" : "ok" });
    }

    if (!(call.name in schemas)) return fail(`Unknown tool: ${call.name}`);
    const name = call.name as BuiltinName;
    const parsed = schemas[name].safeParse(call.input);
    if (!parsed.success) {
      return fail(`Invalid input for ${name}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    }
    const input = parsed.data as Record<string, unknown>;
    if (ctx.mode === "plan" && (name === "write_file" || name === "edit_file")) {
      // Refused before the path is even resolved; the policy would refuse it too.
      const g = await gate({ kind: "write", tool: name, path: String(input.path) }, { kind: "write", title: name, detail: "" }, ctx);
      settle(g);
      return deny(g.ok ? "Plan mode is read-only." : g.reason);
    }

    switch (name) {
      case "list_directory": {
        const target = String(input.path ?? ".");
        resolveInWorkspace(ctx.root, target);
        const g = await gateRead({ kind: "read", tool: name, path: target }, tm("main.approval.listDirectory"), ctx, target);
        settle(g);
        if (!g.ok) return deny(g.reason);
        const entries = await listDir(ctx.root, String(input.path ?? "."));
        return finish({
          content: entries.map((e) => (e.type === "dir" ? `${e.path}/` : e.path)).join("\n") || "(empty directory)",
          isError: false,
          status: "ok",
        });
      }
      case "read_file": {
        const target = toWorkspaceRelative(ctx.root, resolveInWorkspace(ctx.root, String(input.path)));
        const g = await gateRead({ kind: "read", tool: name, path: target }, tm("main.approval.readFile"), ctx, target);
        settle(g);
        if (!g.ok) return deny(g.reason);
        const file = await readWorkspaceFile(ctx.root, String(input.path));
        if (file.binary) return fail(`${file.path} is a binary file (${file.size} bytes).`);
        const { text, total } = numberLines(file.content, (input.offset as number) ?? 1, (input.limit as number) ?? 2000);
        const more =
          (file.truncated ? "\n[file larger than 2 MB; content truncated]" : "") +
          (file.notUtf8 ? "\n[this file is not valid UTF-8 text; bytes that could not be decoded are shown as �. It cannot be edited.]" : "");
        return finish({ content: `${file.path} (${total} lines)\n${text}${more}`, isError: false, status: "ok" });
      }
      case "search_files": {
        const g = await gateRead({ kind: "read", tool: name }, tm("main.approval.searchFiles"), ctx);
        settle(g);
        if (!g.ok) return deny(g.reason);
        let skipped = 0;
        const { hits, truncated } = await searchText(ctx.root, String(input.pattern), {
          glob: input.glob as string | undefined,
          maxResults: input.max_results as number | undefined,
          // Credential files are not searched: their lines would reach the model without approval.
          skip: (rel) => isSecretPath(rel) && ++skipped > 0,
        });
        const lines = hits.map((h) => `${h.path}:${h.line}: ${h.text}`);
        if (truncated) lines.push("[more matches omitted]");
        if (skipped) lines.push(`[${skipped} credential file(s) such as .env were not searched; read_file asks before reading one]`);
        return finish({ content: lines.join("\n") || "No matches.", isError: false, status: "ok" });
      }
      case "project_overview": {
        const g = await gateRead({ kind: "read", tool: name }, tm("main.approval.projectOverview"), ctx);
        settle(g);
        if (!g.ok) return deny(g.reason);
        return finish({ content: JSON.stringify(await summarizeProject(ctx.root), null, 2), isError: false, status: "ok" });
      }
      case "git_status":
      case "git_diff": {
        const g = await gateRead({ kind: "git-read", tool: name }, tm(name === "git_status" ? "main.approval.gitStatus" : "main.approval.gitDiff"), ctx);
        settle(g);
        if (!g.ok) return deny(g.reason);
        if (name === "git_status") return finish({ content: JSON.stringify(await gitStatus(ctx.root), null, 2), isError: false, status: "ok" });
        return finish({
          content: (await gitDiff(ctx.root, input.path as string | undefined)) || "No changes.",
          isError: false,
          status: "ok",
        });
      }
      case "write_file": {
        const abs = resolveInWorkspace(ctx.root, String(input.path));
        assertWritable(ctx.root, abs);
        const before = await readTextForEdit(abs, String(input.path));
        const after = String(input.content);
        if (before === after) return finish({ content: "File already has this content; nothing written.", isError: false, status: "ok" });
        const g = await proposeWrite(ctx, abs, before, after, tm(before === null ? "main.approval.createFile" : "main.approval.overwriteFile"));
        settle(g);
        if (!g.ok) return deny(g.reason);
        if (await changedSince(abs, before)) return fail(CHANGED_DURING_APPROVAL);
        await writeTextAtomic(abs, after);
        return finish({
          content: `${before === null ? "Created" : "Wrote"} ${g.relPath} (${Buffer.byteLength(after)} bytes).`,
          isError: false,
          status: "ok",
        });
      }
      case "edit_file": {
        const abs = resolveInWorkspace(ctx.root, String(input.path));
        assertWritable(ctx.root, abs);
        const before = await readTextForEdit(abs, String(input.path));
        if (before === null) return fail(`${input.path} does not exist. Use write_file to create it.`);
        const edit = applyEdit(before, String(input.old_string), String(input.new_string), input.replace_all === true);
        if (!edit.ok) return fail(edit.error);
        const g = await proposeWrite(ctx, abs, before, edit.content, tm("main.approval.editFile"));
        settle(g);
        if (!g.ok) return deny(g.reason);
        if (await changedSince(abs, before)) return fail(CHANGED_DURING_APPROVAL);
        await writeTextAtomic(abs, edit.content);
        return finish({ content: `Edited ${g.relPath} (${edit.count} replacement(s)).`, isError: false, status: "ok" });
      }
      case "run_command": {
        const command = String(input.command);
        const isInsideWorkspace = (arg: string) => {
          try {
            resolveInWorkspace(ctx.root, arg);
            return true;
          } catch {
            return false;
          }
        };
        // On Windows, PowerShell's own parser checks the command too (it can only make the decision stricter).
        const parsed = await sharedPowerShellAnalyzer()?.analyze(command);
        const astClass = parsed ? classifyPsAst(parsed, isInsideWorkspace) : undefined;
        const g = await gate(
          { kind: "command", command, isInsideWorkspace, ...(astClass ? { astClass } : {}) },
          {
            kind: "command",
            title: tm("main.approval.runCommand"),
            detail: (input.reason as string | undefined) ?? tm("main.approval.runCommandDetail"),
            command,
            cwd: ctx.root,
          },
          ctx,
        );
        settle(g);
        if (!g.ok) return deny(g.reason);
        const res = await runShellCommand(command, ctx.root, {
          timeoutMs: input.timeout_ms as number | undefined,
          signal: ctx.signal,
        });
        const header = res.cancelled
          ? "Command cancelled."
          : res.timedOut
            ? "Command timed out and was stopped."
            : `Exit code: ${res.exitCode}`;
        const body = res.output.trim() || "(no output)";
        const failed = res.cancelled || res.timedOut || res.exitCode !== 0;
        return finish({
          content: `${header}${res.truncated ? " (output truncated)" : ""}\n${body}`,
          isError: failed,
          status: failed ? "error" : "ok",
        });
      }
    }
  } catch (err) {
    if (ctx.signal.aborted) return deny("Task was cancelled.");
    return fail((err as Error).message);
  }
}
