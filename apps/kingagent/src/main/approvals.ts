import { randomUUID } from "node:crypto";
import type { ApprovalRequest, ApprovalResponse } from "../shared/types";

interface Pending {
  resolve: (res: ApprovalResponse) => void;
  cleanup: () => void;
}

/**
 * Routes approval requests to the renderer and waits for the user's answer.
 * Nothing that needs approval proceeds until `respond` is called; aborting the
 * task resolves every waiting request as denied.
 */
export class ApprovalBroker {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly send: (req: ApprovalRequest) => void) {}

  request(req: Omit<ApprovalRequest, "id">, signal?: AbortSignal): Promise<ApprovalResponse> {
    const id = randomUUID();
    if (signal?.aborted) return Promise.resolve({ id, approved: false, feedback: "Task was cancelled." });
    return new Promise((resolve) => {
      const onAbort = () => this.respond({ id, approved: false, feedback: "Task was cancelled." });
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        resolve,
        cleanup: () => signal?.removeEventListener("abort", onAbort),
      });
      this.send({ ...req, id });
    });
  }

  respond(res: ApprovalResponse): boolean {
    const entry = this.pending.get(res.id);
    if (!entry) return false;
    this.pending.delete(res.id);
    entry.cleanup();
    entry.resolve({ id: res.id, approved: res.approved === true, feedback: res.feedback });
    return true;
  }

  pendingIds(): string[] {
    return [...this.pending.keys()];
  }
}
