/** Phase 5.2: shared CapabilityRegistry, real vision through the provider stack (a local
 * OpenAI-compatible server, the same wire as any configured provider), approval binding and
 * expiry, and Stop races with late asynchronous results. */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalBroker } from "../src/main/approvals";
import { BUILTIN_TOOLS, executeTool, type ToolContext } from "../src/main/agent/tools";
import { CapabilityRegistry, evaluateCapability } from "../src/main/core/capabilities";
import { registerDocumentCapabilities } from "../src/main/documents/capabilities";
import { findRole, toolsFor } from "../src/main/orchestrator/roles";
import { defaultSettings } from "../src/main/settings";
import { ToolLog } from "../src/main/toolLog";
import type { McpManager } from "../src/main/mcp/manager";
import { ComputerService, setComputerService } from "../src/main/windows/service";
import { ComputerSession, DEFAULT_LIMITS } from "../src/main/windows/session";
import { analyzeScreenshot } from "../src/main/windows/vision";
import type { ApprovalRequest, ProviderConfig, ToolPermissions } from "../src/shared/types";
import { fakeAdapter, win } from "./support/fakeDesktop";

const PERMS: ToolPermissions = { readFiles: "allow", writeFiles: "ask", runCommands: "ask", git: "allow", mcpTools: "ask", computerUse: "ask" };

let dir: string;
let svc: ComputerService;
let adapter: ReturnType<typeof fakeAdapter>;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ka-p52-"));
  adapter = fakeAdapter();
  svc = new ComputerService(adapter);
  setComputerService(svc);
});
afterEach(() => {
  setComputerService(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

function ctx(o: { answer?: (r: ApprovalRequest) => boolean | "never"; signal?: AbortSignal; vision?: ToolContext["vision"]; allowedTools?: string[] } = {}) {
  const asked: ApprovalRequest[] = [];
  const broker: ApprovalBroker = new ApprovalBroker((req) => {
    asked.push(req);
    const a = o.answer?.(req) ?? true;
    if (a !== "never") queueMicrotask(() => broker.respond({ id: req.id, approved: a }));
  });
  const c: ToolContext = {
    root: dir, mode: "manual", sessionId: "A", permissions: PERMS, approvals: broker,
    log: new ToolLog(path.join(dir, ".logs")), mcp: {} as McpManager, signal: o.signal ?? new AbortController().signal,
    ...(o.vision ? { vision: o.vision } : {}), ...(o.allowedTools ? { allowedTools: o.allowedTools } : {}),
  };
  return { c, asked, broker };
}
const call = (c: ToolContext, name: string, input: unknown) => executeTool({ id: "t", name, input }, c, []);

describe("Phase 5.2 shared CapabilityRegistry", () => {
  it("one registry holds the built-in tools, documents and the Computer Agent with accurate metadata", () => {
    const reg = CapabilityRegistry.fromToolRegistry(BUILTIN_TOOLS);
    registerDocumentCapabilities(reg);
    const s = new ComputerService(adapter, () => {}, () => {}, DEFAULT_LIMITS, reg);
    expect(s.capabilities).toBe(reg); // injected, not a private copy
    for (const name of ["computer_observe", "computer_act"]) {
      const cap = reg.get(`builtin:${name}`)!;
      expect(cap).toMatchObject({ domain: "computer_use", riskLevel: "high", requiredPermissions: ["computerUse"], supportedPlatforms: ["win32"] });
    }
    expect(reg.get("builtin:computer_act")?.approvalPolicy).toBe("always_ask");
    expect(reg.get("computer.click")?.availability).toBe("available");
    expect(reg.list("computer_use").map((c) => c.capabilityId)).toEqual(expect.arrayContaining(["builtin:computer_observe", "builtin:computer_act", "computer.capture_screen"]));
    expect(reg.get("builtin:read_file")?.domain).toBe("coding"); // other tools keep their defaults
    // Metadata only restricts: even with computerUse=allow, act still asks.
    expect(evaluateCapability(reg.get("builtin:computer_act")!, { modes: { computerUse: "allow" } })).toBe("ask");
    expect(evaluateCapability(reg.get("builtin:computer_observe")!, { modes: { computerUse: "deny" } })).toBe("deny");
  });
  it("a delegated Computer Agent discovers and runs its tools through executeTool; read-only cannot act", async () => {
    const role = findRole("computer")!;
    const full = ctx({ allowedTools: toolsFor(false, role) });
    expect((await call(full.c, "computer_observe", { action: "select_window", window_id: "100" })).status).toBe("ok");
    expect((await call(full.c, "computer_act", { action: "focus" })).status).toBe("ok");
    expect(adapter.focus).toHaveBeenCalledTimes(1);
    const ro = ctx({ allowedTools: toolsFor(true, role) });
    const r = await call(ro.c, "computer_act", { action: "focus" });
    expect(r.status).not.toBe("ok");
    expect(adapter.focus).toHaveBeenCalledTimes(1);
  });
});

describe("Phase 5.2 approvals bound to one action", () => {
  it("a window selected while an approval waits is not acted on with that approval", async () => {
    await svc.refreshWindows();
    svc.selectTarget("100");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const broker: ApprovalBroker = new ApprovalBroker((req) => void gate.then(() => broker.respond({ id: req.id, approved: true })));
    const { c } = ctx();
    const pending = call({ ...c, approvals: broker }, "computer_act", { action: "focus" });
    await vi.waitFor(() => expect(svc.snapshot().status).toBe("awaiting_approval"));
    svc.selectTarget("100"); // the user re-selects (a new authorisation) while the dialog is open
    release();
    const r = await pending;
    expect(r.status).not.toBe("ok");
    expect(r.content).toMatch(/target window changed/);
    expect(adapter.focus).not.toHaveBeenCalled();
  });
  it("an approval that arrives after the TTL is refused", async () => {
    const s = new ComputerSession(adapter, () => {}, { ...DEFAULT_LIMITS, approvalTtlMs: 5 });
    s.setTarget({ ...win }, "user");
    const slow = async () => { await new Promise((r) => setTimeout(r, 30)); return true as const; };
    await expect(s.run({ kind: "focus", windowId: "100" }, { approve: slow })).rejects.toMatchObject({ code: "approval_expired" });
    expect(adapter.focus).not.toHaveBeenCalled();
    expect(s.history.at(-1)).toMatchObject({ action: "focus", outcome: "blocked", detail: "approval_expired" });
    expect(s.status).toBe("idle"); // not failed: the user's target survives for the next step
    expect(s.target?.id).toBe("100");
  });
  it("a window that turns into a sign-in prompt while the approval waits is blocked", async () => {
    const s = new ComputerSession(adapter);
    s.setTarget({ ...win }, "user");
    let title = win.title;
    adapter.check = async () => ({ title, isActive: true });
    const approve = async () => { title = "Sign in to your account"; return true as const; };
    await expect(s.run({ kind: "focus", windowId: "100" }, { approve })).rejects.toMatchObject({ code: "protected:authentication" });
    expect(adapter.focus).not.toHaveBeenCalled();
  });
  it("a rejected approval is not reused by the next call", async () => {
    let n = 0;
    const { c, asked } = ctx({ answer: (r) => (r.tool !== "computer/focus" ? true : n++ === 0 ? false : "never") });
    await call(c, "computer_observe", { action: "select_window", window_id: "100" });
    expect((await call(c, "computer_act", { action: "focus" })).status).toBe("denied");
    const before = asked.length;
    const ctl = new AbortController();
    const second = call({ ...c, signal: ctl.signal }, "computer_act", { action: "focus" });
    await vi.waitFor(() => expect(asked.length).toBe(before + 1)); // a new dialog, not the old answer
    ctl.abort();
    expect((await second).status).toBe("denied");
    expect(adapter.focus).not.toHaveBeenCalled();
  });
});

describe("Phase 5.2 Global Stop races and late results", () => {
  it("queued operations never start after Stop", async () => {
    const s = new ComputerSession(adapter);
    s.setTarget({ ...win }, "user");
    let release!: () => void;
    const first = s.run({ kind: "focus", windowId: "100" }, { approve: () => new Promise((r) => (release = () => r(true))) });
    const queued = s.run({ kind: "scroll", windowId: "100", deltaY: 120 }, { approve: async () => true });
    await vi.waitFor(() => expect(s.status).toBe("awaiting_approval"));
    s.stop();
    release();
    await expect(first).rejects.toMatchObject({ code: "cancelled" });
    await expect(queued).rejects.toMatchObject({ code: "cancelled" });
    expect(adapter.focus).not.toHaveBeenCalled();
    expect(adapter.scroll).not.toHaveBeenCalled();
  });
  it("a screenshot that arrives after Stop is dropped", async () => {
    const s = new ComputerSession(adapter);
    s.setTarget({ ...win }, "user");
    let deliver: (() => void) | undefined;
    adapter.capture = (w) => new Promise((r) => (deliver = () => r({ meta: { width: 1, height: 1, capturedAt: 1, windowId: w.id }, pngBase64: "LATE" })));
    const p = s.run({ kind: "capture_screen", windowId: "100" }, { approve: async () => true });
    await vi.waitFor(() => expect(deliver).toBeTypeOf("function"));
    s.stop();
    deliver!();
    await expect(p).rejects.toMatchObject({ code: "cancelled" });
    expect(s.lastShot).toBeNull();
    expect(s.status).toBe("cancelled");
  });
  it("Stop during the post-action evidence capture leaves the session cancelled, not idle", async () => {
    const s = new ComputerSession(adapter);
    s.setTarget({ ...win }, "user");
    let deliver: (() => void) | undefined;
    adapter.capture = (w) => new Promise((r) => (deliver = () => r({ meta: { width: 1, height: 1, capturedAt: 1, windowId: w.id }, pngBase64: "LATE" })));
    const p = s.run({ kind: "focus", windowId: "100" }, { approve: async () => true });
    await vi.waitFor(() => expect(deliver).toBeTypeOf("function"));
    s.stop();
    deliver!();
    await expect(p).rejects.toMatchObject({ code: "cancelled" });
    expect(s.status).toBe("cancelled");
    expect(s.lastShot).toBeNull();
  });
  it("an evidence screenshot of the old window does not replace a newly selected target's", async () => {
    await svc.refreshWindows();
    svc.selectTarget("100");
    let deliver: (() => void) | undefined;
    adapter.capture = (w) => new Promise((r) => (deliver = () => r({ meta: { width: 1, height: 1, capturedAt: 1, windowId: w.id }, pngBase64: "OLD" })));
    const p = svc.current.run({ kind: "focus", windowId: "100" }, { approve: async () => true });
    await vi.waitFor(() => expect(deliver).toBeTypeOf("function"));
    svc.selectTarget("100"); // a new authorisation while the evidence capture is in flight
    deliver!();
    await p;
    expect(svc.current.lastShot).toBeNull();
  });
  it("Stop while vision runs shows it as failed, not running", async () => {
    const vision = vi.fn(() => new Promise<never>(() => {}));
    const { c } = ctx({ vision });
    await call(c, "computer_observe", { action: "select_window", window_id: "100" });
    void call(c, "computer_observe", { action: "screenshot", analyze: true });
    await vi.waitFor(() => expect(svc.snapshot().vision.state).toBe("running"));
    svc.stop();
    expect(svc.snapshot().vision).toMatchObject({ state: "failed", detail: expect.stringMatching(/vision_cancelled/) });
  });
  it("a vision result that arrives after Stop is not shown", async () => {
    let finish: (() => void) | undefined;
    const vision = vi.fn(() => new Promise<never>((resolve) => (finish = () => resolve({ summary: "late", elements: [], warnings: [], confidence: 1 } as never))));
    const { c } = ctx({ vision });
    await call(c, "computer_observe", { action: "select_window", window_id: "100" });
    const p = call(c, "computer_observe", { action: "screenshot", analyze: true });
    await vi.waitFor(() => expect(svc.snapshot().vision.state).toBe("running"));
    svc.stop();
    svc.reset();
    finish!();
    const r = await p;
    expect(r.status).toBe("denied");
    expect(svc.snapshot().observation).toBeNull();
    expect(svc.snapshot().vision.state).toBe("not_requested");
  });
  it("Stop releases the lock and a new task starts on a clean session", async () => {
    const { c } = ctx();
    await call(c, "computer_observe", { action: "select_window", window_id: "100" });
    expect(svc.ownerSessionId).toBe("A");
    svc.stop();
    expect(svc.ownerSessionId).toBeNull();
    svc.reset();
    expect(svc.snapshot()).toMatchObject({ status: "idle", target: null, screenshot: null });
  });
});

describe("Phase 5.2 vision status in the workspace", () => {
  it("failure and unavailability are reported as such, never as completed", async () => {
    const fail = ctx({ vision: async () => { throw new Error("vision_timeout: the model did not answer within 60 s."); } });
    await call(fail.c, "computer_observe", { action: "select_window", window_id: "100" });
    const r = await call(fail.c, "computer_observe", { action: "screenshot", analyze: true });
    expect(r.content).toMatch(/Vision failed \(no observations were produced\): vision_timeout/);
    expect(svc.snapshot().vision).toMatchObject({ state: "failed", detail: expect.stringMatching(/vision_timeout/) });
    expect(svc.snapshot().observation).toBeNull();
    const none = ctx({ vision: async () => { throw new Error("vision_unavailable: no provider is configured for this session."); } });
    await call(none.c, "computer_observe", { action: "screenshot", analyze: true });
    expect(svc.snapshot().vision.state).toBe("unavailable");
  });
  it("a new capture from the panel clears observations of the previous screenshot", async () => {
    const { c } = ctx({ vision: async () => ({ summary: "Editor", elements: [], warnings: [], confidence: 0.9 }) });
    await call(c, "computer_observe", { action: "select_window", window_id: "100" });
    await call(c, "computer_observe", { action: "screenshot", analyze: true });
    expect(svc.snapshot().vision.state).toBe("completed");
    await svc.captureTarget();
    expect(svc.snapshot()).toMatchObject({ observation: null, vision: { state: "not_requested" } });
  });
});

/* ---------- real provider stack: a local OpenAI-compatible server ---------- */

type Reply = { status?: number; body?: string; text?: string; hang?: boolean };
let reply: Reply = {};
const seen: Array<{ messages: Array<{ content: unknown }> }> = [];
let server: http.Server;
let baseUrl = "";
beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push(JSON.parse(body));
      if (reply.hang) return; // never answers
      if (reply.status) {
        res.writeHead(reply.status, { "content-type": "application/json" });
        return res.end(reply.body ?? "{}");
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply.text ?? "" } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));

describe("Phase 5.2 vision through the configured provider", () => {
  const cfg = (): ProviderConfig => ({ ...defaultSettings().providers.find((p) => p.id === "ollama")!, baseUrl, model: "vision-test" });
  const run = (c: ProviderConfig = cfg(), timeoutMs?: number, signal = new AbortController().signal) =>
    analyzeScreenshot({ cfg: c, apiKey: "sk-test-123456789012345678901234", pngBase64: "iVBORw0KGgo=", cwd: dir, signal, ...(timeoutMs ? { timeoutMs } : {}) });
  beforeEach(() => { seen.length = 0; reply = {}; });

  it("sends the screenshot as an image and returns the validated observation", async () => {
    reply = { text: '{"summary":"Notepad","elements":[{"label":"File","role":"menu","confidence":0.9}],"warnings":[],"confidence":0.8}' };
    const o = await run();
    expect(o).toEqual({ summary: "Notepad", elements: [{ label: "File", role: "menu", confidence: 0.9 }], warnings: [], confidence: 0.8 });
    expect(JSON.stringify(seen[0]!.messages)).toContain("data:image/png;base64,iVBORw0KGgo=");
  });
  it("missing or non-side-request providers are unavailable without any request", async () => {
    await expect(run({ ...cfg(), model: "" })).rejects.toThrow(/^vision_unavailable/);
    await expect(run({ ...cfg(), kind: "claude-cli" })).rejects.toThrow(/^vision_unavailable/);
    expect(seen).toHaveLength(0);
  });
  it("a model that rejects images is unavailable, not a success", async () => {
    reply = { status: 400, body: JSON.stringify({ error: { message: "This model does not support image input" } }) };
    await expect(run()).rejects.toThrow(/^vision_unavailable: the model rejected image input/);
  });
  it("a reply that is not the observation format is invalid", async () => {
    reply = { text: "I see a window with some buttons." };
    await expect(run()).rejects.toThrow(/^vision_invalid/);
  });
  it("a provider that never answers times out", async () => {
    reply = { hang: true };
    await expect(run(cfg(), 300)).rejects.toThrow(/^vision_timeout/);
  });
  it("rate limits and outages stay provider errors even when they mention vision", async () => {
    reply = { status: 429, body: JSON.stringify({ error: { message: "vision quota exceeded for image requests" } }) };
    await expect(run()).rejects.toThrow(/^vision_provider_error/);
  });
  it("a provider error is reported without the API key", async () => {
    reply = { status: 500, body: JSON.stringify({ error: { message: "upstream exploded" } }) };
    const e = await run().catch((x: Error) => x);
    expect(String(e)).toMatch(/vision_provider_error/);
    expect(String(e)).not.toContain("sk-test-123456789012345678901234");
  });
  it("Stop cancels the request", async () => {
    reply = { hang: true };
    const ctl = new AbortController();
    const p = run(cfg(), 10_000, ctl.signal);
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    ctl.abort();
    await expect(p).rejects.toThrow(/^vision_cancelled/);
  });
});

describe("Phase 5.2 Computer Workspace vision status", async () => {
  (globalThis as { window?: unknown }).window ??= { king: {} };
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement } = await import("react");
  const { ComputerWorkspaceView } = await import("../src/renderer/src/computer");
  const { I18nProvider } = await import("../src/renderer/src/i18n");
  const render = (lang: "ar" | "en" | "de", vision: { state: "failed" | "completed" | "unavailable"; detail: string | null }) => {
    const snap = { ...new ComputerService(fakeAdapter()).snapshot(), vision, observation: { summary: "STALE", elements: [], warnings: [], confidence: 1 } };
    return renderToStaticMarkup(createElement(I18nProvider, { lang, fontScale: 1, children: createElement(ComputerWorkspaceView, { snap, screenshot: null }) }));
  };
  it("shows the vision state in en/de/ar and never shows observations unless vision completed", () => {
    const failed = render("en", { state: "failed", detail: "vision_timeout: 60 s" });
    expect(failed).toContain("Failed: no observations were produced");
    expect(failed).toContain("vision_timeout");
    expect(failed).not.toContain("STALE");
    expect(render("en", { state: "completed", detail: null })).toContain("STALE");
    expect(render("de", { state: "unavailable", detail: null })).toContain("Nicht verfügbar");
    expect(render("ar", { state: "failed", detail: null })).toContain("فشل");
  });
});
