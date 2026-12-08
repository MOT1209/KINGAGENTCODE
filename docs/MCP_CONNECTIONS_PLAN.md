# MCP Connections — plan (0.4.0)

**Status (2026-12-08): implemented on `feature/mcp-connections`.** All phases are built and covered by `tests/mcp.remote.test.ts`; not yet exercised on Windows or against the real vendors (see KNOWN_LIMITATIONS.md).

Goal: let the agent reach the user's apps (GitHub, Gmail, Google Drive, YouTube, Notion, Linear, …) through MCP, the way Claude, Cursor and VS Code do, and close the review findings of 2026-12-08.

Today KingAgent only starts **local** MCP servers (stdio). Almost every app connector is a **remote** MCP server (Streamable HTTP) that signs in with **OAuth** or a token. That is the gap this plan closes.

## Phase A — Fixes from the review
| # | Fix | Where |
|---|-----|-------|
| A1 | Replace the `cross-spawn` bundled in `rea-agents` with the patched 7.1.2 after every install: npm `overrides` cannot reach bundled dependencies (critical advisories GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f). REA's bundled `minimatch` (moderate) waits for upstream. | `scripts/patch-bundled-deps.mjs` |
| A2 | `normalizeSettings` really validates: permission values, `cliPermissionMode`, `cliPath`, every MCP server field. Invalid values fall back to safe defaults. | `settings.ts` |
| A3 | Claude Code CLI path with spaces works on Windows (quoted), and a path with shell metacharacters is refused. | `claudeCli.ts` |
| A4 | Explorer refreshes by itself after the agent writes a file. | `App.tsx`, `panels.tsx` |
| A5 | Deleting a session shows an error when it fails. | `App.tsx` |
| A6 | Tool log masks secret-looking values (tokens, keys, passwords, `Authorization`). | `toolLog.ts` |
| A7 | Connection-string variables (`DATABASE_URL`, `*_DSN`, `*_CONNECTION_STRING`) are not passed to child processes. | `childEnv.ts` |

## Phase B — Remote MCP servers
- `McpServerConfig.transport: "stdio" | "http"`, plus `url` and `headers`.
- Streamable HTTP first, falls back to legacy SSE for older servers.
- Headers (e.g. `Authorization: Bearer …`) are stored encrypted with DPAPI, like environment values today.
- URL rules: `https://` only; `http://` only for `localhost`/`127.0.0.1`.

## Phase C — OAuth sign-in
- MCP authorization (OAuth 2.1 + PKCE, dynamic client registration) through the SDK's `OAuthClientProvider`.
- Redirect to a one-shot loopback server on `127.0.0.1` (random port, 5-minute limit, `state` checked); the browser opens with `shell.openExternal`.
- Tokens and client registration stored encrypted; refresh handled by the SDK.
- Server state `needs-auth` → **Sign in** button; **Sign out** forgets the tokens.

## Phase D — Integrations (originally "Connections gallery")

Updated 2026-12-08: the screen follows the familiar *Integrations* layout (search, Custom MCP, Connected bar, Popular / Developer tools / Design / More apps) and adds Gmail, Google Drive, Google Calendar and Slack through the user's own OAuth client, plus Sentry, Supabase, Vercel, PostHog and GitLab. The table below is the first set.
Ready cards in Settings → MCP → **Connections**. One click fills the server; the user signs in or pastes a token.

| Connector | URL | Sign-in |
|---|---|---|
| GitHub | `https://api.githubcopilot.com/mcp/` | Personal access token (header) |
| Notion | `https://mcp.notion.com/mcp` | OAuth |
| Linear | `https://mcp.linear.app/mcp` | OAuth |
| Figma | `https://mcp.figma.com/mcp` | OAuth |
| Canva | `https://mcp.canva.com/mcp` | OAuth |
| Composio (Gmail, Google Drive, YouTube, Calendar, 1,000+ apps) | the user's own MCP URL from the Composio dashboard | URL + API key header |

OAuth cards start **enabled** (sign-in happens from the MCP panel after saving); token and URL cards start enabled only once the value is filled in. Every tool still goes through KingAgent's permissions (default: ask).

## Phase E — MCP Registry browser
- Search the official MCP Registry (`registry.modelcontextprotocol.io`, API v0.1); the registry URL is a setting so a sub-registry can replace it.
- Install from `remotes` (→ HTTP server) or `packages` (npm → `npx -y`, PyPI → `uvx`); required environment variables and headers are shown as empty fields.
- Installed servers start disabled; a notice says third-party servers are not vetted.

## Phase F — Quality
- Tests for every phase (settings validation, redaction, env scrub, HTTP transport against a local test server, OAuth loopback, registry mapping).
- Arabic and English text for all new UI.
- `CHANGELOG.md` (Unreleased — 0.4.0), `docs/SECURITY_REVIEW.md` §12, `docs/KNOWN_LIMITATIONS.md`. The version number is set by the release step.
