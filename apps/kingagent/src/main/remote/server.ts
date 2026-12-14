/**
 * Remote server: lets a paired phone or browser use the desktop KingAgent over a WebSocket.
 * Off by default; listens on 127.0.0.1 unless the user chose LAN or Tailscale.
 *
 * Protocol (JSON text frames):
 *   device → { type: "hello", token }                       → { type: "ready", device }
 *   device → { type: "pair", pairToken, deviceName }        → { type: "pairPending", code }
 *                                                           → { type: "paired", token, device } | { type: "pairRejected" }
 *   device → { type: "call", id, method, params: [] }       → { type: "result", id, result } | { type: "error", id, error }
 *   desktop → { type: "event", channel, data: [] }
 * The first frame must be hello or pair (within 10 s). Tokens never travel in URLs or cookies.
 * See docs/REMOTE_CONTROL_PLAN.md.
 */
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import type { AddressInfo, Socket } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { DEFAULT_SCOPES, type DeviceStore, type RemoteDevice } from "./devices";
import type { Pairing } from "./pairing";
import { checkCall, REMOTE_EVENTS } from "./rpc";

export const MAX_FRAME_BYTES = 20 * 1024 * 1024;
const HELLO_TIMEOUT_MS = 10_000;
const AUTH_FAILURES_PER_MINUTE = 5;
const CALLS_PER_10S = 60;

export interface AuditEntry {
  at: string;
  deviceId: string | null;
  deviceName: string | null;
  from: string;
  action: string;
  ok: boolean;
  detail?: string;
}

export interface RemoteServerOptions {
  /** Address to listen on: 127.0.0.1 by default; a LAN or tailnet address when the user chose it. */
  host: string;
  /** 0 picks a free port (tests). */
  port: number;
  /** Extra names browsers may use for this server (tailnet name, LAN address), with port when not 443. */
  extraHosts?: string[];
  /** Addresses of this computer that browsers may use (the home-network route); the bound port is added. */
  hostIps?: string[];
  /** Serve HTTPS with this certificate (the home-network route); plain HTTP otherwise. */
  tls?: { cert: string; key: string };
  /** Which peer addresses may connect at all (the home-network route: private addresses only). */
  acceptFrom?: (address: string) => boolean;
  devices: DeviceStore;
  pairing: Pairing;
  /** The IPC handlers, by channel (registerIpc returns them). Only REMOTE_METHODS are reachable. */
  handlers: ReadonlyMap<string, (...args: unknown[]) => unknown>;
  /** Whether a session id belongs to the project open on the desktop. */
  inProject: (sessionId: string) => boolean;
  audit: (e: AuditEntry) => void;
  /** Built renderer folder holding remote.html and its assets (served to the phone). */
  staticDir?: string;
  /** A device connected, said hello or left (the desktop shows who is connected). */
  onClientsChanged?: () => void;
  now?: () => number;
}

interface Client {
  ws: WebSocket;
  from: string;
  device: RemoteDevice | null;
  calls: number[];
}

const send = (ws: WebSocket, msg: unknown) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
};

export class RemoteServer {
  private http: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private readonly clients = new Set<Client>();
  private readonly failures = new Map<string, number[]>();
  private readonly now: () => number;
  private boundPort = 0;

  constructor(private readonly o: RemoteServerOptions) {
    this.now = o.now ?? Date.now;
  }

  get port(): number {
    return this.boundPort;
  }

  connectedDevices(): RemoteDevice[] {
    return [...this.clients].flatMap((c) => (c.device ? [c.device] : []));
  }

  async start(): Promise<number> {
    const onRequest = (req: http.IncomingMessage, res: http.ServerResponse) => this.onHttp(req, res);
    const server: http.Server = this.o.tls ? https.createServer({ cert: this.o.tls.cert, key: this.o.tls.key, minVersion: "TLSv1.2" }, onRequest) : http.createServer(onRequest);
    const accept = this.o.acceptFrom;
    if (accept) {
      // Before TLS or HTTP: a peer outside the allowed networks gets nothing at all.
      server.on("connection", (sock: Socket) => {
        if (!sock.remoteAddress || !accept(sock.remoteAddress)) sock.destroy();
      });
    }
    const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false });
    server.on("upgrade", (req, socket, head) => {
      if (req.url !== "/ws" || !this.hostAllowed(req.headers.host) || !this.originAllowed(req.headers.origin)) {
        socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws, req.socket.remoteAddress ?? "?"));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.o.port, this.o.host, () => resolve());
    });
    this.http = server;
    this.wss = wss;
    this.boundPort = (server.address() as AddressInfo).port;
    return this.boundPort;
  }

  async stop(): Promise<void> {
    for (const c of this.clients) c.ws.close(1001, "KingAgent remote access was turned off");
    this.clients.clear();
    this.wss?.close();
    await new Promise<void>((r) => (this.http ? this.http.close(() => r()) : r()));
    this.http?.closeAllConnections?.();
    this.http = null;
    this.wss = null;
  }

  /** Desktop events (same channel names as IPC). Sent only to devices whose scopes allow them. */
  broadcast(channel: string, ...data: unknown[]): void {
    const scope = Object.hasOwn(REMOTE_EVENTS, channel) ? REMOTE_EVENTS[channel] : undefined;
    if (!scope) return;
    for (const c of this.clients) if (c.device?.scopes.includes(scope)) send(c.ws, { type: "event", channel, data });
  }

  /** A revoked device is cut off at once; changed scopes apply to the open connection. */
  refreshDevice(id: string): void {
    const d = this.o.devices.get(id);
    for (const c of this.clients) {
      if (c.device?.id !== id) continue;
      if (!d) c.ws.close(4001, "This device was removed");
      else c.device = d;
    }
  }

  disconnectAll(): void {
    for (const c of this.clients) c.ws.close(4001, "Disconnected from the desktop");
  }

  /* ---------- HTTP ---------- */

  private onHttp(req: http.IncomingMessage, res: http.ServerResponse): void {
    const headers = {
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    };
    if (!this.hostAllowed(req.headers.host)) {
      res.writeHead(421, headers).end("Misdirected request");
      return;
    }
    if (req.method === "GET" && req.url === "/healthz") {
      res.writeHead(200, headers).end("ok");
      return;
    }
    if (req.method === "GET" && this.o.staticDir) {
      const file = staticFile(this.o.staticDir, req.url ?? "/");
      if (file === "redirect") {
        res.writeHead(302, { ...headers, location: "/remote.html" }).end();
        return;
      }
      if (file) {
        res.writeHead(200, {
          ...headers,
          "content-type": file.type,
          "content-security-policy":
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' ws: wss:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
          "x-frame-options": "DENY",
          "cache-control": file.path.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache",
        });
        fs.createReadStream(file.path).pipe(res);
        return;
      }
    }
    res.writeHead(404, headers).end("Not found");
  }

  /** DNS rebinding: only the names this server was set up with. */
  private hostAllowed(host: string | undefined): boolean {
    if (!host) return false;
    const h = host.toLowerCase();
    const p = this.boundPort;
    const allowed = [`127.0.0.1:${p}`, `localhost:${p}`, `[::1]:${p}`, ...(!["127.0.0.1", "0.0.0.0", "::"].includes(this.o.host) ? [`${this.o.host}:${p}`] : []), ...(this.o.extraHosts ?? []).map((x) => x.toLowerCase()), ...(this.o.hostIps ?? []).map((ip) => (ip.includes(":") ? `[${ip}]:${p}` : `${ip}:${p}`))];
    return allowed.includes(h);
  }

  /** A web page on another site must not be able to talk to this server through the browser. */
  private originAllowed(origin: string | undefined): boolean {
    if (origin === undefined) return true; // not a browser (native client, tests)
    try {
      const u = new URL(origin);
      return (u.protocol === "https:" || u.protocol === "http:") && this.hostAllowed(u.port ? `${u.hostname}:${u.port}` : u.hostname);
    } catch {
      return false;
    }
  }

  /* ---------- WebSocket ---------- */

  private onConnection(ws: WebSocket, from: string): void {
    if (this.tooManyFailures(from)) {
      ws.close(4029, "Too many attempts; wait a minute");
      return;
    }
    const client: Client = { ws, from, device: null, calls: [] };
    this.clients.add(client);
    let pairing = false;
    const helloTimer = setTimeout(() => {
      if (!client.device && !pairing) ws.close(4008, "No hello");
    }, HELLO_TIMEOUT_MS);
    ws.on("close", () => {
      clearTimeout(helloTimer);
      this.clients.delete(client);
      if (client.device) this.o.onClientsChanged?.();
    });
    ws.on("message", (raw, isBinary) => {
      let msg: Record<string, unknown>;
      try {
        if (isBinary) throw new Error("binary");
        msg = JSON.parse(String(raw)) as Record<string, unknown>;
        if (!msg || typeof msg !== "object") throw new Error("shape");
      } catch {
        ws.close(4000, "Bad message");
        return;
      }
      if (!client.device) {
        if (pairing) return; // waiting for the desktop's decision
        if (msg.type === "hello") {
          const device = this.o.devices.authenticate(msg.token);
          if (!device) {
            this.fail(from);
            this.audit(null, from, "hello", false);
            ws.close(4001, "Unknown or expired device");
            return;
          }
          client.device = device;
          clearTimeout(helloTimer);
          this.audit(device, from, "hello", true);
          send(ws, { type: "ready", device });
          this.o.onClientsChanged?.();
          return;
        }
        if (msg.type === "pair") {
          const name = typeof msg.deviceName === "string" ? msg.deviceName : "Device";
          const redeemed = this.o.pairing.redeem(msg.pairToken, name, from);
          if (!redeemed) {
            this.fail(from);
            this.audit(null, from, "pair", false, "invalid or expired link");
            ws.close(4001, "This pairing link is invalid or expired");
            return;
          }
          pairing = true;
          clearTimeout(helloTimer);
          send(ws, { type: "pairPending", code: redeemed.request.code });
          void redeemed.decision.then((ok) => {
            if (ws.readyState !== ws.OPEN) return;
            if (!ok) {
              this.audit(null, from, "pair", false, `denied: ${redeemed.request.deviceName}`);
              send(ws, { type: "pairRejected" });
              ws.close(4003, "Pairing was not allowed");
              return;
            }
            const { device, token } = this.o.devices.create(redeemed.request.deviceName, DEFAULT_SCOPES);
            client.device = device;
            pairing = false;
            this.audit(device, from, "pair", true);
            send(ws, { type: "paired", token, device });
            this.o.onClientsChanged?.();
          });
          return;
        }
        ws.close(4001, "Say hello first");
        return;
      }
      if (msg.type === "call") void this.onCall(client, msg);
      else ws.close(4000, "Unknown message type");
    });
  }

  private async onCall(c: Client, msg: Record<string, unknown>): Promise<void> {
    const id = typeof msg.id === "string" || typeof msg.id === "number" ? msg.id : null;
    const method = typeof msg.method === "string" ? msg.method : "";
    const params = Array.isArray(msg.params) ? msg.params : [];
    const t = this.now();
    c.calls = c.calls.filter((x) => t - x < 10_000);
    if (c.calls.length >= CALLS_PER_10S) {
      send(c.ws, { type: "error", id, error: { code: "rate_limited", message: "Too many requests; slow down." } });
      return;
    }
    c.calls.push(t);
    // The device may have been revoked or changed since it said hello.
    const device = this.o.devices.get(c.device!.id);
    if (!device) {
      c.ws.close(4001, "This device was removed");
      return;
    }
    c.device = device;
    const denied = checkCall(method, params, device.scopes, this.o.inProject);
    if (denied) {
      this.audit(device, c.from, method, false, denied.code);
      send(c.ws, { type: "error", id, error: denied });
      return;
    }
    const fn = this.o.handlers.get(method);
    if (!fn) {
      send(c.ws, { type: "error", id, error: { code: "unknown_method", message: `Unknown method ${method}.` } });
      return;
    }
    try {
      const result = await fn(...params);
      this.audit(device, c.from, method, true);
      send(c.ws, { type: "result", id, result: result ?? null });
    } catch (e) {
      this.audit(device, c.from, method, false, (e as Error).message);
      send(c.ws, { type: "error", id, error: { code: "failed", message: (e as Error).message || String(e) } });
    }
  }

  private fail(from: string): void {
    const t = this.now();
    const list = (this.failures.get(from) ?? []).filter((x) => t - x < 60_000);
    list.push(t);
    this.failures.set(from, list);
  }

  private tooManyFailures(from: string): boolean {
    const t = this.now();
    const list = (this.failures.get(from) ?? []).filter((x) => t - x < 60_000);
    this.failures.set(from, list);
    return list.length >= AUTH_FAILURES_PER_MINUTE;
  }

  private audit(device: RemoteDevice | null, from: string, action: string, ok: boolean, detail?: string): void {
    this.o.audit({ at: new Date(this.now()).toISOString(), deviceId: device?.id ?? null, deviceName: device?.name ?? null, from, action, ok, ...(detail ? { detail: detail.slice(0, 300) } : {}) });
  }
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};

/**
 * The file to serve for a URL: only the phone page, its manifest and icons, and built assets.
 * Nothing outside `dir`, no dot files, no directory listings, no other pages.
 */
export function staticFile(dir: string, url: string): { path: string; type: string } | "redirect" | null {
  let p: string;
  try {
    p = decodeURIComponent(new URL(url, "http://x").pathname);
  } catch {
    return null;
  }
  if (p === "/") return "redirect";
  const allowed = p === "/remote.html" || p === "/remote.webmanifest" || /^\/remote-icon-\d+\.png$/.test(p) || /^\/assets\/[\w.-]+\.(js|css|woff2|png|svg)$/.test(p);
  if (!allowed) return null;
  const root = path.resolve(dir);
  const full = path.resolve(root, `.${p}`);
  if (!full.startsWith(root + path.sep)) return null;
  const type = TYPES[path.extname(full).toLowerCase()];
  try {
    if (!type || !fs.statSync(full).isFile()) return null;
  } catch {
    return null;
  }
  return { path: full, type };
}
