/**
 * The agent's browser: one window per conversation, public http(s) pages only. The window is
 * injected (Electron in the app, a fake in tests). Every click and keystroke is approved by the
 * user in the tool; password fields are never typed into.
 */
import { assertSafeUrl } from "./session";

export interface PageElement {
  ref: number;
  tag: string;
  type: string;
  label: string;
}
export interface PageSnapshot {
  url: string;
  title: string;
  text: string;
  elements: PageElement[];
}
export interface PageDriver {
  open(sessionId: string, url: string): Promise<void>;
  snapshot(sessionId: string): Promise<PageSnapshot>;
  click(sessionId: string, ref: number): Promise<void>;
  type(sessionId: string, ref: number, text: string, submit: boolean): Promise<void>;
  close(sessionId: string): Promise<void>;
}

export class BrowserControl {
  private readonly pages = new Map<string, PageSnapshot>();
  /** Conversations with a window, also one whose page never loaded. */
  private readonly windows = new Set<string>();

  constructor(private readonly driver: PageDriver) {}

  /** The page as last read; elements are only known from it. */
  current(sessionId: string): PageSnapshot {
    const page = this.pages.get(sessionId);
    if (!page) throw new Error("No page is open. Use browser_open first.");
    return page;
  }

  element(sessionId: string, ref: number): PageElement {
    const found = this.current(sessionId).elements.find((e) => e.ref === ref);
    if (!found) throw new Error(`No element ${ref} on the page. Use browser_read to get the current numbers.`);
    return found;
  }

  async open(sessionId: string, url: string): Promise<PageSnapshot> {
    const safe = assertSafeUrl(url).toString();
    this.windows.add(sessionId);
    await this.driver.open(sessionId, safe);
    return this.read(sessionId);
  }

  async read(sessionId: string): Promise<PageSnapshot> {
    const page = await this.driver.snapshot(sessionId);
    this.pages.set(sessionId, page);
    return page;
  }

  async click(sessionId: string, ref: number): Promise<PageSnapshot> {
    this.element(sessionId, ref);
    await this.driver.click(sessionId, ref);
    return this.read(sessionId);
  }

  async type(sessionId: string, ref: number, text: string, submit: boolean): Promise<PageSnapshot> {
    this.element(sessionId, ref);
    await this.driver.type(sessionId, ref, text, submit);
    return this.read(sessionId);
  }

  async close(sessionId: string): Promise<void> {
    this.pages.delete(sessionId);
    this.windows.delete(sessionId);
    await this.driver.close(sessionId);
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.windows].map((id) => this.close(id)));
  }
}
