// Gate 4O: built-in tool registry. The refactor must not change what the model is offered or
// how a call is gated; these tests pin that, and the registry's own invariants.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { ApprovalBroker } from "../src/main/approvals";
import { BUILTIN_TOOLS, executeTool, toolSpecsFor, type ToolContext } from "../src/main/agent/tools";
import { ToolRegistry, defineTool } from "../src/main/agent/toolRegistry";
import { READ_TOOL_NAMES, WRITE_TOOL_NAMES } from "../src/main/orchestrator/roles";
import { COMPUTER_TOOL_NAMES } from "../src/main/agent/builtins/computerTools";
import { ToolLog } from "../src/main/toolLog";
import type { McpManager } from "../src/main/mcp/manager";
import type { ApprovalRequest } from "../src/shared/types";
import type { SessionMode } from "../src/shared/modes";

const READS = ["list_directory", "read_file", "search_files", "project_overview", "git_status", "git_diff", "command_output", "inspect_file", "read_document", "list_archive", "inspect_data", "query_data", "web_search", "web_fetch", "update_tasks"];

describe("built-in tool registry", () => {
  it("offers the original tools in their original order, plus the file intelligence tools among the reads", () => {
    // The Computer Agent's tools come last in each group; computer_act (input) is not offered in Plan mode.
    expect(toolSpecsFor("manual", []).map((s) => s.name)).toEqual([...READS, "computer_observe", "write_file", "edit_file", "run_command", "export_data", "create_document", "edit_document", "remember", "computer_act"]);
    expect(toolSpecsFor("plan", []).map((s) => s.name)).toEqual([...READS, "computer_observe", "run_command"]);
    const planCmd = toolSpecsFor("plan", []).find((s) => s.name === "run_command")!;
    expect(planCmd.description).toMatch(/^Plan mode: run one read-only inspection command/);
    const cmd = toolSpecsFor("auto", []).find((s) => s.name === "run_command")!;
    expect(cmd.description).toMatch(/^Run one PowerShell command/);
    for (const n of ["write_file", "edit_file", "run_command"]) expect(toolSpecsFor("auto", []).find((s) => s.name === n)!.validatedLocally).toBe(true);
  });

  it("keeps the role tool lists of the multi-agent system in step with the registry", () => {
    // Desktop control is never part of the standard roles (least privilege): only the computer role gets it.
    const standard = (n: string) => !(COMPUTER_TOOL_NAMES as readonly string[]).includes(n);
    expect(BUILTIN_TOOLS.names("read").filter(standard)).toEqual([...READ_TOOL_NAMES]);
    expect(BUILTIN_TOOLS.names("write").filter(standard)).toEqual([...WRITE_TOOL_NAMES]);
    expect([...BUILTIN_TOOLS.names("read"), ...BUILTIN_TOOLS.names("write")].filter((n) => !standard(n)).sort()).toEqual([...COMPUTER_TOOL_NAMES].sort());
  });

  it("rejects a tool registered twice and a plan spec under another name", () => {
    const t = defineTool({
      access: "read",
      schema: z.object({}),
      spec: { name: "x", description: "x", inputSchema: { type: "object", properties: {} } },
      run: async (_i, _c, h) => h.ok("x"),
    });
    const r = new ToolRegistry([t]);
    expect(() => r.register(t)).toThrow(/registered twice/);
    const bad = defineTool({
      access: "write",
      schema: z.object({}),
      spec: { name: "y", description: "y", inputSchema: { type: "object", properties: {} } },
      planSpec: { name: "z", description: "z", inputSchema: { type: "object", properties: {} } },
      run: async (_i, _c, h) => h.ok("y"),
    });
    expect(() => r.register(bad)).toThrow(/must keep its name/);
  });

  it("offers a write tool without a plan spec only outside Plan mode", () => {
    const r = new ToolRegistry([
      defineTool({ access: "write", schema: z.object({}), spec: { name: "w", description: "", inputSchema: {} }, run: async (_i, _c, h) => h.ok("") }),
      defineTool({ access: "read", schema: z.object({}), spec: { name: "r", description: "", inputSchema: {} }, run: async (_i, _c, h) => h.ok("") }),
    ]);
    expect(r.specsFor(false).map((s) => s.name)).toEqual(["r", "w"]); // reads first
    expect(r.specsFor(true).map((s) => s.name)).toEqual(["r"]);
  });
});

describe("execution through the registry", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-reg-"));
    fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\n");
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }));

  function ctx(mode: SessionMode) {
    const asked: ApprovalRequest[] = [];
    const broker: ApprovalBroker = new ApprovalBroker((req) => {
      asked.push(req);
      queueMicrotask(() => broker.respond({ id: req.id, approved: true }));
    });
    const c: ToolContext = {
      root: dir,
      mode,
      permissions: { readFiles: "allow", writeFiles: "ask", runCommands: "ask", git: "allow", mcpTools: "ask" },
      approvals: broker,
      log: new ToolLog(path.join(dir, ".logs")),
      mcp: {} as McpManager,
      signal: new AbortController().signal,
    };
    return { c, asked };
  }

  it("validates input with the tool's schema and names the bad field", async () => {
    const { c } = ctx("manual");
    const r = await executeTool({ id: "1", name: "read_file", input: { path: "a.txt", limit: 0 } }, c, []);
    expect(r.status).toBe("error");
    expect(r.content).toMatch(/^Invalid input for read_file: limit:/);
  });

  it("refuses a write in Plan mode before touching the file, and records the policy decision", async () => {
    const { c, asked } = ctx("plan");
    const r = await executeTool({ id: "1", name: "edit_file", input: { path: "a.txt", old_string: "one", new_string: "1" } }, c, []);
    expect(r.status).toBe("denied");
    expect(r.permission?.rule).toBe("write:plan");
    expect(asked).toHaveLength(0);
    expect(fs.readFileSync(path.join(dir, "a.txt"), "utf8")).toBe("one\ntwo\n");
  });

  it("records the permission of an approved write and writes the file", async () => {
    const { c, asked } = ctx("manual");
    const r = await executeTool({ id: "1", name: "edit_file", input: { path: "a.txt", old_string: "one", new_string: "1" } }, c, []);
    expect(r.status).toBe("ok");
    expect(asked).toHaveLength(1);
    expect(asked[0]!.diff).toContain("+1");
    expect(r.permission).toMatchObject({ action: "ask", approved: true });
    expect(fs.readFileSync(path.join(dir, "a.txt"), "utf8")).toBe("1\ntwo\n");
  });

  it("turns a handler exception into an error result (path outside the workspace)", async () => {
    const { c } = ctx("manual");
    const r = await executeTool({ id: "1", name: "read_file", input: { path: "../outside.txt" } }, c, []);
    expect(r.status).toBe("error");
  });

  it("reports an unknown tool", async () => {
    const { c } = ctx("manual");
    expect((await executeTool({ id: "1", name: "no_such_tool", input: {} }, c, [])).content).toBe("Unknown tool: no_such_tool");
  });
});
