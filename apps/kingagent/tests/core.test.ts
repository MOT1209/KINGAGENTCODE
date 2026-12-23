import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApprovalBroker } from "../src/main/approvals";
import { applyEdit, executeTool, numberLines, toolSpecsFor, truncate, type ToolContext } from "../src/main/agent/tools";
import { buildSystemPrompt } from "../src/main/agent/systemPrompt";
import { ChunkAccumulator, parseToolArguments } from "../src/main/agent/providers/openaiCompatible";
import { splitSse } from "../src/main/agent/providers/sse";
import { handleCliEvent } from "../src/main/agent/providers/claudeCli";
import { parseStatus } from "../src/main/git";
import { qualifyToolName, renderToolResult, type McpManager } from "../src/main/mcp/manager";
import { resolveInWorkspace, WorkspaceViolation } from "../src/main/pathGuard";
import { normalizeSettings, SettingsStore, type SecretCipher } from "../src/main/settings";
import { ToolLog } from "../src/main/toolLog";
import { globToRegExp, summarizeProject } from "../src/main/workspace";
import { REA_BUNDLED_COMMAND, REA_SERVER_ID } from "../src/rea/shared/reaConfig";
import { resolveLaunch } from "../src/rea/main/reaLauncher";
import type { ApprovalRequest, SessionMode, ToolPermissions } from "../src/shared/types";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-test-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("workspace path guard", () => {
  it("resolves paths inside the root and rejects escapes", () => {
    fs.mkdirSync(path.join(dir, "src"));
    expect(resolveInWorkspace(dir, "src/a.ts")).toBe(path.join(fs.realpathSync.native(dir), "src", "a.ts"));
    expect(() => resolveInWorkspace(dir, "../outside.txt")).toThrow(WorkspaceViolation);
    expect(() => resolveInWorkspace(dir, path.parse(dir).root + "Windows")).toThrow(WorkspaceViolation);
    expect(() => resolveInWorkspace(dir, "")).toThrow(WorkspaceViolation);
  });
});

describe("edit helpers", () => {
  it("replaces a unique string and refuses ambiguous or missing ones", () => {
    expect(applyEdit("a b a", "b", "c", false)).toEqual({ ok: true, content: "a c a", count: 1 });
    expect(applyEdit("a b a", "a", "x", false).ok).toBe(false);
    expect(applyEdit("a b a", "a", "x", true)).toEqual({ ok: true, content: "x b x", count: 2 });
    expect(applyEdit("abc", "zzz", "x", false).ok).toBe(false);
  });
  it("matches LF edits against CRLF files", () => {
    const r = applyEdit("one\r\ntwo\r\n", "one\ntwo", "1\n2", false);
    expect(r).toEqual({ ok: true, content: "1\r\n2\r\n", count: 1 });
  });
  it("does not interpret $ patterns in the replacement", () => {
    expect(applyEdit("x", "x", "$&$1", false)).toMatchObject({ content: "$&$1" });
  });
  it("numbers lines and truncates long output", () => {
    expect(numberLines("a\nb\nc", 2, 1)).toEqual({ text: "2| b", total: 3 });
    const long = "x".repeat(50_000);
    expect(truncate(long).length).toBeLessThan(31_000);
  });
});

describe("tool specs", () => {
  it("plan mode exposes no write tools, and run_command only for inspection", () => {
    const specs = toolSpecsFor("plan", []);
    const plan = specs.map((t) => t.name);
    expect(plan).not.toContain("write_file");
    expect(plan).not.toContain("edit_file");
    expect(specs.find((t) => t.name === "run_command")?.description).toMatch(/^Plan mode: run one read-only inspection command/);
    expect(toolSpecsFor("manual", []).map((t) => t.name)).toContain("edit_file");
  });
  it("qualifies MCP tool names within 64 safe characters", () => {
    expect(qualifyToolName("rea", "open_binary")).toBe("mcp__rea__open_binary");
    const long = qualifyToolName("server.with spaces", "x".repeat(80));
    expect(long.length).toBeLessThanOrEqual(64);
    expect(long).toMatch(/^[a-zA-Z0-9_-]+$/);
  });
});

function ctx(overrides: Partial<ToolPermissions>, responder: (r: ApprovalRequest) => boolean, mode: SessionMode = "manual"): ToolContext & { asked: ApprovalRequest[] } {
  const asked: ApprovalRequest[] = [];
  const broker: ApprovalBroker = new ApprovalBroker((req) => {
    asked.push(req);
    queueMicrotask(() => broker.respond({ id: req.id, approved: responder(req), feedback: "not now" }));
  });
  return {
    asked,
    root: dir,
    mode,
    permissions: { readFiles: "allow", writeFiles: "ask", runCommands: "ask", mcpTools: "ask", git: "ask", ...overrides },
    approvals: broker,
    log: new ToolLog(path.join(dir, ".logs")),
    mcp: { callTool: async () => ({ text: "", isError: false }) } as unknown as McpManager,
    signal: new AbortController().signal,
  };
}

describe("tool execution with approvals", () => {
  it("writes only after approval and shows a diff", async () => {
    const c = ctx({}, () => true);
    const res = await executeTool({ id: "1", name: "write_file", input: { path: "a.txt", content: "hello" } }, c, []);
    expect(res.status).toBe("ok");
    expect(fs.readFileSync(path.join(dir, "a.txt"), "utf8")).toBe("hello");
    expect(c.asked[0]?.kind).toBe("write");
    expect(c.asked[0]?.diff).toContain("+hello");
  });
  it("leaves the file untouched when the user declines", async () => {
    fs.writeFileSync(path.join(dir, "a.txt"), "old");
    const c = ctx({}, () => false);
    const res = await executeTool({ id: "1", name: "edit_file", input: { path: "a.txt", old_string: "old", new_string: "new" } }, c, []);
    expect(res.status).toBe("denied");
    expect(res.content).toContain("not now");
    expect(fs.readFileSync(path.join(dir, "a.txt"), "utf8")).toBe("old");
  });
  it("refuses writes outside the workspace and into .git", async () => {
    const c = ctx({ writeFiles: "allow" }, () => true);
    expect((await executeTool({ id: "1", name: "write_file", input: { path: "../evil.txt", content: "x" } }, c, [])).status).toBe("error");
    expect((await executeTool({ id: "2", name: "write_file", input: { path: ".git/config", content: "x" } }, c, [])).status).toBe("error");
    expect(c.asked).toHaveLength(0);
  });
  it("blocks edits in plan mode without asking", async () => {
    const c = ctx({ writeFiles: "allow" }, () => true, "plan");
    const res = await executeTool({ id: "1", name: "write_file", input: { path: "a.txt", content: "x" } }, c, []);
    expect(res.status).toBe("denied");
    expect(fs.existsSync(path.join(dir, "a.txt"))).toBe(false);
  });
  it("runs an approved command and reports the exit code", async () => {
    const c = ctx({}, () => true);
    const res = await executeTool({ id: "1", name: "run_command", input: { command: "echo kingagent-ok" } }, c, []);
    expect(res.content).toContain("Exit code: 0");
    expect(res.content).toContain("kingagent-ok");
    expect(c.asked[0]?.command).toBe("echo kingagent-ok");
    // Spawns a real shell: under a parallel full run on Windows with antivirus,
    // shell startup alone can exceed vitest's 5 s default.
  }, 30_000);
  it("never runs a command set to deny", async () => {
    const c = ctx({ runCommands: "deny" }, () => true);
    const res = await executeTool({ id: "1", name: "run_command", input: { command: "echo nope" } }, c, []);
    expect(res.status).toBe("denied");
    expect(c.asked).toHaveLength(0);
  });
  it("rejects invalid input before running anything", async () => {
    const c = ctx({}, () => true);
    const res = await executeTool({ id: "1", name: "write_file", input: { path: 5 } }, c, []);
    expect(res.status).toBe("error");
    expect(res.content).toMatch(/Invalid input/);
  });
});

describe("approval broker", () => {
  it("denies pending approvals when the task is cancelled", async () => {
    const broker = new ApprovalBroker(() => {});
    const ac = new AbortController();
    const p = broker.request({ kind: "command", title: "t", detail: "d" }, ac.signal);
    ac.abort();
    await expect(p).resolves.toMatchObject({ approved: false });
    expect(broker.pendingIds()).toHaveLength(0);
  });
});

describe("settings and secrets", () => {
  const cipher: SecretCipher = {
    available: () => true,
    encrypt: (s) => Buffer.from(s.split("").reverse().join("")),
    decrypt: (b) => b.toString().split("").reverse().join(""),
  };
  it("always contains the built-in REA server and valid defaults", () => {
    const s = normalizeSettings({ mcpServers: [], activeProviderId: "gone" });
    expect(s.mcpServers.find((m) => m.id === REA_SERVER_ID)?.command).toBe(REA_BUNDLED_COMMAND);
    expect(s.providers.some((p) => p.id === s.activeProviderId)).toBe(true);
  });
  it("stores secrets encrypted and never returns them in settings", () => {
    const store = new SettingsStore(dir, cipher);
    store.setSecret("anthropic", "sk-test-123");
    expect(fs.readFileSync(path.join(dir, "secrets.json"), "utf8")).not.toContain("sk-test-123");
    expect(JSON.stringify(store.get())).not.toContain("sk-test-123");
    expect(store.get().providers.find((p) => p.id === "anthropic")?.hasSecret).toBe(true);
    expect(new SettingsStore(dir, cipher).getSecret("anthropic")).toBe("sk-test-123");
  });
  it("refuses to store a secret without OS encryption", () => {
    const store = new SettingsStore(dir, { ...cipher, available: () => false });
    expect(() => store.setSecret("anthropic", "x")).toThrow(/encryption/);
  });
  it("stores MCP environment values encrypted and keeps them usable", () => {
    const store = new SettingsStore(dir, cipher);
    const s = store.get();
    s.mcpServers.push({ id: "gh", name: "GitHub", command: "npx", args: [], env: { GH_TOKEN: "ghp-secret-1" }, enabled: false, disabledTools: [], toolPermissions: {}, startupTimeoutMs: 60_000 });
    store.update(s);
    expect(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).not.toContain("ghp-secret-1");
    expect(fs.readFileSync(path.join(dir, "secrets.json"), "utf8")).not.toContain("ghp-secret-1");
    expect(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).not.toContain("mcpEnvEncrypted");
    const reloaded = new SettingsStore(dir, cipher).get();
    expect(reloaded.mcpServers.find((m) => m.id === "gh")?.env).toEqual({ GH_TOKEN: "ghp-secret-1" });
    expect(reloaded.mcpEnvEncrypted).toBe(true);
  });
  it("migrates plaintext MCP environment values from older settings without losing them", () => {
    const legacy = normalizeSettings({});
    legacy.mcpServers.push({ id: "old", name: "Old", command: "x", args: [], env: { API_TOKEN: "legacy-value" }, enabled: false, disabledTools: [], toolPermissions: {}, startupTimeoutMs: 60_000 });
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(legacy));
    const store = new SettingsStore(dir, cipher);
    expect(store.get().mcpServers.find((m) => m.id === "old")?.env).toEqual({ API_TOKEN: "legacy-value" });
    expect(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).not.toContain("legacy-value");
    expect(new SettingsStore(dir, cipher).get().mcpServers.find((m) => m.id === "old")?.env).toEqual({ API_TOKEN: "legacy-value" });
  });
  it("keeps MCP environment values in settings.json when OS encryption is unavailable", () => {
    const plain = { ...cipher, available: () => false };
    const store = new SettingsStore(dir, plain);
    const s = store.get();
    s.mcpServers.push({ id: "p", name: "P", command: "x", args: [], env: { K: "visible" }, enabled: false, disabledTools: [], toolPermissions: {}, startupTimeoutMs: 60_000 });
    store.update(s);
    expect(store.get().mcpEnvEncrypted).toBe(false);
    expect(new SettingsStore(dir, plain).get().mcpServers.find((m) => m.id === "p")?.env).toEqual({ K: "visible" });
  });
});

describe("child process environment", () => {
  it("removes AI-provider credentials and keeps everything else", async () => {
    const { scrubbedEnv, isProviderSecretName } = await import("../src/main/childEnv");
    const env = scrubbedEnv({
      PATH: "p",
      ANTHROPIC_API_KEY: "a",
      OPENAI_API_KEY: "o",
      GEMINI_API_KEY: "g",
      AZURE_OPENAI_API_KEY: "z",
      ANTHROPIC_AUTH_TOKEN: "t",
      GH_TOKEN: "t",
      AWS_ACCESS_KEY_ID: "a",
      AWS_SECRET_ACCESS_KEY: "s",
      AWS_SESSION_TOKEN: "s",
      AZURE_API_KEY: "z",
      NPM_TOKEN: "n",
      DB_PASSWORD: "p",
      GOOGLE_APPLICATION_CREDENTIALS: "c.json",
      HOME: "h",
      OPENAI_BASE_URL: "keep-url",
      AWS_REGION: "keep-region",
      SSH_AUTH_SOCK: "keep-sock",
      TOKENIZERS_PARALLELISM: "keep",
    });
    expect(env).toEqual({ PATH: "p", HOME: "h", OPENAI_BASE_URL: "keep-url", AWS_REGION: "keep-region", SSH_AUTH_SOCK: "keep-sock", TOKENIZERS_PARALLELISM: "keep" });
    expect(isProviderSecretName("OPENROUTER_API_KEY")).toBe(true);
    expect(isProviderSecretName("NODE_OPTIONS")).toBe(false);
  });

  it("lets named variables through with KINGAGENT_ENV_ALLOW", async () => {
    const { scrubbedEnv } = await import("../src/main/childEnv");
    const env = scrubbedEnv({ KINGAGENT_ENV_ALLOW: " gh_token , NPM_TOKEN", GH_TOKEN: "g", NPM_TOKEN: "n", AWS_SESSION_TOKEN: "x" });
    expect(env).toEqual({ KINGAGENT_ENV_ALLOW: " gh_token , NPM_TOKEN", GH_TOKEN: "g", NPM_TOKEN: "n" });
  });

  it("keeps the system's own variables", async () => {
    const { isSecretName } = await import("../src/main/childEnv");
    for (const name of ["PATH", "Path", "PATHEXT", "SystemRoot", "ComSpec", "TEMP", "USERPROFILE", "APPDATA", "PSModulePath", "NODE_OPTIONS", "TERM", "LANG", "PWD"]) {
      expect(isSecretName(name), name).toBe(false);
    }
  });

  it("keeps Arabic and emoji output intact", async () => {
    const { runShellCommand } = await import("../src/main/commandRunner");
    const cmd = process.platform === "win32" ? 'Write-Output "مرحبا بالعالم 😀"' : 'printf "مرحبا بالعالم 😀\\n"';
    const res = await runShellCommand(cmd, os.tmpdir());
    expect(res.output).toContain("مرحبا بالعالم 😀");
    expect(res.output).not.toContain("\uFFFD");
  }, 30_000);
  it("does not pass provider keys to agent commands", async () => {
    const { runShellCommand } = await import("../src/main/commandRunner");
    process.env.OPENAI_API_KEY = "should-not-leak";
    try {
      const cmd = process.platform === "win32" ? 'Write-Output "[$env:OPENAI_API_KEY]"' : 'echo "[$OPENAI_API_KEY]"';
      const res = await runShellCommand(cmd, os.tmpdir());
      expect(res.output).toContain("[]");
      expect(res.output).not.toContain("should-not-leak");
    } finally {
      delete process.env.OPENAI_API_KEY;
    }
  }, 30_000);
});

describe("parsers", () => {
  it("parses git porcelain status", () => {
    const s = parseStatus("## main...origin/main [ahead 2, behind 1]\n M src/a.ts\n?? new.txt\nR  old.ts -> new.ts\n");
    expect(s).toMatchObject({ branch: "main", ahead: 2, behind: 1 });
    expect(s.files.map((f) => f.path)).toEqual(["src/a.ts", "new.txt", "new.ts"]);
  });
  it("matches globs", () => {
    expect(globToRegExp("*.ts").test("src/deep/a.ts")).toBe(true);
    expect(globToRegExp("src/**/*.ts").test("src/a.ts")).toBe(true);
    expect(globToRegExp("src/**/*.ts").test("lib/a.ts")).toBe(false);
    expect(globToRegExp("*.{js,ts}").test("a.js")).toBe(true);
  });
  it("accumulates streamed OpenAI-style tool calls", () => {
    const acc = new ChunkAccumulator();
    const { events, rest } = splitSse(
      'data: {"choices":[{"delta":{"content":"Hi"}}]}\n' +
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"read_","arguments":"{\\"pa"}}]}}]}\n' +
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"file","arguments":"th\\":\\"a\\"}"}}]},"finish_reason":"tool_calls"}]}\n' +
        "data: [DONE]\npartial",
    );
    expect(rest).toBe("partial");
    let text = "";
    for (const e of events) if (e !== "[DONE]") acc.push(JSON.parse(e), (d) => (text += d), () => {});
    expect(text).toBe("Hi");
    expect(acc.toolCalls()).toEqual([{ id: "c1", type: "function", function: { name: "read_file", arguments: '{"path":"a"}' } }]);
    expect(parseToolArguments("{bad")).toEqual({ __invalid_json: "{bad" });
  });
  it("keeps Gemini thought signatures (extra_content) on tool calls", () => {
    const acc = new ChunkAccumulator();
    acc.push(
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "g1",
                  function: { name: "read_file", arguments: '{"path":"a"}' },
                  extra_content: { google: { thought_signature: "SIG" } },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      },
      () => {},
      () => {},
    );
    expect(acc.toolCalls()).toEqual([
      {
        id: "g1",
        type: "function",
        function: { name: "read_file", arguments: '{"path":"a"}' },
        extra_content: { google: { thought_signature: "SIG" } },
      },
    ]);
  });
  it("maps Claude Code stream-json events", () => {
    const seen: string[] = [];
    const cb = {
      onText: (d: string) => seen.push(`text:${d.trim()}`),
      onThinking: () => {},
      onUsage: (i: number, o: number) => seen.push(`usage:${i}/${o}`),
      onNotice: () => {},
      onExternalTool: (e: { phase: string; name: string }) => seen.push(`${e.phase}:${e.name}`),
    };
    expect(handleCliEvent('{"type":"system","subtype":"init","session_id":"abc"}', cb).sessionId).toBe("abc");
    handleCliEvent('{"type":"assistant","message":{"content":[{"type":"text","text":"ok"},{"type":"tool_use","id":"t1","name":"Read","input":{}}]}}', cb);
    handleCliEvent('{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"x"}]}}', cb);
    const r = handleCliEvent('{"type":"result","is_error":false,"result":"done","usage":{"input_tokens":5,"output_tokens":7}}', cb);
    expect(r.result).toEqual({ isError: false, text: "done" });
    expect(seen).toEqual(["text:ok", "start:Read", "end:", "usage:5/7"]);
  });
  it("renders MCP results", () => {
    expect(renderToolResult({ content: [{ type: "text", text: "a" }, { type: "image", mimeType: "image/png" }] })).toEqual({
      text: "a\n[image image/png omitted]",
      isError: false,
    });
    expect(renderToolResult({ content: [], structuredContent: { k: 1 }, isError: true }).isError).toBe(true);
  });
});

describe("REA integration", () => {
  it("launches the bundled REA package on Electron's runtime", () => {
    const launch = resolveLaunch({
      id: "rea",
      name: "REA",
      command: REA_BUNDLED_COMMAND,
      args: ["mcp"],
      enabled: true,
      disabledTools: [],
      toolPermissions: {},
      startupTimeoutMs: 1000,
    });
    expect(launch.command).toBe(process.execPath);
    expect(launch.args[0]).toMatch(/rea-agents[\\/]scripts[\\/]rea\.mjs$/);
    expect(launch.args[1]).toBe("mcp");
    expect(launch.env.ELECTRON_RUN_AS_NODE).toBe("1");
  });
  it("passes other servers through unchanged", () => {
    const launch = resolveLaunch({ id: "x", name: "x", command: "npx", args: ["-y", "pkg"], enabled: true, disabledTools: [], toolPermissions: {}, startupTimeoutMs: 1 });
    expect(launch).toEqual({ command: "npx", args: ["-y", "pkg"], env: {} });
  });
  it("mentions REA in the system prompt only when its tools are available", async () => {
    const summary = await summarizeProject(dir);
    const base = { summary, mode: "manual" as const, runsOwnTools: false, platform: "win32" as const };
    expect(buildSystemPrompt({ ...base, reaAvailable: true })).toContain("mcp__rea__");
    expect(buildSystemPrompt({ ...base, reaAvailable: false })).not.toContain("mcp__rea__");
    expect(buildSystemPrompt({ ...base, mode: "plan", reaAvailable: false })).toContain("Plan mode");
  });
});

describe("session list", () => {
  it("lists sessions from small meta files and rebuilds missing or outdated ones", async () => {
    const { SessionStore } = await import("../src/main/sessions");
    const sdir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-sessions-"));
    try {
      const store = new SessionStore(sdir);
      const a = store.create("C:/proj/A", "p", "manual");
      const b = store.create("C:/proj/B", "p", "plan");
      a.title = "First";
      a.transcript.push({ kind: "user", text: "x".repeat(100_000), at: a.createdAt });
      store.save(a);
      expect(fs.existsSync(path.join(sdir, `${a.id}.meta.json`))).toBe(true);
      expect(fs.statSync(path.join(sdir, `${a.id}.meta.json`)).size).toBeLessThan(1_000);

      expect(store.list("c:/proj/a").map((m) => m.title)).toEqual(["First"]);
      expect(store.list().map((m) => m.id).sort()).toEqual([a.id, b.id].sort());
      expect(Object.keys(store.list("C:/proj/A")[0]!)).not.toContain("transcript");

      // A session from before meta files existed is listed and gets one.
      fs.rmSync(path.join(sdir, `${b.id}.meta.json`));
      expect(store.list("C:/proj/B").map((m) => m.id)).toEqual([b.id]);
      expect(fs.existsSync(path.join(sdir, `${b.id}.meta.json`))).toBe(true);

      // A meta file older than its session file (crash between the two writes) is not trusted.
      const metaPath = path.join(sdir, `${a.id}.meta.json`);
      const old = new Date(Date.now() - 60_000);
      fs.writeFileSync(metaPath, JSON.stringify({ ...store.list("C:/proj/A")[0], title: "Stale" }));
      fs.utimesSync(metaPath, old, old);
      expect(store.list("C:/proj/A").map((m) => m.title)).toEqual(["First"]);

      store.delete(a.id);
      expect(fs.existsSync(metaPath)).toBe(false);
      expect(store.list().map((m) => m.id)).toEqual([b.id]);
    } finally {
      fs.rmSync(sdir, { recursive: true, force: true });
    }
  });
});

describe("project instructions (AGENTS.md)", () => {
  it("reads AGENTS.md, KINGAGENT.md and CLAUDE.md from the root into the system prompt", async () => {
    const { readProjectInstructions, INSTRUCTIONS_LIMIT } = await import("../src/main/workspace");
    const pdir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-instr-"));
    try {
      expect(await readProjectInstructions(pdir)).toEqual([]);
      fs.writeFileSync(path.join(pdir, "AGENTS.md"), "\uFEFF# Rules\nRun `npm test` before reporting.\n");
      fs.writeFileSync(path.join(pdir, "CLAUDE.md"), "Use tabs.");
      fs.mkdirSync(path.join(pdir, "AGENTS.md.d"));
      const found = await readProjectInstructions(pdir);
      expect(found.map((f) => f.file)).toEqual(["AGENTS.md", "CLAUDE.md"]);
      expect(found[0]!.text.startsWith("# Rules")).toBe(true);

      const summary = await summarizeProject(pdir);
      const prompt = buildSystemPrompt({ summary, mode: "manual", reaAvailable: false, runsOwnTools: false, platform: "win32", instructions: found });
      expect(prompt).toContain("## Project instructions");
      expect(prompt).toContain("### AGENTS.md\n# Rules\nRun `npm test` before reporting.");
      expect(prompt).toContain("### CLAUDE.md\nUse tabs.");
      expect(prompt.indexOf("## Rules")).toBeLessThan(prompt.indexOf("## Project instructions"));
      expect(buildSystemPrompt({ summary, mode: "manual", reaAvailable: false, runsOwnTools: false, platform: "win32" })).not.toContain("Project instructions");

      // Long files are cut at the shared limit; non-UTF-8 files are skipped.
      fs.writeFileSync(path.join(pdir, "AGENTS.md"), "a".repeat(INSTRUCTIONS_LIMIT + 500));
      fs.writeFileSync(path.join(pdir, "KINGAGENT.md"), Buffer.from([0xc7, 0xe1, 0x0a]));
      const capped = await readProjectInstructions(pdir);
      expect(capped).toHaveLength(1);
      expect(capped[0]).toMatchObject({ file: "AGENTS.md", truncated: true });
      expect(capped[0]!.text).toHaveLength(INSTRUCTIONS_LIMIT);
    } finally {
      fs.rmSync(pdir, { recursive: true, force: true });
    }
  });
});
