import { createTwoFilesPatch } from "diff";
import { z } from "zod";
import type { ApprovalRequest, PermissionMode, SessionMode, ToolPermissions } from "../../shared/types";
import type { ApprovalBroker } from "../approvals";
import { runShellCommand } from "../commandRunner";
import { gitDiff, gitStatus } from "../git";
import type { AgentMcpTool, McpManager } from "../mcp/manager";
import { assertWritable, resolveInWorkspace, toWorkspaceRelative } from "../pathGuard";
import type { ToolLog } from "../toolLog";
import { listDir, readTextIfExists, readTextForEdit, readWorkspaceFile, searchText, summarizeProject, writeTextAtomic } from "../workspace";
import type { ToolCall, ToolSpec } from "./providers/types";
import { tm } from "../i18n";

export const RESULT_LIMIT = 30_000;

export interface ToolContext {
  root: string;
  mode: SessionMode;
  permissions: ToolPermissions;
  approvals: ApprovalBroker;
  log: ToolLog;
  mcp: McpManager;
  signal: AbortSignal;
}

export interface ToolOutcome {
  content: string;
  isError: boolean;
  status: "ok" | "error" | "denied";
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
      "Create or overwrite a text file in the workspace with the full new content. The user reviews a diff and must approve it.",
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
      "Replace an exact string in a workspace file. old_string must match exactly once unless replace_all is true. Read the file first. The user reviews a diff and must approve it.",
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
      "Run one PowerShell command (Windows) or sh command in the workspace root, e.g. tests, builds or linters. The user must approve each command. Never use it to publish, upload or deploy.",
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

/** Tools offered to the model. Plan mode is read-only: no edits, no commands. */
export function toolSpecsFor(mode: SessionMode, mcpTools: AgentMcpTool[]): ToolSpec[] {
  const specs = [...READ_TOOLS];
  if (mode === "build") specs.push(...WRITE_TOOLS);
  for (const t of mcpTools) {
    specs.push({
      name: t.qualifiedName,
      description: `[${t.serverName}] ${t.description}`.slice(0, 4000),
      inputSchema: t.inputSchema,
      deferrable: true,
    });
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

type GateResult = { ok: true; approved: boolean | null } | { ok: false; reason: string; approved: boolean | null };

async function gate(mode: PermissionMode, req: Omit<ApprovalRequest, "id">, ctx: ToolContext): Promise<GateResult> {
  if (mode === "allow") return { ok: true, approved: null };
  if (mode === "deny") return { ok: false, reason: "Blocked by KingAgent permission settings.", approved: null };
  const res = await ctx.approvals.request(req, ctx.signal);
  if (res.approved) return { ok: true, approved: true };
  const note = res.feedback ? ` User feedback: ${res.feedback}` : "";
  return { ok: false, reason: `The user declined this action.${note}`, approved: false };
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
    ctx.permissions.writeFiles,
    { kind: "write", title, detail: tm(before === null ? "main.approval.createPath" : "main.approval.modifyPath", { path: relPath }), diff },
    ctx,
  );
  return { ...g, relPath };
}

export async function executeTool(call: ToolCall, ctx: ToolContext, mcpTools: AgentMcpTool[]): Promise<ToolOutcome> {
  const started = Date.now();
  const mcpTool = mcpTools.find((t) => t.qualifiedName === call.name);
  let approved: boolean | null = null;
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
    });
    return { ...outcome, content: truncate(outcome.content) };
  };
  const fail = (content: string) => finish({ content, isError: true, status: "error" });
  const deny = (content: string) => finish({ content, isError: true, status: "denied" });

  try {
    if (mcpTool) {
      if (ctx.mode === "plan" && mcpTool.permission !== "allow") {
        return deny("Plan mode is read-only: MCP tools that need approval are not available until the plan is approved.");
      }
      const args = call.input && typeof call.input === "object" ? (call.input as Record<string, unknown>) : {};
      const g = await gate(
        mcpTool.permission,
        {
          kind: "mcp",
          title: tm("main.approval.mcpTool", { server: mcpTool.serverName, tool: mcpTool.toolName }),
          detail: mcpTool.description.slice(0, 600),
          tool: `${mcpTool.serverId}/${mcpTool.toolName}`,
          args,
        },
        ctx,
      );
      approved = g.approved;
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
    if (ctx.mode === "plan" && WRITE_TOOLS.some((t) => t.name === name)) {
      return deny("Plan mode is read-only. Finish the plan; the user approves it before implementation.");
    }

    switch (name) {
      case "list_directory": {
        const entries = await listDir(ctx.root, String(input.path ?? "."));
        return finish({
          content: entries.map((e) => (e.type === "dir" ? `${e.path}/` : e.path)).join("\n") || "(empty directory)",
          isError: false,
          status: "ok",
        });
      }
      case "read_file": {
        const file = await readWorkspaceFile(ctx.root, String(input.path));
        if (file.binary) return fail(`${file.path} is a binary file (${file.size} bytes).`);
        const { text, total } = numberLines(file.content, (input.offset as number) ?? 1, (input.limit as number) ?? 2000);
        const more =
          (file.truncated ? "\n[file larger than 2 MB; content truncated]" : "") +
          (file.notUtf8 ? "\n[this file is not valid UTF-8 text; bytes that could not be decoded are shown as �. It cannot be edited.]" : "");
        return finish({ content: `${file.path} (${total} lines)\n${text}${more}`, isError: false, status: "ok" });
      }
      case "search_files": {
        const { hits, truncated } = await searchText(ctx.root, String(input.pattern), {
          glob: input.glob as string | undefined,
          maxResults: input.max_results as number | undefined,
        });
        const lines = hits.map((h) => `${h.path}:${h.line}: ${h.text}`);
        if (truncated) lines.push("[more matches omitted]");
        return finish({ content: lines.join("\n") || "No matches.", isError: false, status: "ok" });
      }
      case "project_overview":
        return finish({ content: JSON.stringify(await summarizeProject(ctx.root), null, 2), isError: false, status: "ok" });
      case "git_status":
        return finish({ content: JSON.stringify(await gitStatus(ctx.root), null, 2), isError: false, status: "ok" });
      case "git_diff":
        return finish({
          content: (await gitDiff(ctx.root, input.path as string | undefined)) || "No changes.",
          isError: false,
          status: "ok",
        });
      case "write_file": {
        const abs = resolveInWorkspace(ctx.root, String(input.path));
        assertWritable(ctx.root, abs);
        const before = await readTextForEdit(abs, String(input.path));
        const after = String(input.content);
        if (before === after) return finish({ content: "File already has this content; nothing written.", isError: false, status: "ok" });
        const g = await proposeWrite(ctx, abs, before, after, tm(before === null ? "main.approval.createFile" : "main.approval.overwriteFile"));
        approved = g.approved;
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
        approved = g.approved;
        if (!g.ok) return deny(g.reason);
        if (await changedSince(abs, before)) return fail(CHANGED_DURING_APPROVAL);
        await writeTextAtomic(abs, edit.content);
        return finish({ content: `Edited ${g.relPath} (${edit.count} replacement(s)).`, isError: false, status: "ok" });
      }
      case "run_command": {
        const command = String(input.command);
        const g = await gate(
          ctx.permissions.runCommands,
          {
            kind: "command",
            title: tm("main.approval.runCommand"),
            detail: (input.reason as string | undefined) ?? tm("main.approval.runCommandDetail"),
            command,
            cwd: ctx.root,
          },
          ctx,
        );
        approved = g.approved;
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
