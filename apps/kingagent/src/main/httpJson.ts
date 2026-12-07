// One guarded JSON GET for discovery and connection tests (main process only).
// - never follows redirects: a key must only reach the address the user configured;
// - caps the body size; times out; maps network failures to readable, key-free messages.
import { sanitizeErrorText, errorDetail } from "./freellmapi";

export const MAX_JSON_BYTES = 20_000_000;

export class HttpJsonError extends Error {
  constructor(
    message: string,
    readonly httpStatus?: number,
    /** Sanitized server error text, used to classify the failure. */
    readonly detail = "",
    readonly network = false,
  ) {
    super(message);
    this.name = "HttpJsonError";
  }
}

export interface HttpJsonOptions {
  headers: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Secrets to strip from any text shown to the user. */
  secrets?: Array<string | undefined>;
  /** Name used in messages, e.g. "OpenCode Zen". */
  label: string;
}

export function networkMessage(err: unknown, url: string, label: string, timeoutMs: number): string {
  const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    /* keep url */
  }
  if (e?.name === "TimeoutError") return `${label} at ${host} did not answer within ${Math.round(timeoutMs / 1000)} s.`;
  const code = e?.cause?.code;
  if (code === "ECONNREFUSED") return `Nothing is listening at ${host}. Is the server running, and is the port right?`;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return `The host ${host} could not be found.`;
  if (code === "ECONNRESET") return `${host} closed the connection. Check the base URL (http vs https) and the port.`;
  if (typeof code === "string" && /CERT|SSL|TLS/i.test(code)) return `TLS certificate problem talking to ${host} (${code}).`;
  return `Cannot reach ${label} at ${host}: ${sanitizeErrorText(e?.cause?.message ?? e?.message ?? "unknown error")}`;
}

export async function getJson(url: string, o: HttpJsonOptions): Promise<{ status: number; body: unknown }> {
  const timeout = AbortSignal.timeout(o.timeoutMs);
  const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout;
  const secrets = o.secrets ?? [];
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, { headers: o.headers, signal, redirect: "manual" });
    if (Number(res.headers.get("content-length") ?? 0) > MAX_JSON_BYTES) {
      await res.body?.cancel().catch(() => {});
      throw new HttpJsonError(`${o.label} returned more than ${MAX_JSON_BYTES / 1_000_000} MB.`, res.status);
    }
    text = await res.text();
    if (text.length > MAX_JSON_BYTES) throw new HttpJsonError(`${o.label} returned more than ${MAX_JSON_BYTES / 1_000_000} MB.`, res.status);
  } catch (err) {
    if (o.signal?.aborted || err instanceof HttpJsonError) throw err;
    throw new HttpJsonError(networkMessage(err, url, o.label, o.timeoutMs), undefined, "", true);
  }
  if (res.status >= 300 && res.status < 400) {
    throw new HttpJsonError(
      `${o.label} redirects elsewhere (HTTP ${res.status}). Enter the final address as the base URL; KingAgent does not follow redirects with your key.`,
      res.status,
    );
  }
  if (!res.ok) {
    const detail = sanitizeErrorText(errorDetail(text, secrets.find(Boolean)), secrets);
    throw new HttpJsonError(`${o.label} returned HTTP ${res.status}.${detail ? ` ${detail}` : ""}`, res.status, detail);
  }
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    throw new HttpJsonError(`${o.label} did not return JSON.`, res.status);
  }
}
