import { describe, it, expect, afterEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeSettings } from "../src/main/settings";
import { Orchestrator, type AgentRunner } from "../src/main/orchestrator/orchestrator";
import type { ChildSpec } from "../src/main/agent/manager";
import type { DelegationHost } from "../src/main/agent/tools";
import type { SessionMode } from "../src/shared/types";
import { removeTempDir, waitFor } from "./helpers/testEnv";
// Real git worktrees/merges: on Windows with antivirus one test can exceed the 20 s suite default (Gate 4O).
vi.setConfig({ testTimeout: 90_000 });

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" });

type Script = (ctx: { sessionId: string; workspace: string; spec: ChildSpec; text: string }) => Promise<void> | void;

class FakeRunner implements AgentRunner {
  sessions = new Map<string, { mode: SessionMode; projectPath: string; spec?: ChildSpec; reason?: string; text: string }>();
  cancelled: string[] = [];
  /** false: a cancelled session still ends as "completed" (a model that ignores the abort). */
  honorCancel = true;
  sent: Array<{ id: string; text: string }> = [];
  script: Script = () => {};
  n = 0;
  constructor(mainId: string, projectPath: string) {
    this.sessions.set(mainId, { mode: "acceptEdits", projectPath, text: "" });
  }
  createChild(projectPath: string, mode: SessionMode, spec: ChildSpec) {
    const id = `s${++this.n}`;
    this.sessions.set(id, { mode, projectPath, spec, text: "" });
    return { id };
  }
  async send(id: string, text: string) {
    const s = this.sessions.get(id)!;
    this.sent.push({ id, text });
    try {
      await this.script({ sessionId: id, workspace: s.projectPath, spec: s.spec!, text });
      s.reason = this.honorCancel && this.cancelled.includes(id) ? "cancelled" : "completed";
      s.text = `report from ${s.spec!.agent.name}`;
    } catch (e) {
      s.reason = "error";
      throw e;
    }
  }
  cancel(id: string) {
    this.cancelled.push(id);
  }
  lastRun(id: string) {
    const s = this.sessions.get(id)!;
    return { reason: s.reason, text: s.text };
  }
  load(id: string) {
    const s = this.sessions.get(id);
    if (!s) throw new Error("no such session");
    return { mode: s.mode, projectPath: s.projectPath, usage: { input: 1, output: 1 }, transcript: s.spec ? [] : [{ kind: "user", text: "build it" }] };
  }
}

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await removeTempDir(d);
});

function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ka-rec-"));
  dirs.push(root);
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "core.autocrlf", "false"); // Windows runners default to CRLF; the tests compare exact bytes
  fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
  fs.writeFileSync(path.join(repo, "b.txt"), "two\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  const settings = normalizeSettings({
    providers: [{ id: "mid", kind: "openai-compatible", label: "mid", model: "mid-m", maxTokens: 4096, contextLimit: 100_000 }],
    activeProviderId: "mid",
    agents: { enabled: true, maxRetries: 0 },
  });
  const runner = new FakeRunner("main", repo);
  const make = () =>
    new Orchestrator({
      runner,
      getSettings: () => settings,
      worktreeBase: path.join(root, "wt"),
      runsDir: path.join(root, "runs"),
      integration: { stateDir: path.join(root, "ckpt"), decideWrite: () => "allow", runCommand: async () => ({ status: "ok", content: "" }) },
      requestApproval: async () => ({ approved: true }),
    });
  const call = (h: DelegationHost, name: string, input: unknown) => h.call(name, input, new AbortController().signal);
  const spawn = async (h: DelegationHost, input: Record<string, unknown>) => JSON.parse((await call(h, "spawn_agent", input)).content) as { agentId: string };
  const wait = async (h: DelegationHost, ids?: string[]) => JSON.parse((await call(h, "wait_agents", { ids })).content) as { pending: number; reports: Array<{ agentId: string; status: string; error?: string; summary?: string }> };
  return { root, repo, runner, make, call, spawn, wait, runsDir: path.join(root, "runs") };
}

/** A first "process": one agent finished, one is stuck mid-run, one waits on the stuck one. Then it "crashes". */
async function crashed() {
  const w = world();
  const a = w.make();
  const gate = new Promise<void>(() => undefined); // never resolves: the process dies first
  w.runner.script = ({ workspace, spec }) => {
    if (spec.agent.name === "done") fs.writeFileSync(path.join(workspace, "b.txt"), "two-changed\n");
    if (spec.agent.name === "stuck") {
      fs.writeFileSync(path.join(workspace, "a.txt"), "half-way\n");
      return gate;
    }
  };
  const h = a.delegation("main")!;
  const done = await w.spawn(h, { name: "done", role: "coding", task: "edit b", files: ["b.txt"] });
  await w.wait(h, [done.agentId]);
  const stuck = await w.spawn(h, { name: "stuck", role: "coding", task: "edit a", files: ["a.txt"] });
  const waiting = await w.spawn(h, { name: "waiting", role: "testing", task: "test after stuck", depends_on: [stuck.agentId] });
  await waitFor(() => expect([...w.runner.sessions.values()].some((s) => s.spec?.agent.name === "stuck")).toBe(true));
  a.flush();
  return { ...w, ids: { done: done.agentId, stuck: stuck.agentId, waiting: waiting.agentId } };
}

describe("restart recovery", () => {
  it("marks unfinished agents as interrupted, keeps finished work, and restarts nothing by itself", async () => {
    const w = await crashed();
    const sessionsBefore = w.runner.n;
    const sentBefore = w.runner.sent.length;
    const b = w.make();
    const summary = await b.recover();
    expect(summary.runs).toBe(1);
    expect(summary.interrupted.map((i) => i.name).sort()).toEqual(["stuck", "waiting"]);
    const run = b.runFor("main")!;
    expect(run.registry.get(w.ids.done)!.status).toBe("completed");
    expect(run.registry.get(w.ids.stuck)!.status).toBe("failed");
    expect(run.registry.get(w.ids.stuck)!.error).toMatch(/interrupted/i);
    expect(run.registry.get(w.ids.waiting)!.status).toBe("cancelled");
    expect(run.registry.get(run.registry.mainId)!.status).toBe("idle");
    // the interrupted attempt does not use up the retry budget (maxRetries is 0)
    expect(run.graph.get(run.agents.get(w.ids.stuck)!.taskId)!.attempts).toBe(0);
    // the finished agent's result survived
    const reports = JSON.parse((await w.call(b.delegation("main")!, "agent_status", {})).content) as { agents: Array<{ agentId: string; summary?: string; changedFiles?: string[] }> };
    const done = reports.agents.find((r) => r.agentId === w.ids.done)!;
    expect(done.summary).toBe("report from done");
    expect(done.changedFiles).toEqual(["b.txt"]);
    // nothing was started again, however long we wait
    await new Promise((r) => setTimeout(r, 150));
    expect(w.runner.n).toBe(sessionsBefore);
    expect(w.runner.sent.length).toBe(sentBefore);
    expect(run.events.some((e) => e.type === "recovered")).toBe(true);
  });

  it("starts no lock-holder: an interrupted agent can be restarted although it owned a file, and keeps its partial work", async () => {
    const w = await crashed();
    const b = w.make();
    await b.recover();
    const h = b.delegation("main")!;
    w.runner.script = ({ workspace }) => {
      expect(fs.readFileSync(path.join(workspace, "a.txt"), "utf8")).toBe("half-way\n"); // partial work is still there
      fs.writeFileSync(path.join(workspace, "a.txt"), "finished\n");
    };
    const r = await w.call(h, "retry_agent", { id: w.ids.stuck });
    expect(r.isError).toBe(false);
    const res = await w.wait(h, [w.ids.stuck]);
    expect(res.reports[0]!.status).toBe("completed");
    const text = w.runner.sent[w.runner.sent.length - 1]!.text;
    expect(text).toMatch(/interrupted by an application restart/i);
    expect(text).toMatch(/edit a/);
  });

  it("an agent that never started can be restarted too, and its dependency order is respected", async () => {
    const w = await crashed();
    const b = w.make();
    await b.recover();
    const h = b.delegation("main")!;
    // "waiting" depends on "stuck": restarting it first cannot run it
    const early = await w.call(h, "retry_agent", { id: w.ids.waiting });
    expect(early.isError).toBe(false);
    const run = b.runFor("main")!;
    expect(["failed", "cancelled"]).toContain(run.registry.get(w.ids.waiting)!.status); // blocked by the failed dependency, not started
    expect(w.runner.n).toBe(2);
  });

  it("only an ancestor may restart, only failed/cancelled agents, and at most three times", async () => {
    const w = await crashed();
    const b = w.make();
    await b.recover();
    const h = b.delegation("main")!;
    expect((await w.call(h, "retry_agent", { id: w.ids.done })).isError).toBe(true); // completed
    expect((await w.call(h, "retry_agent", { id: "nope" })).isError).toBe(true);
    w.runner.script = () => {
      throw new Error("boom");
    };
    for (let i = 0; i < 3; i++) {
      const r = await w.call(h, "retry_agent", { id: w.ids.stuck });
      expect(r.isError).toBe(false);
      await w.wait(h, [w.ids.stuck]);
      expect(b.runFor("main")!.registry.get(w.ids.stuck)!.status).toBe("failed");
    }
    const again = await w.call(h, "retry_agent", { id: w.ids.stuck });
    expect(again.isError).toBe(true);
    expect(again.content).toMatch(/3 times/);
  });

  it("ignores the late result of an older attempt after a restart of the agent", async () => {
    const w = world();
    w.runner.honorCancel = false;
    const a = w.make();
    let release1!: () => void;
    const gate1 = new Promise<void>((r) => (release1 = r));
    w.runner.script = ({ sessionId, workspace }) => {
      if (sessionId === "s1") return gate1;
      fs.writeFileSync(path.join(workspace, "b.txt"), "second attempt\n");
    };
    const h = a.delegation("main")!;
    const x = await w.spawn(h, { name: "x", role: "coding", task: "edit b", files: ["b.txt"] });
    await waitFor(() => expect(w.runner.n).toBe(1));
    expect((await w.call(h, "cancel_agent", { id: x.agentId })).isError).toBe(false);
    expect((await w.call(h, "retry_agent", { id: x.agentId })).isError).toBe(false);
    const res = await w.wait(h, [x.agentId]);
    expect(res.reports[0]!.status).toBe("completed");
    release1(); // the first attempt finally returns
    await new Promise((r) => setTimeout(r, 100));
    const run = a.runFor("main")!;
    expect(run.registry.get(x.agentId)!.status).toBe("completed");
    expect(run.graph.get(run.agents.get(x.agentId)!.taskId)!.attempts).toBe(2);
    expect(run.events.filter((e) => e.type === "task-completed")).toHaveLength(1);
  });

  it("drops runs whose main session is gone and sets damaged files aside", async () => {
    const w = await crashed();
    w.runner.sessions.delete("main");
    fs.writeFileSync(path.join(w.runsDir, "broken.json"), "{not json");
    fs.writeFileSync(path.join(w.runsDir, "wrongshape.json"), JSON.stringify({ version: 1 }));
    const b = w.make();
    const s = await b.recover();
    expect(s.runs).toBe(0);
    expect(s.droppedRuns).toBe(1);
    expect(s.corruptFiles.sort()).toEqual(["broken.json", "wrongshape.json"]);
    expect(fs.existsSync(path.join(w.runsDir, "broken.json.corrupt"))).toBe(true);
    expect(fs.readdirSync(w.runsDir).filter((f) => f.endsWith(".json"))).toEqual([]);
  });

  it("reports leftovers of an interrupted integration without deleting anything of the user's", async () => {
    const w = await crashed();
    const run0 = fs.readdirSync(path.join(w.root, "wt"))[0]!;
    // a half-finished merge, a trial workspace, an unknown branch and an unfinished checkpoint record
    const head = git(w.repo, "rev-parse", "HEAD").trim();
    fs.writeFileSync(path.join(w.repo, ".git", "MERGE_HEAD"), `${head}\n`);
    fs.mkdirSync(path.join(w.root, "wt", run0, "_trial-x"), { recursive: true });
    git(w.repo, "branch", "kingagent/someone-else/agent-z");
    fs.mkdirSync(path.join(w.root, "ckpt"), { recursive: true });
    fs.writeFileSync(
      path.join(w.root, "ckpt", `${run0}.json`),
      JSON.stringify([{ id: "ck1", runId: run0, agentId: w.ids.done, agentName: "done", taskId: "t", files: [], findings: [], status: "attempted", trialVerify: "not-run", afterVerify: "not-run", createdAt: "x" }]),
    );
    const b = w.make();
    const s = await b.recover();
    expect(s.midMerge).toEqual([w.repo]);
    expect(s.orphanBranches).toEqual(["kingagent/someone-else/agent-z"]);
    expect(s.removedTrialWorkspaces).toBe(1);
    expect(fs.existsSync(path.join(w.root, "wt", run0, "_trial-x"))).toBe(false);
    // the agent workspaces (with partial work) and the user's files are untouched
    expect(fs.readFileSync(path.join(w.repo, "a.txt"), "utf8")).toBe("one\n");
    expect(fs.readdirSync(path.join(w.root, "wt", run0)).filter((d) => d.startsWith("agent-")).length).toBe(2);
    const ck = JSON.parse(fs.readFileSync(path.join(w.root, "ckpt", `${run0}.json`), "utf8")) as Array<{ status: string; note?: string }>;
    expect(ck[0]!.status).toBe("failed");
    expect(ck[0]!.note).toMatch(/interrupted/i);
  });

  it("dispose() saves the state before cancelling, so the next start sees the agents as interrupted", async () => {
    const w = world();
    const a = w.make();
    w.runner.script = () => new Promise<void>(() => undefined);
    const h = a.delegation("main")!;
    const x = await w.spawn(h, { name: "x", role: "coding", task: "long job" });
    await waitFor(() => expect(w.runner.n).toBe(1));
    a.dispose();
    const b = w.make();
    const s = await b.recover();
    expect(s.interrupted.map((i) => i.agentId)).toEqual([x.agentId]);
    expect(s.interrupted[0]!.started).toBe(true);
  });
});

describe("dashboard data and controls", () => {
  it("describes the run for the UI, including interrupted agents and their allowed actions", async () => {
    const w = await crashed();
    const b = w.make();
    await b.recover();
    const d = b.dashboard("main");
    expect(d.enabled).toBe(true);
    const run = d.run!;
    const by = (id: string) => run.agents.find((a) => a.id === id)!;
    expect(run.agents.find((a) => a.level === "main")!.name).toBe("Main Orchestrator");
    expect(by(w.ids.done)).toMatchObject({ status: "completed", changedFiles: ["b.txt"], canRetry: false, canCancel: false, interrupted: false });
    expect(by(w.ids.stuck)).toMatchObject({ status: "failed", interrupted: true, canRetry: true, canCancel: false, files: ["a.txt"] });
    expect(by(w.ids.waiting).dependsOn).toEqual(["stuck"]);
    expect(run.events.some((e) => e.type === "recovered")).toBe(true);
    expect(run.liveAgents).toBe(1); // only the main orchestrator is unfinished
    expect(b.dashboard("no-such-session")).toEqual({ enabled: true, run: null });
  });

  it("returns an agent's detail: diff of its workspace and its own conversation", async () => {
    const w = await crashed();
    const b = w.make();
    await b.recover();
    const det = await b.detail("main", w.ids.done);
    expect(det!.agent.name).toBe("done");
    expect(det!.diff).toContain("two-changed");
    expect(await b.detail("main", "nope")).toBeUndefined();
    expect(await b.detail("nope", w.ids.done)).toBeUndefined();
  });

  it("Pause stops new agents from starting (running ones continue); Resume starts them", async () => {
    const w = world();
    const a = w.make();
    const h = a.delegation("main")!;
    a.control("main", "pause");
    w.runner.script = () => undefined;
    const x = await w.spawn(h, { name: "x", role: "coding", task: "job" });
    await new Promise((r) => setTimeout(r, 120));
    expect(w.runner.n).toBe(0);
    expect(a.dashboard("main").run!.paused).toBe(true);
    expect(a.dashboard("main").run!.agents.find((g) => g.id === x.agentId)!.status).toBe("idle");
    expect(a.control("main", "resume").ok).toBe(true);
    const res = await w.wait(h, [x.agentId]);
    expect(res.reports[0]!.status).toBe("completed");
    expect(w.runner.n).toBe(1);
  });

  it("cancel and cancel-all work on the whole subtree and release the agents", async () => {
    const w = world();
    const a = w.make();
    const gate = new Promise<void>(() => undefined);
    w.runner.script = () => gate;
    const h = a.delegation("main")!;
    const p1 = await w.spawn(h, { name: "p1", role: "coding", task: "one" });
    const p2 = await w.spawn(h, { name: "p2", role: "coding", task: "two" });
    await waitFor(() => expect(w.runner.n).toBe(2));
    expect(a.control("main", "cancel", p1.agentId)).toMatchObject({ ok: true });
    const st = () => Object.fromEntries(a.dashboard("main").run!.agents.map((g) => [g.name, g.status]));
    expect(st()["p1"]).toBe("cancelled");
    expect(st()["p2"]).toBe("running");
    expect(a.control("main", "cancel", p1.agentId).ok).toBe(false); // already finished
    expect(a.control("main", "cancel", "main").ok).toBe(false); // the orchestrator itself is not cancellable here
    expect(a.control("main", "cancel-all").ok).toBe(true);
    expect(st()["p2"]).toBe("cancelled");
    // a cancelled agent can be restarted from the dashboard; the cap of 3 restarts applies
    w.runner.script = () => undefined;
    expect(a.control("main", "retry", p2.agentId).ok).toBe(true);
    await w.wait(h, [p2.agentId]);
    expect(st()["p2"]).toBe("completed");
    expect(a.control("main", "retry", p2.agentId).ok).toBe(false); // completed agents are not restarted
    expect(a.control("nope", "pause").ok).toBe(false);
  });
});

import { clampContext } from "../src/main/orchestrator/orchestrator";

describe("context limit", () => {
  it("cuts oversized text to the limit and says so", () => {
    expect(clampContext("short", 100)).toBe("short");
    const out = clampContext("x".repeat(5000), 1000);
    expect(out.length).toBeLessThanOrEqual(1000);
    expect(out).toMatch(/cut/);
  });
});
