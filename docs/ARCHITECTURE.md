# KingAgent — Architecture

KingAgent is an Electron desktop application (Windows 11 first) that runs an AI coding agent inside a local repository and integrates REA for reverse engineering. It is an independent product of Alking.ai; it contains no Claude Code source code and uses only documented APIs.

## Repository layout

```
KINGAGENTCODE/
├── rea/                    Upstream REA, unmodified (own git history, remote "upstream")
├── apps/kingagent/         The KingAgent desktop app
│   ├── src/main/           Electron main process (Node)
│   │   ├── index.ts        App lifecycle, windows, splash, menu, wiring
│   │   ├── ipc.ts          The only renderer↔system bridge; paths confined to the workspace
│   │   ├── agent/          Agent loop, tools, system prompt, providers/
│   │   ├── mcp/manager.ts  MCP client connections (stdio) for every server
│   │   ├── settings.ts     Settings + DPAPI-encrypted secrets
│   │   ├── approvals.ts    Approval broker (main waits for the user)
│   │   ├── pathGuard.ts    Workspace confinement (realpath-based)
│   │   ├── workspace.ts    Listing, reading, search, project summary
│   │   ├── git.ts          Status, diff, log, discard, local commit
│   │   ├── commandRunner.ts PowerShell command execution with timeout/cancel
│   │   ├── terminal.ts     Interactive terminals (node-pty / ConPTY)
│   │   ├── sessions.ts     Session history (JSON per session)
│   │   └── toolLog.ts      Tool execution log (JSONL)
│   ├── src/preload/        contextBridge API exposed as window.king
│   ├── src/renderer/       React UI (welcome, explorer, chat, activity, git, MCP, logs, dialogs)
│   ├── scripts/ui-capture.cjs  Dev-only visual check of the real Electron app (throw-away profile)
│   ├── src/rea/            Everything REA-specific, in one folder
│   │   ├── shared/reaConfig.ts   Server definition, core tool set, guided-analysis prompts
│   │   ├── main/reaLauncher.ts   Starts bundled REA on Electron's Node runtime
│   │   └── renderer/ReaPanel.tsx REA workspace panel
│   ├── src/shared/types.ts Types shared by all three processes
│   ├── tests/              Vitest unit + end-to-end agent tests
│   └── build/              Icons and installer license page
└── docs/                   This documentation
```

## Process model and security boundaries

- **Renderer** runs with `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false` and a strict CSP. It can only call the functions in `src/preload/index.ts`.
- **Main** holds the open workspace root. Every path from the renderer or the model goes through `resolveInWorkspace`, which canonicalizes the deepest existing ancestor (resolving symlinks/junctions) and rejects anything outside the root. Writes into `.git/` are refused.
- Navigation and new windows are blocked; only `https://` links open, in the system browser. All web permission requests (camera, notifications, …) are denied.

## Agent loop

`AgentManager.send()` (src/main/agent/manager.ts):

1. Builds the system prompt (`systemPrompt.ts`): fixed workflow (understand → plan → implement → validate → fix → report), rules, plan-mode block, REA block when REA tools are available, then workspace facts — stable text first so prompt caching works.
2. Asks the provider for a turn, streaming text and reasoning deltas to the UI.
3. Executes requested tools **sequentially** (so approvals arrive one at a time) via `executeTool()`.
4. Feeds results back and repeats until the model ends the turn, refuses, hits the output limit, the user cancels, or 80 turns pass.
5. Persists the transcript and the provider-native history after every task.

### Modes

- **Plan** — read-only tools only (list, read, search, overview, git status/diff). Write tools are not even offered; MCP tools needing approval are refused.
- **Build** — adds `write_file`, `edit_file`, `run_command`. Each still goes through the permission gate.

### Permission gate

Per category (`readFiles`, `writeFiles`, `runCommands`, `mcpTools`, `git`) the user chooses **ask / allow / deny**; MCP tools can be overridden per tool. "Ask" sends an `ApprovalRequest` (with a unified diff for file changes, the exact command and cwd for commands, the arguments for MCP tools) and blocks until the user answers. A declined action returns the user's feedback to the model. Cancelling a task resolves every pending approval as declined and kills running commands (process tree).

## Multi-agent orchestration

An optional layer on top of the agent loop (`src/main/orchestrator/`, off unless `Settings.agents.enabled`). A delegated agent is an ordinary `AgentManager` session whose project path is its own git worktree, so tools, path confinement, permissions, persistence and approvals are reused; `AgentManager.effective()` caps its mode and permissions by its parent's on every operation. The orchestrator holds the agent registry (hard limits 4 / 2 / 13), the task graph, file locks, the model router, a global request scheduler, the integration pipeline with checkpoints, and a run store for restart recovery. Details: [MULTI_AGENT.md](MULTI_AGENT.md).

## Providers

`ProviderSession` (src/main/agent/providers/types.ts) keeps history in each provider's native format, so nothing is lost in translation. Five transports cover every provider:

| Transport | File | Used for |
|---|---|---|
| Anthropic Messages | `providers/anthropic.ts` (official SDK) | api.anthropic.com, and any Anthropic-compatible endpoint via base URL + auth style: Foundry, Bedrock mantle, Claude Platform on AWS, DeepSeek, Z.ai and Alibaba coding plans, MiniMax, Ollama, LM Studio. Per-provider feature switches (adaptive thinking, effort, prompt caching, tool search, eager tool streaming) because third-party endpoints reject some. A third-party URL never receives `ANTHROPIC_API_KEY`. |
| OpenAI Chat Completions | `providers/openaiCompatible.ts` | Gemini, Mistral, Cohere, OpenRouter, Groq, Together, Fireworks, Cerebras, DeepInfra, Hugging Face, Chinese vendors, all local servers. Auth style (Bearer / api-key / x-api-key / none), extra headers, extra JSON body. |
| OpenAI Responses | `providers/openaiResponses.ts` | OpenAI GPT-6.x (tool calls require Responses), xAI, Azure OpenAI v1, Perplexity. Stateless (`store: false`) with encrypted reasoning carried between turns. |
| Claude Code CLI | `providers/claudeCli.ts` | `claude -p --output-format stream-json --verbose`; the user's own signed-in Claude Code. |
| Agent Client Protocol | `providers/acp.ts` | Subscription agents run as the vendor's own binary: Gemini CLI, Copilot CLI, Codex (codex-acp), Claude agent adapter, Grok, Kimi, opencode, Qwen Code, or any custom ACP agent. JSON-RPC over stdio; the agent's `session/request_permission` goes through KingAgent's permission policy (session mode + settings, `agent/permissionPolicy.ts`) and approval dialog (with diffs). KingAgent never reads an agent's saved login. |

The **provider catalog** (`src/shared/providerCatalog.ts`) holds ~50 researched presets in seven categories (model labs, inference platforms, enterprise cloud, China & Asia, subscriptions, local, custom) with base URL, auth, headers, extra body, suggested models, docs/key links, install/login hints and terms warnings. Research and sources: `reports/AI providers for KingAgent.md`. `providerTools.ts` lists a provider's models (`GET /models` or the Anthropic Models API) and detects running local servers by probing their default ports.

## MCP and REA

`McpManager` owns all MCP client connections (official SDK, stdio transport). It reconciles with settings (connect new/changed, close removed/disabled), keeps tool lists, stderr tails and state, and exposes enabled tools to the agent as `mcp__<server>__<tool>` (≤ 64 chars).

REA is a built-in server whose command is the sentinel `kingagent:bundled-rea`. `reaLauncher.resolveLaunch` turns it into `process.execPath scripts/rea.mjs mcp` with `ELECTRON_RUN_AS_NODE=1`, i.e. REA runs on Electron's embedded Node 24.23 — which satisfies REA's engine requirement even when the system Node is older. Users can point the server at `npx -y rea-agents@latest mcp` instead.

Because REA has ~270 tools:

- **Anthropic:** MCP tools are sent with `defer_loading: true` plus the `tool_search_tool_bm25` server tool; the model loads only the tools it searches for.
- **Other providers:** if more than 40 MCP tools would be sent, REA is reduced to `REA_CORE_TOOLS` (guidance + main analyzers).

The REA panel offers guided analyses (application overview, Electron/JS app, feature trace, website, reimplementation plan) that hand a prepared, evidence-focused prompt to the agent, and a console to run any REA tool once with JSON arguments (logged like agent calls).

## Persistence (userData = `%APPDATA%\KingAgent-Alking`)

| File | Content |
|---|---|
| `settings.json` | Providers (no secrets), permissions, MCP servers, theme, recent projects |
| `secrets.json` | `{ providerId: base64(DPAPI ciphertext) }` — refuses to store when OS encryption is unavailable |
| `sessions/<uuid>.json` | Session metadata, transcript, provider-native history |
| `logs/tool-log.jsonl` | One line per tool execution: time, source, server, tool, input, ok, approved, output (≤ 4 KB), duration |

## Build and packaging

- `electron-vite` builds main (CJS), preload (CJS, sandbox-compatible) and renderer (React).
- `electron-builder` produces an NSIS installer (the app in `app.asar`; REA and its dependencies in `app.asar.unpacked`, computed in `electron-builder.config.cjs`) with KingAgent icons, Start-menu/desktop shortcuts, a branded license page, and REA/third-party notices under `resources/licenses/`.
- Icons are generated by `scripts/make-icons.mjs` (pure Node) from the crown mark.

## Decision: Electron over Tauri

| Criterion | Electron | Tauri |
|---|---|---|
| Running REA (Node package with native addons, worker scripts) | Built-in Node runtime runs it directly | Would need a separately shipped Node runtime (sidecar) |
| MCP SDK, Anthropic SDK, node-pty | Native fit (all Node) | Rewrite in Rust or a Node sidecar anyway |
| Footprint | Larger (~100 MB+) | Smaller |
| Team skills / maintainability | One language (TypeScript) end to end | TypeScript + Rust |

Since KingAgent must run REA, a Node runtime is required either way; Electron provides it with less moving parts.

## Provider ecosystem (Gate 4J)

- `ProviderKind` adds `opencode-zen` and `opencode-go`. `OpenCodeSession` (`src/main/agent/providers/opencode.ts`) resolves the selected model from the catalog cache, then delegates to the existing transport for the model's wire: `OpenAICompatibleSession`, `OpenAIResponsesSession` or `AnthropicSession`. No transport code is duplicated. Its saved state is `{wire, state}`.
- `src/main/modelDiscovery.ts` contains the unified discovery (Anthropic SDK, OpenAI `/models` with pagination, OpenCode catalogs), the `ModelCatalogCache` (`model-catalog.json` in userData), the key-release rule `keyForDraft`, and the unified tests (`testConnection`, `testSelectedModel`, `testToolSupport`).
- `src/main/httpJson.ts` is a guarded JSON GET: manual redirects, a size cap, timeouts and sanitized errors.
- `src/shared/modelCatalog.ts` holds the `CatalogModel` type, pricing classes, filters and status mapping. `src/shared/opencode.ts` holds the OpenCode constants, catalog parsing and the API-root guard.
- Renderer: `catalogPicker.tsx` (`CatalogPicker`, `ProviderTests`) is used by every API provider. FreeLLMAPI keeps its own `ModelSelector`.
- See `docs/MODEL_DISCOVERY.md` and `docs/OPENCODE.md`.

## Localization (i18n) and RTL

- Dictionaries live in `apps/kingagent/src/shared/i18n/`: `en.ts` is the source, `ar.ts` and `de.ts` must define
  every key (enforced by their type and by `tests/i18n.test.ts`, which also checks that `{placeholders}` match).
  No i18n library is used.
- `Settings.language` (`system` | `en` | `ar` | `de`) picks the UI language; `system` follows `app.getLocale()`
  (any `ar-*` locale → Arabic, `de-*` → German). `Settings.agentLanguage` (`auto` | `en` | `ar` | `de`) adds a
  "reply in Arabic/German" section to the system prompt (`main/agent/systemPrompt.ts`). `fontScale` and `defaultSessionMode` complete
  the General/Agent settings; `normalizeSettings()` fills defaults for older settings files.
- Renderer: `renderer/src/i18n.tsx` provides `useT()` (`t`, `tx` for runtime keys with an English fallback,
  number/time formatting) and sets `<html lang dir>` and `--font-scale`. The application menu is translated in
  `main/index.ts` and rebuilt when the language setting changes.
- RTL: `styles.css` uses logical properties (`*-inline-*`); code, diffs, paths, commands and the terminal are
  forced LTR, and user/agent text uses `dir="auto"`.
- Main process: `main/i18n.ts` holds the current UI language (`setMainLanguage`, set in `main/index.ts` at
  start-up and when the language setting changes) and `tm(key, vars)` translates the `main.*` keys: errors
  shown to the user, chat notices, approval titles/details and connection/model test results. It defaults to
  English, so tests and code running without Electron stay English. Text sent to the model (tool results,
  approval feedback) stays English. Because messages are translated, never classify an error by its text:
  `ProviderError.status` and `HttpJsonError.timeout`/`network` carry the test status instead.
- Not translated: provider catalog notes (`shared/providerCatalog.ts`), raw text from upstream servers,
  input-validation errors for malformed IPC calls, and product/model names.

## Renderer layout and design system (Gate 4L)

- `renderer/src/styles.css` is the only stylesheet. Design tokens (surfaces, text roles, spacing, radius, type
  scale, z-index, motion, terminal colors) are defined per theme at the top; see `docs/DESIGN_SYSTEM.md`.
- `renderer/src/layout.tsx`: `useLayoutPrefs` (side/right panel widths, right panel collapsed, terminal height,
  stored in `localStorage` under `kingagent.layout.v1`; UI-only, not in settings), `Resizer` (pointer + keyboard,
  RTL-aware, `role="separator"`), `useMediaQuery`, `useFocusTrap` and `useDismiss`.
- Below 1100px the activity panel becomes an overlay; below 860px the side panel does too.
- `renderer/src/markdown.ts` is a pure parser (`parseMarkdown`) for assistant text: fenced code with language,
  headings, two-level lists, quotes, rules and tables. No raw HTML is rendered. `views.tsx` renders the blocks;
  code blocks have a language label and a copy button.
- The composer's model picker sets `Settings.activeProviderId` through the normal save path; the permission chip
  is read-only and opens Settings → Permissions. Permissions are still enforced only in main.

## Renderer: multi-agent visibility (Gate 4M)

The multi-agent state reaches the renderer only through `king.agents.dashboard` and the `agents:changed` event. Two views read it:

- the **Agents tab** (`agents.tsx`, `AgentsDashboard`): the full dashboard with its controls;
- the **activity panel and activity bar** (`useAgentRun`, `AgentsActivity`, `agentCounts`): a read-only summary with each helper agent's name, model and status, the real task progress and a badge with the live count. The badge turns to the warning colour while an agent waits for approval.

Both refresh at most every 250 ms after a change. Neither view computes or invents state; the renderer enforces nothing.
