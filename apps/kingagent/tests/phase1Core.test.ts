import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TASK_DOMAINS, deserializeTaskSpec, serializeTaskSpec, validateTaskSpec } from "../src/shared/task";
import { buildTaskSpec, classifyDeterministic, classifyTask, correctClassification } from "../src/main/core/classifier";
import { CapabilityRegistry, evaluateCapability } from "../src/main/core/capabilities";
import { WorkspaceManager } from "../src/main/core/workspaces";
import { runTask } from "../src/main/core/taskPipeline";
import { normalizeCoreSettings, normalizeSettings } from "../src/main/settings";
import { buildSystemPrompt } from "../src/main/agent/systemPrompt";
import { ModelRouter, routeForDomain } from "../src/main/orchestrator/modelRouter";
import type { ProviderConfig } from "../src/shared/types";

describe("task domains and TaskSpec", () => {
  it("supports every domain and rejects invalid specs", () => {
    for (const domain of TASK_DOMAINS) {
      const spec = buildTaskSpec(classifyDeterministic("hello"), {});
      spec.domain = domain;
      expect(validateTaskSpec(spec).ok).toBe(true);
      expect(deserializeTaskSpec(serializeTaskSpec(spec)).domain).toBe(domain);
    }
    expect(validateTaskSpec({ domain: "nope" }).ok).toBe(false);
    expect(validateTaskSpec(null).ok).toBe(false);
    const spec = buildTaskSpec(classifyDeterministic("Fix this React bug"), {});
    expect(validateTaskSpec({ ...spec, objective: "" }).ok).toBe(false);
  });
});

describe("classification ar/en/de, mixed, correction, no escalation", () => {
  it("classifies examples in three languages", () => {
    expect(classifyDeterministic("Fix this React bug").domain).toBe("coding");
    expect(classifyDeterministic("Research competitors in this market").domain).toBe("research");
    expect(classifyDeterministic("Summarize this PDF").domain).toBe("documents");
    expect(classifyDeterministic("Analyze this spreadsheet").domain).toBe("data_analysis");
    expect(classifyDeterministic("Compare these websites").domain).toBe("browser");
    expect(classifyDeterministic("Organize these files every day").domain).toBe("automation");
    expect(classifyDeterministic("أصلح خطأ برمجي في الكود").domain).toBe("coding");
    expect(classifyDeterministic("ابحث عن المنافسين في السوق").domain).toBe("research");
    expect(classifyDeterministic("لخص هذا المستند").domain).toBe("documents");
    expect(classifyDeterministic("حلل البيانات في جدول بيانات").domain).toBe("data_analysis");
    expect(classifyDeterministic("Recherchieren: Wettbewerber im Markt").domain).toBe("research");
    expect(classifyDeterministic("Dokument zusammenfassen").domain).toBe("documents");
    expect(classifyDeterministic("Daten analysieren in der Tabelle").domain).toBe("data_analysis");
    expect(classifyDeterministic("hello there").domain).toBe("general");
  });
  it("represents mixed domains explicitly and preserves the request", () => {
    const c = classifyDeterministic("Research competitors and analyze this spreadsheet data");
    expect(c.secondaryDomains.length).toBeGreaterThan(0);
    expect(c.userRequest).toContain("Research competitors");
    const fixed = correctClassification(c, "documents");
    expect(fixed.domain).toBe("documents");
    expect(fixed.source).toBe("user");
  });
  it("model fallback is optional and failure-safe", async () => {
    const det = await classifyTask("something ambiguous");
    expect(det.domain).toBe("general");
    const model = await classifyTask("something ambiguous", { classify: async () => ({ domain: "research" }) });
    expect(model.domain).toBe("research");
    const broken = await classifyTask("something ambiguous", { classify: async () => { throw new Error("down"); } });
    expect(broken.domain).toBe("general");
  });
});

describe("capabilities and permission gateway", () => {
  it("MCP without metadata is most restrictive; classification cannot elevate", () => {
    const reg = new CapabilityRegistry();
    const cap = reg.registerExternalTool("gmail", "send_email");
    expect(cap.approvalPolicy).toBe("always_ask");
    expect(cap.riskLevel).toBe("high");
    expect(evaluateCapability(cap, { modes: { mcpTools: "allow" } })).toBe("ask");
    expect(evaluateCapability(cap, { modes: { mcpTools: "deny" } })).toBe("deny");
    // Parent ceiling caps subagents.
    expect(evaluateCapability(cap, { modes: { mcpTools: "allow" }, parentCeiling: { mcpTools: "deny" } })).toBe("deny");
    const rea = reg.registerExternalTool("rea", "mcp__rea__inspect");
    expect(rea.executionEnvironment).toBe("rea");
  });
});

describe("generalized workspaces over PathGuard", () => {
  it("resolves inside roots and refuses traversal, symlink escape and sensitive roots", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "ka-ws-"));
    const docs = path.join(base, "docs"); fs.mkdirSync(docs);
    const outside = path.join(base, "outside"); fs.mkdirSync(outside);
    // A junction needs no admin/Developer Mode on Windows and escapes the root the same way.
    fs.symlinkSync(outside, path.join(docs, "link"), "junction");
    const wm = new WorkspaceManager([{ type: "document_workspace", root: docs }]);
    expect(wm.resolve("document_workspace", "a.txt")).toContain("a.txt");
    expect(() => wm.resolve("document_workspace", "../outside/secret.txt")).toThrow(/outside/);
    expect(() => wm.resolve("document_workspace", "link/secret.txt")).toThrow(/outside/);
    expect(() => wm.resolve("data_workspace", "x.csv")).toThrow(/No data_workspace/);
    expect(() => new WorkspaceManager([{ type: "general_workspace", root: path.join(base, ".ssh") }])).toThrow(/sensitive/);
  });
});

describe("settings migration from 0.3.4", () => {
  it("adds core defaults without losing providers/permissions/MCP", () => {
    const old = normalizeSettings({
      providers: [{ id: "p1", kind: "anthropic", label: "P", model: "m", maxTokens: 1, contextLimit: 1 }],
      permissions: { readFiles: "deny", writeFiles: "deny", runCommands: "deny", mcpTools: "deny", git: "deny" },
      mcpServers: [], unknownFutureField: true,
    });
    expect(old.providers[0]!.id).toBe("p1");
    expect(old.permissions.writeFiles).toBe("deny");
    expect(old.core?.classificationEnabled).toBe(true);
    expect(normalizeCoreSettings({ workspaceRoots: { document_workspace: "/tmp/docs", bogus: "/x" } }).workspaceRoots)
      .toEqual({ document_workspace: "/tmp/docs" });
  });
});

describe("prompt blocks preserve coding behavior", () => {
  const base = {
    summary: { name: "x", root: "/x", fileCount: 1, truncated: false, topExtensions: [], manifests: [], isGitRepo: false, readmeExcerpt: "", branch: null },
    mode: "manual" as const, reaAvailable: false, runsOwnTools: false, platform: "linux" as const,
  };
  it("coding prompt unchanged; other domains add a block", () => {
    expect(buildSystemPrompt(base)).toBe(buildSystemPrompt({ ...base, domain: "coding" }));
    expect(buildSystemPrompt({ ...base, domain: "research" })).toContain("Research task");
    expect(buildSystemPrompt(base)).toContain("coding agent");
  });
});

describe("domain model routing", () => {
  const provider = (id: string): ProviderConfig => ({
    id, kind: "openai-compatible", label: id, model: "m", maxTokens: 1, contextLimit: 100_000,
  });
  it("only uses configured providers and declared capabilities", () => {
    const router = new ModelRouter();
    const route = routeForDomain(router, "research", { providers: [provider("a"), provider("b")] });
    expect(["a", "b"]).toContain(route.providerId);
    expect(() => routeForDomain(router, "documents", {
      providers: [provider("a")], requiredModelCapabilities: ["vision"], modelCapabilities: {},
    })).toThrow();
    const vision = routeForDomain(router, "documents", {
      providers: [provider("a"), provider("b")], requiredModelCapabilities: ["vision"],
      modelCapabilities: { b: ["vision"] },
    });
    expect(vision.providerId).toBe("b");
  });
});

describe("task pipeline through injected AgentManager executor", () => {
  it("classifies, executes, validates; computer_use needs approval; cancellation works", async () => {
    const caps = new CapabilityRegistry();
    const deps = {
      capabilities: caps,
      permissions: { modes: { readFiles: "allow" as const } },
      executor: { execute: async () => ({ output: "done" }) },
    };
    const ok = await runTask("Fix this React bug", deps);
    expect(ok.status).toBe("completed");
    expect(ok.spec.domain).toBe("coding");
    const approval = await runTask("Open the app and click the button on the desktop", deps);
    expect(approval.status).toBe("needs_approval");
    const ac = new AbortController(); ac.abort();
    const cancelled = await runTask("Fix this React bug", deps, ac.signal);
    expect(cancelled.status).toBe("cancelled");
  });
});
