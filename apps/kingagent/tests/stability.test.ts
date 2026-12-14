// Gate 2 stability tests: MCP lifecycle, command runner, git, terminal,
// Anthropic and OpenAI-compatible failure modes, session restore, file errors.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentManager } from "../src/main/agent/manager";
import { AnthropicSession } from "../src/main/agent/providers/anthropic";
import { OpenAICompatibleSession } from "../src/main/agent/providers/openaiCompatible";
import type { TurnCallbacks } from "../src/main/agent/providers/types";
import { executeTool, type ToolContext } from "../src/main/agent/tools";
import { ApprovalBroker } from "../src/main/approvals";
import { runShellCommand } from "../src/main/commandRunner";
import { gitCommitAll, gitDiff, gitDiscard, gitLog, gitStatus, runGit } from "../src/main/git";
import { McpManager } from "../src/main/mcp/manager";
import { SessionStore } from "../src/main/sessions";
import { defaultSettings } from "../src/main/settings";
import { TerminalManager } from "../src/main/terminal";
import { ToolLog } from "../src/main/toolLog";
import { resolveLaunch } from "../src/rea/main/reaLauncher";
import { ANTHROPIC_COMPAT, ANTHROPIC_FULL } from "../src/shared/providerCatalog";
import type { McpServerConfig, McpServerStatus, ProviderConfig, Settings } from "../src/shared/types";

const MCP_FIXTURE = path.join(__dirname, "fixtures", "fake-mcp-server.mjs");

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-stab-"));
});
afterEach(async () => {
  await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
});

const waitFor = async (cond: () => boolean, timeoutMs = 15_000, what = "condition") => {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

/* ---------- MCP lifecycle against a real stdio MCP server ---------- */

describe("MCP server management", () => {
  const cfg = (over: Partial<McpServerConfig> = {}): McpServerConfig => ({
    id: "fake",
    name: "Fake MCP",
    command: process.execPath,
    args: [MCP_FIXTURE],
    enabled: true,
    disabledTools: [],
    toolPermissions: {},
    startupTimeoutMs: 20_000,
    ...over,
  });
  const settingsWith = (servers: McpServerConfig[]): Settings => ({ ...defaultSettings(), mcpServers: servers });
  let statuses: McpServerStatus[][];
  let mgr: McpManager;
  beforeEach(() => {
    statuses = [];
    // No automatic reconnects here, so a crash stays visible; they are tested separately below.
    mgr = new McpManager((s) => statuses.push(s), "test", resolveLaunch, { reconnectDelaysMs: [] });
  });
  afterEach(() => mgr.closeAll());
  const state = () => mgr.status().find((s) => s.id === "fake");

  it("connects and discovers tools", async () => {
    await mgr.reconcile(settingsWith([cfg()]), dir);
    expect(state()?.state).toBe("connected");
    expect(state()?.tools.map((t) => t.name)).toEqual(["echo", "fail", "crash"]);
    expect(mgr.agentTools().map((t) => t.qualifiedName)).toEqual(["mcp__fake__echo", "mcp__fake__fail", "mcp__fake__crash"]);
    expect(statuses.some((s) => s[0]?.state === "connecting")).toBe(true);
  }, 30_000);

  it("executes tools and reports tool errors", async () => {
    await mgr.reconcile(settingsWith([cfg()]), dir);
    expect(await mgr.callTool("fake", "echo", { text: "hi" })).toEqual({ text: "echo:hi", isError: false });
    expect(await mgr.callTool("fake", "fail", {})).toEqual({ text: "something went wrong", isError: true });
  }, 30_000);

  it("hides disabled and denied tools from the agent without reconnecting", async () => {
    await mgr.reconcile(settingsWith([cfg()]), dir);
    await mgr.reconcile(settingsWith([cfg({ disabledTools: ["crash"], toolPermissions: { fail: "deny" } })]), dir);
    expect(mgr.agentTools().map((t) => t.toolName)).toEqual(["echo"]);
    expect(state()?.state).toBe("connected");
  }, 30_000);

  it("notices a crashed server and recovers with restart", async () => {
    await mgr.reconcile(settingsWith([cfg()]), dir);
    await mgr.callTool("fake", "crash", {});
    await waitFor(() => state()?.state === "error", 10_000, "error state after crash");
    expect(state()?.error).toMatch(/exited/);
    await expect(mgr.callTool("fake", "echo", { text: "x" })).rejects.toThrow(/not connected/);
    expect(mgr.agentTools()).toHaveLength(0);
    await mgr.restart("fake");
    expect(state()?.state).toBe("connected");
    expect((await mgr.callTool("fake", "echo", { text: "back" })).text).toBe("echo:back");
  }, 40_000);

  it("reconnects a crashed server automatically, a limited number of times", async () => {
    const auto = new McpManager(() => {}, "test", resolveLaunch, { reconnectDelaysMs: [100, 100] });
    try {
      const st = () => auto.status().find((s) => s.id === "fake");
      await auto.reconcile(settingsWith([cfg()]), dir);
      await auto.callTool("fake", "crash", {});
      await waitFor(() => st()?.state === "error", 10_000, "error state after crash");
      expect(st()?.error).toMatch(/1 of 2/);
      await waitFor(() => st()?.state === "connected", 20_000, "automatic reconnect");
      expect((await auto.callTool("fake", "echo", { text: "back" })).text).toBe("echo:back");

      // Second crash: the last attempt.
      await auto.callTool("fake", "crash", {});
      await waitFor(() => st()?.state === "error", 10_000, "error state after second crash");
      expect(st()?.error).toMatch(/2 of 2/);
      await waitFor(() => st()?.state === "connected", 20_000, "second reconnect");
      // Third crash in a row: no attempts left, it stays in the error state.
      await auto.callTool("fake", "crash", {});
      await waitFor(() => st()?.state === "error", 10_000, "error state after third crash");
      await new Promise((r) => setTimeout(r, 500));
      expect(st()?.state).toBe("error");
      expect(st()?.error).toMatch(/exited/);
    } finally {
      await auto.closeAll();
    }
  }, 60_000);

  it("does not reconnect a server that was removed after it crashed", async () => {
    const auto = new McpManager(() => {}, "test", resolveLaunch, { reconnectDelaysMs: [300] });
    try {
      await auto.reconcile(settingsWith([cfg()]), dir);
      await auto.callTool("fake", "crash", {});
      await waitFor(() => auto.status()[0]?.state === "error", 10_000, "error state after crash");
      await auto.reconcile(settingsWith([]), dir);
      await new Promise((r) => setTimeout(r, 800));
      expect(auto.status()).toEqual([]);
    } finally {
      await auto.closeAll();
    }
  }, 30_000);

  it("reports a server that fails to start, with its stderr", async () => {
    await mgr.reconcile(settingsWith([cfg({ env: { FAKE_MCP_FAIL_START: "1" } })]), dir);
    expect(state()?.state).toBe("error");
    expect(state()?.stderrTail.join("\n")).toMatch(/refusing to start/);
  }, 30_000);

  it("reports a missing executable", async () => {
    await mgr.reconcile(settingsWith([cfg({ command: "kingagent-no-such-mcp-xyz", args: [] })]), dir);
    expect(state()?.state).toBe("error");
  }, 30_000);

  it("disconnects a server that is disabled or removed", async () => {
    await mgr.reconcile(settingsWith([cfg()]), dir);
    await mgr.reconcile(settingsWith([cfg({ enabled: false })]), dir);
    expect(state()?.state).toBe("disabled");
    await mgr.reconcile(settingsWith([]), dir);
    expect(state()).toBeUndefined();
  }, 30_000);
});

/* ---------- command runner ---------- */

// These commands are PowerShell (the shell runShellCommand uses on Windows, KingAgent's target).
const onWindows = process.platform === "win32";

describe("command runner", () => {
  it.skipIf(!onWindows)("captures output and exit codes", async () => {
    const ok = await runShellCommand("Write-Output kingagent-out", dir);
    expect(ok).toMatchObject({ exitCode: 0, timedOut: false, cancelled: false });
    expect(ok.output).toContain("kingagent-out");
    const bad = await runShellCommand("exit 3", dir);
    expect(bad.exitCode).toBe(3);
  }, 30_000);

  it.skipIf(!onWindows)("stops a command at its timeout", async () => {
    const t0 = Date.now();
    const res = await runShellCommand("Start-Sleep -Seconds 30", dir, { timeoutMs: 1_500 });
    expect(res.timedOut).toBe(true);
    expect(Date.now() - t0).toBeLessThan(15_000);
  }, 30_000);

  it.skipIf(!onWindows)("kills a command when the task is cancelled", async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 800);
    const t0 = Date.now();
    const res = await runShellCommand("Start-Sleep -Seconds 30", dir, { signal: ac.signal });
    expect(res.cancelled).toBe(true);
    expect(Date.now() - t0).toBeLessThan(15_000);
  }, 30_000);

  it("does not keep running a command whose task is already cancelled", async () => {
    const ac = new AbortController();
    ac.abort();
    const t0 = Date.now();
    const res = await runShellCommand("Start-Sleep -Seconds 20", dir, { signal: ac.signal });
    expect(res.cancelled).toBe(true);
    expect(Date.now() - t0).toBeLessThan(15_000);
  }, 30_000);
});

/* ---------- git ---------- */

// Each git process takes ~0.5 s on the build machine (antivirus scanning), so these exceed the 5 s default.
describe("git integration", { timeout: 30_000 }, () => {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, windowsHide: true }).toString();
  const initRepo = () => {
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    fs.writeFileSync(path.join(dir, "a.txt"), "old\n");
    git("add", "-A");
    git("commit", "-q", "-m", "init");
  };

  it("reports a folder that is not a repository", async () => {
    expect((await gitStatus(dir)).isRepo).toBe(false);
  });

  it("shows status and a diff including untracked files", async () => {
    initRepo();
    fs.writeFileSync(path.join(dir, "a.txt"), "new\n");
    fs.writeFileSync(path.join(dir, "b.txt"), "added\n");
    const st = await gitStatus(dir);
    expect(st).toMatchObject({ isRepo: true, branch: "main" });
    expect(st.files.map((f) => f.path).sort()).toEqual(["a.txt", "b.txt"]);
    const diff = await gitDiff(dir);
    expect(diff).toContain("-old");
    expect(diff).toContain("+new");
    expect(diff).toContain("+added");
    expect(await gitDiff(dir, "b.txt")).not.toContain("+new");
  });

  it("discards tracked and untracked changes", async () => {
    initRepo();
    fs.writeFileSync(path.join(dir, "a.txt"), "new\n");
    fs.writeFileSync(path.join(dir, "b.txt"), "added\n");
    expect((await gitDiscard(dir, "a.txt")).code).toBe(0);
    // core.autocrlf on Windows may restore the file with CRLF; the content is what matters.
    expect(fs.readFileSync(path.join(dir, "a.txt"), "utf8").replace(/\r\n/g, "\n")).toBe("old\n");
    expect((await gitDiscard(dir, "b.txt")).code).toBe(0);
    expect(fs.existsSync(path.join(dir, "b.txt"))).toBe(false);
  });

  it("commits all changes locally", async () => {
    initRepo();
    fs.writeFileSync(path.join(dir, "c.txt"), "c\n");
    const res = await gitCommitAll(dir, "add c");
    expect(res.code).toBe(0);
    expect((await gitLog(dir))[0]?.subject).toBe("add c");
    expect((await gitStatus(dir)).files).toHaveLength(0);
  });

  it("refuses paths outside the workspace", async () => {
    initRepo();
    await expect(gitDiff(dir, "../outside.txt")).rejects.toThrow(/outside the workspace/);
    await expect(gitDiscard(dir, "../outside.txt")).rejects.toThrow(/outside the workspace/);
  });

  it("surfaces git's error when no commit identity is configured", async () => {
    // Only meaningful on machines without a global identity (like the build machine).
    const global = await runGit(dir, ["config", "--global", "user.email"]);
    if (global.code === 0 && global.stdout.trim()) return;
    git("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(dir, "a.txt"), "x");
    const res = await gitCommitAll(dir, "no identity");
    expect(res.code).not.toBe(0);
    expect(res.stderr).toMatch(/identity|user\.email|tell me who you are/i);
  });
});

/* ---------- interactive terminal ---------- */

describe("terminal", () => {
  it.skipIf(!onWindows)("starts PowerShell in the workspace, runs input, and exits on kill", async () => {
    let data = "";
    let exited = false;
    const tm = new TerminalManager(
      (_id, d) => (data += d),
      () => (exited = true),
    );
    const id = tm.create(dir, 100, 30);
    tm.write(id, "Write-Output ('king' + 'agent-pty')\r");
    await waitFor(() => data.includes("kingagent-pty"), 20_000, "terminal output");
    tm.kill(id);
    await waitFor(() => exited, 10_000, "terminal exit");
  }, 40_000);
});

/* ---------- providers: failures and streaming ---------- */

type Handler = (req: http.IncomingMessage, body: Record<string, unknown>, res: http.ServerResponse) => void;
let handler: Handler = () => {};
const bodies: Array<Record<string, unknown>> = [];
let server: http.Server;
let baseUrl = "";
beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      bodies.push(body);
      handler(req, body, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  return new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => {
  bodies.length = 0;
});

const sse = (res: http.ServerResponse, events: Array<[string, unknown]>) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  res.end();
};
const messageStart = { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } } };

const out = () => {
  const o = { text: "", thinking: "", usage: [0, 0], notices: [] as string[] };
  const cb: TurnCallbacks = {
    onText: (d) => (o.text += d),
    onThinking: (d) => (o.thinking += d),
    onUsage: (i, u) => (o.usage = [i, u]),
    onNotice: (_l, t) => o.notices.push(t),
  };
  return { o, cb };
};
const anthropicCfg = (over: Partial<ProviderConfig> = {}): ProviderConfig => ({
  id: "a",
  kind: "anthropic",
  label: "Test Anthropic",
  model: "claude-test",
  baseUrl,
  authStyle: "x-api-key",
  maxTokens: 1000,
  contextLimit: 100_000,
  anthropicFeatures: ANTHROPIC_COMPAT,
  ...over,
});
const tools = [{ name: "read_file", description: "Read", inputSchema: { type: "object", properties: { path: { type: "string" } } } }];

describe("Anthropic provider (mock Messages API)", () => {
  it("streams text and returns a tool call", async () => {
    handler = (_req, _b, res) =>
      sse(res, [
        ["message_start", messageStart],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Let me read it." } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu_1", name: "read_file", input: {} } }],
        ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"path":"a.txt"}' } }],
        ["content_block_stop", { type: "content_block_stop", index: 1 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 9 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    const s = new AnthropicSession(anthropicCfg(), "sk-test", undefined);
    s.addUserMessage("read a.txt");
    const { o, cb } = out();
    const r = await s.runTurn({ system: "SYS", tools, signal: new AbortController().signal, cwd: dir, cb });
    expect(r).toEqual({ stop: "tool_use", toolCalls: [{ id: "tu_1", name: "read_file", input: { path: "a.txt" } }] });
    expect(o.text).toBe("Let me read it.");
    expect(o.usage).toEqual([5, 9]);
    // Compat features: none of the Anthropic-only request fields are sent.
    expect(bodies[0]).not.toHaveProperty("thinking");
    expect(bodies[0]).not.toHaveProperty("cache_control");
    expect(bodies[0]).not.toHaveProperty("output_config");
  });

  it("sends Anthropic features when enabled", async () => {
    handler = (_req, _b, res) =>
      sse(res, [
        ["message_start", messageStart],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    const s = new AnthropicSession(anthropicCfg({ anthropicFeatures: ANTHROPIC_FULL, effort: "high" }), "sk-test", undefined);
    s.addUserMessage("hi");
    const r = await s.runTurn({ system: "SYS", tools, signal: new AbortController().signal, cwd: dir, cb: out().cb });
    expect(r.stop).toBe("end");
    expect(bodies[0]).toMatchObject({ thinking: { type: "adaptive" }, cache_control: { type: "ephemeral" }, output_config: { effort: "high" } });
  });

  it("reports a refusal without keeping the turn", async () => {
    handler = (_req, _b, res) =>
      sse(res, [
        ["message_start", messageStart],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "refusal", stop_sequence: null }, usage: { output_tokens: 0 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    const s = new AnthropicSession(anthropicCfg(), "sk-test", undefined);
    s.addUserMessage("x");
    expect((await s.runTurn({ system: "S", tools: [], signal: new AbortController().signal, cwd: dir, cb: out().cb })).stop).toBe("refusal");
    expect((s.serialize() as { messages: unknown[] }).messages).toHaveLength(1);
  });

  it("turns invalid credentials into a readable error", async () => {
    handler = (_req, _b, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }));
    };
    const s = new AnthropicSession(anthropicCfg(), "bad-key", undefined);
    s.addUserMessage("x");
    await expect(s.runTurn({ system: "S", tools: [], signal: new AbortController().signal, cwd: dir, cb: out().cb })).rejects.toThrow(/rejected the credentials/);
  });

  it("reports a network failure", async () => {
    const s = new AnthropicSession(anthropicCfg({ baseUrl: "http://127.0.0.1:9" }), "k", undefined);
    s.addUserMessage("x");
    await expect(s.runTurn({ system: "S", tools: [], signal: new AbortController().signal, cwd: dir, cb: out().cb })).rejects.toThrow(/Connection error|Anthropic API error/i);
  }, 30_000);
});

describe("OpenAI-compatible provider failures", () => {
  const cfg = (over: Partial<ProviderConfig> = {}): ProviderConfig => ({
    id: "o",
    kind: "openai-compatible",
    label: "Test OAI",
    model: "m",
    baseUrl: `${baseUrl}/v1`,
    maxTokens: 100,
    contextLimit: 1000,
    ...over,
  });
  const run = (c: ProviderConfig, key?: string) => {
    const s = new OpenAICompatibleSession(c, key, undefined);
    s.addUserMessage("x");
    return s.runTurn({ system: "S", tools: [], signal: new AbortController().signal, cwd: dir, cb: out().cb });
  };
  it("requires a model", async () => {
    await expect(run(cfg({ model: "" }))).rejects.toThrow(/Set a model/);
  });
  it("reports a missing or invalid key", async () => {
    handler = (_req, _b, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end('{"error":{"message":"Incorrect API key"}}');
    };
    await expect(run(cfg())).rejects.toThrow(/rejected the API key \(HTTP 401\)/);
  });
  it("reports an unreachable server", async () => {
    await expect(run(cfg({ baseUrl: "http://127.0.0.1:9/v1" }))).rejects.toThrow(/Cannot reach/);
  });
  it("reports a server error with its body", async () => {
    handler = (_req, _b, res) => {
      res.writeHead(500);
      res.end("model overloaded");
    };
    await expect(run(cfg())).rejects.toThrow(/HTTP 500: model overloaded/);
  });
});

/* ---------- sessions: persistence, restore, error surfacing ---------- */

describe("agent sessions", () => {
  const setup = (sessionsDir: string, settings: Settings) =>
    new AgentManager({
      sessions: new SessionStore(sessionsDir),
      approvals: new ApprovalBroker(() => {}),
      log: new ToolLog(path.join(dir, "logs")),
      mcp: new McpManager(() => {}, "test", resolveLaunch),
      getSettings: () => settings,
      getSecret: () => undefined,
      emit: () => {},
    });
  const settingsFor = (): Settings => {
    const s = defaultSettings();
    s.activeProviderId = "ollama";
    s.providers = s.providers.map((p) => (p.id === "ollama" ? { ...p, baseUrl: `${baseUrl}/v1`, model: "m" } : p));
    return s;
  };
  let replies = 0;
  const chatReply = () => {
    handler = (_req, _b, res) => {
      replies++;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `reply#${replies}` } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    };
  };

  it("restores a session with its conversation after a restart", async () => {
    replies = 0;
    chatReply();
    const sessionsDir = path.join(dir, "sessions");
    const first = setup(sessionsDir, settingsFor());
    const s = first.create(dir, "manual");
    await first.send(s.id, "hello");
    // A fresh manager simulates restarting KingAgent.
    const second = setup(sessionsDir, settingsFor());
    const restored = second.load(s.id);
    expect(restored.transcript.map((t) => t.kind)).toEqual(["user", "assistant", "worked"]);
    expect(restored.title).toBe("hello");
    await second.send(s.id, "again");
    const msgs = (bodies.at(-1)!.messages as Array<{ role: string; content: string }>).map((m) => `${m.role}:${m.content}`);
    expect(msgs.slice(1)).toEqual(["user:hello", "assistant:reply#1", "user:again"]);
  });

  it("shows provider errors in the transcript and stays usable", async () => {
    handler = (_req, _b, res) => {
      res.writeHead(401);
      res.end("nope");
    };
    const agent = setup(path.join(dir, "sessions"), settingsFor());
    const s = agent.create(dir, "manual");
    await agent.send(s.id, "x");
    const notice = agent.load(s.id).transcript.find((t) => t.kind === "notice");
    expect(notice?.kind === "notice" && notice.level).toBe("error");
    expect(agent.isRunning(s.id)).toBe(false);
    replies = 0;
    chatReply();
    await agent.send(s.id, "retry");
    expect(agent.load(s.id).transcript.at(-2)).toMatchObject({ kind: "assistant", text: "reply#1" });
    expect(agent.load(s.id).transcript.at(-1)).toMatchObject({ kind: "worked" });
  });

  it("rejects a second message while the agent is working", async () => {
    handler = () => {}; // never answers
    const agent = setup(path.join(dir, "sessions"), settingsFor());
    const s = agent.create(dir, "manual");
    const run = agent.send(s.id, "slow");
    await waitFor(() => agent.isRunning(s.id), 5_000, "running");
    await expect(agent.send(s.id, "second")).rejects.toThrow(/already working/);
    agent.cancel(s.id);
    await run;
    expect(agent.isRunning(s.id)).toBe(false);
  }, 20_000);
});

/* ---------- file tools: error cases ---------- */

describe("file tool errors", () => {
  const ctx = (): ToolContext => ({
    root: dir,
    mode: "manual",
    permissions: { readFiles: "allow", writeFiles: "allow", runCommands: "deny", mcpTools: "deny", git: "deny" },
    approvals: new ApprovalBroker(() => {}),
    log: new ToolLog(path.join(dir, ".logs")),
    mcp: {} as McpManager,
    signal: new AbortController().signal,
  });
  it("reports missing files, binary files and outside paths", async () => {
    fs.writeFileSync(path.join(dir, "bin.dat"), Buffer.from([0, 1, 2, 0, 3]));
    expect((await executeTool({ id: "1", name: "read_file", input: { path: "nope.txt" } }, ctx(), [])).status).toBe("error");
    expect((await executeTool({ id: "2", name: "read_file", input: { path: "bin.dat" } }, ctx(), [])).content).toMatch(/binary/);
    const outside = await executeTool({ id: "3", name: "read_file", input: { path: path.join(os.tmpdir(), "x.txt") } }, ctx(), []);
    expect(outside.content).toMatch(/outside the workspace/);
    expect((await executeTool({ id: "4", name: "edit_file", input: { path: "nope.txt", old_string: "a", new_string: "b" } }, ctx(), [])).content).toMatch(/does not exist/);
  });
});
