// End-to-end agent loop: real AgentManager + real OpenAI-compatible provider
// against a scripted local chat-completions server, on a temporary project.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentManager, type TurnGate } from "../src/main/agent/manager";
import { ApprovalBroker } from "../src/main/approvals";
import { McpManager } from "../src/main/mcp/manager";
import { SessionStore } from "../src/main/sessions";
import { defaultSettings } from "../src/main/settings";
import { ToolLog } from "../src/main/toolLog";
import { resolveLaunch } from "../src/rea/main/reaLauncher";
import type { AgentEvent, ApprovalRequest, Settings } from "../src/shared/types";

type Msg = { role: string; content?: string | null; tool_calls?: unknown[] };
const requests: Array<{ messages: Msg[]; tools?: Array<{ function: { name: string } }> }> = [];

/** The scripted "model": which step it is depends on how many tool results follow the last user message. */
function script(messages: Msg[]): { text?: string; call?: { name: string; args: unknown } } {
  const lastUser = messages.map((m) => m.role).lastIndexOf("user");
  const toolResults = messages.slice(lastUser).filter((m) => m.role === "tool");
  const steps = [
    { call: { name: "list_directory", args: {} } },
    { call: { name: "read_file", args: { path: "src/greet.js" } } },
    { call: { name: "edit_file", args: { path: "src/greet.js", old_string: '"Hello"', new_string: '"Hello from KingAgent"' } } },
    { call: { name: "run_command", args: { command: "node test.js", reason: "Run the project's test" } } },
  ];
  if (toolResults.length < steps.length) return steps[toolResults.length]!;
  return { text: `## Final report\nLast tool result:\n${toolResults.at(-1)?.content ?? ""}` };
}

let server: http.Server;
let baseUrl = "";
beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = JSON.parse(body);
      requests.push(parsed);
      const step = script(parsed.messages);
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (obj: unknown) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
      if (step.call) {
        send({ choices: [{ delta: { content: `Using ${step.call.name}.` } }] });
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${requests.length}`, function: { name: step.call.name, arguments: "" } }] } }] });
        send({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(step.call.args) } }] } }] });
        send({ choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 100, completion_tokens: 10 } });
      } else {
        for (const piece of step.text!.match(/[\s\S]{1,20}/g)!) send({ choices: [{ delta: { content: piece } }] });
        send({ choices: [{ delta: {}, finish_reason: "stop" }] });
      }
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

let dir: string;
let project: string;
beforeEach(() => {
  requests.length = 0;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-e2e-"));
  project = path.join(dir, "project");
  fs.mkdirSync(path.join(project, "src"), { recursive: true });
  fs.writeFileSync(path.join(project, "src", "greet.js"), 'module.exports = () => "Hello";\n');
  fs.writeFileSync(
    path.join(project, "test.js"),
    'const g = require("./src/greet");\nif (g() !== "Hello from KingAgent") { console.error("FAIL: " + g()); process.exit(1); }\nconsole.log("PASS");\n',
  );
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function setup(decide: (req: ApprovalRequest) => boolean | "never", turnGate?: TurnGate) {
  const settings: Settings = defaultSettings();
  settings.activeProviderId = "ollama";
  settings.providers = settings.providers.map((p) => (p.id === "ollama" ? { ...p, baseUrl, model: "scripted" } : p));
  const events: AgentEvent[] = [];
  const asked: ApprovalRequest[] = [];
  const approvals: ApprovalBroker = new ApprovalBroker((req) => {
    asked.push(req);
    const d = decide(req);
    if (d !== "never") queueMicrotask(() => approvals.respond({ id: req.id, approved: d, feedback: d ? undefined : "Keep the old greeting." }));
  });
  const log = new ToolLog(path.join(dir, "logs"));
  const agent = new AgentManager({
    sessions: new SessionStore(path.join(dir, "sessions")),
    approvals,
    log,
    mcp: new McpManager(() => {}, "test", resolveLaunch),
    getSettings: () => settings,
    getSecret: () => undefined,
    emit: (e) => events.push(e),
    ...(turnGate ? { turnGate } : {}),
  });
  return { agent, events, asked, log };
}

describe("agent loop (end to end)", () => {
  it("reports the turn limit when the model is still pausing at the last turn", async () => {
    const pausing = (async () => ({ stop: "continue", toolCalls: [] })) as unknown as TurnGate;
    const { agent, events } = setup(() => true, pausing);
    const session = agent.create(project, "manual");
    await agent.send(session.id, "Keep going.");
    expect(events.at(-1)).toMatchObject({ type: "done", reason: "turn_limit" });
    const notices = agent.load(session.id).transcript.filter((t) => t.kind === "notice");
    expect(notices.map((n) => n.level)).toEqual(["warn"]);
  });

  it("plans nothing, edits with approval, runs the test, and reports", async () => {
    const { agent, events, asked, log } = setup(() => true);
    const session = agent.create(project, "manual");
    await agent.send(session.id, "Make the greeting say Hello from KingAgent and run the tests.");

    // The file really changed and the project's own test passed.
    expect(fs.readFileSync(path.join(project, "src", "greet.js"), "utf8")).toContain("Hello from KingAgent");
    const record = agent.load(session.id);
    const tools = record.transcript.filter((t) => t.kind === "tool");
    expect(tools.map((t) => (t.kind === "tool" ? `${t.name}:${t.status}` : ""))).toEqual([
      "list_directory:ok",
      "read_file:ok",
      "edit_file:ok",
      "run_command:ok",
    ]);
    const final = record.transcript.filter((t) => t.kind === "assistant").at(-1);
    expect(final?.kind === "assistant" && final.text).toContain("Final report");
    expect(final?.kind === "assistant" && final.text).toContain("PASS");

    // Approvals: exactly the edit (with a diff) and the command.
    expect(asked.map((a) => a.kind)).toEqual(["write", "command"]);
    expect(asked[0]!.diff).toContain('+module.exports = () => "Hello from KingAgent";');
    expect(asked[1]!.command).toBe("node test.js");

    // Model saw the KingAgent tools and workflow prompt; plan-only tools were not hidden in build mode.
    const toolNames = requests[0]!.tools!.map((t) => t.function.name);
    expect(toolNames).toEqual(expect.arrayContaining(["read_file", "edit_file", "run_command", "search_files"]));
    expect(String(requests[0]!.messages[0]!.content)).toContain("You are KingAgent");

    // Persistence, logs and events.
    expect(new SessionStore(path.join(dir, "sessions")).load(session.id)?.transcript.length).toBe(record.transcript.length);
    expect(log.recent().map((e) => e.tool)).toEqual(["list_directory", "read_file", "edit_file", "run_command"]);
    expect(events.at(-1)).toMatchObject({ type: "done", reason: "completed" });
    expect(events.some((e) => e.type === "delta")).toBe(true);
  }, 60_000);

  it("keeps the file unchanged and tells the model when the user declines", async () => {
    const { agent } = setup((req) => req.kind !== "write");
    const session = agent.create(project, "manual");
    await agent.send(session.id, "Change the greeting.");
    expect(fs.readFileSync(path.join(project, "src", "greet.js"), "utf8")).toBe('module.exports = () => "Hello";\n');
    const edit = agent.load(session.id).transcript.find((t) => t.kind === "tool" && t.name === "edit_file");
    expect(edit?.kind === "tool" && edit.status).toBe("denied");
    const toolMsgs = requests.at(-1)!.messages.filter((m) => m.role === "tool").map((m) => String(m.content));
    expect(toolMsgs.some((c) => c.includes("declined") && c.includes("Keep the old greeting."))).toBe(true);
  }, 60_000);

  it("plan mode never edits, even if the model asks to", async () => {
    const { agent, asked } = setup(() => true);
    const session = agent.create(project, "plan");
    await agent.send(session.id, "Plan the greeting change.");
    expect(fs.readFileSync(path.join(project, "src", "greet.js"), "utf8")).toBe('module.exports = () => "Hello";\n');
    expect(asked).toHaveLength(0);
    expect(requests[0]!.tools!.map((t) => t.function.name)).not.toContain("edit_file");
  }, 60_000);

  it("saves the transcript to disk while a task is still running", async () => {
    const { agent } = setup(() => "never"); // the edit waits for approval indefinitely
    const session = agent.create(project, "manual");
    const run = agent.send(session.id, "Change the greeting.");
    const store = new SessionStore(path.join(dir, "sessions"));
    const deadline = Date.now() + 15_000;
    let saved = store.load(session.id);
    while (Date.now() < deadline && !saved?.transcript.some((t) => t.kind === "tool" && t.name === "edit_file")) {
      await new Promise((r) => setTimeout(r, 250));
      saved = store.load(session.id);
    }
    // A crash now would keep the request and the tool calls made so far.
    expect(agent.isRunning(session.id)).toBe(true);
    expect(saved?.transcript.find((t) => t.kind === "user")).toMatchObject({ text: "Change the greeting." });
    expect(saved?.transcript.some((t) => t.kind === "tool" && t.name === "read_file")).toBe(true);
    agent.cancel(session.id);
    await run;
  }, 60_000);

  it("does not recreate a session file deleted while a save was pending", async () => {
    const { agent } = setup(() => "never");
    const session = agent.create(project, "manual");
    const run = agent.send(session.id, "Change the greeting.");
    await new Promise((r) => setTimeout(r, 300));
    agent.delete(session.id);
    await run.catch(() => {});
    await new Promise((r) => setTimeout(r, 2_500));
    expect(new SessionStore(path.join(dir, "sessions")).load(session.id)).toBeNull();
  }, 60_000);

  it("cancels cleanly while waiting for approval", async () => {
    let hold = true;
    const { agent, events } = setup(() => (hold ? "never" : false));
    const session = agent.create(project, "manual");
    const run = agent.send(session.id, "Change the greeting.");
    await new Promise((r) => setTimeout(r, 400));
    expect(agent.isRunning(session.id)).toBe(true);
    agent.cancel(session.id);
    await run;
    expect(agent.isRunning(session.id)).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "done", reason: "cancelled" });
    expect(fs.readFileSync(path.join(project, "src", "greet.js"), "utf8")).toBe('module.exports = () => "Hello";\n');
    // The session stays usable after a cancel (pending tool calls get synthetic results).
    hold = false;
    await agent.send(session.id, "Never mind, just report.");
    expect(events.at(-1)).toMatchObject({ type: "done" });
  }, 60_000);
});

describe("permission modes (end to end, real agent loop)", () => {
  const greet = () => fs.readFileSync(path.join(project, "src", "greet.js"), "utf8");
  const toolStates = (agent: AgentManager, id: string) =>
    agent.load(id).transcript.flatMap((t) => (t.kind === "tool" ? [`${t.name}:${t.status}:${t.permission?.action ?? "-"}`] : []));

  it("Accept Edits applies the edit without asking; the command still asks", async () => {
    const { agent, asked } = setup(() => true);
    const s = agent.create(project, "acceptEdits");
    await agent.send(s.id, "Change the greeting and run the tests.");
    expect(greet()).toContain("Hello from KingAgent");
    expect(asked.map((a) => a.kind)).toEqual(["command"]);
    expect(asked[0]).toMatchObject({ mode: "acceptEdits", sessionId: s.id });
    expect(toolStates(agent, s.id)).toEqual(["list_directory:ok:allow", "read_file:ok:allow", "edit_file:ok:allow", "run_command:ok:ask"]);
  }, 30_000);

  it("Auto applies the edit and asks before a command it does not recognise as read-only", async () => {
    const { agent, asked } = setup(() => false);
    const s = agent.create(project, "auto");
    await agent.send(s.id, "Change the greeting and run the tests.");
    expect(greet()).toContain("Hello from KingAgent");
    expect(asked.map((a) => `${a.kind}:${a.mode}`)).toEqual(["command:auto"]);
    expect(toolStates(agent, s.id).at(-1)).toBe("run_command:denied:ask");
  }, 30_000);

  it("Plan refuses the edit and the command in the main process, even when the model calls them", async () => {
    const { agent, asked } = setup(() => true);
    const s = agent.create(project, "plan");
    await agent.send(s.id, "Investigate and plan.");
    expect(greet()).not.toContain("KingAgent");
    expect(asked).toHaveLength(0);
    expect(toolStates(agent, s.id)).toEqual(["list_directory:ok:allow", "read_file:ok:allow", "edit_file:denied:deny", "run_command:denied:deny"]);
    // The model was offered no write tools in plan mode.
    expect(requests[0]!.tools!.map((t) => t.function.name)).not.toContain("edit_file");
  }, 30_000);

  it("a mode change during a task applies to the very next operation", async () => {
    const ref: { agent?: AgentManager; sid: string } = { sid: "" };
    const { agent, asked } = setup((req) => {
      // While the edit waits for approval, the user switches to Plan, then approves the edit.
      if (req.kind === "write") ref.agent!.setMode(ref.sid, "plan");
      return true;
    });
    ref.agent = agent;
    const s = agent.create(project, "manual");
    ref.sid = s.id;
    await agent.send(s.id, "Change the greeting and run the tests.");
    expect(greet()).toContain("Hello from KingAgent"); // approved before the switch took effect
    expect(asked.map((a) => a.kind)).toEqual(["write"]); // the command was never offered for approval
    expect(toolStates(agent, s.id).at(-1)).toBe("run_command:denied:deny");
    const notices = agent.load(s.id).transcript.filter((t) => t.kind === "notice").map((t) => (t.kind === "notice" ? t.text : ""));
    expect(notices.some((n) => /Manual.*Plan/.test(n))).toBe(true);
  }, 30_000);

  it("plan approval: only an explicit approval leaves Plan, into the chosen mode; rejection stays in Plan", async () => {
    const { agent, asked } = setup(() => true);
    const s = agent.create(project, "plan");
    // No plan yet: nothing to approve.
    expect(() => agent.approvePlan(s.id, "acceptEdits", "go")).toThrow(/no plan/i);
    await agent.send(s.id, "Plan the change.");
    expect(agent.load(s.id).mode).toBe("plan");

    agent.rejectPlan(s.id);
    expect(agent.load(s.id).mode).toBe("plan");
    expect(agent.load(s.id).transcript.at(-1)).toMatchObject({ kind: "notice", text: expect.stringMatching(/rejected/) });

    await agent.approvePlan(s.id, "acceptEdits", "The plan is approved. Implement it.");
    expect(agent.load(s.id).mode).toBe("acceptEdits");
    expect(greet()).toContain("Hello from KingAgent");
    expect(asked.map((a) => a.kind)).toEqual(["command"]);
    const texts = agent.load(s.id).transcript.map((t) => (t.kind === "notice" || t.kind === "user" ? t.text : ""));
    expect(texts.some((t) => /approved the plan.*Accept Edits/i.test(t))).toBe(true);
    // Persisted: a restart keeps the new mode.
    expect(new SessionStore(path.join(dir, "sessions")).load(s.id)?.mode).toBe("acceptEdits");
    // Approving again is refused: the session is no longer planning.
    expect(() => agent.approvePlan(s.id, "auto", "again")).toThrow(/not in Plan mode/);
  }, 60_000);
});
