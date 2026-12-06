# KingAgent — Windows Release Checklist

Ticked only with evidence; the evidence column says where. Revision: `15567d3` + Gate 4F fix (Gemini thought signatures).

| | Item | Evidence / status |
|---|---|---|
| [x] | Clean clone works | Fresh clone + `git submodule update --init rea` exit 0 (`GATE4_DEPENDENCY_AUDIT.md` §3). `--recurse-submodules` fails on Windows (documented). |
| [x] | REA submodule initializes | `rea/LICENSE`, `rea/THIRD_PARTY_NOTICES.md` present after non-recursive init |
| [x] | Dependencies install | Clean `npm ci` exit 0, 475 packages; Electron downloads on first use (verified) |
| [ ] | Lint passes | No lint configuration exists |
| [x] | TypeScript checks pass | `npm run typecheck`, 0 errors |
| [x] | Tests pass | 93 passed + 3 opt-in REA runtime tests (`TEST_RESULTS.md`; Gate 4F added 1) |
| [x] | Production build passes | `npm run build` |
| [x] | Windows installer builds | `release/KingAgent-Setup-0.1.0.exe`, 198,890,949 bytes, NSIS x64 (Gate 4 build, exit 0) |
| [x] | Installer launches / installs | Gate 4F: silent install (`/S /D=…`) exit 0, upgrade install over it exit 0, registered as "KingAgent (Alking.ai) 0.1.0", Start-menu shortcut; window ready in ~30–40 s. Install takes several minutes (≈12,300 files, antivirus). |
| [x] | REA runtime works **in the installed app** | Gate 4F: status "connected · 274 tools"; `guided_workflows {"action":"list"}` returned the workflow list |
| [x] | AI provider works | Gate 4F: Google Gemini (AI Studio, OpenAI-compatible) with a real key completed read → edit → command task. Found and fixed: Gemini thought signatures were dropped (HTTP 400 on the second turn). Other providers still unverified. |
| [x] | MCP tools work **in the installed app** | Gate 4F: REA tool call from the installed app (see above) |
| [x] | Terminal works **in the installed app** | Gate 4F: PTY created, command output received, `exit` → code 0 |
| [x] | Approvals work **in the installed app** | Gate 4F: edit approved via the dialog's Approve button (file changed); command declined via Decline… with feedback (agent received it and reported validation as not run) |
| [x] | Sessions persist **in the installed app** | Gate 4F: after app restart + upgrade install, the earlier session, transcript (5 items) and token usage were restored |
| [x] | Security review completed | `SECURITY_REVIEW.md` (no critical/high findings open) |
| [ ] | Installer code-signed | No certificate configured |
| [ ] | Publication authorized | Requires explicit authorization (GitHub Release, distribution) |

## Commands for a Windows 11 release build

```powershell
git clone https://github.com/MOT1209/KINGAGENTCODE.git
cd KINGAGENTCODE
git submodule update --init rea
cd apps\kingagent
npm ci
npm run typecheck
npm test
$env:KINGAGENT_REA_TEST = "1"; npx vitest run tests/rea.runtime.test.ts; Remove-Item Env:KINGAGENT_REA_TEST
npm run dist:win          # → release\KingAgent-Setup-0.1.0.exe
```

## Installed-app test (Gate 4F)

1. Run `release\KingAgent-Setup-0.1.0.exe` (per-user install; SmartScreen: "More info" → "Run anyway" while unsigned).
2. Start KingAgent from the Start menu; confirm splash, main window, REA status "connected · N tools" in the status bar.
3. Open a git project, start a session, add a provider key, run a task that edits a file: approve once, decline once.
4. Open the REA panel, run `guided_workflows` (`{"action":"list"}`) from the tool console.
5. Open the terminal, run a command, close it.
6. Restart KingAgent; confirm the session, transcript and token usage are restored.
7. Uninstall from Windows Settings → Apps; confirm the app folder is removed (user data in `%APPDATA%\KingAgent-Alking` is kept by design).
