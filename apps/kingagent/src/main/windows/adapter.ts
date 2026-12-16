/** Desktop adapter boundary (Phase 5, completed in 5.1). The Windows implementation sits
 * behind this interface so it stays replaceable and testable; off Windows every operation
 * reports unavailable honestly instead of pretending to work.
 *
 * Every window operation takes the WindowInfo the user authorised (handle + process id), and
 * the Windows implementation re-validates that identity before acting. */
import type { ScreenshotMeta, UiElement, WindowInfo } from "../../shared/computer";
import { runUia, type UiaRunner } from "./uia";

export interface Capture { meta: ScreenshotMeta; pngBase64: string; }
export type ExpectedElement = Pick<UiElement, "name" | "role">;
const expectOf = (e?: ExpectedElement) => (e ? { expectName: e.name, expectRole: e.role } : {});

export interface DesktopAdapter {
  readonly platform: string;
  inventoryAvailable(): boolean;
  captureAvailable(): boolean;
  uiAutomationAvailable(): boolean;
  inputAvailable(): boolean;
  listWindows(signal: AbortSignal): Promise<WindowInfo[]>;
  /** Live state of an authorised window; throws window_gone / identity_changed. */
  check(win: WindowInfo, signal: AbortSignal): Promise<{ title: string; isActive: boolean }>;
  capture(win: WindowInfo, signal: AbortSignal): Promise<Capture>;
  inspectUi(win: WindowInfo, signal: AbortSignal): Promise<UiElement[]>;
  focus(win: WindowInfo, signal: AbortSignal): Promise<void>;
  /** Returns how the click was performed (invoke / toggle / select / mouse). */
  /** `expect`: the inspected element; the helper refuses (element_changed) if it no longer matches. */
  click(win: WindowInfo, elementId: string, signal: AbortSignal, expect?: ExpectedElement): Promise<{ method: string }>;
  /** `verified` is true/false when the element exposes its value, null when it cannot be read back. */
  type(win: WindowInfo, elementId: string, text: string, signal: AbortSignal, expect?: ExpectedElement): Promise<{ verified: boolean | null }>;
  shortcut(win: WindowInfo, keys: string[], signal: AbortSignal): Promise<void>;
  scroll(win: WindowInfo, deltaY: number, signal: AbortSignal): Promise<void>;
}

export class UnavailableDesktopAdapter implements DesktopAdapter {
  constructor(readonly platform: string = process.platform) {}
  inventoryAvailable(): boolean { return false; }
  captureAvailable(): boolean { return false; }
  uiAutomationAvailable(): boolean { return false; }
  inputAvailable(): boolean { return false; }
  private fail(): never { throw new Error(`Desktop automation is unavailable on ${this.platform}: it needs Windows.`); }
  async listWindows(): Promise<WindowInfo[]> { return this.fail(); }
  async check(): Promise<{ title: string; isActive: boolean }> { return this.fail(); }
  async capture(): Promise<Capture> { return this.fail(); }
  async inspectUi(): Promise<UiElement[]> { return this.fail(); }
  async focus(): Promise<void> { return this.fail(); }
  async click(): Promise<{ method: string }> { return this.fail(); }
  async type(): Promise<{ verified: boolean | null }> { return this.fail(); }
  async shortcut(): Promise<void> { return this.fail(); }
  async scroll(): Promise<void> { return this.fail(); }
}

/** Direction marks and isolates in window titles confuse display and matching. */
export function cleanTitle(title: unknown): string {
  return String(title ?? "").replace(/[‎‏‪-‮⁦-⁩]/g, "").trim().slice(0, 300);
}

const NAMED_KEYS: Record<string, string> = {
  tab: "{TAB}", enter: "{ENTER}", escape: "{ESC}", arrowup: "{UP}", arrowdown: "{DOWN}", arrowleft: "{LEFT}",
  arrowright: "{RIGHT}", home: "{HOME}", end: "{END}", pageup: "{PGUP}", pagedown: "{PGDN}",
};
/** SendKeys text for an (already allowlisted) shortcut; throws for anything it cannot express. */
export function toSendKeys(keys: string[]): string {
  const k = keys.map((x) => x.toLowerCase());
  const key = k[k.length - 1] ?? "";
  const mods = k.slice(0, -1);
  if (mods.some((m) => m !== "ctrl" && m !== "shift") || mods.length > 1) throw new Error("shortcut_not_allowed");
  const main = NAMED_KEYS[key] ?? (/^[a-z]$/.test(key) ? key : null);
  if (!main) throw new Error("shortcut_not_allowed");
  return (mods[0] === "ctrl" ? "^" : mods[0] === "shift" ? "+" : "") + main;
}

const handle = (win: WindowInfo) => {
  if (!/^\d{1,12}$/.test(win.id) || !Number.isInteger(win.pid)) throw new Error("invalid_window");
  return { hwnd: Number(win.id), pid: win.pid! };
};

/** Windows: UI Automation helper for windows, elements and input; Electron desktopCapturer for pixels. */
export class WindowsDesktopAdapter implements DesktopAdapter {
  readonly platform = "win32";
  constructor(
    private readonly uia: UiaRunner = runUia,
    private readonly grab: (sourceId: string) => Promise<Capture | null> = electronGrab,
  ) {}
  inventoryAvailable(): boolean { return true; }
  captureAvailable(): boolean { return true; }
  uiAutomationAvailable(): boolean { return true; }
  inputAvailable(): boolean { return true; }

  async listWindows(signal: AbortSignal): Promise<WindowInfo[]> {
    const raw = (await this.uia({ op: "list" }, signal)) as Array<Record<string, unknown>>;
    return (Array.isArray(raw) ? raw : []).map((w) => ({
      id: String(w.id), title: cleanTitle(w.title), appName: cleanTitle(w.appName), pid: Number(w.pid),
      isActive: w.isActive === true, rect: (w.rect as WindowInfo["rect"]) ?? null,
    }));
  }
  async check(win: WindowInfo, signal: AbortSignal) {
    const r = (await this.uia({ op: "check", ...handle(win) }, signal)) as { title?: unknown; isActive?: unknown };
    return { title: cleanTitle(r.title), isActive: r.isActive === true };
  }
  async capture(win: WindowInfo, signal: AbortSignal): Promise<Capture> {
    const { hwnd } = handle(win);
    if (signal.aborted) throw new Error("cancelled");
    const shot = await this.grab(`window:${hwnd}:0`);
    if (!shot) throw new Error("capture_unavailable: the window has no image (minimised or protected by the app).");
    return { ...shot, meta: { ...shot.meta, windowId: win.id } };
  }
  async inspectUi(win: WindowInfo, signal: AbortSignal): Promise<UiElement[]> {
    const raw = (await this.uia({ op: "inspect", ...handle(win) }, signal)) as Array<Record<string, unknown>>;
    return (Array.isArray(raw) ? raw : []).map((e) => ({
      id: String(e.id), role: String(e.role ?? ""), name: cleanTitle(e.name), enabled: e.enabled === true,
      focused: e.focused === true, isPassword: e.isPassword === true, rect: (e.rect as UiElement["rect"]) ?? null,
    }));
  }
  async focus(win: WindowInfo, signal: AbortSignal): Promise<void> {
    await this.uia({ op: "focus", ...handle(win) }, signal);
  }
  async click(win: WindowInfo, elementId: string, signal: AbortSignal, expect?: ExpectedElement) {
    const r = (await this.uia({ op: "click", ...handle(win), elementId, ...expectOf(expect) }, signal)) as { method?: unknown };
    return { method: String(r.method ?? "") };
  }
  async type(win: WindowInfo, elementId: string, text: string, signal: AbortSignal, expect?: ExpectedElement) {
    const r = (await this.uia({ op: "type", ...handle(win), elementId, text, ...expectOf(expect) }, signal)) as { verified?: unknown };
    return { verified: typeof r.verified === "boolean" ? r.verified : null };
  }
  async shortcut(win: WindowInfo, keys: string[], signal: AbortSignal): Promise<void> {
    await this.uia({ op: "keys", ...handle(win), keys: toSendKeys(keys) }, signal);
  }
  async scroll(win: WindowInfo, deltaY: number, signal: AbortSignal): Promise<void> {
    await this.uia({ op: "scroll", ...handle(win), deltaY: Math.round(deltaY) }, signal);
  }
}

/** desktopCapturer source ids on Windows are `window:<HWND>:0`. */
async function electronGrab(sourceId: string): Promise<Capture | null> {
  const { desktopCapturer } = await import("electron");
  const sources = await desktopCapturer.getSources({ types: ["window"], thumbnailSize: { width: 1920, height: 1080 } });
  const s = sources.find((x) => x.id === sourceId);
  if (!s || s.thumbnail.isEmpty()) return null;
  const size = s.thumbnail.getSize();
  return { meta: { width: size.width, height: size.height, capturedAt: Date.now() }, pngBase64: s.thumbnail.toPNG().toString("base64") };
}

export function defaultDesktopAdapter(): DesktopAdapter {
  return process.platform === "win32" ? new WindowsDesktopAdapter() : new UnavailableDesktopAdapter();
}
