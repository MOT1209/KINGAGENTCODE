// Background commands: they run while the task works (a dev server to test against) and never outlive it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentManager, type TurnGate } from "../src/main/agent/manager";
import { ApprovalBroker } from "../src/main/approvals";
import { BackgroundCommands, MAX_BACKGROUND } from "../src/main/backgroundCommands";
import { McpManager } from "../src/main/mcp/manager";
import { SessionStore } from "../src/main/sessions";
import { defaultSettings } from "../src/main/settings";
import { ToolLog } from "../src/main/toolLog";
import { resolveLaunch } from "../src/rea/main/reaLauncher";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-bg-"));
  // Writes a tick every 50 ms; the file shows whether it is still alive.
  fs.writeFileSync(path.join(dir, "tick.js"), 'const fs=require("fs");console.log("ready");setInterval(()=>{fs.appendFileSync("ticks","x");console.log("tick")},50);');
  fs.writeFileSync(path.join(dir, "quick.js"), 'console.log("مرحبا");process.exit(3);');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const size = () => (fs.existsSync(path.join(dir, "ticks")) ? fs.statSync(path.join(dir, "ticks")).size : 0);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function stopped(): Promise<boolean> {
  await wait(600);
  const before = size();
  await wait(400);
  return size() === before;
}

describe("BackgroundCommands", () => {
  it("returns new output only, waits for a text, and reports the exit", async () => {
    const bg = new BackgroundCommands(new AbortController().signal);
    const id = bg.start("node quick.js", dir);
    const first = await bg.read(id, { waitMs: 10_000 });
    // Windows PowerShell -Command reports any failure as 1, as run_command does too.
    expect(first).toMatchObject({ running: false, exitCode: process.platform === "win32" ? 1 : 3 });
    expect(first.output).toContain("مرحبا");
    expect((await bg.read(id)).output).toBe("");
  });

  it("waits until the server says it is ready, then stops it with its children", async () => {
    const bg = new BackgroundCommands(new AbortController().signal);
    const id = bg.start("node tick.js", dir);
    const r = await bg.read(id, { waitMs: 15_000, waitFor: "ready" });
    expect(r).toMatchObject({ running: true });
    expect(r.output).toContain("ready");
    bg.stop(id);
    expect(await stopped()).toBe(true);
    expect((await bg.read(id, { waitMs: 5_000 })).running).toBe(false);
  });

  it("limits how many run at once and refuses unknown ids", async () => {
    const bg = new BackgroundCommands(new AbortController().signal);
    for (let i = 0; i < MAX_BACKGROUND; i++) bg.start("node tick.js", dir);
    expect(() => bg.start("node tick.js", dir)).toThrow(/At most/);
    await expect(bg.read("bg99")).rejects.toThrow(/No background command/);
    expect(bg.stopAll()).toBe(MAX_BACKGROUND);
    expect(await stopped()).toBe(true);
  });

  it("stops everything when the task is cancelled", async () => {
    const abort = new AbortController();
    const bg = new BackgroundCommands(abort.signal);
    await bg.read(bg.start("node tick.js", dir), { waitMs: 15_000, waitFor: "ready" });
    abort.abort();
    expect(await stopped()).toBe(true);
    expect(() => bg.start("node tick.js", dir)).toThrow(/cancelled/);
  });
});

describe("in a task", () => {
  it("starts, reads and ends with the task", async () => {
    const calls = [
      { name: "run_command", input: { command: "node tick.js", background: true } },
      { name: "command_output", input: { id: "bg1", wait_ms: 15_000, wait_for: "ready" } },
    ];
    const settings = defaultSettings();
    settings.activeProviderId = "ollama";
    settings.permissions.runCommands = "allow";
    const gate = (async () => {
      const c = calls.shift();
      return { stop: c ? "tool_use" : "end", toolCalls: c ? [{ id: `c${calls.length}`, ...c }] : [] };
    }) as unknown as TurnGate;
    const agent = new AgentManager({
      sessions: new SessionStore(path.join(dir, "sessions")),
      approvals: new ApprovalBroker(() => {}),
      log: new ToolLog(path.join(dir, "logs")),
      mcp: new McpManager(() => {}, "test", resolveLaunch),
      getSettings: () => settings,
      getSecret: () => undefined,
      emit: () => {},
      turnGate: gate,
    });
    const s = agent.create(dir, "manual");
    await agent.send(s.id, "start the server");
    const { transcript } = agent.load(s.id);
    const tools = transcript.flatMap((t) => (t.kind === "tool" ? [t] : []));
    expect(tools.map((t) => t.status)).toEqual(["ok", "ok"]);
    expect(tools[0]!.output).toContain("bg1");
    expect(tools[1]!.output).toContain("ready");
    expect(transcript.some((t) => t.kind === "notice" && /background/i.test(t.text))).toBe(true);
    expect(await stopped()).toBe(true);
  });
});
