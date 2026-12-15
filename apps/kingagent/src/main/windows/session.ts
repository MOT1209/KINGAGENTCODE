/** Supervised computer session (Phase 5): serialized actions, per-action
 * approval, protected-area blocks, global Stop, post-action verification.
 * One session controls the desktop at a time. */
import type { ActionRecord, ComputerAction, ComputerStatus, UiElement, WindowInfo } from "../../shared/computer";
import type { DesktopAdapter } from "./adapter";
import { approvalRequired, checkProtected, MAX_WORKFLOW_STEPS, validateAction } from "./policy";

export type Approver = (action: ComputerAction) => Promise<boolean>;
export type Verifier = (action: ComputerAction, result: unknown) => Promise<boolean>;

export class ComputerSession {
  status: ComputerStatus = "idle";
  readonly history: ActionRecord[] = [];
  private controller = new AbortController();
  private queue: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private steps = 0;
  /** Screenshot retention: metadata only by default, bounded. */
  readonly screenshots: Array<{ at: number; windowId?: string }> = [];

  constructor(
    private readonly adapter: DesktopAdapter,
    private readonly approve: Approver,
    private readonly verify?: Verifier,
  ) {}

  /** Global Stop: reject pending work, abort in-flight, block continuation. */
  stop(): void {
    this.stopped = true;
    this.status = "cancelled";
    this.controller.abort();
    this.history.push({ action: "list_windows", at: Date.now(), outcome: "cancelled", detail: "global_stop" });
  }
  get isStopped(): boolean { return this.stopped; }

  private record(action: ComputerAction, outcome: ActionRecord["outcome"], detail?: string): void {
    this.history.push({ action: action.kind, at: Date.now(), outcome, detail });
  }

  /** Actions are serialized; concurrent workflows cannot interleave input. */
  run<T>(action: ComputerAction, ctx: { window?: WindowInfo; element?: UiElement } = {}): Promise<T> {
    const task = this.queue.then(() => this.execute(action, ctx) as Promise<T>);
    this.queue = task.catch(() => undefined);
    return task;
  }

  private async execute(action: ComputerAction, ctx: { window?: WindowInfo; element?: UiElement }): Promise<unknown> {
    if (this.stopped) { this.record(action, "cancelled"); throw new Error("Computer session stopped."); }
    if (++this.steps > MAX_WORKFLOW_STEPS) { this.status = "paused"; throw new Error("Workflow step limit reached."); }
    const invalid = validateAction(action);
    if (invalid) { this.record(action, "blocked", invalid); throw new Error(`Action rejected: ${invalid}`); }
    const protectedHit = checkProtected(action, ctx.window, ctx.element);
    if (protectedHit) {
      this.status = "paused";
      this.record(action, "blocked", `protected:${protectedHit}`);
      throw new Error(`Protected interface (${protectedHit}): the user must handle this step directly.`);
    }
    if (approvalRequired(action)) {
      this.status = "waiting_approval";
      const ok = await this.approve(action);
      if (this.stopped) { this.record(action, "cancelled"); throw new Error("Computer session stopped."); }
      if (!ok) { this.status = "paused"; this.record(action, "rejected"); throw new Error("Action not approved."); }
      this.record(action, "approved");
    }
    this.status = "executing";
    const signal = this.controller.signal;
    let result: unknown;
    try {
      switch (action.kind) {
        case "list_windows": result = await this.adapter.listWindows(signal); break;
        case "inspect_window": {
          const wins = await this.adapter.listWindows(signal);
          result = wins.find((w) => w.id === action.windowId);
          if (!result) throw new Error("Window disappeared.");
          break;
        }
        case "capture_screen": {
          const shot = await this.adapter.capture(action.windowId, signal);
          this.screenshots.push({ at: shot.meta.capturedAt, windowId: shot.meta.windowId });
          if (this.screenshots.length > 5) this.screenshots.shift();
          result = shot.meta; // image stays in main; renderer gets it via IPC only on request
          break;
        }
        case "inspect_ui": result = await this.adapter.inspectUi(action.windowId, signal); break;
        case "click": await this.adapter.click(action.windowId, action.elementId, signal); break;
        case "type": await this.adapter.type(action.windowId, action.elementId, action.text, signal); break;
        case "keyboard_shortcut": await this.adapter.shortcut(action.windowId, action.keys, signal); break;
        case "scroll": await this.adapter.scroll(action.windowId, action.deltaY, signal); break;
      }
    } catch (err) {
      this.status = this.stopped ? "cancelled" : "failed";
      this.record(action, this.stopped ? "cancelled" : "failed", err instanceof Error ? err.message : String(err));
      throw err;
    }
    this.record(action, "executed");
    if (this.verify) {
      this.status = "verifying";
      const ok = await this.verify(action, result);
      this.record(action, ok ? "verified" : "failed", ok ? undefined : "verification_failed");
      if (!ok) { this.status = "paused"; throw new Error("Post-action verification failed; paused instead of guessing."); }
    }
    this.status = "observing";
    return result;
  }
}

/** Single-desktop lock: a second concurrent session is refused. */
let active: ComputerSession | undefined;
export function acquireComputerSession(session: ComputerSession): ComputerSession {
  if (active && !active.isStopped && active.status !== "completed" && active.status !== "failed") {
    throw new Error("Another computer session is already controlling the desktop.");
  }
  active = session;
  return session;
}
export function releaseComputerSession(session: ComputerSession): void {
  if (active === session) active = undefined;
}
