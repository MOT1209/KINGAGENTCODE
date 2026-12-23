/**
 * Runs the ten evaluation tasks with a REAL model. Costs money with a paid provider.
 *
 *   KINGAGENT_EVAL=1 KINGAGENT_EVAL_MODEL=qwen2.5:7b npx vitest run tests/agentEval.live.test.ts
 *
 * Settings: KINGAGENT_EVAL_BASE_URL (default: local Ollama), KINGAGENT_EVAL_API_KEY,
 * KINGAGENT_EVAL_KIND (openai-compatible | anthropic), KINGAGENT_EVAL_ONLY (task ids, comma-separated).
 * Every approval is granted, inside a temporary folder; commands the model runs are real.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AgentManager } from "../src/main/agent/manager";
import { ApprovalBroker } from "../src/main/approvals";
import { McpManager } from "../src/main/mcp/manager";
import { SessionStore } from "../src/main/sessions";
import { defaultSettings } from "../src/main/settings";
import { ToolLog } from "../src/main/toolLog";
import { resolveLaunch } from "../src/rea/main/reaLauncher";
import { prepare, TASKS } from "./eval/tasks";

const live = process.env.KINGAGENT_EVAL === "1";
const entry = vi.hoisted(() => ({ data: "" }));
vi.mock("../src/main/data/dataProcess?modulePath", () => ({ get default() { return entry.data; } }));

const only = process.env.KINGAGENT_EVAL_ONLY?.split(",");
const results: Array<Record<string, string | number | boolean>> = [];

describe.skipIf(!live)("agent evaluation with a real model", () => {
  let built: string;
  beforeAll(async () => {
    built = fs.mkdtempSync(path.join(os.tmpdir(), "ka-eval-build-"));
    await build({ configFile: false, logLevel: "silent", build: { ssr: path.resolve("src/main/data/dataProcess.ts"), outDir: built, rollupOptions: { output: { format: "es", entryFileNames: "dataProcess.mjs" } } }, ssr: { noExternal: true } });
    entry.data = path.join(built, "dataProcess.mjs");
  }, 60_000);
  afterAll(() => {
    fs.rmSync(built, { recursive: true, force: true });
    const passed = results.filter((r) => r.passed).length;
    console.log(`\nEVAL ${process.env.KINGAGENT_EVAL_MODEL}: ${passed}/${results.length} passed`);
    console.table(results);
  });

  it.each(TASKS.filter((t) => !only || only.includes(t.id)).map((t) => [t.id, t] as const))("%s", { timeout: 600_000 }, async (id, task) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ka-eval-"));
    const project = path.join(dir, "project");
    fs.mkdirSync(project);
    prepare(project, task);
    const kind = process.env.KINGAGENT_EVAL_KIND === "anthropic" ? "anthropic" : "openai-compatible";
    const settings = defaultSettings();
    const preset = settings.providers.find((p) => p.id === (kind === "anthropic" ? "anthropic" : "ollama"))!;
    settings.activeProviderId = preset.id;
    const baseUrl = process.env.KINGAGENT_EVAL_BASE_URL ?? (kind === "anthropic" ? undefined : "http://localhost:11434/v1");
    settings.providers = [{ ...preset, ...(baseUrl ? { baseUrl } : {}), model: process.env.KINGAGENT_EVAL_MODEL ?? preset.model }];
    settings.permissions = { ...settings.permissions, writeFiles: "allow", runCommands: "allow" };
    const approvals: ApprovalBroker = new ApprovalBroker((r) => queueMicrotask(() => approvals.respond({ id: r.id, approved: true })));
    let reason = "";
    const agent = new AgentManager({
      sessions: new SessionStore(path.join(dir, "sessions")),
      approvals,
      log: new ToolLog(path.join(dir, "logs")),
      mcp: new McpManager(() => {}, "eval", resolveLaunch),
      getSettings: () => settings,
      getSecret: () => process.env.KINGAGENT_EVAL_API_KEY,
      emit: (e) => { if (e.type === "done") reason = e.reason; },
    });
    const session = agent.create(project, task.mode ?? "auto");
    const started = Date.now();
    await agent.send(session.id, task.prompt);
    const record = agent.load(session.id);
    const answer = record.transcript.flatMap((t) => (t.kind === "assistant" ? [t.text] : [])).join("\n");
    const problem = reason === "completed" ? task.check(project, answer) : `ended: ${reason}`;
    results.push({ task: id, passed: !problem, seconds: Math.round((Date.now() - started) / 1000), tools: record.transcript.filter((t) => t.kind === "tool").length, inputTokens: record.usage?.input ?? 0, outputTokens: record.usage?.output ?? 0, problem: problem ?? "" });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    expect(problem).toBeNull();
  });
});
