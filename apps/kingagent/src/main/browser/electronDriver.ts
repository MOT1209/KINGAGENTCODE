/** Electron driver for BrowserAgent: isolated partition per session, no Node
 * integration, sandboxed renderer, navigation restricted to safe URLs,
 * downloads denied at the session level (approval flow lives above). */
import { BrowserWindow, session as electronSession } from "electron";
import { assertSafeUrl, type BrowserDriver, type BrowserPage } from "./session";

export class ElectronBrowserDriver implements BrowserDriver {
  private readonly windows = new Map<string, BrowserWindow>();
  private async load(win: BrowserWindow, url: string): Promise<BrowserPage> {
    await win.loadURL(url);
    const html = await win.webContents.executeJavaScript("document.documentElement.outerHTML") as string;
    return { url: win.webContents.getURL(), title: win.webContents.getTitle(), html };
  }
  async open(sessionId: string, partition: string, url: string): Promise<BrowserPage> {
    assertSafeUrl(url);
    const ses = electronSession.fromPartition(partition);
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.on("will-download", (e) => e.preventDefault());
    const win = new BrowserWindow({
      show: false,
      webPreferences: {
        session: ses, nodeIntegration: false, contextIsolation: true,
        sandbox: true, webSecurity: true,
      },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (e, target) => {
      try { assertSafeUrl(target); } catch { e.preventDefault(); }
    });
    // Server-side redirects bypass will-navigate; check them too.
    win.webContents.on("will-redirect", (e, target) => {
      try { assertSafeUrl(target); } catch { e.preventDefault(); }
    });
    this.windows.set(sessionId, win);
    return this.load(win, url);
  }
  async navigate(sessionId: string, url: string): Promise<BrowserPage> {
    assertSafeUrl(url);
    const win = this.windows.get(sessionId);
    if (!win) throw new Error(`Unknown browser session: ${sessionId}`);
    return this.load(win, url);
  }
  async screenshot(sessionId: string): Promise<Uint8Array> {
    const win = this.windows.get(sessionId);
    if (!win) throw new Error(`Unknown browser session: ${sessionId}`);
    const image = await win.webContents.capturePage();
    return image.toPNG();
  }
  async close(sessionId: string): Promise<void> {
    this.windows.get(sessionId)?.destroy();
    this.windows.delete(sessionId);
  }
}
