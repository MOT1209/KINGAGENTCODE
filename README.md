<div align="center">

<img src="apps/kingagent/build/icon.png" alt="KingAgent logo" width="112" height="112" />

# KingAgent

### AI coding desktop with built-in reverse engineering

**by Alking.ai** · Developed by Rashid

![Version](https://img.shields.io/badge/version-0.1.0-F5B83D?style=flat-square)
![Platform](https://img.shields.io/badge/platform-Windows%2011%20x64-0A0D14?style=flat-square&logo=windows)
![Electron](https://img.shields.io/badge/Electron-45-47848F?style=flat-square&logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-19-149ECA?style=flat-square&logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Tests](https://img.shields.io/badge/tests-100%20passed-2EA043?style=flat-square)
[![CI](https://github.com/MOT1209/KINGAGENTCODE/actions/workflows/ci.yml/badge.svg)](https://github.com/MOT1209/KINGAGENTCODE/actions/workflows/ci.yml)

[Quick start](#-quick-start) · [Features](#-features) · [Build the installer](#-build-the-windows-installer) · [Documentation](#-documentation)

</div>

---

KingAgent opens a local repository, **plans** a change with an AI agent, **implements** it with your approval for every file edit and command, **runs your tests**, and **reports** what it did. Its reverse-engineering workspace is powered by [REA](https://github.com/morluto/rea) (MIT).

> [!NOTE]
> KingAgent is an independent product. It is not affiliated with or endorsed by Anthropic, Google or any other model provider.

## ✨ Features

| | |
|---|---|
| 🧭 **Plan → Build workflow** | The agent plans read-only first, then implements after you approve the plan. |
| 🛡️ **Approval for every change** | Each file edit is shown as a diff and each command is shown in full before it runs. Decline with feedback and the agent adapts. |
| 🔌 **Many AI providers** | Anthropic, OpenAI-compatible APIs (OpenAI, Google Gemini, …), local models via Ollama, the Claude Code CLI and ACP agents. Verified against real models so far: Gemini, Ollama and the Claude Code CLI — see [provider validation](docs/PROVIDER_VALIDATION.md). |
| 🔬 **Built-in reverse engineering** | REA starts automatically and gives the agent 270+ analysis tools, plus a tool console for running them yourself. |
| 🖥️ **Integrated terminal & Git** | A real PTY terminal, Git status, diffs, history and commit, inside the app. |
| 💾 **Persistent sessions** | Transcripts and token usage survive restarts. |
| 🔐 **Local & encrypted** | API keys and MCP server secrets are encrypted with Windows DPAPI and stay on your machine; AI-provider keys are not passed to agent commands or MCP servers. |

## 🔄 How it works

```
 Open a repository ─► Describe a task ─► Agent plans (read-only)
                                                │
       Review report & commit ◄─ Tests run ◄─ You approve each edit / command
```

## 🚀 Quick start

**Requirements:** Windows 11 x64 · git · Node.js 22+ with npm (tested with Node 24.19.0 / npm 11.17.0) · ~3 GB free disk space.

```powershell
git clone https://github.com/MOT1209/KINGAGENTCODE.git
cd KINGAGENTCODE
git submodule update --init rea      # REA source; needed only to build the installer (license files)
cd apps\kingagent
npm ci                               # locked dependencies, including the bundled REA (rea-agents)
npm run build
npm start                            # or: npm run dev (hot reload)
```

Then: **Open a project folder** → pick a provider in the top bar → **Settings → AI providers** to add an API key. Without a stored key, the Anthropic provider uses `ANTHROPIC_API_KEY` or an `ant auth login` profile. For a free local setup, start Ollama and choose **Local model**.

> [!WARNING]
> **Do not use `git clone --recurse-submodules` or `git submodule update --init --recursive` on Windows.** REA's nested submodule `rea/third_party/unblob` contains a file name that is invalid on Windows, so recursive commands fail with `fatal: Unable to checkout … 'rea/third_party/unblob'`. KingAgent only needs the top level of `rea/`. If a recursive clone already failed, run `git submodule update --init rea` to recover.

> [!TIP]
> - The first `npm start` / `npm run dev` downloads the Electron binary (~100 MB). Electron 45 does this on first use, not during `npm ci`.
> - `npm ci` can take 15–20 minutes on a slow connection because the REA package is large.
> - The built-in REA server starts automatically; its first start can take up to a minute.

## 🧪 Test

```powershell
cd apps\kingagent
npm run typecheck
npm test                                                                   # 100 pass; 8 opt-in tests are skipped by default
$env:KINGAGENT_REA_TEST = "1"; npx vitest run tests/rea.runtime.test.ts    # starts the real REA (15–45 s)
# Live model check (key only from the environment), e.g. a local Ollama model:
$env:KINGAGENT_LIVE_KIND = "openai-compatible"; $env:KINGAGENT_LIVE_BASEURL = "http://127.0.0.1:11434/v1"; $env:KINGAGENT_LIVE_MODEL = "qwen2.5:1.5b"; npx vitest run tests/providers.live.test.ts
```

Results and history: [docs/TEST_RESULTS.md](docs/TEST_RESULTS.md). CI runs typecheck, tests, build and the REA runtime tests on Windows for every push and pull request to `main`.

## 📦 Build the Windows installer

```powershell
cd apps\kingagent
npm run icons        # regenerate build\icon.ico / icon.png (optional)
npm run dist:win     # → apps\kingagent\release\KingAgent-Setup-0.1.0.exe
```

`npm run dist:dir` produces an unpacked build in `release\win-unpacked\` for quick checks.

| Item | Location |
|---|---|
| Installed app (per user) | `%LOCALAPPDATA%\Programs\KingAgent-Alking` |
| Start-menu shortcut | **KingAgent (Alking.ai)** |
| Settings, sessions, logs | `%APPDATA%\KingAgent-Alking` (kept on uninstall) |

> [!IMPORTANT]
> The installer (~200 MB) is **not code-signed** yet, so Windows SmartScreen shows a warning ("More info" → "Run anyway"). Installation takes a few minutes on machines with real-time antivirus scanning. See the [release checklist](docs/RELEASE_CHECKLIST.md).

## 🗂️ Repository layout

| Folder | What it is |
|---|---|
| `apps/kingagent/` | The desktop app (Electron + React + TypeScript) |
| `apps/kingagent/src/rea/` | All REA-specific integration code |
| `rea/` | Upstream REA source, unmodified (its own git repository) |
| `docs/` | Audit, architecture, roadmap, test results, third-party licenses |

## 📚 Documentation

| Topic | Document |
|---|---|
| Architecture | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Project audit | [docs/PROJECT_AUDIT.md](docs/PROJECT_AUDIT.md) |
| Implementation roadmap | [docs/IMPLEMENTATION_ROADMAP.md](docs/IMPLEMENTATION_ROADMAP.md) |
| Security review | [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md) |
| Known limitations | [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) |
| Release checklist | [docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md) |
| Test results | [docs/TEST_RESULTS.md](docs/TEST_RESULTS.md) |
| Stabilization & dependency audits | [docs/FINAL_STABILIZATION_AUDIT.md](docs/FINAL_STABILIZATION_AUDIT.md) · [docs/GATE4_DEPENDENCY_AUDIT.md](docs/GATE4_DEPENDENCY_AUDIT.md) |
| Gate 4G audit & validation | [Audit](docs/GATE4G_AUDIT.md) · [Windows release report](docs/WINDOWS_RELEASE_REPORT.md) · [Providers](docs/PROVIDER_VALIDATION.md) · [REA runtime](docs/REA_RUNTIME_VALIDATION.md) · [CI](docs/CI_VALIDATION.md) · [Final report](docs/GATE4G_FINAL_REPORT.md) |
| Third-party licenses | [docs/THIRD_PARTY_LICENSES.md](docs/THIRD_PARTY_LICENSES.md) |

---

<div align="center">

**KingAgent** · © 2026 Alking.ai · Developed by Rashid<br/>
Reverse-engineering engine: [REA](https://github.com/morluto/rea) (MIT)

</div>
