# Changelog

All notable changes to KingAgent. Versions are published on the [releases page](https://github.com/MOT1209/KINGAGENTCODE/releases); installed apps from 0.3.0 on update themselves from there.

## [Unreleased]

## [0.4.0] — 2026-12-23

Includes everything listed under 0.3.6, which was prepared but never published.

### Added
- **The agent can search the web and read pages** (`web_search`, `web_fetch`). Reading a page works out of the box; search needs a service chosen in Settings → Agent (Brave Search or Tavily with your key, or your own SearXNG server). It asks first unless you set *Web access* to Allow. Addresses on this computer or your local network are refused, also after redirects.
- **Background commands.** The agent can start a server or watcher, go on working and read its output (`run_command` with `background`, then `command_output`). They are stopped when the task ends; use the Terminal panel for a server that should keep running.
- **Word and PDF files, also in Arabic** (`create_document`): title, headings, paragraphs, lists and tables, right to left for Arabic. It never replaces a file.
- **Task list, saved notes and results at a glance.** For longer work the agent keeps a task list in the activity panel. It can save a note about your preferences for later conversations, only with your approval; you edit the notes in Settings → Agent. Query results appear as tables and exported charts as pictures under the answer.
- Reads that need no approval run at the same time.
- **Edit existing Word and Excel files** (`edit_document`): replace text, append paragraphs and tables, set cells and formulas, keeping the formatting. It asks like any change and can be undone.
- **Pictures in documents and PowerPoint files.** `create_document` puts PNG and JPEG pictures into Word, PDF and PowerPoint, and writes .pptx presentations.
- **Search without setup:** until a search service is chosen, `web_search` searches Wikipedia.
- **Undo also covers commands** the agent ran, in projects up to 3,000 files and 30 MB (dependency and build folders are left out; background commands are not covered).
- **Notes per project**, next to the notes for every project.
- **Undo an answer's file changes.** Under each finished answer that changed files, *Undo changes* puts them back exactly as they were, without Git. Files changed since are never overwritten: they are named, and you decide about the others. Changes made by commands and by delegated agents are not covered; the last 50 changing answers of a conversation can be undone.
- **Long conversations go on.** When a conversation reaches 75 % of the model's context window, the model writes a summary and continues from it, also with Anthropic models that think, where nothing could be shortened before. You still see the whole conversation.

### Fixed
- On Windows, a failed command now reports the program's own exit code instead of 1.
- KingAgent says at the start that Claude Code CLI applies its own permissions.
- Default chart titles use the column names instead of an English sentence.
- **A short network failure no longer ends a task.** Dropped connections, "too many requests" and server errors are repeated after 2, 5, 15 and 30 seconds, or as long as the server asks (at most 2 minutes). Used-up credit, a rejected key or a wrong address still stop at once.
- An answer cut off in the middle by the connection was taken for a finished one with OpenAI-compatible providers.
- With Anthropic, the context ring left out cached input and showed a nearly full conversation as almost empty.

## [0.3.6] — not published; released as part of 0.4.0

### Added
- **Data analysis in the conversation.** The agent can now describe CSV, Excel and SQLite files (`inspect_data`), calculate on them exactly (`query_data`: filter, sort, group, join, remove duplicates, calculated columns, or one read-only `SELECT`) and save a result as a new CSV, Excel or SVG chart file (`export_data`). Exports ask like any other file change, never replace a file, and are not available in Plan mode. Arabic files in Windows-1256 are recognised; ids such as `0501234567` keep their zeros. The work runs in a separate process with a time and memory limit. So far tested with a scripted model, not yet with a real one.
- Data files: numbers in Arabic or Persian digits (`١٢٣`, `١٬٢٣٤٫٥٠`) and with thousands separators (`1,234.50`) are read as numbers, so they can be added up; ids with leading zeros stay text. Where `1,234` could also be a decimal comma, the result says how it was read, and in semicolon files it stays text.

### Fixed
- **High-risk commands that did not ask.** With *Run commands* set to Allow, spellings such as `git -C . push --force`, `& 'Remove-Item' x` and `[IO.File]::Delete('x')` ran without the approval that deleting and publishing always need. They ask now.
- A task that reached the limit of 80 agent turns while the model was still pausing ended as if it were complete; it now says that it stopped at the limit.
- `read_document` showed wrong dates for Excel workbooks that use the 1904 date system.

### Security
- Closed the CodeQL findings in how files are read (a file is checked and read through the same handle) and how tags are removed from web page text and update notes.
- `minimatch` 11 everywhere a 7.x–11.0.7 version was used (two moderate advisories) and `hono` 4.13.28. Remaining: `plist` 3.1.0 inside `electron-builder` (high), used only for building macOS apps, not shipped and not run for the Windows installer.

### Corrected
- **The 0.3.5 notes overstated what the app does** (found in the Phase 6 audit, `reports/PHASE_6_PRE_IMPLEMENTATION_AUDIT.md`). In 0.3.5 the task classification is a badge only: it does not change the model or the tools. The research/browser, document-writing, data and productivity agents are built and unit-tested but are **not connected to the app**: the agent cannot search the web, write Word/Excel/PowerPoint/PDF files, analyse data sets (possible since 0.3.6, see above) or draft mail with them. Reading documents (PDF, Word, Excel, PowerPoint, archives) and the Computer Agent do work. Mail and calendar are available only through an MCP server you add. The capability registry now reports the unconnected document capabilities as `foundation_only` instead of `available`.

## [0.3.5] — 2026-12-16

### Added
- **Task understanding and capabilities.** Each request is classified (code, research, documents, data, productivity, computer use; Arabic, English and German, including mixed text), shown as a badge you can correct, and routed to a matching model and set of capabilities. One capability registry and permission gateway decide what every agent may do; capabilities that are not available are reported as unavailable, never faked.
- **Research and browser agent.** Plans a search, reads pages in a locked-down browser (SSRF host blocklist, redirects checked), extracts structured content with sources and checks quality. Web search needs a search server added under MCP; without one, search is reported as unavailable. Page text is treated as data, never as instructions.
- **Document agent.** Creates Word, Excel, PowerPoint and PDF files and reads them back to check them; edits go through a preview, your approval, an atomic replace with a backup, and can be rolled back. Research can be turned into a document with working citations. Limits: no OCR engine (scanned pages are reported, not read), PDF output cannot show Arabic text yet, PowerPoint charts are not generated.
- **Data agent.** Reads CSV, Excel and SQLite (read-only), profiles and transforms data deterministically, draws SVG charts and exports CSV/Excel. **Productivity agent:** email drafts are separate from sending, and calendar changes are shown as previews; every send or change asks first. Mail and calendar providers have not been tested against live accounts.
- **Computer Agent (Windows, preview).** In the Computer panel you choose one window the agent may control; it can list windows, take screenshots of that window (optionally described by an image-capable model you configured), read its controls and click, type, press allowed keys and scroll. Every action is shown in the panel's history and checked afterwards. Sign-in, password, payment, security and permission windows and password fields are always refused. **Stop** ends everything at once; **Ctrl+Alt+Esc** does the same from any app while the agent controls the desktop.
- **Low-risk actions without a prompt.** If you set Computer use to Allow, scrolling, moving focus, navigation keys, clicking a named ordinary control and typing one line into a named field run without asking. Sending, deleting, paying, confirming, saving, installing (in Arabic, English and German), Enter, paste, multi-line text, unnamed controls and screenshots still ask. The default (Ask) is unchanged. While you are using the mouse or keyboard, these actions wait instead of running.
- **Instant commands in the Computer panel:** "scroll down 2", "مرر لتحت", "page down", "next tab", "find", "undo", "press ctrl+f" and similar run at once without a model.
- The Computer Agent checks that a control is still the one it inspected (name and role) right before clicking or typing, and records how long each approval, action and check took.
- **Slash commands.** Type `/` in the message box: `/new`, `/review` (review the uncommitted changes), `/init` (write KINGAGENT.md), `/model`, `/plan`, `/manual`, `/accept-edits`, `/auto`, `/commands`. Your own commands are Markdown files in `.kingagent/commands/` (project) or your commands folder, with `$ARGUMENTS` for what you type after the name.
- **@ files.** Type `@` to search the project's files; the chosen files are attached to the message (up to 100 KB each). Credential and binary files are named but not sent.
- **Images.** Attach, paste or drag images into the message box; they are scaled to 1568 px and sent to the model. Click a preview to open it in the viewer (arrow keys move between images). Works with Anthropic, OpenAI-compatible, FreeLLMAPI and OpenCode providers and with ACP agents that accept images.
- **Draw on images before sending.** In the image viewer, the pencil opens an editor with Draw, Arrow, Text and Erase, six colors and Undo (Ctrl+Z); Done replaces the attachment with the marked-up image.
- **`$` skills.** Type `$` to pick a skill: a folder with a `SKILL.md` (Claude-compatible) in `.kingagent/skills/` or `.claude/skills/` of the project, or in your skills folder (`/skills` opens it). The skill's instructions go with that message.
- **Automatic conversation titles.** After the first answer, the session's model names the conversation in a few words (one small extra request; not for Claude Code CLI or ACP agents, which keep the first words of the message).
- **"Worked for 7.4s".** A finished turn folds its tool calls and reasoning behind one line; click it to show them. Answers, warnings and errors stay visible.
- **Push and pull requests from the Git panel.** New branch (your changes come along), Push (asks first; uses your Git sign-in) and Create PR (pushes, then opens GitHub's or GitLab's new pull request page). The agent itself still never pushes.
- **`#` earlier conversations.** Type `#` to pick another conversation of this project; the agent reads its user and assistant messages (up to 30,000 characters each) with your message.
- **Project scripts in `kingagent.json`.** `{"scripts": {"test": "npm test"}}` adds `/test`: the agent runs the script with `run_command` (through the usual approvals) and reports the result.
- **Files changed per turn.** The "Worked for" line lists the files the turn wrote or edited; click one to see its diff.
- **New message box design.** A rounded box with a square send button (stop while the agent works); below it "+" (images, project file @, command /, skill $, earlier conversation #, and the permissions with a warning dot when edits or commands run without asking), the model, the mode and a ring showing how full the context is.
- **Model picker by provider.** The model button opens the providers; an API provider opens its model list (search, context size, refresh) and Anthropic shows the effort levels; FreeLLMAPI, Claude Code CLI and ACP agents are chosen with one click (FreeLLMAPI routes with `auto` when no model is set).
- **Long pastes become attachments** (`pasted-text-1.txt`) from 3,000 characters or 60 lines; Ctrl+Shift+V keeps a paste in the message.
- **Control KingAgent from your phone (preview).** Settings → Remote control starts a small server on this computer; scan the QR code with your phone to open a web page that lists this project's conversations, starts new ones, sends messages, stops the agent and shows the work live. Each phone is paired once: it shows a 4-digit code and you allow it on the computer. Approvals and auto mode are off for a phone until you allow them per device; devices can be removed at any time and every call is logged in `logs/remote-audit.jsonl`. Routes: this computer only, through Tailscale (`tailscale serve`), or **home Wi-Fi**: HTTPS with a certificate this computer makes for its own addresses (Settings shows its fingerprint to compare on the phone; the browser warns once), and only devices on a private network can connect. New dependencies: `ws` 8.23.2 (MIT) and `qrcode-generator` 2.0.4 (MIT).

### Changed
- Gate 4K, 4M and 4O reports moved to `docs/archive/`.
- **Faster installation: about 40% fewer files.** The app is now packed into `app.asar`; only REA and the packages it depends on stay as separate files, because REA runs as its own process. Type definitions, TypeScript sources and README/CHANGELOG files of dependencies are no longer shipped. The installed app has ≈7,800 files instead of ≈12,800, so Windows Defender has far fewer files to scan. Build with `electron-builder --config electron-builder.config.cjs`.
- **README redesigned** with screenshots of the app, the phone page and Settings → Phone & web; architecture, roadmap, test results, design system, release checklist, multi-agent and remote-control documents brought up to date; `ws` and `qrcode-generator` added to the third-party licenses.

### Security
- **Dependency vulnerabilities closed:** `rea-agents` 7.1.0 (its `cross-spawn` 7.1.2 fixes a critical Windows command injection), `semver` 7.8.6 and `tar` 8.1.9. Remaining: moderate `glob`/`minimatch` advisories inside `electron-builder`, used only while building the installer.
- Browser agent: SSRF host blocklist hardened, redirects checked, failed sessions cleaned up.
- **Documents are parsed in a separate worker thread.** A crafted PDF or Office file can no longer freeze the app: `read_document` and `list_archive` run in a worker with a 30-second and 1 GB limit, and a document that exceeds them is reported as unreadable.
- **Multi-agent integration re-reads the git config.** An agent could add a git filter or diff driver to the repository config after its workspace was created; git would then run that program while KingAgent read or merged the agent's work. The config (including a worktree's own `config.worktree`) is now checked before every such git call and again right before the merge, and the step is refused if a risky key is present.

## [0.3.4] — 2026-12-09

### Added
- **Read PDF, Word, Excel, PowerPoint and OpenDocument files** with the new read-only `read_document` tool. PDF: text per page, metadata, outline, annotation text and page ranges; scanned pages without a text layer are reported, never invented (no OCR yet); Arabic stored in visual order is put back into reading order. Word: headings, lists, tables, headers, comments, footnotes, tracked changes. Excel: each cell with its formula and the value saved in the file (not recalculated), by sheet and row range. PowerPoint: slides in presentation order with tables and speaker notes. Document text is marked as data, not instructions.
- **`list_archive`** lists ZIP, JAR, APK and VSIX archives (and Office containers) without extracting anything, and warns about entries that would escape an extraction folder and about suspicious compression ratios.
- **`inspect_file`** identifies any workspace file by its bytes (not only its extension), reports metadata (image size, PDF version and encryption, JSON errors with line and column, text encoding) and states what KingAgent can and cannot do with it.
- New dependencies: `pdfjs-dist` 6.5.438 (Apache-2.0) and `fflate` 0.8.4 (MIT). Details and limits: [docs/FILE_INTELLIGENCE.md](docs/FILE_INTELLIGENCE.md), [docs/FILE_FORMAT_SUPPORT_MATRIX.md](docs/FILE_FORMAT_SUPPORT_MATRIX.md).
- **Choose the terminal's shell** in the terminal header: **PowerShell 7** (preferred when installed), **Windows PowerShell**, **Command Prompt (cmd)** and **Git Bash**, whichever are installed. The choice is remembered. cmd starts in code page 65001 and Windows PowerShell switches its console to UTF-8, so Arabic and other non-Latin text shows correctly; Git Bash stays in the project folder. Every shell is started by its absolute path, never from the project folder.
- **Multi-agent mode (off by default; Settings → Agents).** The main agent can split a large task between helper agents: 1–4 primary agents, each with 0–2 subagents (13 agents at most). Every agent works in its own git worktree and branch, so the project is untouched until you approve an integration. Agents never get more rights than your session (modes, permissions, tool lists and approvals are the existing ones), model choice comes from your configured providers (no model names are hard-coded), and one global limiter caps simultaneous model requests.
- **Review and integration:** conflict check by trial merge, optional verification command, credential scan of the diff, your approval, a checkpoint, then the merge; rollback by revert commit; `final_report` with an honest verification status (VERIFIED / PARTIAL / NOT VERIFIED / FAILED).
- **Restart recovery:** run state is saved; after a restart unfinished agents are marked *interrupted* and are never restarted automatically; `retry_agent` restarts one on request. Leftover merges and branches are reported, not deleted.
- **Agents tab:** hierarchy tree, agent cards, activity timeline, detail view, and Pause / Resume / Cancel / Cancel all / Retry / Report. Settings → Agents has validated, persisted options. All text in English, Arabic and German.
- Details, limits and what is not done: [docs/MULTI_AGENT.md](docs/MULTI_AGENT.md).

### Security
- **Programs are never started from the project folder on Windows.** Windows looks for a program named without a path in the working directory before PATH, and KingAgent starts git, PowerShell, MCP servers and CLI agents in the project folder: a `git.exe`, `powershell.exe` or `npx.cmd` committed to a repository could run just by opening it. git, MCP server commands, ACP agents and the Claude Code CLI are now resolved through PATH only (`src/main/exeResolve.ts`); PowerShell and taskkill come from the Windows system folder.
- **Auto mode no longer reads outside the project through PowerShell provider paths.** `Get-Content FileSystem::C:\…`, `HKCU:\…`, `Cert:\…`, `Env:…` and `-Path:value` forms were classified as read-only workspace reads and ran without approval. They now need approval like any other command.
- **PowerShell's own parser checks agent commands (Windows).** A helper process parses each command with `System.Management.Automation.Language.Parser`; only pipelines of commands with literal arguments count as plain, and every argument (each item of `a,b` arrays, `-Param:value`, values in typographic quotes) is checked by the same rules. Variables, sub-expressions, script blocks, member calls, type literals, redirections, assignments, `&`/`.` and parse errors need approval. The parser can only make a decision stricter; if it is unavailable, the pattern rules apply alone (they now also refuse commas and typographic quotes/dashes in arguments).

## [0.3.3] — 2026-12-08

### Added
- **Remote MCP servers.** An MCP server can now be a URL (Streamable HTTP, with a fallback to SSE for older servers) as well as a local program. Request headers such as `Authorization: Bearer …` are stored encrypted with DPAPI, like environment values. URLs must use `https://` (plain `http://` only on this computer).
- **Sign in with OAuth.** Servers that ask for sign-in show **Sign in** in the MCP panel: the browser opens, and the answer comes back to a one-time listener on `127.0.0.1` (OAuth 2.1 with PKCE, dynamic client registration, `state` checked, 5-minute limit). Tokens are stored encrypted and refreshed automatically; **Sign out** forgets them. A background reconnect never opens the browser by itself.
- **Integrations** (Settings → MCP servers → Integrations, the first screen): search, **Custom MCP**, a **Connected** bar, and sections *Popular*, *Developer tools*, *Design* and *More apps*. One click (sign-in) for Notion, Linear, Sentry, Supabase, Vercel, GitLab, Figma and Canva; a token for GitHub and PostHog; your own OAuth client for Gmail, Google Drive, Google Calendar and Slack, whose providers do not let apps register themselves; your own URL for Composio. Searching for something that is not listed offers the MCP Registry.
- **Your own OAuth client** for a remote server: client ID, secret (stored encrypted), scopes and a fixed callback port, for servers without dynamic client registration.
- **MCP Registry browser** (Settings → MCP servers → Browse MCP Registry): search the official registry (or any registry with the same API), see the exact command or URL, and add a server from its remote endpoint or its npm, PyPI or Docker package. Added servers start disabled; required values are listed.
- All new text is translated into Arabic and German.
- Plan: [docs/MCP_CONNECTIONS_PLAN.md](docs/MCP_CONNECTIONS_PLAN.md).
- **Project instructions:** `AGENTS.md`, `KINGAGENT.md` and `CLAUDE.md` at the project root are given to the agent (up to 16,000 characters together).
- **MCP servers reconnect automatically** after a crash (up to 3 attempts after 2, 5 and 15 s).
- **ESLint** (`npm run lint`) in CI, **CodeQL** code scanning and **Dependabot** updates for npm and GitHub Actions.
- **Permission modes (Gate 4K):** each session has a mode, chosen beside the message box or with Shift+Tab: **Auto**, **Accept Edits**, **Plan** and **Manual**. The main process enforces the mode for every agent operation (KingAgent's own tools, MCP tools, ACP agents; Claude Code gets the matching `--permission-mode`). Credential files, CI and other code-running configs, deleting files and high-risk commands always ask. Plan mode ends only when you approve the plan and pick the mode to run it in; you can also reject it. Approval dialogs show why approval is needed, the risk and the mode, mask credential values, and can stop the task. The activity panel shows the mode, the current operation and each tool's permission decision.

### Changed
- CI and release workflows use `actions/checkout`, `actions/setup-node` and `actions/upload-artifact` 7. Dependabot ignores major updates of `cross-spawn` (8 breaks the ACP agents) and `@types/node` (must match Electron's Node 24).
- Sessions in the former **Build** mode open in **Manual**, which asks exactly as Build did. The default mode for new sessions can be any of the four.
- Reading a credential file (`.env`, private keys, `.npmrc`, …) now asks first in every mode, and `search_files` no longer searches them. The *Read files* permission setting now applies to KingAgent's own read tools too.
- Plan mode can run read-only inspection commands (each one approved).
- The session list reads a small `<id>.meta.json` per session instead of every full transcript, so it stays fast with many long sessions. Older sessions get their meta file on first listing.

### Security
- **Electron fuses** in the packaged app: `--inspect`/`--inspect-brk` and `NODE_OPTIONS` are ignored, cookies are encrypted. A packaged build also refuses to start with `--remote-debugging-port`/`--remote-debugging-pipe` or `--inspect*` (`KINGAGENT_DEVTOOLS=1` still allows them for support).
- The `cross-spawn` 7.0.6 that `rea-agents` bundles (Windows command-injection advisories GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f) is replaced with the patched 7.1.2 after every install (`scripts/patch-bundled-deps.mjs`). `npm audit` still lists it because it reads the lockfile.
- Settings are validated field by field when loaded or saved: permission values, the Claude Code CLI permission mode and path, and every MCP server field. Invalid values fall back to safe defaults; only the bundled REA server can be marked built-in.
- The Claude Code CLI path is refused if it contains shell characters, and is quoted on Windows (paths with spaces such as `C:\Program Files\…` now work).
- The tool log (panel and `tool-log.jsonl`) masks credentials: values under names such as `token`, `password`, `api_key` or `Authorization`, and credential-shaped text anywhere (bearer tokens, GitHub/OpenAI/Anthropic/Slack/Google/AWS keys, JWTs, passwords in URLs).
- Connection strings (`DATABASE_URL`, `*_DSN`, `*_CONNECTION_STRING`, `REDIS_URL`, `MONGODB_URI`, …) are no longer passed to agent commands and MCP servers.

### Changed
- Faster start: the UI is minified and split. The terminal (xterm.js) and Settings load when first opened; the code loaded at start went from about 1.4 MB to 0.46 MB.
- `docs/` keeps the living documents; finished audit and gate reports moved to `docs/archive/`, and `GATE4L_DESIGN_SYSTEM.md` is now `DESIGN_SYSTEM.md`.

### Fixed
- An unclosed CSS rule from the 0.3.3 merge made the browser treat the MCP settings styles as nested rules, so the connection cards lost their layout.
- The explorer reloads by itself after the agent writes, edits or deletes files.
- Deleting a session shows an error when it fails instead of failing silently.
- MCP settings: environment and argument fields keep what you type (a line without `=` yet, or a new empty line, is no longer removed as you type).

## [0.3.2] — 2026-12-08

### Security
- Git calls run with repository hooks switched off and `log.showSignature=false`, so viewing history or discarding a file can no longer make a repository start a program (through `gpg.program` or a `post-checkout` hook). A repository-local `gpg.program` / `gpg.<format>.program` is refused like filters and diff drivers.
- Committing from the Git panel asks first when the repository has commit hooks: *Commit without hooks* or *Commit and run hooks*.
- Agent commands and MCP servers no longer inherit any credential-like environment variable (`*_TOKEN`, `*_SECRET`, `*_PASSWORD`, `*_API_KEY`, AWS keys, …), not just AI-provider keys. `KINGAGENT_ENV_ALLOW` lets named variables through.

### Fixed
- Command output keeps Arabic and other non-Latin text: Windows PowerShell now writes UTF-8, and characters split between two output chunks are no longer broken.
- The agent no longer corrupts files that are not UTF-8 (UTF-16, Windows-1256, …): it refuses to edit them and `read_file` says why.
- A running task's transcript is saved every few seconds, so a crash or forced quit keeps it.
- Deleting a session while its task ran could recreate the session file when the task stopped.
- Two writes to the same file no longer share a temporary file name.
- Tests that start git or PowerShell no longer time out on slow Windows machines (test timeout 20 s).

## [0.3.1] — 2026-12-07

### Added
- **OpenCode Zen and OpenCode Go** providers ([docs/OPENCODE.md](docs/OPENCODE.md)).
- **Unified model discovery:** the model picker shows context size, tool support and provider-reported pricing, with a *Find free models* filter (verified pricing only) and *Test connection / Test selected model / Test tool support* buttons ([docs/MODEL_DISCOVERY.md](docs/MODEL_DISCOVERY.md)).
- **License:** KingAgent is proprietary software, © 2026 Alking.ai (developed by Rashid), all rights reserved. `LICENSE` ships with the installer as `licenses\KINGAGENT-LICENSE.txt`; the installer's license page and the About dialog state the terms.

### Security
- Git calls can no longer be made to start programs by a repository's own config: `core.fsmonitor` is disabled, diffs run with `--no-textconv`, and a repository whose local config sets clean/smudge/process filters or diff `textconv`/`command` drivers is refused (#1).
- IPC handlers answer only the main frame of KingAgent's own window (#1).
- API keys sent in `x-api-key` / `api-key` headers no longer follow cross-origin redirects; model listing no longer sends a stored key to an unsaved base URL; error bodies are scrubbed of keys (Gate 4J).
- GitHub Actions are pinned to commit SHAs; the release tag reaches PowerShell as data, not as script text (#1).

### Fixed
- An edit is not written if the file changed on disk while its diff waited for approval, so newer changes are never overwritten (#1).
- A catastrophically backtracking search pattern can no longer freeze the app: searches run with a 3-second limit per batch of files (#1).
- Editing a file keeps its permission bits (an executable script stays executable) (#1).
- The release workflow creates exactly one GitHub release per tag (0.3.0 had produced duplicates).

### Changed
- README redesigned (#2).

## [0.3.0] — 2026-12-07

### Added
- **In-app updates** from GitHub Releases: KingAgent checks quietly, and downloads and installs a new version only when you click.
- GitHub Actions **release workflow**: pushing a `v<x.y.z>` tag builds the installer and publishes it with `latest.yml`.

### Changed
- FreeLLMAPI: evidence-based free-tier detection, validation, routing and UI fixes (Gate 4I.1).

## [0.2.0] — 2026-12-07

### Added
- Native **FreeLLMAPI** gateway provider: registration, model discovery, model selector and execution (Gate 4I, [docs/FREELLMAPI.md](docs/FREELLMAPI.md)).

## [0.1.0] — 2026-12-06

First public release: plan → build workflow with approval for every edit and command, a catalog of AI-provider presets, built-in REA reverse-engineering server, terminal and Git panels, persistent sessions, DPAPI-encrypted secrets.

[0.3.2]: https://github.com/MOT1209/KINGAGENTCODE/releases/tag/v0.3.2
[0.3.1]: https://github.com/MOT1209/KINGAGENTCODE/releases/tag/v0.3.1
[0.3.0]: https://github.com/MOT1209/KINGAGENTCODE/releases/tag/v0.3.0
[0.2.0]: https://github.com/MOT1209/KINGAGENTCODE/releases/tag/v0.2.0
[0.1.0]: https://github.com/MOT1209/KINGAGENTCODE/releases/tag/v0.1.0
