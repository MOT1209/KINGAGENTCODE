# KingAgent — by Alking.ai

**AI coding desktop with built-in reverse engineering.** Developed by Rashid.

KingAgent opens a local repository, plans a change with an AI agent, implements it with your approval for every file edit and command, runs your tests, and reports what it did. Its reverse-engineering workspace is powered by [REA](https://github.com/morluto/rea) (MIT).

KingAgent is an independent product. It is not affiliated with or endorsed by Anthropic.

## Repository layout

| Folder | What it is |
|---|---|
| `apps/kingagent/` | The desktop app (Electron + React + TypeScript) |
| `apps/kingagent/src/rea/` | All REA-specific integration code |
| `rea/` | Upstream REA source, unmodified (its own git repo) |
| `docs/` | Audit, architecture, roadmap, third-party licenses |

## Run it (development)

Requirements: Windows 11, Node.js 22+ and npm, git.

```powershell
cd apps\kingagent
npm install
node node_modules\electron\install.js   # only if npm skipped Electron's download script
npm run build
npm start                                # or: npm run dev (hot reload)
```

Then: **Open a project folder** → choose a provider in the top bar → Settings → AI providers to add an API key (stored encrypted with Windows DPAPI). Without a stored key, the Anthropic provider uses `ANTHROPIC_API_KEY` or an `ant auth login` profile. For a free local setup, start Ollama and pick "Local model".

The built-in REA server starts automatically; the first start can take about a minute.

## Test

```powershell
cd apps\kingagent
npm run typecheck
npm test
```

## Build the Windows installer

```powershell
cd apps\kingagent
npm run icons        # regenerate build\icon.ico / icon.png (optional)
npm run dist:win     # → apps\kingagent\release\KingAgent-Setup-0.1.0.exe
```

`npm run dist:dir` produces an unpacked build in `release\win-unpacked\` for quick checks. Sign the installer with your Authenticode certificate before distributing it.

## Documentation

- [Project audit](docs/PROJECT_AUDIT.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Implementation roadmap](docs/IMPLEMENTATION_ROADMAP.md)
- [Third-party licenses](docs/THIRD_PARTY_LICENSES.md)
