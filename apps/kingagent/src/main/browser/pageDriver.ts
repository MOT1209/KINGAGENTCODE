/**
 * Electron windows for the agent's browser. Visible, so the user sees what the agent does;
 * sandboxed, no Node, no downloads, no pop-ups, nothing kept after the app closes, and every
 * request (pages, scripts, sockets) must go to a public address.
 */
import { BrowserWindow, session as electronSession, type Session } from "electron";
import { isPublicAddress } from "../web/fetch";
import type { PageDriver, PageSnapshot } from "./control";
import { assertSafeUrl } from "./session";

const PARTITION = "kingagent-agent-browser";
const SETTLE_MS = 700;
const LOAD_TIMEOUT_MS = 30_000;

async function allowedRequest(ses: Session, raw: string): Promise<boolean> {
  if (/^(data|blob|about):/i.test(raw)) return true;
  try {
    const url = assertSafeUrl(raw.replace(/^ws(s?):/i, "http$1:"));
    const { endpoints } = await ses.resolveHost(url.hostname.replace(/^\[|\]$/g, ""));
    return endpoints.length > 0 && endpoints.every((e) => isPublicAddress(e.address));
  } catch {
    return false;
  }
}

/** Numbers the visible controls so a click can name one. Runs inside the page. */
const SNAPSHOT = `(() => {
  document.querySelectorAll("[data-ka-ref]").forEach((e) => e.removeAttribute("data-ka-ref"));
  const elements = [];
  for (const el of document.querySelectorAll("a[href],button,input,textarea,select,[role=button],[contenteditable=true]")) {
    if (elements.length >= 200) break;
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height || el.type === "hidden") continue;
    const ref = elements.length + 1;
    el.setAttribute("data-ka-ref", String(ref));
    const label = el.getAttribute("aria-label") || el.innerText || el.getAttribute("placeholder") || el.getAttribute("name") || (el.type === "submit" ? el.value : "") || el.getAttribute("title") || "";
    elements.push({ ref, tag: el.tagName.toLowerCase(), type: String(el.type || ""), label: String(label).replace(/\\s+/g, " ").trim().slice(0, 100) });
  }
  return { title: document.title, text: (document.body ? document.body.innerText : "").slice(0, 16000), elements };
})()`;

export class ElectronPageDriver implements PageDriver {
  private readonly windows = new Map<string, BrowserWindow>();
  private configured = false;

  private session(): Session {
    const ses = electronSession.fromPartition(PARTITION);
    if (!this.configured) {
      this.configured = true;
      ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
      ses.on("will-download", (e) => e.preventDefault());
      ses.webRequest.onBeforeRequest((details, cb) => void allowedRequest(ses, details.url).then((ok) => cb({ cancel: !ok })));
    }
    return ses;
  }

  private window(id: string): BrowserWindow {
    const win = this.windows.get(id);
    if (!win || win.isDestroyed()) throw new Error("The browser window was closed. Use browser_open again.");
    return win;
  }

  async open(sessionId: string, url: string): Promise<void> {
    let win = this.windows.get(sessionId);
    if (!win || win.isDestroyed()) {
      win = new BrowserWindow({
        show: false,
        width: 1100,
        height: 800,
        autoHideMenuBar: true,
        title: "KingAgent Browser",
        webPreferences: { session: this.session(), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true },
      });
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      this.windows.set(sessionId, win);
      win.showInactive();
    }
    let timer: NodeJS.Timeout | undefined;
    const slow = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`The page did not load in ${LOAD_TIMEOUT_MS / 1000} seconds.`)), LOAD_TIMEOUT_MS);
    });
    try {
      await Promise.race([win.loadURL(url), slow]);
    } finally {
      clearTimeout(timer);
    }
  }

  async snapshot(sessionId: string): Promise<PageSnapshot> {
    const win = this.window(sessionId);
    const page = (await win.webContents.executeJavaScript(SNAPSHOT)) as Omit<PageSnapshot, "url">;
    return { url: win.webContents.getURL(), ...page };
  }

  private async act(sessionId: string, script: string): Promise<void> {
    const win = this.window(sessionId);
    const done = (await win.webContents.executeJavaScript(script, true)) as string;
    if (done !== "ok") throw new Error(done);
    // Give a navigation or a script on the page time to start, then wait for it to finish.
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    for (let i = 0; i < 40 && !win.isDestroyed() && win.webContents.isLoading(); i++) await new Promise((resolve) => setTimeout(resolve, 250));
  }

  click(sessionId: string, ref: number): Promise<void> {
    return this.act(sessionId, `(() => { const el = document.querySelector('[data-ka-ref="${Number(ref)}"]'); if (!el) return "The page changed. Use browser_read again."; el.click(); return "ok"; })()`);
  }

  type(sessionId: string, ref: number, text: string, submit: boolean): Promise<void> {
    return this.act(
      sessionId,
      `(() => {
        const el = document.querySelector('[data-ka-ref="${Number(ref)}"]');
        if (!el) return "The page changed. Use browser_read again.";
        if (el.type === "password") return "KingAgent does not type into password fields.";
        el.focus();
        const text = ${JSON.stringify(text)};
        if (el.isContentEditable) el.textContent = text;
        else {
          const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : el.tagName === "SELECT" ? HTMLSelectElement.prototype : el.tagName === "INPUT" ? HTMLInputElement.prototype : null;
          if (!proto) return "This element takes no text.";
          Object.getOwnPropertyDescriptor(proto, "value").set.call(el, text);
        }
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        if (${submit ? "true" : "false"}) { if (el.form) el.form.requestSubmit(); else el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); }
        return "ok";
      })()`,
    );
  }

  async close(sessionId: string): Promise<void> {
    const win = this.windows.get(sessionId);
    this.windows.delete(sessionId);
    if (win && !win.isDestroyed()) win.destroy();
  }
}
