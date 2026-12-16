/** Phase 5.3: risk-tiered computer approval (after Freefall's safety gate). */
import { describe, expect, it } from "vitest";
import { decide } from "../src/main/agent/permissionPolicy";
import { lowRiskInput } from "../src/main/windows/policy";
import { parseInstant } from "../src/main/windows/instant";
import { ComputerService, setIdleProbe, userIsActive } from "../src/main/windows/service";
import { ComputerSession, type Approver } from "../src/main/windows/session";
import type { UiElement } from "../src/shared/computer";
import type { ToolPermissions } from "../src/shared/types";
import { fakeAdapter, win } from "./support/fakeDesktop";

const el = (name: string, role = "button", isPassword = false) => ({ name, role, isPassword });
const W = "100";

describe("Phase 5.3 lowRiskInput", () => {
  it("scroll, focus and navigation keys are low risk; Enter, paste, cut and save are not", () => {
    expect(lowRiskInput({ kind: "scroll", windowId: W, deltaY: 120 })).toBe(true);
    expect(lowRiskInput({ kind: "focus", windowId: W })).toBe(true);
    for (const keys of [["tab"], ["ctrl", "f"], ["ArrowDown"], ["ctrl", "z"]]) expect(lowRiskInput({ kind: "keyboard_shortcut", windowId: W, keys })).toBe(true);
    for (const keys of [["enter"], ["ctrl", "v"], ["ctrl", "x"], ["ctrl", "s"]]) expect(lowRiskInput({ kind: "keyboard_shortcut", windowId: W, keys })).toBe(false);
  });
  it("clicks: named ordinary targets only; risky names in en/de/ar always ask", () => {
    const click = { kind: "click", windowId: W, elementId: "e" } as const;
    expect(lowRiskInput(click, el("Bold"))).toBe(true);
    expect(lowRiskInput(click, el("Next page", "hyperlink"))).toBe(true);
    for (const n of ["Send", "Delete selected", "Pay now", "Submit", "OK", "Save", "Install", "إرسال", "حذف", "Löschen", "Bestätigen"]) {
      expect(lowRiskInput(click, el(n)), n).toBe(false);
    }
    expect(lowRiskInput(click, el(""))).toBe(false);
    expect(lowRiskInput(click)).toBe(false);
  });
  it("typing: one plain line into a named edit field only", () => {
    const type = (text: string) => ({ kind: "type", windowId: W, elementId: "e", text }) as const;
    expect(lowRiskInput(type("hello"), el("Search", "edit"))).toBe(true);
    expect(lowRiskInput(type("hi\nthere"), el("Search", "edit"))).toBe(false);
    expect(lowRiskInput(type("hello"), el("Body", "document"))).toBe(false);
    expect(lowRiskInput(type("hello"), el("Secret", "edit", true))).toBe(false);
    expect(lowRiskInput(type("hello"), el("Reply", "edit"))).toBe(false);
    expect(lowRiskInput(type("my password is x"), el("Search", "edit"))).toBe(false);
  });
});

describe("Phase 5.3 decide()", () => {
  const PERMS: ToolPermissions = { readFiles: "allow", writeFiles: "ask", runCommands: "ask", git: "allow", mcpTools: "ask", computerUse: "ask" };
  const op = (lowRisk: boolean) => ({ kind: "computer" as const, action: "scroll", consequential: true, lowRisk });
  it("low risk runs without a prompt only when the user allowed computer use", () => {
    expect(decide(op(true), "auto", { ...PERMS, computerUse: "allow" }).action).toBe("allow");
    expect(decide(op(true), "auto", { ...PERMS, computerUse: "allow" }).rule).toBe("computer:scroll:low-risk");
    expect(decide(op(true), "auto", PERMS).action).toBe("ask");
    expect(decide(op(false), "auto", { ...PERMS, computerUse: "allow" }).action).toBe("ask");
    expect(decide(op(true), "auto", { ...PERMS, computerUse: "deny" }).action).toBe("deny");
    expect(decide(op(true), "plan", { ...PERMS, computerUse: "allow" }).action).toBe("deny");
    // Screenshots are not input: they still ask.
    expect(decide({ kind: "computer", action: "capture_screen", consequential: false, lowRisk: true }, "auto", { ...PERMS, computerUse: "allow" }).action).toBe("ask");
  });
});

describe("Phase 5.3 session", () => {
  it("the approver receives the inspected element of a click", async () => {
    const seen: Array<UiElement | undefined> = [];
    const approve: Approver = async (_a, _t, e) => { seen.push(e); return true; };
    const s = new ComputerSession(fakeAdapter(), () => {});
    s.setTarget({ ...win }, "user");
    await s.run({ kind: "inspect_ui", windowId: W }, { approve });
    await s.run({ kind: "click", windowId: W, elementId: "e1" }, { approve });
    expect(seen.at(-1)?.name).toBe("Save");
  });
});

describe("Phase 5.3 instant commands", () => {
  it("maps en/ar/de phrases to actions, with counts only for scrolls", () => {
    expect(parseInstant("scroll down", W)).toEqual([{ kind: "scroll", windowId: W, deltaY: 360 }]);
    expect(parseInstant("مرر لتحت ٢", W)).toEqual([{ kind: "scroll", windowId: W, deltaY: 720 }]);
    expect(parseInstant("Please scroll up 3.", W)).toEqual([{ kind: "scroll", windowId: W, deltaY: -1080 }]);
    expect(parseInstant("التبويب التالي", W)).toEqual([{ kind: "keyboard_shortcut", windowId: W, keys: ["ctrl", "tab"] }]);
    expect(parseInstant("suchen", W)).toEqual([{ kind: "keyboard_shortcut", windowId: W, keys: ["ctrl", "f"] }]);
    expect(parseInstant("press ctrl+f", W)).toEqual([{ kind: "keyboard_shortcut", windowId: W, keys: ["ctrl", "f"] }]);
    expect(parseInstant("اضغط enter", W)).toEqual([{ kind: "keyboard_shortcut", windowId: W, keys: ["enter"] }]);
  });
  it("anything else is a task for the agent", () => {
    for (const t of ["press alt+f4", "copy 3", "scroll down 99", "open the settings and turn on dark mode", "send the email", "x".repeat(101)]) {
      expect(parseInstant(t, W), t).toBeNull();
    }
  });
  it("runs through the session as the user's own action, and is refused while an agent owns the desktop", async () => {
    const adapter = fakeAdapter();
    const svc = new ComputerService(adapter);
    await svc.refreshWindows();
    svc.selectTarget(win.id);
    await svc.runInstant("scroll down");
    expect(adapter.scroll).toHaveBeenCalledOnce();
    expect(svc.snapshot().history.some((h) => h.action === "scroll" && h.outcome === "verified")).toBe(true);
    await expect(svc.runInstant("make me a sandwich")).rejects.toThrow(/Not an instant command/);
    svc.acquire("agent-1");
    await expect(svc.runInstant("scroll down")).rejects.toThrow(/agent task/);
  });
});

describe("Phase 5.3 element re-check, timing, user input", () => {
  it("an element that changed since inspection is refused and the old ids are dropped", async () => {
    const adapter = fakeAdapter({ click: async () => { throw new Error("element_changed"); } });
    const s = new ComputerSession(adapter, () => {});
    s.setTarget({ ...win }, "user");
    const yes: Approver = async () => true;
    await s.run({ kind: "inspect_ui", windowId: W }, { approve: yes });
    await expect(s.run({ kind: "click", windowId: W, elementId: "e1" }, { approve: yes })).rejects.toMatchObject({ code: "element_changed" });
    await expect(s.run({ kind: "click", windowId: W, elementId: "e1" }, { approve: yes })).rejects.toMatchObject({ code: "unknown_element" });
  });
  it("records how long approval, action and verification took", async () => {
    const s = new ComputerSession(fakeAdapter(), () => {});
    s.setTarget({ ...win }, "user");
    await s.run({ kind: "scroll", windowId: W, deltaY: 120 }, { approve: async () => true });
    const outcomes = s.history.filter((h) => h.action === "scroll").map((h) => [h.outcome, typeof h.ms]);
    expect(outcomes).toEqual([["approved", "number"], ["executed", "number"], ["verified", "number"]]);
    expect(s.lastInputAt).toBeGreaterThan(0);
  });
  it("the user's recent input counts as active, our own injected input does not", () => {
    const now = 100_000;
    setIdleProbe(() => 0);
    expect(userIsActive(0, now)).toBe(true);
    expect(userIsActive(now - 500, now)).toBe(false); // the OS saw our own input
    setIdleProbe(() => 5);
    expect(userIsActive(0, now)).toBe(false);
    setIdleProbe(() => Infinity);
  });
});
