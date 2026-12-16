# Phase 5.2 — Permissions and Security Review (Gate E/F)

## Controls audited

| Control | State after 5.2 | Evidence |
| --- | --- | --- |
| Protected-window detection | Keyword patterns (ar/en/de) on the window title, app name, element name and role, plus `isPassword` fields. The check runs before approval **and again after approval** against the live window. | `policy.ts`, `session.ts checkLive`; test "window that turns into a sign-in prompt while the approval waits is blocked" |
| Permission enforcement | `decide()` covers four cases: `computerUse=deny` refuses everything; Plan mode refuses input; screenshots and input always ask in every mode; a subagent's permissions are capped at its parent's (`capPermissions`). Capability metadata can only restrict, never elevate. | `permissionPolicy.ts:341`, tests 5.1 + 5.2 registry test |
| Approval bound to one action | One `ApprovalBroker` id, answered once, for exactly that action. **New:** the approval is also bound to the target window object. If the user selects another window while the dialog is open, the action is refused (`target_changed`), and `perform()` acts on the approved window only. | `session.ts`; test "a window selected while an approval waits is not acted on" |
| Approval expiry | **New:** an answer that arrives more than 120 s after the request is refused (`approval_expired`). The session returns to idle and the user's target is kept. | `DEFAULT_LIMITS.approvalTtlMs`; TTL test |
| Action validation | Window id format, wait/scroll ranges, text length, shortcut allowlist, and element ids limited to those from the last inspection of the current window. Tool input is checked against a zod schema. | `policy.ts validateAction`, `computerTools.ts` |
| Target-window validation | Handle + process identity is re-checked before approval and before execution. A replaced or closed window ends the workflow and clears the target. | `session.ts guard/checkLive`, Phase 5 "identity changed" test |
| IPC sender validation | Every `handle()` checks `isTrustedSender` (main frame of the app window only). Computer IPC accepts only snapshot/refresh/select (validated id)/capture/stop/reset. The renderer cannot call `click`/`type`/`key`; those exist only as model tools behind the gate. | `ipc.ts:111,137,474` |
| Screenshot access | Captures need approval when the agent takes them; panel captures are the user's own action. Snapshots carry no image bytes; the image is fetched over trusted IPC. Vision sends the image only to the session's configured provider. | test "snapshots carry no image bytes" |
| Session isolation / concurrency | One owning agent session holds the lock and other sessions are refused (`busy`). Actions are serialized through one queue. The user's panel actions use the same queue, except target selection, which is now covered by the window binding. | `service.ts`, `session.ts run` |
| Late async results | **New:** a screenshot, UI inspection, evidence capture or vision result that arrives after Stop, or for a window that is no longer the target, is dropped. The post-action evidence capture no longer swallows a Stop: before 5.2 it reset the status to idle and reported success. | 5.2 race tests |
| PowerShell (UIA) helper lifecycle | One persistent helper, with serialized requests. Abort or timeout kills it, the next call restarts it, and `disposeUia()` runs on `before-quit`. | `uia.ts`; Gate D cleanup check |
| Logging / sensitive data | Typed text is masked with `redactSecrets` in the approval dialog. Vision provider errors are redacted and capped. Screen content reaches the model inside an untrusted wrapper. | `computerTools.ts`, `vision.ts` |

## Findings fixed in 5.2

These match audit A3–A9. The two highest were **A3** (an approval could be applied to a different window) and **A5** (a Stop during the evidence capture was swallowed). Independent-review mediums were also fixed and are listed in `PHASE_5_2_CODE_REVIEW.md`.

## Security assumptions

1. The renderer is trusted only as the app's own main frame. CDP/remote debugging is refused in packaged builds unless `KINGAGENT_DEVTOOLS=1` is set by the user, which the E2E harness uses explicitly.
2. Windows UI Automation reports truthful window titles and process ids for non-elevated windows.
3. The user reads the approval dialog. Approvals remain the final control, because keyword-based protection can miss an unusual sign-in screen.

## Remaining limitations

- Protected-screen detection is keyword-based. A sign-in page with an unusual title and no password field can pass the policy, so the approval dialog remains the final control.
- Text the agent types is recorded in the tool log like any tool input. It is masked only in the dialog, and only when it looks like a secret.
- A user re-selecting the same window while an agent approval is open makes that approval void (`target_changed`). This is intended, and the agent must ask again.
- `guard()` clears the target on a window-gone error even when the user meanwhile selected another window. This case is narrow, existed before 5.2 and is recorded in the code review.
