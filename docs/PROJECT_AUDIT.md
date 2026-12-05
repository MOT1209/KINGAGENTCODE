# KingAgent — Project Audit

Audit of the base repository [morluto/rea](https://github.com/morluto/rea) (cloned at commit `ee740b515`, package `rea-agents@7.0.0`) and of what it takes to build KingAgent on top of it. Audit date: 2026-12-05.

## 1. What REA is

REA ("Reverse Engineer Anything") is a **TypeScript/Node.js CLI and MCP server** that gives coding agents tools to inspect software without source code: native binaries (via Ghidra, IDA, Hopper or Kuna), JavaScript/Electron apps, .NET, Android, websites, firmware, packet captures and recorded runtime activity.

- **Shape:** one npm package (`rea-agents`), entry `scripts/rea.mjs`, built output in `dist/`. Not a GUI application.
- **Size:** ~10,300 tracked files, ~5,350 in `src/`, organized by target format (`src/android`, `src/electron`, `src/ghidra`, `src/javascript`, `src/windows`, …) plus `domain`, `application`, `composition`, `server` (MCP) and `cli` layers.
- **Native/bridge code:** `bridge/` (Python, Java, Swift bridges for Hopper, Ghidra, IDA, JADX, mitmproxy, LLDB), `native/windows`, `third_party/` (git submodules: jadx-headless-mcp, binwalk, unblob, ghidra-nativeaot, wakaru).
- **Agent integration:** MCP over stdio (`rea-agents mcp`). Plugin manifests exist for Claude Code (`.claude-plugin/`), Codex and Cursor. `npx rea-agents setup` registers it with an agent.
- **Measured surface:** started through KingAgent, REA 7.0.0 reports **274 MCP tools** (verified on this machine).

## 2. Architecture and engineering constraints observed

- Strict layering (`AGENTS.md`): domain → provider adapters → application workflows → CLI/MCP adapters, enforced by architecture-guard scripts, knip, jscpd, mutation testing (Stryker) and Vitest projects.
- `.npmrc` sets `engine-strict=true`; `package.json#engines` requires Node `^22.23.4 || ^24.22.1 || >=26.12.1`.
- Toolchain: npm 11, Turbo, oxlint/oxfmt, Husky, release-please.

## 3. Reusable modules

| Need in KingAgent | Reused from REA | How |
|---|---|---|
| Reverse-engineering analyses | Whole REA tool catalog | Run REA's own MCP server and call its tools |
| MCP protocol | — | KingAgent uses the official `@modelcontextprotocol/sdk` client |
| Terminal backend | Same library REA uses (`@lydell/node-pty`) | Direct dependency |

REA's internals are **not** imported as a library: its public, documented contract is the MCP server and CLI, and its maintainers treat internal layering as private. Importing internals would break on every REA release.

## 4. License and redistribution

- REA-authored code: **MIT** (© 2026 morluto). Redistribution is allowed with the copyright and permission notice.
- Third-party material inside REA keeps its own licenses, listed in REA's `THIRD_PARTY_NOTICES.md` and `licenses/` (Apache-2.0, GPL-3.0, LGPL-2.0, Ghidra notices, Frida, .NET runtime, …). The npm package ships these files.
- Commercial decompilers (IDA Pro, Hopper, JEB) are **not** included and must be licensed by the user; Ghidra and IDA are bring-your-own.
- REA's `DISCLAIMER.md` limits use to lawful research, education, interoperability, preservation and authorized analysis. KingAgent repeats this in the UI and in the installer license page.

KingAgent ships REA's `LICENSE` and `THIRD_PARTY_NOTICES.md` in `resources/licenses/`, and the full `rea-agents` package (with its own `licenses/` folder) in the application directory.

## 5. Findings that shaped the design

1. **REA is not a desktop app.** A desktop shell, agent loop, providers, workspace, terminal, git and permissions all had to be built new.
2. **Node version mismatch.** This machine has Node 24.19.0; REA refuses to run below 24.22.1 (`REA requires Node.js … this process runs Node.js 24.19.0`). Electron 45 embeds Node **24.23.0**, so KingAgent runs REA on its own runtime (`ELECTRON_RUN_AS_NODE`) and does not depend on the user's Node.js.
3. **Cold start cost.** `npx rea-agents` downloaded for ~25 min and `npm install rea-agents` took ~54 min on this network. Bundling the package in the installer removes that from first launch. A warm start of the bundled server takes ~45 s on this machine.
4. **274 tools is too many to send every turn.** KingAgent uses server-side tool search (`defer_loading` + `tool_search_tool_bm25`) with Anthropic and a curated REA "core" subset (22 entry-point tools) for other providers.
5. **asar is incompatible with REA's bridges.** REA starts Python/Java/Swift bridge files from its package directory, so the installer is built with `asar: false`.

## 6. What a standalone desktop app needed (and status)

| Requirement | Status |
|---|---|
| Desktop shell (Electron), splash, branding, menu | Done |
| Workspace: open folder, recent projects, explorer, search, file preview | Done |
| Agent loop with plan → implement → validate → report workflow | Done |
| Approval workflow for writes, commands, MCP tools | Done (tested) |
| Providers: Anthropic API, OpenAI-compatible, local servers, Claude Code CLI | Done (Anthropic and CLI not live-tested, see roadmap) |
| MCP management (add, configure, enable/disable tools, schemas, logs, remove) | Done |
| REA workspace panel and agent integration | Done (server start + tool listing verified) |
| Git status, diff review, discard, local commit (never push) | Done |
| Integrated terminal (ConPTY) | Done |
| Secure credential storage (DPAPI via Electron safeStorage) | Done |
| Windows installer (NSIS) configuration | Configured, not yet produced |
