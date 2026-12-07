import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { UpdateController, type UpdaterLike } from "../src/main/updater";
import { plainReleaseNotes, type UpdateStatus } from "../src/shared/update";

class FakeUpdater extends EventEmitter implements UpdaterLike {
  autoDownload = true;
  autoInstallOnAppQuit = false;
  allowPrerelease = true;
  allowDowngrade = true;
  checkForUpdates = vi.fn(async () => {
    this.emit("checking-for-update");
    this.next();
    return null;
  });
  downloadUpdate = vi.fn(async () => {
    this.emit("download-progress", { percent: 42.4 });
    this.emit("update-downloaded", { version: "0.3.0" });
    return [];
  });
  quitAndInstall = vi.fn();
  next: () => void = () => this.emit("update-not-available", { version: "0.2.0" });
}

const setup = () => {
  const u = new FakeUpdater();
  const seen: UpdateStatus[] = [];
  const c = new UpdateController(u, (s) => seen.push(s));
  return { u, c, seen };
};

describe("in-app updates", () => {
  it("never downloads, installs pre-releases or downgrades on its own", () => {
    const { u } = setup();
    expect(u.autoDownload).toBe(false);
    expect(u.allowPrerelease).toBe(false);
    expect(u.allowDowngrade).toBe(false);
    expect(u.autoInstallOnAppQuit).toBe(true);
  });

  it("reports up to date", async () => {
    const { c, seen } = setup();
    const s = await c.check();
    expect(seen.map((x) => x.state)).toEqual(["checking", "up-to-date"]);
    expect(s.state).toBe("up-to-date");
  });

  it("announces a new version with plain-text notes, then downloads and installs only on request", async () => {
    const { u, c, seen } = setup();
    u.next = () => u.emit("update-available", { version: "0.3.0", releaseDate: "2026-12-08", releaseNotes: "<p>New <b>updater</b></p><ul><li>one</li></ul>" });
    const a = await c.check();
    expect(a).toMatchObject({ state: "available", version: "0.3.0", notes: "New updater\n• one" });
    expect(u.downloadUpdate).not.toHaveBeenCalled();

    expect(() => c.install()).toThrow(/not been downloaded/);
    const d = await c.download();
    expect(seen).toContainEqual({ state: "downloading", version: "0.3.0", percent: 42 });
    expect(d).toEqual({ state: "downloaded", version: "0.3.0" });
    c.install();
    expect(u.quitAndInstall).toHaveBeenCalledWith(false, true);
  });

  it("refuses to download when nothing is available", async () => {
    const { c } = setup();
    await c.check();
    await expect(c.download()).rejects.toThrow(/no update to download/);
  });

  it("keeps a downloaded update visible after later background checks", async () => {
    const { u, c } = setup();
    u.next = () => u.emit("update-available", { version: "0.3.0" });
    await c.check();
    await c.download();
    await c.check();
    expect(u.checkForUpdates).toHaveBeenCalledTimes(1);
    u.emit("update-not-available");
    expect(c.get()).toEqual({ state: "downloaded", version: "0.3.0" });
  });

  it("turns errors into a short status, never a crash", async () => {
    const { u, c } = setup();
    u.checkForUpdates.mockRejectedValueOnce(new Error("net::ERR_INTERNET_DISCONNECTED\n at stack"));
    const s = await c.check();
    expect(s).toEqual({ state: "error", message: "net::ERR_INTERNET_DISCONNECTED" });
  });

  it("is inert in development builds", async () => {
    const seen: UpdateStatus[] = [];
    const c = new UpdateController(null, (s) => seen.push(s));
    expect(c.get().state).toBe("unsupported");
    expect((await c.check()).state).toBe("unsupported");
    c.start();
    expect(() => c.install()).not.toThrow();
    expect(seen).toEqual([]);
  });

  it("strips HTML from release notes and caps their length", () => {
    expect(plainReleaseNotes("<script>alert(1)</script>Hi &amp; bye")).toBe("alert(1)Hi & bye");
    expect(plainReleaseNotes([{ version: "1", note: "<p>a</p>" }, { version: "2", note: "b" }])).toBe("a\n\nb");
    expect(plainReleaseNotes("x".repeat(2000))!.length).toBe(1501);
    expect(plainReleaseNotes(null)).toBeUndefined();
  });
});
