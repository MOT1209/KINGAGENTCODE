import { describe, expect, it, vi } from "vitest";
import { CapabilityRegistry, evaluateCapability } from "../src/main/core/capabilities";
import { toSendKeys, UnavailableDesktopAdapter } from "../src/main/windows/adapter";
import { registerPhase5Capabilities } from "../src/main/windows/agents";
import { approvalRequired, checkProtected, shortcutAllowed, validateAction } from "../src/main/windows/policy";
import { ComputerSession, type Approver } from "../src/main/windows/session";
import { els, fakeAdapter, win } from "./support/fakeDesktop";

const yes: Approver = async () => true;
const click = { kind: "click", windowId: "100", elementId: "e1" } as const;

async function ready(adapter = fakeAdapter(), approve: Approver = yes, limits?: ConstructorParameters<typeof ComputerSession>[2]) {
  const s = new ComputerSession(adapter, () => {}, limits);
  s.setTarget({ ...win }, "user");
  await s.run({ kind: "inspect_ui", windowId: "100" }, { approve });
  return s;
}

describe("Phase 5 computer policy", () => {
  it("only inventory and waiting skip approval", () => {
    expect(approvalRequired({ kind: "list_windows" })).toBe(false);
    expect(approvalRequired({ kind: "wait" })).toBe(false);
    for (const kind of ["capture_screen", "inspect_ui", "click", "type", "keyboard_shortcut", "scroll", "focus"] as const) expect(approvalRequired({ kind })).toBe(true);
  });
  it("blocks protected interfaces in ar/en/de, password managers and password fields", () => {
    expect(checkProtected(click, { id: "1", title: "Sign in to your account" })).toBe("authentication");
    expect(checkProtected(click, { id: "1", title: "تسجيل الدخول" })).toBe("authentication");
    expect(checkProtected(click, { id: "1", title: "Anmeldung" })).toBe("authentication");
    expect(checkProtected(click, { id: "1", title: "Checkout - payment" })).toBe("payment");
    expect(checkProtected(click, { id: "1", title: "Windows Security" })).toBe("security");
    expect(checkProtected(click, { id: "1", title: "Vault", appName: "KeePass" })).toBe("credential_store");
    expect(checkProtected(click, { id: "1", title: "x", appName: "consent" })).toBe("permission_escalation");
    expect(checkProtected(click, win, { id: "e", role: "edit", name: "x", enabled: true, isPassword: true })).toBe("password_field");
    expect(checkProtected(click, win, els[0])).toBeUndefined();
  });
  it("allowlists shortcuts, bounds input and validates window ids", () => {
    expect(shortcutAllowed(["ctrl", "s"])).toBe(true);
    expect(shortcutAllowed(["alt", "f4"])).toBe(false);
    expect(validateAction({ kind: "keyboard_shortcut", windowId: "1", keys: ["win", "r"] })).toBe("shortcut_not_allowed");
    expect(validateAction({ kind: "scroll", windowId: "1", deltaY: 99999 })).toBe("scroll_out_of_range");
    expect(validateAction({ kind: "type", windowId: "1", elementId: "e", text: "x".repeat(4001) })).toBe("text_too_long");
    expect(validateAction({ kind: "wait", windowId: "1", ms: 60_000 })).toBe("wait_out_of_range");
    expect(validateAction({ kind: "focus", windowId: "1; rm" })).toBe("invalid_window_id");
  });
  it("maps allowlisted shortcuts to SendKeys and refuses anything else", () => {
    expect(toSendKeys(["ctrl", "s"])).toBe("^s");
    expect(toSendKeys(["shift", "tab"])).toBe("+{TAB}");
    expect(toSendKeys(["enter"])).toBe("{ENTER}");
    expect(() => toSendKeys(["alt", "f4"])).toThrow();
    expect(() => toSendKeys(["ctrl", "shift", "esc"])).toThrow();
  });
});

describe("Phase 5 computer session", () => {
  it("executes only after approval; a refusal never reaches the adapter", async () => {
    const adapter = fakeAdapter();
    const s = await ready(adapter);
    await expect(s.run(click, { approve: async () => "The user declined this action." })).rejects.toThrow(/declined/);
    expect(adapter.click).not.toHaveBeenCalled();
    expect(s.status).toBe("idle");
    await s.run(click, { approve: yes });
    expect(adapter.click).toHaveBeenCalledOnce();
    expect(s.history.map((h) => h.outcome)).toEqual(expect.arrayContaining(["rejected", "approved", "executed", "verified"]));
  });
  it("only acts on the authorised target and only on inspected elements", async () => {
    const adapter = fakeAdapter();
    const s = new ComputerSession(adapter);
    await expect(s.run(click, { approve: yes })).rejects.toThrow(/No target/);
    s.setTarget({ ...win }, "user");
    await expect(s.run({ ...click, windowId: "999" }, { approve: yes })).rejects.toThrow(/authorised target/);
    await expect(s.run(click, { approve: yes })).rejects.toThrow(/inspect the window first/);
    expect(adapter.click).not.toHaveBeenCalled();
  });
  it("refuses protected windows when selected and password fields before asking", async () => {
    const s = new ComputerSession(fakeAdapter());
    expect(() => s.setTarget({ id: "5", title: "Enter password", pid: 1 }, "agent")).toThrow(/Protected/);
    const approve = vi.fn(yes);
    const r = await ready(fakeAdapter(), approve);
    approve.mockClear();
    await expect(r.run({ kind: "type", windowId: "100", elementId: "pw", text: "x" }, { approve })).rejects.toThrow(/Protected interface \(password_field\)/);
    expect(approve).not.toHaveBeenCalled();
  });
  it("re-checks the live window: a title that turned protected is blocked", async () => {
    let title = "Notes";
    const adapter = fakeAdapter({ check: async () => ({ title, isActive: true }) });
    const s = await ready(adapter);
    title = "PayPal - Pay now";
    await expect(s.run(click, { approve: yes })).rejects.toThrow(/Protected interface \(payment\)/);
    expect(adapter.click).not.toHaveBeenCalled();
  });
  it("a replaced window (identity changed) ends the workflow and clears the target", async () => {
    let replaced = false;
    const adapter = fakeAdapter({
      check: async () => {
        if (replaced) throw new Error("identity_changed");
        return { title: "Notes", isActive: true };
      },
    });
    const s = await ready(adapter);
    replaced = true;
    await expect(s.run(click, { approve: yes })).rejects.toThrow(/closed or was replaced/);
    expect(s.target).toBeNull();
    expect(s.status).toBe("failed");
    expect(adapter.click).not.toHaveBeenCalled();
  });
  it("verification: the window disappearing after an action is a failure, not success", async () => {
    let gone = false;
    const adapter = fakeAdapter({
      check: async () => {
        if (gone) throw new Error("window_gone");
        return { title: "Notes", isActive: true };
      },
      click: vi.fn(async () => {
        gone = true;
        return { method: "invoke" };
      }),
    });
    const s = await ready(adapter);
    await expect(s.run(click, { approve: yes })).rejects.toThrow(/workflow stopped/);
    expect(s.status).toBe("failed");
    expect(s.history.at(-1)?.detail).toBe("window_gone");
  });
  it("Global Stop while waiting for approval: nothing runs, status cancelled", async () => {
    const adapter = fakeAdapter();
    const s = await ready(adapter);
    let release!: (v: true) => void;
    const p = s.run(click, { approve: () => new Promise((r) => (release = r)) });
    await vi.waitFor(() => expect(s.status).toBe("awaiting_approval"));
    s.stop();
    release(true);
    await expect(p).rejects.toThrow(/stopped/);
    expect(adapter.click).not.toHaveBeenCalled();
    expect(s.status).toBe("cancelled");
    await expect(s.run({ kind: "list_windows" }, { approve: yes })).rejects.toThrow(/stopped/);
  });
  it("Global Stop during an in-flight operation aborts it and drops its late result", async () => {
    let finish!: () => void;
    let seen: AbortSignal | undefined;
    const adapter = fakeAdapter({
      click: vi.fn((_w, _e, signal: AbortSignal) => {
        seen = signal;
        return new Promise<{ method: string }>((r) => (finish = () => r({ method: "late" })));
      }),
    });
    const s = await ready(adapter);
    const p = s.run(click, { approve: yes });
    await vi.waitFor(() => expect(adapter.click).toHaveBeenCalled());
    s.stop();
    expect(seen?.aborted).toBe(true);
    finish(); // the adapter ignores the abort and answers anyway
    await expect(p).rejects.toThrow(/stopped/);
    expect(s.status).toBe("cancelled");
    expect(s.history.some((h) => h.outcome === "executed" && h.action === "click")).toBe(false);
  });
  it("the caller's cancellation (task cancelled) propagates to the operation", async () => {
    const ctl = new AbortController();
    let seen: AbortSignal | undefined;
    const adapter = fakeAdapter({
      scroll: vi.fn((_w, _d, signal: AbortSignal) => {
        seen = signal;
        return new Promise<void>((_r, rej) => signal.addEventListener("abort", () => rej(new Error("cancelled"))));
      }),
    });
    const s = await ready(adapter);
    const p = s.run({ kind: "scroll", windowId: "100", deltaY: 120 }, { approve: yes, signal: ctl.signal });
    await vi.waitFor(() => expect(adapter.scroll).toHaveBeenCalled());
    ctl.abort();
    await expect(p).rejects.toThrow(/cancelled/);
    expect(seen?.aborted).toBe(true);
  });
  it("a hung operation times out and the queue is released for the next action", async () => {
    const adapter = fakeAdapter({ focus: vi.fn((_w, signal: AbortSignal) => new Promise<void>((_r, rej) => signal.addEventListener("abort", () => rej(new Error("aborted"))))) });
    const s = await ready(adapter, yes, { maxSteps: 50, opTimeoutMs: 50, historyMax: 200 });
    await expect(s.run({ kind: "focus", windowId: "100" }, { approve: yes })).rejects.toThrow(/did not respond/);
    expect(s.status).toBe("failed");
    await expect(s.run({ kind: "list_windows" }, { approve: yes })).resolves.toEqual([win]);
  });
  it("time spent waiting for approval never counts against the operation timeout", async () => {
    const s = await ready(fakeAdapter(), yes, { maxSteps: 50, opTimeoutMs: 40, historyMax: 200 });
    await expect(s.run(click, { approve: () => new Promise((r) => setTimeout(() => r(true), 80)) })).resolves.toEqual({ method: "invoke" });
  });
  it("actions are serialized: a second action waits for the first", async () => {
    const order: string[] = [];
    let finish!: () => void;
    const adapter = fakeAdapter({
      focus: vi.fn(
        () =>
          new Promise<void>(
            (r) =>
              (finish = () => {
                order.push("focus");
                r();
              }),
          ),
      ),
      scroll: vi.fn(async () => {
        order.push("scroll");
      }),
    });
    const s = await ready(adapter);
    const a = s.run({ kind: "focus", windowId: "100" }, { approve: yes });
    const b = s.run({ kind: "scroll", windowId: "100", deltaY: 1 }, { approve: yes });
    await vi.waitFor(() => expect(adapter.focus).toHaveBeenCalled());
    expect(adapter.scroll).not.toHaveBeenCalled();
    finish();
    await Promise.all([a, b]);
    expect(order).toEqual(["focus", "scroll"]);
  });
  it("enforces the workflow step limit; the user's own panel actions do not count", async () => {
    const s = await ready(fakeAdapter(), yes, { maxSteps: 2, opTimeoutMs: 1000, historyMax: 200 });
    await s.run({ kind: "list_windows" }, { approve: yes, user: true });
    await s.run({ kind: "focus", windowId: "100" }, { approve: yes });
    await expect(s.run({ kind: "focus", windowId: "100" }, { approve: yes })).rejects.toThrow(/step limit/);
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
  it("the Windows adapter registers the real capabilities as available", () => {
    const registry = new CapabilityRegistry();
    registerPhase5Capabilities(registry, fakeAdapter());
    expect(registry.list("computer_use").every((c) => c.availability === "available")).toBe(true);
  });
});
