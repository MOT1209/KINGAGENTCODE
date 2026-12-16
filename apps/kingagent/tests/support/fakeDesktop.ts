/** A scripted desktop for Computer Agent tests (no Windows needed). */
import { vi } from "vitest";
import type { DesktopAdapter } from "../../src/main/windows/adapter";
import type { UiElement, WindowInfo } from "../../src/shared/computer";

export const win: WindowInfo = { id: "100", title: "Notes", appName: "notes", pid: 7 };
export const els: UiElement[] = [
  { id: "e1", role: "button", name: "Save", enabled: true },
  { id: "e2", role: "edit", name: "Body", enabled: true },
  { id: "pw", role: "edit", name: "Secret", enabled: true, isPassword: true },
];

export function fakeAdapter(over: Partial<DesktopAdapter> = {}): DesktopAdapter {
  return {
    platform: "win32",
    inventoryAvailable: () => true,
    captureAvailable: () => true,
    uiAutomationAvailable: () => true,
    inputAvailable: () => true,
    listWindows: async () => [win],
    check: async () => ({ title: win.title, isActive: true }),
    capture: async (w) => ({ meta: { width: 10, height: 10, capturedAt: Date.now(), windowId: w.id }, pngBase64: "AA==" }),
    inspectUi: async () => els,
    focus: vi.fn(async () => undefined),
    click: vi.fn(async () => ({ method: "invoke" })),
    type: vi.fn(async () => ({ verified: true })),
    shortcut: vi.fn(async () => undefined),
    scroll: vi.fn(async () => undefined),
    ...over,
  };
}
