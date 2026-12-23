# KingAgent — Windows Release Checklist

Ticked only with evidence; the evidence column says where. Revision: `main` = `d529471` (Gate 4G). Rows marked *v0.1.0* describe the published installer (build B4, `85bb2b9`); see `WINDOWS_RELEASE_REPORT.md` for which build each result comes from.

| | Item | Evidence / status |
|---|---|---|
| [x] | Clean clone works | Fresh clone + `git submodule update --init rea` exit 0 (`GATE4_DEPENDENCY_AUDIT.md` §3). `--recurse-submodules` fails on Windows (documented). |
| [x] | REA submodule initializes | `rea/LICENSE`, `rea/THIRD_PARTY_NOTICES.md` present after non-recursive init |
| [x] | Dependencies install | Clean `npm ci` exit 0, 475 packages; Electron downloads on first use (verified) |
| [x] | Lint passes | `npm run lint` (ESLint) runs in CI on every pull request since 0.3.x |
| [x] | CI passes | GitHub Actions run [47667606497](https://github.com/MOT1209/KINGAGENTCODE/actions/runs/47667606497) on `d529471`: all steps green on `windows-latest` |
| [x] | TypeScript checks pass | `npm run typecheck`, 0 errors |
| [x] | Tests pass | 106 tests: 98 passed by default, 8 opt-in (REA runtime 4/4 passed; live providers see `PROVIDER_VALIDATION.md`) — `TEST_RESULTS.md` |
| [x] | Production build passes | `npm run build` |
| [x] | Windows installer builds | *v0.1.0* (B4): `KingAgent-Setup-0.1.0.exe`, 198,891,253 bytes, NSIS x64. No installer built from `main` since Gate 4G yet |
| [x] | Installer launches / installs | Gate 4F: silent install (`/S /D=…`) exit 0, upgrade install over it exit 0, registered as "KingAgent (Alking.ai) 0.1.0", Start-menu shortcut; window ready in ~30–40 s. Install takes several minutes (≈12,300 files, antivirus). |
| [x] | REA runtime works **in the installed app** | Gate 4F: status "connected · 274 tools"; `guided_workflows {"action":"list"}` returned the workflow list |
| [x] | AI provider works | Gemini in the installed app (Gate 4F, build B2); Ollama and Claude Code CLI against the provider code (Gate 4G). Anthropic/OpenAI not verified (no keys) |
| [x] | MCP tools work **in the installed app** | Gate 4F: REA tool call from the installed app (see above) |
| [x] | Terminal works **in the installed app** | Gate 4F: PTY created, command output received, `exit` → code 0 |
| [x] | Approvals work **in the installed app** | Gate 4F: edit approved via the dialog's Approve button (file changed); command declined via Decline… with feedback (agent received it and reported validation as not run) |
| [x] | Sessions persist **in the installed app** | Gate 4F: after app restart + upgrade install, the earlier session, transcript (5 items) and token usage were restored |
| [x] | Security review completed | `SECURITY_REVIEW.md` §9 (Gate 4G): no critical/high open; env filtering, MCP env encryption and DevTools policy on `main`, not in *v0.1.0* |
| [ ] | Clean Windows 11 VM validation | Not done; all installs ran on the build machine |
| [ ] | Installer code-signed | No certificate configured |
| [x] | Publication authorized | The owner explicitly requested a GitHub Release on 2026-12-06; scope: **pre-release `v0.1.0` on GitHub only**. Published before code signing and clean-VM validation (see `GATE4G_AUDIT.md` Phase 7). Any further release or distribution needs a new explicit authorization |

## Commands for a Windows 11 release build

```powershell
git clone https://github.com/MOT1209/KINGAGENTCODE.git
cd KINGAGENTCODE
git submodule update --init rea
cd apps\kingagent
npm ci
npm run typecheck
npm run lint
npm test
$env:KINGAGENT_REA_TEST = "1"; npx vitest run tests/rea.runtime.test.ts; Remove-Item Env:KINGAGENT_REA_TEST
npm run dist:win          # → release\KingAgent-Setup-<version>.exe (app.asar; config in electron-builder.config.cjs)
```

## Installed-app test (Gate 4F)

1. Run `release\KingAgent-Setup-0.1.0.exe` (per-user install; SmartScreen: "More info" → "Run anyway" while unsigned).
2. Start KingAgent from the Start menu; confirm splash, main window, REA status "connected · N tools" in the status bar.
3. Open a git project, start a session, add a provider key, run a task that edits a file: approve once, decline once.
4. Open the REA panel, run `guided_workflows` (`{"action":"list"}`) from the tool console.
5. Open the terminal, run a command, close it.
6. Restart KingAgent; confirm the session, transcript and token usage are restored.
7. Uninstall from Windows Settings → Apps; confirm the app folder is removed (user data in `%APPDATA%\KingAgent-Alking` is kept by design).

## Extra checks for the next release (0.4.0: composer, Git push, remote control)

Run on Windows 11 with the installer built from `main`, then record the evidence in `TEST_RESULTS.md`.

1. **Composer:** `/` command, `@` file, `$` skill, `#` earlier conversation, a pasted image drawn on in the annotation editor, a long paste; the title appears after the first answer; "Worked for" lists the changed files.
2. **Model picker:** choose a provider, then a model; FreeLLMAPI with one click.
3. **Git:** new branch, push (to a test repository), *Create pull request* opens the right page.
4. **Remote control, Tailscale:** turn it on, run the `tailscale serve` command shown, pair a real phone by QR, allow the code; send a message, stop it; approve a file write from the phone only after granting the permission; remove the device and check that the phone is cut off.
5. **Remote control, home Wi-Fi:** allow KingAgent on private networks when Windows asks; on the phone compare the certificate fingerprint with Settings, continue, pair and send a message. Check that the phone page also works after restarting KingAgent.
6. **Packaging:** read a PDF and a .docx with the agent (the document worker runs from `app.asar`).

## Publishing a release and in-app updates

Releases are built and published by GitHub Actions (`.github/workflows/release.yml`). Do not upload installers by hand.

1. Set `"version"` in `apps/kingagent/package.json` (and `package-lock.json` with `npm version <x.y.z> --no-git-tag-version`), add the version to `CHANGELOG.md`, and merge to `main`.
   To try it first without building on your computer: GitHub → Actions → **Test installer** → *Run workflow*, then download `KingAgent-test-installer` from the finished run. Nothing is published.
2. Tag the commit on `main` and push the tag: `git fetch origin && git tag v<x.y.z> origin/main` then `git push origin v<x.y.z>`. The workflow refuses a tag that does not match `package.json`. Check with `git ls-remote --tags origin v<x.y.z>` that the tag reached GitHub.
3. The workflow runs typecheck and tests, creates **one** GitHub release for the tag (notes generated from merged pull requests), builds `KingAgent-Setup-<x.y.z>.exe`, and uploads it with `latest.yml` and the `.blockmap` as a **normal (non-draft, non-pre-release) release**. Do not create the release by hand first: the workflow's create step would fail. Edit the release notes on GitHub afterwards if needed; the app shows them as plain text.
4. Check the release page: one release for the tag, three assets, and `latest.yml` naming the new version.

In the installed app (`src/main/updater.ts`, electron-updater):

- KingAgent checks GitHub Releases 15 seconds after start and then every 6 hours. **About → Check for updates** checks immediately.
- When a newer version exists, a notice appears: **Download update** / **What's new** / **Later**. Nothing is downloaded without that click.
- After the download: **Restart and update**, or the update installs when KingAgent next closes. Running tasks are stopped on restart.
- The download is verified against the sha512 in `latest.yml`. Pre-releases and downgrades are ignored. Development builds never check.
- The installer is unsigned, so Windows SmartScreen may still warn when it runs.
- v0.2.0 and older have no updater: install the first version that has it once by hand. Later versions then update from inside the app.
