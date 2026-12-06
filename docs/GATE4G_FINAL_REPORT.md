# KingAgent — Gate 4G Final Report

Date: 2026-12-06 · Branch `main` · Machine: Windows 11 Pro x64, 8 GB RAM (often < 1 GB free during testing) · Status words: **PASS**, **FAIL**, **BLOCKED**, **NOT TESTED**.

## 1. Executive summary

KingAgent `main` is technically sound for a preview: typecheck, 98 default tests and the 4 real-REA runtime tests pass locally and in Windows CI; the installed app (build B5 from `main`) installs, starts, connects to REA (274 tools), hides DevTools, restores sessions and leaves no orphan processes. Gate 4G fixed three security items (AI-key filtering for child processes, encrypted MCP env, DevTools policy) and added CI and a live-provider test harness.

Remaining blockers for a stable release: **unsigned installer**, **no clean-VM validation**, **Anthropic/OpenAI never tested with real keys**, and the **published `v0.1.0` binary predates all Gate 4G fixes**. One Gate 4G finding (REA rejecting backslash paths) turned out to be a test error and was withdrawn (§2).

## 2. Completed work

| Phase | Result |
|---|---|
| 1 Audit | `GATE4G_AUDIT.md`: test inventory, 13 documentation findings, release facts |
| 2 Windows release report | `WINDOWS_RELEASE_REPORT.md`: builds B1–B4, every result with its source build |
| 3 Providers | `PROVIDER_VALIDATION.md`; new opt-in `providers.live.test.ts`; Ollama and Claude Code CLI verified live; metadata-preservation review |
| 4 REA | `REA_RUNTIME_VALIDATION.md`: discovery, tools, invalid input, crash + recovery, restart, no orphans, Frida attach + script |
| 5 Security | `src/main/childEnv.ts` (AI-provider keys removed from agent commands and MCP servers); MCP env encrypted with DPAPI + lossless migration; DevTools hidden in packaged builds; `SECURITY_REVIEW.md` §9 |
| 6 CI | `.github/workflows/ci.yml`; run [47667606497](https://github.com/MOT1209/KINGAGENTCODE/actions/runs/47667606497) all green; `CI_VALIDATION.md` |
| 7 Release audit | `GATE4G_AUDIT.md` Phase 7: `v0.1.0` public pre-release, authorized by the owner, binary predates Gate 4G |
| 8 Docs sync | README, test results, roadmap, limitations, checklist, stabilization audit aligned |
| 9 Final verification | §3–§7 below; **correction**: the Phase 4 "REA rejects backslash paths" finding was caused by a broken probe script (the shell stripped its backslashes); a direct MCP call with a real `C:\…` path succeeds. The path-rewriting code was removed; a real-REA regression test for native paths was kept |

## 3. Test results (executed)

| Check | Result | Status |
|---|---|---|
| `npm run typecheck` | exit 0 | PASS |
| `npm test` (local, after the correction) | 106 tests — **98 passed, 0 failed, 8 skipped** (opt-in) | PASS |
| REA runtime (`KINGAGENT_REA_TEST=1`) | **4/4** incl. native backslash path | PASS |
| CI run 47667606497 (`windows-latest`, before the correction) | all 9 steps green; 108 — 100 passed, 8 skipped; REA 4/4; `npm ci` 475 packages | PASS |
| `npm run build` | exit 0 | PASS |
| `npm run dist:win` (B5, from `main`) | exit 0, 198,892,540 bytes, SHA-256 `ef5c71df…758f` — local only, not uploaded | PASS |
| `npm ci` on this machine in Gate 4G | not re-run (CI ran it on a clean runner) | PASS (CI) |

## 4. Security status

| Item | Status |
|---|---|
| AI-provider keys inherited by agent commands / MCP servers | Resolved on `main` (tests) — exceptions: interactive terminal, ACP agents, Claude Code CLI |
| MCP `env` in plain text | Resolved on `main` (encrypted, migration tested) |
| DevTools in production | Resolved — **verified in installed B5**: View menu has no "Toggle Developer Tools" (`isPackaged: true`); with `KINGAGENT_DEVTOOLS=1` it appears |
| Path traversal, symlinks, `.git`, IPC validation, approvals, cancellation | PASS (tests; §9 of `SECURITY_REVIEW.md`) |
| **New (Phase 9): packaged app accepts `--inspect`** | Open, low (same-user): the main process can be inspected/driven by a local user's process. Fix: disable the `EnableNodeCliInspectArguments` Electron fuse (keep `RunAsNode`, which REA needs) |
| Non-AI secrets (e.g. `GH_TOKEN`) still inherited | Open, low (commands need approval) |
| Unsigned installer | Open, medium |
| Published `v0.1.0` | Has none of the Gate 4G security fixes |

## 5. AI provider status

| Provider | Status |
|---|---|
| Google Gemini | PASS (Gate 4F, installed build B2) |
| Ollama (`qwen2.5:1.5b`) | PASS (provider code, live test 3/3). In the installed B5 the agent task was **BLOCKED**: under < 200 MB free RAM Ollama was not reachable when the task ran; KingAgent reported "Cannot reach http://localhost:11434/v1" clearly. `localhost` resolution itself works (model list fetched in the app) |
| Claude Code CLI | PASS (live test) |
| ACP (opencode) | BLOCKED (not signed in) |
| Anthropic, OpenAI, other clouds | NOT TESTED (no keys) |
| `reasoning_content` round trip (DeepSeek/Kimi) | Open risk, NOT TESTED |

## 6. REA status

| Area | Status |
|---|---|
| Runtime start, 274 tools, discovery | PASS (installed B4 and B5; CI) |
| Representative tools, invalid input, unknown tool | PASS |
| Native Windows paths | PASS (verified directly; earlier FAIL withdrawn) |
| Crash → error state → Restart → recovery | PASS |
| App restart, no orphans after quit or crash | PASS (B4); no orphans after quit (B5) |
| Frida attach + script | PASS; spawn / `instrument_with_frida` NOT TESTED |
| Decompilers (Ghidra/IDA/…) | BLOCKED (not installed) |
| Agent-driven REA analysis with a live model | NOT TESTED |

## 7. Windows release status

| Check (installed app) | B4 (published `v0.1.0`) | B5 (`main`, local) |
|---|---|---|
| Install / upgrade install | PASS (default folder) | PASS (upgrade over B4, 989 s, no write to `Programs\KingAgent`) |
| Startup | PASS (6–33 s) | PASS (3–18 s) |
| REA | PASS | PASS (connected, 274 tools, 24 s) |
| DevTools hidden | n/a (shown) | PASS |
| Terminal | NOT TESTED on B4 (PASS on B1) | PASS (output received) |
| Approvals / agent task | NOT TESTED on B4 (PASS on B2) | BLOCKED (memory, see §5) |
| Session + settings persistence across restart | NOT TESTED on B4 (PASS on B1→B2) | PASS (2 sessions, transcripts, provider and REA settings restored) |
| Shutdown cleanup | PASS | PASS (app and REA gone ≤ 5 s) |
| Uninstall | NOT TESTED (PASS on B2/B3) | NOT TESTED |
| Clean VM / code signing | NOT TESTED | NOT TESTED |

B5 was built before the Phase 9 correction and still contains the (harmless, now removed) path-rewriting code; all other code equals `main`.

## 8. CI status

PASS — run [47667606497](https://github.com/MOT1209/KINGAGENTCODE/actions/runs/47667606497) on `d529471`: checkout without submodules, non-recursive REA init, `npm ci`, typecheck, tests, build, Electron download, REA runtime tests — all green on `windows-latest`. ESLint evaluated and deferred.

## 9. Remaining limitations

Unsigned installer (SmartScreen) · ≈200 MB installer with ≈12,300 files (installs take 8–17 min with real-time antivirus on this machine) · REA first start can time out under low memory (Restart recovers) · Anthropic/OpenAI/ACP not live-verified · `reasoning_content` not replayed · English UI only, Windows only · `--inspect` accepted by the packaged app · published `v0.1.0` lacks Gate 4G fixes · no clean-VM test · no UI automation framework (live checks via CDP). Full list: `KNOWN_LIMITATIONS.md`.

## 10. Recommended next phase (priority order)

1. **Release hygiene:** decide on `v0.1.1` from `main` (security fixes) or updated `v0.1.0` notes — needs the owner's authorization.
2. **Disable the `EnableNodeCliInspectArguments` fuse** in the packaged build (keep `RunAsNode`); verify REA still starts.
3. **Clean Windows 11 VM validation** of the installer, incl. uninstall.
4. **Live provider checks** with Anthropic and OpenAI keys via `tests/providers.live.test.ts`; sign in opencode for ACP.
5. **Code signing** (Authenticode) before any stable release.
6. Verify `reasoning_content` handling with a DeepSeek or Kimi key.
7. Minimal ESLint (non-blocking CI step); add `engines` to `package.json`.
8. Reduce installer file count/size (investigate a partial `asar` with REA unpacked) to shorten installs.
