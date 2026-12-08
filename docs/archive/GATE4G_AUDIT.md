# KingAgent — Gate 4G, Phase 1: Repository & Documentation Audit

Date: 2026-12-06 · Revision audited: `85bb2b9` on `main` (working tree clean, in sync with `origin/main`) · Machine: Windows 11 x64, Node 24.19.0, npm 11.17.0.

Status words: **PASS** = checked and correct · **FAIL** = checked and wrong · **FIXED** = wrong, corrected in this phase · **OPEN** = wrong, left for a later Gate 4G phase.

## 1. Repository state

| Item | Finding | Status |
|---|---|---|
| Branch / commit | `main` at `85bb2b9`, clean, equal to `origin/main` | PASS |
| `.gitmodules` | One submodule, `rea` → `https://github.com/morluto/rea.git`. Nested `rea/third_party/unblob` breaks recursive checkout on Windows (documented in README and `GATE4_DEPENDENCY_AUDIT.md` §3). | PASS (documented limitation) |
| Electron Builder config | `productName: KingAgent-Alking` (install folder), no `executableName` (it overrides the install folder — see §5), `asar: false`, NSIS per-user, shortcut "KingAgent (Alking.ai)" | PASS |
| `package.json` | No `engines` field (tested toolchain is documented in README only) | OPEN (low; finding D4 of Gate 4A) |
| GitHub Actions | No `.github/` directory: **no CI existed** | FIXED (Phase 6, run 47667606497 green) |
| Lint | No ESLint config or script | Evaluated, deferred (`CI_VALIDATION.md` §3) |

## 2. Test inventory (counted from the files, then executed)

Counted by `it(...)` / `test(...)` per file; executed with `npx vitest run --reporter=json` on 2026-12-06.

| File | Tests | Default run result |
|---|---|---|
| `tests/core.test.ts` | 27 | 27 passed |
| `tests/stability.test.ts` | 31 | 31 passed |
| `tests/providers.test.ts` | 20 | 20 passed |
| `tests/fixes.test.ts` | 11 | 11 passed |
| `tests/agent.e2e.test.ts` | 4 | 4 passed |
| `tests/rea.runtime.test.ts` | 3 | 3 skipped (opt-in: `KINGAGENT_REA_TEST=1`) |
| **Total** | **96** | **93 passed, 0 failed, 3 skipped** (`success: true`) |

- Default automated tests: **93**. Opt-in REA runtime tests: **3** (not executed in this phase; last executed and passing in Gate 4B per `TEST_RESULTS.md`; to be re-run in Phase 4).
- Agent/provider tests use scripted model servers; they do not call a real model.

## 3. Documentation vs. reality

| # | Document | Finding | Status |
|---|---|---|---|
| D1 | `docs/archive/WINDOWS_RELEASE_REPORT.md` | Did not exist | FIXED (Phase 2) |
| D2 | `IMPLEMENTATION_ROADMAP.md` Phase 8 | Said "installed app not yet tested"; Gate 4F tested it (install, upgrade, REA, terminal, approvals, Gemini task, session restore, uninstall) | FIXED |
| D3 | `IMPLEMENTATION_ROADMAP.md` Phase 7 | "50 Vitest tests"; actual 93 default + 3 opt-in. Next-step list still asked for a live provider smoke test that Gate 4F did (Gemini) | FIXED |
| D4 | `IMPLEMENTATION_ROADMAP.md` Stabilization | "95 tests" = old 92 + 3 opt-in; now 93 + 3 = 96 | FIXED |
| D5 | `IMPLEMENTATION_ROADMAP.md` header | "Status as of 2026-12-05" | FIXED (2026-12-06) |
| D6 | `FINAL_STABILIZATION_AUDIT.md` §Persistence | Data path `%APPDATA%\KingAgent`; changed to `%APPDATA%\KingAgent-Alking` in `75b0db8` | FIXED (status note added; Gate 1 tables kept for traceability) |
| D7 | `PROJECT_AUDIT.md` | "Windows installer … not yet produced", "Anthropic and CLI not live-tested" | PASS — this is the dated Gate 1 audit (`90c730d`); historical, not current state. Left unchanged. |
| D8 | `TEST_RESULTS.md` | Current-status table says 96 total, 93 passed, 3 skipped: matches §2. Historical sections (84, 95) are labelled as such. | PASS |
| D9 | `README.md` | Test badge/comment "93 passed" matches. Feature list names Anthropic, OpenAI, Ollama, Claude Code CLI and ACP agents without saying only Gemini was live-tested | FIXED (Phase 8) |
| D10 | `RELEASE_CHECKLIST.md` | "Publication authorized [ ]" while release `v0.1.0` is public (see §4) | FIXED (Phase 8: owner's authorization recorded, scope pre-release only) |
| D11 | `RELEASE_CHECKLIST.md` | Gate 4F rows describe the build *before* the install-folder fix; the published installer was verified separately (install folder, shortcut, launch, REA). Not stated in the checklist | FIXED (`WINDOWS_RELEASE_REPORT.md`, checklist header) |
| D12 | `KNOWN_LIMITATIONS.md` | Missing: REA can time out on first start when memory is low (observed 2026-12-06; recovered with Restart) | FIXED (Phase 8) |
| D13 | `SECURITY_REVIEW.md` | Medium findings still open: environment inheritance, production DevTools, unsigned installer; MCP env values plaintext | FIXED on `main` (Phase 5); unsigned installer remains |

## 4. GitHub Release `v0.1.0` (facts only; no change made)

| Question | Answer |
|---|---|
| Public? | Yes. Repository is public; release is published (not draft). |
| Installer downloadable? | Yes: `KingAgent-Setup-0.1.0.exe`, 198,891,253 bytes, HTTP 200 without login; GitHub digest `sha256:222345ec…3034623`. |
| Preview or stable? | Marked **Pre-release**. |
| Created intentionally? | Yes — created on 2026-12-06 at the owner's explicit request in the working session ("create Releases"). |
| History | First published with an installer that installed into `Programs\KingAgent` (the folder of an unrelated older app). Found during the same session, release switched to draft, asset replaced (`--clobber`) with the corrected build, notes updated, tag `v0.1.0` force-moved from `a532e65` to `85bb2b9`, republished as pre-release. The first asset's download count before replacement is not known. |
| Discrepancy | `RELEASE_CHECKLIST.md` still lists publication as not authorized, and the release preceded this audit gate. Recommendation in Phase 7. |

## 5. Defects found during Gate 4F that the docs must mention

- Gemini thought signatures were dropped (HTTP 400 on the second turn) — fixed in `75b0db8`, regression test in `core.test.ts`.
- `executableName` silently overrode the NSIS install folder — fixed in `85bb2b9`. No automated test covers the install folder (packaging is not unit-testable here); verified by an actual install.

## 6. Files changed in Phase 1

- `docs/archive/GATE4G_AUDIT.md` (new)
- `docs/IMPLEMENTATION_ROADMAP.md` (D2–D5)
- `docs/archive/FINAL_STABILIZATION_AUDIT.md` (D6)

Tests after the changes: documentation only; the default run above (93 passed, 0 failed, 3 skipped) applies.

---

# Phase 7 — Release authorization & version control (2026-12-06)

Investigation only. Nothing was changed on the release, its assets, the tag, permissions or repository visibility in this phase.

## 7.1 Facts

| Question | Answer (evidence: `gh release view v0.1.0`, `git ls-remote`, `gh repo view`) |
|---|---|
| Public? | **Yes.** Repository visibility `PUBLIC`; release published (not draft). |
| Installer publicly downloadable? | **Yes.** `KingAgent-Setup-0.1.0.exe`, 198,891,253 bytes, digest `sha256:222345ec…3034623`; download count **2** (may include the maintainer's own checks). |
| Preview or stable? | **Pre-release.** Title "KingAgent 0.1.0 — first preview". |
| Created intentionally? | **Yes.** Created 2026-12-06 13:31 UTC by the repository owner's account at the owner's explicit request in the working session; republished 14:35 UTC after the asset was replaced. |
| Tag | `v0.1.0` → `85bb2b9` (force-moved from `a532e65` when the asset was replaced). `main` is now ahead (`d529471`, Gate 4G). |
| Binary vs. source | The asset is build B4 from `85bb2b9`. It does **not** contain the Gate 4G fixes (AI-key filtering for child processes, MCP env encryption, DevTools policy). |

## 7.2 Accuracy of the release description

| Statement in the release notes | Assessment |
|---|---|
| Install folder, data folder, SHA-256, unsigned/SmartScreen | Accurate (verified in Gate 4F on B4) |
| "This installer: … REA connected with 274 tools" | Accurate |
| "Previous build of the same code: … Gemini task, approvals, session restore, uninstall" | Accurate and labelled as a previous build |
| "Only Google Gemini has been tested with a real API key" | Accurate for the release; Gate 4G later verified Ollama and the Claude Code CLI against development code, not this binary |
| Highlights list Anthropic, OpenAI, ACP agents | Implemented, not live-verified — the limitations section says so |
| ~~Missing: REA rejects backslash paths in this binary~~ | **Withdrawn** — the Phase 4 finding was a test-script error (see `REA_RUNTIME_VALIDATION.md` §3); REA accepts native Windows paths |
| **Missing:** this binary passes AI-provider keys from the user's environment to approved commands/MCP servers, stores MCP env values in plain text, and offers DevTools | Documented in `SECURITY_REVIEW.md`/`KNOWN_LIMITATIONS.md` at the time, not in the release notes |

## 7.3 Authorization discrepancy

- `RELEASE_CHECKLIST.md` lists "Publication authorized" as **not ticked** ("requires explicit authorization"), but `v0.1.0` is public.
- The owner did authorize it explicitly in the session (the request "create Releases"), so the publication was intentional; the checklist was simply not updated, and the release went out **before** this audit gate and with two checklist items still open (code signing, clean-VM test).
- The first published asset (build B3) installed into the folder of an unrelated older app; it was public for about one hour before being replaced. Its download count before replacement is unknown.

## 7.4 Recommendation (not executed — needs the owner's decision)

1. Record the owner's authorization in `RELEASE_CHECKLIST.md` (date, scope: pre-release on GitHub only) — done in Phase 8 as documentation, without changing the release.
2. Add the three security items to the `v0.1.0` release notes, **or** publish `v0.1.1` built from `main` with the fixes — either requires the owner's explicit approval.
3. Keep `v0.1.0` marked Pre-release; do not mark any release stable before code signing and a clean-VM validation.
4. Do not move the `v0.1.0` tag again; use a new tag for any new build.


# Phase 9 correction

**Correction (Gate 4G, Phase 9):** the Phase 4 finding "REA rejects Windows backslash paths" was wrong. The probe script lost its backslashes when the shell wrote it, so REA received malformed strings (e.g. `C:WindowsSystem32` + a newline). A direct MCP call with a correct path `C:\Windows\System32\notepad.exe` (31 characters) and no KingAgent rewriting returned `isError: false`. The path-rewriting code added in Phase 4 was removed again; the real-REA test that passes a native backslash path is kept as a regression guard.

Affected statements in this file (Phase 7) were corrected. Earlier statements in commits `d529471` and `1024235` contain the wrong claim; this commit supersedes them.
