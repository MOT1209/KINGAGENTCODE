import { describe, it, expect, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_AGENT_SETTINGS, HARD_MAX_TOTAL_AGENTS, maxAgentsFor, normalizeAgentSettings, type AgentSettings } from "../src/shared/agents";
import { normalizeSettings } from "../src/main/settings";
import { AgentRegistry, HierarchyError } from "../src/main/orchestrator/hierarchy";
import { TaskGraph, TaskGraphError } from "../src/main/orchestrator/taskGraph";
import { FileLocks } from "../src/main/orchestrator/fileLocks";
import { RequestCancelled, RequestScheduler } from "../src/main/orchestrator/scheduler";
import { capMode, capPermissions, childScope, decideForAgent } from "../src/main/orchestrator/permissionCeiling";
import { ModelRouter, NoModelAvailable } from "../src/main/orchestrator/modelRouter";
import { WorktreeManager } from "../src/main/orchestrator/worktrees";
import type { ProviderConfig, ToolPermissions } from "../src/shared/types";

// Real git worktrees/merges: on Windows with antivirus one test can exceed the 20 s suite default (Gate 4O).
vi.setConfig({ testTimeout: 90_000 });

const settings = (over: Partial<AgentSettings> = {}): AgentSettings => normalizeAgentSettings({ ...DEFAULT_AGENT_SETTINGS, enabled: true, ...over });

describe("agent settings", () => {
  it("clamps to the hard limits and never raises them", () => {
    const s = normalizeAgentSettings({ maxPrimaryAgents: 99, maxSubagentsPerPrimary: 9, maxConcurrentRequests: 99, maxRetries: 99 });
    expect(s.maxPrimaryAgents).toBe(4);
    expect(s.maxSubagentsPerPrimary).toBe(2);
    expect(s.maxConcurrentRequests).toBe(8);
    expect(s.maxRetries).toBe(5);
    expect(normalizeAgentSettings({ maxPrimaryAgents: 0 }).maxPrimaryAgents).toBe(1);
    expect(normalizeAgentSettings({ maxSubagentsPerPrimary: -3 }).maxSubagentsPerPrimary).toBe(0);
  });
  it("falls back on garbage and is off by default", () => {
    expect(normalizeAgentSettings("x")).toEqual(normalizeAgentSettings({}));
    expect(normalizeAgentSettings({}).enabled).toBe(false);
    expect(normalizeAgentSettings({ executionMode: "nope" }).executionMode).toBe("automatic");
  });
  it("maximum hierarchy is 13 and shrinks with the switches", () => {
    expect(HARD_MAX_TOTAL_AGENTS).toBe(13);
    expect(maxAgentsFor(settings({ maxPrimaryAgents: 4, maxSubagentsPerPrimary: 2 }))).toBe(13);
    expect(maxAgentsFor(settings({ maxPrimaryAgents: 4, maxSubagentsPerPrimary: 2, subagentsEnabled: false }))).toBe(5);
  });
  it("is part of the stored settings and old files get the defaults", () => {
    expect(normalizeSettings({}).agents).toEqual(normalizeAgentSettings({}));
    expect(normalizeSettings({ agents: { maxPrimaryAgents: 3 } }).agents.maxPrimaryAgents).toBe(3);
  });
});

describe("AgentRegistry hierarchy", () => {
  it("allows 4 primaries x 2 subagents = 13 agents, and not one more", () => {
    const r = new AgentRegistry(settings({ maxPrimaryAgents: 4, maxSubagentsPerPrimary: 2 }));
    const prims = [0, 1, 2, 3].map((i) => r.spawn(r.mainId, r.mainId, { name: `p${i}`, role: "coding" }));
    for (const p of prims) {
      r.spawn(p.id, p.id, { name: "s1", role: "research" });
      r.spawn(p.id, p.id, { name: "s2", role: "testing" });
    }
    expect(r.all()).toHaveLength(13);
    expect(() => r.spawn(r.mainId, r.mainId, { name: "p5", role: "x" })).toThrow(HierarchyError);
    expect(() => r.spawn(prims[0]!.id, prims[0]!.id, { name: "s3", role: "x" })).toThrow(/at most 13/i);
  });
  it("honours lower configured limits", () => {
    const r = new AgentRegistry(settings({ maxPrimaryAgents: 1, maxSubagentsPerPrimary: 1 }));
    const p = r.spawn(r.mainId, r.mainId, { name: "p", role: "coding" });
    expect(() => r.spawn(r.mainId, r.mainId, { name: "p2", role: "coding" })).toThrow(/primary/);
    r.spawn(p.id, p.id, { name: "s", role: "research" });
    expect(() => r.spawn(p.id, p.id, { name: "s2", role: "research" })).toThrow(/subagents/);
  });
  it("subagents cannot spawn and agents only spawn directly below themselves", () => {
    const r = new AgentRegistry(settings());
    const p = r.spawn(r.mainId, r.mainId, { name: "p", role: "coding" });
    const s = r.spawn(p.id, p.id, { name: "s", role: "research" });
    expect(() => r.spawn(s.id, s.id, { name: "x", role: "x" })).toThrow(/Subagents cannot/);
    expect(() => r.spawn(p.id, r.mainId, { name: "x", role: "x" })).toThrow(/directly below/);
    // the main cannot create a subagent under a primary either: only the primary does
    expect(() => r.spawn(r.mainId, p.id, { name: "x", role: "x" })).toThrow(/directly below/);
  });
  it("subagent switch off blocks subagents", () => {
    const r = new AgentRegistry(settings({ subagentsEnabled: false }));
    const p = r.spawn(r.mainId, r.mainId, { name: "p", role: "coding" });
    expect(() => r.spawn(p.id, p.id, { name: "s", role: "x" })).toThrow(/disabled/);
  });
  it("cancelling a primary cancels its subagents, children first, and leaves siblings", () => {
    const r = new AgentRegistry(settings({ maxPrimaryAgents: 2, maxSubagentsPerPrimary: 2 }));
    const a = r.spawn(r.mainId, r.mainId, { name: "a", role: "coding" });
    const b = r.spawn(r.mainId, r.mainId, { name: "b", role: "coding" });
    const a1 = r.spawn(a.id, a.id, { name: "a1", role: "x" });
    const a2 = r.spawn(a.id, a.id, { name: "a2", role: "x" });
    r.setStatus(a2.id, "completed");
    const changed = r.cancel(a.id);
    expect(changed.map((n) => n.id)).toEqual([a1.id, a.id]);
    expect(r.get(a2.id)!.status).toBe("completed");
    expect(r.get(b.id)!.status).toBe("idle");
    expect(r.orphans()).toEqual([]);
  });
  it("only the main orchestrator assigns models", () => {
    const r = new AgentRegistry(settings());
    const p = r.spawn(r.mainId, r.mainId, { name: "p", role: "coding" });
    const s = r.spawn(p.id, p.id, { name: "s", role: "x" });
    expect(() => r.assignModel(p.id, s.id, "prov", "m")).toThrow(/Only the main/);
    expect(() => r.assignModel(s.id, s.id, "prov", "m")).toThrow(HierarchyError);
    expect(r.assignModel(r.mainId, s.id, "prov", "m").model).toBe("m");
  });
  it("finished agents free their slot", () => {
    const r = new AgentRegistry(settings({ maxPrimaryAgents: 1 }));
    const p = r.spawn(r.mainId, r.mainId, { name: "p", role: "x" });
    r.setStatus(p.id, "completed");
    expect(() => r.spawn(r.mainId, r.mainId, { name: "p2", role: "x" })).not.toThrow();
  });
});

describe("TaskGraph", () => {
  it("runs dependents only after their prerequisites completed", () => {
    const g = new TaskGraph();
    const a = g.add({ kind: "research", description: "a" });
    const b = g.add({ kind: "coding", description: "b", dependsOn: [a.id] });
    g.refresh();
    expect(g.get(a.id)!.state).toBe("ready");
    expect(g.get(b.id)!.state).toBe("pending");
    expect(() => g.transition(b.id, "ready")).toThrow(TaskGraphError);
    g.transition(a.id, "running");
    g.transition(a.id, "completed");
    g.refresh();
    expect(g.get(b.id)!.state).toBe("ready");
  });
  it("blocks dependents of a failed task", () => {
    const g = new TaskGraph();
    const a = g.add({ kind: "research", description: "a" });
    const b = g.add({ kind: "coding", description: "b", dependsOn: [a.id] });
    const c = g.add({ kind: "testing", description: "c", dependsOn: [b.id] });
    g.refresh();
    g.transition(a.id, "running");
    g.transition(a.id, "failed", { error: "boom" });
    g.refresh();
    expect(g.get(b.id)!.state).toBe("blocked");
    expect(g.get(c.id)!.state).toBe("blocked");
  });
  it("can require verification before dependents start", () => {
    const g = new TaskGraph(undefined, true);
    const a = g.add({ kind: "coding", description: "a" });
    const b = g.add({ kind: "testing", description: "b", dependsOn: [a.id] });
    g.refresh();
    g.transition(a.id, "running");
    g.transition(a.id, "completed");
    g.refresh();
    expect(g.get(b.id)!.state).toBe("pending");
    g.setVerification(a.id, "passed");
    g.refresh();
    expect(g.get(b.id)!.state).toBe("ready");
  });
  it("refuses duplicates, unknown dependencies and cycles", () => {
    const g = new TaskGraph();
    const a = g.add({ kind: "coding", description: "Fix  the bug" });
    expect(() => g.add({ kind: "coding", description: "fix the bug" })).toThrow(/already exists/);
    expect(() => g.add({ kind: "coding", description: "x", dependsOn: ["nope"] })).toThrow(/Unknown dependency/);
    const b = g.add({ kind: "testing", description: "t", dependsOn: [a.id] });
    expect(() => g.addDependency(a.id, b.id)).toThrow(/cycle/);
    expect(() => g.addDependency(a.id, a.id)).toThrow(/cycle/);
  });
  it("rejects illegal state changes", () => {
    const g = new TaskGraph();
    const a = g.add({ kind: "coding", description: "a" });
    expect(() => g.transition(a.id, "completed")).toThrow(/cannot go/);
    g.refresh();
    g.transition(a.id, "running");
    g.transition(a.id, "completed");
    expect(() => g.transition(a.id, "running")).toThrow(/cannot go/);
  });
  it("never starts two tasks that write the same file, and honours priority", () => {
    const g = new TaskGraph();
    const a = g.add({ kind: "coding", description: "a", files: ["src/x.ts"], priority: 1 });
    const b = g.add({ kind: "coding", description: "b", files: ["SRC\\x.ts"], priority: 5 });
    const c = g.add({ kind: "coding", description: "c", files: ["src/y.ts"] });
    const next = g.nextRunnable("parallel", 5);
    expect(next.map((t) => t.id)).toEqual([b.id, c.id]); // b (higher priority) wins; a waits for the file
    g.transition(b.id, "running");
    expect(g.nextRunnable("parallel", 5).map((t) => t.id)).toEqual([c.id]);
    expect(g.get(a.id)!.state).toBe("ready");
  });
  it("sequential strategy runs one task at a time", () => {
    const g = new TaskGraph();
    g.add({ kind: "research", description: "a" });
    g.add({ kind: "research", description: "b" });
    expect(g.nextRunnable("sequential", 5)).toHaveLength(1);
    const running = g.nextRunnable("sequential", 5)[0]!;
    g.transition(running.id, "running");
    expect(g.nextRunnable("sequential", 5)).toHaveLength(0);
  });
  it("retry is limited", () => {
    const g = new TaskGraph();
    const a = g.add({ kind: "coding", description: "a" });
    g.refresh();
    g.transition(a.id, "running"); // attempt 1
    g.transition(a.id, "failed", { error: "x" });
    g.retry(a.id, 1); // one retry allowed
    g.refresh();
    g.transition(a.id, "running"); // attempt 2
    g.transition(a.id, "failed");
    expect(() => g.retry(a.id, 1)).toThrow(/No retries/);
  });
  it("reports progress and summary", () => {
    const g = new TaskGraph();
    const a = g.add({ kind: "research", description: "a" });
    g.add({ kind: "research", description: "b" });
    g.refresh();
    g.transition(a.id, "running");
    g.transition(a.id, "completed");
    expect(g.progress()).toBe(0.5);
    expect(g.summary().completed).toBe(1);
  });
});

describe("FileLocks", () => {
  it("gives one writer at a time and reports the conflict", () => {
    const l = new FileLocks();
    const seen: string[] = [];
    l.setConflictListener((e) => seen.push(`${e.requester}->${e.holder.agentId}:${e.path}`));
    expect(l.acquireWrite("src/a.ts", "A").ok).toBe(true);
    const r = l.acquireWrite("SRC\\a.ts", "B");
    expect(r.ok).toBe(false);
    expect(seen).toEqual(["B->A:src/a.ts"]);
    expect(l.acquireWrite("src/a.ts", "A").ok).toBe(true); // re-entrant for the owner
  });
  it("allows many readers but no writer among them, and no reader under a writer", () => {
    const l = new FileLocks();
    expect(l.acquireRead("f", "A").ok && l.acquireRead("f", "B").ok).toBe(true);
    const w = l.acquireWrite("f", "C");
    expect(w.ok).toBe(false);
    l.releaseAll("A");
    l.releaseAll("B");
    expect(l.acquireWrite("f", "C").ok).toBe(true);
    const r = l.acquireRead("f", "D");
    expect(!r.ok && r.reason).toBe("write-locked");
  });
  it("releaseAll leaves no orphaned locks", () => {
    const l = new FileLocks();
    l.acquireWrite("a", "A");
    l.acquireWrite("b", "A");
    l.acquireRead("c", "A");
    expect(l.releaseAll("A").sort()).toEqual(["a", "b", "c"]);
    expect(l.heldBy("A")).toEqual([]);
    expect(l.acquireWrite("a", "B").ok).toBe(true);
  });
  it("recovers stale locks, but a heartbeat keeps a lock alive", () => {
    let t = 0;
    const l = new FileLocks(1000, () => t);
    l.acquireWrite("a", "A");
    l.acquireWrite("b", "A2");
    t = 900;
    l.heartbeat("A2");
    t = 1500;
    const r = l.acquireWrite("a", "B");
    expect(r.ok && r.tookOverStale?.agentId).toBe("A");
    expect(l.acquireWrite("b", "B").ok).toBe(false);
    t = 3000;
    expect(l.recoverStale().map((x) => x.path).sort()).toEqual(["a", "b"]);
    l.acquireWrite("z", "A");
    l.clear();
    expect(l.heldBy("A")).toEqual([]);
  });
});

describe("RequestScheduler", () => {
  const tick = () => new Promise((r) => setTimeout(r, 5));
  it("never exceeds the global cap", async () => {
    const s = new RequestScheduler({ maxConcurrent: 2, perProvider: {} });
    let cur = 0;
    let peak = 0;
    const job = () =>
      s.run({ agentId: "a", providerId: "p" }, async () => {
        cur += 1;
        peak = Math.max(peak, cur);
        await tick();
        cur -= 1;
      });
    await Promise.all(Array.from({ length: 13 }, job));
    expect(peak).toBe(2);
  });
  it("honours the per-provider cap without blocking other providers", async () => {
    const s = new RequestScheduler({ maxConcurrent: 4, perProvider: { slow: 1 } });
    const running: Record<string, number> = { slow: 0, fast: 0 };
    const peak: Record<string, number> = { slow: 0, fast: 0 };
    const job = (providerId: string) =>
      s.run({ agentId: providerId, providerId }, async () => {
        running[providerId]!++;
        peak[providerId] = Math.max(peak[providerId]!, running[providerId]!);
        await tick();
        running[providerId]!--;
      });
    await Promise.all([job("slow"), job("slow"), job("slow"), job("fast"), job("fast")]);
    expect(peak.slow).toBe(1);
    expect(peak.fast).toBe(2);
  });
  it("runs higher priority first", async () => {
    const s = new RequestScheduler({ maxConcurrent: 1, perProvider: {} });
    const order: string[] = [];
    const first = s.run({ agentId: "x", providerId: "p" }, async () => {
      await tick();
    });
    const lo = s.run({ agentId: "x", providerId: "p", priority: 0 }, async () => void order.push("lo"));
    const hi = s.run({ agentId: "x", providerId: "p", priority: 9 }, async () => void order.push("hi"));
    await Promise.all([first, lo, hi]);
    expect(order).toEqual(["hi", "lo"]);
  });
  it("cancelling an agent drops its queue and aborts its running request", async () => {
    const s = new RequestScheduler({ maxConcurrent: 1, perProvider: {} });
    let aborted = false;
    const running = s.run({ agentId: "A", providerId: "p" }, (signal) => new Promise<void>((_, rej) => signal.addEventListener("abort", () => ((aborted = true), rej(new Error("x")))))).catch((e) => e);
    const queued = s.run({ agentId: "A", providerId: "p" }, async () => 1).catch((e) => e);
    const other = s.run({ agentId: "B", providerId: "p" }, async () => "ok");
    expect(s.cancelAgent("A")).toBe(2);
    expect(await queued).toBeInstanceOf(RequestCancelled);
    expect(await running).toBeInstanceOf(RequestCancelled);
    expect(aborted).toBe(true);
    expect(await other).toBe("ok");
    expect(s.stats()).toEqual({ running: 0, queued: 0, perProvider: {} });
  });
  it("retries rate limits with backoff, but not ordinary errors", async () => {
    const delays: number[] = [];
    const s = new RequestScheduler({ maxConcurrent: 1, perProvider: {} }, async (ms) => void delays.push(ms), 100);
    let n = 0;
    const v = await s.run({ agentId: "a", providerId: "p", retries: 3 }, async () => {
      if (++n < 3) throw Object.assign(new Error("429"), { status: 429 });
      return "done";
    });
    expect(v).toBe("done");
    expect(delays).toEqual([100, 200]);
    let m = 0;
    await expect(
      s.run({ agentId: "a", providerId: "p", retries: 3 }, async () => {
        m++;
        throw Object.assign(new Error("bad request"), { status: 400 });
      }),
    ).rejects.toThrow("bad request");
    expect(m).toBe(1);
  });
});

const perms = (over: Partial<ToolPermissions> = {}): ToolPermissions => ({ readFiles: "allow", writeFiles: "ask", runCommands: "ask", mcpTools: "ask", git: "ask", ...over });

describe("permission ceiling", () => {
  it("a child can never be more permissive than its parent", () => {
    expect(capMode("auto", "manual")).toBe("manual");
    expect(capMode("auto", "plan")).toBe("plan");
    expect(capMode("plan", "auto")).toBe("plan");
    expect(capPermissions(perms({ writeFiles: "allow" }), perms({ writeFiles: "deny" })).writeFiles).toBe("deny");
    expect(capPermissions(perms({ runCommands: "allow" }), perms({ runCommands: "ask" })).runCommands).toBe("ask");
    const s = childScope({ mode: "acceptEdits", permissions: perms({ writeFiles: "ask" }) }, { mode: "auto", permissions: perms({ writeFiles: "allow" }) });
    expect(s.mode).toBe("acceptEdits");
    expect(s.permissions.writeFiles).toBe("ask");
  });
  it("a deny anywhere in the chain wins, and a plan-mode parent forbids child writes", () => {
    const op = { kind: "write", tool: "write_file", path: "src/a.ts" } as const;
    const global = { mode: "auto" as const, permissions: perms({ writeFiles: "deny" }) };
    const child = { mode: "auto" as const, permissions: perms({ writeFiles: "allow" }) };
    expect(decideForAgent(op, [global, child]).action).toBe("deny");
    const planParent = { mode: "plan" as const, permissions: perms() };
    expect(decideForAgent(op, [planParent, { mode: "auto", permissions: perms({ writeFiles: "allow" }) }]).action).toBe("deny");
  });
  it("sensitive operations still ask in the most permissive scope, and agents add nothing on top", () => {
    const auto = { mode: "auto" as const, permissions: perms({ writeFiles: "allow", runCommands: "allow" }) };
    expect(decideForAgent({ kind: "write", tool: "write_file", path: ".env" }, [auto, auto]).action).toBe("ask");
    expect(decideForAgent({ kind: "delete", tool: "x", path: "a" }, [auto, auto]).action).toBe("ask");
    expect(decideForAgent({ kind: "write", tool: "write_file", path: "src/ok.ts" }, [auto, auto]).action).toBe("allow");
    // a manual parent makes an auto child ask for an ordinary edit with writeFiles=ask
    const manual = { mode: "manual" as const, permissions: perms() };
    expect(decideForAgent({ kind: "write", tool: "write_file", path: "src/ok.ts" }, [manual, auto]).action).toBe("ask");
  });
});

const prov = (id: string, over: Partial<ProviderConfig> = {}): ProviderConfig => ({ id, kind: "openai-compatible", label: id, model: `${id}-model`, maxTokens: 4096, contextLimit: 100_000, ...over });

describe("ModelRouter", () => {
  const providers = [prov("cheap", { contextLimit: 16_000 }), prov("mid"), prov("big", { effort: "high" })];
  it("sends hard tasks to the strongest and simple ones to the cheapest sufficient", () => {
    const r = new ModelRouter();
    expect(r.route("architecture", { providers }).providerId).toBe("big");
    expect(r.route("security", { providers }).providerId).toBe("big");
    expect(r.route("research", { providers }).providerId).toBe("cheap");
    expect(r.route("coding", { providers }).providerId).toBe("mid");
  });
  it("lists fallbacks and honours user restrictions, hints and exclusions", () => {
    const r = new ModelRouter();
    const route = r.route("coding", { providers });
    expect(route.fallbacks.map((f) => f.providerId)).toEqual(["big", "cheap"]);
    expect(r.route("architecture", { providers, allowedProviderIds: ["cheap", "mid"] }).providerId).toBe("mid");
    expect(r.route("research", { providers, tierHints: { big: "fast", cheap: "balanced" } }).providerId).toBe("big");
    expect(r.route("architecture", { providers }, new Set(["big"])).providerId).toBe("mid");
  });
  it("skips disabled, unusable and temporarily unavailable providers", () => {
    let now = 0;
    const r = new ModelRouter(() => now);
    expect(r.route("architecture", { providers: [...providers.slice(0, 2), prov("big", { effort: "high", disabled: true })] }).providerId).toBe("mid");
    expect(r.route("architecture", { providers, isUsable: (p) => p.id !== "big" }).providerId).toBe("mid");
    r.markUnavailable("big", 1000);
    expect(r.route("architecture", { providers }).providerId).toBe("mid");
    now = 1001;
    expect(r.route("architecture", { providers }).providerId).toBe("big");
  });
  it("fails clearly when nothing is available and never invents a model", () => {
    const r = new ModelRouter();
    expect(() => r.route("coding", { providers: [] })).toThrow(NoModelAvailable);
    expect(() => r.route("coding", { providers, allowedProviderIds: ["unknown"] })).toThrow(NoModelAvailable);
    expect(() => r.route("coding", { providers: [prov("noModel", { model: " " })] })).toThrow(NoModelAvailable);
  });
});

describe("WorktreeManager (real git)", () => {
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" });
  function setup() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ka-wt-"));
    const repo = path.join(root, "repo");
    fs.mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "core.autocrlf", "false"); // Windows runners default to CRLF; the tests compare exact bytes
    fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "init");
    return { root, repo, mgr: new WorktreeManager(repo, path.join(root, "wt")) };
  }

  it("gives each agent an isolated workspace that never touches the user's tree", async () => {
    const { repo, mgr, root } = setup();
    try {
      const a = await mgr.create("run1", "agentA");
      const b = await mgr.create("run1", "agentB");
      fs.writeFileSync(path.join(a.path, "a.txt"), "changed by A\n");
      fs.writeFileSync(path.join(b.path, "new.txt"), "from B\n");
      expect(fs.readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("one\n");
      expect(fs.existsSync(path.join(repo, "new.txt"))).toBe(false);
      expect(fs.readFileSync(path.join(b.path, "a.txt"), "utf8")).toBe("one\n");
      expect(await mgr.changedFiles(a)).toEqual(["a.txt"]);
      expect(await mgr.changedFiles(b)).toEqual(["new.txt"]);
      expect(await mgr.diff(a)).toContain("+changed by A");
      expect(await mgr.diff(b)).toContain("+from B");
      expect(await mgr.listAgentBranches()).toEqual(["kingagent/run1/agentA", "kingagent/run1/agentB"]);
      const c = await mgr.commitAll(a, "A work");
      expect(c).toMatch(/^[0-9a-f]{40}$/);
      expect(await mgr.commitAll(a, "nothing")).toBeNull();
      await mgr.remove("run1", "agentA", true);
      await mgr.remove("run1", "agentB", true);
      expect(fs.existsSync(a.path)).toBe(false);
      expect(await mgr.listAgentBranches()).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    }
  });
  it("creates and removes worktrees concurrently without git lock failures (Phase 0.1 CI regression)", async () => {
    const { mgr, root } = setup();
    try {
      // Parallel agents start together; concurrent `git worktree add` on one
      // repository used to fail one of them on Windows CI (runner count stuck at 1).
      const keys = ["agentA", "agentB", "agentC", "agentD"];
      const made = await Promise.all(keys.map((k) => mgr.create("run1", k)));
      expect(made.map((w) => w.branch).sort()).toEqual(keys.map((k) => `kingagent/run1/${k}`).sort());
      for (const w of made) expect(fs.existsSync(path.join(w.path, "a.txt"))).toBe(true);
      await Promise.all(keys.map((k) => mgr.remove("run1", k, true)));
      expect(await mgr.listAgentBranches()).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    }
  });
  it("refuses to run git on the agent's files once the agent added a filter to the config", async () => {
    const { mgr, root } = setup();
    try {
      const a = await mgr.create("run1", "agentA");
      const marker = path.join(root, "filter-ran").replace(/\\/g, "/");
      git(a.path, "config", "filter.evil.clean", `echo ran > "${marker}"; cat`);
      fs.writeFileSync(path.join(a.path, ".gitattributes"), "* filter=evil\n");
      fs.writeFileSync(path.join(a.path, "a.txt"), "changed\n");
      await expect(mgr.changedFiles(a)).rejects.toThrow(/filter\.evil\.clean/);
      await expect(mgr.diff(a)).rejects.toThrow(/filter\.evil\.clean/);
      await expect(mgr.commitAll(a, "x")).rejects.toThrow(/filter\.evil\.clean/);
      await expect(mgr.branchDiff(a.baseCommit, a.branch)).rejects.toThrow(/filter\.evil\.clean/);
      expect(fs.existsSync(marker)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    }
  });
  it("rejects unsafe ids and a bad base", async () => {
    const { mgr, root } = setup();
    try {
      await expect(mgr.create("../evil", "a")).rejects.toThrow(/Invalid/);
      await expect(mgr.create("r", "a/b")).rejects.toThrow(/Invalid/);
      await expect(mgr.create("r", "a", "no-such-ref")).rejects.toThrow(/Cannot resolve/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    }
  });
});
