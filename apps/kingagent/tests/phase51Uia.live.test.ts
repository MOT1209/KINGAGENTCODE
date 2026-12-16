/** Live Windows UI Automation test (Phase 5.1 Gate H). Drives a harmless WinForms fixture
 * window (tests/fixtures/uiaFixture.ps1) through the real helper and ComputerSession.
 * It moves the mouse and the foreground window, so it runs only when asked for:
 *   KINGAGENT_LIVE_DESKTOP=1 npx vitest run tests/phase51Uia.live.test.ts */
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WindowsDesktopAdapter } from "../src/main/windows/adapter";
import { ComputerSession } from "../src/main/windows/session";
import { disposeUia, runUia } from "../src/main/windows/uia";
import type { WindowInfo } from "../src/shared/computer";

const live = process.platform === "win32" && process.env.KINGAGENT_LIVE_DESKTOP === "1";
const TITLE = "KingAgent UIA Test Fixture";
const yes = async () => true as const;

describe.skipIf(!live)("Phase 5.1 live Windows UI Automation", () => {
  // Pixels come from Electron in the app; here a stub stands in so the UIA path is what is tested.
  const adapter = new WindowsDesktopAdapter(runUia, async () => ({ meta: { width: 1, height: 1, capturedAt: Date.now() }, pngBase64: "AA==" }));
  let fixture: ChildProcess;
  let target: WindowInfo;
  const signal = () => AbortSignal.timeout(60_000);

  beforeAll(async () => {
    fixture = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "fixtures", "uiaFixture.ps1")], { stdio: "ignore" });
    for (let i = 0; i < 40 && !target; i++) {
      await new Promise((r) => setTimeout(r, 500));
      target = (await adapter.listWindows(signal())).find((w) => w.title === TITLE)!;
    }
    expect(target, "fixture window").toBeTruthy();
  }, 90_000);
  afterAll(() => {
    fixture?.kill();
    disposeUia();
  });

  it("discovers the window with process identity and inspects real roles and password fields", async () => {
    expect(target.pid).toBeGreaterThan(0);
    expect(target.appName?.toLowerCase()).toBe("powershell");
    const els = await adapter.inspectUi(target, signal());
    expect(els.find((e) => e.name === "Mark done")?.role).toBe("button");
    expect(els.find((e) => e.name === "Note")?.role).toBe("edit");
    expect(els.find((e) => e.name === "Secret")?.isPassword).toBe(true);
  }, 60_000);

  it("approved click and type work and are verified on the live window", async () => {
    const s = new ComputerSession(adapter);
    s.setTarget({ ...target }, "user");
    const els = await s.run<Array<{ id: string; name: string }>>({ kind: "inspect_ui", windowId: target.id }, { approve: yes });
    const btn = els.find((e) => e.name === "Mark done")!;
    const note = els.find((e) => e.name === "Note")!;
    expect(await s.run({ kind: "click", windowId: target.id, elementId: btn.id }, { approve: yes })).toEqual({ method: "invoke" });
    const after = await adapter.inspectUi(target, signal());
    expect(after.find((e) => e.role === "text")?.name).toBe("State"); // accessible name stays; the label text changed
    expect(await s.run({ kind: "type", windowId: target.id, elementId: note.id, text: "Hello (KingAgent) {x} 100%" }, { approve: yes })).toEqual({ verified: true });
    expect(s.history.filter((h) => h.outcome === "verified")).toHaveLength(2);
  }, 90_000);

  it("refuses the password field in the helper itself and refuses a mismatched process", async () => {
    const els = await adapter.inspectUi(target, signal());
    const pw = els.find((e) => e.isPassword)!;
    await expect(adapter.type(target, pw.id, "x", signal())).rejects.toThrow(/password_field/);
    // Phase 5.3: the helper refuses an element that no longer matches the inspection.
    const btn = els.find((e) => e.name === "Mark done")!;
    await expect(adapter.click(target, btn.id, signal(), { name: "Something else", role: "button" })).rejects.toThrow(/element_changed/);
    await expect(adapter.click(target, btn.id, signal(), { name: "Mark done", role: "edit" })).rejects.toThrow(/element_changed/);
    await expect(adapter.check({ ...target, pid: 1 }, signal())).rejects.toThrow(/identity_changed/);
    await expect(runUia({ op: "keys", hwnd: Number(target.id), pid: target.pid, keys: "%{F4}" }, signal())).rejects.toThrow(/keys_not_allowed/);
  }, 60_000);

  it("Stop kills an in-flight helper call; the next call starts a fresh helper", async () => {
    const ctl = new AbortController();
    const p = runUia({ op: "inspect", hwnd: Number(target.id), pid: target.pid }, ctl.signal);
    ctl.abort();
    await expect(p).rejects.toThrow(/cancelled/);
    expect((await adapter.check(target, signal())).title).toBe(TITLE);
  }, 90_000);

  it("a closed window is reported as gone", async () => {
    fixture.kill();
    await new Promise((r) => setTimeout(r, 1500));
    await expect(adapter.check(target, signal())).rejects.toThrow(/window_gone/);
  }, 60_000);
});
