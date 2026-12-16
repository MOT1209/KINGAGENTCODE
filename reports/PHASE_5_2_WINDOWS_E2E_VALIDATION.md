# Phase 5.2 — Windows 11 End-to-End Validation (Gate D)

**Environment:** Windows 11 Pro 10.0.26300, packaged build `release/win-unpacked/KingAgent-Alking.exe` (KingAgent 0.3.4, Electron 45.7.0) built by `npm run dist:dir` from this branch; `check-packaged.mjs`: OK (REA 274 tools, node-pty OK).
**Harness:** `apps/kingagent/scripts/e2e-computer-packaged.mjs`. Real app, real IPC, real Permission Gateway and approval dialog (clicked in the DOM), real UIA helper and screen capture, real Notepad window. The model is a local scripted OpenAI-compatible server (reproducible, no paid provider). The harness uses a throw-away profile (`KINGAGENT_USER_DATA` with `KINGAGENT_DEVTOOLS=1`) and aborts before any write unless `app.info().userDataPath` is that profile.
**Evidence:** `reports/phase_5_2_e2e/` (`results.json`, `history.json`, 5 screenshots).

| # | Step | Result |
| --- | --- | --- |
| 0 | Isolated profile verified | PASS |
| 1 | Packaged app launches | PASS |
| 2 | Computer Workspace opens (sidebar button) | PASS |
| 3 | Windows discovered (6 windows, Notepad target found) | PASS |
| 4 | Target selected in the panel | PASS |
| 5 | Screenshot captured (1920×984) | PASS |
| 6 | Screenshot displayed in the renderer (`img` decoded 1920×984) | PASS |
| 7 | Vision through the configured provider: PNG sent, observation validated, state `completed` | PASS (scripted model) |
| 8–9 | Approval dialog shown for list/select/capture/focus/key/scroll | PASS |
| 10 | Approved `focus` executed and verified | PASS |
| 11 | Declined `keyboard_shortcut` (Decline button) not executed | PASS |
| 12 | Stop pressed in the panel while the `scroll` approval was pending | PASS |
| 13 | Pending op cancelled, never executed; 0 pending approvals; status `cancelled` | PASS |
| 14 | Lock released; owning agent task ended (`cancelled`) | PASS |
| 15 | After reset, a new task controls the desktop; UI responsive | PASS |
| — | App quits normally (window close → `before-quit`) | PASS |
| — | UIA helper gone after quit | Helper gone **1532 ms** after quit (polled by parent pid). The run recorded FAIL because a second, redundant query matched its own PowerShell command line (a harness bug). That query was removed afterwards; the run was not repeated. |

## Incident during validation (disclosed)

The first two runs passed `--user-data-dir`, which the packaged app ignores. Those runs wrote to the user's real `%APPDATA%\KingAgent-Alking\settings.json`. They changed the active provider, the Ollama provider's URL and model, and `computerUse`, and added two temporary recent projects. `secrets.json` was rewritten with the same four keys.

Restored:
- `activeProviderId = freellmapi`, the provider recorded in every session of the previous week.
- The Ollama URL and model, reset to their defaults.
- The recent-projects list, with the two temporary entries removed.

`computerUse` remains `ask`, the default and safest value; its earlier value is unknown. A backup of the post-incident file is kept locally.

Fixes:
- (a) Packaged builds honour `KINGAGENT_USER_DATA` when `KINGAGENT_DEVTOOLS=1` is also set.
- (b) The harness checks isolation before any write and aborts if the profile is not isolated.

A hash check confirmed that the real settings file was unchanged across all later runs.

## Not verified

- Image understanding by a **real** vision model: no image-capable model is installed (see `PHASE_5_2_VISION_INTEGRATION.md`).
- `click`/`type` on UI elements in the packaged run. The 5.1 live UIA test covers them at the adapter level; this E2E run used focus, key and scroll.
- The NSIS installer: only the `--dir` build was produced.
