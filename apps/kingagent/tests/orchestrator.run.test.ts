import { describe, it, expect, afterEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeSettings } from "../src/main/settings";
import { Orchestrator, type AgentRunner } from "../src/main/orchestrator/orchestrator";
import type { ChildSpec } from "../src/main/agent/manager";
import type { DelegationHost } from "../src/main/agent/tools";
import type { SessionMode, Settings } from "../src/shared/types";

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" });

type Script = (ctx: { sessionId: string; workspace: string; spec: ChildSpec; text: string; providerId: string }) => Promise<void> | void;

class FakeRunner implements AgentRunner {
  sessions = new Map<string, { mode: SessionMode; projectPath: string; spec?: ChildSpec; reason?: string; text: string }>();
  cancelled: string[] = [];
  script: Script = () => {};
  n = 0;
  constructor(readonly mainId: string, projectPath: string, mode: SessionMode = "acceptEdits") {
    this.sessions.set(mainId, { mode, projectPath, text: "" });
  }
  createChild(projectPath: string, mode: SessionMode, spec: ChildSpec) {
    const id = `s${++this.n}`;
    // like AgentManager.createChild: never wider than the parent
    const parent = this.sessions.get(spec.parentSessionId)!;
    const rank = { auto: 0, acceptEdits: 1, manual: 2, plan: 3 } as const;
    const m = rank[mode] >= rank[parent.mode] ? mode : parent.mode;
    this.sessions.set(id, { mode: m, projectPath, spec, text: "" });
    return { id };
  }
  async send(id: string, text: string) {
    const s = this.sessions.get(id)!;
    try {
      await this.script({ sessionId: id, workspace: s.projectPath, spec: s.spec!, text, providerId: s.spec!.providerId });
      s.reason = this.cancelled.includes(id) ? "cancelled" : "completed";
      s.text = `report from ${s.spec!.agent.name}`;
    } catch (e) {
      s.reason = this.cancelled.includes(id) ? "cancelled" : "error";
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
    const s = this.sessions.get(id)!;
    return { mode: s.mode, projectPath: s.projectPath, usage: { input: 10, output: 5 } };
  }
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function setup(over: Record<string, unknown> = {}, mode: SessionMode = "acceptEdits") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ka-orc-"));
  dirs.push(root);
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
  fs.writeFileSync(path.join(repo, "b.txt"), "two\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  const providers = [
    { id: "cheap", kind: "openai-compatible", label: "cheap", model: "cheap-m", maxTokens: 4096, contextLimit: 16_000 },
    { id: "mid", kind: "openai-compatible", label: "mid", model: "mid-m", maxTokens: 4096, contextLimit: 100_000 },
    { id: "big", kind: "openai-compatible", label: "big", model: "big-m", maxTokens: 4096, contextLimit: 100_000, effort: "high" },
  ];
  let settings: Settings = normalizeSettings({ providers, activeProviderId: "mid", agents: { enabled: true, maxPrimaryAgents: 4, maxSubagentsPerPrimary: 2, maxRetries: 1, ...over } });
  const runner = new FakeRunner("main", repo, mode);
  const events: string[] = [];
  const approvals: string[] = [];
  const orc = new Orchestrator({
    runner,
    getSettings: () => settings,
    worktreeBase: path.join(root, "wt"),
    onEvent: (e) => events.push(e.type),
    requestApproval: async (r) => {
      approvals.push(r.title);
      return { approved: !String(r.title).includes("DENY") };
    },
  });
  const host = () => orc.delegation("main")!;
  const call = async (h: DelegationHost, name: string, input: unknown, signal = new AbortController().signal) => h.call(name, input, signal);
  const spawn = async (h: DelegationHost, input: Record<string, unknown>) => {
    const r = await call(h, "spawn_agent", input);
    return { ...r, json: r.isError ? undefined : (JSON.parse(r.content) as { agentId: string }) };
  };
  const wait = async (h: DelegationHost, ids?: string[]) => {
    const r = await call(h, "wait_agents", { ids });
    return JSON.parse(r.content) as { pending: number; reports: Array<Record<string, unknown> & { agentId: string; status: string; changedFiles?: string[]; warnings?: string[]; error?: string; model?: string; provider?: string }> };
  };
  return { root, repo, runner, orc, events, approvals, host, call, spawn, wait, setSettings: (s: Settings) => (settings = s), settings: () => settings };
}

describe("Orchestrator", () => {
  it("offers delegation only when enabled, not in plan mode, and never to subagents", async () => {
    const off = setup({ enabled: false });
    expect(off.orc.delegation("main")).toBeUndefined();
    const plan = setup({}, "plan");
    expect(plan.orc.delegation("main")).toBeUndefined();
    const t = setup();
    const h = t.host();
    expect(h.specs.map((s) => s.name).sort()).toEqual(["agent_diff", "agent_status", "cancel_agent", "spawn_agent", "wait_agents"]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.runner.script = ({ spec }) => (spec.agent.name === "p" ? gate : undefined);
    const p = await t.spawn(h, { name: "p", role: "coding", task: "do it" });
    await vi.waitFor(() => expect([...t.runner.sessions.values()].some((x) => x.spec?.agent.name === "p")).toBe(true));
    const primarySession = [...t.runner.sessions.keys()].find((k) => k !== "main")!;
    const ph = t.orc.delegation(primarySession);
    expect(ph).toBeDefined(); // a primary may delegate
    const s = await t.spawn(ph!, { name: "s", role: "research", task: "look" });
    expect(s.isError).toBe(false);
    await t.wait(ph!, [s.json!.agentId]);
    const subSession = [...t.runner.sessions.keys()].find((k) => t.runner.sessions.get(k)?.spec?.agent.name === "s")!;
    expect(t.orc.delegation(subSession)).toBeUndefined(); // a subagent never does
    release();
    await t.wait(h, [p.json!.agentId]);
    // a finished primary cannot create agents any more
    const late = await t.spawn(ph!, { name: "late", role: "research", task: "too late" });
    expect(late.isError).toBe(true);
  });

  it("a read-only parent can only create read-only children (no privilege escalation through subagents)", async () => {
    const t = setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.runner.script = ({ spec }) => (spec.agent.name === "ro" ? gate : undefined);
    const h = t.host();
    const ro = await t.spawn(h, { name: "ro", role: "research", task: "look" });
    await vi.waitFor(() => expect([...t.runner.sessions.values()].some((x) => x.spec?.agent.name === "ro")).toBe(true));
    const roSession = [...t.runner.sessions.entries()].find(([, s]) => s.spec?.agent.name === "ro")![0];
    const ph = t.orc.delegation(roSession)!;
    const sub = await t.spawn(ph, { name: "writer", role: "coding", task: "try to write" });
    expect(sub.isError).toBe(false);
    await t.wait(ph, [sub.json!.agentId]);
    const spec = [...t.runner.sessions.values()].find((s) => s.spec?.agent.name === "writer")!.spec!;
    expect(spec.allowedTools).not.toContain("write_file");
    expect(spec.allowedTools).not.toContain("edit_file");
    expect(spec.allowedTools).not.toContain("run_command");
    release();
    await t.wait(h, [ro.json!.agentId]);
  });

  it("runs an agent in an isolated worktree and reports its changes without touching the user's tree", async () => {
    const t = setup();
    t.runner.script = ({ workspace }) => {
      fs.writeFileSync(path.join(workspace, "a.txt"), "changed\n");
    };
    const h = t.host();
    const sp = await t.spawn(h, { name: "coder", role: "coding", task: "edit a.txt", files: ["a.txt"] });
    expect(sp.isError).toBe(false);
    const w = await t.wait(h);
    expect(w.pending).toBe(0);
    const r = w.reports[0]!;
    expect(r.status).toBe("completed");
    expect(r.changedFiles).toEqual(["a.txt"]);
    expect(r.warnings).toBeUndefined();
    expect(fs.readFileSync(path.join(t.repo, "a.txt"), "utf8")).toBe("one\n");
    const diff = await t.call(h, "agent_diff", { id: r.agentId });
    expect(diff.content).toContain("+changed");
    // the agent's session was created inside its worktree, under the main session, with write tools
    const spec = [...t.runner.sessions.values()].find((s) => s.spec)!;
    expect(spec.projectPath).not.toBe(t.repo);
    expect(spec.spec!.parentSessionId).toBe("main");
    expect(spec.spec!.allowedTools).toContain("write_file");
    expect(spec.spec!.allowedTools).toContain("spawn_agent");
    expect(t.events).toEqual(expect.arrayContaining(["run-started", "agent-created", "task-assigned", "model-selected", "execution-started", "task-completed"]));
  });

  it("gives read-only roles read-only tools and flags a read-only agent that changed files", async () => {
    const t = setup();
    t.runner.script = ({ workspace }) => {
      fs.writeFileSync(path.join(workspace, "sneaky.txt"), "x\n");
    };
    const h = t.host();
    await t.spawn(h, { name: "r", role: "research", task: "look around" });
    const w = await t.wait(h);
    const spec = [...t.runner.sessions.values()].find((s) => s.spec)!.spec!;
    expect(spec.allowedTools).not.toContain("write_file");
    expect(spec.allowedTools).not.toContain("run_command");
    expect(w.reports[0]!.warnings?.[0]).toMatch(/read-only agent changed files/);
  });

  it("never runs two agents that own the same file at once", async () => {
    const t = setup();
    let live = 0;
    let peak = 0;
    t.runner.script = async () => {
      live++;
      peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, 30));
      live--;
    };
    const h = t.host();
    const a = await t.spawn(h, { name: "a", role: "coding", task: "task a", files: ["a.txt"] });
    const b = await t.spawn(h, { name: "b", role: "coding", task: "task b", files: ["a.txt"] });
    const c = await t.spawn(h, { name: "c", role: "coding", task: "task c", files: ["b.txt"] });
    const w = await t.wait(h, [a.json!.agentId, b.json!.agentId, c.json!.agentId]);
    expect(w.reports.every((r) => r.status === "completed")).toBe(true);
    expect(peak).toBe(2); // a and c together, b after a
  });

  it("starts dependents only after success, and fails them when a prerequisite fails", async () => {
    const t = setup({ maxRetries: 0 });
    const order: string[] = [];
    t.runner.script = ({ spec }) => {
      order.push(spec.agent.name);
      if (spec.agent.name === "boom") throw Object.assign(new Error("model exploded"), { status: 400 });
    };
    const h = t.host();
    const first = await t.spawn(h, { name: "first", role: "research", task: "t1" });
    const second = await t.spawn(h, { name: "second", role: "coding", task: "t2", depends_on: [first.json!.agentId] });
    await t.wait(h);
    expect(order).toEqual(["first", "second"]);
    expect(second.isError).toBe(false);

    const t2 = setup({ maxRetries: 0 });
    t2.runner.script = ({ spec }) => {
      if (spec.agent.name === "boom") throw new Error("model exploded");
    };
    const h2 = t2.host();
    const boom = await t2.spawn(h2, { name: "boom", role: "coding", task: "t1" });
    const after = await t2.spawn(h2, { name: "after", role: "coding", task: "t2", depends_on: [boom.json!.agentId] });
    const w = await t2.wait(h2);
    const by = Object.fromEntries(w.reports.map((r) => [r.agentId, r]));
    expect(by[boom.json!.agentId]!.status).toBe("failed");
    expect(by[boom.json!.agentId]!.error).toMatch(/model exploded/);
    expect(by[after.json!.agentId]!.status).toBe("failed");
    expect(by[after.json!.agentId]!.error).toMatch(/depends on/);
    expect([...t2.runner.sessions.values()].filter((s) => s.spec?.agent.name === "after")).toHaveLength(0);
  });

  it("enforces the hierarchy limits through the tools", async () => {
    const t = setup({ maxPrimaryAgents: 2, maxSubagentsPerPrimary: 1 });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.runner.script = ({ spec }) => (spec.agent.name.startsWith("p") ? gate : undefined);
    const h = t.host();
    await t.spawn(h, { name: "p1", role: "coding", task: "one" });
    await t.spawn(h, { name: "p2", role: "coding", task: "two" });
    const third = await t.spawn(h, { name: "p3", role: "coding", task: "three" });
    expect(third.isError).toBe(true);
    expect(third.content).toMatch(/at most 2 primary/i);
    // p1 is held open by the gate, so it is alive when it creates its subagent
    await vi.waitFor(() => expect([...t.runner.sessions.values()].some((s) => s.spec?.agent.name === "p1")).toBe(true));
    const p1Session = [...t.runner.sessions.entries()].find(([, s]) => s.spec?.agent.name === "p1")![0];
    const ph = t.orc.delegation(p1Session)!;
    expect((await t.spawn(ph, { name: "s1", role: "research", task: "s1" })).isError).toBe(false);
    const s2 = await t.spawn(ph, { name: "s2", role: "research", task: "s2" });
    expect(s2.content).toMatch(/at most 1 subagents/i);
    release();
    await t.wait(h);
  });

  it("refuses duplicate tasks and bad input with readable errors", async () => {
    const t = setup();
    t.runner.script = async () => {
      await new Promise((r) => setTimeout(r, 20));
    };
    const h = t.host();
    await t.spawn(h, { name: "a", role: "coding", task: "same task" });
    const dup = await t.spawn(h, { name: "b", role: "coding", task: "Same  task" });
    expect(dup.isError).toBe(true);
    expect(dup.content).toMatch(/already exists/);
    const bad = await t.spawn(h, { name: "", role: "coding" });
    expect(bad.content).toMatch(/Invalid input/);
    const dep = await t.spawn(h, { name: "c", role: "coding", task: "x", depends_on: ["agent-nope"] });
    expect(dep.content).toMatch(/Unknown agent/);
    // a refused spawn leaves no live agent behind
    await t.wait(h);
    expect(t.orc.runFor("main")!.registry.liveCount()).toBe(1);
  });

  it("cancelling a primary cancels its subagents, aborts their sessions and releases every lock", async () => {
    const t = setup();
    t.runner.script = ({ spec }) => new Promise<void>((resolve) => {
      const iv = setInterval(() => {
        if (t.runner.cancelled.some((id) => t.runner.sessions.get(id)?.spec?.agent.name === spec.agent.name)) {
          clearInterval(iv);
          resolve();
        }
      }, 5);
    });
    const h = t.host();
    const p = await t.spawn(h, { name: "p", role: "coding", task: "long", files: ["a.txt"] });
    await vi.waitFor(() => expect([...t.runner.sessions.values()].some((s) => s.spec?.agent.name === "p")).toBe(true));
    const pSession = [...t.runner.sessions.entries()].find(([, s]) => s.spec?.agent.name === "p")![0];
    const ph = t.orc.delegation(pSession)!;
    const s = await t.spawn(ph, { name: "s", role: "coding", task: "sub", files: ["b.txt"] });
    await vi.waitFor(() => expect([...t.runner.sessions.values()].some((x) => x.spec?.agent.name === "s")).toBe(true));
    const run = t.orc.runFor("main")!;
    expect(run.locks.heldBy(p.json!.agentId)).toEqual(["a.txt"]);
    expect((await t.call(h, "cancel_agent", { id: p.json!.agentId })).content).toBe("Cancelled 2 agent(s).");
    expect(run.registry.get(p.json!.agentId)!.status).toBe("cancelled");
    expect(run.registry.get(s.json!.agentId)!.status).toBe("cancelled");
    expect(run.locks.heldBy(p.json!.agentId)).toEqual([]);
    expect(run.locks.heldBy(s.json!.agentId)).toEqual([]);
    expect(t.runner.cancelled).toHaveLength(2);
    expect(run.registry.orphans()).toEqual([]);
    // a parent may cancel only its own descendants
    expect((await t.call(ph, "cancel_agent", { id: p.json!.agentId })).isError).toBe(true);
  });

  it("retries on another model after a provider failure and reports the model actually used", async () => {
    const t = setup({ maxRetries: 2 });
    const used: string[] = [];
    t.runner.script = ({ providerId }) => {
      used.push(providerId);
      if (used.length === 1) throw Object.assign(new Error("503 overloaded"), { status: 503 });
    };
    const h = t.host();
    await t.spawn(h, { name: "c", role: "coding", task: "do it" });
    const w = await t.wait(h);
    expect(w.reports[0]!.status).toBe("completed");
    expect(used).toHaveLength(2);
    expect(used[1]).not.toBe(used[0]); // the failing provider is skipped on the retry
    expect(w.reports[0]!.provider).toBe(used[1]);
    expect(t.events).toContain("retry");
  });

  it("routes by task kind, honours the user's provider restriction and fails clearly without a model", async () => {
    const t = setup();
    t.runner.script = () => {};
    const h = t.host();
    await t.spawn(h, { name: "arch", role: "architecture", task: "design" });
    await t.spawn(h, { name: "docs", role: "documentation", task: "write docs" });
    const w = await t.wait(h);
    const by = Object.fromEntries(w.reports.map((r) => [(r as { name?: string }).name, r]));
    expect(by.arch!.provider).toBe("big");
    expect(by.docs!.provider).toBe("cheap");

    const only = setup({ allowedProviderIds: ["cheap"], maxRetries: 0 });
    only.runner.script = () => {};
    const ho = only.host();
    await only.spawn(ho, { name: "arch", role: "architecture", task: "design" });
    const wo = await only.wait(ho);
    expect(wo.reports[0]!.provider).toBe("cheap");

    const none = setup({ allowedProviderIds: ["unknown"], maxRetries: 0 });
    const hn = none.host();
    await none.spawn(hn, { name: "x", role: "coding", task: "t" });
    const wn = await none.wait(hn);
    expect(wn.reports[0]!.status).toBe("failed");
    expect(wn.reports[0]!.error).toMatch(/No configured model/);
  });

  it("asks the user before starting an agent in Manual mode, and respects a refusal", async () => {
    const t = setup({}, "manual");
    t.runner.script = () => {};
    const h = t.host();
    const no = await t.spawn(h, { name: "DENY-me", role: "coding", task: "x" });
    expect(no.isError).toBe(true);
    expect(no.content).toMatch(/declined/);
    expect(t.orc.runFor("main")!.registry.all()).toHaveLength(1);
    const yes = await t.spawn(h, { name: "fine", role: "coding", task: "y" });
    expect(yes.isError).toBe(false);
    expect(t.approvals).toEqual(["Start agent: DENY-me (coding)", "Start agent: fine (coding)"]);
    await t.wait(h);
    // in Accept Edits mode no extra question is asked
    const t2 = setup({}, "acceptEdits");
    t2.runner.script = () => {};
    const h2 = t2.host();
    await t2.spawn(h2, { name: "q", role: "coding", task: "z" });
    await t2.wait(h2);
    expect(t2.approvals).toEqual([]);
  });

  it("tracks approvals and file edits from session events", async () => {
    const t = setup();
    let release!: () => void;
    t.runner.script = () => new Promise<void>((r) => (release = r));
    const h = t.host();
    const a = await t.spawn(h, { name: "a", role: "coding", task: "x" });
    await vi.waitFor(() => expect([...t.runner.sessions.keys()].some((k) => k !== "main")).toBe(true));
    const sid = [...t.runner.sessions.keys()].find((k) => k !== "main")!;
    t.orc.onSessionEvent({ type: "status", sessionId: sid, status: "awaiting-approval" });
    const run = t.orc.runFor("main")!;
    expect(run.registry.get(a.json!.agentId)!.status).toBe("needs-approval");
    expect(run.graph.get(run.registry.get(a.json!.agentId)!.currentTaskId!)!.state).toBe("needs-approval");
    t.orc.onSessionEvent({ type: "status", sessionId: sid, status: "running-tool" });
    expect(run.registry.get(a.json!.agentId)!.status).toBe("running");
    t.orc.onSessionEvent({ type: "transcript", sessionId: sid, index: 0, item: { kind: "tool", id: "1", name: "edit_file", input: { path: "src/x.ts" }, status: "ok", at: "" } });
    expect(t.events).toEqual(expect.arrayContaining(["approval-requested", "file-modified"]));
    release();
    await t.wait(h);
  });

  it("limits model requests globally and stops at the token budget", async () => {
    const t = setup({ maxConcurrentRequests: 2 });
    let cur = 0;
    let peak = 0;
    const turn = () =>
      t.orc.turnGate({ sessionId: "x", providerId: "mid", agentId: "a" }, async () => {
        cur++;
        peak = Math.max(peak, cur);
        await new Promise((r) => setTimeout(r, 10));
        cur--;
        return 1;
      }, new AbortController().signal);
    await Promise.all(Array.from({ length: 8 }, turn));
    expect(peak).toBe(2);

    const b = setup({ tokenBudget: 1 });
    b.runner.script = () => {};
    const hb = b.host();
    await b.spawn(hb, { name: "a", role: "coding", task: "x" });
    await b.wait(hb); // the fake reports 15 tokens used
    await expect(b.orc.turnGate({ sessionId: "x", providerId: "mid" }, async () => 1, new AbortController().signal)).rejects.toThrow(/token budget/);
  });

  it("turns everything off again when the setting is switched off", async () => {
    const t = setup();
    expect(t.orc.delegation("main")).toBeDefined();
    t.setSettings(normalizeSettings({ ...t.settings(), agents: { enabled: false } }));
    expect(t.orc.delegation("main")).toBeUndefined();
    let ran = false;
    await t.orc.turnGate({ sessionId: "x", providerId: "mid" }, async () => (ran = true), new AbortController().signal);
    expect(ran).toBe(true);
  });
});
