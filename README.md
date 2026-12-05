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

Requirements: Windows 11 x64, git, Node.js 22 or newer with npm (tested with Node 24.19.0 and npm 11.17.0). About 3 GB of free disk space.

```powershell
git clone https://github.com/MOT1209/KINGAGENTCODE.git
cd KINGAGENTCODE
git submodule update --init rea      # REA source; needed only to build the installer (license files)
cd apps\kingagent
npm ci                               # installs the locked dependencies, including the bundled REA (rea-agents)
npm run build
npm start                            # or: npm run dev (hot reload)
```

Notes:
- **Do not use `git clone --recurse-submodules` or `git submodule update --init --recursive` on Windows.** REA's own nested submodule `rea/third_party/unblob` contains a file name that is invalid on Windows, so the recursive commands stop with `fatal: Unable to checkout … 'rea/third_party/unblob'`. KingAgent needs only the top level of `rea/`; the command above initializes exactly that. If a recursive clone already failed, run `git submodule update --init rea` to recover.
- The first `npm start`/`npm run dev` downloads the Electron binary (about 100 MB); Electron 45 does this on first use, not during `npm ci`.
- `npm ci` can take 15–20 minutes on a slow connection: the REA package is large.

Then: **Open a project folder** → choose a provider in the top bar → Settings → AI providers to add an API key (stored encrypted with Windows DPAPI). Without a stored key, the Anthropic provider uses `ANTHROPIC_API_KEY` or an `ant auth login` profile. For a free local setup, start Ollama and pick "Local model".

The built-in REA server starts automatically; the first start can take about a minute.

## Test

```powershell
cd apps\kingagent
npm run typecheck
npm test                                    # 92 tests; 3 REA runtime tests are skipped by default
$env:KINGAGENT_REA_TEST = "1"; npx vitest run tests/rea.runtime.test.ts   # starts the real REA (15–45 s)
```

Results and history: [docs/TEST_RESULTS.md](docs/TEST_RESULTS.md).

## Build the Windows installer

```powershell
cd apps\kingagent
npm run icons        # regenerate build\icon.ico / icon.png (optional)
npm run dist:win     # → apps\kingagent\release\KingAgent-Setup-0.1.0.exe
```

`npm run dist:dir` produces an unpacked build in `release\win-unpacked\` for quick checks. The installer (about 200 MB) is **not code-signed**; Windows SmartScreen will warn until it is signed with an Authenticode certificate. See [docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md).

## Documentation

- [Project audit](docs/PROJECT_AUDIT.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Implementation roadmap](docs/IMPLEMENTATION_ROADMAP.md)
- [Third-party licenses](docs/THIRD_PARTY_LICENSES.md)
- [Security review](docs/SECURITY_REVIEW.md)
- [Known limitations](docs/KNOWN_LIMITATIONS.md)
- [Release checklist](docs/RELEASE_CHECKLIST.md)
- [Stabilization audit](docs/FINAL_STABILIZATION_AUDIT.md) · [Test results](docs/TEST_RESULTS.md) · [Dependency audit](docs/GATE4_DEPENDENCY_AUDIT.md)
