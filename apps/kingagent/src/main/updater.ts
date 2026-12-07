// In-app updates from GitHub Releases (electron-updater, provider "github" in electron-builder.yml).
//
// Policy:
// - Checks quietly a short time after start and then every few hours; the user is notified in the UI.
// - Nothing is downloaded or installed without a click: autoDownload is off.
// - A downloaded update installs on "Restart and update", or when the app next quits.
// - Integrity: electron-updater verifies the installer against the sha512 in latest.yml.
// - Development builds never check (there is no app-update.yml and nothing to replace).
import { plainReleaseNotes, type UpdateStatus } from "../shared/update";

/** The part of electron-updater's AppUpdater this module uses (injectable for tests). */
export interface UpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}

interface Info {
  version?: unknown;
  releaseDate?: unknown;
  releaseNotes?: unknown;
}

const now = () => new Date().toISOString();
const short = (msg: string) => (msg.split("\n")[0] ?? msg).slice(0, 300);

export class UpdateController {
  private status: UpdateStatus = { state: "idle" };
  private timer: NodeJS.Timeout | null = null;
  private pendingVersion = "";

  constructor(
    private readonly updater: UpdaterLike | null,
    private readonly emit: (s: UpdateStatus) => void,
    unsupportedReason = "Updates are checked only in the installed app.",
  ) {
    if (!updater) {
      this.status = { state: "unsupported", reason: unsupportedReason };
      return;
    }
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = true;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.on("checking-for-update", () => this.set({ state: "checking" }));
    updater.on("update-not-available", () => this.set({ state: "up-to-date", checkedAt: now() }));
    updater.on("update-available", (raw) => {
      const info = (raw ?? {}) as Info;
      this.pendingVersion = String(info.version ?? "");
      const notes = plainReleaseNotes(info.releaseNotes);
      this.set({
        state: "available",
        version: this.pendingVersion,
        ...(typeof info.releaseDate === "string" ? { releaseDate: info.releaseDate } : {}),
        ...(notes ? { notes } : {}),
        checkedAt: now(),
      });
    });
    updater.on("download-progress", (raw) => {
      const p = Number((raw as { percent?: unknown } | undefined)?.percent);
      this.set({ state: "downloading", version: this.pendingVersion, percent: Number.isFinite(p) ? Math.max(0, Math.min(100, Math.round(p))) : 0 });
    });
    updater.on("update-downloaded", (raw) => {
      const v = String(((raw ?? {}) as Info).version ?? this.pendingVersion);
      this.set({ state: "downloaded", version: v });
    });
    updater.on("error", (err) => this.set({ state: "error", message: short(err instanceof Error ? err.message : String(err)) }));
  }

  get(): UpdateStatus {
    return this.status;
  }

  private set(s: UpdateStatus): void {
    // Once downloaded, a later background check must not hide the "Restart and update" prompt.
    if (this.status.state === "downloaded" && (s.state === "checking" || s.state === "up-to-date" || s.state === "available")) return;
    this.status = s;
    this.emit(s);
  }

  async check(): Promise<UpdateStatus> {
    if (!this.updater) return this.status;
    if (this.status.state === "checking" || this.status.state === "downloading" || this.status.state === "downloaded") return this.status;
    try {
      await this.updater.checkForUpdates();
    } catch (err) {
      this.set({ state: "error", message: short(err instanceof Error ? err.message : String(err)) });
    }
    return this.status;
  }

  async download(): Promise<UpdateStatus> {
    if (!this.updater) return this.status;
    if (this.status.state !== "available") throw new Error("There is no update to download. Check for updates first.");
    this.set({ state: "downloading", version: this.status.version, percent: 0 });
    try {
      await this.updater.downloadUpdate();
    } catch (err) {
      this.set({ state: "error", message: short(err instanceof Error ? err.message : String(err)) });
    }
    return this.status;
  }

  install(): void {
    if (!this.updater) return;
    if (this.status.state !== "downloaded") throw new Error("The update has not been downloaded yet.");
    // Not silent: the user sees the installer; KingAgent starts again afterwards.
    this.updater.quitAndInstall(false, true);
  }

  /** First check after `firstDelayMs`, then every `everyMs`. */
  start(firstDelayMs = 15_000, everyMs = 6 * 60 * 60 * 1000): void {
    if (!this.updater || this.timer) return;
    setTimeout(() => void this.check(), firstDelayMs).unref?.();
    this.timer = setInterval(() => void this.check(), everyMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
