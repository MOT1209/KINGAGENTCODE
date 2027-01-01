// Undo of one turn's file changes: exact bytes back, never over a file the user changed since.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentManager, type TurnGate } from "../src/main/agent/manager";
import { ApprovalBroker } from "../src/main/approvals";
import { CheckpointStore, KEEP_CHECKPOINTS } from "../src/main/checkpoints";
import { McpManager } from "../src/main/mcp/manager";
import { SessionStore } from "../src/main/sessions";
import { defaultSettings } from "../src/main/settings";
import { ToolLog } from "../src/main/toolLog";
import { resolveLaunch } from "../src/rea/main/reaLauncher";
import type { TranscriptItem } from "../src/shared/types";

let settings: ReturnType<typeof defaultSettings>, dir: string, project: string, calls: Array<{ name: string; input: unknown }>, store: CheckpointStore, agent: AgentManager;
const at = (f: string) => path.join(project, f);
const read = (f: string) => fs.readFileSync(at(f), "utf8");

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-undo-"));
  project = path.join(dir, "project");
  fs.mkdirSync(project);
  calls = [];
  store = new CheckpointStore(path.join(dir, "checkpoints"));
  settings = defaultSettings();
  settings.activeProviderId = "ollama";
  // Each task runs the scripted calls once, then ends.
  const gate = (async () => {
    const toolCalls = calls.splice(0).map((c, i) => ({ id: `c${i}`, ...c }));
    return { stop: toolCalls.length ? "tool_use" : "end", toolCalls };
  }) as unknown as TurnGate;
  agent = new AgentManager({
    sessions: new SessionStore(path.join(dir, "sessions")),
    approvals: new ApprovalBroker(() => {}),
    log: new ToolLog(path.join(dir, "logs")),
    mcp: new McpManager(() => {}, "test", resolveLaunch),
    getSettings: () => settings,
    getSecret: () => undefined,
    checkpoints: store,
    emit: () => {},
    turnGate: gate,
  });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const write = (p: string, content: string) => ({ name: "write_file", input: { path: p, content } });
const edit = (p: string, old_string: string, new_string: string) => ({ name: "edit_file", input: { path: p, old_string, new_string } });
type Worked = Extract<TranscriptItem, { kind: "worked" }>;
const worked = (id: string) => agent.load(id).transcript.filter((t): t is Worked => t.kind === "worked");
async function task(id: string, ...c: typeof calls): Promise<string | undefined> {
  calls = c;
  await agent.send(id, "go");
  return worked(id).at(-1)!.checkpoint;
}

describe("undo a turn", () => {
  it("restores edited files byte for byte and removes created ones", async () => {
    fs.writeFileSync(at("a.txt"), "\ufeffone\r\ntwo\r\n");
    const original = fs.readFileSync(at("a.txt"));
    const s = agent.create(project, "acceptEdits");
    const cp = await task(s.id, edit("a.txt", "one", "1"), edit("a.txt", "two", "2"), write("sub/new.txt", "x"));
    expect(read("a.txt")).toBe("\ufeff1\r\n2\r\n");
    expect(await agent.undoTurn(s.id, cp!)).toEqual({ restored: ["a.txt", "sub/new.txt"], changed: [] });
    expect(fs.readFileSync(at("a.txt")).equals(original)).toBe(true);
    expect(fs.existsSync(at("sub/new.txt"))).toBe(false);
    expect(worked(s.id)[0]!.undone).toBe(true);
  });

  it("offers no undo for a turn that changed no file", async () => {
    const s = agent.create(project, "acceptEdits");
    expect(await task(s.id, { name: "list_directory", input: {} })).toBeUndefined();
  });

  it("changes nothing when the user edited a file since, until told to skip it", async () => {
    fs.writeFileSync(at("a.txt"), "a");
    fs.writeFileSync(at("b.txt"), "b");
    const s = agent.create(project, "acceptEdits");
    const cp = (await task(s.id, write("a.txt", "A"), write("b.txt", "B")))!;
    fs.writeFileSync(at("a.txt"), "mine");
    expect(await agent.undoTurn(s.id, cp)).toEqual({ restored: [], changed: ["a.txt"] });
    expect([read("a.txt"), read("b.txt")]).toEqual(["mine", "B"]);
    expect(await agent.undoTurn(s.id, cp, true)).toEqual({ restored: ["b.txt"], changed: ["a.txt"] });
    expect([read("a.txt"), read("b.txt")]).toEqual(["mine", "b"]);
  });

  it("notices a user edit made between two edits of the same turn", async () => {
    fs.writeFileSync(at("a.txt"), "a");
    const turn = store.turn("11111111-1111-4111-8111-111111111111", project);
    await turn.record(at("a.txt"), "A");
    fs.writeFileSync(at("a.txt"), "A plus mine");
    await turn.record(at("a.txt"), "B");
    fs.writeFileSync(at("a.txt"), "B");
    expect(await store.undo("11111111-1111-4111-8111-111111111111", turn.id!, project)).toEqual({ restored: [], changed: ["a.txt"] });
  });

  // Windows gives temp folders short names (RUNNER~1); a link to the folder is the same case.
  it("records the path inside the project when it is reached by another name", async () => {
    const alias = path.join(dir, "alias");
    fs.symlinkSync(project, alias, "junction");
    fs.writeFileSync(at("a.txt"), "a");
    const turn = store.turn("22222222-2222-4222-8222-222222222222", alias);
    await turn.record(path.join(alias, "a.txt"), "A");
    fs.writeFileSync(at("a.txt"), "A");
    expect(await store.undo("22222222-2222-4222-8222-222222222222", turn.id!, alias)).toEqual({ restored: ["a.txt"], changed: [] });
  });

  it("undoes the newest turn first when two turns changed one file", async () => {
    fs.writeFileSync(at("a.txt"), "0");
    const s = agent.create(project, "acceptEdits");
    const first = (await task(s.id, write("a.txt", "1")))!;
    const second = (await task(s.id, write("a.txt", "2")))!;
    expect((await agent.undoTurn(s.id, first)).changed).toEqual(["a.txt"]);
    await agent.undoTurn(s.id, second);
    await agent.undoTurn(s.id, first);
    expect(read("a.txt")).toBe("0");
  });

  it("tells the model about the undo with the next message, once", async () => {
    const s = agent.create(project, "acceptEdits");
    const cp = (await task(s.id, write("a.txt", "A")))!;
    await agent.undoTurn(s.id, cp);
    await task(s.id);
    await task(s.id);
    const users = (agent.load(s.id).native!.state as { messages: Array<{ role: string; content: string }> }).messages.filter((m) => m.role === "user").map((m) => m.content);
    expect(users[1]).toMatch(/undid.*a\.txt[\s\S]*go$/);
    expect(users[2]).toBe("go");
  });

  it("refuses a second undo, a running task and a made-up id", async () => {
    const s = agent.create(project, "acceptEdits");
    const cp = (await task(s.id, write("a.txt", "A")))!;
    const running = agent.send(s.id, "go");
    await expect(agent.undoTurn(s.id, cp)).rejects.toThrow();
    await running;
    await agent.undoTurn(s.id, cp);
    await expect(agent.undoTurn(s.id, cp)).rejects.toThrow();
    await expect(agent.undoTurn(s.id, "../../x")).rejects.toThrow();
  });

  it.skipIf(process.platform === "win32")("does not follow a folder that became a link out of the project", async () => {
    const s = agent.create(project, "acceptEdits");
    const cp = (await task(s.id, write("sub/a.txt", "A")))!;
    const outside = path.join(dir, "outside");
    fs.renameSync(at("sub"), outside);
    fs.symlinkSync(outside, at("sub"));
    expect(await agent.undoTurn(s.id, cp)).toEqual({ restored: [], changed: ["sub/a.txt"] });
    expect(fs.existsSync(path.join(outside, "a.txt"))).toBe(true);
  });

  it("undoes what a command changed, deleted and created", async () => {
    fs.writeFileSync(at("keep.txt"), "old");
    fs.writeFileSync(at("gone.txt"), "bye");
    fs.writeFileSync(at("make.js"), 'const fs=require("fs");fs.writeFileSync("keep.txt","new");fs.unlinkSync("gone.txt");fs.writeFileSync("made.txt","x");');
    const s = agent.create(project, "acceptEdits");
    settings.permissions.runCommands = "allow";
    const cp = (await task(s.id, { name: "run_command", input: { command: "node make.js" } }))!;
    expect(worked(s.id).at(-1)!.files!.sort()).toEqual(["gone.txt", "keep.txt", "made.txt"]);
    // Nobody can tell what a command wrote apart from what the user wrote while it ran: ask first.
    const asked = await agent.undoTurn(s.id, cp);
    expect(asked.restored).toEqual([]);
    expect(asked.byCommand?.sort()).toEqual(["gone.txt", "keep.txt", "made.txt"]);
    expect([read("keep.txt"), fs.existsSync(at("made.txt"))]).toEqual(["new", true]);
    await agent.undoTurn(s.id, cp, false, "restore");
    expect([read("keep.txt"), read("gone.txt"), fs.existsSync(at("made.txt"))]).toEqual(["old", "bye", false]);
  });

  it("can leave what commands changed and still undo it later", async () => {
    fs.writeFileSync(at("a.txt"), "a");
    fs.writeFileSync(at("keep.txt"), "old");
    fs.writeFileSync(at("make.js"), 'require("fs").writeFileSync("keep.txt","typed while it ran");');
    const s = agent.create(project, "acceptEdits");
    settings.permissions.runCommands = "allow";
    const cp = (await task(s.id, write("a.txt", "A"), { name: "run_command", input: { command: "node make.js" } }))!;
    expect(await agent.undoTurn(s.id, cp, false, "keep")).toEqual({ restored: ["a.txt"], changed: [], kept: ["keep.txt"] });
    expect([read("a.txt"), read("keep.txt")]).toEqual(["a", "typed while it ran"]);
    expect(worked(s.id).at(-1)).toMatchObject({ files: ["keep.txt"] });
    expect(worked(s.id).at(-1)!.undone).toBeUndefined();
    await agent.undoTurn(s.id, cp, false, "restore");
    expect(read("keep.txt")).toBe("old");
    expect(worked(s.id).at(-1)!.undone).toBe(true);
  });

  it("keeps the saved original of a file it had to leave", async () => {
    fs.writeFileSync(at("a.txt"), "a");
    fs.writeFileSync(at("b.txt"), "b");
    const s = agent.create(project, "acceptEdits");
    const cp = (await task(s.id, write("a.txt", "A"), write("b.txt", "B")))!;
    fs.writeFileSync(at("a.txt"), "mine");
    await agent.undoTurn(s.id, cp, true);
    fs.writeFileSync(at("a.txt"), "A");
    expect(await agent.undoTurn(s.id, cp)).toEqual({ restored: ["a.txt"], changed: [] });
    expect([read("a.txt"), read("b.txt")]).toEqual(["a", "b"]);
  });

  it("keeps a limited number per session and deletes them with it", async () => {
    const s = agent.create(project, "acceptEdits");
    const first = (await task(s.id, write("a.txt", "0")))!;
    for (let i = 1; i <= KEEP_CHECKPOINTS; i++) await task(s.id, write("a.txt", String(i)));
    await expect(agent.undoTurn(s.id, first)).rejects.toThrow();
    expect(fs.readdirSync(path.join(dir, "checkpoints", s.id))).toHaveLength(KEEP_CHECKPOINTS);
    agent.delete(s.id);
    expect(fs.existsSync(path.join(dir, "checkpoints", s.id))).toBe(false);
  });
});
