/** Secure browser abstraction (Phase 2). The driver is injected: Electron in
 * the app, a fake in tests. Page content gets no Node/filesystem access. */
export interface BrowserPage { url: string; title: string; html: string; }
export interface BrowserDriver {
  open(sessionId: string, partition: string, url: string): Promise<BrowserPage>;
  navigate(sessionId: string, url: string): Promise<BrowserPage>;
  screenshot(sessionId: string): Promise<Uint8Array>;
  close(sessionId: string): Promise<void>;
}
export interface BrowserSession {
  sessionId: string; url: string; history: string[];
  currentPage: BrowserPage | null; loading: boolean;
  permissions: { downloads: "ask" | "deny"; screenshots: "ask" | "allow" | "deny" };
  createdAt: string; partition: string;
}
const PRIVATE_V4 = /^(0\.|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)\d+\.\d+(\.\d+)?$|^(0|127|10)\.\d+\.\d+\.\d+$/;
const LOCAL_NAME = /(^|\.)(localhost|local|internal)$/i;
function isBlockedHost(host: string): boolean {
  const h = host.replace(/\.$/, "").toLowerCase();
  if (LOCAL_NAME.test(h) || PRIVATE_V4.test(h)) return true;
  if (h.startsWith("[")) // IPv6: loopback, unspecified, ULA, link-local, v4-mapped
    return /^\[(::1?|f[cd][0-9a-f]{2}:.*|fe[89ab][0-9a-f]:.*|::ffff:.*)\]$/.test(h);
  return false;
}
/** Only http(s) to public hosts; file/javascript/data and local resources refused. */
export function assertSafeUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error(`Invalid URL: ${raw}`); }
  if (u.protocol !== "http:" && u.protocol !== "https:")
    throw new Error(`Blocked URL scheme: ${u.protocol}`);
  if (isBlockedHost(u.hostname))
    throw new Error(`Blocked local/private host: ${u.hostname}`);
  if (u.username || u.password) throw new Error("URLs with embedded credentials are refused.");
  return u;
}
let seq = 0;
export class BrowserAgent {
  private readonly sessions = new Map<string, BrowserSession>();
  constructor(private readonly driver: BrowserDriver) {}
  async open(url: string, permissions: BrowserSession["permissions"] = { downloads: "ask", screenshots: "ask" }): Promise<BrowserSession> {
    const safe = assertSafeUrl(url);
    const sessionId = `browser-${++seq}`;
    const partition = `persist:kingagent-browser-${sessionId}`;
    const session: BrowserSession = {
      sessionId, url: safe.toString(), history: [], currentPage: null,
      loading: true, permissions, createdAt: new Date().toISOString(), partition,
    };
    this.sessions.set(sessionId, session);
    try {
      session.currentPage = await this.driver.open(sessionId, partition, safe.toString());
      session.url = session.currentPage.url; session.history.push(session.url);
    } catch (err) {
      this.sessions.delete(sessionId);
      await this.driver.close(sessionId).catch(() => undefined);
      throw err;
    } finally { session.loading = false; }
    return session;
  }
  async navigate(sessionId: string, url: string): Promise<BrowserSession> {
    const session = this.must(sessionId);
    const safe = assertSafeUrl(url);
    session.loading = true;
    try {
      session.currentPage = await this.driver.navigate(sessionId, safe.toString());
      session.url = session.currentPage.url; session.history.push(session.url);
    } finally { session.loading = false; }
    return session;
  }
  async screenshot(sessionId: string, approved: boolean): Promise<Uint8Array> {
    const session = this.must(sessionId);
    if (session.permissions.screenshots === "deny") throw new Error("Screenshots are denied for this session.");
    if (session.permissions.screenshots === "ask" && !approved)
      throw new Error("Screenshot requires explicit user approval.");
    return this.driver.screenshot(sessionId);
  }
  /** Downloads are never automatic and never executed; approval is mandatory. */
  requestDownload(sessionId: string, url: string, approved: boolean): { url: string; execute: false } {
    const session = this.must(sessionId);
    assertSafeUrl(url);
    if (session.permissions.downloads === "deny") throw new Error("Downloads are denied for this session.");
    if (!approved) throw new Error("Download requires explicit user approval.");
    return { url, execute: false };
  }
  async close(sessionId: string): Promise<void> {
    this.must(sessionId);
    await this.driver.close(sessionId);
    this.sessions.delete(sessionId);
  }
  list(): BrowserSession[] { return [...this.sessions.values()]; }
  private must(id: string): BrowserSession {
    const s = this.sessions.get(id);
    if (!s) throw new Error(`Unknown browser session: ${id}`);
    return s;
  }
}
