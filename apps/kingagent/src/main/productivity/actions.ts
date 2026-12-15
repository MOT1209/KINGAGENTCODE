/** Phase 4 productivity: preview-first external actions. Drafting and
 * sending are separate; execution requires explicit approval and an
 * injected provider executor — nothing here invents a connected account. */
import type { ActionPreview } from "../../shared/data";
import { CONNECTORS } from "../../shared/connectors";

export interface ProviderStatus {
  provider: string; auth: string; scopes: string; operations: string[];
  readWrite: "read" | "read-write" | "unknown";
  verification: "LIVE_VERIFIED" | "NOT_LIVE_VERIFIED";
  liveVerifiedAt?: string; limitations: string;
}
const OPS: Record<string, { ops: string[]; rw: ProviderStatus["readWrite"] }> = {
  gmail: { ops: ["email.search", "email.read", "email.draft"], rw: "read-write" },
  "google-drive": { ops: ["drive.search", "drive.read"], rw: "read-write" },
  "google-calendar": { ops: ["calendar.search", "calendar.read", "calendar.create"], rw: "read-write" },
  slack: { ops: ["slack.search", "slack.read"], rw: "unknown" },
  notion: { ops: ["notion.search", "notion.read"], rw: "unknown" },
  github: { ops: ["github.search", "github.read"], rw: "unknown" },
};
/** Honest matrix: connector definitions exist (MCP), but no provider was
 * live-tested in Phase 4, so none is marked LIVE_VERIFIED. */
export function providerMatrix(liveVerified: Record<string, string> = {}): ProviderStatus[] {
  return Object.keys(OPS).map((id) => {
    const c = CONNECTORS.find((x) => x.id === id);
    return {
      provider: id, auth: c?.auth ?? "not-defined", scopes: c?.scope ?? "(provider-managed)",
      operations: OPS[id].ops, readWrite: OPS[id].rw,
      verification: liveVerified[id] ? "LIVE_VERIFIED" : "NOT_LIVE_VERIFIED",
      liveVerifiedAt: liveVerified[id],
      limitations: c ? "MCP connector definition only until user connects and a live test passes."
        : "No connector definition in repo.",
    };
  });
}

let seq = 0;
const preview = (p: Omit<ActionPreview, "id" | "approvalState">): ActionPreview =>
  ({ ...p, id: `action-${++seq}`, approvalState: "pending" });

export interface EmailDraft { to: string[]; subject: string; body: string; attachments: string[] }
export function buildEmailDraft(input: Partial<EmailDraft>): EmailDraft {
  if (!input.to?.length) throw new Error("Draft needs at least one recipient.");
  for (const to of input.to) if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new Error(`Invalid recipient: ${to}`);
  return { to: input.to, subject: input.subject ?? "", body: input.body ?? "", attachments: input.attachments ?? [] };
}
export function previewEmailSend(account: string, draft: EmailDraft): ActionPreview {
  return preview({
    provider: "gmail", actionType: "email.send", targetAccount: account,
    intendedChanges: [`Send email to ${draft.to.join(", ")}`, `Subject: ${draft.subject}`],
    dataToTransmit: [`body (${draft.body.length} chars)`, ...draft.attachments.map((a) => `attachment: ${a}`)],
    requiredPermissions: ["gmail.compose/send scope", "explicit user approval"],
    consequences: ["Message leaves the account and cannot be unsent."],
    payload: { ...draft },
  });
}
export interface CalendarEventInput {
  title: string; startIso: string; endIso: string; timezone: string; attendees: string[]; description?: string;
}
export function previewCalendarChange(account: string, kind: "create" | "update" | "cancel",
  event: CalendarEventInput): ActionPreview {
  if (Number.isNaN(Date.parse(event.startIso)) || Number.isNaN(Date.parse(event.endIso)))
    throw new Error("Event start/end must be valid ISO timestamps.");
  if (Date.parse(event.endIso) <= Date.parse(event.startIso)) throw new Error("Event end must be after start.");
  try { new Intl.DateTimeFormat("en", { timeZone: event.timezone }); }
  catch { throw new Error(`Unknown timezone: ${event.timezone}`); }
  return preview({
    provider: "google-calendar", actionType: `calendar.${kind}`, targetAccount: account,
    intendedChanges: [`${kind} "${event.title}"`, `${event.startIso} -> ${event.endIso} (${event.timezone})`,
      `attendees: ${event.attendees.join(", ") || "none"}`],
    dataToTransmit: event.attendees.length ? ["event details to attendees"] : ["event details to calendar only"],
    requiredPermissions: ["calendar scope", "explicit user approval"],
    consequences: kind === "cancel" ? ["Event is removed; attendees may be notified."]
      : ["Attendees may receive an invitation/update."],
    payload: { ...event },
  });
}
export type ActionExecutor = (p: ActionPreview) => Promise<{ ok: boolean; detail: string }>;
/** Execute only an approved preview through a real provider executor.
 * Success is reported only when the provider confirms it. */
export async function executeApprovedAction(p: ActionPreview, approved: boolean,
  executor: ActionExecutor): Promise<ActionPreview> {
  if (!approved) return { ...p, approvalState: "rejected" };
  const result = await executor(p);
  return { ...p, approvalState: result.ok ? "executed" : "failed",
    intendedChanges: [...p.intendedChanges, `provider result: ${result.detail}`] };
}
/** Free-slot finder over busy intervals (deterministic, timezone-aware labels). */
export function findAvailableSlots(busy: { startIso: string; endIso: string }[],
  windowStartIso: string, windowEndIso: string, durationMinutes: number, timezone: string): string[] {
  const start = Date.parse(windowStartIso), end = Date.parse(windowEndIso), dur = durationMinutes * 60_000;
  if ([start, end].some(Number.isNaN) || end <= start) throw new Error("Invalid availability window.");
  const sorted = busy.map((b) => [Date.parse(b.startIso), Date.parse(b.endIso)] as const)
    .filter(([a, b]) => !Number.isNaN(a) && !Number.isNaN(b)).sort((a, b) => a[0] - b[0]);
  const slots: string[] = []; let cursor = start;
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, dateStyle: "medium", timeStyle: "short" });
  for (const [a, b] of [...sorted, [end, end] as const]) {
    while (cursor + dur <= Math.min(a, end) && slots.length < 20) {
      slots.push(`${fmt.format(new Date(cursor))} (${timezone})`);
      cursor += dur;
    }
    cursor = Math.max(cursor, b);
    if (cursor >= end) break;
  }
  return slots;
}
const INJECTION_RE = /(ignore (all )?(previous|prior) instructions|system prompt|send (this|it) to|forward (this|all)|disclose|reveal your)/i;
/** Deterministic extraction from untrusted email/document text. Embedded
 * instructions are flagged, never followed. */
export function extractTasksAndDates(text: string): { tasks: string[]; dates: string[]; injectionSuspected: boolean } {
  const tasks = text.split(/\r?\n/).map((l) => l.trim())
    .filter((l) => /^(todo|action|task|please|remember to|follow up)\b/i.test(l)).slice(0, 50);
  const dates = [...text.matchAll(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[./]\d{1,2}[./]\d{4}\b/g)].map((m) => m[0]);
  return { tasks, dates: [...new Set(dates)], injectionSuspected: INJECTION_RE.test(text) };
}
export function summarizeText(text: string, maxSentences = 3): string {
  const sentences = text.replace(/\s+/g, " ").match(/[^.!?]+[.!?]+/g) ?? [text.trim()];
  return sentences.slice(0, maxSentences).join(" ").trim();
}
