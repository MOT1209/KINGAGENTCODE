// One guarded JSON GET for discovery and connection tests (main process only).
// - never follows redirects: a key must only reach the address the user configured;
// - caps the body size; times out; maps network failures to readable, key-free messages.
import { sanitizeErrorText, errorDetail } from "./freellmapi";
import { tm } from "./i18n";

export const MAX_JSON_BYTES = 20_000_000;

export class HttpJsonError extends Error {
  constructor(
    message: string,
    readonly httpStatus?: number,
    /** Sanitized server error text, used to classify the failure. */
    readonly detail = "",
    readonly network = false,
    readonly timeout = false,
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
  if (e?.name === "TimeoutError") return tm("main.net.timeout", { label, host, seconds: Math.round(timeoutMs / 1000) });
  const code = e?.cause?.code;
  if (code === "ECONNREFUSED") return tm("main.net.refused", { host });
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return tm("main.net.notFound", { host });
  if (code === "ECONNRESET") return tm("main.net.reset", { host });
  if (typeof code === "string" && /CERT|SSL|TLS/i.test(code)) return tm("main.net.tls", { host, code });
  return tm("main.net.cannotReach", { label, host, error: sanitizeErrorText(e?.cause?.message ?? e?.message ?? tm("main.net.unknownError")) });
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
      throw new HttpJsonError(tm("main.net.tooLarge", { label: o.label, mb: MAX_JSON_BYTES / 1_000_000 }), res.status);
    }
    text = await res.text();
    if (text.length > MAX_JSON_BYTES) throw new HttpJsonError(tm("main.net.tooLarge", { label: o.label, mb: MAX_JSON_BYTES / 1_000_000 }), res.status);
  } catch (err) {
    if (o.signal?.aborted || err instanceof HttpJsonError) throw err;
    throw new HttpJsonError(networkMessage(err, url, o.label, o.timeoutMs), undefined, "", true, (err as { name?: string })?.name === "TimeoutError");
  }
  if (res.status >= 300 && res.status < 400) {
    throw new HttpJsonError(
      tm("main.net.redirects", { label: o.label, status: res.status }),
      res.status,
    );
  }
  if (!res.ok) {
    const detail = sanitizeErrorText(errorDetail(text, secrets.find(Boolean)), secrets);
    throw new HttpJsonError(detail ? tm("main.net.httpDetail", { label: o.label, status: res.status, detail }) : tm("main.net.http", { label: o.label, status: res.status }), res.status, detail);
  }
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    throw new HttpJsonError(tm("main.net.notJson", { label: o.label }), res.status);
  }
}
