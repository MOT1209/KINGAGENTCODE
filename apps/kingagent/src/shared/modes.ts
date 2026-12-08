/**
 * Session permission modes. The mode of a session decides what the agent may do
 * without asking; it is enforced in the main process (see main/agent/permissionPolicy.ts).
 * The renderer only displays it and asks the main process to change it.
 */
export const SESSION_MODES = ["auto", "acceptEdits", "plan", "manual"] as const;
export type SessionMode = (typeof SESSION_MODES)[number];

/** Modes that may run the plan after the user approves it. */
export const EXECUTION_MODES = ["auto", "acceptEdits", "manual"] as const satisfies readonly SessionMode[];
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export function isSessionMode(v: unknown): v is SessionMode {
  return typeof v === "string" && (SESSION_MODES as readonly string[]).includes(v);
}

export function isExecutionMode(v: unknown): v is ExecutionMode {
  return typeof v === "string" && (EXECUTION_MODES as readonly string[]).includes(v);
}

/**
 * Mode of a stored session or setting. Before 0.3.3 there were two modes: "build" asked
 * according to the permission settings, which is exactly what "manual" does now. Any
 * other unknown value falls back to the read-only plan mode, never to a wider one.
 */
export function normalizeSessionMode(v: unknown): SessionMode {
  if (isSessionMode(v)) return v;
  if (v === "build") return "manual";
  return "plan";
}

/** The mode after `mode` when cycling with Shift+Tab (same order as the menu). */
export function nextMode(mode: SessionMode): SessionMode {
  const i = SESSION_MODES.indexOf(mode);
  return SESSION_MODES[(i + 1) % SESSION_MODES.length]!;
}

/** Minimal view of a keyboard event and its target, so the shortcut rule is testable without a DOM. */
export interface ShortcutEventLike {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  isComposing?: boolean;
  /** The focused element: its tag name and whether it is editable, the composer or inside the terminal. */
  target: { tagName?: string; isContentEditable?: boolean; isComposer?: boolean; inTerminal?: boolean; inDialog?: boolean } | null;
}

/**
 * True when Shift+Tab should cycle the session mode: in the message composer, or when
 * nothing editable has focus. Never in other inputs or buttons (normal focus order),
 * never inside a dialog (an approval must not change the mode behind it), never in the
 * terminal, and never while an IME is composing.
 */
export function isModeShortcut(e: ShortcutEventLike): boolean {
  if (e.key !== "Tab" || !e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return false;
  const t = e.target;
  if (!t) return true;
  if (t.inTerminal || t.inDialog) return false;
  if (t.isComposer) return true;
  const tag = (t.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON" || t.isContentEditable) return false;
  return true;
}
