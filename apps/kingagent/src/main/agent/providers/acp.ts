import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { execFile } from "node:child_process";
import spawn from "cross-spawn";
import { createTwoFilesPatch } from "diff";
import type { ProviderConfig } from "../../../shared/types";
import { tm } from "../../i18n";
import { safeCommand, taskkillPath } from "../../exeResolve";
import { ProviderError, type ExternalApproval, type ProviderSession, type TurnArgs, type TurnResult, type UserImage } from "./types";

/**
 * Agent Client Protocol (https://agentclientprotocol.com): JSON-RPC 2.0 over the
 * agent's stdio. KingAgent is the client: it starts the vendor's own agent
 * (Gemini CLI, Copilot CLI, Codex via codex-acp, Grok, Kimi, opencode, Qwen Code…),
 * which signs in with the user's own subscription. KingAgent never touches the
 * agent's credentials. Permission requests are routed to KingAgent's approvals.
 */

const PROTOCOL_VERSION = 1;
const REQUEST_TIMEOUT_MS = 120_000;

type Json = Record<string, unknown>;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer?: NodeJS.Timeout;
}

export class AcpRpcError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

/** Minimal JSON-RPC 2.0 peer over newline-delimited JSON. */
export class JsonRpcPeer {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private buffer = "";

  constructor(
    private readonly write: (line: string) => void,
    private readonly onRequest: (method: string, params: Json) => Promise<unknown>,
    private readonly onNotification: (method: string, params: Json) => void,
  ) {}

  feed(chunk: string): void {
    this.buffer += chunk;
    const lines = this.buffer.split(/\r?\n/);
    this.buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      let msg: Json;
      try {
        msg = JSON.parse(line) as Json;
      } catch {
        continue; // agents sometimes print logs to stdout
      }
      this.dispatch(msg);
    }
  }

  private dispatch(msg: Json): void {
    if (typeof msg.method === "string") {
      const params = (msg.params ?? {}) as Json;
      if (msg.id === undefined || msg.id === null) {
        this.onNotification(msg.method, params);
        return;
      }
      const id = msg.id;
      this.onRequest(msg.method, params).then(
        (result) => this.write(JSON.stringify({ jsonrpc: "2.0", id, result: result ?? null })),
        (err: Error) => {
          const code = err instanceof AcpRpcError ? err.code : -32603;
          this.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message: err.message } }));
        },
      );
      return;
    }
    if (typeof msg.id === "number") {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (p.timer) clearTimeout(p.timer);
      const error = msg.error as { message?: string; code?: number; data?: unknown } | undefined;
      if (error) p.reject(new AcpRpcError(error.message ?? "Agent error", error.code ?? -32603, error.data));
      else p.resolve(msg.result);
    }
  }

  request<T>(method: string, params: Json, timeoutMs: number | null = REQUEST_TIMEOUT_MS): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const entry: Pending = { resolve: resolve as (v: unknown) => void, reject };
      if (timeoutMs !== null) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new ProviderError(tm("main.acp.timeout", { method, seconds: Math.round(timeoutMs / 1000) }), "SERVICE_UNAVAILABLE"));
        }, timeoutMs);
      }
      this.pending.set(id, entry);
      this.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  notify(method: string, params: Json): void {
    this.write(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }

  failAll(err: Error): void {
    for (const [id, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(err);
      this.pending.delete(id);
    }
  }
}

interface ToolCallInfo {
  toolCallId?: string;
  title?: string;
  kind?: string;
  rawInput?: unknown;
  content?: Array<Record<string, unknown>>;
  locations?: unknown;
}

/** Which KingAgent permission category an ACP tool kind falls under. */
export function categoryForKind(kind: string | undefined): ExternalApproval["category"] {
  switch (kind) {
    case "edit":
    case "delete":
    case "move":
      return "writeFiles";
    case "execute":
      return "runCommands";
    case "read":
    case "search":
      return "readFiles";
    default:
      return "mcpTools";
  }
}

/** Build a KingAgent approval request from an ACP `session/request_permission` tool call. */
export function approvalFromToolCall(tc: ToolCallInfo, agentName: string): ExternalApproval {
  const diffs = (tc.content ?? [])
    .filter((c) => c.type === "diff")
    .map((c) =>
      createTwoFilesPatch(
        c.oldText == null ? "/dev/null" : `a/${String(c.path)}`,
        `b/${String(c.path)}`,
        String(c.oldText ?? ""),
        String(c.newText ?? ""),
        "",
        "",
        { context: 3 },
      ),
    );
  const raw = (tc.rawInput ?? {}) as Record<string, unknown>;
  const command = typeof raw.command === "string" ? raw.command : Array.isArray(raw.command) ? raw.command.join(" ") : undefined;
  // Every path the agent names: diff targets, reported locations and common input fields.
  const paths = [
    ...(tc.content ?? []).filter((c) => c.type === "diff" && typeof c.path === "string").map((c) => String(c.path)),
    ...(Array.isArray(tc.locations) ? tc.locations : []).map((l) => (l && typeof l === "object" ? (l as { path?: unknown }).path : undefined)).filter((p): p is string => typeof p === "string"),
    ...["path", "file_path", "filePath", "abs_path", "source", "destination", "target"].map((k) => raw[k]).filter((p): p is string => typeof p === "string"),
  ];
  return {
    category: categoryForKind(tc.kind),
    operation: tc.kind === "delete" || tc.kind === "move" ? tc.kind : tc.kind === "edit" ? "edit" : undefined,
    paths: [...new Set(paths)],
    title: `${agentName}: ${tc.title ?? tc.kind ?? tm("main.approval.toolCall")}`,
    detail: tc.kind ? tm("main.approval.acpAction", { agent: agentName, kind: tc.kind }) : tm("main.approval.acpTool", { agent: agentName }),
    command,
    diff: diffs.length ? diffs.join("") : undefined,
    args: diffs.length || command ? undefined : tc.rawInput,
  };
}

/** Pick the option id that matches the user's decision, preferring one-time grants. */
export function chooseOption(options: Array<{ optionId: string; kind?: string }>, approved: boolean): string | null {
  const order = approved ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
  for (const kind of order) {
    const o = options.find((x) => x.kind === kind);
    if (o) return o.optionId;
  }
  return null;
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => {
      const item = c as { type?: string; content?: { type?: string; text?: string }; path?: string };
      if (item.type === "content" && item.content?.type === "text") return item.content.text ?? "";
      if (item.type === "diff") return `[changed ${item.path ?? "file"}]`;
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

interface AcpState {
  sessionId?: string;
}

export class AcpAgentSession implements ProviderSession {
  readonly kind = "acp-agent" as const;
  readonly runsOwnTools = true;
  /** Checked against the agent's promptCapabilities.image when a turn starts. */
  readonly imageInput = true;
  private pendingImages: UserImage[] = [];
  private agentTakesImages = false;
  private readonly state: AcpState;
  private pendingPrompt = "";
  private child: ChildProcessWithoutNullStreams | null = null;
  private peer: JsonRpcPeer | null = null;
  private sessionId: string | null = null;
  private stderr = "";
  /** Routes session/update notifications to the turn currently running. */
  private turn: TurnArgs | null = null;
  private replaying = false;
  private readonly openTools = new Set<string>();

  constructor(
    private readonly cfg: ProviderConfig,
    state?: unknown,
  ) {
    this.state = { ...((state as AcpState) ?? {}) };
  }

  serialize(): unknown {
    return this.state;
  }

  addUserMessage(text: string, images: UserImage[] = []): void {
    this.pendingPrompt = text;
    this.pendingImages = images;
  }

  addToolResults(): void {
    /* The agent runs its own tools. */
  }

  dispose(): void {
    this.peer?.failAll(new ProviderError(tm("main.acp.stopped")));
    const pid = this.child?.pid;
    if (pid) {
      if (process.platform === "win32") execFile(taskkillPath(), ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => {});
      else this.child?.kill("SIGKILL");
    }
    this.child = null;
    this.peer = null;
    this.sessionId = null;
  }

  private agentName(): string {
    return this.cfg.label || this.cfg.command || "Agent";
  }

  /** Start the agent and open (or resume) a session. Returns true when an earlier session could not be resumed. */
  private async connect(cwd: string): Promise<boolean> {
    if (this.peer && this.sessionId) return false;
    const command = (this.cfg.command ?? "").trim();
    if (!command) throw new ProviderError(tm("main.acp.noCommand", { label: this.cfg.label }));
    // Resolved through PATH only: cross-spawn would look in the project folder first on Windows.
    const exe = safeCommand(command);
    if (!exe) throw new ProviderError(tm("main.exec.notFound", { command }));
    const child = spawn(exe, this.cfg.args ?? [], { cwd, env: process.env, windowsHide: true }) as unknown as ChildProcessWithoutNullStreams;
    this.child = child;
    this.stderr = "";
    const peer = new JsonRpcPeer(
      (line) => {
        if (!child.stdin.destroyed) child.stdin.write(line + "\n");
      },
      (method, params) => this.handleRequest(method, params),
      (method, params) => this.handleNotification(method, params),
    );
    this.peer = peer;
    const exited = new Promise<never>((_, reject) => {
      child.on("error", (err) => reject(new ProviderError(tm("main.acp.cannotStart", { command, error: err.message }))));
      child.on("exit", (code) => {
        const err = new ProviderError(tm("main.acp.exited", { agent: this.agentName(), code: String(code), stderr: this.stderr.trim().slice(-800) }));
        peer.failAll(err);
        if (this.peer === peer) {
          this.peer = null;
          this.sessionId = null;
        }
        reject(err);
      });
    });
    exited.catch(() => {});
    child.stdout.on("data", (c: Buffer) => peer.feed(c.toString("utf8")));
    child.stderr.on("data", (c: Buffer) => {
      this.stderr = (this.stderr + c.toString("utf8")).slice(-8000);
    });

    const init = await Promise.race([
      peer.request<Json>("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "KingAgent", version: "0.1.0" },
      }),
      exited,
    ]);
    const caps = (init?.agentCapabilities ?? {}) as { loadSession?: boolean; promptCapabilities?: { image?: boolean } };
    this.agentTakesImages = caps.promptCapabilities?.image === true;

    try {
      if (this.state.sessionId && caps.loadSession) {
        this.replaying = true; // session/load replays history as updates; don't show it twice
        try {
          await Promise.race([peer.request("session/load", { sessionId: this.state.sessionId, cwd, mcpServers: [] }), exited]);
          this.sessionId = this.state.sessionId;
          return false;
        } catch {
          /* fall through to a new session */
        } finally {
          this.replaying = false;
        }
      }
      const created = await Promise.race([peer.request<{ sessionId: string }>("session/new", { cwd, mcpServers: [] }), exited]);
      const lost = Boolean(this.state.sessionId);
      this.sessionId = created.sessionId;
      this.state.sessionId = created.sessionId;
      return lost;
    } catch (err) {
      // Agents describe how to sign in (e.g. "Run `opencode auth login` in the terminal").
      const authMethods = (init?.authMethods ?? []) as Array<{ name?: string; description?: string }>;
      const howTo = authMethods.map((m) => m.description || m.name).filter(Boolean).join("; ");
      if (err instanceof AcpRpcError && (err.code === -32000 || /auth/i.test(err.message))) {
        throw new ProviderError(tm("main.acp.signIn", { agent: this.agentName(), howTo: howTo || tm("main.acp.signInDefault") }), "INVALID_API_KEY");
      }
      if (err instanceof AcpRpcError) {
        // Many agents report a missing login or model as a generic internal error.
        throw new ProviderError(
          tm("main.acp.sessionFailed", { agent: this.agentName(), error: err.message, hint: howTo ? tm("main.acp.sessionFailedHint", { howTo }) : "" }),
        );
      }
      throw err;
    }
  }

  private async handleRequest(method: string, params: Json): Promise<unknown> {
    if (method === "session/request_permission") {
      const options = (params.options ?? []) as Array<{ optionId: string; kind?: string }>;
      const turn = this.turn;
      let approved = false;
      if (turn?.approve && !turn.signal.aborted) {
        const decision = await turn.approve(approvalFromToolCall((params.toolCall ?? {}) as ToolCallInfo, this.agentName()));
        approved = decision.approved && !turn.signal.aborted;
      }
      const id = chooseOption(options, approved);
      return id ? { outcome: { outcome: "selected", optionId: id } } : { outcome: { outcome: "cancelled" } };
    }
    // KingAgent advertises no fs/terminal capabilities, so anything else is unsupported.
    throw new AcpRpcError(`Method not supported by KingAgent: ${method}`, -32601);
  }

  private handleNotification(method: string, params: Json): void {
    if (method !== "session/update" || this.replaying) return;
    const turn = this.turn;
    if (!turn) return;
    const update = (params.update ?? {}) as Record<string, unknown>;
    const content = update.content as { type?: string; text?: string } | undefined;
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
        if (content?.type === "text" && content.text) turn.cb.onText(content.text);
        break;
      case "agent_thought_chunk":
        if (content?.type === "text" && content.text) turn.cb.onThinking(content.text);
        break;
      case "tool_call": {
        const id = String(update.toolCallId);
        this.openTools.add(id);
        turn.cb.onExternalTool?.({ phase: "start", id, name: String(update.title ?? update.kind ?? "tool"), input: update.rawInput ?? {} });
        if (update.status === "completed" || update.status === "failed") this.finishTool(update, turn);
        break;
      }
      case "tool_call_update":
        if (update.status === "completed" || update.status === "failed") this.finishTool(update, turn);
        break;
      case "plan": {
        const entries = (update.entries ?? []) as Array<{ content?: string; status?: string }>;
        if (entries.length) turn.cb.onThinking(`Plan:\n${entries.map((e) => `- [${e.status ?? ""}] ${e.content ?? ""}`).join("\n")}\n`);
        break;
      }
    }
  }

  private finishTool(update: Record<string, unknown>, turn: TurnArgs): void {
    const id = String(update.toolCallId);
    if (!this.openTools.delete(id)) return;
    const output = contentText(update.content) || (update.rawOutput !== undefined ? JSON.stringify(update.rawOutput) : "");
    turn.cb.onExternalTool?.({ phase: "end", id, name: "", output, isError: update.status === "failed" });
  }

  async runTurn(args: TurnArgs): Promise<TurnResult> {
    const { system, signal, cwd, cb } = args;
    const hadSession = Boolean(this.state.sessionId);
    const lostContext = await this.connect(cwd);
    if (lostContext) cb.onNotice("warn", tm("main.acp.lostContext", { agent: this.agentName() }));
    const peer = this.peer!;
    const sessionId = this.sessionId!;
    // KingAgent's workflow instructions lead the first prompt of an agent session.
    const isFirst = !hadSession || lostContext;
    const text = isFirst ? `${system}\n\n---\n\n${this.pendingPrompt}` : this.pendingPrompt;
    const images = this.pendingImages;
    this.pendingPrompt = "";
    this.pendingImages = [];
    if (images.length && !this.agentTakesImages) throw new ProviderError(tm("main.attach.agentNoImages", { agent: this.agentName() }));
    this.turn = args;
    const onAbort = () => {
      peer.notify("session/cancel", { sessionId });
      // Agents must answer the prompt with stopReason "cancelled"; stop them if they don't.
      setTimeout(() => {
        if (this.turn === args) this.dispose();
      }, 5_000);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const res = await peer.request<{ stopReason?: string }>("session/prompt", { sessionId, prompt: [...images.map((img) => ({ type: "image", mimeType: img.mediaType, data: img.data })), { type: "text", text }] }, null);
      for (const id of [...this.openTools]) {
        this.openTools.delete(id);
        cb.onExternalTool?.({ phase: "end", id, name: "", output: "", isError: false });
      }
      if (signal.aborted || res?.stopReason === "cancelled") throw new DOMException("Aborted", "AbortError");
      if (res?.stopReason === "max_tokens" || res?.stopReason === "max_turn_requests") return { stop: "max_tokens", toolCalls: [] };
      if (res?.stopReason === "refusal") return { stop: "refusal", toolCalls: [] };
      return { stop: "end", toolCalls: [] };
    } finally {
      signal.removeEventListener("abort", onAbort);
      this.turn = null;
    }
  }
}
