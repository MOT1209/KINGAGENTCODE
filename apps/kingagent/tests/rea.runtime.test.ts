// REA runtime test: starts the real bundled REA MCP server the way KingAgent does
// (Electron's own Node via ELECTRON_RUN_AS_NODE) and executes real REA tools.
// Opt-in because the first start takes ~45 s: set KINGAGENT_REA_TEST=1.
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { McpManager } from "../src/main/mcp/manager";
import { defaultSettings } from "../src/main/settings";
import { bundledReaEntry } from "../src/rea/main/reaLauncher";
import { defaultReaServer, REA_CORE_TOOLS, REA_SERVER_ID } from "../src/rea/shared/reaConfig";

const electronExe = path.join(__dirname, "..", "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");
const enabled = process.env.KINGAGENT_REA_TEST === "1";

describe.runIf(enabled)("REA runtime (real bundled server)", () => {
  // Under Vitest, process.execPath is the system Node (too old for REA here), so the
  // launcher is pointed at Electron's binary exactly as the packaged app would be.
  const mgr = new McpManager(() => {}, "test", (cfg) => {
    if (cfg.id !== REA_SERVER_ID) return { command: cfg.command, args: cfg.args, env: cfg.env ?? {} };
    return { command: electronExe, args: [bundledReaEntry()!, "mcp"], env: { ELECTRON_RUN_AS_NODE: "1" } };
  });
  afterAll(() => mgr.closeAll());

  it("starts on Electron's runtime and exposes the core tools", async () => {
    expect(fs.existsSync(electronExe)).toBe(true);
    expect(bundledReaEntry()).toMatch(/rea-agents/);
    await mgr.reconcile({ ...defaultSettings(), mcpServers: [defaultReaServer()] }, path.join(__dirname, ".."));
    const rea = mgr.status().find((s) => s.id === REA_SERVER_ID)!;
    expect(rea.error).toBeUndefined();
    expect(rea.state).toBe("connected");
    expect(rea.tools.length).toBeGreaterThan(200);
    const names = new Set(rea.tools.map((t) => t.name));
    const missingCore = REA_CORE_TOOLS.filter((t) => !names.has(t));
    expect(missingCore).toEqual([]);
  }, 240_000);

  it("executes a REA guidance tool", async () => {
    const res = await mgr.callTool(REA_SERVER_ID, "guided_workflows", { action: "list" });
    console.log(`guided_workflows isError=${res.isError}:`, res.text.slice(0, 600));
    expect(res.isError).toBe(false);
    expect(res.text.length).toBeGreaterThan(50);
  }, 120_000);

  it("executes a REA artifact analysis on a real file", async () => {
    const schema = mgr.status().find((s) => s.id === REA_SERVER_ID)!.tools.find((t) => t.name === "inspect_artifact")!.inputSchema as {
      required?: string[];
      properties?: Record<string, unknown>;
    };
    // The argument naming the file differs between REA versions; use the schema.
    const key = (schema.required ?? []).find((k) => /path|file|target|artifact/i.test(k)) ?? "path";
    // A real Windows PE binary that ships with KingAgent itself (node-pty's ConPTY helper).
    const target = path.join(__dirname, "..", "node_modules", "@lydell", "node-pty-win32-x64", "conpty_console_list.node");
    const res = await mgr.callTool(REA_SERVER_ID, "inspect_artifact", { [key]: target });
    console.log(`inspect_artifact(${key}) isError=${res.isError}:`, res.text.slice(0, 600));
    expect(res.isError).toBe(false);
    expect(res.text.length).toBeGreaterThan(20);
  }, 180_000);

  it("accepts a Windows backslash path (KingAgent normalizes it for REA)", async () => {
    // rea-agents 7.0.0 rejects `C:\...` for most path tools; McpManager rewrites it to `C:/...`.
    const target = path.join(__dirname, "..", "node_modules", "@lydell", "node-pty-win32-x64", "conpty_console_list.node");
    const res = await mgr.callTool(REA_SERVER_ID, "inspect_binary_hardening", { path: target });
    expect(res.text).not.toMatch(/absolute local filesystem path/);
    expect(res.isError).toBe(false);
  }, 180_000);
});
