/** In-app update state, shared by the main process and the renderer. */
export type UpdateStatus =
  | { state: "idle" }
  | { state: "unsupported"; reason: string }
  | { state: "checking" }
  | { state: "up-to-date"; checkedAt: string }
  | { state: "available"; version: string; releaseDate?: string; notes?: string; checkedAt: string }
  | { state: "downloading"; version: string; percent: number }
  | { state: "downloaded"; version: string }
  | { state: "error"; message: string };

export const RELEASES_URL = "https://github.com/MOT1209/KINGAGENTCODE/releases";

/** Release notes arrive as HTML from GitHub; the UI shows plain text only (never injected as HTML). */
export function plainReleaseNotes(raw: unknown, max = 1500): string | undefined {
  const text = Array.isArray(raw)
    ? raw.map((n) => (n && typeof n === "object" && "note" in n ? String((n as { note: unknown }).note ?? "") : "")).join("\n")
    : typeof raw === "string"
      ? raw
      : "";
  let tagged = text
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|li|h\d)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ");
  // Until nothing changes, so no tag can be left over.
  for (let before = ""; before !== tagged; ) {
    before = tagged;
    tagged = tagged.replace(/<[^>]*>/g, "");
  }
  const plain = tagged
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!plain) return undefined;
  return plain.length > max ? `${plain.slice(0, max)}…` : plain;
}
