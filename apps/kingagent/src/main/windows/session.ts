/** Supervised computer session (Phase 5, completed in 5.1).
 *
 * - Actions are serialized: two workflows can never interleave input.
 * - Every action is bound to the authorised target window; its identity (handle + process)
 *   is re-validated against the live desktop before the protected-area check and before acting.
 * - Every action passes the approver (the Permission Gateway), which allows, asks or denies.
 * - Each operation gets the session's Stop signal, the caller's signal and a timeout.
 * - After Stop, nothing that was in flight may change the session (late results are dropped).
 * - Consequential actions are verified: the window must still exist, and a fresh screenshot
 *   is taken as evidence. Broken assumptions end the workflow instead of guessing. */
import type { ActionRecord, ComputerAction, ComputerStatus, UiElement, WindowInfo } from "../../shared/computer";
import type { Capture, DesktopAdapter } from "./adapter";
import { checkProtected, CONSEQUENTIAL, MAX_WORKFLOW_STEPS, validateAction } from "./policy";

/** Returns true to run the action, or a reason it may not run. */
export type Approver = (action: ComputerAction, target: WindowInfo | undefined, element?: UiElement) => Promise<true | string>;

/** `user`: the user's own action from the Computer Workspace (not counted against the agent's step limit). */
export interface RunOptions { approve: Approver; signal?: AbortSignal; user?: boolean }

/** `approvalTtlMs`: an answer that arrives later is refused (the screen it described may be gone). */
export interface SessionLimits { maxSteps: number; opTimeoutMs: number; historyMax: number; approvalTtlMs?: number }
export const DEFAULT_LIMITS: SessionLimits = { maxSteps: MAX_WORKFLOW_STEPS, opTimeoutMs: 30_000, historyMax: 200, approvalTtlMs: 120_000 };

export class ComputerError extends Error {
  constructor(readonly code: string, message?: string) {
    super(message ?? code);
  }
}

const SELECTION_BREAKERS = /window_gone|identity_changed/;
/** Desktop-changing actions that inject input: their end time tells our own input apart from the user's. */
const INJECTS = new Set<ComputerAction["kind"]>(["click", "type", "keyboard_shortcut", "scroll", "focus"]);

export class ComputerSession {
  status: ComputerStatus = "idle";
  readonly history: ActionRecord[] = [];
  error: string | null = null;
  currentStep: string | null = null;
  steps = 0;
  target: WindowInfo | null = null;
  lastShot: Capture | null = null;
  /** When our own last injected input ended (ms): input the OS saw before then may be ours. */
  lastInputAt = 0;
  /** Elements of the last inspection of the target: only these can be clicked or typed into. */
  private elements = new Map<string, UiElement>();
  private readonly controller = new AbortController();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly adapter: DesktopAdapter,
    private readonly onChange: () => void = () => {},
    private readonly limits: SessionLimits = DEFAULT_LIMITS,
  ) {}

  get isStopped(): boolean { return this.controller.signal.aborted; }
  get signal(): AbortSignal { return this.controller.signal; }

  /** Global Stop: abort in-flight work (the helper is killed) and refuse everything after. */
  stop(): void {
    if (this.isStopped) return;
    this.controller.abort();
    this.status = "cancelled";
    this.currentStep = null;
    this.record("stop", "cancelled", "global_stop");
  }

  /** A new task on the same desktop session: new step budget, target kept. */
  beginTask(): void {
    this.steps = 0;
    this.status = "idle";
    this.error = null;
  }

  /** The owning task ended: a session that did not fail or get stopped is completed. */
  finish(): void {
    if (this.status !== "failed" && this.status !== "cancelled") this.status = "completed";
    this.currentStep = null;
    this.onChange();
  }

  /** Bind the session to a window the user (or an approved agent request) authorised. */
  setTarget(win: WindowInfo, by: "user" | "agent"): void {
    if (this.isStopped) throw new ComputerError("cancelled", "Computer session stopped.");
    const hit = checkProtected({ kind: "focus", windowId: win.id }, win);
    if (hit) {
      this.record("select_window", "blocked", `protected:${hit}`);
      throw new ComputerError("protected", `Protected interface (${hit}): KingAgent will not control this window.`);
    }
    this.target = win;
    this.elements.clear();
    this.lastShot = null;
    this.error = null;
    this.record("select_window", "approved", `${by}:${win.title}`);
  }

  /** `ms`: how long this phase took (approval wait, action, verification): Phase 5.3 timing. */
  private record(action: ActionRecord["action"], outcome: ActionRecord["outcome"], detail?: string, ms?: number): void {
    this.history.push({ action, at: Date.now(), outcome, detail, ...(ms === undefined ? {} : { ms }) });
    if (this.history.length > this.limits.historyMax) this.history.shift();
    this.onChange();
  }

  private fail(action: ComputerAction["kind"], outcome: ActionRecord["outcome"], code: string, message: string): never {
    this.record(action, outcome, code);
    if (outcome !== "cancelled") { this.status = "failed"; this.error = message; }
    this.currentStep = null;
    this.onChange();
    throw new ComputerError(code, message);
  }

  /** Not run, but nothing broke: back to idle instead of failed. */
  private refuse(action: ComputerAction["kind"], code: string, message: string): never {
    this.record(action, "blocked", code);
    this.status = "idle";
    this.currentStep = null;
    this.onChange();
    throw new ComputerError(code, message);
  }

  /** Actions are serialized; concurrent callers wait their turn. */
  run<T>(action: ComputerAction, opts: RunOptions): Promise<T> {
    const task = this.queue.then(() => this.execute(action, opts) as Promise<T>);
    this.queue = task.catch(() => undefined);
    return task;
  }

  private ensureLive(action: ComputerAction["kind"]): void {
    if (this.isStopped) this.fail(action, "cancelled", "cancelled", "Computer session stopped.");
  }

  private async execute(action: ComputerAction, opts: RunOptions): Promise<unknown> {
    const k = action.kind;
    this.ensureLive(k);
    if (opts.signal?.aborted) this.fail(k, "cancelled", "cancelled", "Task was cancelled.");
    if (opts.user !== true) {
      if (this.steps >= this.limits.maxSteps) this.fail(k, "blocked", "step_limit", `Workflow step limit (${this.limits.maxSteps}) reached; start a new task.`);
      this.steps++;
    }
    const invalid = validateAction(action);
    if (invalid) this.fail(k, "blocked", invalid, `Action rejected: ${invalid}.`);

    // A fresh timeout per phase: the time the user takes to approve never counts against it.
    const phase = () => AbortSignal.any([this.controller.signal, AbortSignal.timeout(this.limits.opTimeoutMs), ...(opts.signal ? [opts.signal] : [])]);
    let signal = phase();
    this.status = "running";
    this.error = null;
    this.currentStep = k;
    this.onChange();

    // The window this action (and its approval) is bound to.
    const bound = k === "list_windows" ? null : this.target;
    let element: UiElement | undefined;
    if (k !== "list_windows") {
      if (!bound) this.fail(k, "blocked", "no_target", "No target window is selected.");
      if ("windowId" in action && action.windowId !== bound.id) this.fail(k, "blocked", "target_mismatch", "The action is not for the authorised target window.");
      if (k === "click" || k === "type") {
        element = this.elements.get(action.elementId);
        if (!element) this.fail(k, "blocked", "unknown_element", "Unknown element: inspect the window first and use an id from that list.");
      }
      await this.checkLive(k, action, bound, element, signal);
      this.currentStep = element ? `${k} — ${element.name || element.role}` : k;
    }

    this.status = "awaiting_approval";
    this.onChange();
    const askedAt = Date.now();
    const decision = await opts.approve(action, bound ?? undefined, element);
    this.ensureLive(k);
    if (opts.signal?.aborted) this.fail(k, "cancelled", "cancelled", "Task was cancelled.");
    if (decision !== true) {
      this.record(k, "rejected", decision);
      this.status = "idle";
      this.currentStep = null;
      this.onChange();
      throw new ComputerError("rejected", decision);
    }
    // An approval is for this action on this window, now: not for a window selected meanwhile,
    // not after the screen it described may have changed.
    // Refused like a rejection: nothing ran, the session (and the user's target) stays usable.
    if (bound && this.target !== bound) this.refuse(k, "target_changed", "The target window changed while waiting for approval; the action was not run.");
    if (this.limits.approvalTtlMs && Date.now() - askedAt > this.limits.approvalTtlMs) {
      this.refuse(k, "approval_expired", "The approval came too late; the action was not run. Inspect the window again.");
    }
    signal = phase();
    if (bound) await this.checkLive(k, action, bound, element, signal);
    this.record(k, "approved", undefined, Date.now() - askedAt);
    this.status = "running";
    this.onChange();

    const actAt = Date.now();
    let result: unknown;
    try {
      result = await this.guard(k, () => this.perform(action, bound, element, signal), signal);
    } finally {
      if (INJECTS.has(k)) this.lastInputAt = Date.now();
    }
    // Applied only here, after guard() dropped a result that arrived after Stop, and only
    // while the window is still the target (the user may have selected another meanwhile).
    if (this.target === bound && k === "capture_screen") this.lastShot = result as Capture;
    if (this.target === bound && k === "inspect_ui") this.elements = new Map((result as UiElement[]).map((e) => [e.id, e]));
    this.record(k, "executed", undefined, Date.now() - actAt);

    if (CONSEQUENTIAL.has(k) && bound) {
      const verifyAt = Date.now();
      const target = bound;
      await this.guard(k, () => this.adapter.check(target, signal), signal);
      if (this.adapter.captureAvailable()) {
        // Evidence is best effort: a failed capture keeps the last one and does not fail the action.
        const shot = await this.adapter.capture(target, signal).catch(() => null);
        this.ensureLive(k);
        if (shot && this.target === bound) this.lastShot = shot;
      }
      this.record(k, "verified", "window_present", Date.now() - verifyAt);
    }
    this.status = "idle";
    this.currentStep = null;
    this.onChange();
    return result;
  }

  /** Identity and protected check against the live window, not a remembered title. */
  private async checkLive(k: ComputerAction["kind"], action: ComputerAction, target: WindowInfo, element: UiElement | undefined, signal: AbortSignal): Promise<void> {
    const live = await this.guard(k, () => this.adapter.check(target, signal), signal);
    target.title = live.title || target.title;
    target.isActive = live.isActive;
    const hit = checkProtected(action, target, element);
    if (hit) this.fail(k, "blocked", `protected:${hit}`, `Protected interface (${hit}): the user must handle this step directly.`);
  }

  /** Runs one adapter call; maps Stop, timeout and broken window identity to clear outcomes. */
  private async guard<T>(k: ComputerAction["kind"], fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
    let value: T;
    try {
      value = await fn();
    } catch (e) {
      if (this.isStopped) this.fail(k, "cancelled", "cancelled", "Computer session stopped.");
      if (signal.aborted && signal.reason instanceof DOMException && signal.reason.name === "TimeoutError") {
        this.fail(k, "failed", "timeout", `The desktop did not respond within ${this.limits.opTimeoutMs / 1000} s.`);
      }
      if (signal.aborted) this.fail(k, "cancelled", "cancelled", "Task was cancelled.");
      const msg = e instanceof Error ? e.message : String(e);
      if (/element_changed/.test(msg)) {
        this.elements.clear(); // ids from the old inspection can no longer be trusted
        this.fail(k, "blocked", "element_changed", "The element changed since the window was inspected; nothing was done. Inspect the window again.");
      }
      if (SELECTION_BREAKERS.test(msg)) {
        this.target = null; // the workflow's assumption broke: the user must select again
        this.elements.clear();
        this.fail(k, "failed", msg.includes("identity") ? "identity_changed" : "window_gone", "The target window closed or was replaced; the workflow stopped.");
      }
      this.fail(k, "failed", "action_failed", msg);
    }
    // A result that arrives after Stop must not change a cancelled session.
    if (this.isStopped) this.fail(k, "cancelled", "cancelled", "Computer session stopped.");
    return value;
  }

  private async perform(action: ComputerAction, bound: WindowInfo | null, element: UiElement | undefined, signal: AbortSignal): Promise<unknown> {
    const t = bound!;
    switch (action.kind) {
      case "list_windows": return this.adapter.listWindows(signal);
      case "inspect_window": return t;
      case "capture_screen": return this.adapter.capture(t, signal);
      case "inspect_ui": return this.adapter.inspectUi(t, signal);
      case "focus": return this.adapter.focus(t, signal);
      case "wait": return this.wait(t, action.ms, signal);
      case "click": return this.adapter.click(t, action.elementId, signal, element);
      case "type": return this.adapter.type(t, action.elementId, action.text, signal, element);
      case "keyboard_shortcut": return this.adapter.shortcut(t, action.keys, signal);
      case "scroll": return this.adapter.scroll(t, action.deltaY, signal);
    }
  }

  /** Waits, then confirms the window is still there (a UI state check after an action). */
  private async wait(t: WindowInfo, ms: number, signal: AbortSignal): Promise<{ title: string; isActive: boolean }> {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("cancelled")); }, { once: true });
    });
    return this.adapter.check(t, signal);
  }
}
