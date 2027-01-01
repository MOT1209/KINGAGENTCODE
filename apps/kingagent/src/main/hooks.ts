/**
 * The user's hooks: commands from Settings that run around tool calls. They come from the app
 * settings only, never from project files, so opening a repository cannot make code run. The
 * tool's input arrives in environment variables and is never put into the command line.
 */
import type { ToolHook } from "../shared/types";
import { runShellCommand } from "./commandRunner";

const HOOK_TIMEOUT_MS = 60_000;

export interface HookResult {
  ok: boolean;
  command: string;
  output: string;
}

export async function runHooks(
  hooks: readonly ToolHook[] | undefined,
  event: ToolHook["event"],
  call: { name: string; input: unknown },
  cwd: string,
  signal: AbortSignal,
): Promise<HookResult[]> {
  const results: HookResult[] = [];
  for (const hook of hooks ?? []) {
    if (hook.event !== event || (hook.tool !== "*" && hook.tool !== call.name)) continue;
    const target = (call.input as { path?: unknown } | null)?.path;
    const r = await runShellCommand(hook.command, cwd, {
      signal,
      timeoutMs: HOOK_TIMEOUT_MS,
      env: {
        KINGAGENT_TOOL: call.name,
        KINGAGENT_PATH: typeof target === "string" ? target.slice(0, 1_000) : "",
        // Windows limits one variable to 32k characters.
        KINGAGENT_INPUT: (JSON.stringify(call.input) ?? "").slice(0, 8_000),
      },
    });
    const ok = r.exitCode === 0 && !r.timedOut;
    results.push({ ok, command: hook.command, output: r.output.trim().slice(-4_000) });
    // A block is final: later "before" hooks have nothing left to decide.
    if (event === "before" && !ok) break;
  }
  return results;
}
