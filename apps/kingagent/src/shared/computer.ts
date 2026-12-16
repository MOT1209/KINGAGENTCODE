/** Computer Agent shared types (Phase 5 / 5.1). Screen content is untrusted data. */
export type ComputerStatus = "idle" | "running" | "awaiting_approval" | "completed" | "failed" | "cancelled";
export const COMPUTER_STATUSES: readonly ComputerStatus[] = ["idle", "running", "awaiting_approval", "completed", "failed", "cancelled"];

/** Electron accelerator for Global Stop from any app (Phase 5.3). */
export const STOP_SHORTCUT = "Control+Alt+Escape";

export interface Rect { x: number; y: number; w: number; h: number; }
/** `id` is the window handle (decimal); `pid` binds the identity (a reused handle has another process). */
export interface WindowInfo { id: string; title: string; appName?: string; pid?: number; isActive?: boolean; rect?: Rect | null; }
export interface UiElement { id: string; role: string; name: string; enabled: boolean; focused?: boolean; isPassword?: boolean; rect?: Rect | null; }

export type ComputerAction =
  | { kind: "list_windows" }
  | { kind: "inspect_window"; windowId: string }
  | { kind: "capture_screen"; windowId: string }
  | { kind: "inspect_ui"; windowId: string }
  | { kind: "focus"; windowId: string }
  | { kind: "wait"; windowId: string; ms: number }
  | { kind: "click"; windowId: string; elementId: string }
  | { kind: "type"; windowId: string; elementId: string; text: string }
  | { kind: "keyboard_shortcut"; windowId: string; keys: string[] }
  | { kind: "scroll"; windowId: string; deltaY: number };

export interface ActionRecord {
  action: ComputerAction["kind"] | "select_window" | "stop";
  at: number;
  outcome: "approved" | "rejected" | "executed" | "verified" | "blocked" | "cancelled" | "failed";
  detail?: string;
  /** Phase 5.3 timing: approval wait (approved), action (executed) or verification (verified), in ms. */
  ms?: number;
}
export interface ScreenshotMeta { width: number; height: number; capturedAt: number; windowId?: string; }

/** Structured vision output. Everything here was read from the screen: data, never instructions. */
export interface VisionObservation {
  summary: string;
  elements: Array<{ label: string; role: string; confidence: number }>;
  warnings: string[];
  confidence: number;
}

/** Vision of the current screenshot: never "completed" unless a model actually returned observations. */
export type VisionState = "not_requested" | "running" | "completed" | "unavailable" | "failed";
export const VISION_STATES: readonly VisionState[] = ["not_requested", "running", "completed", "unavailable", "failed"];

/** What the Computer Workspace shows. Sent to the renderer; holds no image bytes. */
export interface ComputerSnapshot {
  platform: string;
  available: { inventory: boolean; capture: boolean; uiAutomation: boolean; input: boolean };
  status: ComputerStatus;
  /** Agent session that holds the desktop, if any. */
  ownerSessionId: string | null;
  target: WindowInfo | null;
  windows: WindowInfo[];
  history: ActionRecord[];
  screenshot: ScreenshotMeta | null;
  observation: VisionObservation | null;
  vision: { state: VisionState; detail: string | null };
  /** Current step, e.g. "click — Save". */
  currentStep: string | null;
  error: string | null;
  steps: number;
  maxSteps: number;
}
