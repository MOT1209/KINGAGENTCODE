# Gate 4M — UI/UX refinement, agent visibility and validation: final report

Date: 2026-12-09 · Branch: `feat/gate-4m-ui` · Base: `main` at `9af7cbb`

Nothing was released; the branch was pushed for review only after the user approved it. The version (0.3.3), `package.json` and the lockfile are unchanged. No dependency was added. REA, the providers, the permission engine and the orchestrator are unchanged.

## 1. Summary

Gate 4L had already delivered most of what Gate 4M lists: the tokens; resizable, collapsible and persisted panels; markdown with code copy; tool cards; the German UI; and focus traps. Gate 4K had delivered the four enforced session modes. So Gate 4M did **not** redesign the application. It fixed what the audit found missing, and it added the one feature that was really absent: multi-agent activity visible outside the Agents tab.

| Gate | Commit | Result |
| --- | --- | --- |
| A, audit | `89d00c3` | `docs/archive/GATE4M_UI_AUDIT.md`; findings later refined where the evidence disagreed with the first count |
| B, design system | `f066f71` | 64 raw font sizes and radii mapped to tokens (`--r-xs` added); static inline type and colour styles replaced by classes |
| C/E, agent visibility | `0f66406` | Live agent summary in the right activity panel; activity-bar badge with the live count, in the warning colour while an agent waits for approval |
| I, accessibility | `c8b7569` | Keyboard access for 10 list rows and the tabs; `tablist`/`tab` semantics; named MCP controls; Escape closes compact overlays |
| G, settings | `08f2b2b` | "Agent"/"Agents" renamed "Sessions"/"Multi-agent"; read-only Keyboard shortcuts page built from the shortcuts that exist |
| J/K/L | this commit | Real Electron validation (72 screenshots), git badge fix, docs |

## 2. Existing features preserved

Sessions, settings, provider configurations (the settings schema did not change), the four modes and their main-process enforcement, the plan review, approvals, the orchestrator and its dashboard, the terminal, the explorer, git, the MCP servers and REA. Tab ids such as `agent` and `agents` were kept, so saved preferences still match; only the labels changed.

## 3. Changes by area

**Design system** (`styles.css`, `docs/DESIGN_SYSTEM.md`)
- Every `font-size` and `border-radius` now uses a token. The exceptions are the brand wordmark, relative markdown heading sizes and circles. In-between values were rounded to the nearer step (11.5 → 12, 10.5 → 11, 9 → 10; a 10 px radius → 12), which is a deliberate, small visual change.
- New utilities: `.fs-code`, `.ok-text`, `.warn-text`, `.clickable`, `.mb-16`.
- 14 static inline styles were removed. About 25 inline styles remain: runtime values (tree depth, panel heights, progress width) and some one-off spacing in `mcp.tsx`, `mcpSettings.tsx`, `panels.tsx` and `updates.tsx` (see §8).

**Multi-agent visibility** (`agents.tsx`, `App.tsx`, `chat.tsx`)
- `useAgentRun(sessionId)` reads `king.agents.dashboard` and refreshes on `agents:changed`, at most every 250 ms.
- `AgentsActivity` appears in the activity panel only while helper agents exist. It shows each agent's name, model ("Not assigned yet" until the router chose one) and status, the real task progress, the paused state and a button to open the dashboard.
- The activity-bar badge shows the live count, or the number of waiting agents in the warning colour; its accessible name states both numbers.
- Everything shown comes from the orchestrator. Nothing is estimated or simulated. Levels and limits are the backend's own: up to 4 primary agents, each with up to 2 subagents (see audit M2).

**Accessibility**
- `pressable()` (`layout.tsx`) gives rows `role="button"`, `tabIndex`, Enter and Space. Keys that bubble up from an inner control (a tab's close button) are ignored.
- Rows covered: editor tabs, the session list, search results, changed files in the git panel and in the activity panel, MCP server rows, MCP log entries, model rows (two lists) and detected local providers.
- The tab strip has `role="tablist"`, each tab has `role="tab"` and `aria-selected`.
- MCP: the filter field has a name, and each tool's checkbox and permission menu includes the tool's name.
- Escape closes the side and activity overlays in compact layouts. Popovers keep handling Escape first, and nothing happens while a dialog or approval is open.

**Settings**
- The tab labels are now "Sessions" and "Multi-agent" in English, with Arabic and German equivalents.
- A new Keyboard shortcuts page lists the real shortcuts (menu accelerators, window shortcuts, Shift+Tab, composer keys, panel dividers) and shows ⌘ on macOS.
- Skills, Terminal and Advanced groups were **not** added: the backend has no settings for them, and empty pages would misrepresent the product.

**Found during visual validation and fixed**
- With more than 99 changed files, the git badge covered its icon. It now shows "99+" (left-to-right in RTL too), and the exact count is in its name and tooltip.

## 4. Responsive validation (real Electron)

**Method.** `apps/kingagent/scripts/ui-capture.cjs` (dev-only, not part of the build) starts the **built app in a real Electron window on Windows 11**, not a browser with a stubbed bridge. It uses a throw-away profile (`KINGAGENT_USER_DATA`), opens a real project from the welcome screen, and for each size and scenario captures the window and measures the DOM. It checks for horizontal page scroll, controls outside the window that are not in a scroll container, clipped dialogs, and console errors.

**Window minimum.** The main window cannot be smaller than **1040×640** (`main/index.ts:73`). Smaller CSS viewports happen only with View → Zoom in, so they were produced the same way: a zoom factor on a window of at least 1040×640 (for example, 760×600 is 1040×821 at 136.8 %).

**Matrix.** 6 sizes (760×600, 800×600, 1024×768, 1280×720, 1440×900, 1920×1080) × 3 scenarios (workspace, Agents tab, Settings) × 4 variants (English dark, English light, Arabic RTL dark, German dark) = **72 screenshots**.

**Result.** 0 layout issues and 0 console errors in all 72 shots. Representative shots were also inspected by eye: 760 px workspace and settings, the Agents tab, the 1440 px workspace with the activity panel, Arabic RTL at 1440 px, and the light-theme settings at 1024 px. The eye check found the git badge defect, which the DOM measurement could not detect.

**Limits of the method.**
- Because Electron is started through a script, `app.getVersion()` returns Electron's version, so the status bar showed "45.6.1". The packaged app shows its own version; this is an artifact of the capture, not a product bug.
- In one early run, one shot was taken before the window finished resizing (1260×709 instead of 1280×720).
- The profile had no API key, so no live agent run took place. The agent summary was therefore validated by type checks and by its data source, not by a screenshot of running agents. A real run needs a configured provider.
- The screenshots are kept outside the repository.

## 5. Tests

| Command (in `apps/kingagent`) | Result |
| --- | --- |
| `npm run typecheck` | clean after every gate |
| `npx eslint src/renderer src/shared` | clean |
| `npx vitest run tests/i18n.test.ts tests/styles.test.ts tests/renderer.ui.test.ts` | 36 passed (after each gate) |
| `npm run build` | OK |
| `npx vitest run` (full) | see §5.1 |

### 5.1 Full suite

Not completed locally: on this machine (CPU at 100 %) the full run had not finished after more than 10 minutes and was stopped. No result is claimed here. The reference is the Windows CI run of the pull request for this branch.

**Windows CI:** runs on the pull request for this branch (pushed with the user's approval).

## 6. Accessibility findings

Fixed: A1 (keyboard access), A2 (tab semantics), A3 (MCP control names) and A4 (Escape on overlays). The existing contrast work from Gate 4L was kept. The new warning badge pairs `--warn` with `--gold-ink`, which gives dark text on light amber in the dark theme and the reverse in the light theme. No screen-reader session (NVDA/Narrator) was run.

## 7. Performance

No measurement tool was added. The new summary adds one throttled IPC call per change (the same call the dashboard makes) and renders only while helper agents exist. When the Agents tab is open, the dashboard and the summary each fetch; merging them into one store is possible later. No React Profiler comparison was made (§8).

## 8. Known limitations and remaining work

- The breakpoints were not consolidated (audit L2). It is a visual change and was left for a gate with before/after screenshots.
- About 25 inline styles remain (§3).
- No React Profiler measurement; no screen-reader session; the German text still has no native-speaker review.
- Settings groups Skills, Terminal and Advanced do not exist because the backend has no such settings.
