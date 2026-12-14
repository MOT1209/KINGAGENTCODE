import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { DEFAULT_SCOPES, DEVICE_IDLE_EXPIRY_MS, DeviceStore, hashToken } from "../src/main/remote/devices";
import { PAIR_TOKEN_TTL_MS, Pairing } from "../src/main/remote/pairing";
import { checkCall, REMOTE_METHODS } from "../src/main/remote/rpc";
import crypto from "node:crypto";
import https from "node:https";
import { CERT_RENEW_BEFORE_MS, createCertificate, ensureCertificate, isPrivateAddress } from "../src/main/remote/cert";
import { RemoteController } from "../src/main/remote/controller";
import { RemoteServer, staticFile, type AuditEntry } from "../src/main/remote/server";
import { normalizeRemote } from "../src/main/settings";

const dirs: string[] = [];
const servers: RemoteServer[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ka-remote-"));
  dirs.push(d);
  return d;
};
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("device store", () => {
  it("keeps only a hash of the token and authenticates with it", () => {
    const file = path.join(tmp(), "devices.json");
    const store = new DeviceStore(file);
    const { device, token } = store.create("iPhone", DEFAULT_SCOPES);
    const saved = fs.readFileSync(file, "utf8");
    expect(saved).not.toContain(token);
    expect(saved).toContain(hashToken(token));
    expect(new DeviceStore(file).authenticate(token)?.id).toBe(device.id);
    expect(store.authenticate("x".repeat(43))).toBeNull();
    expect(store.authenticate(42)).toBeNull();
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it("expires devices unused for 30 days, revokes and changes scopes", () => {
    let t = Date.parse("2026-12-10T00:00:00Z");
    const file = path.join(tmp(), "devices.json");
    const store = new DeviceStore(file, () => t);
    const a = store.create("A");
    const b = store.create("B");
    expect(store.setScopes(a.device.id, ["sessions:read", "nonsense" as never])).toBe(true);
    expect(store.get(a.device.id)!.scopes).toEqual(["sessions:read"]);
    expect(store.revoke(b.device.id)).toBe(true);
    expect(store.authenticate(b.token)).toBeNull();
    t += DEVICE_IDLE_EXPIRY_MS + 1000;
    expect(store.authenticate(a.token)).toBeNull();
    expect(store.list()).toEqual([]);
  });
});

describe("pairing", () => {
  it("one use, five minutes, and only after the desktop allows it", async () => {
    let t = 1_000_000;
    const requests: string[] = [];
    const p = new Pairing((r) => requests.push(r.code), () => {}, () => t);
    const { token } = p.start();
    const r = p.redeem(token, "Phone", "1.2.3.4")!;
    expect(r.request.code).toMatch(/^\d{4}$/);
    expect(requests).toEqual([r.request.code]);
    expect(p.redeem(token, "Again", "1.2.3.4")).toBeNull(); // used
    expect(p.decide(r.request.id, true)).toBe(true);
    expect(await r.decision).toBe(true);
    expect(p.decide(r.request.id, false)).toBe(false); // already settled
    const late = p.start();
    t += PAIR_TOKEN_TTL_MS + 1;
    expect(p.redeem(late.token, "Phone", "x")).toBeNull();
    const c = p.start();
    const r2 = p.redeem(c.token, "Phone", "x")!;
    p.cancelAll();
    expect(await r2.decision).toBe(false);
  });
});

describe("remote allowlist", () => {
  const inProject = (id: string) => id === "s1";
  it("refuses unknown methods, missing scopes, other projects and wider modes", () => {
    expect(checkCall("settings:update", [], ["sessions:read", "chat:send", "approvals:respond", "mode:auto"], inProject)?.code).toBe("unknown_method");
    expect(checkCall("terminal:write", [], ["sessions:read", "chat:send"], inProject)?.code).toBe("unknown_method");
    expect(checkCall("__proto__", [], ["sessions:read"], inProject)?.code).toBe("unknown_method");
    expect(checkCall("sessions:send", ["s1", "hi"], ["sessions:read"], inProject)?.code).toBe("forbidden");
    expect(checkCall("sessions:send", ["s2", "hi"], ["chat:send"], inProject)?.code).toBe("not_in_project");
    expect(checkCall("sessions:send", ["s1", "hi"], ["chat:send"], inProject)).toBeNull();
    expect(checkCall("approval:respond", ["a", true], DEFAULT_SCOPES, inProject)?.code).toBe("forbidden");
    expect(checkCall("sessions:setMode", ["s1", "auto"], ["chat:send"], inProject)?.message).toMatch(/mode:auto/);
    expect(checkCall("sessions:setMode", ["s1", "plan"], ["chat:send"], inProject)).toBeNull();
    expect(checkCall("sessions:create", ["acceptEdits"], ["chat:send", "mode:auto"], inProject)).toBeNull();
  });

  it("exposes no settings, secrets, terminal, MCP, push or delete", () => {
    for (const m of Object.keys(REMOTE_METHODS)) expect(m).not.toMatch(/^(settings|secrets|terminal|mcp|providers|app|update):|push|delete|discard|commit/);
  });
});

describe("remote settings", () => {
  it("is off by default and cleans what is stored", () => {
    expect(normalizeRemote(undefined)).toEqual({ enabled: false, route: "local", port: 47821, hostNames: [] });
    expect(normalizeRemote({ enabled: "yes", route: "internet", port: 80, hostNames: ["Box.tail1234.ts.net", "evil host", 3] })).toEqual({
      enabled: false,
      route: "local",
      port: 47821,
      hostNames: ["box.tail1234.ts.net"],
    });
  });
});

/* ---------- the server over a real WebSocket ---------- */

interface Harness {
  server: RemoteServer;
  url: string;
  devices: DeviceStore;
  pairing: Pairing;
  audit: AuditEntry[];
  calls: Array<[string, unknown[]]>;
}

async function harness(extraHosts: string[] = []): Promise<Harness> {
  const devices = new DeviceStore(path.join(tmp(), "devices.json"));
  const pairing = new Pairing();
  const audit: AuditEntry[] = [];
  const calls: Array<[string, unknown[]]> = [];
  const handlers = new Map<string, (...a: unknown[]) => unknown>();
  for (const m of ["sessions:list", "sessions:send", "approval:respond", "settings:update"]) {
    handlers.set(m, (...args: unknown[]) => {
      calls.push([m, args]);
      if (m === "sessions:send" && args[1] === "boom") throw new Error("handler failed");
      return m === "sessions:list" ? [{ id: "s1" }] : null;
    });
  }
  const server = new RemoteServer({ host: "127.0.0.1", port: 0, extraHosts, devices, pairing, handlers, inProject: (id) => id === "s1", audit: (e) => audit.push(e) });
  const port = await server.start();
  servers.push(server);
  return { server, url: `ws://127.0.0.1:${port}/ws`, devices, pairing, audit, calls };
}

class Client {
  readonly msgs: Array<Record<string, unknown>> = [];
  closed: { code: number; reason: string } | null = null;
  private waiters: Array<() => void> = [];
  constructor(readonly ws: WebSocket) {
    ws.on("message", (d) => {
      this.msgs.push(JSON.parse(String(d)));
      this.waiters.splice(0).forEach((w) => w());
    });
    ws.on("close", (code, reason) => {
      this.closed = { code, reason: String(reason) };
      this.waiters.splice(0).forEach((w) => w());
    });
  }
  static async open(url: string, headers: Record<string, string> = {}): Promise<Client> {
    const ws = new WebSocket(url, { headers });
    const c = new Client(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    return c;
  }
  send(m: unknown) {
    this.ws.send(JSON.stringify(m));
  }
  async next(pred: (m: Record<string, unknown>) => boolean = () => true): Promise<Record<string, unknown>> {
    for (let i = 0; i < 100; i++) {
      const hit = this.msgs.find(pred);
      if (hit) {
        this.msgs.splice(this.msgs.indexOf(hit), 1);
        return hit;
      }
      if (this.closed) throw new Error(`closed ${this.closed.code} ${this.closed.reason}`);
      await new Promise<void>((r) => {
        this.waiters.push(r);
        setTimeout(r, 50);
      });
    }
    throw new Error("timeout");
  }
  async closedWith(): Promise<{ code: number; reason: string }> {
    for (let i = 0; i < 100 && !this.closed; i++) await new Promise((r) => setTimeout(r, 20));
    return this.closed!;
  }
  async call(id: number, method: string, ...params: unknown[]) {
    this.send({ type: "call", id, method, params });
    return this.next((m) => m.id === id);
  }
}

describe("remote server", () => {
  it("pairs a device only after the desktop allows it, then it can call allowed methods", async () => {
    const h = await harness();
    const { token } = h.pairing.start();
    const c = await Client.open(h.url);
    c.send({ type: "pair", pairToken: token, deviceName: "Pixel" });
    const pending = await c.next((m) => m.type === "pairPending");
    expect(pending.code).toMatch(/^\d{4}$/);
    expect(h.devices.list()).toHaveLength(0);
    h.pairing.decide(h.pairing.pending()[0]!.id, true);
    const paired = await c.next((m) => m.type === "paired");
    expect(typeof paired.token).toBe("string");
    expect((paired.device as { scopes: string[] }).scopes).toEqual(DEFAULT_SCOPES);
    expect(await c.call(1, "sessions:list")).toMatchObject({ type: "result", result: [{ id: "s1" }] });
    // Later: a new connection says hello with the device token.
    const c2 = await Client.open(h.url);
    c2.send({ type: "hello", token: paired.token });
    expect(await c2.next()).toMatchObject({ type: "ready" });
    expect(await c2.call(2, "sessions:send", "s1", "hi")).toMatchObject({ type: "result", result: null });
    expect(h.calls.at(-1)).toEqual(["sessions:send", ["s1", "hi"]]);
    expect(h.audit.some((a) => a.action === "pair" && a.ok)).toBe(true);
  });

  it("refuses a denied pairing and a reused link", async () => {
    const h = await harness();
    const { token } = h.pairing.start();
    const c = await Client.open(h.url);
    c.send({ type: "pair", pairToken: token, deviceName: "X" });
    await c.next((m) => m.type === "pairPending");
    h.pairing.decide(h.pairing.pending()[0]!.id, false);
    expect(await c.next((m) => m.type === "pairRejected")).toBeTruthy();
    expect((await c.closedWith()).code).toBe(4003);
    const again = await Client.open(h.url);
    again.send({ type: "pair", pairToken: token, deviceName: "X" });
    expect((await again.closedWith()).code).toBe(4001);
    expect(h.devices.list()).toHaveLength(0);
  });

  it("refuses calls before hello, unknown tokens, unlisted methods and missing scopes", async () => {
    const h = await harness();
    const early = await Client.open(h.url);
    early.send({ type: "call", id: 1, method: "sessions:list", params: [] });
    expect((await early.closedWith()).code).toBe(4001);
    const bad = await Client.open(h.url);
    bad.send({ type: "hello", token: "x".repeat(43) });
    expect((await bad.closedWith()).code).toBe(4001);
    const { token } = h.devices.create("Phone");
    const c = await Client.open(h.url);
    c.send({ type: "hello", token });
    await c.next();
    expect(await c.call(1, "settings:update", {})).toMatchObject({ type: "error", error: { code: "unknown_method" } });
    expect(await c.call(2, "approval:respond", "a1", true)).toMatchObject({ type: "error", error: { code: "forbidden" } });
    expect(await c.call(3, "sessions:send", "other-project", "hi")).toMatchObject({ type: "error", error: { code: "not_in_project" } });
    expect(await c.call(4, "sessions:send", "s1", "boom")).toMatchObject({ type: "error", error: { code: "failed", message: "handler failed" } });
    expect(h.calls.map((x) => x[0])).toEqual(["sessions:send"]);
  });

  it("sends events only to devices whose scopes allow them", async () => {
    const h = await harness();
    const a = h.devices.create("Reader", ["sessions:read"]);
    const b = h.devices.create("Chat only", ["chat:send"]);
    const ca = await Client.open(h.url);
    ca.send({ type: "hello", token: a.token });
    await ca.next();
    const cb = await Client.open(h.url);
    cb.send({ type: "hello", token: b.token });
    await cb.next();
    h.server.broadcast("agent:event", { type: "status", sessionId: "s1", status: "thinking" });
    h.server.broadcast("terminal:data", 1, "secret output");
    h.server.broadcast("log:entry", { tool: "x" });
    expect(await ca.next((m) => m.type === "event")).toMatchObject({ channel: "agent:event" });
    await new Promise((r) => setTimeout(r, 100));
    expect(ca.msgs).toEqual([]);
    expect(cb.msgs).toEqual([]);
  });

  it("cuts off a revoked device and applies changed scopes at once", async () => {
    const h = await harness();
    const d = h.devices.create("Phone", ["sessions:read", "chat:send"]);
    const c = await Client.open(h.url);
    c.send({ type: "hello", token: d.token });
    await c.next();
    h.devices.setScopes(d.device.id, ["sessions:read"]);
    expect(await c.call(1, "sessions:send", "s1", "hi")).toMatchObject({ error: { code: "forbidden" } });
    h.devices.revoke(d.device.id);
    h.server.refreshDevice(d.device.id);
    expect((await c.closedWith()).code).toBe(4001);
  });

  it("blocks other web sites and unknown host names (DNS rebinding)", async () => {
    const h = await harness(["box.tail1234.ts.net"]);
    await expect(Client.open(h.url, { Origin: "https://evil.example" })).rejects.toThrow(/403/);
    await expect(Client.open(h.url.replace("127.0.0.1", "localhost"), { Host: "evil.example:1234" })).rejects.toThrow(/403/);
    const ok = await Client.open(h.url, { Origin: "https://box.tail1234.ts.net" });
    expect(ok.ws.readyState).toBe(WebSocket.OPEN);
    const port = new URL(h.url).port;
    const res = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(await res.text()).toBe("ok");
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: Number(port), path: "/healthz", headers: { Host: "attacker.example" } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(421);
  });

  it("locks out an address after five failed attempts in a minute", async () => {
    const h = await harness();
    for (let i = 0; i < 5; i++) {
      const c = await Client.open(h.url);
      c.send({ type: "hello", token: "y".repeat(43) });
      await c.closedWith();
    }
    const { token } = h.devices.create("Phone");
    const c = await Client.open(h.url);
    expect((await c.closedWith()).code).toBe(4029);
    void token;
  });
});

describe("phone page files", () => {
  it("serves only the phone page and its assets, never anything outside the folder", () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, "assets"));
    fs.writeFileSync(path.join(dir, "remote.html"), "<!doctype html>");
    fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html>");
    fs.writeFileSync(path.join(dir, "assets", "remote-x1.js"), "");
    fs.writeFileSync(path.join(path.dirname(dir), "secret.js"), "");
    expect(staticFile(dir, "/")).toBe("redirect");
    expect(staticFile(dir, "/remote.html")).toMatchObject({ type: expect.stringContaining("text/html") });
    expect(staticFile(dir, "/assets/remote-x1.js")).toMatchObject({ path: path.join(dir, "assets", "remote-x1.js") });
    expect(staticFile(dir, "/index.html")).toBeNull(); // the desktop app is not served
    expect(staticFile(dir, "/assets/missing.js")).toBeNull();
    expect(staticFile(dir, "/assets/..%2f..%2fsecret.js")).toBeNull();
    expect(staticFile(dir, "/assets/../../secret.js")).toBeNull();
    expect(staticFile(dir, "/%E0%A4%A")).toBeNull();
    fs.rmSync(path.join(path.dirname(dir), "secret.js"));
  });
});

describe("remote controller", () => {
  it("starts, reports, pairs, refuses the LAN route for now and stops", async () => {
    const dir = tmp();
    const notes: string[] = [];
    const c = new RemoteController({ userData: dir, logsDir: path.join(dir, "logs"), notify: (ch) => notes.push(ch), sessionProject: () => null, lanAddresses: () => [] });
    c.attach(new Map(), () => null);
    expect(() => c.startPairing()).toThrow();
    await c.apply({ enabled: true, route: "local", port: 0, hostNames: [] });
    let st = c.status();
    expect(st.running).toBe(true);
    expect(st.urls[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const { link } = c.startPairing();
    expect(link.startsWith(`${st.urls[0]}/#pair=`)).toBe(true);
    expect(notes).toContain("remote:changed");

    await c.apply({ enabled: true, route: "tailscale", port: 0, hostNames: ["pc.tail1234.ts.net"] });
    st = c.status();
    expect(st.urls).toEqual(["https://pc.tail1234.ts.net"]);
    expect(st.serveCommand).toMatch(/^tailscale serve --bg http:\/\/127\.0\.0\.1:\d+$/);

    await c.apply({ enabled: true, route: "lan", port: 0, hostNames: [] });
    st = c.status();
    expect(st.running).toBe(false); // this test computer passes no home-network address
    expect(st.error).toMatch(/no home-network address/);

    await c.apply({ enabled: false, route: "local", port: 0, hostNames: [] });
    expect(c.status().running).toBe(false);
    await c.dispose();
  });
});

describe("home-network route", () => {
  it("tells private addresses from public ones", () => {
    for (const a of ["10.0.0.5", "172.16.1.1", "172.31.255.2", "192.168.178.20", "127.0.0.1", "::1", "::ffff:192.168.1.4", "fd12::1", "fe80::1"]) expect(isPrivateAddress(a), a).toBe(true);
    for (const a of ["8.8.8.8", "172.32.0.1", "172.15.0.1", "100.64.0.1", "193.168.1.1", "2001:db8::1", "::ffff:8.8.8.8", "nonsense"]) expect(isPrivateAddress(a), a).toBe(false);
  });

  it("makes a valid self-signed certificate for the addresses, not a CA", () => {
    const c = createCertificate(["192.168.1.20", "10.0.0.7"]);
    const x = new crypto.X509Certificate(c.cert);
    expect(x.subjectAltName).toContain("IP Address:192.168.1.20");
    expect(x.subjectAltName).toContain("IP Address:10.0.0.7");
    expect(x.ca).toBe(false);
    expect(x.verify(x.publicKey)).toBe(true);
    expect(x.checkPrivateKey(crypto.createPrivateKey(c.key))).toBe(true);
    expect(x.checkIP("192.168.1.20")).toBe("192.168.1.20");
    expect(c.fingerprint).toBe(x.fingerprint256);
  });

  it("keeps the stored certificate, and makes a new one for new addresses or near its end", () => {
    const file = path.join(tmp(), "remote-tls.json");
    const a = ensureCertificate(file, ["192.168.1.20"]);
    expect(fs.statSync(file).mode & 0o777).toBe(process.platform === "win32" ? fs.statSync(file).mode & 0o777 : 0o600);
    expect(ensureCertificate(file, ["192.168.1.20"]).fingerprint).toBe(a.fingerprint);
    const b = ensureCertificate(file, ["192.168.2.30"]);
    expect(b.fingerprint).not.toBe(a.fingerprint);
    const later = new Date(new Date(b.notAfter).getTime() - CERT_RENEW_BEFORE_MS + 1000);
    expect(ensureCertificate(file, ["192.168.2.30"], later).fingerprint).not.toBe(b.fingerprint);
    fs.writeFileSync(file, "{broken");
    expect(ensureCertificate(file, ["192.168.2.30"]).cert).toContain("BEGIN CERTIFICATE");
  });

  it("serves the phone over HTTPS, pairs, and drops peers outside private networks", async () => {
    const dir = tmp();
    const c = new RemoteController({ userData: dir, logsDir: path.join(dir, "logs"), notify: () => {}, sessionProject: () => null, lanAddresses: () => ["127.0.0.1"] });
    c.attach(new Map(), () => null);
    await c.apply({ enabled: true, route: "lan", port: 0, hostNames: [] });
    const st = c.status();
    expect(st.running).toBe(true);
    expect(st.urls[0]).toMatch(/^https:\/\/127\.0\.0\.1:\d+$/);
    expect(st.certificate?.fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    const ca = JSON.parse(fs.readFileSync(path.join(dir, "remote-tls.json"), "utf8")).cert as string;
    const port = Number(new URL(st.urls[0]).port);

    // The certificate the server presents is the one shown in Settings, and it verifies for this address.
    const presented = await new Promise<string>((resolve, reject) => {
      const req = https.get({ host: "127.0.0.1", port, path: "/healthz", ca }, (res) => {
        resolve((res.socket as import("node:tls").TLSSocket).getPeerX509Certificate()?.fingerprint256 ?? "");
        res.resume();
      });
      req.on("error", reject);
    });
    expect(presented).toBe(st.certificate?.fingerprint);

    // Pairing over wss:// works the same way.
    const { link } = c.startPairing();
    const pairToken = new URL(link).hash.split("=")[1];
    const ws = new WebSocket(`wss://127.0.0.1:${port}/ws`, { ca, headers: { origin: st.urls[0] } });
    await new Promise((r) => ws.once("open", r));
    ws.send(JSON.stringify({ type: "pair", pairToken, deviceName: "Phone" }));
    const msg = JSON.parse(String(await new Promise((r) => ws.once("message", r)))) as { type: string; code: string };
    expect(msg.type).toBe("pairPending");
    expect(msg.code).toMatch(/^\d{4}$/);
    ws.close();
    await c.dispose();
  });

  it("restarts with a new certificate when this computer's address changes", async () => {
    const dir = tmp();
    let ips = ["127.0.0.1"];
    const c = new RemoteController({ userData: dir, logsDir: path.join(dir, "logs"), notify: () => {}, sessionProject: () => null, lanAddresses: () => ips });
    c.attach(new Map(), () => null);
    const s = { enabled: true, route: "lan" as const, port: 0, hostNames: [] };
    await c.apply(s);
    const first = c.status().certificate?.fingerprint;
    await c.apply(s); // nothing changed: same server, same certificate
    expect(c.status().certificate?.fingerprint).toBe(first);
    ips = ["127.0.0.1", "127.0.0.2"];
    await c.apply(s);
    expect(c.status().urls.map((u) => new URL(u).hostname)).toEqual(["127.0.0.1", "127.0.0.2"]);
    expect(c.status().certificate?.fingerprint).not.toBe(first);
    await c.dispose();
  });

  it("drops a connection from an address it does not accept before any TLS", async () => {
    const dir = tmp();
    const cert = createCertificate(["127.0.0.1"]);
    const server = new RemoteServer({
      host: "127.0.0.1",
      port: 0,
      hostIps: ["127.0.0.1"],
      tls: cert,
      acceptFrom: () => false,
      devices: new DeviceStore(path.join(dir, "d.json")),
      pairing: new Pairing(() => {}, () => {}),
      handlers: new Map(),
      inProject: () => false,
      audit: () => {},
    });
    const port = await server.start();
    const err = await new Promise<Error>((resolve) => {
      https.get({ host: "127.0.0.1", port, path: "/healthz", ca: cert.cert }, () => resolve(new Error("answered"))).on("error", resolve);
    });
    expect(err.message).not.toBe("answered");
    await server.stop();
  });
});
