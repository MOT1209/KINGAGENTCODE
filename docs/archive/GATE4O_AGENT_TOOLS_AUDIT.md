# Gate 4O — Phase 1 / Gate A: Agent Tools Audit

**Project:** KingAgent by Alking.ai · **Version audited:** 0.3.3 · **Branch:** `feat/gate-4m-ui` @ `538bed9` · **Date:** 2026-12-09
**Scope:** read-only audit. No application code was changed for this document.

Every statement below was checked against the source in `apps/kingagent/src` or the bundled `rea-agents@7.0.0` package. Where something could not be verified it says so.

---

## 1. Summary

KingAgent's agent has a **small, well-guarded tool core** (9 built-in tools + 11 orchestration tools), a **large external tool surface through MCP** (REA alone exposes 274 tools), and a **single permission gate** (`tools.ts → gate() → permissionPolicy.decide()`) that every built-in and MCP call passes through.

What it does **not** have today:

| Area | Status | Key fact |
|---|---|---|
| Text / code reading & editing | **Working** | UTF-8 only, 2 MB read cap, exact-string edit with diff approval |
| PDF, DOCX, XLSX, PPTX, ODF, RTF | **Missing** | `read_file` refuses binary files; no parser dependency installed |
| Images / vision | **Missing (end-to-end)** | No provider sends image input; MCP image results are replaced by `[image … omitted]` |
| Archives | **Partial, via REA only** | REA `inspect_artifact` / `extract_artifact`; no native tool, no KingAgent policy on extraction |
| File management (copy/move/delete/rename) | **Missing as tools** | Policy has a `delete` operation kind, but no tool uses it; only possible through `run_command` (high-risk → always asks) |
| Git (write side) | **Partial** | Agent has `git_status`, `git_diff` only; log/commit/discard exist in `git.ts` but only for the UI |
| Web search / page reading | **Missing natively** | REA has CDP page inspection (needs a browser target); no search, no fetch tool |
| File viewer | **Partial** | Text viewer only; binary files show "binary file (N bytes)" |
| Multi-agent | **Working** (Linux-tested) | 4 primary × 2 sub hard caps, worktrees, checkpoints, rollback |

**Baseline test state (before any Gate 4O change), Windows 11, this machine:**
`npm run typecheck` → **0 errors**. `npx vitest run` → **510 passed, 30 failed, 23 skipped (563)**, 4 of 30 files failing, 477 s. The failures pre-date Gate 4O; see §9. They must be understood before Gate 4O code lands, otherwise new regressions cannot be told apart from old ones.

---

## 2. Architecture as it exists

```
Renderer (React)  ──IPC──►  ipc.ts (input validation)
                               │
                               ▼
AgentManager (agent/manager.ts) — turn loop, MAX_TURNS = 80, history trimming at 70 % of contextLimit
   │  builds tool list each turn: toolSpecsFor(mode, mcpTools, delegationSpecs, allowedTools)
   ▼
ProviderSession (providers/*) — anthropic · openai-compatible (chat / responses) · freellmapi · opencode-zen/go · claude-cli · acp-agent
   │  returns ToolCall[]
   ▼
executeTool (agent/tools.ts)
   ├─ allowedTools check (delegated agents)
   ├─ delegation tools → Orchestrator
   ├─ MCP tools → gate(kind:"mcp") → McpManager.callTool → renderToolResult (text only)
   └─ built-ins → zod schema → pathGuard → gate() → workspace.ts / git.ts / commandRunner.ts
                                             │
                                             ▼
                          permissionPolicy.decide(op, mode, settings)  → allow | ask (ApprovalBroker dialog) | deny
   every call → ToolLog.record (secrets masked) → truncate(30 000 chars)
```

Key properties that Gate 4O must keep:

- **One enforcement point.** Every new tool must go through `gate()` with a correct `Operation` kind. Nothing in the renderer enforces permissions.
- **Workspace confinement** (`pathGuard.resolveInWorkspace`, `assertWritable`) is independent of mode and applies to every built-in.
- **Write safety:** diff shown before approval; `changedSince` refuses to write if the file changed while waiting; `writeTextAtomic`; non-UTF-8 files are refused for editing.
- **Delegated agents** get only built-in tools named in their role (no MCP by default), and their mode/permissions are capped by the parent at every call (`permissionCeiling.ts`).

---

## 3. Built-in tool inventory

Source of all rows: `apps/kingagent/src/main/agent/tools.ts` unless noted. "Providers" = every provider with `runsOwnTools = false` (Anthropic, OpenAI-compatible chat, OpenAI Responses, FreeLLMAPI, OpenCode Zen/Go). Claude Code CLI and ACP agents run their own tools and never receive these.

| Name | Category | Description | Implementation | Execution | Permission (policy rule) | Tests | Status |
|---|---|---|---|---|---|---|---|
| `list_directory` | FS read | List a workspace directory | `workspace.listDir` | in-process | `read` → setting `readFiles` | agent.e2e, permissions | Working |
| `read_file` | FS read | Numbered lines, offset/limit (≤5000), 2 MB cap | `workspace.readWorkspaceFile` | in-process | `read`; secret files (`.env`, keys…) always **ask** | core, fixes, providers, review, stability, … | Working — **text only**, binary refused |
| `search_files` | FS search | Case-insensitive regex, optional glob, ≤1000 hits, 3 s batch timeout | `workspace.searchText` | in-process | `read`; secret files skipped | agent.e2e, permissions | Working — no size/date/extension filters beyond glob |
| `project_overview` | Repo analysis | Counts by extension, manifests, README excerpt, branch | `workspace.summarizeProject` | in-process | `read` | **none direct** | Working, untested as a tool |
| `git_status` | Git read | Branch + changed files | `git.gitStatus` (hooks/helpers disabled) | child `git` | `git-read` | permissions | Working |
| `git_diff` | Git read | Working-tree diff vs HEAD, optional path | `git.gitDiff` | child `git` | `git-read` | **none direct** | Working, untested as a tool |
| `write_file` | FS write | Create/overwrite text file | `workspace.writeTextAtomic` | in-process | `write`; secret / CI / agent-instruction files always ask (high) | core, fixes, orchestrator.*, permissions, review | Working |
| `edit_file` | FS write | Exact string replace (CRLF tolerant), `replace_all` | `applyEdit` + atomic write | in-process | `write` | agent.e2e, core, orchestrator.*, permissions, review, stability | Working |
| `run_command` | Terminal | One PowerShell/sh command, timeout ≤600 s, output capped | `commandRunner.runShellCommand` | child process, scrubbed env | `command`: rule-based classifier (read-only / inspect / normal / high) | agent.e2e, core, orchestrator.*, permissions | Working — not a PTY; no streaming to the model; no background processes |
| `run_command` (plan) | Terminal | Same tool, read-only inspection only | as above | as above | plan: read-only/inspect ask, everything else deny | permissions | Working |

### Orchestration tools (multi-agent only; `orchestrator/orchestrator.ts`)

| Name | Level | Purpose | Tests | Status |
|---|---|---|---|---|
| `spawn_agent` | main, primary | Start an agent in its own git worktree | orchestrator.manager/run/recovery | Working |
| `wait_agents` | main, primary | Wait for agents | orchestrator.* | Working |
| `agent_status` | main, primary | Hierarchy, progress, reports | orchestrator.* | Working |
| `cancel_agent` | main, primary | Cancel an agent | orchestrator.* | Working |
| `retry_agent` | main, primary | Restart failed/cancelled agent (≤3) | orchestrator.* | Working |
| `agent_diff` | main, primary | Diff of an agent's worktree (20 000 char cap) | orchestrator.* | Working |
| `integrate_agent` | main | Merge an agent's work into the workspace (writes go through `decideWrite`) | orchestrator.manager/run | Working |
| `list_checkpoints` | main | Integration checkpoints | orchestrator.integration | Working |
| `checkpoint_diff` | main | Changes since a checkpoint | orchestrator.integration | Working |
| `rollback_integration` | main | Roll back an integration | orchestrator.integration/run | Working |
| `final_report` | main | Final run report | orchestrator.run | Working |

### Functions that exist but are **not** agent tools

| Function | File | Exposed to | Note |
|---|---|---|---|
| `gitLog` | `git.ts` | UI (`git:log`) | Candidate for `git_log` tool — reuse, do not rewrite |
| `gitCommitAll` (+ hook check) | `git.ts` | UI (`git:commit`) | Candidate for `git_commit`; must be high-risk / always ask |
| `gitDiscard` | `git.ts` | UI (`git:discard`) | Candidate for `git_restore`; destructive → always ask |
| PTY terminal | `terminal.ts` | UI only | Interactive xterm; the agent never uses it |
| `delete` operation kind | `permissionPolicy.ts` | — | Policy rule exists (`delete:always-ask`), **no tool emits it** |

---

## 4. MCP and REA

### MCP manager (`main/mcp/manager.ts`)

| Capability | Status | Evidence |
|---|---|---|
| Transports | stdio, Streamable HTTP, SSE fallback | `connect`, `connectHttp`, `shouldTrySse` |
| OAuth | Yes (loopback, DPAPI token store) | `mcp/oauth.ts` |
| Tool listing | Paginated | `listAllTools` |
| Name qualification | `mcp__<server>__<tool>`, ≤64 chars, hashed when long | `qualifyToolName` |
| Enable/disable per tool, per-tool permission | Yes (`disabledTools`, `toolPermissions`) | settings + `agentTools()` |
| Reconnect | 3 automatic attempts (2/5/15 s), reset after 5 min stable | `DEFAULT_RECONNECT_DELAYS_MS` |
| Call timeout | 600 s, reset on progress | `callTool` |
| Result rendering | **text only** — image/audio replaced by placeholders | `renderToolResult` |
| Tests | `mcp.remote.test.ts`, fake server fixture | — |

### REA (`src/rea/`, package `rea-agents@7.0.0`, MIT)

- Runs as a built-in MCP server on Electron's Node (`reaLauncher.ts`), 180 s startup timeout.
- **274 tools** according to the package's own `dist/mcp-catalog.json` (counted in this audit).
- **Tool budget:** providers other than Anthropic receive only `REA_CORE_TOOLS` (22 entry points) when more than `MCP_TOOL_BUDGET = 40` MCP tools are enabled. Anthropic uses server-side BM25 tool search (`defer_loading`) instead.
- REA capabilities that overlap Gate 4O requests — **reuse, do not duplicate**:

| Gate 4O request | REA tool(s) | Limitation for Gate 4O use |
|---|---|---|
| Archive inspection | `inspect_artifact` | Aimed at packages/firmware; inventory output is RE-oriented, not a simple listing |
| Archive extraction | `extract_artifact` | Writes to an **absolute** output root or temp dir — outside KingAgent's workspace guard and `write` policy (only the MCP permission applies) |
| Web page reading | `inspect_web_page`, `analyze_web_bundle`, `observe_web_session` | Requires a CDP browser target; not general fetch/search |
| Web screenshot | `capture_web_screenshot` | Returns an inline PNG that KingAgent **drops** (`[image … omitted]`) |

REA has **no** PDF, Office, OCR or image-understanding tools.

---

## 5. Provider capability matrix (tool use and vision)

Verified from provider source. "Live" API tests exist in this repo but are opt-in and were **not** run for this audit.

| Provider (kind) | KingAgent tools | Multiple calls / turn | Tool-result continuation | Large-catalog strategy | Image input | History trimming | Notes |
|---|---|---|---|---|---|---|---|
| Anthropic (`anthropic`) | Yes | Yes | Yes | Server tool search (BM25) when many deferrable tools | **No** (text-only messages) | Yes (not with adaptive thinking) | |
| OpenAI-compatible chat (`openai-compatible`, wire `chat`) | Yes | Yes | Yes | REA core subset | **No** | Yes | Covers OpenRouter, local servers, etc. |
| OpenAI Responses (`openai-compatible`, wire `responses`) | Yes | Yes | Yes | REA core subset | **No** | Yes | |
| FreeLLMAPI (`freellmapi`) | Yes, refused when catalog says `supportsTools: false` (routers excepted) | Yes | Yes | REA core subset | **No** | via shared transport | Independent provider — keep |
| OpenCode Zen / Go (`opencode-zen`, `opencode-go`) | Yes, refused when catalog says no tools | Yes | Yes | REA core subset | **No** | Yes | Gemini-only models unusable (no transport). Not validated with a real key |
| Claude Code CLI (`claude-cli`) | **No** — runs its own tools | n/a | n/a | n/a | n/a | n/a | Bypasses KingAgent approvals (documented) |
| ACP agent (`acp-agent`) | **No** — runs its own tools; permission requests routed to KingAgent | n/a | n/a | n/a | n/a | n/a | |

**Conclusion:** no provider path can deliver an image to a model today. Any "visual understanding" requirement (PDF page render, image understanding, OCR via vision, REA screenshots) needs a new, provider-aware **image content block** in tool results first. OCR without a vision model needs a separate engine (see §8).

---

## 6. Security and permission model (as implemented)

- **Modes:** Plan (read-only), Manual, Accept Edits, Auto. **Settings:** `readFiles`, `writeFiles`, `runCommands`, `git`, per-MCP-tool `allow/ask/deny` — the Ask/Allow/Deny model the gate prompt asks to preserve.
- **Risk levels already exist** (`low` / `medium` / `high`) and are recorded in each decision and the tool log. Gate 4O should map new tools onto these, not add a parallel scheme.
- **Always-ask cases:** secret files, CI/agent-instruction files, deletes/moves, high-risk commands (delete, git history, publish, network, install, dynamic code, system, secrets).
- **Prompt-injection stance:** system prompt states file/tool/web content is data, not instructions (`systemPrompt.ts:47`); delegated-agent briefs repeat it.
- **Secrets:** keys stay in the main process (DPAPI); approval dialogs and tool log mask secrets; child env scrubbed of credential variables.
- **Gaps relevant to Gate 4O:**
  1. MCP tools that write files (e.g. REA `extract_artifact`) bypass `pathGuard` and the `write` rule — only the MCP permission applies.
  2. No binary-file write path exists, so there is no backup/restore or working-copy model yet; the current "protection" for binaries is that they cannot be written at all.
  3. No resource limits for decompression (no native archive code exists yet).

---

## 7. File-format coverage today

| Format | Read | Visual preview | Edit | Notes |
|---|---|---|---|---|
| Text, code, Markdown, JSON, YAML, TOML, INI, XML, HTML, CSS, CSV/TSV, SQL, GDScript, … | Yes (as plain text) | Text viewer | Yes (exact-string edit) | No syntax awareness, no structural validation, no symbol extraction |
| UTF-16 / legacy code pages | Read with replacement chars | Text viewer | Refused (by design) | |
| PDF | No | No | No | binary refused |
| DOCX / XLSX / PPTX / ODT / ODS / ODP | No | No | No | binary refused |
| RTF | Raw markup only | Text viewer | As raw text | |
| PNG / JPG / WEBP / BMP / GIF / TIFF | No | No | No | |
| SVG | As XML text | Text viewer | As text | No render, no structural validation |
| ZIP / TAR / GZ | No (REA only) | No | n/a | |

---

## 8. Dependency inventory relevant to Gate 4O

Runtime dependencies today: `@anthropic-ai/sdk`, `@lydell/node-pty`, `@modelcontextprotocol/sdk`, `cross-spawn`, `diff`, `electron-updater`, `rea-agents`, `zod`.

No PDF, Office, image, OCR or archive library is a runtime dependency. `tar` and `js-yaml` are present in `node_modules` **only as transitive build-time dependencies of `electron-builder`** — they are not packaged with the app and must not be imported from app code without being declared.

Electron itself provides building blocks that need **no new dependency**: `nativeImage` (PNG/JPEG decode, resize, dimensions), Chromium's built-in PDF viewer (display only), `webContents.printToPDF`, and Node's `zlib` (gzip/deflate).

Each capability below needs a dependency decision **before** implementation (gate prompt §24). Candidates to evaluate — not yet chosen; licence and maintenance status to be re-confirmed at decision time:

| Capability | Candidate(s) | Why existing deps cannot do it |
|---|---|---|
| PDF text, metadata, page render | `pdfjs-dist` (Apache-2.0) | Nothing installed parses PDF |
| PDF edit (pages, annotations, forms, merge/split) | `pdf-lib` (MIT) | pdf.js does not write PDFs |
| ZIP read/write (also the container for DOCX/XLSX/PPTX/ODF) | `fflate` (MIT) or `yauzl`/`yazl` | Node `zlib` has no ZIP container support |
| TAR | `tar` (BlueOak-1.0.0) declared as a real dependency | currently build-time only |
| DOCX/XLSX/PPTX read & safe edit | XML-level edits over ZIP (no extra lib) vs `exceljs` (MIT) for XLSX | Formula-preserving edits argue for XML-level work |
| OCR | `tesseract.js` (Apache-2.0, WASM + language data, tens of MB) **or** vision-model OCR | Large installer impact; must be a decision |
| Image formats beyond PNG/JPEG (WEBP/TIFF/GIF/BMP), editing | `sharp` (Apache-2.0, native) vs canvas in a hidden window | `nativeImage` decodes PNG/JPEG only |
| YAML/TOML validation | `yaml` (ISC) / `smol-toml` (BSD-3) | not installed at runtime |
| Syntax-aware code structure | `web-tree-sitter` (MIT) + grammars | not installed |

---

## 9. Baseline test failures (pre-existing)

Full run on this machine before any Gate 4O change: **30 failed / 510 passed / 23 skipped** (second run: 33 failed / 507 passed). All failures are in multi-agent, MCP-reconnect, PTY and search-timeout tests that start real `git`/PowerShell processes; the first diagnosis points to fixed short waits in the tests (details and evidence in §12). **No Gate 4O implementation should start until these are fixed or confirmed as real bugs.**

---

## 10. Duplications, gaps and limitations

**Duplications to avoid**
- Archive inventory/extraction: REA already has it. A native `list_archive_contents` is still justified (workspace-guarded, policy-aware, plain output), but extraction should be one implementation with KingAgent's guards.
- Web page inspection and screenshots: REA has CDP tools; Gate 4O should add search/fetch only, and fix image result handling so REA screenshots become usable.
- Git log/commit/restore: reuse `git.ts`; do not write a second git layer.

**Missing capabilities** (gate prompt sections in brackets)
- Format detection and handler registry [B]; PDF [C]; Office [D]; images & vision [E]; structured-data validation and code structure [F]; native archive tools [G]; file management tools copy/move/rename/delete/compare [H, J]; binary viewers and working-copy/restore model [I]; git log/branch/stage/commit/show/restore tools [M]; web search/fetch [N]; image content blocks in providers and MCP results [E, O, R]; security, UI/UX, repo-analysis and file-analysis roles in `BUILTIN_ROLES` (the task kinds exist in `TIER_FOR_TASK`, the roles do not) [P].

**Architectural limitations**
- `ToolResult.content` is a `string` in every provider — vision requires changing this type across 5 provider implementations.
- `RESULT_LIMIT = 30 000` characters per tool result; document tools need page/range addressing, not bigger results.
- The built-in tool list is static (`READ_TOOLS`/`WRITE_TOOLS` arrays + one `switch`). Adding ~30 tools to that switch would not be maintainable. A small internal tool registry (spec + schema + operation kind + handler) is the prerequisite for Gates B–M.
- Non-Anthropic providers already receive 10 built-ins + up to 40 MCP tools; adding many native tools recreates the budget problem REA hit. New file tools should be few and parameterised (e.g. one `read_document` routed to format handlers) rather than the 30+ names listed in the gate prompt (which the prompt itself calls "logical", not mandatory).

**Provider-specific restrictions**
- No image input anywhere; FreeLLMAPI/OpenCode refuse tools for models whose catalogs say no tool support; Claude CLI and ACP never see KingAgent tools; OpenCode not validated with a real key.

---

## 11. Recommended order for Phase 2+ (needs approval)

1. **Classify / fix the 30 baseline failures.**
2. **Internal tool registry refactor** (no behaviour change; existing tests must stay green).
3. **File type detection + handler registry**, starting with formats that need **no new dependency**: text/code/structured data (JSON via `JSON.parse`, XML well-formedness), PNG/JPEG metadata via `nativeImage`, gzip via `zlib`.
4. **Dependency decision round** (one document, user approval): pdf.js, pdf-lib, a ZIP library, OCR strategy.
5. PDF read → Office read (ZIP + XML) → archive tools with traversal / decompression-bomb limits.
6. Image content blocks in tool results, provider by provider, with a capability flag and text fallback.
7. Edit paths with working copy + backup + validation; viewer integration.
8. Git and web tools; roles; docs; Windows/Electron validation.

Each step ends with typecheck, a full test run and a short completion note, per the gate rule.

---

## 12. Baseline failing tests

Two full runs on this machine (Windows 11, no Gate 4O changes): **30** and **33** failures — the count is not stable, which already points at timing. `tests/orchestrator.run.test.ts` run alone: **9 failed / 14 passed** (194 s), so this is not only cross-file load.

| File | Failing tests (run 2) | Observed cause |
|---|---|---|
| `orchestrator.run.test.ts` | 12 | `vi.waitFor` default 1 s expires before the agent's git worktree exists; 20 s test timeouts in the integration-check tests |
| `orchestrator.recovery.test.ts` | 11 | same `waitFor` pattern |
| `orchestrator.integration.test.ts` | 5 | 20 s test timeout |
| `orchestrator.manager.test.ts` | 2 | 20 s test timeout (real check command in a trial worktree) |
| `stability.test.ts` | 2 | MCP removed-server test 20 s timeout; PowerShell PTY test 32 s |
| `review.test.ts` | 1 | search-time-limit test, 60 s timeout |

The `EPERM … ka-orc-*/ka-rec-*` errors are **secondary**: `afterEach` deletes the temp repository while a git process started by the timed-out test still holds it.

Measured: one trivial `git rev-parse` takes **≈0.22 s** here (5 calls = 1.11 s); creating a worktree needs several git calls plus a checkout, so it cannot fit in 1 s. `docs/KNOWN_LIMITATIONS.md` already records slow git under antivirus on Windows.

**Classification:** environmental timing in the tests (fixed short waits vs slow process start on Windows). **Not yet proven** to be test-only: the orchestrator code paths were not traced under these timings, so a real slowness or ordering bug is not excluded. Proposed fix (needs approval, test-only): give `vi.waitFor` in the orchestrator tests an explicit timeout (e.g. 15 s), raise `testTimeout` for the git-heavy files, and make the temp-dir cleanup retry (`fs.rmSync(..., { maxRetries: 5, retryDelay: 200 })`). Then re-run and investigate whatever still fails.

### 12.1 Outcome (step 1, test-only changes)

Diagnosis refined after experiments; the "timing only" classification above was **partly wrong**:

| Cause | Evidence | Fix (tests only) |
|---|---|---|
| `vi.waitFor` default 1 s too short for worktree creation | assertion passed once the wait was longer | explicit `{ timeout: 60_000 }` on every `vi.waitFor` in `orchestrator.run` / `orchestrator.recovery` |
| **Test race:** `wait_agents` on the main agent returns when the primaries finish, while a subagent may still be committing in its worktree; `afterEach` then deletes the folder → `EPERM` | passed once the test also waited for the subagents | `await t.wait(ph)` in "enforces the hierarchy limits" |
| **Test race:** after `integrate_agent` the orchestrator removes the agent worktree in the background (`orchestrator.ts`, `afterIntegration`, fire-and-forget by design) | passed once the test waited for the removal | `worktreesRemoved()` helper |
| Real git merges exceed the 20 s suite timeout (slowest measured 34 s) | all 20 integration/manager tests passed with a longer limit | `vi.setConfig({ testTimeout: 90_000 })` in the 5 git-heavy orchestrator files |
| "never runs two agents that own the same file" asserted a peak of 2 concurrent agents with a 30 ms hold — depends on git speed | — | rewritten: a and c wait for each other (with deadline); asserts a+b never overlap and a+c do |

No product code was changed for these. Observation for later (not a bug fix): the main agent's `wait_agents` does not wait for grandchildren; the worktree removal after integration is not awaited on dispose.

**Result after steps 1–3** (full run, Windows 11, this machine): **564 passed, 1 failed, 23 skipped (588)**. The remaining failure is a load-dependent timeout in `stability.test.ts` (a different test in each run: PTY, MCP reconnect, command runner); the file passes alone, 33/33. Not changed: those tests start real PowerShell/MCP processes and already carry 20–40 s limits.

## 13. Progress log

| Step | Status | Evidence |
|---|---|---|
| 1. Baseline failures | Done (1 load flake left, documented) | §12.1 |
| 2. Tool registry refactor | Done, no behaviour change | `toolRegistry.ts`, `builtins/workspaceTools.ts`; `tests/toolRegistry.test.ts` pins spec order, plan specs, role lists, gating |
| 3. Detection + handler registry + `inspect_file` | Done, no new dependency | `src/main/files/*`, `builtins/fileTools.ts`; `tests/fileIntelligence.test.ts` (16 tests); docs `FILE_INTELLIGENCE.md`, `FILE_FORMAT_SUPPORT_MATRIX.md` |
| 4. Dependency decision | **Waiting for approval** | `GATE4O_DEPENDENCY_DECISION.md` |
| typecheck / lint / build | Pass / pass (changed files) / pass | — |

### 13.1 Step 4 — document reading (dependencies approved 2026-12-09: `fflate` 0.8.4, `pdfjs-dist` 6.5.438)

New: `src/main/files/{xml,zip,document,office,pdf}.ts`; tools `read_document`, `list_archive` (read access, same gate as `read_file`, credential files ask). Document text is fenced and labelled as data. XML reader refuses DTD internal subsets (no entity expansion), is iterative (no stack overflow). ZIP entries are inflated only within declared size limits (64 MB entry / 256 MB total); files over 100 MB are refused.
Verified: typecheck, lint (changed files), build; `documentReaders`, `fileIntelligence`, `toolRegistry` tests 45/45. **Not verified:** a packaged installer (pdf.js loads from `node_modules` via dynamic import; `@napi-rs/canvas`, an optional pdf.js dependency of ~38 MB, is installed but unused — whether to exclude it from the package is open); real-world Office/PDF files beyond the synthetic fixtures; encrypted PDFs (no fixture).

### 13.2 Real-file check and CodeQL (2026-12-09)

`read_document` on four real PDFs from this machine (Plan mode, through the permission gate): three German Word/“Print to PDF” exports read correctly with metadata (0.3–2.3 s each; some words split by spacing in the PDF itself, e.g. "Ho meschooling"). **One Arabic WeasyPrint PDF: metadata and the Arabic outline are correct, but the page text comes out in visual (reversed) order mixed with unmapped glyphs.** Arabic/RTL PDF text is therefore *not* reliable yet; fixing it needs bidi reordering and detection of fonts without a Unicode map — open item before Arabic documents can be claimed as supported.
CodeQL on PR #29 found two issues, both fixed: a stat-then-read race in `loadForRead` (now one file handle, read bounded to the limit) and Markdown table cells escaping `|` but not `\` (backslashes now escaped first; test added).

### 13.3 Arabic PDFs and packaging (2026-12-09)
- `pdfText.ts`: fragments joined by real gaps (fixes "Ho meschooling"); visually stored Arabic detected (words ending "لا" vs starting "ال") and reordered; unmapped glyph runs removed only on text with control characters. Each reports a warning. The real Arabic WeasyPrint PDF now reads e.g. "دليل تنفيذي شامل لتجهيز البيانات وتدريب النموذج". Residual: mixed Arabic/Latin lines and punctuation may sit in the wrong place; the producer's duplicated text layer stays.
- Packaging: `@napi-rs/canvas` excluded (`electron-builder.yml`). `npm run dist:dir` built; inside the packaged `KingAgent-Alking.exe` (Electron 45.6.1, ELECTRON_RUN_AS_NODE) the packaged pdf.js read the Arabic PDF (4 pages) and fflate loaded, without `@napi-rs`. The full app UI was not driven.
