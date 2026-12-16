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
- Since 0.3.1 every handler first checks that the call comes from the main frame of KingAgent's own window (`isTrustedSender`); calls from any other frame or window are refused. **Test** (`review.test.ts`).
- Trust model: the renderer is trusted, bundled UI. A compromised renderer could still change settings (e.g. set permissions to "allow" or add an MCP/ACP command) or run an MCP tool from the REA console, which is by design a user action. No remote content is loaded, which keeps this risk low.

## 3. User control over sensitive actions

| Action | Control | Verified |
|---|---|---|
| File create/modify | `ask` by default; dialog shows a unified diff; decline returns feedback to the model | Test + Live |
| Shell commands (agent) | `ask` by default; dialog shows the exact command and working directory | Test |
| MCP tools (incl. REA) | `ask` by default, per-tool override, `deny` hides the tool | Test |
| Permission modes (0.3.3, Gate 4K) | Auto / Accept Edits / Plan / Manual per session, enforced in the main process by one policy (`agent/permissionPolicy.ts`) at the tool layer; a setting of `deny` wins in every mode; credential files, code-running configs (CI, hooks, editor tasks, agent instruction files), deleting and high-risk commands (delete, publish, network, install, dynamic code, system) always ask. Deterministic rules, not a classifier (see `KNOWN_LIMITATIONS.md`) | Test (`permissions.test.ts`, `agent.e2e.test.ts`) |
| ACP agents' own tools | Routed through the same policy and dialog with the session's mode; deletes and edits outside the workspace always ask; plan mode refuses writes | Test |
| Plan mode | Write tools not offered and refused if called; only read-only inspection commands, each approved; leaving plan needs the user's explicit approval (separate IPC call) | Test |
| Credentials in reads and dialogs | Reading a credential file (`.env`, keys, `.npmrc`, …) asks in every mode; `search_files` skips them; commands and tool arguments in approval dialogs are shown with credential values masked | Test |
| Accidental approval | Focus lands on the dialog, not on Approve; real Enter key presses do nothing | Live |
| Approvals across reloads | Pending requests restored after a renderer reload; dialogs close when settled by cancellation | Test + Live |
| Cancellation | Aborts the model call, denies pending approvals, kills command process trees | Test |
| Git | Discard, commit, push and new branches only on explicit user action in the Git panel (push asks first); the agent itself never pushes. Git calls run with hooks off and `log.showSignature=false`; a repository-local `gpg.program` is refused; repository commit hooks run only when the user picks *Commit and run hooks* (0.3.2) | Test (`review.test.ts`) |
| **Exception: Claude Code CLI provider** | Claude Code runs its own tools, so KingAgent's dialogs do not apply. Since 0.3.3 its `--permission-mode` follows the session mode, capped by the provider setting (the more restrictive wins; Plan → `plan`, Manual → `default`, Accept Edits/Auto → `acceptEdits`, never `bypassPermissions`). | Test |

## 4. Workspace restrictions

- All paths from the renderer and the model go through `resolveInWorkspace`, which canonicalizes the deepest existing ancestor (symlinks/junctions) and rejects anything outside the open folder, including other drives. **Test**.
- Writes into any `.git` directory (top level, submodules, nested repositories) are refused. **Test**.
- Since 0.3.1 an edit is not written if the file changed on disk while its diff waited for approval. **Test** (`review.test.ts`).
- Residual risk: a race between the path check and the write (TOCTOU) is theoretical for a local single-user app.

## 5. Secrets

| Control | Verified |
|---|---|
| API keys encrypted with Electron `safeStorage` (Windows DPAPI); refused if encryption is unavailable | Test (with a fake cipher) |
| Keys never sent to the renderer (only `hasSecret: true/false`) | Test |
| An Anthropic-compatible third-party URL never receives `ANTHROPIC_API_KEY` from the environment | Test |
| No keys, tokens or personal paths in the repository | Scanned before every push |
| Tool log stores summarized inputs (no file contents) and rotates at 10 MB | Test |

| MCP server `env` values encrypted in `secrets.json` (DPAPI); older plaintext values migrate automatically on first start (secrets written before settings, so nothing is lost); kept in `settings.json` only when OS encryption is unavailable, and the MCP settings label says which applies (Gate 4G) | Test (3: encrypted round trip, legacy migration, no-encryption fallback) |
| Credentials are removed from the environment of agent `run_command` processes and MCP servers: AI-provider keys (`ANTHROPIC_*`, `OPENAI_*`, … ending in `_API_KEY`, `_KEY`, `_AUTH_TOKEN`, `_TOKEN`, `_SECRET`, `_ACCESS_KEY`; Gate 4G) and, since 0.3.2, any variable ending in `_TOKEN`, `_SECRET`, `_PASSWORD`, `_API_KEY`, `_CREDENTIALS`, `_PRIVATE_KEY`, … plus named cloud credentials (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `GOOGLE_APPLICATION_CREDENTIALS`, `PGPASSWORD`, …). `KINGAGENT_ENV_ALLOW` lists names to pass anyway; values configured for an MCP server are added back (`src/main/childEnv.ts`) | Test (name filter; real command does not see `OPENAI_API_KEY`); REA runtime tests pass with the filtered environment |

Intentional exceptions and remaining gaps (also in `KNOWN_LIMITATIONS.md`):
- The **interactive terminal** keeps the full environment: it is the user's own shell.
- **ACP agents** and the **Claude Code CLI** keep the full environment: they may authenticate with these variables (e.g. `GEMINI_API_KEY` for Gemini CLI). They keep their own credentials; KingAgent never reads them, by design and per vendor terms.
- Secrets whose variable names do not follow the patterns above are **not** filtered. Commands still run only after approval.

## 6. Production build exposure

| Check | Result |
|---|---|
| Source maps excluded from the installer | `electron-builder.yml` files: `!**/*.map` |
| Dev server URL in production | Not used when packaged (code) |
| Debug credentials / env secrets in the bundle | None found (repository scan) |
| DevTools | Gate 4G: "Toggle Developer Tools" is removed from the menu in packaged builds; available in development, or in production when `KINGAGENT_DEVTOOLS=1` is set for support. **Verified in the installed build B5** (main-process menu inspection: no `toggleDevTools` with `isPackaged: true`; present with `KINGAGENT_DEVTOOLS=1`). Starting the exe with `--remote-debugging-port` still exposes the UI over CDP to local users (same-user risk, low). |
| Code signing | Not configured — installer and executable are unsigned (SmartScreen warning; no certificate purchased by design of this gate) |

## 7. Supply chain

- Dependencies pinned by `package-lock.json`; `rea-agents`, `cross-spawn` and `@lydell/node-pty` pinned exactly.
- `rea-agents@7.0.0` bundled `cross-spawn@7.0.6` (critical: GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f); 0.3.3 patched it in `postinstall`. **Fixed upstream in 0.3.5:** `rea-agents@7.1.0` bundles 7.1.2 and the patch script was removed. Also in 0.3.5: `semver` overridden to 7.8.6 and `tar` to 8.x. Open: moderate `glob`/`minimatch` advisories inside `electron-builder` (build time only).
- npm 11 install-script allow-list: only `frida@17.23.2` (needed by REA). `electron-winstaller`'s script stays unapproved (unused).
- REA is MIT; its third-party notices ship with the installer.
- The Electron `RunAsNode` fuse must stay enabled because REA runs on Electron's Node; enabling fuse hardening later would break REA.

## 8. Findings summary

| Severity | Open items |
|---|---|
| Critical | None found |
| High | None open (B1/B2 fixed and verified) |
| Medium | Unsigned installer |
| Low (build time) | Moderate `glob`/`minimatch` advisories inside `electron-builder`; the only fix offered is a breaking downgrade (see §7) |
| Low | ~~Packaged app accepts `--inspect`~~ (fixed in 0.3.3, §13); TOCTOU on path checks; non-AI secrets (e.g. `GH_TOKEN`) still inherited by approved commands; `--remote-debugging-port` exposure for same-user processes |
| Resolved in Gate 4G | Environment inheritance of AI-provider keys by agent commands and MCP servers; MCP `env` stored in plain text; DevTools menu in production (pending installer verification) |

## 9. Gate 4G recheck (2026-12-06)

| Control | Evidence | Status |
|---|---|---|
| Path traversal / outside-workspace paths | `core.test.ts` "resolves paths inside the root and rejects escapes", "refuses writes outside the workspace and into .git"; `stability.test.ts` "refuses paths outside the workspace" | PASS |
| Symlinks / junctions | `resolveInWorkspace` canonicalizes the deepest existing ancestor (code review); covered by the escape tests above | PASS (code + tests) |
| `.git` writes incl. nested/submodules | `fixes.test.ts` "refuses nested and submodule .git paths" | PASS |
| IPC validation | `fixes.test.ts` "accepts valid values and rejects everything else" | PASS |
| Shell command approval / deny | `core.test.ts` "runs an approved command…", "never runs a command set to deny"; live UI decline in Gate 4F | PASS |
| File modification approval | `core.test.ts` "writes only after approval and shows a diff"; live UI approve in Gate 4F | PASS |
| MCP permission policies | per-tool overrides and `mcpTools` permission routed through the approval broker (code review); ACP permission routing tested in `providers.test.ts` | PASS (code + tests) |
| Process cancellation | `stability.test.ts` "kills a command when the task is cancelled"; `agent.e2e.test.ts` "cancels cleanly while waiting for approval"; REA orphan checks in `REA_RUNTIME_VALIDATION.md` | PASS |
| Default test run after the changes | 106 tests: 98 passed, 0 failed, 8 skipped (opt-in) | PASS |

## 10. Gate 4J recheck (2026-12-07)

| Finding | Severity | Status |
|---|---|---|
| Keys in `x-api-key` / `api-key` headers followed cross-origin redirects. Node `fetch` keeps those headers; only `Authorization` is dropped. Affected OpenAI-compatible chat, the Responses API, the Anthropic SDK and model listing. A probe confirmed both headers reached a second server. | High | **Fixed.** Every keyed request uses `redirect: "manual"`, and a 3xx is reported as "set the final address". Tests: `modelDiscovery.test.ts` "redirects never forward the key" (discovery with bearer, x-api-key and api-key; chat; Responses; Anthropic SDK). |
| Model listing sent the stored key to an *unsaved* draft base URL. | Medium | **Fixed.** `keyForDraft` releases the key only when the draft's kind and base URL match the saved provider. This now covers the catalog, all tests and listing. |
| Non-2xx response bodies were shown verbatim and could echo the key. | Low | **Fixed.** `httpStatusError` reduces them to the message and scrubs the key and bearer tokens. |
| OpenCode catalog rows name their own API base URL (external data). | — | **Mitigated by design.** A row is used only if its root is `https://opencode.ai` under the service's path, with no credentials, query, fragment or traversal. Other rows are unusable and the key is never sent. This is re-checked when the cache is loaded. Saved settings cannot set an OpenCode endpoint. |
| Model-catalog cache file | — | No secrets stored. Untrusted on load: fields re-validated, pricing without its source downgraded, capped at 5,000 rows. |
| Renderer exposure | — | New IPC (`providers:catalog`, `cachedCatalog`, `testConnection`, `testModel`, `testTools`) takes a draft config validated by `parseProviderDraft`, and returns only catalog rows and sanitized results; keys never cross IPC. |

## 11. Repository review (v0.3.1, 2026-12-07)

| Finding | Severity | Status |
|---|---|---|
| Opening a folder ran `git status` automatically; a `.git/config` with `core.fsmonitor` (for example from an archive) made git run that command. Clean/smudge filters and diff `textconv` drivers can do the same. | High | **Fixed.** Every git call passes `core.fsmonitor=false`; diffs use `--no-ext-diff --no-textconv`; a repository whose local config (includes followed) sets filters or diff drivers is refused with a clear message. Tests: `review.test.ts` R1. |
| `rea-agents` bundles a vulnerable `cross-spawn`. | Medium | **Fixed (0.3.5).** Mitigated in 0.3.3 by a `postinstall` swap (§12); `rea-agents@7.1.0` ships the patched 7.1.2, and the swap was removed. |
| `edit_file` / `write_file` built the change before approval and wrote it afterwards, overwriting changes made in between. | Medium | **Fixed.** The file is re-read after approval; if it changed, nothing is written. Tests: `review.test.ts` R4. |
| `search_files` ran the model's regular expression on the Electron main thread; a backtracking pattern froze the app. | Medium | **Fixed.** Matching runs in a `vm` context with a 3 s limit per batch of files. Tests: `review.test.ts` R5. |
| Atomic writes replaced the file without its permission bits. | Low | **Fixed.** The mode is copied to the replacement. Tests: `review.test.ts` R3. |
| IPC handlers did not check the sender. | Low | **Fixed.** `isTrustedSender` (§2). Tests: `review.test.ts` R7. |
| Release pipeline: actions referenced by tag; tag name spliced into a PowerShell script. | Low | **Fixed.** Actions pinned to commit SHAs; the tag is passed as an environment variable. |
| Installer not code-signed; `npm ci` in the release job runs install scripts. | Medium | **Open.** Needs a code-signing certificate. |

## 12. MCP connections (0.3.3, 2026-12-08)

| Area | Design | Tests |
|---|---|---|
| Remote MCP URLs | `https://` only; `http://` only for `localhost`/`127.0.0.1`/`::1`; credentials in the URL refused. Checked when settings are shown and again before connecting. | `mcp.remote.test.ts` |
| Headers | Header names must be RFC 9110 tokens; values without CR/LF/NUL; protocol headers (`Host`, `Content-Type`, `Mcp-Session-Id`, …) cannot be set. Stored encrypted (`mcp-headers:<id>` in `secrets.json`), never in `settings.json` while OS encryption is available. | `mcp.remote.test.ts` |
| OAuth | SDK `OAuthClientProvider`: PKCE (S256), dynamic client registration, refresh. Redirect to a one-shot listener bound to `127.0.0.1` only, path `/callback`, random `state` compared exactly, single use, 5-minute timeout. Only an `https://` (or loopback) authorization page is opened. Tokens and registration stored encrypted (`mcp-oauth:<id>`), bound to the server URL (another URL starts over), refused without OS encryption, deleted with the server or on **Sign out**. Without stored tokens a background connect does not register a client or open a browser: the server shows *sign-in needed*. | `mcp.remote.test.ts` (full flow against a local authorization server) |
| Registry | Fetched in the main process with `getJson` (no redirects, size cap, timeout). Entries are reduced to typed, length-limited fields; npm/PyPI names and versions must match safe patterns (no option or shell tricks); the exact command or URL is shown before adding; added servers start **disabled**. The registry address must be `https://`. | `mcp.remote.test.ts` |
| Own OAuth client | Client ID, scopes and callback port live in `settings.json`; the client secret is encrypted (`mcp-client-secret:<id>`) and never written to `settings.json` while OS encryption is available. A configured client is never replaced by a dynamic registration. A fixed callback port that is busy fails the sign-in instead of moving to another port. | `mcp.remote.test.ts` (full flow with a client secret, no registration endpoint) |
| Connection cards | Fixed vendor URLs; GitHub uses a token header (GitHub's server does not take dynamic client registration); OAuth cards start enabled, token/URL cards only once the value is filled in. Tools from every server still follow the MCP permission (default *ask*). | `mcp.remote.test.ts` |
| Settings validation | `normalizeMcpServer` / `normalizeSettings` check every field; only REA is built in; REA cannot become remote. | `mcp.remote.test.ts` |
| Logs | `redactText` / `summarizeInput` mask credential names and shapes before anything is written. | `mcp.remote.test.ts` |

## 13. Release hardening (0.3.3, 2026-12-08)

| Finding | Status |
|---|---|
| Packaged app accepted `--inspect` and `--remote-debugging-port`, exposing the main process / UI to other programs of the same user. | **Fixed.** Fuses `EnableNodeCliInspectArguments` and `EnableNodeOptionsEnvironmentVariable` off, `EnableCookieEncryption` on (`electron-builder.yml`, read back with `@electron/fuses` from a packaged build). `src/main/debugGuard.ts` makes a packaged build exit before any window when started with remote-debugging or inspect switches; verified on a packaged Linux build (exit 1 with both switches, normal start without). `KINGAGENT_DEVTOOLS=1` keeps them for support. Tests: `hardening.test.ts`. |
| `RunAsNode` fuse on. | **Accepted.** Needed for the bundled REA server. The executable can serve as a Node runtime for code the user's own account runs anyway; it gives no access to a running KingAgent or its DPAPI-protected secrets. |

## 14. Windows command execution (2026-12-09)

| Finding | Severity | Status |
|---|---|---|
| Programs named without a path (git, powershell.exe, MCP `npx`, ACP agents, `claude` through cmd.exe) were looked up in the project folder before PATH, because Windows and `cross-spawn`/`which` search the working directory first. A planted `git.exe` ran on opening the project (the Git panel reads the status). | High | **Fixed.** `exeResolve.ts` resolves names through absolute PATH entries only and returns absolute paths; PowerShell and taskkill come from `%SystemRoot%\System32`; a missing program is an error, never a fallback to the bare name. Tests: `windowsExec.test.ts`, including a Windows-only test that plants real executables as `git.exe` and `powershell.exe`. |
| PowerShell provider paths (`FileSystem::`, `HKCU:`, `Cert:`, `Env:`, `Variable:`, `-Path:value`) passed the read-only classifier, so Auto mode could read files anywhere and registry/certificate data without approval. | High | **Fixed.** Provider-qualified and provider-drive arguments make a command `normal` (approval needed). Tests: `windowsExec.test.ts`. |
| Pattern rules could not see PowerShell argument arrays (`gc a.ts,C:\secret.txt`), typographic quotes/dashes (`gc “C:\secret.txt”`) or provider drives inside arrays. | High | **Fixed.** `agent/psAst.ts` asks PowerShell's own parser (helper process started from System32, in the temp folder, without credentials; 5 s per request, 15 s for the first) and classifies only an allow-listed set of AST node types; everything else needs approval. Combined as "stricter of both", so the parser can never loosen a decision. Pattern rules also refuse `,` and typographic quotes/dashes. Tests: `psAst.test.ts` (Windows CI runs the real parser on 13 bypass attempts). |

## 15. Repository review (2026-12-10)

| Finding | Severity | Status |
|---|---|---|
| `read_document` and `list_archive` parsed in the main process. Reading files is allowed by default, so a small crafted document froze the whole app: a 158 KB DOCX holding 45 MB of XML blocked the main thread for about 4.6 s, and pdf.js ran there as well. | Medium | **Fixed.** Parsing runs in a worker thread (`files/documentWorker.ts`, started by `documentRunner.ts`) with a 30 s time limit and a 1 GB heap limit; a timeout or out-of-memory stops only the worker and is reported as a failed read. The main thread keeps running meanwhile. Tests: `documentWorker.test.ts` (real worker threads). The built worker was checked under Electron's Node with a real PDF, DOCX and archive. |
| Risky git config (filter, textconv/diff command, signing program) was refused only when agent worktrees were created. An agent with shell access can write the shared `.git/config` (or its worktree's `config.worktree`) afterwards; integration then ran `git add -A`, `diff` and `merge` on its files, which start the filter. | High | **Fixed.** `riskyRepoConfig` also reads per-worktree config. Integration re-reads the config of the repository and of the agent worktree before its first git call and again right before the real merge; `WorktreeManager` checks before every git call on the agent's files (changed files, diff, commit). Any such key refuses the step. Tests: `orchestrator.integration.test.ts` (shared config, `config.worktree`, config added while the approval was open), `orchestrator.test.ts`; each test fails without the fix. |

## 16. Composer attachments (Unreleased)

| Risk | Handling |
|---|---|
| A compromised or buggy renderer sends oversized or fake images | The main process re-checks every image: base64 only, ≤ 5 MB, type taken from the first bytes (PNG/JPEG/WebP/GIF) and required to match the declared type, at most 6; previews must be JPEG data URLs. SVG and other formats are refused. |
| @-mentions read files outside the project or credentials | Files are resolved with `resolveInWorkspace` (symlinks included) in the main process; outside paths are refused; `isSecretPath` files (such as `.env`) and binary files are named but their content is not sent; *Read files = Deny* sends no content at all. Size limits per file and in total. |
| Attached text or files steer the model | Attachments are wrapped in `<attachment>` / `<file>` tags with escaped names, followed by a note that they are data, not instructions. |
| A cloned project ships slash commands | Project commands in `.kingagent/commands/` run only when the user picks them, cannot replace built-in commands, are limited to 20 KB, symlinks are skipped, and they are marked "project" in the menu. |
| Images inflate the token estimate and push useful history out | `estimateTokens` counts each image as a fixed 1,600 tokens instead of its base64 length. |
| A cloned project ships skills (`.kingagent/skills`, `.claude/skills`) | A skill's text is sent only when the user picks it with `$`; it is marked "project" in the menu; names are validated, SKILL.md is read through the open file (no symlinks, ≤ 50 KB), symlinked skill folders are skipped. The model is told the user chose it. |
| Automatic titles send the first message again | Only to the provider the session already uses, only after a completed first turn, never for local agents; at most 24 output tokens. |

## 17. Git push, pull requests, referenced conversations, project scripts (Unreleased)

| Risk | Handling |
|---|---|
| Push sends code somewhere unexpected | Only from the Git panel after a confirmation naming the branch; always `origin`, the current branch (`HEAD:refs/heads/<branch>`); no terminal prompt (`GIT_TERMINAL_PROMPT=0`), the user's credential helper or SSH agent is used; pre-push hooks stay off. The agent has no push tool. |
| "Create PR" opens a URL chosen by the renderer | The main process builds the page from origin's URL: only `https://github.com/<owner>/<repo>` and `https://gitlab.com/<path>`, look-alike hosts and `..` refused, credentials in the remote URL never reach the page URL; the branch is URL-encoded. |
| A branch name is taken as a git option | Validated with `git check-ref-format --branch`, names starting with `-` refused, `--` before the name. |
| `#` reads another project's conversation | Only sessions of the open project, never the session being sent to; ids validated; at most 3, 30,000 characters each, marked as data. |
| `kingagent.json` scripts in a cloned project | Shown as "script" commands with their command line; choosing one only asks the agent to run it with `run_command`, which goes through the normal permission policy and approvals (the command is shown). Names validated, one line, ≤ 500 characters, file ≤ 64 KB read through the open file. |

## 18. Remote control from a phone (Unreleased)

| Risk | Handling |
|---|---|
| Anyone on the network reaches the agent | Off by default. "This computer" and Tailscale bind 127.0.0.1 only; Tailscale publishes it to the user's own tailnet. Home Wi-Fi binds all addresses but drops, before TLS, every peer that is not on a private network (10/8, 172.16/12, 192.168/16, loopback, IPv6 ULA/link-local). |
| Traffic on the home network is read or changed | Home Wi-Fi is HTTPS only (TLS 1.2+), with an ECDSA P-256 certificate made locally with `node:crypto` (no certificate library), not a CA, valid 397 days, for this computer's addresses; key in `remote-tls.json` (0600). The user compares its SHA-256 fingerprint in Settings with the one the phone shows before accepting it. New addresses or near expiry → new certificate. |
| A leaked or guessed pairing link | One-time 256-bit token, 5 minutes, single use; the phone then shows a 4-digit code that the user must allow on the computer (2 minutes). Five failed attempts per minute lock an address out (close 4029). |
| A stolen device token | Only a SHA-256 hash is stored (`remote-devices.json`, mode 0600), compared in constant time; tokens expire after 30 idle days; Remove cuts the device off at once (open sockets are re-checked on every call). |
| DNS rebinding / another web page talks to the server | WebSocket upgrades only on `/ws` with an allowed `Host` (127.0.0.1/localhost/[::1] plus the configured tailnet names) and a matching `Origin`; other hosts get 421. |
| The phone calls any IPC handler | A fixed allowlist of 14 methods (conversations, send, stop, mode, plan, approvals, diff, file and command lists), each with a scope; settings, secrets, providers, MCP, Git, terminal and folders are not reachable. Session ids must belong to the project open on the computer. Auto mode needs the `mode:auto` scope. |
| Approving dangerous actions from afar | `approvals:respond` is off for new devices; the desktop approval flow and policy stay the same. |
| Floods | 60 calls per 10 s per connection, 20 MB message cap, 10 s to say hello. |
| The phone page is served with the app | Only `remote.html`, its manifest, icons and hashed assets are served (no directory listing, no path traversal); strict CSP, `nosniff`, `no-referrer`, `frame-ancestors 'none'`. |
| Accountability | Every call, pairing and refusal is appended to `logs/remote-audit.jsonl` (device, address, method; no message text). |

## 19. Computer Agent (Phase 5.1–5.3)

Full review: [reports/PHASE_5_1_SECURITY_REVIEW.md](../reports/PHASE_5_1_SECURITY_REVIEW.md). In short: desktop actions go through the same `decide()` gate as every tool; screenshots and all input always ask; the target window is authorised once and re-validated by handle and process id before every step; password fields, sign-in, payment, security, credential-store and UAC windows are refused before any dialog (and password elements again inside the helper); the helper is a fixed script fed JSON (no model-supplied code); keys are allowlisted; Stop aborts and kills the helper and cancels the owning task; screen text reaches the model only inside an untrusted-content wrapper.

**Phase 5.3 (0.3.5)** relaxes "all input always asks" only under the user's explicit `computerUse: allow`: low-risk input (scroll, focus, navigation keys, a click on a named element without a risk word, one line into a named edit field) runs without a prompt. Risk words in en/de/ar (send, delete, pay, confirm, save, install, …), Enter, paste, cut, multi-line text, unnamed elements and screenshots still ask, and a protected match is never overridden. Added controls: unprompted input is refused while the user is using mouse or keyboard; the helper refuses `element_changed` when the clicked/typed element no longer matches the inspection; Ctrl+Alt+Esc is a global Stop. Plan and tests: [reports/PHASE_5_3_PLAN.md](../reports/PHASE_5_3_PLAN.md), `tests/phase53Computer.test.ts`.
