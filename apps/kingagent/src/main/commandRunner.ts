import { spawn, execFile } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { scrubbedEnv } from "./childEnv";
import { taskkillPath, windowsPowerShell } from "./exeResolve";

export interface CommandResult {
  exitCode: number | null;
  output: string;
  timedOut: boolean;
  cancelled: boolean;
  truncated: boolean;
}

const OUTPUT_CAP = 256 * 1024;
export const DEFAULT_TIMEOUT_MS = 120_000;
export const MAX_TIMEOUT_MS = 600_000;

function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") {
    execFile(taskkillPath(), ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => {});
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
  }
}

/**
 * Windows PowerShell 5.1 writes its output in the system code page, which turns
 * Arabic and other non-Latin text into "?". This prefix makes it write UTF-8, and
 * decode the output of programs it runs as UTF-8. The user approves `command`
 * itself; the prefix is fixed and only changes encodings.
 */
export const POWERSHELL_UTF8_PREFIX =
  "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;$OutputEncoding=[System.Text.Encoding]::UTF8;";

/** Run one shell command in `cwd`, capturing combined output. Approval happens before this is called. */
/**
 * `powershell -Command` ends with 1 for any failure. This passes on the exit code of the
 * program that failed. It runs after the command and changes nothing when it succeeded.
 */
export const POWERSHELL_EXIT_SUFFIX = "\nif (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }";

export function runShellCommand(
  command: string,
  cwd: string,
  opts: { timeoutMs?: number; signal?: AbortSignal; onOutput?: (chunk: string) => void; /** For background commands, which end with their task. */ noTimeout?: boolean; /** Extra variables for this command. */ env?: Record<string, string> } = {},
): Promise<CommandResult> {
  const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1_000), MAX_TIMEOUT_MS);
  const isWin = process.platform === "win32";
  // AI-provider credentials are not passed to agent commands (see childEnv.ts).
  const env = { ...scrubbedEnv(), ...opts.env };
  const child = isWin
    ? // Full path: a bare "powershell.exe" would be looked up in the project folder first.
      spawn(windowsPowerShell(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", POWERSHELL_UTF8_PREFIX + command + POWERSHELL_EXIT_SUFFIX], {
        cwd,
        windowsHide: true,
        env,
      })
    : spawn("/bin/sh", ["-c", command], { cwd, env, detached: true });

  return new Promise((resolve) => {
    let output = "";
    let truncated = false;
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    // One decoder per stream: a character split across two chunks (e.g. Arabic, emoji) is kept whole.
    const outDecoder = new StringDecoder("utf8");
    const errDecoder = new StringDecoder("utf8");
    const appendText = (text: string) => {
      if (!text) return;
      opts.onOutput?.(text);
      if (output.length < OUTPUT_CAP) {
        output += text;
        if (output.length > OUTPUT_CAP) {
          output = output.slice(0, OUTPUT_CAP);
          truncated = true;
        }
      } else truncated = true;
    };
    child.stdout?.on("data", (data: Buffer) => appendText(outDecoder.write(data)));
    child.stderr?.on("data", (data: Buffer) => appendText(errDecoder.write(data)));
    const timer = opts.noTimeout
      ? undefined
      : setTimeout(() => {
          timedOut = true;
          killTree(child.pid);
        }, timeoutMs);
    const onAbort = () => {
      cancelled = true;
      killTree(child.pid);
    };
    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener("abort", onAbort, { once: true });
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      appendText(outDecoder.end());
      appendText(errDecoder.end());
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve({ exitCode, output, timedOut, cancelled, truncated });
    };
    child.on("error", (err) => {
      output += `\n[failed to start: ${err.message}]`;
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}
