// Gate 3 regression tests for the confirmed bugs (B2, B4, B5, B6, B7) and IPC validation (S2).
// B1 (approve focus) and B3 (Stop after reopening) are renderer-only; see TEST_RESULTS.md.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentManager } from "../src/main/agent/manager";
import { AnthropicSession } from "../src/main/agent/providers/anthropic";
import { OpenAICompatibleSession } from "../src/main/agent/providers/openaiCompatible";
import { OpenAIResponsesSession } from "../src/main/agent/providers/openaiResponses";
import { KEEP_RECENT_OUTPUTS, TRIMMED_OUTPUT, trimOutputs } from "../src/main/agent/providers/types";
import { ApprovalBroker } from "../src/main/approvals";
import { int, obj, oneOf, optStr, str } from "../src/main/ipc";
import { McpManager } from "../src/main/mcp/manager";
import { assertWritable, WorkspaceViolation } from "../src/main/pathGuard";
import { SessionStore } from "../src/main/sessions";
import { defaultSettings } from "../src/main/settings";
import { LOG_ROTATE_BYTES, summarizeInput, ToolLog } from "../src/main/toolLog";
import { resolveLaunch } from "../src/rea/main/reaLauncher";
import { ANTHROPIC_COMPAT, ANTHROPIC_FULL } from "../src/shared/providerCatalog";
import type { ApprovalRequest, ProviderConfig } from "../src/shared/types";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-fix-"));
});
afterEach(async () => {
  await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
});

describe("B2: approvals survive a renderer reload and close when settled", () => {
  it("lists pending requests and reports every settlement", async () => {
    const sent: ApprovalRequest[] = [];
    const resolved: string[] = [];
    const broker = new ApprovalBroker(
      (r) => sent.push(r),
      (id) => resolved.push(id),
    );
    const ac = new AbortController();
    const a = broker.request({ kind: "write", title: "A", detail: "a", diff: "+x" });
    const b = broker.request({ kind: "command", title: "B", detail: "b", command: "npm test" }, ac.signal);
    // A reloaded renderer asks for what is still waiting, with full details.
    expect(broker.pendingRequests().map((r) => [r.title, r.diff ?? r.command])).toEqual([
      ["A", "+x"],
      ["B", "npm test"],
    ]);
    broker.respond({ id: sent[0]!.id, approved: true });
    ac.abort(); // cancellation settles B without the user
    await expect(a).resolves.toMatchObject({ approved: true });
    await expect(b).resolves.toMatchObject({ approved: false });
    expect(resolved).toEqual([sent[0]!.id, sent[1]!.id]);
    expect(broker.pendingRequests()).toEqual([]);
  });
});

describe("B4: tool log keeps no file contents and rotates", () => {
  it("summarizes long input strings", () => {
    const content = "x".repeat(50_000);
    const s = summarizeInput({ path: "a.txt", content, nested: [{ deep: content }] }) as Record<string, unknown>;
    expect(s.path).toBe("a.txt");
    expect(String(s.content)).toMatch(/… \[50000 characters\]$/);
    expect(String(s.content).length).toBeLessThan(200);
    expect(JSON.stringify(s).length).toBeLessThan(500);
  });
  it("writes summarized input to disk", () => {
    const log = new ToolLog(dir);
    log.record({ source: "builtin", tool: "write_file", input: { path: "a.txt", content: "secret-content ".repeat(1000) }, ok: true, approved: true, output: "ok", durationMs: 1 });
    const line = fs.readFileSync(path.join(dir, "tool-log.jsonl"), "utf8");
    expect(line.length).toBeLessThan(1000);
    expect(line).toContain("[15000 characters]");
  });
  it("rotates the log file when it grows too large", () => {
    fs.writeFileSync(path.join(dir, "tool-log.jsonl"), Buffer.alloc(LOG_ROTATE_BYTES + 1, 0x61));
    const log = new ToolLog(dir);
    log.record({ source: "builtin", tool: "read_file", input: {}, ok: true, approved: null, output: "x", durationMs: 1 });
    expect(fs.statSync(path.join(dir, "tool-log.1.jsonl")).size).toBe(LOG_ROTATE_BYTES + 1);
    expect(fs.statSync(path.join(dir, "tool-log.jsonl")).size).toBeLessThan(2000);
  });
});

describe("B5: history is trimmed to fit the context window", () => {
  const big = "y".repeat(4000);
  it("trims oldest outputs first and keeps the most recent ones", () => {
    const store = Array.from({ length: 12 }, () => big);
    const outputs = store.map((_, i) => ({ get: () => store[i]!, set: (v: string) => (store[i] = v) }));
    const n = trimOutputs(outputs, () => store.join("").length / 4, 5_000);
    expect(n).toBeGreaterThan(0);
    expect(store[0]).toBe(TRIMMED_OUTPUT);
    expect(store.slice(-KEEP_RECENT_OUTPUTS).every((v) => v === big)).toBe(true);
  });
  const oai: ProviderConfig = { id: "o", kind: "openai-compatible", label: "O", model: "m", maxTokens: 100, contextLimit: 1000 };
  it("OpenAI Chat Completions history", () => {
    const s = new OpenAICompatibleSession(oai, undefined, undefined);
    s.addUserMessage("go");
    for (let i = 0; i < 12; i++) s.addToolResults([{ id: `c${i}`, content: big, isError: false }]);
    expect(s.trimHistory(3_000)).toBeGreaterThan(0);
    const msgs = (s.serialize() as { messages: Array<{ role: string; content: string }> }).messages.filter((m) => m.role === "tool");
    expect(msgs[0]!.content).toBe(TRIMMED_OUTPUT);
    expect(msgs.at(-1)!.content).toBe(big);
  });
  it("OpenAI Responses history", () => {
    const s = new OpenAIResponsesSession({ ...oai, wire: "responses" }, undefined, undefined);
    for (let i = 0; i < 12; i++) s.addToolResults([{ id: `c${i}`, content: big, isError: false }]);
    expect(s.trimHistory(3_000)).toBeGreaterThan(0);
  });
  it("Anthropic history only when thinking is off (thinking blocks are bound to history)", () => {
    const fill = (s: AnthropicSession) => {
      s.addUserMessage("go");
      for (let i = 0; i < 12; i++) s.addToolResults([{ id: `t${i}`, content: big, isError: false }]);
    };
    const withThinking = new AnthropicSession({ ...oai, kind: "anthropic", anthropicFeatures: ANTHROPIC_FULL }, "k", undefined);
    fill(withThinking);
    expect(withThinking.trimHistory(3_000)).toBe(0);
    const compat = new AnthropicSession({ ...oai, kind: "anthropic", baseUrl: "http://x", anthropicFeatures: ANTHROPIC_COMPAT }, "k", undefined);
    fill(compat);
    expect(compat.trimHistory(3_000)).toBeGreaterThan(0);
  });
});

describe("B6: .git is protected at any depth", () => {
  it("refuses nested and submodule .git paths", () => {
    expect(() => assertWritable(dir, path.join(dir, ".git", "config"))).toThrow(WorkspaceViolation);
    expect(() => assertWritable(dir, path.join(dir, "rea", ".git", "HEAD"))).toThrow(WorkspaceViolation);
    expect(() => assertWritable(dir, path.join(dir, "src", ".GIT", "x"))).toThrow(WorkspaceViolation);
    expect(() => assertWritable(dir, path.join(dir, "src", ".gitignore"))).not.toThrow();
    expect(() => assertWritable(dir, path.join(dir, "docs", "git", "a.md"))).not.toThrow();
  });
});

describe("B7: token usage is stored with the session", () => {
  let server: http.Server;
  let url = "";
  beforeAll(async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "hi" } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 120, completion_tokens: 7 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("accumulates usage and persists it", async () => {
    const settings = defaultSettings();
    settings.activeProviderId = "ollama";
    settings.providers = settings.providers.map((p) => (p.id === "ollama" ? { ...p, baseUrl: url, model: "m" } : p));
    const sessionsDir = path.join(dir, "sessions");
    const agent = new AgentManager({
      sessions: new SessionStore(sessionsDir),
      approvals: new ApprovalBroker(() => {}),
      log: new ToolLog(path.join(dir, "logs")),
      mcp: new McpManager(() => {}, "t", resolveLaunch),
      getSettings: () => settings,
      getSecret: () => undefined,
      emit: () => {},
    });
    const s = agent.create(dir, "build");
    await agent.send(s.id, "one");
    await agent.send(s.id, "two");
    expect(new SessionStore(sessionsDir).load(s.id)?.usage).toEqual({ input: 240, output: 14 });
  });
});

describe("S2: IPC argument validation", () => {
  it("accepts valid values and rejects everything else", () => {
    expect(str("a", "x")).toBe("a");
    expect(() => str(5, "path")).toThrow("Invalid path.");
    expect(() => str("x".repeat(5000), "path")).toThrow();
    expect(optStr(undefined, "x")).toBeUndefined();
    expect(() => optStr({}, "x")).toThrow();
    expect(int(80, "cols", 1, 1000)).toBe(80);
    expect(() => int(1.5, "cols", 1, 1000)).toThrow();
    expect(() => int(0, "cols", 1, 1000)).toThrow();
    expect(() => int("80", "cols", 1, 1000)).toThrow();
    expect(obj({ a: 1 }, "o")).toEqual({ a: 1 });
    expect(() => obj([], "o")).toThrow();
    expect(() => obj(null, "o")).toThrow();
    expect(oneOf("plan", "mode", ["plan", "build"] as const)).toBe("plan");
    expect(() => oneOf("yolo", "mode", ["plan", "build"] as const)).toThrow();
  });
});

import { normalizeReaPathArgs } from "../src/rea/shared/reaPaths";

describe("REA Windows path arguments", () => {
  it("rewrites absolute backslash paths in path arguments only", () => {
    expect(normalizeReaPathArgs({ path: String.raw`C:\Windows\notepad.exe`, max_file_bytes: 64 })).toEqual({ path: "C:/Windows/notepad.exe", max_file_bytes: 64 });
    expect(normalizeReaPathArgs({ program: String.raw`D:\a\b.exe`, output_path: String.raw`\\srv\share\x`, paths: [String.raw`C:\a`, String.raw`rel\b`] })).toEqual({
      program: "D:/a/b.exe",
      output_path: "//srv/share/x",
      paths: ["C:/a", String.raw`rel\b`],
    });
  });
  it("leaves other arguments and non-absolute values unchanged", () => {
    const args = { source: String.raw`C:\not\a\path\key`, path: String.raw`relative\file`, action: "list" };
    expect(normalizeReaPathArgs(args)).toBe(args);
  });
});
