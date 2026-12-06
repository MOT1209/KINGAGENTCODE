// Live provider check against a REAL model endpoint. Opt-in: it is skipped
// unless KINGAGENT_LIVE_KIND is set. Secrets come only from the environment.
//
//   KINGAGENT_LIVE_KIND     anthropic | openai-compatible | responses
//   KINGAGENT_LIVE_MODEL    model id
//   KINGAGENT_LIVE_BASEURL  API root (openai-compatible: the /v1 root; anthropic: optional)
//   KINGAGENT_LIVE_KEY      API key (optional for local servers such as Ollama)
//
// Example (Ollama):
//   $env:KINGAGENT_LIVE_KIND="openai-compatible"; $env:KINGAGENT_LIVE_MODEL="qwen2.5:1.5b"
//   $env:KINGAGENT_LIVE_BASEURL="http://127.0.0.1:11434/v1"; npx vitest run tests/providers.live.test.ts
import { describe, expect, it } from "vitest";
import type { ProviderConfig } from "../src/shared/types";
import { createProviderSession } from "../src/main/agent/providers";
import type { ProviderSession, ToolSpec, TurnCallbacks, TurnResult } from "../src/main/agent/providers/types";

//   KINGAGENT_LIVE_KIND=claude-cli  uses the signed-in `claude` CLI (KINGAGENT_LIVE_MODEL optional)
//   KINGAGENT_LIVE_KIND=acp-agent   KINGAGENT_LIVE_COMMAND / KINGAGENT_LIVE_ARGS (space-separated), e.g. "opencode" / "acp"
const kind = process.env.KINGAGENT_LIVE_KIND;
const agentKind = kind === "claude-cli" || kind === "acp-agent";
const enabled = !!kind && !agentKind;
const TIMEOUT = Number(process.env.KINGAGENT_LIVE_TIMEOUT_MS) || 180_000;

function config(): ProviderConfig {
  const isResponses = kind === "responses";
  return {
    id: "live",
    kind: isResponses ? "openai-compatible" : (kind as ProviderConfig["kind"]),
    wire: isResponses ? "responses" : kind === "openai-compatible" ? "chat-completions" : undefined,
    label: "Live test",
    model: process.env.KINGAGENT_LIVE_MODEL ?? "",
    baseUrl: process.env.KINGAGENT_LIVE_BASEURL || undefined,
    authStyle: kind === "anthropic" ? undefined : "bearer",
    maxTokens: 1024,
    contextLimit: 32_000,
    disableAdaptiveThinking: process.env.KINGAGENT_LIVE_NO_THINKING === "1" ? true : undefined,
  };
}

const tools: ToolSpec[] = [
  {
    name: "get_secret_word",
    description: "Returns the secret word for a given vault number. Always call this tool to learn a secret word.",
    inputSchema: {
      type: "object",
      properties: { vault: { type: "integer", description: "Vault number" } },
      required: ["vault"],
    },
  },
];

function recorder() {
  const rec = { text: "", deltas: 0, thinking: 0, usage: [] as Array<[number, number]>, notices: [] as string[] };
  const cb: TurnCallbacks = {
    onText: (d) => {
      rec.text += d;
      rec.deltas++;
    },
    onThinking: () => rec.thinking++,
    onUsage: (i, o) => rec.usage.push([i, o]),
    onNotice: (_l, t) => rec.notices.push(t),
  };
  return { rec, cb };
}

const SYSTEM = "You are a test assistant. Use tools when asked. Answer briefly.";

async function turn(s: ProviderSession, cb: TurnCallbacks, signal = new AbortController().signal): Promise<TurnResult> {
  return s.runTurn({ system: SYSTEM, tools, signal, cwd: process.cwd(), cb });
}

describe.skipIf(!enabled)(`live provider: ${kind ?? "(disabled)"}`, () => {
  it(
    "streams, calls a tool with parsed arguments, continues after the result, and survives restore",
    async () => {
      const s = createProviderSession(config(), process.env.KINGAGENT_LIVE_KEY, null);
      s.addUserMessage("Call get_secret_word with vault 7, then tell me the secret word.");
      const a = recorder();
      const first = await turn(s, a.cb);
      expect(first.stop).toBe("tool_use");
      expect(first.toolCalls.length).toBeGreaterThan(0);
      const call = first.toolCalls[0];
      expect(call.name).toBe("get_secret_word");
      expect(Number((call.input as { vault?: unknown }).vault)).toBe(7);

      s.addToolResults(first.toolCalls.map((c) => ({ id: c.id, content: "PELICAN", isError: false })));
      const b = recorder();
      const second = await turn(s, b.cb);
      expect(second.stop).toBe("end");
      expect(b.rec.text.toUpperCase()).toContain("PELICAN");
      expect(b.rec.deltas).toBeGreaterThan(0); // streamed, not one block
      expect([...a.rec.usage, ...b.rec.usage].some(([i, o]) => i > 0 && o > 0)).toBe(true);

      // Session restoration: rebuild from the serialized native history, then ask about earlier context.
      const restored = createProviderSession(config(), process.env.KINGAGENT_LIVE_KEY, {
        kind: s.kind,
        state: JSON.parse(JSON.stringify(s.serialize())),
      });
      restored.addUserMessage("Without calling any tool: what was the secret word you were given? Reply with the word only.");
      const c = recorder();
      const third = await turn(restored, c.cb);
      expect(third.stop).toBe("end");
      expect(c.rec.text.toUpperCase()).toContain("PELICAN");
    },
    TIMEOUT,
  );

  it(
    "stops promptly when the task is cancelled",
    async () => {
      const s = createProviderSession(config(), process.env.KINGAGENT_LIVE_KEY, null);
      s.addUserMessage("Write a numbered list from 1 to 400, one number per line.");
      const ctrl = new AbortController();
      const { cb } = recorder();
      setTimeout(() => ctrl.abort(), 1500);
      const t0 = Date.now();
      await turn(s, cb, ctrl.signal).catch(() => undefined);
      expect(Date.now() - t0).toBeLessThan(15_000);
    },
    TIMEOUT,
  );

  it(
    "reports an unknown model as an error",
    async () => {
      const s = createProviderSession({ ...config(), model: "kingagent-no-such-model-xyz" }, process.env.KINGAGENT_LIVE_KEY, null);
      s.addUserMessage("hi");
      const { cb } = recorder();
      await expect(turn(s, cb)).rejects.toThrow();
    },
    TIMEOUT,
  );
});

// Agents that run their own tools (Claude Code CLI, ACP): KingAgent's tools are not offered,
// so the check is a streamed answer plus context across two turns of one session.
function agentConfig(): ProviderConfig {
  return {
    id: "live-agent",
    kind: kind as ProviderConfig["kind"],
    label: "Live agent test",
    model: process.env.KINGAGENT_LIVE_MODEL ?? "",
    command: process.env.KINGAGENT_LIVE_COMMAND,
    args: process.env.KINGAGENT_LIVE_ARGS ? process.env.KINGAGENT_LIVE_ARGS.split(" ") : undefined,
    cliPermissionMode: "plan",
    maxTokens: 1024,
    contextLimit: 32_000,
  };
}

describe.skipIf(!agentKind)(`live agent: ${kind ?? "(disabled)"}`, () => {
  it(
    "answers and keeps context across turns",
    async () => {
      const s = createProviderSession(agentConfig(), undefined, null);
      try {
        expect(s.runsOwnTools).toBe(true);
        s.addUserMessage("Remember the code word ORCHID. Reply only with: OK");
        const a = recorder();
        const first = await s.runTurn({ system: SYSTEM, tools: [], signal: new AbortController().signal, cwd: process.cwd(), cb: a.cb });
        expect(first.stop).toBe("end");
        expect(a.rec.text.length).toBeGreaterThan(0);
        s.addUserMessage("What is the code word? Reply with the word only.");
        const b = recorder();
        const second = await s.runTurn({ system: SYSTEM, tools: [], signal: new AbortController().signal, cwd: process.cwd(), cb: b.cb });
        expect(second.stop).toBe("end");
        expect(b.rec.text.toUpperCase()).toContain("ORCHID");
      } finally {
        s.dispose?.();
      }
    },
    TIMEOUT,
  );
});
