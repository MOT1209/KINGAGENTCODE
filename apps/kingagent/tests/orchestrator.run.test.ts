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
import { removeTempDir, waitFor } from "./helpers/testEnv";

// Real git worktrees/merges: on Windows with antivirus one test can exceed the 20 s suite default (Gate 4O).
vi.setConfig({ testTimeout: 90_000 });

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
    return { mode: s.mode, projectPath: s.projectPath, usage: { input: 10, output: 5 }, transcript: s.spec ? [] : [{ kind: "user", text: "Please build the feature" }] };
  }
}

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await removeTempDir(d);
});

/** Integration removes the agent worktree in the background; wait for it so cleanup does not race git (EPERM on Windows). */
async function worktreesRemoved(root: string) {
  const base = path.join(root, "wt");
  const count = () => (fs.existsSync(base) ? fs.readdirSync(base).flatMap((r) => fs.readdirSync(path.join(base, r))).length : 0);
  await vi.waitFor(() => expect(count()).toBe(0), { timeout: 60_000 });
}

function setup(over: Record<string, unknown> = {}, mode: SessionMode = "acceptEdits", withIntegration = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ka-orc-"));
  dirs.push(root);
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "core.autocrlf", "false"); // Windows runners default to CRLF; the tests compare exact bytes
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
  const commands: Array<{ command: string; cwd: string }> = [];
  const verify = { status: "ok" as "ok" | "error" | "denied" };
  const orc = new Orchestrator({
    runner,
    ...(withIntegration
      ? {
          integration: {
            stateDir: path.join(root, "ckpt"),
            decideWrite: () => "allow" as const,
            runCommand: async (_s: string, command: string, cwd: string) => {
              commands.push({ command, cwd });
              return { status: verify.status, content: verify.status === "ok" ? "PASS" : "1 test failed" };
            },
          },
        }
      : {}),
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
  return { root, repo, runner, orc, events, approvals, commands, verify, host, call, spawn, wait, setSettings: (s: Settings) => (settings = s), settings: () => settings };
}

describe("Orchestrator", { timeout: 60_000 }, () => { // real git worktrees per test: slow on Windows with antivirus
  it("offers delegation only when enabled, not in plan mode, and never to subagents", async () => {
    const off = setup({ enabled: false });
    expect(off.orc.delegation("main")).toBeUndefined();
    const plan = setup({}, "plan");
    expect(plan.orc.delegation("main")).toBeUndefined();
    const t = setup();
    const h = t.host();
    expect(h.specs.map((s) => s.name).sort()).toEqual(["agent_diff", "agent_status", "cancel_agent", "retry_agent", "spawn_agent", "wait_agents"]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.runner.script = ({ spec }) => (spec.agent.name === "p" ? gate : undefined);
    const p = await t.spawn(h, { name: "p", role: "coding", task: "do it" });
    await waitFor(() => expect([...t.runner.sessions.values()].some((x) => x.spec?.agent.name === "p")).toBe(true));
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
    await waitFor(() => expect([...t.runner.sessions.values()].some((x) => x.spec?.agent.name === "ro")).toBe(true));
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
    // Deterministic on slow machines (worktree creation can take seconds): "a" holds a.txt until
    // "c" (other file) has started, which proves they run in parallel; "b" (same file) must never
    // run while "a" does.
    const running = new Set<string>();
    let aAndBTogether = false;
    let cStarted!: () => void;
    const cHasStarted = new Promise<void>((r) => (cStarted = r));
    t.runner.script = async ({ spec }) => {
      const name = spec.agent.name;
      running.add(name);
      if (running.has("a") && running.has("b")) aAndBTogether = true;
      if (name === "c") cStarted();
      if (name === "a") await cHasStarted;
      await new Promise((r) => setTimeout(r, 30));
      running.delete(name);
    };
    const h = t.host();
    const a = await t.spawn(h, { name: "a", role: "coding", task: "task a", files: ["a.txt"] });
    const b = await t.spawn(h, { name: "b", role: "coding", task: "task b", files: ["a.txt"] });
    const c = await t.spawn(h, { name: "c", role: "coding", task: "task c", files: ["b.txt"] });
    const w = await t.wait(h, [a.json!.agentId, b.json!.agentId, c.json!.agentId]);
    expect(w.reports.every((r) => r.status === "completed")).toBe(true);
    expect(aAndBTogether).toBe(false); // b only after a released a.txt; a and c ran together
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
    await waitFor(() => expect([...t.runner.sessions.values()].some((s) => s.spec?.agent.name === "p1")).toBe(true));
    const p1Session = [...t.runner.sessions.entries()].find(([, s]) => s.spec?.agent.name === "p1")![0];
    const ph = t.orc.delegation(p1Session)!;
    expect((await t.spawn(ph, { name: "s1", role: "research", task: "s1" })).isError).toBe(false);
    const s2 = await t.spawn(ph, { name: "s2", role: "research", task: "s2" });
    expect(s2.content).toMatch(/at most 1 subagents/i);
    release();
    await t.wait(h);
    await t.wait(ph);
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
    await waitFor(() => expect([...t.runner.sessions.values()].some((s) => s.spec?.agent.name === "p")).toBe(true));
    const pSession = [...t.runner.sessions.entries()].find(([, s]) => s.spec?.agent.name === "p")![0];
    const ph = t.orc.delegation(pSession)!;
    const s = await t.spawn(ph, { name: "s", role: "coding", task: "sub", files: ["b.txt"] });
    await waitFor(() => expect([...t.runner.sessions.values()].some((x) => x.spec?.agent.name === "s")).toBe(true));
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
    await waitFor(() => expect([...t.runner.sessions.keys()].some((k) => k !== "main")).toBe(true));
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
    await expect(b.orc.turnGate({ sessionId: "x", providerId: "mid", agentId: "a" }, async () => 1, new AbortController().signal)).rejects.toThrow(/token budget/);
    // the user's own session (no agentId) is never stopped by the agents' budget
    await expect(b.orc.turnGate({ sessionId: "main", providerId: "mid" }, async () => 1, new AbortController().signal)).resolves.toBe(1);
  });

  it("keeps the case of owned paths in the brief, stops delegating in Plan, and forgets a deleted session", async () => {
    const t = setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    t.runner.script = ({ spec }) => (spec.agent.name === "p" ? gate : undefined);
    const h = t.host();
    const p = await t.spawn(h, { name: "p", role: "coding", task: "edit", files: ["src/App.tsx"] });
    await waitFor(() => expect([...t.runner.sessions.values()].some((x) => x.spec?.agent.name === "p")).toBe(true));
    const [childId, child] = [...t.runner.sessions.entries()].find(([, x]) => x.spec?.agent.name === "p")!;
    expect(child.spec!.brief).toContain("src/App.tsx");
    expect(t.orc.delegation(childId)).toBeDefined();
    t.runner.sessions.get("main")!.mode = "plan";
    expect(t.orc.delegation(childId)).toBeUndefined(); // the primary cannot delegate once the user is in Plan
    t.runner.sessions.get("main")!.mode = "acceptEdits";
    const ws = t.orc.runFor("main")!.agents.get(p.json!.agentId)!.workspace!;
    await t.orc.onSessionDeleted("main");
    expect(t.orc.runFor("main")).toBeUndefined();
    expect(t.runner.cancelled).toContain(childId);
    expect(fs.existsSync(ws.path)).toBe(false);
    expect(git(t.repo, "branch", "--list", ws.branch).trim()).not.toBe(""); // the branch (possible unintegrated work) is kept
    release();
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

  describe("review, integration and report", () => {
    const edit = (file: string, text: string): Script => ({ workspace }) => {
      fs.writeFileSync(path.join(workspace, file), text);
    };

    it("only the main orchestrator is offered the integration tools, and only when the pipeline is configured", async () => {
      const without = setup();
      expect(without.host().specs.map((s) => s.name)).not.toContain("integrate_agent");
      const t = setup({}, "acceptEdits", true);
      const names = t.host().specs.map((s) => s.name);
      expect(names).toEqual(expect.arrayContaining(["integrate_agent", "list_checkpoints", "checkpoint_diff", "rollback_integration", "final_report"]));
      // a primary has the delegation tools but can neither integrate nor roll back
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      t.runner.script = () => gate;
      const p = await t.spawn(t.host(), { name: "p", role: "coding", task: "x" });
      await waitFor(() => expect([...t.runner.sessions.values()].some((x) => x.spec?.agent.name === "p")).toBe(true));
      const ps = [...t.runner.sessions.entries()].find(([, x]) => x.spec?.agent.name === "p")!;
      const ph = t.orc.delegation(ps[0])!;
      expect(ph.specs.map((s) => s.name)).not.toContain("integrate_agent");
      expect(ph.handles("integrate_agent")).toBe(false);
      expect(ps[1].spec!.allowedTools).not.toContain("integrate_agent");
      expect(ps[1].spec!.allowedTools).not.toContain("rollback_integration");
      release();
      await t.wait(t.host(), [p.json!.agentId]);
    });

    it("integrates a completed agent after a passing check, keeps working diff access, and the report says VERIFIED", async () => {
      const t = setup({}, "acceptEdits", true);
      t.runner.script = edit("a.txt", "from agent\n");
      const h = t.host();
      const a = await t.spawn(h, { name: "coder", role: "coding", task: "edit a", files: ["a.txt"] });
      await t.wait(h);
      const r = await t.call(h, "integrate_agent", { id: a.json!.agentId, verify_command: "npm test" });
      const res = JSON.parse(r.content) as { ok: boolean; message: string; checkpoint: { id: string; status: string } };
      expect(r.isError).toBe(false);
      expect(res.ok).toBe(true);
      expect(fs.readFileSync(path.join(t.repo, "a.txt"), "utf8")).toBe("from agent\n");
      expect(t.commands.map((c) => c.command)).toEqual(["npm test", "npm test"]);
      expect(t.approvals).toContain('Integrate agent "coder" into your workspace');
      const run = t.orc.runFor("main")!;
      expect(run.graph.require(run.agents.get(a.json!.agentId)!.taskId).verification).toBe("passed");
      expect(run.registry.get(a.json!.agentId)!.status).toBe("completed");
      // the agent's temporary workspace is gone but its work can still be inspected
      await waitFor(() => expect(fs.existsSync(run.agents.get(a.json!.agentId)!.workspace!.path)).toBe(false));
      expect((await t.call(h, "agent_diff", { id: a.json!.agentId })).content).toContain("+from agent");
      const listed = JSON.parse((await t.call(h, "list_checkpoints", {})).content) as Array<{ id: string }>;
      expect(listed.map((c) => c.id)).toEqual([res.checkpoint.id]);
      const rep = JSON.parse((await t.call(h, "final_report", {})).content) as Record<string, any>;
      expect(rep.request).toBe("Please build the feature");
      expect(rep.finalVerification).toBe("VERIFIED");
      expect(rep.integratedFiles).toEqual(["a.txt"]);
      expect(rep.status.passed).toEqual(["coder"]);
      expect(rep.status.requiresUserAction).toEqual([]);
      expect(rep.tests[0]).toMatchObject({ command: "npm test", inTrialWorkspace: "passed", inWorkspaceAfterMerge: "passed" });
      expect(rep.agents[0]).toMatchObject({ name: "coder", provider: expect.any(String), model: expect.any(String) });
      expect(t.events).toEqual(expect.arrayContaining(["integration"]));
    });

    it("refuses to integrate an unfinished agent and one it does not know", async () => {
      const t = setup({}, "acceptEdits", true);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      t.runner.script = () => gate;
      const h = t.host();
      const a = await t.spawn(h, { name: "slow", role: "coding", task: "x" });
      await waitFor(() => expect(t.orc.runFor("main")!.registry.get(a.json!.agentId)!.status).toBe("running"));
      expect((await t.call(h, "integrate_agent", { id: a.json!.agentId })).content).toMatch(/Only a completed agent/);
      expect((await t.call(h, "integrate_agent", { id: "agent-nope" })).content).toMatch(/Unknown agent/);
      release();
      await t.wait(h);
    });

    it("without a check command the work is merged but reported NOT TESTED, never verified", async () => {
      const t = setup({}, "acceptEdits", true);
      t.runner.script = edit("new.txt", "x\n");
      const h = t.host();
      const a = await t.spawn(h, { name: "w", role: "coding", task: "add file" });
      await t.wait(h);
      const r = JSON.parse((await t.call(h, "integrate_agent", { id: a.json!.agentId })).content) as { message: string };
      expect(r.message).toContain("NOT TESTED");
      const rep = JSON.parse((await t.call(h, "final_report", {})).content) as Record<string, any>;
      expect(rep.finalVerification).toMatch(/^PARTIAL/);
      expect(rep.status.notTested).toEqual(["w"]);
      expect(rep.status.passed).toEqual([]);
      const run = t.orc.runFor("main")!;
      expect(run.graph.require(run.agents.get(a.json!.agentId)!.taskId).verification).toBe("unverified");
      await worktreesRemoved(t.root);
    });

    it("a failing check blocks the merge and the report says FAILED and what the user must do", async () => {
      const t = setup({}, "acceptEdits", true);
      t.verify.status = "error";
      t.runner.script = edit("a.txt", "broken\n");
      const h = t.host();
      const a = await t.spawn(h, { name: "bad", role: "coding", task: "break it", files: ["a.txt"] });
      await t.wait(h);
      const r = await t.call(h, "integrate_agent", { id: a.json!.agentId, verify_command: "npm test" });
      expect(r.isError).toBe(true);
      expect(fs.readFileSync(path.join(t.repo, "a.txt"), "utf8")).toBe("one\n");
      const run = t.orc.runFor("main")!;
      expect(run.graph.require(run.agents.get(a.json!.agentId)!.taskId).verification).toBe("failed");
      const rep = JSON.parse((await t.call(h, "final_report", {})).content) as Record<string, any>;
      expect(rep.finalVerification).toBe("FAILED");
      expect(rep.status.failed).toContain("bad");
      expect(rep.status.requiresUserAction.join("\n")).toMatch(/integration refused/);
    });

    it("two agents that edited the same file: the first integrates, the second is refused with the conflict and nothing is overwritten", async () => {
      const t = setup({ executionMode: "sequential" }, "acceptEdits", true);
      t.runner.script = ({ spec, workspace }) => {
        fs.writeFileSync(path.join(workspace, "a.txt"), `${spec.agent.name} version\n`);
      };
      const h = t.host();
      const a = await t.spawn(h, { name: "first", role: "coding", task: "edit a (1)", files: ["a.txt"] });
      const b = await t.spawn(h, { name: "second", role: "coding", task: "edit a (2)", files: ["a.txt"] });
      await t.wait(h);
      const ra = await t.call(h, "integrate_agent", { id: a.json!.agentId, verify_command: "t" });
      expect(ra.isError).toBe(false);
      const rb = await t.call(h, "integrate_agent", { id: b.json!.agentId, verify_command: "t" });
      expect(rb.isError).toBe(true);
      const res = JSON.parse(rb.content) as { stage: string; conflicts: string[] };
      expect(res.stage).toBe("conflict");
      expect(res.conflicts).toEqual(["a.txt"]);
      expect(fs.readFileSync(path.join(t.repo, "a.txt"), "utf8")).toBe("first version\n");
    });

    it("rolls an integration back through the tool, after the user approves", async () => {
      const t = setup({}, "acceptEdits", true);
      t.runner.script = edit("a.txt", "agent\n");
      const h = t.host();
      const a = await t.spawn(h, { name: "c", role: "coding", task: "edit" });
      await t.wait(h);
      const res = JSON.parse((await t.call(h, "integrate_agent", { id: a.json!.agentId })).content) as { checkpoint: { id: string } };
      const diff = (await t.call(h, "checkpoint_diff", { checkpoint_id: res.checkpoint.id })).content;
      expect(diff).toContain("+agent");
      const rb = await t.call(h, "rollback_integration", { checkpoint_id: res.checkpoint.id });
      expect(rb.isError).toBe(false);
      expect(fs.readFileSync(path.join(t.repo, "a.txt"), "utf8")).toBe("one\n");
      expect(t.events).toContain("rolled-back");
      expect((await t.call(h, "rollback_integration", { checkpoint_id: "ckpt-nope" })).content).toMatch(/Unknown checkpoint/);
    });

    it("final_report works with nothing integrated and says so", async () => {
      const t = setup({}, "acceptEdits", true);
      t.runner.script = edit("a.txt", "x\n");
      const h = t.host();
      await t.spawn(h, { name: "c", role: "coding", task: "edit" });
      await t.wait(h);
      const rep = JSON.parse((await t.call(h, "final_report", {})).content) as Record<string, any>;
      expect(rep.finalVerification).toMatch(/^NOT VERIFIED/);
      expect(rep.status.requiresUserAction[0]).toMatch(/finished but not integrated/);
      expect(rep.filesChanged).toEqual(["a.txt"]);
      expect(rep.integratedFiles).toEqual([]);
    });
  });
});
