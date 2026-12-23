# KingAgent — Known Limitations

Current as of Gate 4G (2026-12-06, `main` = `d529471`), with later changes marked by version (last update: Phase 6 audit of 0.3.5, 2026-12-18, `main` = `dfe1eaf`). The published `v0.1.0` installer was built from `85bb2b9` and does not contain the Gate 4G fixes marked below. "Not verified" means it was not exercised; it does not mean it is broken.

## Verification gaps

| Area | Status |
|---|---|
| Real AI model calls | Verified: Google Gemini (in the installed app, Gate 4F), Ollama `qwen2.5:1.5b` and the Claude Code CLI (provider code against the real endpoint, Gate 4G). **Not verified:** Anthropic API, OpenAI, other cloud APIs (no keys). See `PROVIDER_VALIDATION.md`. |
| ACP agents (opencode, Gemini, Copilot, Codex, Grok…) | BLOCKED: opencode completed `initialize` but has no signed-in provider here; others not installed. Scripted ACP tests pass. |
| `reasoning_content` for OpenAI-compatible thinking models (DeepSeek, Kimi) | Not sent back between turns; some models may require it during tool calls. Unverified (no keys). |
| Agent-driven REA analysis | Not verified with a real model. REA itself was verified in the installed app: start, 274 tools, PE analysis, invalid input, crash + restart, no orphan processes (`REA_RUNTIME_VALIDATION.md`). |
| Installed application (from the NSIS installer) | Verified in Gate 4F: install, upgrade install, launch, REA, terminal, approvals, Gemini task, session restore, uninstall. Driven through the DevTools protocol, not by hand. |
| Frida-based REA tools | Verified: device/process listing and attach + inline script + session close on a test process. Not verified: spawn mode, `instrument_with_frida`, remote devices. |
| ESLint | Configured since 0.3.3 (`eslint.config.mjs`: recommended + typescript-eslint, floating promises, React hooks); CI runs `npm run lint` with typecheck, tests, build and REA runtime tests on Windows. CodeQL scans the code on every pull request. |
| UI automation | No test framework; live UI checks were done manually through the DevTools protocol. |

## Functional limitations

- **Data analysis** (`inspect_data`, `query_data`, `export_data`): CSV/TSV, `.xlsx` and SQLite, at most 200,000 rows and 500 columns, 60 seconds and 1 GB per call. Not covered: old `.xls`, OpenDocument sheets, recalculating Excel formulas (saved values are used), numbers with a decimal comma (read as text; a lone `1,234` is read as 1234 with a warning, or kept as text in semicolon files), dates other than `YYYY-MM-DD`, exporting formatting. Charts are simple SVG files without axis numbers. Results appear in the tool log; there is no data panel.
- **Domain agents not connected (Phase 6 audit, 0.3.5).** The research/browser, document-writing (create, edit, convert, OCR) and productivity (mail/calendar previews) modules exist in `src/main/{research,browser,documents,productivity}` with unit tests, but no agent tool, IPC call or screen uses them. The agent can read documents (`read_document`, `inspect_file`, `list_archive`) and, through `run_command` and MCP servers you add, reach the web and mail. The task-domain badge in the message box does not change the model or the tools. Wiring these modules is planned after Phase 6 (see `reports/PHASE_6_FINAL_REPORT.md`).

- **Computer Agent (preview, Windows only):** the first helper call takes about 5 s (PowerShell start + UI Automation), later calls well under a second. UI Automation cannot reach windows of elevated (administrator) programs from a normal KingAgent, nor the secure desktop (UAC); such steps fail and are reported. Typing and keys need the target in the foreground; Windows can refuse that (`focus_refused`). A window that does not respond can block UI Automation; the operation then times out (30 s) and the helper is restarted. Minimised windows have no screenshot. Vision needs a configured provider whose model accepts images (no extra model is downloaded); otherwise screenshots are taken without analysis. Protected-screen detection is keyword-based (ar/en/de titles, app names, password fields) and can miss an unusual sign-in screen: approvals remain the final control. Text the agent types is recorded in the tool log like any tool input. Since Phase 5.2 an approval answered more than 2 minutes after it was asked is refused (the agent must inspect again), and the Computer panel shows the vision state (not run / analyzing / completed / unavailable / failed); observations are shown only when a model actually returned them. Since 0.3.5: with Computer use set to Allow, low-risk input runs without a prompt; the risk words (send, delete, pay, save, …) are matched in en/de/ar and can also match inside other words ("display" contains "pay"), which only adds a prompt. The "user is using the mouse or keyboard" check uses Windows idle time in whole seconds, so an action can occasionally be refused although the user had just stopped. Ctrl+Alt+Esc does nothing if another app registered it first (a warning is logged; the Stop button still works). Instant commands cover scrolling, page up/down, top/bottom, next tab, find, undo/redo, select all, copy, focus and allowlisted keys; previous tab and zoom are not available.

- **Multi-agent mode** (off by default) is new and has been tested on Linux only (unit and integration tests, real git repositories, a scripted local model; the UI in a browser with mocked data). It has not run inside Electron on Windows 11. Open items: no separate planner step, no user-defined roles or per-agent model override UI, subagents branch from the run's base commit, no cost estimates, `automatic`/`parallel`/`hybrid` execution modes behave the same. See [MULTI_AGENT.md](MULTI_AGENT.md).

- **Context management:** long sessions shorten the oldest tool outputs at 70 % of the provider's context limit — except Anthropic with adaptive thinking, whose history cannot be edited safely; those sessions rely on the 1M-token context.
- **MCP servers** (since 0.3.3) reconnect automatically after a crash, up to 3 times (after 2, 5 and 15 s); a server that ran for 5 minutes gets all attempts again. After that, or if it fails to start at all, use Restart in the MCP panel. A tool call that was running when the server crashed fails and is not retried.
- **Project instructions** (since 0.3.3): `AGENTS.md`, `KINGAGENT.md` and `CLAUDE.md` at the project root are added to the agent's system prompt (16,000 characters together at most; non-UTF-8 files are skipped). They come from the project, so a repository you do not trust can use them to steer the agent; approvals still apply to every change and command.
- **Claude Code CLI provider** bypasses KingAgent's approval dialogs (Claude Code's own permission mode applies).
- **Model IDs** in the provider catalog are researched suggestions (December 2026) and change often; use "Fetch models".
- **Coding-plan subscriptions** (Z.ai, Kimi, Alibaba, BytePlus) may forbid third-party clients; KingAgent shows the terms but cannot enforce them.
- **Google Vertex** needs an OAuth token that expires about hourly; Claude on Vertex is not supported.
- **UI language:** English, German and Arabic (with right-to-left layout). Provider catalog notes, raw server error text and input-validation errors for malformed IPC calls stay in English; text sent to the model is always English (`ARCHITECTURE.md`).
- **REA's first start** takes 15–45 s (longer on slow disks); with little free memory (<1 GB) it can exceed the 180 s startup timeout — use **Restart** in the MCP panel. Native decompilation needs Ghidra/IDA/Hopper installed separately.
- **REA and Windows paths:** REA accepts native Windows paths (`C:\…`); verified in Gate 4G Phase 9 (an earlier Phase 4 report said otherwise — that test was broken).

## Platform and packaging

- **Windows only** has been built and tested.
- **Installer is unsigned** → SmartScreen warning.
- **Installer size ≈ 199 MB and ≈7,800 files.** The app itself is packed into `app.asar`, but REA and the packages it depends on (≈7,800 files) stay unpacked because REA runs as its own Node process and starts bridge scripts from its package folder. On machines with real-time antivirus scanning, installing can still take a few minutes (earlier versions had ≈12,800 files).
- **Separated from the earlier "KingAgent" v0.5.7** (MOT1209/KingAgent), which uses `%APPDATA%\KingAgent`, `%LOCALAPPDATA%\Programs\KingAgent` and the shortcut `KingAgent.lnk`. Gate 4F found the 0.1.0 build clashing on all three; since then KingAgent stores data in `%APPDATA%\KingAgent-Alking`, installs to `%LOCALAPPDATA%\Programs\KingAgent-Alking` and uses the shortcut "KingAgent (Alking.ai)". Data written by earlier development builds to `%APPDATA%\KingAgent` is **not migrated** (that folder is shared with the other app); re-enter provider keys once.
- **Clone on Windows:** `--recurse-submodules` fails because of a file name in REA's nested `unblob` submodule; use `git submodule update --init rea` (see README).
- **Building the installer** needs the `rea/` submodule for two license files.
- **First run downloads Electron** (Electron 45 downloads its binary on first use, not during `npm ci`).
- On the build machine each `git` process took ~0.5 s (antivirus); the Git panel may feel slow on similar systems.

## Security-related

- **Environment inheritance:** since 0.3.2, every variable whose name marks it as a credential (`*_TOKEN`, `*_SECRET`, `*_PASSWORD`, `*_API_KEY`, `*_CREDENTIALS`, AWS keys such as `AWS_SECRET_ACCESS_KEY`, plus all known AI-provider keys) is removed from agent commands and MCP servers; Gate 4G–0.3.1 removed AI-provider keys only. A credential that does not follow these naming patterns is still inherited. To pass one on purpose (e.g. `GH_TOKEN` for `gh`), set `KINGAGENT_ENV_ALLOW=GH_TOKEN` (comma-separated names) before starting KingAgent; values configured for an MCP server in Settings are always passed to it. The interactive terminal, ACP agents and the Claude Code CLI keep the full environment on purpose. **The published `v0.1.0` passes all variables.**
- **MCP server `env` values** are encrypted with DPAPI since Gate 4G (automatic migration); they stay in plain `settings.json` only when OS encryption is unavailable (the UI says so). **`v0.1.0` stores them in plain text.**
- **Developer Tools** are hidden in packaged builds since Gate 4G (`KINGAGENT_DEVTOOLS=1` re-enables them); verified in a locally installed build from `main`. **`v0.1.0` shows them.**
- **Debugging switches** (since 0.3.3): a packaged KingAgent refuses to start with `--remote-debugging-port`, `--remote-debugging-pipe` or `--inspect*`, and the `EnableNodeCliInspectArguments` / `EnableNodeOptionsEnvironmentVariable` fuses are off. `KINGAGENT_DEVTOOLS=1` lets the switches through for support. The `RunAsNode` fuse stays on because the bundled REA server runs on Electron's Node; so `ELECTRON_RUN_AS_NODE=1 KingAgent.exe` still works as a plain Node runtime (it cannot reach a running KingAgent, its data stays protected by DPAPI). `asar` integrity fuses need asar, which REA rules out.
- **Repositories with git filters or diff drivers** (since 0.3.1): if a repository's own `.git/config` sets clean/smudge/process filters (for example `git lfs install --local`) or diff `textconv`/`command` drivers, the Git panel and the agent's git tools refuse to run git there, because those settings start programs. Use the terminal for git in such repositories, or move the settings to your global git config. Since 0.3.2 the same applies to a repository-local signing program (`gpg.program`, `gpg.<format>.program`).
- **Git hooks** (since 0.3.2): KingAgent's own git calls run with hooks switched off and `log.showSignature=false`, so viewing status, diffs or history and discarding a file never start a program from the repository. Committing from the Git panel asks first when the repository has commit hooks (`pre-commit`, `commit-msg`, …): *Commit without hooks* or *Commit and run hooks*.
- **Non-UTF-8 files** (since 0.3.2): the agent refuses to edit or overwrite a file that is not UTF-8 text (UTF-16, or a legacy code page such as Windows-1256), because rewriting it as UTF-8 would corrupt it; `read_file` says so. Convert such files to UTF-8 first.
- **Crash during a task** (since 0.3.2): the transcript of a running task is saved about every 2 s, so a crash keeps it. The provider's own conversation state is saved only when a task ends; after a crash the model does not see the interrupted task's tool calls.
- **Search time limit** (since 0.3.1): a search pattern that takes more than 3 seconds to match a batch of files is stopped with an error asking for a simpler pattern.
- **Dependency advisories (0.3.6):** `npm audit` reports `plist` 3.1.0 (high) and the packages that depend on it, all inside `electron-builder`: used only for building macOS apps, not shipped. `minimatch` is overridden to 11.x for `electron-builder`, `@electron/universal` and REA's `frida`, which declare 9.x or 10.x. The critical `cross-spawn` in REA is fixed upstream since `rea-agents` 7.1.0, so the 0.3.3 `postinstall` patch was removed. `tar` is overridden to 8.x for `electron-builder` and `node-gyp`, which declare 7.x; packaging was verified with it.
- **Tool log masking** (since 0.3.3) recognizes credential names and common key formats; a secret in an unusual format and under an ordinary name can still be logged.

## Gate 4J (providers, discovery, OpenCode)

- **OpenCode Zen/Go not validated with a real key.** No key was available. Completions over each wire (chat-completions, responses, messages) are covered by offline tests only. The public catalogs and the invalid-key rejection were validated live.
- **OpenCode free models:** classed *Trial*, never *Free*. Zen's free models are documented as OpenCode-client-only and may be refused for KingAgent. KingAgent is not on OpenCode Go's validated-client list.
- **Google-only models** (OpenCode `generate-content`/`interactions`) cannot be used: KingAgent has no Gemini transport. They are listed as not usable.
- **Pricing** is known only where the provider reports it (OpenRouter-style `/models`, OpenCode catalog, FreeLLMAPI's own catalog). Anthropic, OpenAI and most OpenAI-compatible servers report none, so their models show *Unknown*.
- **Tool test "unverified"** means the model answered without calling the test tool. It does not prove the model lacks tool support.
- **The UI was not inspected visually** in Gate 4J (no UI automation was available in the session). The picker and test panel are covered by typecheck and build only.
- **Live tests for Anthropic, OpenAI-compatible and FreeLLMAPI with real keys** were not run: no credentials.

## MCP connections (0.3.3)

- **Not yet exercised against the real vendors.** Remote servers, both OAuth flows (dynamic registration and your own client) and the registry are covered by automated tests against local test servers; CI runs them on Windows. No integration has been signed in to from KingAgent yet.
- **Servers without dynamic client registration** need your own OAuth client: Google Workspace (Gmail, Drive, Calendar) and Slack. For Google, create an OAuth client of type *Desktop app* in a Google Cloud project with the product's MCP API enabled; Google's guide describes *Web application* clients for Claude and Antigravity, so the Desktop-app route is not yet tried from KingAgent. For Slack, create a Slack app with MCP enabled and register `http://127.0.0.1:3118/callback`; whether Slack accepts a loopback `http` redirect for your app is not verified. GitHub's server takes a personal access token instead.
- **Integration icons** are coloured monograms, not the vendors' logos.
- **Composio:** the card takes the MCP URL from your Composio dashboard. If your Composio setup needs an API key header as well, add it under *Headers* in the server's settings.
- **Registry entries** that need values (keys, paths, URL variables) are added with empty placeholders; fill them in before enabling. NuGet and MCPB packages cannot be installed automatically. Docker entries need Docker Desktop.
- **Sign-in port:** the loopback port registered with a server is reused; if it is busy, KingAgent registers again with a new port.

## Permission modes (0.3.3, Gate 4K)

- **Rules, not a classifier.** Auto mode decides with deterministic rules (`src/main/agent/permissionPolicy.ts`). It runs a command without asking only when every part of it is on a short read-only list (listing, printing named files, `--version`) with plain arguments inside the workspace. Anything it cannot parse with certainty (pipes into other programs, redirection, `$`, parentheses, wildcards, absolute or `..` paths) asks. There is no model-based risk assessment.
- **High-risk detection is pattern-based.** Deleting, publishing, network, installs, dynamic code and system commands are recognised by patterns and always ask, even when commands are set to Allow. Since 0.3.6 this also covers git's global options (`git -C dir push`), programs started through `&` or `.` with a quoted name or path, and .NET calls that delete, move or start a program. An obfuscated command (a name built from variables or string parts, an alias, a script file) can still avoid these patterns. That only matters when *Run commands* is set to Allow: under the default (*Ask*), every command that is not on the read-only list asks anyway.
- **Commands are not sandboxed.** Once a command is approved (or allowed by your settings), it can do anything your user account can. The policy decides whether it starts, not what it does.
- **Test and build commands still ask in Auto.** `npm test` runs code from the project (which Auto may just have edited), so it is not treated as read-only. Set *Run commands* to Allow if you want that.
- **Shell git asks in Auto.** A repository's own config can make git start programs. The built-in `git_status` / `git_diff` tools are safe and run without asking.
- **MCP tools are not classified.** They follow their own setting (Ask / Allow / Deny) in every mode; Auto does not trust a server's "read-only" hints.
- **External agents.** ACP agents ask through the same policy only for the actions they choose to ask about. Claude Code runs its own tools with a permission mode derived from the session mode (see `SECURITY_REVIEW.md` §3).
- **Approve once only.** There is no "always allow this command" option; every approval applies to one action.
- **Shift+Tab in the message box** switches the mode instead of moving focus backwards. Elsewhere (other inputs, buttons, dialogs, the terminal) Shift+Tab keeps its normal meaning, and the mode menu can be reached with Tab.


## Composer: commands, @ files and images (Unreleased)
- **Images** reach Anthropic, OpenAI-compatible (Chat Completions and Responses), FreeLLMAPI and OpenCode providers, and ACP agents that declare image support. The **Claude Code CLI** provider takes its prompt as plain text, so messages with images are refused there with a clear message. Whether a given model can read images is up to the model: a text-only model answers with an error from its server.
- Images larger than 1568 px on the long edge are scaled down; GIF and WebP are sent as their first frame (PNG or JPEG). At most 6 images per message, 5 MB each.
- The transcript keeps a small preview of each image; the full image stays only in the provider's conversation history.
- **@ files**: at most 20 per message, 100 KB each and 400 KB together; longer files are cut and the agent is told to use `read_file` for the rest. Credential files (such as `.env`) and binary files are named but not sent. With *Read files* set to *Deny*, no file content is sent.
- The @ list comes from a walk of up to 20,000 project files (ignored folders such as `node_modules` are skipped), refreshed every 15 seconds.
- **Custom commands** are Markdown files in `.kingagent/commands/` (project) or the app's own commands folder (`/commands` opens it). A project command never replaces a built-in one. A command file runs only when you choose it; its text goes to the model as your message.
- **Image markup** is burned into the image when you press Done (the original is not kept). Text is placed rightwards from the click in every language.
- **Skills**: at most 5 per message, 50 KB per SKILL.md. Only SKILL.md itself is sent; other files of the skill are read by the agent with its normal tools (inside the project), so the files of a skill in your own skills folder are not reachable by the agent's file tools.
- **Automatic titles** use one small request to the session's model (at most 24 output tokens), not counted in the session's token totals. A title you see before the answer is the first 60 characters of your message.
- **Push / Create PR**: always to `origin` and the current branch. Create PR knows GitHub and GitLab (gitlab.com); for other hosts push and open the pull request on the site. Push never asks for a password: sign in to Git once (credential manager or SSH key) in a terminal. Pre-push hooks do not run.
- **`#` conversations** send the text of user and assistant messages only (no tool output), the newest 30,000 characters of each.
- **`kingagent.json`**: only `scripts` is read for now. A script name that matches a built-in or a Markdown command is not shown.

## Remote control from a phone (Unreleased, preview)
- **Routes:** "this computer only" (for testing), **Tailscale** (the server listens on 127.0.0.1 only and `tailscale serve --bg http://127.0.0.1:<port>` publishes it to your tailnet over HTTPS) and **home Wi-Fi** (HTTPS with a self-signed certificate for this computer's private addresses).
- **Home Wi-Fi:** the phone's browser warns that the connection is not private, once per phone; compare the SHA-256 fingerprint in Settings before continuing. Windows asks once whether KingAgent may use private networks. A guest Wi-Fi or a router with "client isolation" blocks phones from reaching the computer. When the computer's address changes the server restarts within a minute with a new certificate, so the phone warns again and needs the new address (pair again or open the new link). "Add to home screen" and some browsers' offline features may not work with a self-signed certificate.
- The phone page works only while KingAgent is open on the computer and the computer is awake. No push notifications yet: an approval waits until someone looks.
- A phone sees and starts conversations of the **project open on the computer** only. It cannot open another project, change settings, providers, permissions, MCP or the Git panel, or use the terminal.
- Approvals from the phone and auto mode are off for every new device; turn them on per device in Settings → Remote control. Without them the phone shows "waiting for approval on the computer".
- A device that is not used for 30 days must be paired again. The pairing link works once, for 5 minutes; the computer must allow the code within 2 minutes.
- "Add to home screen" works best on the Tailscale route (a real certificate).
