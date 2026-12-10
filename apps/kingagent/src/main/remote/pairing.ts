/**
 * Pairing a new device: the desktop makes a one-time link (5 minutes, one use); the device
 * redeems it and both show the same 4-digit code; nothing works until the desktop user
 * confirms. See docs/REMOTE_CONTROL_PLAN.md §6.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { hashToken } from "./devices";

export const PAIR_TOKEN_TTL_MS = 5 * 60 * 1000;
export const PAIR_DECISION_TTL_MS = 2 * 60 * 1000;

export interface PairRequest {
  id: string;
  deviceName: string;
  code: string;
  from: string;
  at: string;
}

interface Waiting extends PairRequest {
  resolve: (approved: boolean) => void;
  timer: NodeJS.Timeout;
}

export class Pairing {
  /** hash of one-time token → expiry */
  private readonly tokens = new Map<string, number>();
  private readonly waiting = new Map<string, Waiting>();

  constructor(
    /** Tells the desktop UI that a device asks to pair (it shows the code and Allow / Deny). */
    private readonly onRequest: (req: PairRequest) => void = () => {},
    private readonly onSettled: (id: string) => void = () => {},
    private readonly now: () => number = Date.now,
  ) {}

  /** A new one-time pairing token for the QR code / link. */
  start(): { token: string; expiresAt: string } {
    this.prune();
    const token = randomBytes(24).toString("base64url");
    const expires = this.now() + PAIR_TOKEN_TTL_MS;
    this.tokens.set(hashToken(token), expires);
    return { token, expiresAt: new Date(expires).toISOString() };
  }

  /**
   * Redeems a token (once). Resolves true when the desktop user allows the device, false when
   * they deny it, the request times out, or the token was unknown, used or expired.
   */
  redeem(token: unknown, deviceName: string, from: string): { request: PairRequest; decision: Promise<boolean> } | null {
    this.prune();
    if (typeof token !== "string" || token.length > 200) return null;
    const h = hashToken(token);
    const exp = this.tokens.get(h);
    if (exp === undefined || exp < this.now()) return null;
    this.tokens.delete(h); // one use, whatever happens next
    const request: PairRequest = {
      id: randomUUID(),
      deviceName: deviceName.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 80) || "Device",
      code: String(randomInt(0, 10_000)).padStart(4, "0"),
      from,
      at: new Date(this.now()).toISOString(),
    };
    const decision = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => this.decide(request.id, false), PAIR_DECISION_TTL_MS);
      this.waiting.set(request.id, { ...request, resolve, timer });
    });
    this.onRequest(request);
    return { request, decision };
  }

  /** The desktop user's answer. Returns false when there is no such request (already settled). */
  decide(id: string, approved: boolean): boolean {
    const w = this.waiting.get(id);
    if (!w) return false;
    this.waiting.delete(id);
    clearTimeout(w.timer);
    w.resolve(approved === true);
    this.onSettled(id);
    return true;
  }

  pending(): PairRequest[] {
    return [...this.waiting.values()].map(({ resolve: _r, timer: _t, ...req }) => req);
  }

  /** Turning remote off: every open link and request ends. */
  cancelAll(): void {
    this.tokens.clear();
    for (const id of [...this.waiting.keys()]) this.decide(id, false);
  }

  private prune(): void {
    const t = this.now();
    for (const [h, exp] of this.tokens) if (exp < t) this.tokens.delete(h);
  }
}
