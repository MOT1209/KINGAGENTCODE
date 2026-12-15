/** Desktop adapter boundary (Phase 5). Windows implementations sit behind
 * this interface; off-Windows or without a native UIA helper, operations
 * report unavailable honestly instead of pretending to work. */
import type { ScreenshotMeta, UiElement, WindowInfo } from "../../shared/computer";

export interface DesktopAdapter {
  readonly platform: string;
  inventoryAvailable(): boolean;
  captureAvailable(): boolean;
  uiAutomationAvailable(): boolean;
  inputAvailable(): boolean;
  listWindows(signal: AbortSignal): Promise<WindowInfo[]>;
  capture(windowId: string | undefined, signal: AbortSignal): Promise<{ meta: ScreenshotMeta; pngBase64: string }>;
  inspectUi(windowId: string, signal: AbortSignal): Promise<UiElement[]>;
  click(windowId: string, elementId: string, signal: AbortSignal): Promise<void>;
  type(windowId: string, elementId: string, text: string, signal: AbortSignal): Promise<void>;
  shortcut(windowId: string, keys: string[], signal: AbortSignal): Promise<void>;
  scroll(windowId: string, deltaY: number, signal: AbortSignal): Promise<void>;
}

export class UnavailableDesktopAdapter implements DesktopAdapter {
  constructor(readonly platform: string = process.platform) {}
  inventoryAvailable(): boolean { return false; }
  captureAvailable(): boolean { return false; }
  uiAutomationAvailable(): boolean { return false; }
  inputAvailable(): boolean { return false; }
  private fail(): never { throw new Error(`Desktop automation is unavailable on ${this.platform} without the Windows adapter.`); }
  async listWindows(): Promise<WindowInfo[]> { return this.fail(); }
  async capture(): Promise<{ meta: ScreenshotMeta; pngBase64: string }> { return this.fail(); }
  async inspectUi(): Promise<UiElement[]> { return this.fail(); }
  async click(): Promise<void> { return this.fail(); }
  async type(): Promise<void> { return this.fail(); }
  async shortcut(): Promise<void> { return this.fail(); }
  async scroll(): Promise<void> { return this.fail(); }
}

/** Electron desktopCapturer adapter: real window inventory + screenshots on
 * Windows (and other desktop OSes). UI Automation / synthetic input need a
 * native helper that is NOT bundled, so they stay honestly unavailable. */
export class ElectronDesktopAdapter implements DesktopAdapter {
  readonly platform = process.platform;
  inventoryAvailable(): boolean { return true; }
  captureAvailable(): boolean { return true; }
  uiAutomationAvailable(): boolean { return false; }
  inputAvailable(): boolean { return false; }
  private async sources(signal: AbortSignal) {
    if (signal.aborted) throw new Error("cancelled");
    const { desktopCapturer } = await import("electron");
    return desktopCapturer.getSources({ types: ["window"], thumbnailSize: { width: 1280, height: 720 } });
  }
  async listWindows(signal: AbortSignal): Promise<WindowInfo[]> {
    const src = await this.sources(signal);
    return src.map((s) => ({ id: s.id, title: s.name }));
  }
  async capture(windowId: string | undefined, signal: AbortSignal) {
    const src = await this.sources(signal);
    const target = windowId ? src.find((s) => s.id === windowId) : src[0];
    if (!target) throw new Error("Target window not found (it may have closed).");
    const size = target.thumbnail.getSize();
    return {
      meta: { width: size.width, height: size.height, capturedAt: Date.now(), windowId: target.id },
      pngBase64: target.thumbnail.toPNG().toString("base64"),
    };
  }
  private noNative(): never { throw new Error("UI Automation/input requires the native Windows helper, which is not bundled in this build."); }
  async inspectUi(): Promise<UiElement[]> { return this.noNative(); }
  async click(): Promise<void> { return this.noNative(); }
  async type(): Promise<void> { return this.noNative(); }
  async shortcut(): Promise<void> { return this.noNative(); }
  async scroll(): Promise<void> { return this.noNative(); }
}

export function defaultDesktopAdapter(): DesktopAdapter {
  return process.platform === "win32" ? new ElectronDesktopAdapter() : new UnavailableDesktopAdapter();
}
