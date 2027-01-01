// The project check: a command the user chose runs after the agent's edits, and failures go back to it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentManager, MAX_CHECK_RUNS, type TurnGate } from "../src/main/agent/manager";
import { ApprovalBroker } from "../src/main/approvals";
import { McpManager } from "../src/main/mcp/manager";
import { SessionStore } from "../src/main/sessions";
import { defaultSettings, normalizeSettings } from "../src/main/settings";
import { ToolLog } from "../src/main/toolLog";
import { resolveLaunch } from "../src/rea/main/reaLauncher";
import type { ApprovalRequest, TranscriptItem } from "../src/shared/types";

type Call = { name: string; input: unknown };
let settings: ReturnType<typeof defaultSettings>, dir: string, project: string, turns: Call[][], asked: ApprovalRequest[], agent: AgentManager;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-check-"));
  project = path.join(dir, "project");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "check.js"), 'if(require("fs").readFileSync("a.txt","utf8")!=="good"){console.log("a.txt is wrong");process.exit(1)}');
  turns = [];
  asked = [];
  settings = defaultSettings();
  settings.activeProviderId = "ollama";
  settings.permissions.runCommands = "allow";
  settings.projectChecks = { [project]: "node check.js" };
  // Each model request takes the next scripted turn; none left means the model is done.
  const gate = (async () => {
    const toolCalls = (turns.shift() ?? []).map((c, i) => ({ id: `c${turns.length}-${i}`, ...c }));
    return { stop: toolCalls.length ? "tool_use" : "end", toolCalls };
  }) as unknown as TurnGate;
  const approvals: ApprovalBroker = new ApprovalBroker((r) => {
    asked.push(r);
    queueMicrotask(() => approvals.respond({ id: r.id, approved: false }));
  });
  agent = new AgentManager({
    sessions: new SessionStore(path.join(dir, "sessions")),
    approvals,
    log: new ToolLog(path.join(dir, "logs")),
    mcp: new McpManager(() => {}, "test", resolveLaunch),
    getSettings: () => settings,
    getSecret: () => undefined,
    emit: () => {},
    turnGate: gate,
  });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const write = (content: string): Call[] => [{ name: "write_file", input: { path: "a.txt", content } }];
async function task(...script: Call[][]) {
  turns = script;
  const s = agent.create(project, "acceptEdits");
  await agent.send(s.id, "go");
  const { transcript, native } = agent.load(s.id);
  const tools = transcript.filter((t): t is Extract<TranscriptItem, { kind: "tool" }> => t.kind === "tool" && t.name === "run_command");
  const warnings = transcript.filter((t) => t.kind === "notice" && t.level === "warn");
  const users = (native!.state as { messages: Array<{ role: string; content: string }> }).messages.filter((m) => m.role === "user").map((m) => m.content);
  return { checks: tools.map((t) => t.status), warnings, users };
}

describe("project check after edits", () => {
  it("sends a failure back to the model and runs again after the fix", async () => {
    const r = await task(write("bad"), [], write("good"));
    expect(r.checks).toEqual(["error", "ok"]);
    expect(r.users[1]).toMatch(/node check\.js[\s\S]*a\.txt is wrong/);
    expect(r.warnings).toEqual([]);
  });

  it("does not run when nothing was edited, or without a command for the project", async () => {
    expect((await task([{ name: "list_directory", input: {} }])).checks).toEqual([]);
    settings.projectChecks = {};
    expect((await task(write("bad"))).checks).toEqual([]);
  });

  it(`gives up after ${3} failing runs and says so`, async () => {
    const r = await task(write("1"), [], write("2"), [], write("3"), [], write("4"));
    expect(MAX_CHECK_RUNS).toBe(3);
    expect(r.checks).toEqual(["error", "error", "error"]);
    expect(r.warnings).toHaveLength(1);
  });

  it("says the check still fails when the model stops without another edit", async () => {
    const r = await task(write("bad"));
    expect(r.checks).toEqual(["error"]);
    expect(r.warnings).toHaveLength(1);
  });

  it("asks like any other command, and a refusal ends the task", async () => {
    settings.permissions.runCommands = "ask";
    const r = await task(write("bad"), [], write("good"));
    expect(asked).toHaveLength(1);
    expect(r.checks).toEqual(["denied"]);
    expect(r.users).toEqual(["go"]);
  });

  it("runs without asking once the user always allows the command", async () => {
    settings.permissions.runCommands = "ask";
    settings.allowedCommands = { [project]: ["node check.js"] };
    const r = await task(write("good"));
    expect(asked).toEqual([]);
    expect(r.checks).toEqual(["ok"]);
  });

  it("is kept in the settings per project, without empty entries", () => {
    const n = normalizeSettings({ ...defaultSettings(), projectChecks: { "/p": "  npm test ", "/q": "  ", "/r": 5 } });
    expect(n.projectChecks).toEqual({ "/p": "npm test" });
  });
});
