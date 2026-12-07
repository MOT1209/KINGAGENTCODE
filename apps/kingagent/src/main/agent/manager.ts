import type {
  AgentEvent,
  AgentStatus,
  ProviderConfig,
  SessionMode,
  SessionRecord,
  Settings,
  TranscriptItem,
} from "../../shared/types";
import { MCP_TOOL_BUDGET, REA_CORE_TOOLS, REA_SERVER_ID } from "../../rea/shared/reaConfig";
import type { FreeLlmModel } from "../../shared/freellmapi";
import type { CatalogModel } from "../../shared/modelCatalog";
import type { ApprovalBroker } from "../approvals";
import type { McpManager } from "../mcp/manager";
import type { SessionStore } from "../sessions";
import type { ToolLog } from "../toolLog";
import { summarizeProject } from "../workspace";
import { createProviderSession } from "./providers";
import { ProviderError, type ExternalApproval, type ProviderSession, type ToolResult } from "./providers/types";
import { buildSystemPrompt } from "./systemPrompt";
import { resolveAgentLang, resolveLang } from "../../shared/i18n";
import { executeTool, toolSpecsFor } from "./tools";

const MAX_TURNS = 80;

interface Live {
  record: SessionRecord;
  provider: ProviderSession | null;
  providerFingerprint: string;
  abort: AbortController | null;
}

export interface AgentDeps {
  sessions: SessionStore;
  approvals: ApprovalBroker;
  log: ToolLog;
  mcp: McpManager;
  getSettings: () => Settings;
  /** OS locale, for the "system" interface language (defaults to English). */
  systemLocale?: () => string;
  getSecret: (providerId: string) => string | undefined;
  /** FreeLLMAPI: cached catalog entry of the provider's selected model (capabilities). */
  freeLlmModel?: (cfg: ProviderConfig) => FreeLlmModel | undefined;
  /** OpenCode Zen / Go: catalog entry of the provider's selected model (cache, else fetched). */
  openCodeModel?: (cfg: ProviderConfig, signal: AbortSignal) => Promise<CatalogModel | undefined>;
  emit: (event: AgentEvent) => void;
}

const now = () => new Date().toISOString();

function providerFingerprint(cfg: ProviderConfig): string {
  return JSON.stringify(cfg);
}

/** Runs agent sessions: provider turns, tool execution, transcript, persistence. */
export class AgentManager {
  private readonly live = new Map<string, Live>();

  constructor(private readonly deps: AgentDeps) {}

  private get(id: string): Live {
    let l = this.live.get(id);
    if (!l) {
      const record = this.deps.sessions.load(id);
      if (!record) throw new Error("Session not found.");
      l = { record, provider: null, providerFingerprint: "", abort: null };
      this.live.set(id, l);
    }
    return l;
  }

  create(projectPath: string, mode: SessionMode): SessionRecord {
    const record = this.deps.sessions.create(projectPath, this.deps.getSettings().activeProviderId, mode);
    this.live.set(record.id, { record, provider: null, providerFingerprint: "", abort: null });
    return record;
  }

  load(id: string): SessionRecord {
    return this.get(id).record;
  }

  isRunning(id: string): boolean {
    return Boolean(this.live.get(id)?.abort);
  }

  setMode(id: string, mode: SessionMode): SessionRecord {
    const l = this.get(id);
    l.record.mode = mode;
    this.deps.sessions.save(l.record);
    return l.record;
  }

  delete(id: string): void {
    this.cancel(id);
    this.live.get(id)?.provider?.dispose?.();
    this.live.delete(id);
    this.deps.sessions.delete(id);
  }

  cancel(id: string): void {
    this.live.get(id)?.abort?.abort();
  }

  cancelAll(): void {
    for (const l of this.live.values()) {
      l.abort?.abort();
      l.provider?.dispose?.();
    }
  }

  /** Permission check + approval dialog for agents that run their own tools (ACP). */
  private externalApproval(l: Live, signal: AbortSignal) {
    return async (req: ExternalApproval): Promise<{ approved: boolean; feedback?: string }> => {
      if (l.record.mode === "plan" && req.category !== "readFiles") {
        return { approved: false, feedback: "Plan mode is read-only." };
      }
      const mode = this.deps.getSettings().permissions[req.category];
      if (mode === "allow") return { approved: true };
      if (mode === "deny") return { approved: false, feedback: "Blocked by KingAgent permission settings." };
      this.status(l, "awaiting-approval");
      const res = await this.deps.approvals.request(
        {
          kind: req.category === "writeFiles" ? "write" : req.category === "runCommands" ? "command" : "mcp",
          title: req.title,
          detail: req.detail,
          diff: req.diff,
          command: req.command,
          cwd: req.command ? l.record.projectPath : undefined,
          tool: req.category === "mcpTools" || req.category === "readFiles" ? req.title : undefined,
          args: req.args,
        },
        signal,
      );
      this.status(l, "running-tool");
      return { approved: res.approved, feedback: res.feedback };
    };
  }

  private push(l: Live, item: TranscriptItem): number {
    l.record.transcript.push(item);
    const index = l.record.transcript.length - 1;
    this.deps.emit({ type: "transcript", sessionId: l.record.id, item, index });
    return index;
  }

  private update(l: Live, index: number, item: TranscriptItem): void {
    l.record.transcript[index] = item;
    this.deps.emit({ type: "transcript", sessionId: l.record.id, item, index });
  }

  private status(l: Live, status: AgentStatus): void {
    this.deps.emit({ type: "status", sessionId: l.record.id, status });
  }

  private notice(l: Live, level: "info" | "warn" | "error", text: string): void {
    this.push(l, { kind: "notice", level, text, at: now() });
  }

  /** Build (or reuse) the provider session for the currently selected provider. */
  private ensureProvider(l: Live): ProviderSession {
    const settings = this.deps.getSettings();
    const cfg = settings.providers.find((p) => p.id === settings.activeProviderId);
    if (!cfg) throw new ProviderError("No AI provider is selected. Choose one in Settings → Providers.");
    if (cfg.disabled) throw new ProviderError(`"${cfg.label}" is disabled. Enable it or choose another provider in Settings → Providers.`);
    const fp = providerFingerprint(cfg);
    if (l.provider && l.providerFingerprint === fp) return l.provider;
    if (l.provider) {
      l.record.native = { kind: l.provider.kind, state: l.provider.serialize() };
      l.provider.dispose?.();
    }
    if (l.record.native && l.record.native.kind !== cfg.kind && l.record.transcript.length) {
      this.notice(
        l,
        "warn",
        `Switched provider to ${cfg.label}. Earlier messages stay visible but are not sent to the new provider.`,
      );
    }
    l.provider = createProviderSession(cfg, this.deps.getSecret(cfg.id), l.record.native, {
      freeLlmModel: this.deps.freeLlmModel ? () => this.deps.freeLlmModel!(cfg) : undefined,
      openCodeModel: this.deps.openCodeModel ? (signal) => this.deps.openCodeModel!(cfg, signal) : undefined,
      sessionId: l.record.id,
    });
    l.providerFingerprint = fp;
    l.record.providerId = cfg.id;
    return l.provider;
  }

  async send(id: string, text: string): Promise<void> {
    const l = this.get(id);
    if (l.abort) throw new Error("The agent is already working in this session.");
    const abort = new AbortController();
    l.abort = abort;
    const signal = abort.signal;
    if (l.record.title === "New session") l.record.title = text.replace(/\s+/g, " ").slice(0, 60);
    this.push(l, { kind: "user", text, at: now() });
    this.status(l, "thinking");
    let reason = "completed";
    try {
      const provider = this.ensureProvider(l);
      provider.addUserMessage(text);
      const summary = await summarizeProject(l.record.projectPath);

      let budgetNoticeShown = false;
      let trimNoticeShown = false;
      const providerCfg = this.deps.getSettings().providers.find((p) => p.id === l.record.providerId);
      // Keep the history within ~70% of the context window; the rest is for the system prompt, tools and output.
      const historyBudget = Math.floor((providerCfg?.contextLimit ?? 0) * 0.7);
      for (let turn = 0; turn < MAX_TURNS; turn++) {
        let mcpTools = provider.runsOwnTools ? [] : this.deps.mcp.agentTools();
        if (provider.kind !== "anthropic" && mcpTools.length > MCP_TOOL_BUDGET) {
          // No server-side tool search here: offer REA's entry-point tools only.
          mcpTools = mcpTools.filter((t) => t.serverId !== REA_SERVER_ID || REA_CORE_TOOLS.includes(t.toolName));
          if (!budgetNoticeShown) {
            budgetNoticeShown = true;
            this.notice(l, "info", `This provider gets ${mcpTools.length} MCP tools (REA core set) to keep requests small.`);
          }
        }
        const prefs = this.deps.getSettings();
        const system = buildSystemPrompt({
          replyLanguage: resolveAgentLang(prefs.agentLanguage, resolveLang(prefs.language, this.deps.systemLocale?.())),
          summary,
          mode: l.record.mode,
          reaAvailable: mcpTools.some((t) => t.serverId === REA_SERVER_ID),
          runsOwnTools: provider.runsOwnTools,
          platform: process.platform,
        });
        const tools = provider.runsOwnTools ? [] : toolSpecsFor(l.record.mode, mcpTools);
        if (historyBudget > 0 && provider.trimHistory) {
          const trimmed = provider.trimHistory(historyBudget);
          if (trimmed > 0 && !trimNoticeShown) {
            trimNoticeShown = true;
            this.notice(l, "info", `Shortened ${trimmed} older tool output(s) to stay within the model's context window.`);
          }
        }
        let textIndex = -1;
        let thinkingIndex = -1;
        const externalTools = new Map<string, number>();
        this.status(l, "thinking");

        const result = await provider.runTurn({
          system,
          tools,
          signal,
          cwd: l.record.projectPath,
          approve: this.externalApproval(l, signal),
          cb: {
            onText: (delta) => {
              if (textIndex < 0) textIndex = this.push(l, { kind: "assistant", text: "", at: now() });
              const item = l.record.transcript[textIndex] as Extract<TranscriptItem, { kind: "assistant" }>;
              item.text += delta;
              this.deps.emit({ type: "delta", sessionId: id, index: textIndex, text: delta });
            },
            onThinking: (delta) => {
              if (thinkingIndex < 0) thinkingIndex = this.push(l, { kind: "thinking", text: "", at: now() });
              const item = l.record.transcript[thinkingIndex] as Extract<TranscriptItem, { kind: "thinking" }>;
              item.text += delta;
              this.deps.emit({ type: "delta", sessionId: id, index: thinkingIndex, text: delta });
            },
            onUsage: (inputTokens, outputTokens) => {
              const u = l.record.usage ?? { input: 0, output: 0 };
              l.record.usage = { input: u.input + inputTokens, output: u.output + outputTokens };
              this.deps.emit({ type: "usage", sessionId: id, inputTokens, outputTokens });
            },
            onNotice: (level, noticeText) => this.notice(l, level, noticeText),
            onExternalTool: (ev) => {
              if (ev.phase === "start") {
                externalTools.set(
                  ev.id,
                  this.push(l, { kind: "tool", id: ev.id, name: ev.name, input: ev.input, status: "running", at: now() }),
                );
                textIndex = -1;
                return;
              }
              const idx = externalTools.get(ev.id);
              if (idx === undefined) return;
              const prev = l.record.transcript[idx] as Extract<TranscriptItem, { kind: "tool" }>;
              this.update(l, idx, { ...prev, status: ev.isError ? "error" : "ok", output: ev.output });
              this.deps.log.record({
                source: "claude-cli",
                tool: prev.name,
                input: prev.input,
                ok: !ev.isError,
                approved: null,
                output: ev.output ?? "",
                durationMs: 0,
              });
            },
          },
        });

        if (result.stop === "continue") continue;
        if (result.stop === "refusal") {
          this.notice(l, "warn", `The model declined this request${result.detail ? ` (${result.detail})` : ""}.`);
          reason = "refusal";
          break;
        }
        if (result.stop === "max_tokens") {
          this.notice(l, "warn", "The response hit the output token limit. Ask the agent to continue, or raise Max tokens in Settings.");
          reason = "max_tokens";
          break;
        }
        if (result.stop === "end") break;

        // tool_use: run sequentially so approvals arrive one at a time and in order.
        const results: ToolResult[] = [];
        for (const call of result.toolCalls) {
          if (signal.aborted) {
            results.push({ id: call.id, content: "Task was cancelled.", isError: true });
            continue;
          }
          const idx = this.push(l, { kind: "tool", id: call.id, name: call.name, input: call.input, status: "running", at: now() });
          this.status(l, "running-tool");
          const settings = this.deps.getSettings();
          const outcome = await executeTool(
            call,
            {
              root: l.record.projectPath,
              mode: l.record.mode,
              permissions: settings.permissions,
              approvals: this.deps.approvals,
              log: this.deps.log,
              mcp: this.deps.mcp,
              signal,
            },
            mcpTools,
          );
          this.update(l, idx, {
            kind: "tool",
            id: call.id,
            name: call.name,
            input: call.input,
            status: outcome.status,
            output: outcome.content,
            at: now(),
          });
          results.push({ id: call.id, content: outcome.content, isError: outcome.isError });
        }
        provider.addToolResults(results);
        if (signal.aborted) break;
        if (turn === MAX_TURNS - 1) {
          this.notice(l, "warn", `Stopped after ${MAX_TURNS} agent turns. Send a message to continue.`);
          reason = "turn_limit";
        }
      }
      if (signal.aborted) {
        reason = "cancelled";
        this.notice(l, "info", "Task cancelled.");
      }
    } catch (err) {
      if (signal.aborted) {
        reason = "cancelled";
        this.notice(l, "info", "Task cancelled.");
      } else {
        reason = "error";
        this.notice(l, "error", (err as Error).message || String(err));
      }
    } finally {
      l.abort = null;
      if (l.provider) l.record.native = { kind: l.provider.kind, state: l.provider.serialize() };
      this.deps.sessions.save(l.record);
      this.status(l, reason === "error" ? "error" : "idle");
      this.deps.emit({ type: "done", sessionId: id, reason });
    }
  }
}
