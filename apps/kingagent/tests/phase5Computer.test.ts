import { describe, expect, it, vi } from "vitest";
import { CapabilityRegistry, evaluateCapability } from "../src/main/core/capabilities";
import { UnavailableDesktopAdapter, type DesktopAdapter } from "../src/main/windows/adapter";
import { registerPhase5Capabilities } from "../src/main/windows/agents";
import { approvalRequired, checkProtected, shortcutAllowed, validateAction } from "../src/main/windows/policy";
import { acquireComputerSession, ComputerSession, releaseComputerSession } from "../src/main/windows/session";
import type { WindowInfo } from "../src/shared/computer";

function fakeAdapter(over: Partial<DesktopAdapter> = {}): DesktopAdapter {
  return {
    platform: "win32",
    inventoryAvailable: () => true, captureAvailable: () => true,
    uiAutomationAvailable: () => true, inputAvailable: () => true,
    listWindows: async () => [{ id: "w1", title: "Notepad" }],
    capture: async () => ({ meta: { width: 10, height: 10, capturedAt: 1, windowId: "w1" }, pngBase64: "" }),
    inspectUi: async () => [{ id: "e1", role: "button", name: "Save", enabled: true }],
    click: vi.fn(async () => undefined), type: vi.fn(async () => undefined),
    shortcut: vi.fn(async () => undefined), scroll: vi.fn(async () => undefined),
    ...over,
  };
}
const win: WindowInfo = { id: "w1", title: "Notepad" };

describe("Phase 5 computer policy", () => {
  it("requires approval for everything except restricted inventory", () => {
    expect(approvalRequired({ kind: "list_windows" })).toBe(false);
    expect(approvalRequired({ kind: "capture_screen" })).toBe(true);
    expect(approvalRequired({ kind: "click", windowId: "w1", elementId: "e1" })).toBe(true);
    expect(approvalRequired({ kind: "type", windowId: "w1", elementId: "e1", text: "x" })).toBe(true);
  });
  it("blocks protected interfaces in ar/en/de and password fields", () => {
    const click = { kind: "click", windowId: "w1", elementId: "e1" } as const;
    expect(checkProtected(click, { id: "w", title: "Sign in to your account" })).toBe("authentication");
    expect(checkProtected(click, { id: "w", title: "تسجيل الدخول" })).toBe("authentication");
    expect(checkProtected(click, { id: "w", title: "Checkout - payment" })).toBe("payment");
    expect(checkProtected(click, { id: "w", title: "Windows Security" })).toBe("security");
    expect(checkProtected(click, win, { id: "e", role: "textbox", name: "x", enabled: true, isPassword: true })).toBe("password_field");
    expect(checkProtected(click, win, { id: "e", role: "button", name: "Save", enabled: true })).toBeUndefined();
  });
  it("allowlists shortcuts and bounds input", () => {
    expect(shortcutAllowed(["ctrl", "s"])).toBe(true);
    expect(shortcutAllowed(["alt", "f4"])).toBe(false);
    expect(validateAction({ kind: "keyboard_shortcut", windowId: "w", keys: ["win", "r"] })).toBe("shortcut_not_allowed");
    expect(validateAction({ kind: "scroll", windowId: "w", deltaY: 99999 })).toBe("scroll_out_of_range");
  });
});

describe("Phase 5 computer session", () => {
  it("executes only after approval; rejection never calls the adapter", async () => {
    const adapter = fakeAdapter();
    const denied = new ComputerSession(adapter, async () => false);
    await expect(denied.run({ kind: "click", windowId: "w1", elementId: "e1" }, { window: win })).rejects.toThrow(/not approved/);
    expect(adapter.click).not.toHaveBeenCalled();
    const ok = new ComputerSession(adapter, async () => true);
    await ok.run({ kind: "click", windowId: "w1", elementId: "e1" }, { window: win });
    expect(adapter.click).toHaveBeenCalledOnce();
  });
  it("global stop cancels pending and blocks continuation", async () => {
    const adapter = fakeAdapter();
    const session = new ComputerSession(adapter, async () => true);
    session.stop();
    await expect(session.run({ kind: "list_windows" })).rejects.toThrow(/stopped/);
    expect(session.status).toBe("cancelled");
  });
  it("protected window pauses instead of acting", async () => {
    const adapter = fakeAdapter();
    const session = new ComputerSession(adapter, async () => true);
    await expect(session.run({ kind: "type", windowId: "w", elementId: "e", text: "secret" },
      { window: { id: "w", title: "Enter password" } })).rejects.toThrow(/Protected/);
    expect(adapter.type).not.toHaveBeenCalled();
    expect(session.status).toBe("paused");
  });
  it("failed verification pauses; window disappearance fails honestly", async () => {
    const adapter = fakeAdapter({ listWindows: async () => [] });
    const session = new ComputerSession(adapter, async () => true, async () => false);
    await expect(session.run({ kind: "inspect_window", windowId: "gone" })).rejects.toThrow(/disappeared/);
    const s2 = new ComputerSession(fakeAdapter(), async () => true, async () => false);
    await expect(s2.run({ kind: "click", windowId: "w1", elementId: "e1" }, { window: win })).rejects.toThrow(/verification/);
    expect(s2.status).toBe("paused");
  });
  it("only one session controls the desktop", () => {
    const a = acquireComputerSession(new ComputerSession(fakeAdapter(), async () => true));
    expect(() => acquireComputerSession(new ComputerSession(fakeAdapter(), async () => true))).toThrow(/already/);
    a.stop(); releaseComputerSession(a);
  });
  it("screenshot retention is bounded metadata", async () => {
    const session = new ComputerSession(fakeAdapter(), async () => true);
    for (let i = 0; i < 7; i++) await session.run({ kind: "capture_screen", windowId: "w1" });
    expect(session.screenshots.length).toBe(5);
  });
});

describe("Phase 5 capabilities honesty", () => {
  it("unavailable adapter registers unavailable capabilities, always_ask writes", () => {
    const registry = new CapabilityRegistry();
    registerPhase5Capabilities(registry, new UnavailableDesktopAdapter("linux"));
    expect(registry.get("computer.click")?.availability).toBe("unavailable");
    expect(registry.get("computer.capture_screen")?.approvalPolicy).toBe("always_ask");
    const cap = registry.get("computer.type")!;
    expect(evaluateCapability(cap, { modes: { computerUse: "allow" } })).toBe("ask");
    expect(evaluateCapability(cap, { modes: { computerUse: "allow" }, parentCeiling: { computerUse: "deny" } })).toBe("deny");
  });
});
