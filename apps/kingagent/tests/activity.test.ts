// Issue #24 (agent activity errors): a tool item must never stay "running"
// after its task ends. An external provider cancelled or erroring mid-tool may
// never send the tool's end event, which left the activity panel spinning.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentManager } from "../src/main/agent/manager";
import { ApprovalBroker } from "../src/main/approvals";
import { McpManager } from "../src/main/mcp/manager";
import { SessionStore } from "../src/main/sessions";
import { defaultSettings } from "../src/main/settings";
import { ToolLog } from "../src/main/toolLog";
import { resolveLaunch } from "../src/rea/main/reaLauncher";
import type { Settings } from "../src/shared/types";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("agent activity lifecycle (Issue #24)", () => {
  it("settles a still-running tool item when the task ends in error", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-activity-"));
    dirs.push(dir);
    const project = path.join(dir, "project");
    fs.mkdirSync(project);
    const settings: Settings = defaultSettings();
    settings.activeProviderId = "ollama";
    // Nothing listens here: the turn fails fast, exercising the finally path.
    settings.providers = settings.providers.map((p) =>
      p.id === "ollama" ? { ...p, baseUrl: "http://127.0.0.1:9/v1", model: "scripted" } : p,
    );
    const agent = new AgentManager({
      sessions: new SessionStore(path.join(dir, "sessions")),
      approvals: new ApprovalBroker(() => {}),
      log: new ToolLog(path.join(dir, "logs")),
      mcp: new McpManager(() => {}, "test", resolveLaunch),
      getSettings: () => settings,
      getSecret: () => undefined,
      emit: () => {},
    });
    const session = agent.create(project, "manual");
    // Simulate an external tool whose end event never arrived.
    session.transcript.push({ kind: "tool", id: "ext-1", name: "Bash", input: {}, status: "running", at: new Date().toISOString() });

    await agent.send(session.id, "hello").catch(() => undefined);

    const tools = agent.load(session.id).transcript.filter((t) => t.kind === "tool");
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({ id: "ext-1", status: "error" });
    expect(agent.isRunning(session.id)).toBe(false);
  });
});
