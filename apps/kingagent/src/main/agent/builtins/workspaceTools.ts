/**
 * The original built-in tools: workspace files, search, project summary, git read and shell.
 * Behaviour is unchanged from the switch they replaced (Gate 4O registry refactor).
 */
import { z } from "zod";
import { runShellCommand } from "../../commandRunner";
import { gitDiff, gitStatus } from "../../git";
import { tm } from "../../i18n";
import { assertWritable, resolveInWorkspace, toWorkspaceRelative } from "../../pathGuard";
import { listDir, readTextForEdit, readTextIfExists, readWorkspaceFile, searchText, summarizeProject, writeTextAtomic } from "../../workspace";
import { analyzeCommand, isSecretPath } from "../permissionPolicy";
import { classifyPsAst, sharedPowerShellAnalyzer } from "../psAst";
import { defineTool, type BuiltinTool } from "../toolRegistry";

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

const noInput = { type: "object", properties: {}, required: [] };

const listDirectory = defineTool({
  access: "read",
  schema: z.object({ path: z.string().default(".") }),
  spec: {
    name: "list_directory",
    description: "List files and folders in a workspace directory (paths are relative to the workspace root).",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Directory relative to the workspace root. Default '.'" } },
      required: [],
    },
  },
  async run(input, ctx, h) {
    const target = String(input.path ?? ".");
    resolveInWorkspace(ctx.root, target);
    const g = await h.gateRead({ kind: "read", tool: "list_directory", path: target }, tm("main.approval.listDirectory"), target);
    if (!g.ok) return h.deny(g.reason);
    const entries = await listDir(ctx.root, String(input.path ?? "."));
    return h.ok(entries.map((e) => (e.type === "dir" ? `${e.path}/` : e.path)).join("\n") || "(empty directory)");
  },
});

const readFile = defineTool({
  access: "read",
  schema: z.object({
    path: z.string(),
    offset: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).max(5000).optional(),
  }),
  spec: {
    name: "read_file",
    description: "Read a text file from the workspace. Returns numbered lines. Use offset/limit (1-based lines) for large files.",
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
  async run(input, ctx, h) {
    const target = toWorkspaceRelative(ctx.root, resolveInWorkspace(ctx.root, input.path));
    const g = await h.gateRead({ kind: "read", tool: "read_file", path: target }, tm("main.approval.readFile"), target);
    if (!g.ok) return h.deny(g.reason);
    const file = await readWorkspaceFile(ctx.root, input.path);
    if (file.binary) return h.fail(`${file.path} is a binary file (${file.size} bytes). Use inspect_file to identify it and see what KingAgent can do with it.`);
    const { text, total } = numberLines(file.content, input.offset ?? 1, input.limit ?? 2000);
    const more =
      (file.truncated ? "\n[file larger than 2 MB; content truncated]" : "") +
      (file.notUtf8 ? "\n[this file is not valid UTF-8 text; bytes that could not be decoded are shown as �. It cannot be edited.]" : "");
    return h.ok(`${file.path} (${total} lines)\n${text}${more}`);
  },
});

const searchFiles = defineTool({
  access: "read",
  schema: z.object({
    pattern: z.string().min(1),
    glob: z.string().optional(),
    max_results: z.number().int().min(1).max(1000).optional(),
  }),
  spec: {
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
  async run(input, ctx, h) {
    const g = await h.gateRead({ kind: "read", tool: "search_files" }, tm("main.approval.searchFiles"));
    if (!g.ok) return h.deny(g.reason);
    let skipped = 0;
    const { hits, truncated } = await searchText(ctx.root, input.pattern, {
      glob: input.glob,
      maxResults: input.max_results,
      // Credential files are not searched: their lines would reach the model without approval.
      skip: (rel) => isSecretPath(rel) && ++skipped > 0,
    });
    const lines = hits.map((hit) => `${hit.path}:${hit.line}: ${hit.text}`);
    if (truncated) lines.push("[more matches omitted]");
    if (skipped) lines.push(`[${skipped} credential file(s) such as .env were not searched; read_file asks before reading one]`);
    return h.ok(lines.join("\n") || "No matches.");
  },
});

const projectOverview = defineTool({
  access: "read",
  schema: z.object({}),
  spec: {
    name: "project_overview",
    description: "Summarize the workspace: file counts by extension, build manifests, README excerpt and git branch.",
    inputSchema: noInput,
  },
  async run(_input, ctx, h) {
    const g = await h.gateRead({ kind: "read", tool: "project_overview" }, tm("main.approval.projectOverview"));
    if (!g.ok) return h.deny(g.reason);
    return h.ok(JSON.stringify(await summarizeProject(ctx.root), null, 2));
  },
});

const gitStatusTool = defineTool({
  access: "read",
  schema: z.object({}),
  spec: { name: "git_status", description: "Show the git branch and changed files of the workspace.", inputSchema: noInput },
  async run(_input, ctx, h) {
    const g = await h.gateRead({ kind: "git-read", tool: "git_status" }, tm("main.approval.gitStatus"));
    if (!g.ok) return h.deny(g.reason);
    return h.ok(JSON.stringify(await gitStatus(ctx.root), null, 2));
  },
});

const gitDiffTool = defineTool({
  access: "read",
  schema: z.object({ path: z.string().optional() }),
  spec: {
    name: "git_diff",
    description: "Show the unified diff of the working tree against HEAD, optionally for one path.",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: [] },
  },
  async run(input, ctx, h) {
    const g = await h.gateRead({ kind: "git-read", tool: "git_diff" }, tm("main.approval.gitDiff"));
    if (!g.ok) return h.deny(g.reason);
    return h.ok((await gitDiff(ctx.root, input.path)) || "No changes.");
  },
});

const writeFile = defineTool({
  access: "write",
  schema: z.object({ path: z.string().min(1), content: z.string() }),
  spec: {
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
  planRefusal: (input) => ({ kind: "write", tool: "write_file", path: input.path }),
  async run(input, ctx, h) {
    const abs = resolveInWorkspace(ctx.root, input.path);
    assertWritable(ctx.root, abs);
    const before = await readTextForEdit(abs, input.path);
    const after = input.content;
    if (before === after) return h.ok("File already has this content; nothing written.");
    const g = await h.proposeWrite(abs, before, after, tm(before === null ? "main.approval.createFile" : "main.approval.overwriteFile"));
    if (!g.ok) return h.deny(g.reason);
    if (await changedSince(abs, before)) return h.fail(CHANGED_DURING_APPROVAL);
    await ctx.recordWrite?.(abs, after);
    await writeTextAtomic(abs, after);
    return h.ok(`${before === null ? "Created" : "Wrote"} ${g.relPath} (${Buffer.byteLength(after)} bytes).`);
  },
});

const editFile = defineTool({
  access: "write",
  schema: z.object({
    path: z.string().min(1),
    old_string: z.string().min(1),
    new_string: z.string(),
    replace_all: z.boolean().optional(),
  }),
  spec: {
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
  planRefusal: (input) => ({ kind: "write", tool: "edit_file", path: input.path }),
  async run(input, ctx, h) {
    const abs = resolveInWorkspace(ctx.root, input.path);
    assertWritable(ctx.root, abs);
    const before = await readTextForEdit(abs, input.path);
    if (before === null) return h.fail(`${input.path} does not exist. Use write_file to create it.`);
    const edit = applyEdit(before, input.old_string, input.new_string, input.replace_all === true);
    if (!edit.ok) return h.fail(edit.error);
    const g = await h.proposeWrite(abs, before, edit.content, tm("main.approval.editFile"));
    if (!g.ok) return h.deny(g.reason);
    if (await changedSince(abs, before)) return h.fail(CHANGED_DURING_APPROVAL);
    await ctx.recordWrite?.(abs, edit.content);
    await writeTextAtomic(abs, edit.content);
    return h.ok(`Edited ${g.relPath} (${edit.count} replacement(s)).`);
  },
});

const commandInput = {
  background: { type: "boolean", description: "Keep running while you go on (a server or watcher); returns an id for command_output." },
  type: "object",
  properties: {
    command: { type: "string" },
    timeout_ms: { type: "integer", description: "Default 120000, max 600000." },
    reason: { type: "string", description: "One sentence: why this command is needed." },
  },
  required: ["command"],
};

const runCommand = defineTool({
  access: "write",
  schema: z.object({
    command: z.string().min(1),
    timeout_ms: z.number().int().min(1000).max(600_000).optional(),
  background: z.boolean().optional(),
    reason: z.string().optional(),
  }),
  spec: {
    name: "run_command",
    description:
      "Run one PowerShell command (Windows) or sh command in the workspace root, e.g. tests, builds or linters. Commands need the user's approval unless the permission mode recognises them as read-only. Never use it to publish, upload or deploy.",
    inputSchema: commandInput,
    validatedLocally: true,
  },
  /** run_command as offered in plan mode: read-only inspection only (the policy enforces it). */
  planSpec: {
    name: "run_command",
    description:
      "Plan mode: run one read-only inspection command in the workspace root (listing, reading or searching files, git status/diff/log, --version). Anything that changes files or state is refused. The user approves each command.",
    inputSchema: commandInput,
    validatedLocally: true,
  },
  async run(input, ctx, h) {
    const command = input.command;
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
    const g = await h.gate(
      { kind: "command", command, isInsideWorkspace, ...(astClass ? { astClass } : {}), ...(ctx.allowedCommands?.includes(command.trim()) ? { userAllowed: true } : {}) },
      {
        kind: "command",
        title: tm("main.approval.runCommand"),
        detail: input.reason ?? tm("main.approval.runCommandDetail"),
        command,
        cwd: ctx.root,
      },
    );
    if (!g.ok) return h.deny(g.reason);
    if (input.background) {
      if (!ctx.background) return h.fail("Background commands are not available here.");
      const id = ctx.background.start(command, ctx.root);
      return h.ok(`Started in the background as ${id}. Read its output with command_output (wait_for can wait until it is ready). It is stopped when this task ends.`);
    }
    const changesFiles = analyzeCommand(command).cls !== "read-only";
    const done = changesFiles ? await ctx.watchFiles?.() : undefined;
    const res = await runShellCommand(command, ctx.root, { timeoutMs: input.timeout_ms, signal: ctx.signal });
    await done?.();
    const header = res.cancelled ? "Command cancelled." : res.timedOut ? "Command timed out and was stopped." : `Exit code: ${res.exitCode}`;
    const body = res.output.trim() || "(no output)";
    const failed = res.cancelled || res.timedOut || res.exitCode !== 0;
    return h.finish({
      content: `${header}${res.truncated ? " (output truncated)" : ""}\n${body}`,
      isError: failed,
      status: failed ? "error" : "ok",
    });
  },
});

const commandOutput = defineTool({
  access: "read",
  schema: z.object({ id: z.string().min(1), stop: z.boolean().optional(), wait_ms: z.number().int().min(0).max(60_000).optional(), wait_for: z.string().max(200).optional() }),
  spec: {
    name: "command_output",
    description: "New output of a command started with run_command background:true, and whether it still runs. wait_for waits (up to wait_ms) until that text appears or the command ends. stop:true ends it.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, stop: { type: "boolean" }, wait_ms: { type: "integer", description: "At most 60000." }, wait_for: { type: "string" } },
      required: ["id"],
    },
  },
  async run(input, ctx, h) {
    // Only what an approved run_command of this task started, so no new approval is needed.
    if (!ctx.background) return h.fail("Background commands are not available here.");
    if (input.stop) ctx.background.stop(input.id);
    const r = await ctx.background.read(input.id, { waitMs: input.stop ? 5_000 : input.wait_ms, waitFor: input.wait_for });
    const state = r.running ? "Still running." : input.stop ? "Stopped." : `Ended with exit code ${r.exitCode}.`;
    return h.ok(`${state}${r.cut ? " (only the newest output is kept)" : ""}\n${r.output.trim() || "(no new output)"}`);
  },
});

/** In the order they are offered: read tools, then write tools. */
export const WORKSPACE_TOOLS: BuiltinTool[] = [
  listDirectory,
  readFile,
  searchFiles,
  projectOverview,
  gitStatusTool,
  gitDiffTool,
  commandOutput,
  writeFile,
  editFile,
  runCommand,
];
