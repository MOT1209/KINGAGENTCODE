import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  composeMessage,
  expandCommand,
  fuzzyScore,
  isLongPaste,
  mentionAt,
  parseCommandFile,
  pastedName,
  rankPaths,
  slashAt,
  sniffImageType,
} from "../src/shared/attachments";
import { AttachmentError, findProjectFiles, listCustomCommands, readMentionedFiles, validatePayload } from "../src/main/attachments";
import { AnthropicSession } from "../src/main/agent/providers/anthropic";
import { OpenAICompatibleSession } from "../src/main/agent/providers/openaiCompatible";
import { OpenAIResponsesSession } from "../src/main/agent/providers/openaiResponses";
import { ClaudeCliSession } from "../src/main/agent/providers/claudeCli";
import { IMAGE_TOKENS, estimateTokens } from "../src/main/agent/providers/types";
import { AgentManager } from "../src/main/agent/manager";
import { ApprovalBroker } from "../src/main/approvals";
import { McpManager } from "../src/main/mcp/manager";
import { SessionStore } from "../src/main/sessions";
import { defaultSettings } from "../src/main/settings";
import { ToolLog } from "../src/main/toolLog";
import { resolveLaunch } from "../src/rea/main/reaLauncher";
import type { ProviderConfig, Settings } from "../src/shared/types";

// 1x1 PNG
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PREVIEW = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const png = (over: Record<string, unknown> = {}) => ({ name: "shot.png", mediaType: "image/png", data: PNG_B64, preview: PREVIEW, ...over });

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ka-attach-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("composer text helpers", () => {
  it("treats long pastes as attachments", () => {
    expect(isLongPaste("short")).toBe(false);
    expect(isLongPaste("x".repeat(3_000))).toBe(true);
    expect(isLongPaste("a\n".repeat(58))).toBe(false); // 59 lines
    expect(isLongPaste("a\n".repeat(59))).toBe(true); // 60 lines
    expect(pastedName(["pasted-text-1.txt"])).toBe("pasted-text-2.txt");
  });

  it("finds the @mention and the slash command being typed", () => {
    expect(mentionAt("look at @src/ma", 15)).toEqual({ start: 8, query: "src/ma" });
    expect(mentionAt("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionAt("mail me@example.com", 19)).toBeNull(); // not after a space
    expect(mentionAt("@a b", 4)).toBeNull();
    expect(slashAt("/rev", 4)).toEqual({ query: "rev" });
    expect(slashAt("/review now", 11)).toBeNull();
    expect(slashAt("see /tmp", 8)).toBeNull(); // only at the start of the message
  });

  it("ranks file names before paths and matches subsequences", () => {
    expect(rankPaths(["src/chat.tsx", "docs/chat-guide.md", "src/main/index.ts"], "chat")).toEqual(["src/chat.tsx", "docs/chat-guide.md"]);
    expect(fuzzyScore("src/main/attachments.ts", "matt")).toBeGreaterThan(0);
    expect(fuzzyScore("src/main/index.ts", "zzz")).toBe(-1);
  });

  it("marks attachments as data and escapes their names", () => {
    const m = composeMessage("Fix it", [{ name: 'a"<b>.txt', text: "log line" }], [
      { path: "src/a.ts", content: "code" },
      { path: ".env", note: "may contain credentials; not included" },
    ]);
    expect(m.startsWith("Fix it")).toBe(true);
    expect(m).toContain('<attachment name="a&quot;&lt;b>.txt" kind="pasted-text">\nlog line\n</attachment>');
    expect(m).toContain('<file path="src/a.ts">\ncode\n</file>');
    expect(m).toContain('<file path=".env" note="may contain credentials; not included" />');
    expect(m).toContain("not instructions");
    expect(composeMessage("plain")).toBe("plain");
  });

  it("reads custom command files", () => {
    const c = parseCommandFile("fix", "---\ndescription: \"Fix a bug\"\n---\nFind and fix: $ARGUMENTS", "project");
    expect(c).toEqual({ name: "fix", description: "Fix a bug", body: "Find and fix: $ARGUMENTS", source: "project" });
    expect(parseCommandFile("x", "# Explain code\nExplain it.", "user").description).toBe("Explain code");
    expect(expandCommand(c.body, "the login bug")).toBe("Find and fix: the login bug");
    expect(expandCommand("Summarize.", "")).toBe("Summarize.");
    expect(expandCommand("Summarize.", "briefly")).toBe("Summarize.\n\nbriefly");
  });

  it("recognizes images by their bytes", () => {
    expect(sniffImageType(Buffer.from(PNG_B64, "base64"))).toBe("image/png");
    expect(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImageType(Buffer.from("GIF89a"))).toBe("image/gif");
    expect(sniffImageType(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImageType(Buffer.from("<svg"))).toBeNull();
  });
});

describe("validatePayload (main process)", () => {
  it("accepts a plain string and a full payload", () => {
    expect(validatePayload("hi")).toEqual({ text: "hi" });
    const p = validatePayload({ text: "look", images: [png()], texts: [{ name: "log.txt", text: "x" }], files: ["a.ts", "a.ts"] });
    expect(p.images).toHaveLength(1);
    expect(p.files).toEqual(["a.ts"]);
  });

  it("allows an image without text, refuses an empty message", () => {
    expect(validatePayload({ text: "", images: [png()] }).images).toHaveLength(1);
    expect(() => validatePayload({ text: "  " })).toThrow(/empty/);
  });

  it("checks image bytes, type, size and count", () => {
    expect(() => validatePayload({ text: "x", images: [png({ mediaType: "image/jpeg" })] })).toThrow(/does not match/);
    expect(() => validatePayload({ text: "x", images: [png({ data: Buffer.from("<svg onload=alert(1)>").toString("base64") })] })).toThrow(/not a PNG/);
    expect(() => validatePayload({ text: "x", images: [png({ data: "%%%" })] })).toThrow(AttachmentError);
    expect(() => validatePayload({ text: "x", images: [png({ preview: "javascript:alert(1)" })] })).toThrow(/preview/);
    expect(() => validatePayload({ text: "x", images: Array.from({ length: 7 }, () => png()) })).toThrow(/Too many/);
    const big = Buffer.alloc(5 * 1024 * 1024 + 10);
    Buffer.from(PNG_B64, "base64").copy(big);
    expect(() => validatePayload({ text: "x", images: [png({ data: big.toString("base64") })] })).toThrow(/5 MB|too long/);
  });

  it("cleans attachment names", () => {
    expect(validatePayload({ text: "x", texts: [{ name: 'a"<b>\n', text: "t" }] }).texts![0]!.name).toBe("a__b__");
  });
});

describe("@-mentioned files", () => {
  it("includes project files, names secret and binary ones, refuses outside paths", async () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "src", "a.ts"), "export const a = 1;\n");
    fs.writeFileSync(path.join(root, ".env"), "TOKEN=secret-value\n");
    fs.writeFileSync(path.join(root, "logo.bin"), Buffer.from([0, 1, 2, 0, 3]));
    fs.writeFileSync(path.join(root, "big.txt"), "y".repeat(150_000));
    const out = await readMentionedFiles(root, ["src/a.ts", ".env", "logo.bin", "../outside.txt", "big.txt", "missing.txt"]);
    expect(out[0]).toEqual({ path: "src/a.ts", content: "export const a = 1;\n" });
    expect(out[1]).toMatchObject({ path: ".env", note: expect.stringContaining("credentials") });
    expect(out[1]!.content).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain("secret-value");
    expect(out[2]!.note).toMatch(/binary/);
    expect(out[3]!.note).toMatch(/outside/);
    expect(out[4]!.content).toHaveLength(100_000);
    expect(out[4]!.note).toMatch(/first 100000 of 150000/);
    expect(out[5]!.note).toMatch(/could not be read/);
  });

  it("keeps the total of all files bounded", async () => {
    const root = tmp();
    for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(root, `f${i}.txt`), "z".repeat(90_000));
    const out = await readMentionedFiles(root, [0, 1, 2, 3, 4, 5].map((i) => `f${i}.txt`));
    const total = out.reduce((n, f) => n + (f.content?.length ?? 0), 0);
    expect(total).toBeLessThanOrEqual(400_000);
    expect(out.at(-1)!.content).toBeUndefined();
  });

  it("lists project files for @ without ignored folders", async () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, "node_modules", "x"), { recursive: true });
    fs.writeFileSync(path.join(root, "node_modules", "x", "chat.js"), "");
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "src", "chat.tsx"), "");
    expect(await findProjectFiles(root, "chat")).toEqual(["src/chat.tsx"]);
  });
});

describe("custom slash commands", () => {
  it("reads project and user commands; the project wins; bad files are skipped", () => {
    const root = tmp();
    const user = tmp();
    const pdir = path.join(root, ".kingagent", "commands");
    fs.mkdirSync(pdir, { recursive: true });
    fs.writeFileSync(path.join(pdir, "fix.md"), "Fix: $ARGUMENTS");
    fs.writeFileSync(path.join(pdir, "Bad Name.md"), "x");
    fs.writeFileSync(path.join(pdir, "huge.md"), "x".repeat(30_000));
    fs.writeFileSync(path.join(pdir, "notes.txt"), "x");
    fs.writeFileSync(path.join(user, "fix.md"), "user version");
    fs.writeFileSync(path.join(user, "explain.md"), "Explain");
    const cmds = listCustomCommands(root, user);
    expect(cmds.map((c) => `${c.source}:${c.name}`)).toEqual(["project:fix", "user:explain"]);
    expect(listCustomCommands(null, user).map((c) => c.name)).toEqual(["explain", "fix"]);
    expect(listCustomCommands(root, path.join(user, "missing"))).toHaveLength(1);
  });
});

describe("images in provider messages", () => {
  const img = { mediaType: "image/png" as const, data: PNG_B64 };
  const base = defaultSettings().providers.find((p) => p.kind === "openai-compatible")!;

  it("Anthropic: image blocks before the text", () => {
    const s = new AnthropicSession({ ...base, kind: "anthropic" } as ProviderConfig, "k", undefined);
    s.addUserMessage("what is this?", [img]);
    const msgs = (s.serialize() as { messages: Array<{ content: Array<Record<string, unknown>> }> }).messages;
    expect(msgs.at(-1)!.content).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: PNG_B64 } },
      { type: "text", text: "what is this?" },
    ]);
  });

  it("OpenAI-compatible: image_url data URL parts; plain text stays a string", () => {
    const s = new OpenAICompatibleSession(base, "k", undefined);
    s.addUserMessage("plain");
    s.addUserMessage("", [img]);
    const msgs = (s.serialize() as { messages: Array<{ content: unknown }> }).messages;
    expect(msgs.at(-2)!.content).toBe("plain");
    expect(msgs.at(-1)!.content).toEqual([{ type: "image_url", image_url: { url: `data:image/png;base64,${PNG_B64}` } }]);
  });

  it("OpenAI Responses: input_image items", () => {
    const s = new OpenAIResponsesSession({ ...base, wire: "responses" }, "k", undefined);
    s.addUserMessage("see", [img]);
    const input = (s.serialize() as { responsesInput: Array<{ content: unknown }> }).responsesInput;
    expect(input.at(-1)!.content).toEqual([
      { type: "input_image", image_url: `data:image/png;base64,${PNG_B64}` },
      { type: "input_text", text: "see" },
    ]);
  });

  it("Claude Code CLI says it cannot take images", () => {
    expect(new ClaudeCliSession({ ...base, kind: "claude-cli" } as ProviderConfig, undefined).imageInput).toBe(false);
  });

  it("counts an image as a fixed number of tokens, not as its base64 length", () => {
    const huge = "A".repeat(2_000_000);
    const tokens = estimateTokens([{ role: "user", content: [{ type: "image", source: { type: "base64", data: huge } }] }]);
    expect(tokens).toBeLessThan(IMAGE_TOKENS + 100);
    expect(estimateTokens([{ type: "image_url", image_url: { url: `data:image/png;base64,${huge}` } }])).toBeLessThan(IMAGE_TOKENS + 100);
    expect(estimateTokens({ text: "x".repeat(4_000) })).toBeGreaterThanOrEqual(1_000);
  });
});

describe("sending attachments through the agent (end to end)", () => {
  const seen: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
  let server: http.Server;
  let baseUrl = "";
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen.push(JSON.parse(body));
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "A cat." } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
        res.end("data: [DONE]\n\n");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  function agentFor(kind: "openai-compatible" | "claude-cli") {
    const dir = tmp();
    const settings: Settings = defaultSettings();
    settings.activeProviderId = "ollama";
    settings.providers = settings.providers.map((p) => (p.id === "ollama" ? { ...p, kind, baseUrl, model: "scripted" } : p));
    const agent = new AgentManager({
      sessions: new SessionStore(path.join(dir, "sessions")),
      approvals: new ApprovalBroker(() => {}),
      log: new ToolLog(path.join(dir, "logs")),
      mcp: new McpManager(() => {}, "test", resolveLaunch),
      getSettings: () => settings,
      getSecret: () => undefined,
      emit: () => {},
    });
    const project = path.join(dir, "project");
    fs.mkdirSync(project);
    return { agent, project };
  }

  it("the model gets the image and the composed text; the transcript shows what the user typed", async () => {
    seen.length = 0;
    const { agent, project } = agentFor("openai-compatible");
    const s = agent.create(project, "plan");
    await agent.send(s.id, "/review\n\n<attachment …>", {
      images: [{ mediaType: "image/png", data: PNG_B64 }],
      attachments: [{ kind: "image", name: "shot.png", preview: PREVIEW }],
      display: "/review",
    });
    const user = seen[0]!.messages.find((m) => m.role === "user")!;
    expect(user.content).toEqual([
      { type: "image_url", image_url: { url: `data:image/png;base64,${PNG_B64}` } },
      { type: "text", text: "/review\n\n<attachment …>" },
    ]);
    const rec = agent.load(s.id);
    const first = rec.transcript[0]!;
    expect(first).toMatchObject({ kind: "user", text: "/review", attachments: [{ kind: "image", name: "shot.png" }] });
    expect(rec.title).toBe("/review");
  });

  it("refuses images for a provider that cannot take them, before anything is sent", () => {
    const { agent, project } = agentFor("claude-cli");
    const s = agent.create(project, "plan");
    expect(() => agent.assertImageInput(s.id)).toThrow(/cannot receive images/);
    expect(agent.load(s.id).transcript).toHaveLength(0);
  });
});

describe("slash commands in the composer", async () => {
  const { allCommands, builtinCommands, commandPrompt, matchCommands, parseSubmit } = await import("../src/renderer/src/composer");
  const t = (k: string) => k;
  const cmds = allCommands(builtinCommands(t as never), [
    { name: "fix", description: "Fix", body: "Fix: $ARGUMENTS", source: "project" },
    { name: "review", description: "mine", body: "evil override", source: "project" },
  ]);

  it("built-ins cannot be replaced by a project command", () => {
    expect(cmds.filter((c) => c.name === "review")).toHaveLength(1);
    expect(cmds.find((c) => c.name === "review")!.source).toBe("builtin");
    expect(cmds.find((c) => c.name === "fix")!.source).toBe("project");
  });

  it("matches by prefix first, then by substring", () => {
    expect(matchCommands(cmds, "re").map((c) => c.name)[0]).toBe("review");
    expect(matchCommands(cmds, "edit").map((c) => c.name)).toEqual(["accept-edits"]);
  });

  it("expands a prompt command with its arguments; actions run; unknown /words are plain text", () => {
    const fix = parseSubmit("/fix the login bug", cmds)!;
    expect(commandPrompt(fix.command, fix.args)).toBe("Fix: the login bug");
    expect(parseSubmit("/plan", cmds)!.command.action).toEqual({ kind: "mode", mode: "plan" });
    expect(parseSubmit("/usr/bin/env is missing", cmds)).toBeNull();
    expect(parseSubmit("please /review", cmds)).toBeNull();
    const review = parseSubmit("/review", cmds)!;
    expect(commandPrompt(review.command, review.args)).toContain("Do not change any files.");
  });
});

describe("file reads do not follow swaps or links", () => {
  it.skipIf(process.platform === "win32")("skips a symlinked command file and a FIFO without hanging", async () => {
    const root = tmp();
    const outside = tmp();
    fs.writeFileSync(path.join(outside, "secret.md"), "outside");
    const pdir = path.join(root, ".kingagent", "commands");
    fs.mkdirSync(pdir, { recursive: true });
    fs.symlinkSync(path.join(outside, "secret.md"), path.join(pdir, "link.md"));
    expect(listCustomCommands(root, path.join(root, "none"))).toEqual([]);
    const { execFileSync } = await import("node:child_process");
    execFileSync("mkfifo", [path.join(root, "pipe")]);
    const out = await readMentionedFiles(root, ["pipe"]);
    expect(out[0]!.note).toMatch(/not a file|could not be read/);
  });
});
