# KingAgent — Security Review

Scope: the KingAgent application code in `apps/kingagent` at revision `db3c5f9` plus the Gate 4B documentation changes. REA itself (`rea-agents`) is third-party code run as a separate MCP server process and is not reviewed here. Each control lists where it lives and how it was verified: **Test** (automated test), **Live** (observed in the running app), **Code** (code review only).

## 1. Electron process isolation

| Control | Implementation | Verified |
|---|---|---|
| `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` | Main window and splash (`src/main/index.ts`) | Code |
| Strict CSP | `index.html`: `default-src 'self'; script-src 'self'`; splash: `default-src 'none'` | Code |
| No navigation away from the app | `will-navigate` prevented except the dev server URL | Code |
| No new windows | `setWindowOpenHandler` denies; only `https://` links open in the system browser | Code |
| Web permissions (camera, mic, notifications…) | All denied by `setPermissionRequestHandler` | Code |
| Production loads no dev server | `ELECTRON_RENDERER_URL` is honored only when `!app.isPackaged` | Code |

## 2. Preload and IPC

- The preload exposes one object, `window.king`, with named `invoke` calls and a fixed list of 8 event channels; no `ipcRenderer`, `require`, or Node APIs reach the page.
- Every IPC handler validates its arguments (`str`, `optStr`, `int`, `obj`, `oneOf` in `src/main/ipc.ts`): types, length limits, numeric ranges and enums. **Test** (`fixes.test.ts`).
- Approvals accept only an explicit `approved === true`; anything else is a denial. **Code**.
- Trust model: the renderer is trusted, bundled UI. A compromised renderer could still change settings (e.g. set permissions to "allow" or add an MCP/ACP command) or run an MCP tool from the REA console, which is by design a user action. No remote content is loaded, which keeps this risk low.

## 3. User control over sensitive actions

| Action | Control | Verified |
|---|---|---|
| File create/modify | `ask` by default; dialog shows a unified diff; decline returns feedback to the model | Test + Live |
| Shell commands (agent) | `ask` by default; dialog shows the exact command and working directory | Test |
| MCP tools (incl. REA) | `ask` by default, per-tool override, `deny` hides the tool | Test |
| ACP agents' own tools | Routed through the same permissions and dialog; plan mode refuses writes | Test |
| Plan mode | Write/command tools not offered; refused if called | Test |
| Accidental approval | Focus lands on the dialog, not on Approve; real Enter key presses do nothing | Live |
| Approvals across reloads | Pending requests restored after a renderer reload; dialogs close when settled by cancellation | Test + Live |
| Cancellation | Aborts the model call, denies pending approvals, kills command process trees | Test |
| Git | Discard and commit only on explicit user action; KingAgent never pushes | Code |
| **Exception: Claude Code CLI provider** | Claude Code runs its own tools under its own `--permission-mode`; KingAgent's dialogs do not apply. Documented in the UI and docs. | Code |

## 4. Workspace restrictions

- All paths from the renderer and the model go through `resolveInWorkspace`, which canonicalizes the deepest existing ancestor (symlinks/junctions) and rejects anything outside the open folder, including other drives. **Test**.
- Writes into any `.git` directory (top level, submodules, nested repositories) are refused. **Test**.
- Residual risk: a race between the path check and the write (TOCTOU) is theoretical for a local single-user app.

## 5. Secrets

| Control | Verified |
|---|---|
| API keys encrypted with Electron `safeStorage` (Windows DPAPI); refused if encryption is unavailable | Test (with a fake cipher) |
| Keys never sent to the renderer (only `hasSecret: true/false`) | Test |
| An Anthropic-compatible third-party URL never receives `ANTHROPIC_API_KEY` from the environment | Test |
| No keys, tokens or personal paths in the repository | Scanned before every push |
| Tool log stores summarized inputs (no file contents) and rotates at 10 MB | Test |

Known gaps (also in `KNOWN_LIMITATIONS.md`):
- MCP server `env` values are stored in plain `settings.json` (labelled in the UI).
- Agent commands, MCP servers and ACP agents inherit KingAgent's environment, so `*_API_KEY` variables set in the user's environment are visible to an approved command.
- ACP and CLI agents keep their own credentials; KingAgent never reads them, by design and per vendor terms.

## 6. Production build exposure

| Check | Result |
|---|---|
| Source maps excluded from the installer | `electron-builder.yml` files: `!**/*.map` |
| Dev server URL in production | Not used when packaged (code) |
| Debug credentials / env secrets in the bundle | None found (repository scan) |
| DevTools | The View menu still offers "Toggle Developer Tools" in production — useful for support, but it allows inspecting the UI; consider hiding it in release builds |
| Code signing | Not configured — installer and executable are unsigned |

## 7. Supply chain

- Dependencies pinned by `package-lock.json`; `rea-agents`, `cross-spawn` and `@lydell/node-pty` pinned exactly.
- npm 11 install-script allow-list: only `frida@17.23.2` (needed by REA). `electron-winstaller`'s script stays unapproved (unused).
- REA is MIT; its third-party notices ship with the installer.
- The Electron `RunAsNode` fuse must stay enabled because REA runs on Electron's Node; enabling fuse hardening later would break REA.

## 8. Findings summary

| Severity | Open items |
|---|---|
| Critical | None found |
| High | None open (B1/B2 fixed and verified) |
| Medium | Environment inheritance by agent commands; DevTools menu in production; unsigned installer |
| Low | MCP `env` in plain settings; TOCTOU on path checks |
