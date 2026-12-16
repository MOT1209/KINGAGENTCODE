# KingAgent — Implementation Roadmap

Status as of 2026-12-16 (released: 0.3.5, which includes Phases 11–14). "Verified" means exercised by an automated test or an observed run on Windows 11; "Implemented" means built and type-checked but not exercised end to end.

## Phase 1 — Audit and architecture ✅
- Repository audit, license review, architecture and this roadmap (`docs/`).
- Decision: Electron; REA kept unmodified in `rea/` and integrated through its documented MCP interface.

## Phase 2 — Desktop shell and branding ✅
- Electron app, splash screen, main window, application menu, single-instance lock, About dialog.
- Alking.ai identity: crown mark, gold-on-ink dark theme + light theme, generated `.ico`/`.png`, window/installer titles, package metadata.
- Verified: app launches, welcome screen renders, REA connects (screenshot during development).

## Phase 3 — Workspace, explorer, terminal ✅
- Open folder / recent projects, lazy file tree, regex content search, file preview, project summary.
- Integrated terminal (PowerShell via ConPTY, xterm.js).
- Implemented; terminal not yet exercised in an observed run.

## Phase 4 — Agent and task execution ✅
- Agent loop, plan/build modes, tools (list/read/search/overview/git status/git diff/write/edit/run), approvals with diffs, cancellation, sessions, tool log, final report.
- Verified by `tests/agent.e2e.test.ts`: real loop + real OpenAI-compatible provider against a scripted server — edit after approval, test run (`PASS`), report; decline path; plan mode; cancel during approval.

## Phase 5 — REA integration ✅
- Bundled `rea-agents` (7.1.0 since 0.3.5) on Electron's Node runtime; REA panel (status, guided analyses, tool console); REA-aware system prompt; tool-search / core-subset strategy for 274 tools.
- Verified: server starts on Electron's runtime and lists 274 tools; launcher covered by tests.
- Not yet verified: an agent-driven REA analysis with a live model.

## Phase 6 — MCP and providers ✅
- MCP manager UI: add/edit/remove servers, enable/disable, per-tool permission, schemas, server log, restart.
- Providers: Anthropic API, OpenAI-compatible, local (Ollama/LM Studio), Claude Code CLI; DPAPI key storage.
- Verified: OpenAI-compatible path (e2e), secret storage (unit). Not yet verified live: Anthropic API (no key on the build machine), Claude Code CLI provider.

## Phase 6b — Provider expansion ✅ (2026-12-05)
- Deep research of API, cloud, Asian, subscription and local providers (`reports/AI providers for KingAgent.md`).
- Catalog of ~50 presets, Add-provider UI with search, local-server detection, model fetching, per-provider auth/headers/body/feature switches, terms warnings.
- New transports: OpenAI Responses API and Agent Client Protocol (ACP) for subscription CLIs.
- Verified by tests (50 passing): Responses tool round trip, model listing, ACP through the agent loop (approval with diff, plan-mode refusal, permission setting, process reuse, missing executable). Real-world check: opencode's ACP handshake (`initialize`) matches; its `session/new` needs a signed-in opencode, not tested further.
- Not yet verified live: any paid API with a real key, Gemini/Copilot/Codex ACP agents (not installed here).

## Phase 7 — Testing, stability, performance 🔶 in progress
- Done: 728 Vitest tests on `main` (697 run by default, 31 opt-in or platform-specific), strict TypeScript, ESLint, production build, Windows CI and CodeQL on every pull request. Live checks: Gemini in the installed app (Gate 4F); Ollama and the Claude Code CLI (Gate 4G).
- Next:
  1. Live smoke test with an Anthropic key and an OpenAI key (`tests/providers.live.test.ts`); sign in opencode to unblock the ACP live test.
  2. Live agent-driven REA task with a real model (REA tools themselves verified in Gate 4G).
  3. Interactive QA of terminal, git discard/commit, settings and theme switching.
  4. Renderer bundle split (xterm lazy-loaded).
  5. Long-session context management (Anthropic compaction beta / trimming old tool output).
- Done since: the installer is packed into `app.asar` (about 40% fewer files to install and scan).

## Stabilization (Gates 1–4B) ✅
- Audit, tests (now 98 default + 8 opt-in), fixes B1–B7 and IPC validation, live UI verification of approvals, dependency audit, security review, known limitations and release checklist (`docs/`).

## Gate 4G — Final audit ✅ (2026-12-06)
- Documentation audit, Windows release report, provider and REA runtime validation, security hardening (AI-key filtering for child processes, encrypted MCP env, DevTools policy), Windows CI. Reports: `GATE4G_AUDIT.md`, `WINDOWS_RELEASE_REPORT.md`, `PROVIDER_VALIDATION.md`, `REA_RUNTIME_VALIDATION.md`, `CI_VALIDATION.md`, `GATE4G_FINAL_REPORT.md`.

## Phase 8 — Installer and release 🔶 releases 0.1.0 → 0.3.5 published with in-app updates; unsigned
- `electron-builder.yml` NSIS config, icons, license page, notices — ready.
- Done: `npm run dist:win` produced `KingAgent-Setup-0.1.0.exe` (199 MB, unsigned).
- Done (Gate 4F, 2026-12-06): install, upgrade install, launch, REA (274 tools), terminal, approvals, a real Gemini task, session restore and uninstall on the build machine (not a clean VM). Two defects found and fixed: Gemini thought signatures (`75b0db8`) and the install folder (`85bb2b9`).
- Done (0.3.0): in-app updates from GitHub Releases and a tag-driven release workflow.
- Next: validation on a clean Windows 11 VM, then code-sign the installer (an Authenticode certificate is required to avoid SmartScreen warnings).

## Phase 9 — Reach and integrations ✅ (0.2.0 – 0.3.3)
- FreeLLMAPI gateway, OpenCode Zen/Go, unified model discovery with pricing and free-model filter.
- Arabic (RTL) and German UI; agent replies in the chosen language.
- Remote MCP servers (Streamable HTTP) with OAuth sign-in, Integrations gallery and the MCP Registry browser; project instructions (`AGENTS.md`, `KINGAGENT.md`, `CLAUDE.md`).
- Four session modes (Plan, Manual, Accept Edits, Auto) and Windows command hardening (PowerShell parser check).

## Phase 10 — Multi-agent and file intelligence ✅ (0.3.4)
- Optional multi-agent mode: helper agents in git worktrees, reviewed integration, restart recovery, Agents tab ([MULTI_AGENT.md](MULTI_AGENT.md)).
- Reading PDF, Office, OpenDocument and archives (`read_document`, `list_archive`, `inspect_file`); parsing moved to a worker thread ([FILE_INTELLIGENCE.md](FILE_INTELLIGENCE.md)).

## Phase 11 — Composer ✅ (0.3.5)
- `/` commands, `@` files, `$` skills, `#` earlier conversations, images with an annotation editor, long pastes as attachments.
- Automatic conversation titles, "Worked for" folding with files changed per turn, project scripts in `kingagent.json`.
- New message-box design and a provider → model picker.

## Phase 12 — Git from the app ✅ (0.3.5)
- New branch, push and *Create pull request* from the Git panel (pushing only after the user asks; never force).

## Phase 13 — Remote control from phone and web ✅ (0.3.5)
- Phone page served by the desktop, pairing by QR code and 4-digit code, per-device permissions, audit log.
- Routes: this computer, Tailscale, home Wi-Fi (HTTPS with the computer's own certificate). Plan and decisions: [REMOTE_CONTROL_PLAN.md](REMOTE_CONTROL_PLAN.md).

## Phase 14 — General agent ✅ implemented, 🔶 partly verified (0.3.5)
- Task classification (ar/en/de) with a correctable badge, one capability registry and permission gateway, domain model routing.
- Research and browser agent, document agent (create, safe edit with rollback, research-to-document with citations), data agent (CSV/Excel/SQLite, charts, export), productivity previews (email drafts, calendar).
- Computer Agent on Windows (preview): supervised control of one window, UI Automation, screenshots with optional vision, Stop; Phase 5.3 risk-tiered approval, Ctrl+Alt+Esc, instant commands, element re-check, user-input guard, step timing.
- Verified: unit/integration tests, live UI Automation test, packaged Windows E2E of the Computer Agent (Phase 5.2). Not verified: a real vision model, mail/calendar providers with live accounts, the global shortcut and user-input guard by hand. Reports: `reports/PHASE_1_*` … `reports/PHASE_5_3_PLAN.md`.

## Recommended next development phase
1. Windows smoke test of the 0.3.5 installer (composer, Git push/PR, remote control on a real phone, Computer Agent with Ctrl+Alt+Esc and a vision model).
2. Push notifications for approvals waiting on a phone (remote control D4).
3. Phase 7 items 1–3 (live provider and REA smoke tests) and a clean-VM install; then code signing.
4. Per-project permission profiles and an "allow this command for this session" option.
