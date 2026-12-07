// LIVE FreeLLMAPI validation (Gate 4I.1 phase 3). Opt-in: skipped unless both are set.
// The key comes only from the environment and is never printed.
//
//   KINGAGENT_LIVE_FREELLMAPI_URL    e.g. http://127.0.0.1:31415/v1
//   KINGAGENT_LIVE_FREELLMAPI_KEY    the unified key (dashboard → Keys)
//   KINGAGENT_LIVE_FREELLMAPI_MODEL  optional: a model id to use instead of the first ready one with tools
//
// Requests are short (max 64–256 output tokens) to keep the cost and quota use low.
import { describe, expect, it } from "vitest";
import { createProviderSession } from "../src/main/agent/providers";
import { FreeLlmApiSession } from "../src/main/agent/providers/freellmapi";
import type { ToolSpec, TurnCallbacks } from "../src/main/agent/providers/types";
import { fetchFreeLlmModels, testFreeLlmConnection } from "../src/main/freellmapi";
import type { FreeLlmModel } from "../src/shared/freellmapi";
import type { ProviderConfig } from "../src/shared/types";

const URL_ = process.env.KINGAGENT_LIVE_FREELLMAPI_URL;
const KEY = process.env.KINGAGENT_LIVE_FREELLMAPI_KEY;
const enabled = !!URL_ && !!KEY;
const T = 120_000;

const cfg = (model: string, maxTokens = 128): ProviderConfig => ({
  id: "freellmapi-live",
  kind: "freellmapi",
  presetId: "freellmapi",
  label: "FreeLLMAPI (live)",
  model,
  baseUrl: URL_,
  wire: "chat-completions",
  authStyle: "bearer",
  maxTokens,
  contextLimit: 32_000,
  requestTimeoutMs: 30_000,
});
const TOOLS: ToolSpec[] = [
  {
    name: "get_secret_word",
    description: "Returns the secret word for a vault number. Always call this tool to learn a secret word.",
    inputSchema: { type: "object", properties: { vault: { type: "integer" } }, required: ["vault"] },
  },
];
const SYSTEM = "You are a test assistant. Use tools when asked. Answer in at most one short sentence.";
const rec = () => {
  const r = { text: "", deltas: 0 };
  const cb: TurnCallbacks = { onText: (d) => ((r.text += d), r.deltas++), onThinking: () => {}, onUsage: () => {}, onNotice: () => {} };
  return { r, cb };
};
const run = (s: FreeLlmApiSession, cb: TurnCallbacks, tools: ToolSpec[] = TOOLS, signal = new AbortController().signal) =>
  s.runTurn({ system: SYSTEM, tools, signal, cwd: process.cwd(), cb });
const log = (msg: string) => console.log(`[live] ${KEY ? msg.split(KEY).join("[redacted]") : msg}`);
const noKey = (v: unknown) => expect(JSON.stringify(v ?? "")).not.toContain(KEY!);

let chosen: FreeLlmModel | undefined;

describe.skipIf(!enabled)("LIVE FreeLLMAPI", () => {
  it("1–6: test connection, fetch all and available, pick a ready model with tools", { timeout: T }, async () => {
    const { result } = await testFreeLlmConnection(cfg("auto"), KEY);
    log(`test connection: ${result.outcome} — ${result.message} ${JSON.stringify(result.counts)}`);
    noKey(result);
    expect(result.outcome).toBe("connected");

    const all = await fetchFreeLlmModels(cfg("auto"), KEY, "all");
    const avail = await fetchFreeLlmModels(cfg("auto"), KEY, "available");
    const models = all.models.filter((m) => m.entry === "model");
    log(`catalog: ${models.length} models, ${all.models.length - models.length} routers; available listing: ${avail.models.length} entries`);
    log(`routers listed: ${all.models.filter((m) => m.entry === "router").map((m) => m.id).join(", ")}`);
    expect(models.length).toBeGreaterThan(0);
    expect(avail.models.length).toBeLessThanOrEqual(all.models.length);

    const wanted = process.env.KINGAGENT_LIVE_FREELLMAPI_MODEL;
    chosen = wanted ? models.find((m) => m.id === wanted) : models.find((m) => m.status === "ready" && m.supportsTools === true);
    log(`chosen model: ${chosen?.id} (${chosen?.ownedBy}, ${chosen?.status}, tools=${chosen?.supportsTools})`);
    expect(chosen, "no ready model with tool support").toBeTruthy();
  });

  it("7–10: a short streamed chat on the chosen model", { timeout: T }, async () => {
    const s = new FreeLlmApiSession(cfg(chosen!.id, 64), KEY, undefined, () => chosen);
    s.addUserMessage("Reply with exactly the word: pong");
    const { r, cb } = rec();
    const res = await run(s, cb, []);
    log(`chat: stop=${res.stop} deltas=${r.deltas} text=${JSON.stringify(r.text.slice(0, 80))}`);
    expect(res.stop).toBe("end");
    expect(r.text.toLowerCase()).toContain("pong");
    expect(r.deltas).toBeGreaterThanOrEqual(1);
  });

  it("11: tool calling on the chosen model, continuation and session restore", { timeout: T }, async () => {
    const s = new FreeLlmApiSession(cfg(chosen!.id, 256), KEY, undefined, () => chosen);
    s.addUserMessage("Call get_secret_word with vault 7, then tell me the secret word.");
    const a = rec();
    const first = await run(s, a.cb);
    log(`tool turn: stop=${first.stop} calls=${JSON.stringify(first.toolCalls)}`);
    expect(first.stop).toBe("tool_use");
    expect(first.toolCalls[0]).toMatchObject({ name: "get_secret_word", input: { vault: 7 } });
    s.addToolResults(first.toolCalls.map((c) => ({ id: c.id, content: "The secret word is PLATYPUS.", isError: false })));
    const restored = createProviderSession(cfg(chosen!.id, 256), KEY, { kind: "freellmapi", state: s.serialize() }) as FreeLlmApiSession;
    noKey(restored.serialize());
    const b = rec();
    const second = await run(restored, b.cb);
    log(`after tool result: stop=${second.stop} text=${JSON.stringify(b.r.text.slice(0, 120))}`);
    expect(second.stop).toBe("end");
    expect(b.r.text.toUpperCase()).toContain("PLATYPUS");
  });

  it("12: routing alias auto (tools on)", { timeout: T }, async () => {
    const s = new FreeLlmApiSession(cfg("auto", 64), KEY, undefined);
    s.addUserMessage("Reply with exactly the word: pong");
    const { r, cb } = rec();
    const res = await run(s, cb);
    log(`auto: stop=${res.stop} text=${JSON.stringify(r.text.slice(0, 80))} calls=${res.toolCalls.length}`);
    expect(["end", "tool_use"]).toContain(res.stop);
    expect(r.text.length + res.toolCalls.length).toBeGreaterThan(0);
  });

  it("13: cancellation mid-stream", { timeout: T }, async () => {
    const s = new FreeLlmApiSession(cfg(chosen!.id, 256), KEY, undefined, () => chosen);
    s.addUserMessage("Count from 1 to 200, one number per line.");
    const ac = new AbortController();
    const { r, cb } = rec();
    const wrapped: TurnCallbacks = { ...cb, onText: (d) => (cb.onText(d), r.deltas >= 2 && ac.abort()) };
    const started = Date.now();
    const err = await run(s, wrapped, [], ac.signal).then(() => null, (e: Error) => e);
    log(`cancel: ${err?.name ?? "completed before abort"} after ${Date.now() - started} ms, ${r.deltas} deltas`);
    // A very fast model may finish before two deltas arrive; then there is nothing to cancel.
    if (err) expect(err.name).toBe("AbortError");
  });

  it("14: a wrong key is rejected and no key appears in errors", { timeout: T }, async () => {
    const wrong = `${KEY}-wrong`;
    const { result } = await testFreeLlmConnection(cfg("auto"), wrong);
    log(`wrong key: ${result.outcome}`);
    expect(result.outcome).toBe("auth-failed");
    noKey(result);
    const s = new FreeLlmApiSession(cfg(chosen!.id, 32), wrong, undefined);
    s.addUserMessage("hi");
    const err = await run(s, rec().cb, []).then(() => null, (e: Error) => e);
    log(`wrong key chat: ${err?.message}`);
    expect(err?.message).toMatch(/rejected the unified API key/);
    expect(err?.message ?? "").not.toContain(KEY!);
  });
});

// Gate 4J: runs with only the URL set (no real key needed): a fake key must be rejected.
describe.skipIf(!URL_)("LIVE FreeLLMAPI invalid-key check (URL only)", () => {
  it("reports auth-failed for a fake key and never echoes it", async () => {
    const fake = "freellmapi-kingagent-invalid-0000";
    const { result: r } = await testFreeLlmConnection({ baseUrl: URL_ }, fake);
    console.log(`[live] FreeLLMAPI fake key → ${r.outcome} (HTTP ${r.httpStatus ?? "-"})`);
    expect(r.outcome).toBe("auth-failed");
    expect(JSON.stringify(r)).not.toContain(fake);
  }, T);
});
