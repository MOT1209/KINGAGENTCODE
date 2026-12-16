/** Computer service (Phase 5.1): the one place that owns the desktop.
 *
 * - Lock: one agent session controls the desktop at a time; another is refused until the
 *   owner's task ends (release), the user presses Stop, or the session fails.
 * - Global Stop: aborts the session (in-flight helper killed), refuses further actions and
 *   cancels the owning agent task.
 * - The Computer Workspace reads snapshots from here and performs the user's own actions
 *   (refresh, select target, capture) through the same session, so they are serialized
 *   with the agent's actions and pass the same protected-window checks. */
import type { ComputerSnapshot, VisionObservation, WindowInfo } from "../../shared/computer";
import { CapabilityRegistry } from "../core/capabilities";
import { defaultDesktopAdapter, type DesktopAdapter } from "./adapter";
import { registerPhase5Capabilities } from "./agents";
import { ComputerError, ComputerSession, DEFAULT_LIMITS, type SessionLimits } from "./session";

const allow = async () => true as const;

export class ComputerService {
  private session: ComputerSession;
  private owner: string | null = null;
  private windows: WindowInfo[] = [];
  private observation: VisionObservation | null = null;
  readonly capabilities = new CapabilityRegistry();

  constructor(
    readonly adapter: DesktopAdapter = defaultDesktopAdapter(),
    private readonly emit: (s: ComputerSnapshot) => void = () => {},
    /** Called on Global Stop with the owning agent session, to cancel its task. */
    private readonly onStop: (ownerSessionId: string) => void = () => {},
    private readonly limits: SessionLimits = DEFAULT_LIMITS,
  ) {
    registerPhase5Capabilities(this.capabilities, adapter);
    this.session = this.fresh();
  }

  private fresh(): ComputerSession {
    return new ComputerSession(this.adapter, () => this.changed(), this.limits);
  }
  private changed(): void {
    this.emit(this.snapshot());
  }

  get current(): ComputerSession { return this.session; }
  get ownerSessionId(): string | null { return this.owner; }

  /** The agent session `ownerId` wants the desktop. Throws when another session holds it. */
  acquire(ownerId: string): ComputerSession {
    if (this.owner && this.owner !== ownerId) {
      throw new ComputerError("busy", "Another task is already controlling the desktop. Wait for it to finish or stop it.");
    }
    if (this.owner === ownerId) {
      if (this.session.isStopped) throw new ComputerError("cancelled", "The user stopped computer control for this task.");
      return this.session;
    }
    // A new task starts clean after Stop or a failure; after a completed task it keeps the
    // window the user authorised, with a fresh step budget.
    if (this.session.isStopped || this.session.status === "failed") {
      this.session = this.fresh();
      this.observation = null;
    } else {
      this.session.beginTask();
    }
    this.owner = ownerId;
    this.changed();
    return this.session;
  }

  /** The owner's task ended (completed, failed or cancelled): free the desktop. */
  release(ownerId: string): void {
    if (this.owner !== ownerId) return;
    this.owner = null;
    this.session.finish();
  }

  /** Global Stop. */
  stop(): void {
    const owner = this.owner;
    this.session.stop();
    this.owner = null;
    this.changed();
    if (owner) this.onStop(owner);
  }

  /** After Stop: a clean session (no target) for the next task. */
  reset(): void {
    if (this.owner && !this.session.isStopped) throw new ComputerError("busy", "A task is controlling the desktop; stop it first.");
    this.owner = null;
    this.session = this.fresh();
    this.observation = null;
    this.changed();
  }

  setObservation(o: VisionObservation | null): void {
    this.observation = o;
    this.changed();
  }
  setWindows(w: WindowInfo[]): void {
    this.windows = w;
    this.changed();
  }

  /* ---------- the user's own actions from the Computer Workspace ---------- */

  async refreshWindows(): Promise<WindowInfo[]> {
    this.usable();
    this.setWindows(await this.session.run<WindowInfo[]>({ kind: "list_windows" }, { approve: allow, user: true }));
    return this.windows;
  }

  /** The user picks the window the agent may control (this is the authorisation). */
  selectTarget(id: string): WindowInfo {
    this.usable();
    const win = this.windows.find((w) => w.id === id);
    if (!win) throw new ComputerError("invalid_window", "Unknown window: refresh the list first.");
    this.session.setTarget({ ...win }, "user");
    this.changed();
    return win;
  }

  async captureTarget(): Promise<string | null> {
    this.usable();
    const t = this.session.target;
    if (!t) throw new ComputerError("no_target", "Select a window first.");
    await this.session.run({ kind: "capture_screen", windowId: t.id }, { approve: allow, user: true });
    return this.screenshotDataUrl();
  }

  screenshotDataUrl(): string | null {
    const s = this.session.lastShot;
    return s ? `data:image/png;base64,${s.pngBase64}` : null;
  }

  private usable(): void {
    if (this.session.isStopped) throw new ComputerError("cancelled", "Stopped: reset the session first.");
  }

  snapshot(): ComputerSnapshot {
    const s = this.session;
    const a = this.adapter;
    return {
      platform: a.platform,
      available: { inventory: a.inventoryAvailable(), capture: a.captureAvailable(), uiAutomation: a.uiAutomationAvailable(), input: a.inputAvailable() },
      status: s.status,
      ownerSessionId: this.owner,
      target: s.target ? { ...s.target } : null,
      windows: this.windows,
      history: s.history.slice(-50),
      screenshot: s.lastShot?.meta ?? null,
      observation: this.observation,
      currentStep: s.currentStep,
      error: s.error,
      steps: s.steps,
      maxSteps: this.limits.maxSteps,
    };
  }
}

let service: ComputerService | null = null;

/** The app-wide service; created on first use with the platform's adapter. */
export function getComputerService(): ComputerService {
  service ??= new ComputerService();
  return service;
}
/** Wiring (main/index.ts) and tests. */
export function setComputerService(s: ComputerService | null): void {
  service = s;
}
