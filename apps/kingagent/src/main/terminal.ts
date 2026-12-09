import { createRequire } from "node:module";
import type { IPty } from "@lydell/node-pty";
import { tm } from "./i18n";
import { detectProfiles, type TerminalProfile } from "./terminalProfiles";
import type { TerminalProfileId } from "../shared/types";

type PtyModule = typeof import("@lydell/node-pty");

let ptyModule: PtyModule | null | undefined;

function loadPty(): PtyModule | null {
  if (ptyModule !== undefined) return ptyModule;
  try {
    ptyModule = createRequire(__filename)("@lydell/node-pty") as PtyModule;
  } catch {
    ptyModule = null;
  }
  return ptyModule;
}


/** Interactive terminals for the user (not the agent): the user types, so no approval is involved. */
export class TerminalManager {
  private readonly terms = new Map<number, IPty>();
  private nextId = 1;

  constructor(
    private readonly onData: (id: number, data: string) => void,
    private readonly onExit: (id: number, code: number) => void,
  ) {}

  private profilesCache: TerminalProfile[] | null = null;

  /** Installed shells (detected once; `refresh` looks again, e.g. after installing PowerShell 7). */
  profiles(refresh = false): TerminalProfile[] {
    if (refresh || !this.profilesCache) this.profilesCache = detectProfiles();
    return this.profilesCache;
  }

  create(cwd: string, cols: number, rows: number, profileId?: TerminalProfileId): number {
    const pty = loadPty();
    if (!pty) throw new Error(tm("main.terminal.noPty"));
    const all = this.profiles();
    // An unknown or uninstalled choice falls back to the default (the first installed shell).
    const profile = all.find((p) => p.id === profileId) ?? all[0];
    if (!profile) throw new Error(tm("main.terminal.noShell"));
    const id = this.nextId++;
    const term = pty.spawn(profile.file, profile.args, {
      name: "xterm-256color",
      cols: Math.max(cols, 20),
      rows: Math.max(rows, 5),
      cwd,
      env: { ...(process.env as Record<string, string>), ...(profile.env ?? {}) },
    });
    term.onData((data) => this.onData(id, data));
    term.onExit(({ exitCode }) => {
      this.terms.delete(id);
      this.onExit(id, exitCode);
    });
    this.terms.set(id, term);
    return id;
  }

  write(id: number, data: string): void {
    this.terms.get(id)?.write(data);
  }

  resize(id: number, cols: number, rows: number): void {
    try {
      this.terms.get(id)?.resize(Math.max(cols, 20), Math.max(rows, 5));
    } catch {
      /* the process may have exited */
    }
  }

  kill(id: number): void {
    const t = this.terms.get(id);
    this.terms.delete(id);
    try {
      t?.kill();
    } catch {
      /* already gone */
    }
  }

  killAll(): void {
    for (const id of [...this.terms.keys()]) this.kill(id);
  }
}
