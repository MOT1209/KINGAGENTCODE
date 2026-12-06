# KingAgent — Known Limitations

Current as of Gate 4F (2026-12-06). "Not verified" means it was not exercised; it does not mean it is broken.

## Verification gaps

| Area | Status |
|---|---|
| Real AI model calls | Verified with Google Gemini (AI Studio) only, in the installed app (Gate 4F). Anthropic, OpenAI and other providers are not verified with real keys. |
| Claude Code CLI and ACP agents (Gemini, Copilot, Codex, Grok…) in the running app | Not verified. ACP was tested with a scripted agent; a real opencode agent completed the `initialize` handshake only. |
| Agent-driven REA analysis | Not verified with a real model. REA itself was verified: server start, tool discovery, real tool execution on a PE binary. |
| Installed application (from the NSIS installer) | Verified in Gate 4F: install, upgrade install, launch, REA, terminal, approvals, Gemini task, session restore, uninstall. Driven through the DevTools protocol, not by hand. |
| Frida-based REA tools | Native binding loads on Electron's Node; the tools themselves were not run. |
| ESLint | Not configured. |
| UI automation | No test framework; live UI checks were done manually through the DevTools protocol. |

## Functional limitations

- **Context management:** long sessions shorten the oldest tool outputs at 70 % of the provider's context limit — except Anthropic with adaptive thinking, whose history cannot be edited safely; those sessions rely on the 1M-token context.
- **MCP servers** do not reconnect automatically after a crash; use Restart in the MCP panel.
- **Claude Code CLI provider** bypasses KingAgent's approval dialogs (Claude Code's own permission mode applies).
- **Model IDs** in the provider catalog are researched suggestions (December 2026) and change often; use "Fetch models".
- **Coding-plan subscriptions** (Z.ai, Kimi, Alibaba, BytePlus) may forbid third-party clients; KingAgent shows the terms but cannot enforce them.
- **Google Vertex** needs an OAuth token that expires about hourly; Claude on Vertex is not supported.
- **UI language** is English only.
- **REA's first start** takes 15–45 s (longer on slow disks); native decompilation needs Ghidra/IDA/Hopper installed separately.

## Platform and packaging

- **Windows only** has been built and tested.
- **Installer is unsigned** → SmartScreen warning.
- **Installer size ≈ 199 MB** because `asar` is disabled (REA runs bridge scripts from its package folder). The app has ≈12,300 files, so installing takes several minutes on machines with real-time antivirus scanning, and the first start takes ~30–40 s.
- **Separated from the earlier "KingAgent" v0.5.7** (MOT1209/KingAgent), which uses `%APPDATA%\KingAgent`, `%LOCALAPPDATA%\Programs\KingAgent` and the shortcut `KingAgent.lnk`. Gate 4F found the 0.1.0 build clashing on all three; since then KingAgent stores data in `%APPDATA%\KingAgent-Alking`, installs to `%LOCALAPPDATA%\Programs\KingAgent-Alking` and uses the shortcut "KingAgent (Alking.ai)". Data written by earlier development builds to `%APPDATA%\KingAgent` is **not migrated** (that folder is shared with the other app); re-enter provider keys once.
- **Clone on Windows:** `--recurse-submodules` fails because of a file name in REA's nested `unblob` submodule; use `git submodule update --init rea` (see README).
- **Building the installer** needs the `rea/` submodule for two license files.
- **First run downloads Electron** (Electron 45 downloads its binary on first use, not during `npm ci`).
- On the build machine each `git` process took ~0.5 s (antivirus); the Git panel may feel slow on similar systems.

## Security-related

- Agent commands, MCP servers and ACP agents inherit the user's environment variables (including any API keys set there).
- MCP server `env` values are stored unencrypted in `settings.json`.
- "Toggle Developer Tools" stays available in the production menu.
