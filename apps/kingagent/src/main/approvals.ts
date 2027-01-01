import { randomUUID } from "node:crypto";
import type { ApprovalRequest, ApprovalResponse } from "../shared/types";

interface Pending {
  req: ApprovalRequest;
  resolve: (res: ApprovalResponse) => void;
  cleanup: () => void;
  /** Saves the command as always allowed; present only where that is offered. */
  remember?: () => void;
}

/**
 * Routes approval requests to the renderer and waits for the user's answer.
 * Nothing that needs approval proceeds until `respond` is called; aborting the
 * task resolves every waiting request as denied.
 */
export class ApprovalBroker {
  private readonly pending = new Map<string, Pending>();

  constructor(
    private readonly send: (req: ApprovalRequest) => void,
    /** Told when a request is settled, including by cancellation, so the UI can close its dialog. */
    private readonly onResolved: (id: string) => void = () => {},
  ) {}

  request(req: Omit<ApprovalRequest, "id">, signal?: AbortSignal, remember?: () => void): Promise<ApprovalResponse> {
    const id = randomUUID();
    if (signal?.aborted) return Promise.resolve({ id, approved: false, feedback: "Task was cancelled." });
    return new Promise((resolve) => {
      const onAbort = () => this.respond({ id, approved: false, feedback: "Task was cancelled." });
      signal?.addEventListener("abort", onAbort, { once: true });
      const full: ApprovalRequest = { ...req, id, ...(remember ? { canAlwaysAllow: true } : {}) };
      this.pending.set(id, {
        req: full,
        resolve,
        remember,
        cleanup: () => signal?.removeEventListener("abort", onAbort),
      });
      this.send(full);
    });
  }

  respond(res: ApprovalResponse): boolean {
    const entry = this.pending.get(res.id);
    if (!entry) return false;
    this.pending.delete(res.id);
    entry.cleanup();
    entry.resolve({ id: res.id, approved: res.approved === true, feedback: res.feedback });
    this.onResolved(res.id);
    return true;
  }

  /** Approves and remembers. False when the request is gone or does not offer it. */
  respondAlways(id: string): boolean {
    const remember = this.pending.get(id)?.remember;
    if (!remember) return false;
    remember();
    return this.respond({ id, approved: true });
  }

  pendingIds(): string[] {
    return [...this.pending.keys()];
  }

  /** Requests still waiting for the user, oldest first (e.g. after the renderer reloads). */
  pendingRequests(): ApprovalRequest[] {
    return [...this.pending.values()].map((p) => p.req);
  }
}
