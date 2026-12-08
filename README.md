<div align="center">

<img src="apps/kingagent/build/icon.png" alt="KingAgent logo" width="120" height="120" />

# KingAgent

**An AI coding desktop that asks before it acts — with a reverse-engineering workbench built in.**

[![Latest release](https://img.shields.io/github/v/release/MOT1209/KINGAGENTCODE?style=flat-square&color=F5B83D&label=release)](https://github.com/MOT1209/KINGAGENTCODE/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/MOT1209/KINGAGENTCODE/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/MOT1209/KINGAGENTCODE/actions/workflows/ci.yml)
![Platform](https://img.shields.io/badge/platform-Windows%2011%20x64-0A0D14?style=flat-square&logo=windows)
![Electron](https://img.shields.io/badge/Electron-45-47848F?style=flat-square&logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-19-149ECA?style=flat-square&logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?style=flat-square&logo=typescript&logoColor=white)
[![License](https://img.shields.io/badge/license-proprietary-B91C1C?style=flat-square)](LICENSE)

[**Download**](#-download) · [Features](#-features) · [Providers](#-ai-providers) · [Security](#-security-model) · [Build from source](#-build-from-source) · [Docs](#-documentation)

<sub>by <b>Alking.ai</b> · developed by Rashid</sub>

</div>

---

KingAgent opens a local repository, **plans** a change with an AI agent, **implements** it while you approve every file edit and command, **runs your tests** and **reports** what it did. Its reverse-engineering workspace is powered by [REA](https://github.com/morluto/rea) (MIT).

```
 Open a repository ──► Describe a task ──► Agent plans (read-only)
                                                   │
       Review & commit ◄── Tests run ◄── You approve each edit and command
```

**Multi-agent mode** (optional, off by default): the main agent can delegate parts of a large task to helper agents that work in isolated git worktrees; you review and approve each integration. See [docs/MULTI_AGENT.md](docs/MULTI_AGENT.md).

> [!NOTE]
> KingAgent is an independent product. It is not affiliated with or endorsed by Anthropic, OpenAI, Google or any other model provider.

## 📥 Download

| | |
|---|---|
| **Installer** | `KingAgent-Setup-<version>.exe` from the [latest release](https://github.com/MOT1209/KINGAGENTCODE/releases/latest) |
| **Requirements** | Windows 11 x64 |
| **Updates** | Built in since 0.3.0: KingAgent checks GitHub Releases, tells you when a version is ready, and downloads and installs it only when you click |

> [!IMPORTANT]
> The installer (~200 MB) is **not code-signed** yet, so Windows SmartScreen shows a warning: choose **More info → Run anyway**. Installing takes a few minutes on machines with real-time antivirus scanning, and the first start takes about 30–40 seconds.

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
The agent explores and plans **read-only** first. It edits files and runs commands only after you approve the plan.

</td>
<td width="50%" valign="top">

### 🛡️ Approval for every change
Each edit is shown as a **diff** and each command **in full** before it runs. Decline with feedback and the agent adapts.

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

### 🖥️ Terminal & Git inside the app
A real PTY terminal, Git status, diffs, history and local commits — never a push.

</td>
<td valign="top">

### 💾 Persistent sessions
Transcripts and token usage survive restarts; every tool call is written to a local audit log.

</td>
</tr>
<tr>
<td valign="top">

### 🔗 Connect your apps
Local and **remote MCP servers** with OAuth sign-in: GitHub, Notion, Linear, Figma, Canva, and Gmail, Google Drive or YouTube through Composio.

</td>
<td valign="top">

### 🧩 MCP Registry
Search the official **MCP Registry** in Settings and add a server in one click; it starts disabled until you review it.

</td>
</tr>
</table>

## 🔌 AI providers

Pick a preset in **Settings → AI providers**, add a key (or none for local models) and **Fetch models**. The model picker shows context size, tool support and pricing reported by the provider, has a **Find free models** filter (verified pricing only, never guessed from names), and **Test connection / Test selected model / Test tool support** buttons — see [model discovery](docs/MODEL_DISCOVERY.md).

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

- **Nothing changes without you.** Each session has a permission mode beside the composer (Shift+Tab switches): **Manual** asks before writes, commands and MCP tools (the default settings); **Accept Edits** applies workspace edits without asking; **Auto** also runs read-only inspection commands; **Plan** is read-only until you approve its plan. The main process enforces the mode; credential files, CI configs, deletions and high-risk commands always ask. A file that changes while a diff waits for approval is not overwritten.
- **Confined to the project.** Every agent path is resolved — symlinks included — and refused outside the open folder; `.git` internals are never written.
- **Secrets stay local.** Provider keys and MCP secrets are encrypted with Windows DPAPI, never reach the UI, and AI-provider keys are removed from the environment of agent commands and MCP servers.
- **Untrusted repositories.** Git calls cannot be made to start programs by a repository's own config (`core.fsmonitor` is disabled; filters and diff drivers are refused).
- **Hardened app shell.** Sandboxed renderer with a strict CSP, IPC accepted only from KingAgent's own window, DevTools hidden in installed builds.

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

Then **open a project folder**, pick a provider in the top bar and add its key under **Settings → AI providers**. Without a stored key, the Anthropic provider uses `ANTHROPIC_API_KEY` or an `ant auth login` profile.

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
npm test                                                                   # default suite; opt-in live tests are skipped
$env:KINGAGENT_REA_TEST = "1"; npx vitest run tests/rea.runtime.test.ts    # starts the real REA (15–45 s)
# Live model check (key only from the environment), e.g. a local Ollama model:
$env:KINGAGENT_LIVE_KIND = "openai-compatible"; $env:KINGAGENT_LIVE_BASEURL = "http://127.0.0.1:11434/v1"; $env:KINGAGENT_LIVE_MODEL = "qwen2.5:1.5b"; npx vitest run tests/providers.live.test.ts
```

CI runs the typecheck, tests, production build and REA runtime tests on Windows for every push and pull request to `main`. Results and history: [docs/TEST_RESULTS.md](docs/TEST_RESULTS.md).

### Build the installer

```powershell
cd apps\kingagent
npm run icons        # regenerate build\icon.ico / icon.png (optional)
npm run dist:win     # → apps\kingagent\release\KingAgent-Setup-<version>.exe
npm run dist:dir     # unpacked build in release\win-unpacked\ for quick checks
```

### Release

Bump `version` in `apps/kingagent/package.json`, add the version to [`CHANGELOG.md`](CHANGELOG.md), merge to `main`, then push a matching tag (example for 0.3.2):

```powershell
git fetch origin
git tag v0.3.2 origin/main
git push origin v0.3.2
```

The [release workflow](.github/workflows/release.yml) checks that the tag matches `package.json`, runs the tests, builds the installer and publishes it with `latest.yml`, which the in-app updater reads.

## 🗂️ Repository layout

| Path | What it is |
|---|---|
| `apps/kingagent/src/main/` | Electron main process: agent loop, tools, approvals, providers, Git, MCP, updater |
| `apps/kingagent/src/renderer/` | React UI |
| `apps/kingagent/src/rea/` | All REA-specific integration code |
| `apps/kingagent/tests/` | Vitest suites (unit, end-to-end, opt-in live and REA runtime tests) |
| `rea/` | Upstream REA source, unmodified (git submodule) |
| `docs/` | Architecture, security, audits, test results, licenses |
| `research_notes/`, `reports/` | Provider research behind the preset catalog |

## 📚 Documentation

| Topic | Document |
|---|---|
| Architecture | [ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Security review | [SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md) |
| Known limitations | [KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) |
| FreeLLMAPI gateway | [FREELLMAPI.md](docs/FREELLMAPI.md) |
| OpenCode Zen and Go | [OPENCODE.md](docs/OPENCODE.md) |
| Model discovery and provider tests | [MODEL_DISCOVERY.md](docs/MODEL_DISCOVERY.md) |
| Instructions for AI coding agents | [AGENT.md](AGENT.md) |
| Provider validation | [PROVIDER_VALIDATION.md](docs/PROVIDER_VALIDATION.md) |
| Test results | [TEST_RESULTS.md](docs/TEST_RESULTS.md) |
| Changelog | [CHANGELOG.md](CHANGELOG.md) |
| Design system | [DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md) |
| MCP connections | [MCP_CONNECTIONS_PLAN.md](docs/MCP_CONNECTIONS_PLAN.md) |
| Release checklist | [RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md) |
| Roadmap | [IMPLEMENTATION_ROADMAP.md](docs/IMPLEMENTATION_ROADMAP.md) |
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
| Gate 4L (UI) | [UI audit](docs/archive/GATE4L_UI_AUDIT.md) · [Final report](docs/archive/GATE4L_FINAL_REPORT.md) |

</details>

## ⚖️ License

KingAgent is **proprietary software**. Copyright © 2026 Alking.ai (developed by Rashid). All rights reserved.

- You may install and use the official releases published on the [releases page](https://github.com/MOT1209/KINGAGENTCODE/releases).
- The source code in this repository is **not** licensed for use, copying, modification or redistribution without written permission from Alking.ai.
- Bundled third-party components, including REA (MIT), keep their own licenses — see [third-party licenses](docs/THIRD_PARTY_LICENSES.md).

Full terms: [`LICENSE`](LICENSE).

---

<div align="center">

**KingAgent** · © 2026 Alking.ai · Developed by Rashid · All rights reserved<br/>
Reverse-engineering engine: [REA](https://github.com/morluto/rea) (MIT)

</div>
