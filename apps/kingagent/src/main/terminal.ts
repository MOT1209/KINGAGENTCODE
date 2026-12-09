import { createRequire } from "node:module";
import type { IPty } from "@lydell/node-pty";
import { tm } from "./i18n";
import { windowsPowerShell } from "./exeResolve";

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

function defaultShell(): string {
  if (process.platform === "win32") return windowsPowerShell();
  return process.env.SHELL || "/bin/bash";
}

/** Interactive terminals for the user (not the agent): the user types, so no approval is involved. */
export class TerminalManager {
  private readonly terms = new Map<number, IPty>();
  private nextId = 1;

  constructor(
    private readonly onData: (id: number, data: string) => void,
    private readonly onExit: (id: number, code: number) => void,
  ) {}

  create(cwd: string, cols: number, rows: number): number {
    const pty = loadPty();
    if (!pty) throw new Error(tm("main.terminal.noPty"));
    const id = this.nextId++;
    const term = pty.spawn(defaultShell(), process.platform === "win32" ? ["-NoLogo"] : [], {
      name: "xterm-256color",
      cols: Math.max(cols, 20),
      rows: Math.max(rows, 5),
      cwd,
      env: process.env as Record<string, string>,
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
