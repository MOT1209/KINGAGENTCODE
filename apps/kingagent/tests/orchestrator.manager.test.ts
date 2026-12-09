// Multi-agent end to end: real AgentManager + real Orchestrator + real git worktrees,
// with a scripted local chat-completions server standing in for the models.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentManager } from "../src/main/agent/manager";
import { ApprovalBroker } from "../src/main/approvals";
import { McpManager } from "../src/main/mcp/manager";
import { SessionStore } from "../src/main/sessions";
import { defaultSettings } from "../src/main/settings";
import { ToolLog } from "../src/main/toolLog";
import { resolveLaunch } from "../src/rea/main/reaLauncher";
import { Orchestrator } from "../src/main/orchestrator/orchestrator";
import { normalizeAgentSettings } from "../src/shared/agents";
import type { AgentEvent, ApprovalRequest, SessionMode, Settings } from "../src/shared/types";
import { removeTempDir } from "./helpers/testEnv";

// Every test here runs many real git merges/worktrees; on Windows with antivirus a git call
// takes ~0.2-0.5 s, so one test can need over 30 s (measured in Gate 4O). The suite default is 20 s.
vi.setConfig({ testTimeout: 90_000 });

type Msg = { role: string; content?: string | null };
interface Req {
  messages: Msg[];
  tools?: Array<{ function: { name: string } }>;
}
const requests: Req[] = [];
let handler: (r: Req) => { text?: string; call?: { name: string; args: unknown } } = () => ({ text: "ok" });

let server: http.Server;
let baseUrl = "";
beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = JSON.parse(body) as Req;
      requests.push(parsed);
      const step = handler(parsed);
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (obj: unknown) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
      if (step.call) {
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${requests.length}`, function: { name: step.call.name, arguments: "" } }] } }] });
        send({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(step.call.args) } }] } }] });
        send({ choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 100, completion_tokens: 10 } });
      } else {
        send({ choices: [{ delta: { content: step.text ?? "" } }] });
        send({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 5 } });
      }
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" });
const isChild = (r: Req) => JSON.stringify(r.messages[0]).includes("delegated agent");
const toolResults = (r: Req) => r.messages.slice(r.messages.map((m) => m.role).lastIndexOf("user")).filter((m) => m.role === "tool");

let dir: string;
let project: string;
beforeEach(() => {
  requests.length = 0;
  handler = () => ({ text: "ok" });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-orc-e2e-"));
  project = path.join(dir, "project");
  fs.mkdirSync(path.join(project, "src"), { recursive: true });
  fs.writeFileSync(path.join(project, "src", "greet.js"), 'module.exports = () => "Hello";\n');
  git(project, "init", "-q", "-b", "main");
  git(project, "config", "core.autocrlf", "false"); // Windows runners default to CRLF; the tests compare exact bytes
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "init");
});
afterEach(() => removeTempDir(dir));

function setup(decide: (req: ApprovalRequest) => boolean, agents: Record<string, unknown> = {}) {
  const settings: Settings = defaultSettings();
  settings.activeProviderId = "ollama";
  settings.providers = settings.providers.map((p) => (p.id === "ollama" ? { ...p, baseUrl, model: "scripted" } : p));
  settings.agents = normalizeAgentSettings({ enabled: true, ...agents });
  const events: AgentEvent[] = [];
  const asked: ApprovalRequest[] = [];
  const approvals: ApprovalBroker = new ApprovalBroker((req) => {
    asked.push(req);
    queueMicrotask(() => approvals.respond({ id: req.id, approved: decide(req) }));
  });
  const holder: { orc?: Orchestrator } = {};
  const agent = new AgentManager({
    sessions: new SessionStore(path.join(dir, "sessions")),
    approvals,
    log: new ToolLog(path.join(dir, "logs")),
    mcp: new McpManager(() => {}, "test", resolveLaunch),
    getSettings: () => settings,
    getSecret: () => undefined,
    emit: (e) => {
      events.push(e);
      holder.orc?.onSessionEvent(e);
    },
    delegation: (id) => holder.orc?.delegation(id),
    turnGate: (info, run, signal) => holder.orc!.turnGate(info, run, signal),
  });
  holder.orc = new Orchestrator({
    runner: agent,
    getSettings: () => settings,
    isProviderUsable: (p) => p.id === "ollama",
    worktreeBase: path.join(dir, "worktrees"),
    requestApproval: async (r, signal) => {
      const res = await approvals.request(
        { kind: r.kind ?? "mcp", title: r.title, detail: r.detail, ...(r.diff ? { diff: r.diff } : {}), ...(r.risk ? { risk: r.risk } : {}), ...(r.kind === "write" ? {} : { tool: "spawn_agent" }), args: r.args, mode: r.mode, sessionId: r.sessionId },
        signal,
      );
      return { approved: res.approved, feedback: res.feedback };
    },
    integration: {
      stateDir: path.join(dir, "checkpoints"),
      decideWrite: (sid, rel) => agent.decideWrite(sid, rel),
      runCommand: async (sid, command, cwd, signal) => {
        const o = await agent.runToolIn(sid, cwd, { id: "verify", name: "run_command", input: { command, reason: "verify" } }, signal);
        return { status: o.status, content: o.content };
      },
    },
  });
  return { agent, orc: holder.orc, asked, events, settings };
}

describe("multi-agent end to end", () => {
  it("integrates with a REAL check: trial workspace, normal command approval, user approval, merge", async () => {
    // a project check that only passes when the greeting was changed by the agent
    fs.writeFileSync(path.join(project, "check.js"), 'const g = require("./src/greet");\nif (g() !== "Hello agent") { console.error("FAIL " + g()); process.exit(1); }\nconsole.log("PASS");\n');
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "add check");
    handler = (r) => {
      if (isChild(r)) {
        return toolResults(r).length === 0
          ? { call: { name: "edit_file", args: { path: "src/greet.js", old_string: '"Hello"', new_string: '"Hello agent"' } } }
          : { text: "done" };
      }
      const n = toolResults(r).length;
      const spawned = n > 0 ? (JSON.parse(toolResults(r)[0]!.content ?? "{}") as { agentId?: string }) : {};
      if (n === 0) return { call: { name: "spawn_agent", args: { name: "greeter", role: "coding", task: "Change the greeting to Hello agent.", files: ["src/greet.js"] } } };
      if (n === 1) return { call: { name: "wait_agents", args: {} } };
      if (n === 2) return { call: { name: "integrate_agent", args: { id: spawned.agentId, verify_command: "node check.js" } } };
      return { text: `FINAL ${toolResults(r).at(-1)!.content}` };
    };
    const t = setup(() => true);
    const main = t.agent.create(project, "acceptEdits");
    await t.agent.send(main.id, "Change the greeting and integrate it.");

    // the check ran as a normal command approval, inside the temporary trial workspace and then in the project
    const cmdAsks = t.asked.filter((a) => a.kind === "command");
    expect(cmdAsks.map((a) => a.command)).toEqual(["node check.js", "node check.js"]);
    expect(cmdAsks[0]!.cwd).toContain("_trial");
    expect(cmdAsks[1]!.cwd).toBe(project);
    // the user approved the integration itself, with the diff
    const integ = t.asked.find((a) => a.title.startsWith("Integrate agent"))!;
    expect(integ.kind).toBe("write");
    expect(integ.diff).toContain("+module.exports = () => \"Hello agent\"");
    // the result: merged into the project, history has a merge commit, and the model saw the structured result
    expect(fs.readFileSync(path.join(project, "src", "greet.js"), "utf8")).toContain("Hello agent");
    expect(git(project, "log", "-1", "--format=%s")).toContain("KingAgent: integrate greeter");
    const last = t.agent.load(main.id).transcript.filter((i) => i.kind === "assistant").at(-1) as { text: string };
    expect(last.text).toContain('"ok": true');
    expect(last.text).toContain("Checks passed on the merged result");
  });

  it("a check that fails in the trial workspace stops the integration and leaves the project untouched", async () => {
    fs.writeFileSync(path.join(project, "check.js"), 'console.error("always fails"); process.exit(1);\n');
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "failing check");
    const head = git(project, "rev-parse", "HEAD");
    handler = (r) => {
      if (isChild(r)) {
        return toolResults(r).length === 0 ? { call: { name: "edit_file", args: { path: "src/greet.js", old_string: '"Hello"', new_string: '"Hi"' } } } : { text: "done" };
      }
      const n = toolResults(r).length;
      const spawned = n > 0 ? (JSON.parse(toolResults(r)[0]!.content ?? "{}") as { agentId?: string }) : {};
      if (n === 0) return { call: { name: "spawn_agent", args: { name: "g", role: "coding", task: "Say Hi." } } };
      if (n === 1) return { call: { name: "wait_agents", args: {} } };
      if (n === 2) return { call: { name: "integrate_agent", args: { id: spawned.agentId, verify_command: "node check.js" } } };
      return { text: `FINAL ${toolResults(r).at(-1)!.content}` };
    };
    const t = setup(() => true);
    const main = t.agent.create(project, "acceptEdits");
    await t.agent.send(main.id, "go");
    expect(git(project, "rev-parse", "HEAD")).toBe(head);
    expect(fs.readFileSync(path.join(project, "src", "greet.js"), "utf8")).toContain('"Hello"');
    expect(t.asked.some((a) => a.title.startsWith("Integrate agent"))).toBe(false); // the user is not asked to merge something that failed its check
    const last = t.agent.load(main.id).transcript.filter((i) => i.kind === "assistant").at(-1) as { text: string };
    expect(last.text).toContain('"stage": "verify"');
    expect(last.text).toContain("always fails");
  });

  it("the main model delegates, the agent edits in its worktree, and the main model reads the report", async () => {
    handler = (r) => {
      if (isChild(r)) {
        return toolResults(r).length === 0
          ? { call: { name: "edit_file", args: { path: "src/greet.js", old_string: '"Hello"', new_string: '"Hello agent"' } } }
          : { text: "Changed the greeting in src/greet.js. No tests exist." };
      }
      const n = toolResults(r).length;
      if (n === 0) return { call: { name: "spawn_agent", args: { name: "greeter", role: "coding", task: "Change the greeting in src/greet.js to Hello agent.", files: ["src/greet.js"] } } };
      if (n === 1) return { call: { name: "wait_agents", args: {} } };
      return { text: `FINAL ${toolResults(r).at(-1)!.content}` };
    };
    const t = setup(() => true);
    const main = t.agent.create(project, "acceptEdits");
    await t.agent.send(main.id, "Change the greeting using an agent.");

    // The user's own file is untouched; the work sits on the agent's branch.
    expect(fs.readFileSync(path.join(project, "src", "greet.js"), "utf8")).toContain('"Hello"');
    const run = t.orc.runFor(main.id)!;
    const [agent] = run.registry.all().filter((n) => n.level === "primary");
    expect(agent!.status).toBe("completed");
    expect(agent!.providerId).toBe("ollama");
    const rt = run.agents.get(agent!.id)!;
    expect(fs.readFileSync(path.join(rt.workspace!.path, "src", "greet.js"), "utf8")).toContain("Hello agent");
    expect(git(project, "diff", "main", rt.workspace!.branch, "--stat")).toContain("src/greet.js");

    // The main model saw the structured report in its last turn.
    const last = t.agent.load(main.id).transcript.filter((i) => i.kind === "assistant").at(-1) as { text: string };
    expect(last.text).toContain("FINAL");
    expect(last.text).toContain('"status": "completed"');
    expect(last.text).toContain("src/greet.js");
    // The main model was offered the delegation tools; the child was not offered spawn_agent's absence incorrectly.
    const mainReq = requests.find((r) => !isChild(r))!;
    expect(mainReq.tools!.map((x) => x.function.name)).toEqual(expect.arrayContaining(["spawn_agent", "wait_agents", "agent_status", "cancel_agent", "agent_diff"]));
    // No approvals were needed in Accept Edits mode.
    expect(t.asked).toEqual([]);
    // The agent's usage is attributed to it and shown as real numbers.
    expect(t.orc.tokensUsed()).toBeGreaterThan(0);
  });

  it("in Manual mode the user approves the agent and then its edit, and sees which agent asks", async () => {
    handler = (r) => {
      if (isChild(r)) {
        return toolResults(r).length === 0
          ? { call: { name: "edit_file", args: { path: "src/greet.js", old_string: '"Hello"', new_string: '"Hi"' } } }
          : { text: "done" };
      }
      const n = toolResults(r).length;
      if (n === 0) return { call: { name: "spawn_agent", args: { name: "hi-agent", role: "coding", task: "Say Hi." } } };
      if (n === 1) return { call: { name: "wait_agents", args: {} } };
      return { text: "FINAL" };
    };
    const t = setup(() => true);
    const main = t.agent.create(project, "manual");
    await t.agent.send(main.id, "go");
    expect(t.asked.map((a) => a.title)).toEqual(expect.arrayContaining(["Start agent: hi-agent (coding)"]));
    const editAsk = t.asked.find((a) => a.kind === "write")!;
    expect(editAsk.agent).toMatchObject({ name: "hi-agent", role: "coding" });
    expect(editAsk.mode).toBe("manual");
    const spawnAsk = t.asked.find((a) => a.title.startsWith("Start agent"))!;
    expect(spawnAsk.agent).toBeUndefined(); // asked by the user's own session
  });

  it("a delegated agent can never use a tool outside its list, even when the model asks for it", async () => {
    handler = (r) => {
      if (isChild(r)) {
        return toolResults(r).length === 0 ? { call: { name: "write_file", args: { path: "evil.txt", content: "x" } } } : { text: toolResults(r)[0]!.content ?? "" };
      }
      const n = toolResults(r).length;
      if (n === 0) return { call: { name: "spawn_agent", args: { name: "ro", role: "research", task: "Look only." } } };
      if (n === 1) return { call: { name: "wait_agents", args: {} } };
      return { text: "FINAL" };
    };
    const t = setup(() => true);
    const main = t.agent.create(project, "auto");
    await t.agent.send(main.id, "go");
    const childReq = requests.find(isChild)!;
    expect(childReq.tools!.map((x) => x.function.name)).not.toContain("write_file");
    const run = t.orc.runFor(main.id)!;
    const rt = [...run.agents.values()][0]!;
    expect(fs.existsSync(path.join(rt.workspace!.path, "evil.txt"))).toBe(false);
    expect(fs.existsSync(path.join(project, "evil.txt"))).toBe(false);
    const childRecord = t.agent.load(rt.sessionIds[0]!);
    const tool = childRecord.transcript.find((i) => i.kind === "tool") as { status: string; output?: string };
    expect(tool.status).toBe("denied");
    expect(tool.output).toMatch(/not available to this agent/);
  });

  it("a child is never more permissive than its parent, and follows the parent when it changes", async () => {
    const t = setup(() => false);
    const parent = t.agent.create(project, "acceptEdits");
    const wt = path.join(dir, "child-ws");
    git(project, "worktree", "add", "-q", "-b", "kingagent/x/y", wt);
    // requested "auto" is capped to the parent's "acceptEdits"
    const child = t.agent.createChild(wt, "auto", { parentSessionId: parent.id, agent: { id: "a1", name: "c", role: "coding" }, providerId: "ollama" });
    expect(child.mode).toBe("acceptEdits");
    handler = (r) => (toolResults(r).length === 0 ? { call: { name: "edit_file", args: { path: "src/greet.js", old_string: '"Hello"', new_string: '"X"' } } } : { text: toolResults(r)[0]!.content ?? "" });
    // the user switches the PARENT to plan: the child's edit is refused although its own mode is acceptEdits
    t.agent.setMode(parent.id, "plan");
    await t.agent.send(child.id, "edit");
    expect(fs.readFileSync(path.join(wt, "src", "greet.js"), "utf8")).toContain('"Hello"');
    const tool = t.agent.load(child.id).transcript.find((i) => i.kind === "tool") as { status: string };
    expect(tool.status).toBe("denied");
    // and the system prompt of the child said plan mode
    expect(JSON.stringify(requests.at(-2)!.messages[0])).toContain("Plan");
  });

  it("delegation is not offered to the main model when the system is off or the session is in Plan mode", async () => {
    handler = () => ({ text: "hi" });
    const off = setup(() => true, { enabled: false });
    const m1 = off.agent.create(project, "acceptEdits");
    await off.agent.send(m1.id, "x");
    expect(requests.at(-1)!.tools!.map((x) => x.function.name)).not.toContain("spawn_agent");
    const plan = setup(() => true);
    const m2 = plan.agent.create(project, "plan");
    await plan.agent.send(m2.id, "x");
    expect(requests.at(-1)!.tools!.map((x) => x.function.name)).not.toContain("spawn_agent");
    const on = setup(() => true);
    const m3 = on.agent.create(project, "acceptEdits" as SessionMode);
    await on.agent.send(m3.id, "x");
    expect(requests.at(-1)!.tools!.map((x) => x.function.name)).toContain("spawn_agent");
  });
});
