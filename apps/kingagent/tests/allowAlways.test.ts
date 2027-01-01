// "Always allow": one exact command, for one project, chosen by the user. High-risk commands keep asking.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeTool, type ToolContext } from "../src/main/agent/tools";
import { decide } from "../src/main/agent/permissionPolicy";
import { ApprovalBroker } from "../src/main/approvals";
import { REMOTE_METHODS } from "../src/main/remote/rpc";
import { defaultSettings, normalizeSettings } from "../src/main/settings";
import { ToolLog } from "../src/main/toolLog";
import type { McpManager } from "../src/main/mcp/manager";
import type { ApprovalRequest } from "../src/shared/types";

let dir: string, asked: ApprovalRequest[], answer: "once" | "always" | "no", saved: string[], broker: ApprovalBroker;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-allow-"));
  asked = [];
  saved = [];
  answer = "once";
  broker = new ApprovalBroker((r) => {
    asked.push(r);
    queueMicrotask(() => (answer === "always" ? broker.respondAlways(r.id) : broker.respond({ id: r.id, approved: answer === "once" })));
  });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const ctx = (over: Partial<ToolContext> = {}): ToolContext => ({
  root: dir, mode: "manual", permissions: defaultSettings().permissions, approvals: broker,
  log: new ToolLog(path.join(dir, ".log")), mcp: {} as McpManager, signal: new AbortController().signal,
  allowedCommands: saved, rememberCommand: (c) => saved.push(c), ...over,
});
const run = (command: string, over: Partial<ToolContext> = {}) => executeTool({ id: "1", name: "run_command", input: { command } }, ctx(over), []);

describe("always allow a command", () => {
  it("saves the command when the user chooses it, and does not ask again", async () => {
    answer = "always";
    expect((await run("node --no-warnings -e 0")).status).toBe("ok");
    expect(saved).toEqual(["node --no-warnings -e 0"]);
    expect((await run("node --no-warnings -e 0")).status).toBe("ok");
    expect(asked).toHaveLength(1);
    expect(asked[0]!.canAlwaysAllow).toBe(true);
  });

  it("asks again for any other text, and saves nothing on a plain approval", async () => {
    await run("node -e 0");
    expect(saved).toEqual([]);
    saved.push("node -e 0");
    await run("node -e 1");
    expect(asked).toHaveLength(2);
  });

  it("never offers or honours it for high-risk commands", async () => {
    answer = "no";
    saved.push("git push");
    expect((await run("git push")).status).toBe("denied");
    expect(asked[0]!.canAlwaysAllow).toBeUndefined();
    expect(broker.respondAlways(asked[0]!.id)).toBe(false);
  });

  it("is not offered when the command carries a secret, or nothing can remember it", async () => {
    answer = "no";
    await run("echo token=abcdef123456");
    await run("node -e 0", { rememberCommand: undefined });
    expect(asked.map((a) => a.canAlwaysAllow)).toEqual([undefined, undefined]);
  });

  it("does not override Plan mode or a deny setting", () => {
    const op = { kind: "command" as const, command: "npm test", userAllowed: true };
    const perms = defaultSettings().permissions;
    expect(decide(op, "manual", perms).action).toBe("allow");
    expect(decide(op, "plan", perms).action).toBe("deny");
    expect(decide(op, "manual", { ...perms, runCommands: "deny" }).action).toBe("deny");
  });

  it("cannot be granted from a paired phone, and is kept per project in the settings", () => {
    expect(Object.keys(REMOTE_METHODS)).not.toContain("approval:allowAlways");
    const n = normalizeSettings({ ...defaultSettings(), allowedCommands: { "/p": [" npm test ", "npm test", "", 4], "/q": [] } });
    expect(n.allowedCommands).toEqual({ "/p": ["npm test"] });
  });
});
