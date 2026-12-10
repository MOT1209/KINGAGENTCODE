/**
 * The phone / browser side of the remote protocol (see src/main/remote/server.ts).
 * Pairs once with the one-time link, keeps the device token in this browser, says hello on
 * every connection and reconnects with backoff.
 */

export interface RemoteDeviceInfo {
  id: string;
  name: string;
  scopes: string[];
}

export type ConnState =
  | { kind: "unpaired" }
  | { kind: "connecting" }
  | { kind: "pairing"; code: string | null }
  | { kind: "ready"; device: RemoteDeviceInfo }
  | { kind: "offline"; reason: string }
  | { kind: "rejected"; reason: string };

const TOKEN_KEY = "kingagent.remote.token";

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export const savedToken = () => storage()?.getItem(TOKEN_KEY) ?? null;
const saveToken = (t: string | null) => {
  const s = storage();
  if (!s) return;
  if (t) s.setItem(TOKEN_KEY, t);
  else s.removeItem(TOKEN_KEY);
};

/** The pairing token from the link's hash (#pair=…), removed from the address bar at once. */
export function takePairToken(): string | null {
  const m = /[#&]pair=([A-Za-z0-9_-]{16,200})/.exec(window.location.hash);
  if (!m) return null;
  history.replaceState(null, "", window.location.pathname + window.location.search);
  return m[1]!;
}

type Listener = (channel: string, data: unknown[]) => void;

export class RemoteClient {
  private ws: WebSocket | null = null;
  private seq = 0;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private readonly listeners = new Set<Listener>();
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(private readonly onState: (s: ConnState) => void) {}

  get url(): string {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}/ws`;
  }

  /** Connects with the saved token, or pairs with a one-time token from the link. */
  start(pairToken: string | null, deviceName: string): void {
    this.stopped = false;
    if (pairToken) this.open({ type: "pair", pairToken, deviceName });
    else if (savedToken()) this.open({ type: "hello", token: savedToken() });
    else this.onState({ kind: "unpaired" });
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
  }

  /** Forget this device here (the desktop can remove it too). */
  forget(): void {
    saveToken(null);
    this.stop();
    this.onState({ kind: "unpaired" });
  }

  on(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  call<T = unknown>(method: string, ...params: unknown[]): Promise<T> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("Not connected"));
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      ws.send(JSON.stringify({ type: "call", id, method, params }));
    });
  }

  private open(first: Record<string, unknown>): void {
    this.onState(first.type === "pair" ? { kind: "pairing", code: null } : { kind: "connecting" });
    const ws = new WebSocket(this.url);
    this.ws = ws;
    let ready = false;
    ws.onopen = () => ws.send(JSON.stringify(first));
    ws.onmessage = (ev) => {
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(String(ev.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      if (m.type === "pairPending") this.onState({ kind: "pairing", code: String(m.code) });
      else if (m.type === "paired" || m.type === "ready") {
        if (m.type === "paired") saveToken(String(m.token));
        ready = true;
        this.retry = 0;
        this.onState({ kind: "ready", device: m.device as RemoteDeviceInfo });
      } else if (m.type === "result" || m.type === "error") {
        const p = this.pending.get(Number(m.id));
        if (!p) return;
        this.pending.delete(Number(m.id));
        if (m.type === "result") p.resolve(m.result);
        else p.reject(new Error(String((m.error as { message?: string })?.message ?? "Failed")));
      } else if (m.type === "event") {
        for (const l of this.listeners) l(String(m.channel), (m.data as unknown[]) ?? []);
      }
    };
    ws.onclose = (ev) => {
      for (const p of this.pending.values()) p.reject(new Error("Disconnected"));
      this.pending.clear();
      if (this.ws !== ws) return;
      this.ws = null;
      // 4001 unknown/removed device or used link; 4003 pairing denied; 4029 locked out for a minute.
      if (ev.code === 4001 || ev.code === 4003) {
        if (first.type === "hello" || ev.code === 4001) saveToken(null);
        this.onState({ kind: "rejected", reason: ev.reason || "Not allowed" });
        return;
      }
      if (this.stopped) return;
      if (!ready && first.type === "pair") {
        this.onState({ kind: "rejected", reason: ev.reason || "Pairing failed" });
        return;
      }
      this.onState({ kind: "offline", reason: ev.reason || "Connection lost" });
      const token = savedToken();
      if (!token) return;
      const delay = Math.min(30_000, 1000 * 2 ** this.retry++) + (ev.code === 4029 ? 60_000 : 0);
      this.timer = setTimeout(() => this.open({ type: "hello", token }), delay);
    };
  }
}
