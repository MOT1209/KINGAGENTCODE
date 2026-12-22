<div align="center">

<img src="apps/kingagent/build/icon.png" alt="KingAgent logo" width="112" height="112" />

# KingAgent

### KINGAGENT — General-Purpose AI Agent that asks before it acts.

Code, document reading and supervised desktop control — you approve every edit, command and desktop step,<br/>
and keep going from your phone. With a reverse-engineering workbench built in.

[![Latest release](https://img.shields.io/github/v/release/MOT1209/KINGAGENTCODE?style=for-the-badge&color=F5B83D&label=release)](https://github.com/MOT1209/KINGAGENTCODE/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/MOT1209/KINGAGENTCODE/ci.yml?branch=main&style=for-the-badge&label=CI)](https://github.com/MOT1209/KINGAGENTCODE/actions/workflows/ci.yml)
![Windows 11](https://img.shields.io/badge/Windows%2011-x64-0A0D14?style=for-the-badge&logo=windows)

![Electron](https://img.shields.io/badge/Electron-45-47848F?style=flat-square&logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-19-149ECA?style=flat-square&logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Tests](https://img.shields.io/badge/tests-728-2EA043?style=flat-square)
![Languages](https://img.shields.io/badge/UI-English%20·%20العربية%20·%20Deutsch-F5B83D?style=flat-square)
[![License](https://img.shields.io/badge/license-proprietary-B91C1C?style=flat-square)](LICENSE)

[**Download**](#-download) · [What's new](#-whats-new) · [Features](#-features) · [Phone & web](#-control-it-from-your-phone) · [Security](#-security-model) · [Build](#-build-from-source) · [Docs](#-documentation)

<sub>by <b>Alking.ai</b> · developed by Rashid</sub>

<br/>

<img src="docs/images/kingagent-desktop.png" alt="KingAgent: a conversation in which the agent reads a route, edits it with approval, and reports; the activity panel shows the tool timeline and the changed file" width="920" />

</div>

---

KingAgent is an AI agent for your Windows desktop, on its way to becoming general-purpose. Today it handles coding, reads your documents, analyses CSV, Excel and SQLite data (exact calculations, CSV/Excel/SVG chart export) and can operate a desktop window you hand over; research, document writing and email/calendar agents exist as tested building blocks but are not yet available in the app (see [known limitations](docs/KNOWN_LIMITATIONS.md)). For code it opens a local repository, **plans** a change, **implements** it while you approve each file edit and command, **runs your tests** and **reports** what it did. You pick the model (50+ providers, local models included) and how much it may do on its own. Its reverse-engineering workspace is powered by [REA](https://github.com/morluto/rea) (MIT).

```
 Open a repository ──► Describe a task ──► Agent plans (read-only)
                                                   │
       Review & commit ◄── Tests run ◄── You approve each edit and command
```

> [!NOTE]
> KingAgent is an independent product. It is not affiliated with or endorsed by Anthropic, OpenAI, Google or any other model provider.

## 🆕 What's new

Highlights of recent releases ([changelog](CHANGELOG.md)):

| | |
|---|---|
| ✍️ **A new message box** | `/` commands, `@` files, `$` skills, `#` earlier conversations, images you can draw on before sending, long pastes as attachments, and a provider → model picker. |
| 📱 **Phone & web** | Pair your phone with a QR code and follow, steer and approve the agent from anywhere — through Tailscale or on your home Wi-Fi. |
| 🌿 **Git, all the way** | New branch, **push** and **Create pull request** from the Git panel, plus the files each turn changed. |
| ⚡ **Smaller install** | Packed into `app.asar`: about 40% fewer files to install and scan. |

## 📥 Download

| | |
|---|---|
| **Installer** | `KingAgent-Setup-<version>.exe` from the [latest release](https://github.com/MOT1209/KINGAGENTCODE/releases/latest) |
| **Requirements** | Windows 11 x64 |
| **Updates** | Built in: KingAgent checks GitHub Releases, tells you when a version is ready, and downloads and installs it only when you click |

> [!IMPORTANT]
> The installer (~200 MB) is **not code-signed** yet, so Windows SmartScreen shows a warning: choose **More info → Run anyway**. The first start takes about 30–40 seconds.

| What | Where |
|---|---|
| Installed app (per user) | `%LOCALAPPDATA%\Programs\KingAgent-Alking` |
| Start-menu shortcut | **KingAgent (Alking.ai)** |
| Settings, sessions, logs | `%APPDATA%\KingAgent-Alking` (kept on uninstall) |

## ✨ Features

<table>
<tr>
<td width="50%" valign="top">

### 🧭 Plan → Build
The agent explores and plans **read-only** first, then works in the mode you pick: **Plan**, **Manual**, **Accept Edits** or **Auto** (Shift+Tab).

</td>
<td width="50%" valign="top">

### 🛡️ Approval for every change
Each edit is shown as a **diff** and each command **in full** before it runs. Decline with feedback and the agent adapts.

</td>
</tr>
<tr>
<td valign="top">

### ✍️ A message box that knows your project
`/` commands and project scripts from `kingagent.json`, `@` files, `$` skills (`SKILL.md`), `#` earlier conversations, images with an annotation editor. Finished turns fold into **"Worked for 7.4s"** with the files they changed.

</td>
<td valign="top">

### 📱 Phone & web
A paired phone lists the project's conversations, starts new ones, sends, stops and — if you allow it — approves. Everything still runs on your computer.

</td>
</tr>
<tr>
<td valign="top">

### 🔌 50+ provider presets
Model labs, gateways, inference platforms, enterprise clouds, Asian providers, local servers, the Claude Code CLI and ACP agents — see [AI providers](#-ai-providers).

</td>
<td valign="top">

### 🔬 Built-in reverse engineering
**REA** starts automatically and gives the agent 270+ analysis tools, plus a console for running them yourself.

</td>
</tr>
<tr>
<td valign="top">

### 📄 Reads your documents
PDF, Word, Excel, PowerPoint, OpenDocument and archives, parsed in an isolated worker so a crafted file cannot freeze the app — see [file intelligence](docs/FILE_INTELLIGENCE.md).

</td>
<td valign="top">

### 🤝 Multi-agent mode
Optional: the main agent splits a large task between helper agents in their own git worktrees; you review each integration — see [multi-agent](docs/MULTI_AGENT.md).

### 🖥️ Computer Agent (preview, Windows)
The agent can operate one desktop window you hand over: list windows, screenshot (with optional vision analysis by your configured model), read the UI tree, and click, type, press allowlisted keys or scroll — each step approved by you and verified afterwards. If you set Computer use to Allow, low-risk steps (scrolling, moving focus, typing one line into a named field) run without asking; sending, deleting, paying and confirming always ask. Sign-in, password, payment and security screens are refused. **Stop** in the Computer panel — or **Ctrl+Alt+Esc** from any app — halts it at once. Quick commands such as "scroll down 2" or "مرر لتحت" run instantly from the panel.

</td>
</tr>
<tr>
<td valign="top">

### 🖥️ Terminal & Git inside the app
A real terminal (PowerShell 7, Windows PowerShell, cmd, Git Bash), Git status, diffs, history, commits, new branches, push and pull requests.

</td>
<td valign="top">

### 🔗 Connect your apps
Local and **remote MCP servers** with OAuth sign-in (GitHub, Notion, Linear, Figma, Canva, Gmail and Drive through Composio) and the official **MCP Registry**.

</td>
</tr>
<tr>
<td valign="top">

### 💾 Persistent sessions
Transcripts, titles and token usage survive restarts; every tool call is written to a local audit log.

</td>
<td valign="top">

### 🌍 English, العربية, Deutsch
The whole interface in three languages, right-to-left for Arabic, and the agent can answer in yours.

</td>
</tr>
</table>

## 📱 Control it from your phone

<table>
<tr>
<td width="300" valign="top">
<img src="docs/images/kingagent-phone.png" alt="The phone page: a conversation with the agent's answer and a message box" width="280" />
</td>
<td valign="top">

Turn it on in **Settings → Phone & web**, choose how the phone reaches your computer, and scan the QR code.

| Route | For | HTTPS |
|---|---|---|
| **Tailscale** (recommended) | Anywhere — your own private network | Real certificate (`tailscale serve`) |
| **Home Wi-Fi** | Phones on the same Wi-Fi | This computer's own certificate: the browser warns once; compare the fingerprint shown in Settings |
| **This computer only** | Trying it in a browser | — |

**Safe by default.** Off until you turn it on. Each phone shows a 4-digit code that you allow on the computer. A new phone can read conversations and send messages; approving actions and Auto mode stay off until you allow them for that device. Remove a device and it is cut off at once. Every call is logged.

Details: [design and decisions](docs/REMOTE_CONTROL_PLAN.md) · [security](docs/SECURITY_REVIEW.md) · [limits](docs/KNOWN_LIMITATIONS.md)

</td>
</tr>
</table>

<details>
<summary><b>Settings → Phone & web</b></summary>
<br/>
<img src="docs/images/kingagent-remote-settings.png" alt="Settings, Phone and web: allow phones to connect, choose Tailscale, this computer only or home Wi-Fi, port, status and Pair a device" width="860" />
</details>

## 🔌 AI providers

Pick a preset in **Settings → AI providers**, add a key (or none for local models) and **Fetch models**. The model button in the message box opens your providers, then that provider's models. The picker shows context size, tool support and pricing reported by the provider, has a **Find free models** filter (verified pricing only, never guessed from names), and **Test connection / Test selected model / Test tool support** buttons — see [model discovery](docs/MODEL_DISCOVERY.md).

| Category | Examples |
|---|---|
| Model labs (API key) | Anthropic, OpenAI, Google Gemini, xAI, Mistral, Cohere, Perplexity |
| Gateways & aggregators | [FreeLLMAPI](docs/FREELLMAPI.md) (self-hosted), [OpenCode Zen and OpenCode Go](docs/OPENCODE.md), OpenRouter |
| Inference platforms & routers | Groq, Together AI, Fireworks, Cerebras, DeepInfra, Hugging Face, Vercel AI Gateway, … |
| Enterprise cloud | Azure OpenAI, Microsoft Foundry, AWS Bedrock, Google Vertex AI |
| China & Asia | DeepSeek, Alibaba Qwen, Moonshot Kimi, Z.ai GLM, MiniMax, StepFun, Baidu ERNIE, … |
| Local & self-hosted | Ollama, LM Studio, llama.cpp, vLLM, SGLang, Jan, LocalAI, … |
| Subscriptions & agents | Claude Code CLI, any ACP agent |
| Custom | Any OpenAI-compatible (Chat Completions or Responses) or Anthropic-compatible endpoint |

Validated against real models so far: Gemini, Ollama and the Claude Code CLI — see [provider validation](docs/PROVIDER_VALIDATION.md). For a free local setup, start Ollama and choose **Local model**.

## 🔐 Security model

KingAgent runs AI-written changes on your machine, so its defaults are strict:

- **Nothing changes without you.** Each session has a mode beside the message box (Shift+Tab switches): **Manual** asks before writes, commands and MCP tools (the default settings); **Accept Edits** applies workspace edits without asking; **Auto** also runs read-only inspection commands; **Plan** is read-only until you approve its plan. The main process enforces the mode; credential files, CI configs, deletions and high-risk commands always ask. A file that changes while a diff waits for approval is not overwritten.
- **Confined to the project.** Every agent path is resolved — symlinks included — and refused outside the open folder; `.git` internals are never written. Attached `@` files go through the same check.
- **Secrets stay local.** Provider keys and MCP secrets are encrypted with Windows DPAPI, never reach the UI, and credential-like variables are removed from the environment of agent commands and MCP servers.
- **Untrusted repositories.** Git calls cannot be made to start programs by a repository's own config (`core.fsmonitor` is disabled; filters and diff drivers are refused), documents are parsed in a separate worker, and data files in a separate process that is stopped after 60 seconds.
- **Desktop control is supervised.** The Computer Agent acts only on the window you authorise (re-validated by handle and process before every step); every screenshot needs your approval, and so does every click, key and text unless you set Computer use to Allow, which lets only low-risk input through (never sending, deleting, paying or confirming); `Plan` refuses input, and Settings → Permissions → Computer use = Never turns it off. Screen text is passed to the model as untrusted data.
- **Phones are guests.** A paired device reaches only 14 allowlisted actions on the open project, never settings, keys, the terminal or Git; approvals from a phone need your permission per device.
- **Hardened app shell.** Sandboxed renderer with a strict CSP, IPC accepted only from KingAgent's own window, DevTools and debugging ports refused in installed builds.

Details and known gaps: [security review](docs/SECURITY_REVIEW.md) · [known limitations](docs/KNOWN_LIMITATIONS.md).

## 🛠️ Build from source

**Requirements:** Windows 11 x64 · git · Node.js 22+ with npm (CI uses Node 24) · ~3 GB free disk space.

```powershell
git clone https://github.com/MOT1209/KINGAGENTCODE.git
cd KINGAGENTCODE
git submodule update --init rea      # REA source; needed only to build the installer (license files)
cd apps\kingagent
npm ci                               # locked dependencies, including the bundled REA (rea-agents)
npm run build
npm start                            # or: npm run dev (hot reload)
```

Then **open a project folder**, pick a provider with the model button and add its key under **Settings → AI providers**. Without a stored key, the Anthropic provider uses `ANTHROPIC_API_KEY` or an `ant auth login` profile.

> [!WARNING]
> **Do not clone with `--recurse-submodules` or run `git submodule update --init --recursive` on Windows.** REA's nested submodule `rea/third_party/unblob` contains a file name that is invalid on Windows. KingAgent only needs the top level of `rea/`; if a recursive clone already failed, run `git submodule update --init rea` to recover.

> [!TIP]
> - The first `npm start` / `npm run dev` downloads the Electron binary (~100 MB).
> - `npm ci` can take 15–20 minutes on a slow connection because the REA package is large.
> - The built-in REA server's first start can take up to a minute.

### Test

```powershell
cd apps\kingagent
npm run typecheck
npm run lint
npm test                                                                   # default suite; opt-in live tests are skipped
$env:KINGAGENT_REA_TEST = "1"; npx vitest run tests/rea.runtime.test.ts    # starts the real REA (15–45 s)
# Live model check (key only from the environment), e.g. a local Ollama model:
$env:KINGAGENT_LIVE_KIND = "openai-compatible"; $env:KINGAGENT_LIVE_BASEURL = "http://127.0.0.1:11434/v1"; $env:KINGAGENT_LIVE_MODEL = "qwen2.5:1.5b"; npx vitest run tests/providers.live.test.ts
```

CI runs the typecheck, lint, tests, production build, REA runtime tests and a packaged-build check on Windows for every push and pull request to `main`, plus CodeQL. Results and history: [docs/TEST_RESULTS.md](docs/TEST_RESULTS.md).

### Build the installer

```powershell
cd apps\kingagent
npm run icons        # regenerate build\icon.ico / icon.png (optional)
npm run dist:win     # → apps\kingagent\release\KingAgent-Setup-<version>.exe
npm run dist:dir     # unpacked build in release\win-unpacked\ for quick checks
```

### Release

Bump `version` in `apps/kingagent/package.json`, add the version to [`CHANGELOG.md`](CHANGELOG.md), merge to `main`, then push a matching tag (example for 0.4.0):

```powershell
git fetch origin
git tag v0.4.0 origin/main
git push origin v0.4.0
```

The [release workflow](.github/workflows/release.yml) checks that the tag matches `package.json`, runs the tests, builds the installer and publishes it with `latest.yml`, which the in-app updater reads. Checklist: [RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md).

## 🗂️ Repository layout

| Path | What it is |
|---|---|
| `apps/kingagent/src/main/` | Electron main process: agent loop, tools, approvals, providers, Git, MCP, files, multi-agent, remote control, updater |
| `apps/kingagent/src/renderer/` | React UI, and the phone page (`remote.html`, `remote/`) |
| `apps/kingagent/src/rea/` | All REA-specific integration code |
| `apps/kingagent/tests/` | Vitest suites (unit, end-to-end, opt-in live and REA runtime tests) |
| `rea/` | Upstream REA source, unmodified (git submodule) |
| `docs/` | Architecture, security, plans, test results, licenses, screenshots |
| `research_notes/`, `reports/` | Provider research behind the preset catalog |

## 📚 Documentation

| Topic | Document |
|---|---|
| Architecture | [ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Security review | [SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md) |
| Known limitations | [KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) |
| Phone & web (remote control) | [REMOTE_CONTROL_PLAN.md](docs/REMOTE_CONTROL_PLAN.md) |
| Multi-agent mode | [MULTI_AGENT.md](docs/MULTI_AGENT.md) |
| File intelligence · format support | [FILE_INTELLIGENCE.md](docs/FILE_INTELLIGENCE.md) · [FILE_FORMAT_SUPPORT_MATRIX.md](docs/FILE_FORMAT_SUPPORT_MATRIX.md) |
| Model discovery and provider tests | [MODEL_DISCOVERY.md](docs/MODEL_DISCOVERY.md) |
| FreeLLMAPI gateway · OpenCode Zen and Go | [FREELLMAPI.md](docs/FREELLMAPI.md) · [OPENCODE.md](docs/OPENCODE.md) |
| MCP connections | [MCP_CONNECTIONS_PLAN.md](docs/MCP_CONNECTIONS_PLAN.md) |
| Provider validation | [PROVIDER_VALIDATION.md](docs/PROVIDER_VALIDATION.md) |
| Design system | [DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md) |
| Test results | [TEST_RESULTS.md](docs/TEST_RESULTS.md) |
| Roadmap | [IMPLEMENTATION_ROADMAP.md](docs/IMPLEMENTATION_ROADMAP.md) |
| Release checklist | [RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md) |
| Changelog | [CHANGELOG.md](CHANGELOG.md) |
| Instructions for AI coding agents | [AGENT.md](AGENT.md) |
| Third-party licenses | [THIRD_PARTY_LICENSES.md](docs/THIRD_PARTY_LICENSES.md) |

<details>
<summary><b>Audit and gate reports (archived in <code>docs/archive/</code>)</b></summary>

| Report | Documents |
|---|---|
| Project audit | [PROJECT_AUDIT.md](docs/archive/PROJECT_AUDIT.md) |
| Stabilization & dependencies | [FINAL_STABILIZATION_AUDIT.md](docs/archive/FINAL_STABILIZATION_AUDIT.md) · [GATE4_DEPENDENCY_AUDIT.md](docs/archive/GATE4_DEPENDENCY_AUDIT.md) |
| Gate 4G | [Audit](docs/archive/GATE4G_AUDIT.md) · [Windows release](docs/archive/WINDOWS_RELEASE_REPORT.md) · [REA runtime](docs/archive/REA_RUNTIME_VALIDATION.md) · [CI](docs/archive/CI_VALIDATION.md) · [Final report](docs/archive/GATE4G_FINAL_REPORT.md) |
| Gate 4I (FreeLLMAPI) | [Final report](docs/archive/GATE4I_FINAL_REPORT.md) · [4I.1 final report](docs/archive/GATE4I1_FINAL_REPORT.md) |
| Gate 4J (providers, OpenCode) | [Final report](docs/archive/GATE4J_FINAL_REPORT.md) |
| Gate 4K (permission modes) | [Final report](docs/archive/GATE4K_FINAL_REPORT.md) |
| Gate 4L (UI) | [UI audit](docs/archive/GATE4L_UI_AUDIT.md) · [Final report](docs/archive/GATE4L_FINAL_REPORT.md) |
| Gate 4M (multi-agent UI) | [UI audit](docs/archive/GATE4M_UI_AUDIT.md) · [Final report](docs/archive/GATE4M_FINAL_REPORT.md) |
| Gate 4O (file intelligence) | [Agent tools audit](docs/archive/GATE4O_AGENT_TOOLS_AUDIT.md) · [Dependency decision](docs/archive/GATE4O_DEPENDENCY_DECISION.md) |

</details>

## ⚖️ License

KingAgent is **proprietary software**. Copyright © 2026 Alking.ai (developed by Rashid). All rights reserved.

- You may install and use the official releases published on the [releases page](https://github.com/MOT1209/KINGAGENTCODE/releases).
- The source code in this repository is **not** licensed for use, copying, modification or redistribution without written permission from Alking.ai.
- Bundled third-party components, including REA (MIT), keep their own licenses — see [third-party licenses](docs/THIRD_PARTY_LICENSES.md).

Full terms: [`LICENSE`](LICENSE).

---

<div align="center">

<img src="apps/kingagent/build/icon.png" alt="" width="40" height="40" />

**KingAgent** · © 2026 Alking.ai · Developed by Rashid · All rights reserved<br/>
Reverse-engineering engine: [REA](https://github.com/morluto/rea) (MIT)

</div>
