/**
 * Short conversation titles written by the session's own model after the first answer
 * ("Fix login redirect"), instead of the first 60 characters of the message.
 * One small request (no tools, at most 24 output tokens). Local agents (Claude Code CLI,
 * ACP) cannot be asked for a side request, so they keep the message-based title.
 */
import type { ProviderConfig } from "../../shared/types";
import { createProviderSession } from "./providers";
import type { OpenCodeModelResolver } from "./providers/opencode";
import type { FreeLlmModel } from "../../shared/freellmapi";

const SYSTEM =
  "You name conversations. Reply with a short title (2 to 6 words) for the user's request, in the same language as the request. No quotes, no punctuation at the end, no explanation.";

/** Cleans a model reply into a title, or null when nothing usable came back. */
export function cleanTitle(reply: string): string | null {
  let t = reply.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  t = t.split(/\r?\n/).find((l) => l.trim()) ?? "";
  t = t
    .replace(/^(title|العنوان|titel)\s*[:：]\s*/i, "")
    .replace(/^[\s"'“”«»`*#]+|[\s"'“”«»`*#.。!؟?:]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!t || t.length > 80) return t ? t.slice(0, 60).trim() : null;
  return t;
}

export function canTitle(cfg: ProviderConfig): boolean {
  return cfg.kind !== "claude-cli" && cfg.kind !== "acp-agent" && !!cfg.model;
}

export async function generateTitle(o: {
  cfg: ProviderConfig;
  apiKey: string | undefined;
  message: string;
  cwd: string;
  signal?: AbortSignal;
  openCodeModel?: OpenCodeModelResolver;
  freeLlmModel?: () => FreeLlmModel | undefined;
}): Promise<string | null> {
  if (!canTitle(o.cfg)) return null;
  const timeout = AbortSignal.timeout(20_000);
  const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout;
  const session = createProviderSession({ ...o.cfg, maxTokens: 24, disableAdaptiveThinking: true, effort: undefined }, o.apiKey, null, {
    openCodeModel: o.openCodeModel,
    freeLlmModel: o.freeLlmModel,
  });
  session.addUserMessage(o.message.slice(0, 2_000));
  let reply = "";
  try {
    await session.runTurn({
      system: SYSTEM,
      tools: [],
      cwd: o.cwd,
      signal,
      cb: { onText: (t) => (reply += t), onThinking: () => {}, onUsage: () => {}, onNotice: () => {} },
    });
  } finally {
    session.dispose?.();
  }
  return cleanTitle(reply);
}
