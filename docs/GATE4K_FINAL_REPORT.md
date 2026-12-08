# Gate 4K: Permission Modes & Agent Execution Control, Final Report

**Base:** `fb5f0f3` (local 0.4 commit, branch `feat/0.4-reliability`, not pushed), plus the uncommitted Gate 4K changes on branch `feat/gate-4k-permission-modes`. **Date:** 2026-12-08. **Platform:** Windows 11 Pro (10.0.26300).

**Nothing was committed, pushed or released.** The version is still 0.3.2 in `package.json`. The prompt names `main` as the target. The work sits on a feature branch on top of the unpushed 0.4 commit, so the user can review it first.

**Gate status: COMPLETE locally.** Gates A–H were all done. Windows CI was **NOT RUN**, because it needs a push and no push was authorized (section 10).

## 1. Initial architecture findings (Gate A)

| Layer | Before Gate 4K |
|---|---|
| Modes | Two modes, `plan` and `build`, stored per session (`SessionRecord.mode`). Plan hid the write and command tools from the model, and `executeTool` refused them if called. |
| Built-in tools | `executeTool` → `gate()` → `ApprovalBroker`. Writes, commands and MCP tools followed `settings.permissions` (ask/allow/deny). |
| ACP agents | `externalApproval()` mapped the agent's `session/request_permission` to the same settings. Plan refused writes. |
| Claude Code CLI | Ran under the provider's own `cliPermissionMode`, **ignoring the session mode**. |
| UI | A plan/build segmented control. The approval dialog showed the diff or command, plus Approve and Decline. |

Gaps found and fixed:

1. **(High)** The Claude Code CLI ignored plan mode. A plan session could edit files.
2. **(Medium)** The *Read files* setting was not applied to the built-in read tools (`read_file`, `list_directory`, `search_files`, `project_overview`, `git_*`).
3. **(Medium)** `search_files` returned matches from `.env` and key files.
4. **(Low)** `permissions.git` existed but was never consulted.
5. **(Low)** The mode could not be changed while a task ran, and the approval dialog gave no reason and had no way to stop the task.

## 2. Existing permission mechanisms (kept, not replaced)

- `ApprovalBroker`: only an explicit `approved === true` approves. Pending requests are restored after a reload and denied on cancel.
- `pathGuard` / `resolveInWorkspace`: workspace confinement, symlinks resolved, `.git` internals never written.
- The per-tool MCP permission overrides, and `deny` hiding the tool.
- The git hardening from 0.3.2 (hooks off, `gpg.program` refused, `core.fsmonitor` disabled).
- REA is untouched. It is an MCP server and follows MCP permissions.

Gate 4K adds **one** decision function, `decide()` in `src/main/agent/permissionPolicy.ts`. Every path calls it: built-in tools, MCP tools, ACP approvals, and the Claude CLI mode mapping. There is no second permission system: the broker, the settings and the deny rules are the same ones as before, and `decide()` sits in front of them.

## 3. Files changed

**New**
- `src/shared/modes.ts`: modes, normalization (legacy `build` → `manual`, unknown → `plan`), `nextMode`, and the Shift+Tab rule `isModeShortcut`.
- `src/main/agent/permissionPolicy.ts`: `decide()`, `analyzeCommand()`, secret and sensitive-path rules, and redaction.
- `src/renderer/src/modeSelector.tsx`: the accessible mode menu.
- `tests/permissions.test.ts`: 35 tests.

**Modified (main process)**
- `agent/tools.ts`: every tool is gated, and the policy decision is recorded.
- `agent/manager.ts`: `setMode` works while running; `approvePlan` / `rejectPlan`; ACP `externalOperation`.
- `providers/acp.ts`: paths and operation collected from tool calls.
- `providers/claudeCli.ts`: `cliPermissionModeFor`.
- `providers/types.ts`, `ipc.ts`, `sessions.ts`, `settings.ts`, `systemPrompt.ts`, `workspace.ts`.

**Modified (renderer and shared)**
- `App.tsx`, `chat.tsx`, `dialogs.tsx`, `settings.tsx`, `brand.tsx`, `styles.css`.
- `preload/index.ts`, `shared/types.ts`, `i18n/en.ts`, `i18n/ar.ts`.

**Tests updated** (`build` → `manual`, plan tool spec): `agent.e2e`, `core`, `fixes`, `freellmapi.*`, `i18n`, `modelDiscovery`, `opencode.*`, `providers`, `review`, `stability`. `agent.e2e` gained 5 new mode tests.

**Docs:** `README.md`, `CHANGELOG.md` [Unreleased], `docs/ARCHITECTURE.md`, `docs/SECURITY_REVIEW.md` §3, `docs/KNOWN_LIMITATIONS.md`, and this report.

## 4. Implemented modes

The same rules apply to every operation, in every mode:

- A setting of `deny` always wins.
- Writes outside the workspace, credential files and code-running configs (CI workflows, git hooks, `.vscode` tasks, `AGENTS.md`/`CLAUDE.md`, …) always **ask**.
- Deleting or moving files always **asks**.
- High-risk commands (delete, git history, publish, network, install, dynamic code, system, secrets) always **ask**, even when commands are set to Allow.

| | Reads | Workspace edits | Commands | MCP tools |
|---|---|---|---|---|
| **Manual** (default; = old Build) | settings | settings (default ask) | settings (default ask) | per-tool setting |
| **Accept Edits** | settings | **allow** | settings | per-tool setting |
| **Auto** | settings | **allow** | read-only list → **allow**; anything else → ask (unless set to Allow) | per-tool setting |
| **Plan** | settings | **deny** (tools not offered) | read-only/inspection only, each asks; others **deny** | only tools set to Allow; others **deny** |

Leaving Plan requires `sessions:approvePlan(id, mode, text)`. It is a separate IPC call, available only from the plan banner, and only when the session is in Plan, idle, and has a plan. The user chooses Manual, Accept Edits or Auto. *Reject* keeps the session in Plan. The agent has no tool that changes the mode.

There is **no mode without approvals**. Auto never relaxes deny rules, the sensitive-path rules or the high-risk rules.

## 5. Enforcement evidence

Enforcement lives in the main process (`tools.ts` `gate()` → `decide()`). The renderer only displays the mode and asks IPC to change it. `oneOf(SESSION_MODES)` / `oneOf(EXECUTION_MODES)` validate the mode at the IPC boundary.

Proof by test (all executed, see section 9):

- **Plan refuses writes even when the model calls them** (`agent.e2e` "Plan refuses the edit and the command in the main process"): the scripted model calls `edit_file` and `run_command`. Both are recorded `denied:deny`, the file is unchanged, and no approval was asked.
- **Accept Edits:** the edit is applied without a dialog, and only the command asks (`agent.e2e`, `permissions.test`).
- **Auto:** `ls`/`cat`/`git --version` run without asking. `npm test`, chained, redirected or `$`-expanded commands, wildcards and paths outside the workspace ask (`permissions.test` "command analysis", "never treats a chained … command as read-only").
- **A mode change during a running task applies to the very next operation:** in `agent.e2e` the user switches to Plan while an edit waits for approval, and the following command is denied without a dialog.
- **The approval is consumed once:** each request is a separate broker entry, and there is no "always" option.
- **Stopping during an approval** declines it and nothing runs (`permissions.test` "stopping the task while an approval waits").
- **ACP and Claude CLI use the same policy** (`permissions.test` "external agents use the same policy"). The CLI gets the more restrictive of the session mode and the provider setting, and never `bypassPermissions`.
- **Mutation check:** the Plan write ban in `decide()` was disabled temporarily. **5 tests failed** across `permissions.test.ts` and `agent.e2e.test.ts`, and the file was restored byte-for-byte (`cmp`).

## 6. UI

- **Mode selector** beside the composer, next to the model chip. It shows the icon, name, description, a check mark on the current mode, a Shift+Tab hint and an "always asks" footer. It is a keyboard-accessible listbox: arrows, Home/End, Enter, Escape and Tab.
- **Shift+Tab** cycles Auto → Accept Edits → Plan → Manual. It works in the message box or when nothing editable has focus, and is ignored in other inputs, buttons, dialogs, the terminal and during IME composition.
- **Plan banner:** shows when a plan is ready, with an execution-mode picker, *Reject* and *Approve & run*.
- **Activity bar** while running: Waiting / Planning / Executing, the current tool, a mode chip and the step count. The activity panel has a mode chip, a Stop button, and each timeline row has a permission tag (allowed by mode / approved / denied by policy).
- **Approval dialog:** the reason, risk chip, mode chip, *Approve once*, *Decline* and *Stop task*, plus a note that the approval applies only to this action. Credential values are masked.
- **Visual check performed:** the built app was launched with Playwright `_electron` against a throwaway profile. Screenshots were taken of the composer, the open menu, keyboard selection and Shift+Tab, in **dark, light and Arabic RTL**. The highlighted option starts at the current mode, Shift+Tab changed the mode, and there is no horizontal overflow at 1280×800. At 760 px wide, the document overflows by 11 px. The overflowing elements are the top bar and the right panel (existing layout), not the new controls.

## 7. Session persistence

- The mode is saved in each session record and restored after a restart (`permissions.test` "keeps each session's mode across restarts").
- Old `build` sessions load as `manual`, which has identical behaviour. Unknown or corrupted values load as `plan`, the safest choice.
- The *default mode for new sessions* setting accepts all four modes and is normalized the same way.
- Mode changes and plan approval or rejection add a notice to the transcript, so the history shows who changed what.

## 8. Security findings

| # | Finding | Severity | Status |
|---|---|---|---|
| 1 | Claude CLI ignored plan mode | High | Fixed (`cliPermissionModeFor`), tested |
| 2 | *Read files* setting not enforced on built-in read tools | Medium | Fixed, tested |
| 3 | `search_files` leaked credential files | Medium | Fixed (skipped + note), tested |
| 4 | Credential values visible in approval dialogs | Low | Fixed (`redactSecrets` / `redactArgs`), tested |
| 5 | Shell git in an untrusted repo can start programs via config | Low | Classed as inspection and always asks in Auto |
| 6 | Model or tool output asking to change the mode | Info | Not possible: the mode changes only via IPC from the UI |

Not done: there is no risk classifier. The policy is deterministic and documented as such (see section 11). It does not pretend to be a classifier.

## 9. Automated test results (executed)

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| ESLint, `src` and `tests` | clean (one `prefer-const` in a new test fixed) |
| `npx vitest run` (full suite) | **393 passed, 0 failed, 23 skipped** (skipped = live tests needing API keys); 17 files passed, 4 skipped |
| `tests/permissions.test.ts` | **35 / 35 passed** |
| New mode tests in `tests/agent.e2e.test.ts` | 5 / 5 passed (real agent loop + scripted OpenAI-compatible server) |
| REA regression (`core`, `fixes`, `stability`, and the REA launcher tests within them) | passed as part of the full suite |
| `npm run build` | passed |
| Mutation check (Plan write ban disabled) | 5 tests failed as expected; file restored |

The first full run had one failure: the R5 search timing test in `review.test.ts`. It timed out at 60 s while ESLint ran in parallel on the same machine. It passed when rerun alone, and in the final full run.

## 10. Windows CI

**NOT RUN.** CI runs on push, and pushing was not authorized. Run it once the branch is pushed (`gh workflow run` or by opening a PR).

## 11. Known limitations

Also listed in `docs/KNOWN_LIMITATIONS.md`:

- **Rules, not a classifier.** Auto runs only commands on a short read-only list with plain arguments. Anything unclear asks.
- **High-risk detection is pattern-based.** An obfuscated command can avoid it. That matters only when *Run commands* is set to Allow; under the default (Ask), it asks anyway.
- **Approved commands are not sandboxed.**
- **Test and build commands ask in Auto**, because they run project code.
- **MCP tools follow their own setting**; Auto does not trust servers' read-only hints.
- **ACP agents** ask only for what they choose to ask about. Claude Code enforces its own `--permission-mode`.
- **There are no dedicated browser or network tools.** These go through commands (network commands always ask) or MCP tools.
- **Shift+Tab in the message box** replaces reverse-focus navigation there.
- **No automated renderer DOM tests.** The shortcut and menu logic are unit-tested, and the UI was checked once with screenshots.

## 12. Remaining work

1. The user reviews the changes, then commits, pushes and runs Windows CI (needs authorization).
2. Optional: an "always allow this exact command for this session" choice. It was deliberately left out (the gate says not to auto-approve future operations).
3. Optional: Playwright renderer tests in CI, using the screenshot script pattern from this gate.
4. Pre-existing: an 11 px horizontal overflow at a 760 px window width (top bar and right panel).

## 13. Merge with `main` (Gate 4L and MCP connections)

`main` gained Gate 4L (UI redesign, German UI) and #12 (remote MCP servers, OAuth) while this gate was open. The merge kept both sides:

- The mode selector replaces the old Plan/Build switch in the new composer.
- The Claude CLI keeps main's path checks, plus the session-mode mapping.
- MCP auto-reconnect moved into `McpManagerOptions.reconnectDelaysMs`.
- German translations were added for all Gate 4K strings.

It also fixed two things already on `main`:
- The stylesheet had an unclosed `.sr-live` rule, which made the browser drop every rule after it, including the MCP connection cards. Fixed, and guarded by the new `tests/styles.test.ts`. That test fails on main's stylesheet and passes after the fix.
- Two ESLint errors.

After the merge: typecheck and ESLint clean. The full suite before the stylesheet test was added: 440 passed, 0 failed, 23 skipped. The built app was checked again with screenshots (dark English, light German).

