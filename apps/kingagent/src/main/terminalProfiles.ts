// Shells for the integrated terminal: which are installed, and how to start each.
// Every program is an absolute path found outside the project folder (see exeResolve.ts).
import fs from "node:fs";
import path from "node:path";
import { resolveOnPath, system32, windowsPowerShell } from "./exeResolve";
import type { TerminalProfileId } from "../shared/types";

export interface TerminalProfile {
  id: TerminalProfileId;
  file: string;
  args: string[];
  /** Added to the terminal's environment. */
  env?: Record<string, string>;
}

export interface DetectOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (p: string) => boolean;
}

/**
 * Windows PowerShell 5.1 writes and reads the console in the system code page, so Arabic and
 * other non-Latin text from programs it runs shows as "?". Switch the session to UTF-8 first.
 */
export const WINDOWS_POWERSHELL_UTF8 = "[Console]::InputEncoding=[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)";

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key ? env[key] : undefined;
}

const isFile = (p: string) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/** Installed shells, in the order the terminal offers them. The first is the default. */
export function detectProfiles(opts: DetectOptions = {}): TerminalProfile[] {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const exists = opts.exists ?? isFile;
  const out: TerminalProfile[] = [];
  if (platform !== "win32") {
    const shell = envValue(env, "SHELL");
    out.push({ id: "default", file: shell && path.isAbsolute(shell) ? shell : "/bin/bash", args: [] });
    const pwsh = resolveOnPath("pwsh", { platform, env });
    if (pwsh) out.push({ id: "pwsh", file: pwsh, args: ["-NoLogo"] });
    return out;
  }
  const win = path.win32;
  const first = (candidates: Array<string | null | undefined>) => candidates.find((c): c is string => !!c && win.isAbsolute(c) && exists(c));
  const programFiles = [envValue(env, "ProgramFiles"), envValue(env, "ProgramW6432"), envValue(env, "ProgramFiles(x86)")].filter((p): p is string => !!p);
  const localAppData = envValue(env, "LOCALAPPDATA");

  // PowerShell 7 first: UTF-8 by default, && and ||, and the current PowerShell.
  const pwsh = first([
    ...programFiles.flatMap((pf) => [win.join(pf, "PowerShell", "7", "pwsh.exe"), win.join(pf, "PowerShell", "7-preview", "pwsh.exe")]),
    resolveOnPath("pwsh", { platform, env }),
  ]);
  if (pwsh) out.push({ id: "pwsh", file: pwsh, args: ["-NoLogo"] });

  const ps = windowsPowerShell(env);
  if (exists(ps)) out.push({ id: "powershell", file: ps, args: ["-NoLogo", "-NoExit", "-Command", WINDOWS_POWERSHELL_UTF8] });

  const comspec = envValue(env, "ComSpec");
  const cmd = first([comspec && /\\cmd\.exe$/i.test(comspec) ? comspec : undefined, win.join(system32(env), "cmd.exe")]);
  // Code page 65001 (UTF-8), so Arabic and other non-Latin text shows correctly.
  if (cmd) out.push({ id: "cmd", file: cmd, args: ["/K", "chcp 65001 >nul"] });

  // Git Bash: bin\bash.exe (git-bash.exe would open its own window). Found next to git on PATH, or in the usual places.
  const git = resolveOnPath("git", { platform, env });
  const gitRoot = git ? win.dirname(win.dirname(git)) : undefined; // …\Git\cmd\git.exe -> …\Git
  const bash = first([
    gitRoot ? win.join(gitRoot, "bin", "bash.exe") : undefined,
    ...programFiles.map((pf) => win.join(pf, "Git", "bin", "bash.exe")),
    localAppData ? win.join(localAppData, "Programs", "Git", "bin", "bash.exe") : undefined,
  ]);
  // CHERE_INVOKING keeps a login shell in the project folder instead of moving to the home folder.
  if (bash) out.push({ id: "gitbash", file: bash, args: ["--login", "-i"], env: { CHERE_INVOKING: "1" } });
  return out;
}

export const TERMINAL_PROFILE_IDS: readonly TerminalProfileId[] = ["default", "pwsh", "powershell", "cmd", "gitbash"];
