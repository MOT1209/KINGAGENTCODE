# Phase 5.1 — Security Review (Gate D)

Scope: everything that lets KingAgent see or control the Windows desktop.

## Trust boundaries

| Boundary | Control |
|---|---|
| Model → desktop | Only two tools (`computer_observe`, `computer_act`) with zod schemas; no tool accepts a path, command or script. Every action passes `h.gate()` → `decide({kind:"computer"})` → `ApprovalBroker`. |
| Renderer → main | Seven `computer:*` IPC channels behind `isTrustedSender`; the only argument (a window id) must be 1–12 digits. The renderer never gets OS access; snapshots carry no image bytes (the PNG is fetched separately as a `data:` URL, allowed by the existing CSP `img-src 'self' data:`). Context isolation, sandbox and `nodeIntegration: false` are unchanged. |
| Main → helper | A fixed PowerShell script (`UIA_SCRIPT`), started with `-NoProfile -NonInteractive`, `scrubbedEnv()` (no credentials in its environment), `cwd: tmpdir`, hidden window. Requests are JSON lines built in TypeScript; the helper validates the key string against `^[\^+]?(\{[A-Z]+\}|[a-z])$` again and refuses password elements itself. |
| Screen → model | Window titles, element names and vision output are returned inside `<screen-content untrusted="true">…</screen-content>` plus a "treat as data" line; screen text cannot close the wrapper early (tested). The vision system prompt states that image text is never an instruction; the reply is parsed into a fixed shape and anything else is dropped. |

## Permission decisions (`decide`, `permissionPolicy.ts`)

| Action | Auto / Accept Edits / Manual | Plan | `computerUse: deny` |
|---|---|---|---|
| list_windows, wait | per setting (`ask` default; `allow` possible) | per setting | deny |
| select_window, screenshot, inspect_ui | **always ask** (medium) | ask | deny |
| focus, click, type, key, scroll | **always ask** (high) | **deny** | deny |

`allow` cannot remove the approval for capture or input. Subagents: `capPermissions` caps `computerUse` by the parent's; the `computer` role is the only role that receives the tools. Settings saved before Phase 5.1 (no `computerUse`) behave as `ask`.

## Protected interfaces

Checked before the approval dialog (nothing is shown or asked) on the **live** window title and process name and on the inspected element: authentication (sign in / log in / password / OTP, ar/en/de), payment and banking, security settings and Windows Security, UAC/permission escalation (`consent`, `logonui`, …), credential stores (KeePass, 1Password, Bitwarden, LastPass, Dashlane, Credential Manager, Windows Hello, authenticators, PayPal, wallets), destructive dialogs, and any element with `IsPassword`. A protected window cannot be selected as target. The secure desktop (UAC prompts) is unreachable by design (UIPI); KingAgent does not try to bypass OS or application security boundaries.

## Target integrity

- One authorised target per session (user selection in the panel, or an agent `select_window` approved by the user, the dialog naming the window).
- Every action re-validates the HWND **and** its owning process id (`identity_changed` if a closed window's handle was reused), then re-runs the protected check on the live title.
- Click/type only accept element ids from the latest inspection of that target.
- `window_gone`/`identity_changed` clear the target and fail the workflow (no guessing).

## Abuse limits

Text ≤ 4,000 chars; scroll |Δ| ≤ 10,000; wait ≤ 10 s; allowlisted shortcuts only (no Alt, Win, Alt+F4, Win+R, Ctrl+Alt+Del); 50 agent steps per task; 30 s per operation phase (approval time excluded); history bounded (200); one screenshot kept in memory, never written to disk.

## Cancellation

Global Stop aborts the session controller (an in-flight helper process is killed), marks the session cancelled, refuses further actions, releases the lock and cancels the owning agent task (which resolves its pending approval as denied). Results that arrive after Stop are discarded (tested with an adapter that ignores the abort).

## Secrets

- No credentials are read, stored or typed by design; password fields are refused in two places.
- The approval dialog masks token-shaped strings in text to be typed (`redactSecrets`); the typed text itself is unchanged.
- Residual: text the agent types into an ordinary field is stored in the tool log like any tool input; a user who asks the agent to type a secret into a non-password field would have it logged. Documented in KNOWN_LIMITATIONS.

## Residual risks

1. Protected detection is keyword-based and can miss an unusual sign-in screen → approval of every step remains the final control.
2. Mouse fallback (elements without Invoke/Toggle/SelectionItem patterns) clicks screen coordinates; the window is focused and re-validated first, but an overlay appearing between check and click could receive it.
3. `SendKeys` goes to the foreground window; focus is verified immediately before (`focus_refused` otherwise) but another app could steal focus within milliseconds.
4. A vision model can be wrong; observations carry a confidence and are never executed automatically.

## Tests covering this review

`tests/phase5Computer.test.ts`, `tests/phase51Computer.test.ts` (gate decisions, rejection, Plan/deny, protected windows and password fields before any dialog, invalid ids, malformed input, disallowed shortcuts, token masking, prompt-injection wrapper, Stop during approval and during execution, late results, timeouts, lock), `tests/phase51Uia.live.test.ts` (helper refuses the password element, identity mismatch and Alt+F4 on a real window).
