import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { composeMessage, parseSkillFile, skillAt } from "../src/shared/attachments";
import { listSkills, loadSkills, validatePayload } from "../src/main/attachments";
import { cleanTitle, canTitle } from "../src/main/agent/titles";
import { foldTurns, formatDuration } from "../src/renderer/src/transcriptFold";
import { hitTest, type Shape } from "../src/renderer/src/annotate";
import { AgentManager } from "../src/main/agent/manager";
import { ApprovalBroker } from "../src/main/approvals";
import { McpManager } from "../src/main/mcp/manager";
import { SessionStore } from "../src/main/sessions";
import { defaultSettings } from "../src/main/settings";
import { ToolLog } from "../src/main/toolLog";
import { resolveLaunch } from "../src/rea/main/reaLauncher";
import type { AgentEvent, ProviderConfig, Settings, TranscriptItem } from "../src/shared/types";

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ka-stage2-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const writeSkill = (dir: string, folder: string, text: string) => {
  fs.mkdirSync(path.join(dir, folder), { recursive: true });
  fs.writeFileSync(path.join(dir, folder, "SKILL.md"), text);
};

describe("$ skills", () => {
  it("parses SKILL.md front matter", () => {
    expect(parseSkillFile("grill-me", "---\nname: grill-me\ndescription: Interview the user\n---\n# Grill\nAsk questions.")).toEqual({
      name: "grill-me",
      description: "Interview the user",
      body: "# Grill\nAsk questions.",
    });
    expect(parseSkillFile("x", "# Review code\nSteps").description).toBe("Review code");
  });

  it("finds the $skill being typed", () => {
    expect(skillAt("use $gri", 8)).toEqual({ start: 4, query: "gri" });
    expect(skillAt("$", 1)).toEqual({ start: 0, query: "" });
    expect(skillAt("costs 5$", 8)).toBeNull();
    expect(skillAt("price $5 now", 12)).toBeNull();
  });

  it("lists project (.kingagent, .claude) and user skills; the project wins; links and bad folders are skipped", () => {
    const root = tmp();
    const user = tmp();
    writeSkill(path.join(root, ".kingagent", "skills"), "review", "---\ndescription: Project review\n---\nBody A");
    writeSkill(path.join(root, ".claude", "skills"), "docs", "---\ndescription: Claude docs skill\n---\nBody B");
    writeSkill(user, "review", "---\ndescription: User review\n---\nBody C");
    writeSkill(user, "grill-me", "---\ndescription: Grill\n---\nBody D");
    writeSkill(user, "Bad Name", "x");
    fs.mkdirSync(path.join(user, "empty"));
    if (process.platform !== "win32") {
      const outside = tmp();
      writeSkill(outside, "evil", "secret instructions");
      fs.symlinkSync(path.join(outside, "evil"), path.join(user, "evil"));
    }
    const list = listSkills(root, user);
    expect(list.map((s) => `${s.source}:${s.name}:${s.description}`)).toEqual([
      "project:review:Project review",
      "project:docs:Claude docs skill",
      "user:grill-me:Grill",
    ]);
    const loaded = loadSkills(root, user, ["review", "grill-me", "missing"]);
    expect(loaded.map((k) => [k.name, k.body, k.dir])).toEqual([
      ["review", "Body A", ".kingagent/skills/review"],
      ["grill-me", "Body D", path.join(user, "grill-me")],
    ]);
  });


  it("discovers bundled skills last; project and user skills win", () => {
    const root = tmp();
    const user = tmp();
    const bundled = tmp();
    writeSkill(bundled, "design-hillclimb", "---\ndescription: Bundled design\n---\nBundled body");
    writeSkill(bundled, "review", "---\ndescription: Bundled review\n---\nBundled review body");
    writeSkill(user, "review", "---\ndescription: User review\n---\nUser body");
    const list = listSkills(root, user, bundled);
    expect(list.map((s) => `${s.source}:${s.name}`)).toEqual(["user:review", "bundled:design-hillclimb"]);
    expect(loadSkills(root, user, ["design-hillclimb"], bundled)[0]?.body).toBe("Bundled body");
  });

  it("ships the bundled design-hillclimb and delegate skills with attribution", () => {
    const bundled = path.join(__dirname, "..", "skills");
    const names = listSkills(null, tmp(), bundled).map((s) => s.name);
    expect(names).toContain("design-hillclimb");
    expect(names).toContain("claude-delegate");
    expect(names).toContain("delegate-setup");
    expect(names.length).toBe(23);
    expect(fs.existsSync(path.join(bundled, "LICENSE-amElnagdy.txt"))).toBe(true);
    expect(fs.existsSync(path.join(bundled, "ATTRIBUTION.md"))).toBe(true);
  });

  it("puts chosen skills before the request, as instructions to follow", () => {
    const m = composeMessage("Plan the trip", [], [], [{ name: "grill-me", dir: "skills/grill-me", body: "Ask one question at a time." }]);
    expect(m.indexOf("<skill")).toBeLessThan(m.indexOf("Plan the trip"));
    expect(m).toContain('<skill name="grill-me" folder="skills/grill-me">\nAsk one question at a time.\n</skill>');
    expect(m).toContain("follow their instructions");
  });

  it("validates skill names from the renderer", () => {
    expect(validatePayload({ text: "x", skills: ["grill-me", "grill-me"] }).skills).toEqual(["grill-me"]);
    expect(() => validatePayload({ text: "x", skills: ["../../etc"] })).toThrow(/skill/);
    expect(() => validatePayload({ text: "x", skills: ["a", "b", "c", "d", "e", "f"] })).toThrow(/Too many/);
  });
});

describe("Worked for … (folding a finished turn)", () => {
  const at = "2026-12-10T00:00:00Z";
  const tool = (id: string): TranscriptItem => ({ kind: "tool", id, name: "read_file", input: {}, status: "ok", at }) as unknown as TranscriptItem;

  it("folds the turn's tools and reasoning behind one line at the first of them", () => {
    const items: TranscriptItem[] = [
      { kind: "user", text: "q1", at },
      { kind: "thinking", text: "hmm", at },
      tool("a"),
      { kind: "assistant", text: "partial", at },
      tool("b"),
      { kind: "notice", level: "warn", text: "careful", at },
      { kind: "assistant", text: "answer", at },
      { kind: "worked", ms: 7400, at },
      { kind: "user", text: "q2", at },
      { kind: "assistant", text: "quick", at },
      { kind: "worked", ms: 900, at },
    ];
    const { lineAt, folded } = foldTurns(items);
    expect([...lineAt]).toEqual([
      [1, 7],
      [10, 10],
    ]);
    expect([...folded.keys()]).toEqual([1, 2, 4]); // answers and the warning stay visible
  });

  it("does not fold a turn that is still running", () => {
    const { lineAt, folded } = foldTurns([{ kind: "user", text: "q", at }, tool("a")]);
    expect(lineAt.size + folded.size).toBe(0);
  });

  it("formats durations", () => {
    expect(formatDuration(7400)).toBe("7.4s");
    expect(formatDuration(42_000)).toBe("42s");
    expect(formatDuration(125_000)).toBe("2m 5s");
  });
});

describe("image annotation", () => {
  const measure = (s: Extract<Shape, { type: "text" }>) => s.text.length * s.size * 0.6;
  const shapes: Shape[] = [
    { type: "pen", color: "red", width: 4, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] },
    { type: "arrow", color: "blue", width: 4, from: { x: 0, y: 100 }, to: { x: 100, y: 200 } },
    { type: "text", color: "white", size: 20, at: { x: 300, y: 300 }, text: "here" },
    { type: "text", color: "white", size: 20, at: { x: 300, y: 400 }, text: "هنا" },
  ];
  it("erases the topmost mark under the pointer", () => {
    expect(hitTest(shapes, { x: 50, y: 3 }, 6, measure)).toBe(0);
    expect(hitTest(shapes, { x: 50, y: 150 }, 6, measure)).toBe(1);
    expect(hitTest(shapes, { x: 310, y: 310 }, 6, measure)).toBe(2);
    expect(hitTest(shapes, { x: 310, y: 410 }, 6, measure)).toBe(3); // Arabic text is placed rightwards from the click too
    expect(hitTest(shapes, { x: 600, y: 600 }, 6, measure)).toBe(-1);
  });
});

describe("conversation titles", () => {
  it("cleans the model's reply", () => {
    expect(cleanTitle('"Fix login redirect."')).toBe("Fix login redirect");
    expect(cleanTitle("Title: Ping request\nextra")).toBe("Ping request");
    expect(cleanTitle("<think>hmm</think>\n**إصلاح خطأ الدخول**")).toBe("إصلاح خطأ الدخول");
    expect(cleanTitle("   ")).toBeNull();
    const base = defaultSettings().providers[0]!;
    expect(canTitle({ ...base, kind: "claude-cli" } as ProviderConfig)).toBe(false);
    expect(canTitle({ ...base, kind: "acp-agent" } as ProviderConfig)).toBe(false);
  });

  describe("end to end", () => {
    let server: http.Server;
    let baseUrl = "";
    const systems: string[] = [];
    beforeAll(async () => {
      server = http.createServer((req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const msgs = (JSON.parse(body) as { messages: Array<{ role: string; content: string }> }).messages;
          const system = msgs.find((m) => m.role === "system")?.content ?? "";
          systems.push(system);
          const reply = system.startsWith("You name conversations") ? '"Pong request."' : "Pong!";
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
          res.end("data: [DONE]\n\n");
        });
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    });
    afterAll(() => new Promise<void>((r) => server.close(() => r())));

    it("names the session after the first answer, once, and records how long the turn took", async () => {
      const dir = tmp();
      const settings: Settings = defaultSettings();
      settings.activeProviderId = "ollama";
      settings.providers = settings.providers.map((p) => (p.id === "ollama" ? { ...p, baseUrl, model: "scripted" } : p));
      const events: AgentEvent[] = [];
      const agent = new AgentManager({
        autoTitles: true,
        sessions: new SessionStore(path.join(dir, "sessions")),
        approvals: new ApprovalBroker(() => {}),
        log: new ToolLog(path.join(dir, "logs")),
        mcp: new McpManager(() => {}, "test", resolveLaunch),
        getSettings: () => settings,
        getSecret: () => undefined,
        emit: (e) => events.push(e),
      });
      const project = path.join(dir, "project");
      fs.mkdirSync(project);
      const s = agent.create(project, "plan");
      await agent.send(s.id, "ping");
      for (let i = 0; i < 50 && !events.some((e) => e.type === "title"); i++) await new Promise((r) => setTimeout(r, 20));
      expect(events.find((e) => e.type === "title")).toMatchObject({ sessionId: s.id, title: "Pong request" });
      const rec = agent.load(s.id);
      expect(rec.title).toBe("Pong request");
      expect(rec.transcript.at(-1)).toMatchObject({ kind: "worked" });
      expect((rec.transcript.at(-1) as { ms: number }).ms).toBeGreaterThanOrEqual(0);
      const before = systems.length;
      await agent.send(s.id, "again");
      await new Promise((r) => setTimeout(r, 100));
      expect(systems.length - before).toBe(1); // no second title request
      expect(agent.load(s.id).title).toBe("Pong request");
    });
  });
});
