/**
 * What a remote device may call. Every method maps to an existing IPC handler, so input is
 * validated by the same code as on the desktop. Anything not listed here does not exist for a
 * device (settings, keys, terminal, MCP, Git push, deleting conversations …).
 */
import type { RemoteScope } from "./devices";

type ModeCheck = { param: number };

export interface RemoteMethod {
  scope: RemoteScope;
  /** Index of a session id parameter that must belong to the open project. */
  session?: number;
  /** Index of a mode parameter: Accept Edits and Auto need the `mode:auto` scope. */
  mode?: ModeCheck;
}

export const REMOTE_METHODS: Readonly<Record<string, RemoteMethod>> = {
  "sessions:list": { scope: "sessions:read" },
  "sessions:load": { scope: "sessions:read", session: 0 },
  "approval:pending": { scope: "sessions:read" },
  "git:diff": { scope: "sessions:read" },
  "fs:findFiles": { scope: "chat:send" },
  "commands:list": { scope: "chat:send" },
  "skills:list": { scope: "chat:send" },
  "sessions:create": { scope: "chat:send", mode: { param: 0 } },
  "sessions:send": { scope: "chat:send", session: 0 },
  "sessions:cancel": { scope: "chat:send", session: 0 },
  "sessions:setMode": { scope: "chat:send", session: 0, mode: { param: 1 } },
  "sessions:approvePlan": { scope: "approvals:respond", session: 0, mode: { param: 1 } },
  "sessions:rejectPlan": { scope: "approvals:respond", session: 0 },
  "approval:respond": { scope: "approvals:respond" },
};

/** Events a device receives, by the scope it needs. Others (logs, terminal, MCP …) are never sent. */
export const REMOTE_EVENTS: Readonly<Record<string, RemoteScope>> = {
  "agent:event": "sessions:read",
  "approval:request": "sessions:read",
  "approval:resolved": "sessions:read",
};

const WIDE_MODES = new Set(["acceptEdits", "auto"]);

export type Denial = { code: "unknown_method" | "forbidden" | "not_in_project"; message: string };

/** Checks a call against the allowlist and the device's scopes. Returns null when allowed. */
export function checkCall(method: string, params: unknown[], scopes: readonly RemoteScope[], inProject: (sessionId: string) => boolean): Denial | null {
  const m = Object.hasOwn(REMOTE_METHODS, method) ? REMOTE_METHODS[method] : undefined;
  if (!m) return { code: "unknown_method", message: `Unknown method ${method}.` };
  if (!scopes.includes(m.scope)) return { code: "forbidden", message: `This device may not use ${method} (needs ${m.scope}).` };
  if (m.mode && WIDE_MODES.has(String(params[m.mode.param])) && !scopes.includes("mode:auto")) {
    return { code: "forbidden", message: "This device may not switch to Accept Edits or Auto (needs mode:auto)." };
  }
  if (m.session !== undefined) {
    const id = params[m.session];
    if (typeof id !== "string" || !inProject(id)) return { code: "not_in_project", message: "No such conversation in the open project." };
  }
  return null;
}
