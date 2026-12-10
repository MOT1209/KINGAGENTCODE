/**
 * Starts, stops and restarts the remote server from the settings, and gives the desktop UI
 * pairing, the device list and the server's state. See docs/REMOTE_CONTROL_PLAN.md.
 *
 * Routes:
 *  - local:     listens on 127.0.0.1 (this computer only; for trying it out).
 *  - tailscale: listens on 127.0.0.1; `tailscale serve` publishes it on the tailnet with HTTPS.
 *               The tailnet name (machine.tailnet.ts.net) goes into hostNames.
 *  - lan:       not available yet (needs a certificate for the home network; phase R1c).
 */
import fs from "node:fs";
import path from "node:path";
import type { RemoteSettings, RemoteStatus } from "../../shared/types";
import { DeviceStore, REMOTE_SCOPES, type RemoteScope } from "./devices";
import { Pairing } from "./pairing";
import { RemoteServer, type AuditEntry } from "./server";

export type { RemoteStatus };

export interface RemoteControllerDeps {
  userData: string;
  logsDir: string;
  /** To the desktop window: remote:changed, remote:pairRequest. */
  notify: (channel: string, ...args: unknown[]) => void;
  /** Session id → its project folder (null when unknown). */
  sessionProject: (id: string) => string | null;
  /** Built renderer folder with remote.html (the phone page). */
  staticDir?: string;
}

export class RemoteController {
  readonly devices: DeviceStore;
  readonly pairing: Pairing;
  private server: RemoteServer | null = null;
  private settings: RemoteSettings | null = null;
  private error: string | null = null;
  private handlers: ReadonlyMap<string, (...args: unknown[]) => unknown> = new Map();
  private currentRoot: () => string | null = () => null;
  private applying: Promise<void> = Promise.resolve();

  constructor(private readonly d: RemoteControllerDeps) {
    this.devices = new DeviceStore(path.join(d.userData, "remote-devices.json"));
    this.pairing = new Pairing(
      (req) => {
        d.notify("remote:pairRequest", req);
        this.changed();
      },
      () => this.changed(),
    );
  }

  /** The IPC handlers (registerIpc returns them) and the open project. */
  attach(handlers: ReadonlyMap<string, (...args: unknown[]) => unknown>, currentRoot: () => string | null): void {
    this.handlers = handlers;
    this.currentRoot = currentRoot;
  }

  /** Applies saved settings: starts, stops or restarts the server (calls are serialized). */
  apply(s: RemoteSettings): Promise<void> {
    this.applying = this.applying.then(() => this.applyNow(s)).catch(() => {});
    return this.applying;
  }

  private async applyNow(s: RemoteSettings): Promise<void> {
    const prev = this.settings;
    this.settings = { ...s, hostNames: [...s.hostNames] };
    const same = prev && prev.enabled === s.enabled && prev.route === s.route && prev.port === s.port && prev.hostNames.join() === s.hostNames.join();
    if (same && (this.server || !s.enabled)) return;
    await this.stopServer();
    this.error = null;
    if (!s.enabled) {
      this.pairing.cancelAll();
      this.changed();
      return;
    }
    if (s.route === "lan") {
      this.error = "The home-network route is not available yet. Use Tailscale, or this computer only.";
      this.changed();
      return;
    }
    const server = new RemoteServer({
      host: "127.0.0.1",
      port: s.port,
      extraHosts: s.route === "tailscale" ? s.hostNames : [],
      devices: this.devices,
      pairing: this.pairing,
      handlers: this.handlers,
      inProject: (id) => {
        const root = this.currentRoot();
        const p = this.d.sessionProject(id);
        return !!root && !!p && path.resolve(p) === path.resolve(root);
      },
      audit: (e) => this.audit(e),
      onClientsChanged: () => this.changed(),
      staticDir: this.d.staticDir,
    });
    try {
      await server.start();
      this.server = server;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      this.error = code === "EADDRINUSE" ? `Port ${s.port} is already in use; choose another port.` : (e as Error).message;
    }
    this.changed();
  }

  private async stopServer(): Promise<void> {
    const s = this.server;
    this.server = null;
    if (s) await s.stop();
  }

  async dispose(): Promise<void> {
    this.pairing.cancelAll();
    await this.stopServer();
  }

  /** Events from the desktop (same channels as IPC); the server filters them per device. */
  broadcast(channel: string, ...data: unknown[]): void {
    this.server?.broadcast(channel, ...data);
  }

  status(): RemoteStatus {
    const s = this.settings;
    const connected = new Set(this.server?.connectedDevices().map((d) => d.id) ?? []);
    const port = this.server?.port ?? s?.port ?? 0;
    const urls = !this.server || !s ? [] : s.route === "tailscale" ? s.hostNames.map((h) => `https://${h}`) : [`http://127.0.0.1:${port}`];
    return {
      enabled: !!s?.enabled,
      running: !!this.server,
      route: s?.route ?? "local",
      port,
      urls,
      error: this.error,
      devices: this.devices.list().map((d) => ({ ...d, connected: connected.has(d.id) })),
      pending: this.pairing.pending(),
      serveCommand: s?.route === "tailscale" ? `tailscale serve --bg http://127.0.0.1:${port}` : null,
    };
  }

  /** A one-time pairing link for the QR code (5 minutes, one use). */
  startPairing(): { link: string; expiresAt: string } {
    const base = this.status().urls[0];
    if (!base) throw new Error("Turn remote access on first.");
    const { token, expiresAt } = this.pairing.start();
    return { link: `${base}/#pair=${token}`, expiresAt };
  }

  decidePairing(id: string, approved: boolean): boolean {
    return this.pairing.decide(id, approved);
  }

  setScopes(id: string, scopes: string[]): boolean {
    const ok = this.devices.setScopes(
      id,
      REMOTE_SCOPES.filter((s) => scopes.includes(s)) as RemoteScope[],
    );
    this.server?.refreshDevice(id);
    this.changed();
    return ok;
  }

  revoke(id: string): boolean {
    const ok = this.devices.revoke(id);
    this.server?.refreshDevice(id);
    this.changed();
    return ok;
  }

  disconnectAll(): void {
    this.server?.disconnectAll();
    this.changed();
  }

  private changed(): void {
    this.d.notify("remote:changed");
  }

  private audit(e: AuditEntry): void {
    try {
      fs.mkdirSync(this.d.logsDir, { recursive: true });
      fs.appendFileSync(path.join(this.d.logsDir, "remote-audit.jsonl"), `${JSON.stringify(e)}\n`, { mode: 0o600 });
    } catch {
      /* logging must never break a call */
    }
  }
}
