/** Phase 5 Computer Agent shared types. Screen content is untrusted data. */
export type ComputerStatus = "idle"|"planning"|"waiting_approval"|"executing"|"observing"|"verifying"|"paused"|"cancelled"|"completed"|"failed";
export interface WindowInfo { id: string; title: string; appName?: string; isActive?: boolean; }
export interface UiElement { id: string; role: string; name: string; enabled: boolean; focused?: boolean; isPassword?: boolean; }
export type ComputerAction =
  | { kind: "list_windows" }
  | { kind: "inspect_window"; windowId: string }
  | { kind: "capture_screen"; windowId?: string }
  | { kind: "inspect_ui"; windowId: string }
  | { kind: "click"; windowId: string; elementId: string }
  | { kind: "type"; windowId: string; elementId: string; text: string }
  | { kind: "keyboard_shortcut"; windowId: string; keys: string[] }
  | { kind: "scroll"; windowId: string; deltaY: number };
export interface ActionRecord { action: ComputerAction["kind"]; at: number; outcome: "approved"|"rejected"|"executed"|"verified"|"blocked"|"cancelled"|"failed"; detail?: string; }
export interface ScreenshotMeta { width: number; height: number; capturedAt: number; windowId?: string; }
