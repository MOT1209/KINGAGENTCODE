# Changelog

All notable changes to KingAgent. Versions are published on the [releases page](https://github.com/MOT1209/KINGAGENTCODE/releases); installed apps from 0.3.0 on update themselves from there.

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

[0.3.1]: https://github.com/MOT1209/KINGAGENTCODE/releases/tag/v0.3.1
[0.3.0]: https://github.com/MOT1209/KINGAGENTCODE/releases/tag/v0.3.0
[0.2.0]: https://github.com/MOT1209/KINGAGENTCODE/releases/tag/v0.2.0
[0.1.0]: https://github.com/MOT1209/KINGAGENTCODE/releases/tag/v0.1.0
