# Phase 5.1 — Windows 11 Validation (Gate H)

Machine: Windows 11 Pro 10.0.26300, Windows PowerShell 5.1, normal (non-elevated) user session. No real accounts, credentials or personal windows were operated; the target was a harmless test window (`tests/fixtures/uiaFixture.ps1`: a text box "Note", a button "Mark done", a label "State" and a password box "Secret"). Titles of the user's other windows seen in window lists are not recorded here.

## VERIFIED (executed, with results)

`KINGAGENT_LIVE_DESKTOP=1 npx vitest run tests/phase51Uia.live.test.ts` → **5 passed**, through the real persistent UIA helper and `WindowsDesktopAdapter` / `ComputerSession`:

| Capability | Evidence |
|---|---|
| Window discovery | Fixture found by title with HWND, PID > 0, process name `powershell`, rect |
| UI tree inspection | Real roles: `button` "Mark done", `edit` "Note", `edit` "Secret" with `isPassword: true` (client-side providers registered) |
| Click + verification | Approved click via the session returned `{ method: "invoke" }`; history recorded `verified` |
| Type + verification | `Hello (KingAgent) {x} 100%` typed (special characters escaped) and read back via ValuePattern → `{ verified: true }` |
| Password refusal in the helper | Typing into "Secret" → `password_field` |
| Identity check | Same HWND with a wrong PID → `identity_changed` |
| Key allowlist in the helper | `%{F4}` (Alt+F4) → `keys_not_allowed` |
| Cancellation | Aborting an in-flight call kills the helper (`cancelled`); the next call starts a fresh helper and works |
| Closed window | After the fixture exits → `window_gone` |

Earlier manual runs of the per-call helper on the same machine (before it was made persistent) also showed `{END}` being sent and the same refusals. Measured latency: first call ≈ 4.5–5.7 s (PowerShell + UIA start), later calls on the warm helper well under a second.

## NOT VERIFIED (not executed in this environment)

- **The Electron app end to end on Windows 11**: Computer panel, Refresh/Select/Capture through IPC, `desktopCapturer` window screenshots, the approval dialog for a real model's `computer_act`, and Global Stop from the panel. Covered by integration tests with a scripted desktop and the real permission gateway, but **not run in the app**: the machine did not have the memory to run the app alongside the build/test tooling.
- **Vision analysis with a real provider** (needs a configured image-capable model; not called to avoid using the user's keys/quota).
- **Packaged build** (`electron-builder --dir`, `check-packaged.mjs`): left to CI.
- Elevated target windows, multi-monitor/High-DPI scaling of the mouse fallback, Arabic/German Windows UI language.

Verdict for Gate H: **PARTIALLY VERIFIED**. The Windows automation layer is verified live; the full app flow on Windows 11 is NOT VERIFIED.
