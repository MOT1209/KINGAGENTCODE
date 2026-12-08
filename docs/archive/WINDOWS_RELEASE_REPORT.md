# KingAgent 0.1.0 — Windows Release Report

Gate 4F validation (2026-12-06) with the Gate 4G re-checks (2026-12-06). Every result below was observed on the build machine; nothing was run on a clean VM.

Status words: **PASS** · **FAIL** · **BLOCKED** · **NOT TESTED**.
Column **Source**: **4F** = historical evidence from the Gate 4F session (not re-run in Gate 4G) · **4G** = executed during Gate 4G.

## 1. Environment

| Item | Value | Source |
|---|---|---|
| OS | Windows 11 Pro 10.0.26300, 64-bit (x64) | 4G |
| Node.js / npm | 24.19.0 / 11.17.0 | 4G |
| Electron (packaged) | 45.6.1 (Chrome 156, Node 24.23.0), reported by the installed app | 4F |
| RAM | 8 GB; during the final install test only ~0.5–1.5 GB was free | 4F |
| Antivirus | Real-time scanning active (slows install and first start) | 4F |
| Machine type | Development machine (not clean): an unrelated older app named "KingAgent" was installed at the start of Gate 4F | 4F |

## 2. Builds involved

Four installer builds were produced; only the last one is published.

| Build | Built | Content | Used for |
|---|---|---|---|
| B1 | 2026-12-05 21:45 | Gate 4 build, before the Gemini fix (exact commit not recorded) | First install, launch, REA, terminal; Gemini defect found |
| B2 | 2026-12-06 12:04 | + Gemini thought-signature fix | Upgrade install, Gemini task, approvals, session restore, uninstall |
| B3 | 2026-12-06 13:51, SHA-256 `dfee6a9a…4466` | + data/install folder rename, with `executableName` | Default install → **FAIL**: installed into `Programs\KingAgent` (folder of the unrelated app). Briefly published, then replaced |
| B4 | 2026-12-06 14:54, SHA-256 `222345ec227eb522653db55420633708c7e8b1f5c0a696056425a86a83034623` | `85bb2b9` (`executableName` removed) | Default install, launch, REA. **Published** as `v0.1.0` |

## 3. Build pipeline

| Check | Result | Status | Source |
|---|---|---|---|
| Dependency installation (`npm ci`, clean clone) | exit 0, 475 packages (Gate 4A, `GATE4_DEPENDENCY_AUDIT.md` §3) | PASS | 4A (historical) |
| Dependency installation in Gate 4G | not re-run | NOT TESTED | 4G |
| TypeScript (`npm run typecheck`) | exit 0, no errors | PASS | 4G |
| Automated tests (`npm test`) | at Phase 2: 96 total — 93 passed, 0 failed, 3 skipped (opt-in REA runtime). After Gate 4G (with the Phase 9 correction): 106 — 98 passed, 8 skipped (`TEST_RESULTS.md`) | PASS | 4G |
| Production build (`npm run build`) | exit 0 (main, preload, renderer) | PASS | 4G |
| Installer build (`npm run dist:win`) | B4: exit 0, NSIS x64, unsigned | PASS | 4F |
| Installer file | `KingAgent-Setup-0.1.0.exe`, **198,891,253 bytes**; matches the GitHub release digest | PASS | 4F/4G |
| Code signing | none configured | NOT TESTED (no certificate) | — |

## 4. Installed application

| Check | Build | Result | Status | Source |
|---|---|---|---|---|
| Silent install to custom folder (`/S /D=…`) | B1 | exit 0; registered "KingAgent (Alking.ai) 0.1.0"; Start-menu shortcut | PASS | 4F |
| Upgrade install over existing install | B2 | exit 0; fixed code present in the installed files | PASS | 4F |
| Default install folder | B3 | installed into `Programs\KingAgent` instead of `Programs\KingAgent-Alking` | FAIL (fixed in B4) | 4F |
| Default install folder | B4 | `%LOCALAPPDATA%\Programs\KingAgent-Alking\KingAgent-Alking.exe`; shortcut "KingAgent (Alking.ai)" → that exe; uninstall entry registered; `Programs\KingAgent` not created | PASS | 4F |
| Install duration | B4 | 455 s (≈12,300 files, real-time antivirus) | PASS (slow) | 4F |
| Application startup | B1 / B2 / B4 | main window after ~30 s (first run) / 39 s / 15 s | PASS | 4F |
| User data location | B4 | `%APPDATA%\KingAgent-Alking` (reported by the app) | PASS | 4F |
| REA connection | B1, B2 | "connected", 274 tools | PASS | 4F |
| REA connection | B4 | first start: `MCP error -32001: Request timed out` (≈0.5–1.5 GB free RAM); after **Restart** in the app: connected, 274 tools | PASS with limitation | 4F |
| REA tool execution | B1 | `guided_workflows {"action":"list"}` returned the workflow list in 10.7 s, `isError: false` | PASS | 4F |
| REA tool execution | B4 | not run | NOT TESTED | — |
| Terminal / PTY | B1 | PTY created, `echo` output received, `exit` → exit code 0 | PASS | 4F |
| Terminal / PTY | B4 | not run | NOT TESTED | — |
| Approval (approve) | B2 | file-edit dialog with correct diff; **Approve** clicked in the UI; file changed | PASS | 4F |
| Rejection with feedback | B2 | command dialog; **Decline…** with feedback in the UI; agent received the feedback and reported validation as not run | PASS | 4F |
| Session persistence | B1 → B2 | after app restart and upgrade install, the earlier session, 5 transcript items and token usage (13,606 / 33) were restored | PASS | 4F |
| Uninstall (silent) | B2 | exit 0; app folder and shortcut removed; uninstall entry removed; user data kept by design | PASS | 4F |
| Uninstall | B3 | exit 0; folder, shortcut and entry removed | PASS | 4F |
| Uninstall | B4 | not run | NOT TESTED | — |
| Approvals, Gemini task, session restore | B4 | not re-run on the published build | NOT TESTED | — |

## 5. Real AI provider test

| Item | Value |
|---|---|
| Provider | Google Gemini (AI Studio) via its OpenAI-compatible endpoint, key already stored by the owner (never displayed or logged) |
| Model | `gemini-4-hydrogen` |
| B1 | First model request succeeded (`read_file` tool call), second request **FAIL**: HTTP 400 "Function call is missing a thought_signature". Root cause: tool-call `extra_content` was dropped. |
| B2 | **PASS**: read → edit (approved) → command (declined with feedback) → final report; session usage 30,671 input / 299 output tokens |
| Other providers | NOT TESTED (no credentials on this machine) — see Phase 3 |

## 6. Summary

| Area | Status |
|---|---|
| Build pipeline (typecheck, tests, build, installer) | PASS |
| Install / upgrade / uninstall | PASS (B4 uninstall NOT TESTED) |
| REA in the installed app | PASS, with a first-start timeout under low memory |
| Real AI provider (Gemini) | PASS on B2; NOT TESTED on B4 |
| Terminal, approvals, sessions | PASS on B1/B2; NOT TESTED on B4 |
| Clean Windows 11 VM | NOT TESTED |
| Code signing | NOT TESTED (unsigned) |

B2 and B4 differ only in the data/install folder names (`src/main/index.ts` `setPath`, `electron-builder.yml`); the agent, provider, terminal and approval code is identical.
