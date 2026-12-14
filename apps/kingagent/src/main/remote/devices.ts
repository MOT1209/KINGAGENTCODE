/**
 * Paired remote devices (phone, another computer). Each has a random device token; only its
 * SHA-256 hash is stored. Devices unused for 30 days expire. See docs/REMOTE_CONTROL_PLAN.md.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const REMOTE_SCOPES = ["sessions:read", "chat:send", "approvals:respond", "mode:auto"] as const;
export type RemoteScope = (typeof REMOTE_SCOPES)[number];
/** A new device can read and chat; approvals and wider modes are turned on per device. */
export const DEFAULT_SCOPES: RemoteScope[] = ["sessions:read", "chat:send"];
export const DEVICE_IDLE_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000;
const LAST_SEEN_SAVE_MS = 5 * 60 * 1000;

export interface RemoteDevice {
  id: string;
  name: string;
  scopes: RemoteScope[];
  createdAt: string;
  lastSeenAt: string;
}

interface StoredDevice extends RemoteDevice {
  tokenHash: string;
}

export const hashToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");

const cleanScopes = (s: unknown): RemoteScope[] =>
  Array.isArray(s) ? REMOTE_SCOPES.filter((x) => s.includes(x)) : [...DEFAULT_SCOPES];

export class DeviceStore {
  private devices: StoredDevice[] = [];
  private lastSaved = 0;

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { devices?: unknown };
      if (Array.isArray(raw.devices)) {
        this.devices = raw.devices.flatMap((d: Partial<StoredDevice>) =>
          typeof d?.id === "string" && typeof d.tokenHash === "string" && /^[0-9a-f]{64}$/.test(d.tokenHash)
            ? [
                {
                  id: d.id,
                  name: String(d.name ?? "Device").slice(0, 80),
                  scopes: cleanScopes(d.scopes),
                  createdAt: String(d.createdAt ?? new Date(this.now()).toISOString()),
                  lastSeenAt: String(d.lastSeenAt ?? new Date(this.now()).toISOString()),
                  tokenHash: d.tokenHash,
                },
              ]
            : [],
        );
      }
    } catch {
      /* no file yet, or unreadable: no devices */
    }
    this.dropExpired();
  }

  list(): RemoteDevice[] {
    this.dropExpired();
    return this.devices.map(({ tokenHash: _hash, ...d }) => ({ ...d, scopes: [...d.scopes] }));
  }

  /** Adds a device and returns its token (shown to the device once, never stored). */
  create(name: string, scopes: RemoteScope[] = DEFAULT_SCOPES): { device: RemoteDevice; token: string } {
    const token = newToken();
    const at = new Date(this.now()).toISOString();
    const d: StoredDevice = { id: randomUUID(), name: name.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 80) || "Device", scopes: cleanScopes(scopes), createdAt: at, lastSeenAt: at, tokenHash: hashToken(token) };
    this.devices.push(d);
    this.save(true);
    const { tokenHash: _hash, ...device } = d;
    return { device, token };
  }

  /** The device for a token, or null (unknown, revoked or expired). Marks it as seen. */
  authenticate(token: unknown): RemoteDevice | null {
    if (typeof token !== "string" || token.length < 20 || token.length > 200) return null;
    this.dropExpired();
    const h = Buffer.from(hashToken(token), "hex");
    const d = this.devices.find((x) => timingSafeEqual(Buffer.from(x.tokenHash, "hex"), h));
    if (!d) return null;
    d.lastSeenAt = new Date(this.now()).toISOString();
    this.save(false);
    const { tokenHash: _hash, ...device } = d;
    return { ...device, scopes: [...device.scopes] };
  }

  get(id: string): RemoteDevice | null {
    return this.list().find((d) => d.id === id) ?? null;
  }

  setScopes(id: string, scopes: RemoteScope[]): boolean {
    const d = this.devices.find((x) => x.id === id);
    if (!d) return false;
    d.scopes = cleanScopes(scopes);
    this.save(true);
    return true;
  }

  revoke(id: string): boolean {
    const before = this.devices.length;
    this.devices = this.devices.filter((d) => d.id !== id);
    if (this.devices.length !== before) this.save(true);
    return this.devices.length !== before;
  }

  revokeAll(): void {
    this.devices = [];
    this.save(true);
  }

  private dropExpired(): void {
    const limit = this.now() - DEVICE_IDLE_EXPIRY_MS;
    const kept = this.devices.filter((d) => Date.parse(d.lastSeenAt) >= limit);
    if (kept.length !== this.devices.length) {
      this.devices = kept;
      this.save(true);
    }
  }

  /** Writes atomically, owner-only. "Last seen" alone is saved at most every few minutes. */
  private save(force: boolean): void {
    if (!force && this.now() - this.lastSaved < LAST_SEEN_SAVE_MS) return;
    this.lastSaved = this.now();
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ devices: this.devices }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
