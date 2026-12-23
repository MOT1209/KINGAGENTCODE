/**
 * Which provider failures are temporary. Providers mark them on the ProviderError; the agent
 * loop (manager.ts) waits and asks the same turn again. History changes only after a complete
 * answer, so repeating a turn is safe for every provider whose tools KingAgent runs itself.
 */
import { tm } from "../../i18n";
import { ProviderError } from "./types";
import { splitSse } from "./sse";

/** Waits before the 2nd, 3rd … attempt of one turn. */
export const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000];
/** A server that asks for a longer wait ends the task with its message instead. */
export const MAX_RETRY_WAIT_MS = 120_000;

/** Used-up credit is reported as 429 too, but waiting does not help. */
const NO_CREDIT = /insufficient_quota|billing|\bcredits?\b|current quota/i;
/** Nobody answered at this address: a typo or a stopped server, unless it answered before. */
const NOBODY_THERE = new Set(["ENOTFOUND", "ECONNREFUSED"]);
/** The connection was cut or timed out. Certificate and protocol errors are not in the list. */
const CUT = /^(ECONNRESET|ECONNABORTED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|UND_ERR_(SOCKET|CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT))$/;

export function isTemporaryHttp(status: number, text = ""): boolean {
  if (status === 429) return !NO_CREDIT.test(text);
  return status === 408 || status === 500 || status === 502 || status === 503 || status === 504 || status === 529;
}

export function retryAfterMs(headers: Headers | undefined): number | undefined {
  const raw = headers?.get("retry-after");
  if (!raw) return undefined;
  const ms = /^\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) * 1000 : Date.parse(raw) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

export function markHttp(err: ProviderError, status: number, text: string, headers: Headers | undefined): ProviderError {
  if (isTemporaryHttp(status, text)) {
    err.retry = "yes";
    err.retryAfterMs = retryAfterMs(headers);
  }
  return err;
}

export function markConnection(err: ProviderError, cause: unknown): ProviderError {
  for (let e = cause as { code?: unknown; cause?: unknown } | undefined, depth = 0; e && depth < 5; e = e.cause as typeof e, depth++) {
    const code = String(e.code ?? "");
    if (CUT.test(code)) err.retry = "yes";
    else if (NOBODY_THERE.has(code)) err.retry = "if-reached";
  }
  return err;
}

/** The answer stopped before its end marker. */
export function brokenOff(label: string): ProviderError {
  const err = new ProviderError(tm("main.provider.brokenOff", { label }), "SERVICE_UNAVAILABLE");
  err.retry = "yes";
  return err;
}

/** The `data:` payloads of a streamed response; a cut connection becomes a temporary error. */
export async function* readSse(res: Response, label: string, signal: AbortSignal): AsyncGenerator<string> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      let part: Awaited<ReturnType<typeof reader.read>>;
      try {
        part = await reader.read();
      } catch (err) {
        if (signal.aborted) throw err;
        throw brokenOff(label);
      }
      // The last line may come without a line break.
      buffer += part.done ? "\n" : decoder.decode(part.value, { stream: true });
      const { events, rest } = splitSse(buffer);
      buffer = rest;
      yield* events;
      if (part.done) return;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Resolves after `ms`, or at once when the task is cancelled. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    signal.addEventListener("abort", end, { once: true });
  });
}
