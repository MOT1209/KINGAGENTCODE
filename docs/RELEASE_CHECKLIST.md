# KingAgent — Windows Release Checklist

Ticked only with evidence; the evidence column says where. Revision: `db3c5f9` + Gate 4B documentation.

| | Item | Evidence / status |
|---|---|---|
| [x] | Clean clone works | Fresh clone + `git submodule update --init rea` exit 0 (`GATE4_DEPENDENCY_AUDIT.md` §3). `--recurse-submodules` fails on Windows (documented). |
| [x] | REA submodule initializes | `rea/LICENSE`, `rea/THIRD_PARTY_NOTICES.md` present after non-recursive init |
| [x] | Dependencies install | Clean `npm ci` exit 0, 475 packages; Electron downloads on first use (verified) |
| [ ] | Lint passes | No lint configuration exists |
| [x] | TypeScript checks pass | `npm run typecheck`, 0 errors |
| [x] | Tests pass | 92 passed + 3 opt-in REA runtime tests passed (`TEST_RESULTS.md`) |
| [x] | Production build passes | `npm run build` |
| [x] | Windows installer builds | `release/KingAgent-Setup-0.1.0.exe`, 198,890,949 bytes, NSIS x64 (Gate 4 build, exit 0) |
| [ ] | Installer launches / installs | Not tested yet (Gate 4F) |
| [ ] | REA runtime works **in the installed app** | Verified in development and as a packaged file layout only |
| [ ] | AI provider works | No real API key tested |
| [ ] | MCP tools work **in the installed app** | Verified in development (tests) only |
| [ ] | Terminal works **in the installed app** | Verified in development (tests) only |
| [ ] | Approvals work **in the installed app** | Verified in the development app (live UI) only |
| [ ] | Sessions persist **in the installed app** | Verified in development (tests, live UI) only |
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
7. Uninstall from Windows Settings → Apps; confirm the app folder is removed (user data in `%APPDATA%\KingAgent` is kept by design).
