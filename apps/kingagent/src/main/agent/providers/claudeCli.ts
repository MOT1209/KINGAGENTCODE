import { spawn, execFile } from "node:child_process";
import type { ProviderConfig } from "../../../shared/types";
import { tm } from "../../i18n";
import { isSafeCliPath } from "../../settings";
import { ProviderError, type ProviderSession, type TurnArgs, type TurnResult } from "./types";

interface CliState {
  sessionId?: string;
}

const SAFE_ARG = /^[\w.:\-/]+$/;
const CLI_MODES = new Set(["default", "acceptEdits", "plan"]);

/**
 * On Windows the CLI starts through cmd.exe (it is a .cmd shim), which splits an
 * unquoted path at spaces ("C:\Program Files\..."). The path was checked by
 * isSafeCliPath, so wrapping it in quotes is enough.
 */
export function cliCommand(path: string, windows: boolean): string {
  return windows && /\s|[()]/.test(path) ? `"${path}"` : path;
}

/** Map one stream-json line from `claude -p` onto KingAgent callbacks. */
export function handleCliEvent(
  line: string,
  cb: TurnArgs["cb"],
): { sessionId?: string; result?: { isError: boolean; text: string } } {
  let ev: Record<string, unknown>;
  try {
    ev = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return {};
  }
  const sessionId = typeof ev.session_id === "string" ? ev.session_id : undefined;
  const message = ev.message as { content?: unknown[] } | undefined;
  if (ev.type === "assistant" && Array.isArray(message?.content)) {
    for (const block of message.content as Array<Record<string, unknown>>) {
      if (block.type === "text" && typeof block.text === "string") cb.onText(block.text + "\n");
      else if (block.type === "thinking" && typeof block.thinking === "string") cb.onThinking(block.thinking);
      else if (block.type === "tool_use") {
        cb.onExternalTool?.({ phase: "start", id: String(block.id), name: String(block.name), input: block.input });
      }
    }
  } else if (ev.type === "user" && Array.isArray(message?.content)) {
    for (const block of message.content as Array<Record<string, unknown>>) {
      if (block.type !== "tool_result") continue;
      const content = block.content;
      const text = Array.isArray(content)
        ? content.map((c) => (c as { text?: string }).text ?? "").join("\n")
        : String(content ?? "");
      cb.onExternalTool?.({
        phase: "end",
        id: String(block.tool_use_id),
        name: "",
        output: text,
        isError: block.is_error === true,
      });
    }
  } else if (ev.type === "result") {
    const usage = ev.usage as { input_tokens?: number; output_tokens?: number } | undefined;
    if (usage) cb.onUsage(usage.input_tokens ?? 0, usage.output_tokens ?? 0);
    return { sessionId, result: { isError: ev.is_error === true, text: typeof ev.result === "string" ? ev.result : "" } };
  }
  return { sessionId };
}

/**
 * Claude Code CLI in headless mode (`claude -p --output-format stream-json`).
 * Claude Code runs its own tools under its own `--permission-mode`; KingAgent shows them.
 */
export class ClaudeCliSession implements ProviderSession {
  readonly kind = "claude-cli" as const;
  readonly runsOwnTools = true;
  private readonly state: CliState;
  private pendingPrompt = "";

  constructor(
    private readonly cfg: ProviderConfig,
    state?: unknown,
  ) {
    this.state = { ...((state as CliState) ?? {}) };
  }

  serialize(): unknown {
    return this.state;
  }

  addUserMessage(text: string): void {
    this.pendingPrompt = text;
  }

  addToolResults(): void {
    /* Claude Code executes its own tools. */
  }

  runTurn({ system, signal, cwd, cb }: TurnArgs): Promise<TurnResult> {
    if (this.cfg.cliPath && !isSafeCliPath(this.cfg.cliPath)) throw new ProviderError(tm("main.provider.cliBadPath"));
    const exe = cliCommand(this.cfg.cliPath || "claude", process.platform === "win32");
    const args = ["-p", "--output-format", "stream-json", "--verbose"];
    const mode = this.cfg.cliPermissionMode ?? "default";
    if (!CLI_MODES.has(mode)) throw new ProviderError(tm("main.provider.cliBadPath"));
    args.push("--permission-mode", mode);
    if (this.cfg.model) {
      if (!SAFE_ARG.test(this.cfg.model)) throw new ProviderError(tm("main.provider.cliBadModel"));
      args.push("--model", this.cfg.model);
    }
    if (this.state.sessionId) {
      if (!SAFE_ARG.test(this.state.sessionId)) throw new ProviderError(tm("main.provider.cliBadSession"));
      args.push("--resume", this.state.sessionId);
    }
    // KingAgent's workflow instructions lead the first prompt of a conversation.
    const prompt = this.state.sessionId ? this.pendingPrompt : `${system}\n\n---\n\n${this.pendingPrompt}`;
    this.pendingPrompt = "";

    return new Promise((resolve, reject) => {
      // The prompt goes to stdin; only fixed, validated arguments reach the command line.
      const child = spawn(exe, args, { cwd, shell: process.platform === "win32", windowsHide: true, env: process.env });
      let buffer = "";
      let stderr = "";
      let final: { isError: boolean; text: string } | undefined;
      const onAbort = () => {
        if (process.platform === "win32" && child.pid) {
          execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
        } else child.kill("SIGKILL");
      };
      signal.addEventListener("abort", onAbort, { once: true });
      child.stdout.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const out = handleCliEvent(line, cb);
          if (out.sessionId) this.state.sessionId = out.sessionId;
          if (out.result) final = out.result;
        }
      });
      child.stderr.on("data", (c: Buffer) => {
        stderr = (stderr + c.toString("utf8")).slice(-4000);
      });
      child.on("error", (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(new ProviderError(tm("main.provider.cliCannotStart", { exe, error: err.message })));
      });
      child.on("close", (code) => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) return reject(new DOMException("Aborted", "AbortError"));
        if (final?.isError) return reject(new ProviderError(tm("main.provider.cliReported", { error: final.text || stderr })));
        if (code !== 0 && !final) return reject(new ProviderError(tm("main.provider.cliExited", { code: String(code), stderr: stderr.trim() })));
        resolve({ stop: "end", toolCalls: [] });
      });
      child.stdin.end(prompt, "utf8");
    });
  }
}
