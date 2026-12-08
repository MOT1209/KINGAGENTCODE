// Rules for remote (HTTP) MCP servers, shared by the main process and the UI.

export type McpUrlCheck = { ok: true; url: string } | { ok: false; reason: "empty" | "invalid" | "scheme" | "credentials" };

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * A remote MCP endpoint must use https://. Plain http:// is accepted only for a
 * server on this computer (localhost, 127.0.0.1, ::1), where nothing crosses the
 * network. User names and passwords inside the URL are refused: credentials go
 * in headers, which are stored encrypted.
 */
export function checkMcpUrl(raw: unknown): McpUrlCheck {
  if (typeof raw !== "string" || raw.trim() === "") return { ok: false, reason: "empty" };
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (u.username || u.password) return { ok: false, reason: "credentials" };
  if (u.protocol === "https:") return { ok: true, url: u.toString() };
  if (u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) return { ok: true, url: u.toString() };
  return { ok: false, reason: u.protocol === "http:" ? "scheme" : "invalid" };
}

/** RFC 9110 token characters: what a header name may contain. */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/;

/** Headers KingAgent sets itself; a configured value would break the protocol. */
const RESERVED_HEADERS = new Set(["host", "content-length", "content-type", "accept", "connection", "transfer-encoding", "mcp-session-id", "mcp-protocol-version"]);

export function isValidHeaderName(name: string): boolean {
  return HEADER_NAME.test(name) && !RESERVED_HEADERS.has(name.toLowerCase());
}

export function isValidHeaderValue(value: string): boolean {
  return value.length <= 8192 && !/[\r\n\0]/.test(value);
}

/** Keep only well-formed headers. */
export function cleanHeaders(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "string") continue;
    const name = k.trim();
    if (isValidHeaderName(name) && isValidHeaderValue(v)) out[name] = v;
  }
  return out;
}

/** "Name: value" per line, as typed in Settings. Lines without a colon are skipped. */
export function parseHeaderLines(text: string): Record<string, string> {
  const raw: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) raw[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return cleanHeaders(raw);
}

export function formatHeaderLines(headers: Record<string, string> | undefined): string {
  return Object.entries(headers ?? {})
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}
