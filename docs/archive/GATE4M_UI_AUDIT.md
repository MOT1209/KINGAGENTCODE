# Gate 4M — Gate A: UI/UX audit

Date: 2026-12-09 · Branch: `feat/gate-4m-ui` · Base: `main` at `9af7cbb` (multi-agent mode, #22)

This audit comes before any change, as Gate 4M requires. It builds on Gate 4L (`docs/archive/GATE4L_UI_AUDIT.md` and `GATE4L_FINAL_REPORT.md`) and Gate 4K (`docs/archive/GATE4K_FINAL_REPORT.md`). Most of what Gate 4M lists as targets (tokens, resizable and collapsible panels, persisted layout, markdown and code copy, tool cards, German UI, focus traps) was **already delivered by Gate 4L**. This audit records what is still missing or what later work broke. It does not plan a redesign.

Method: every renderer file was read or searched; the numbers below come from `grep` and `awk` over `apps/kingagent/src/renderer/src`. No screenshots were taken in this gate (see §9).

## 1. What exists now (verified in code)

| Area | State on `main` | Source |
| --- | --- | --- |
| Shell | Activity bar, left side panel (explorer, sessions, git, REA, MCP, logs), tabs, right activity panel, bottom terminal, status bar. Panels can be resized and collapsed; layout is saved in `localStorage` (`kingagent.layout.v1`). Below 1100px the right panel becomes an overlay, below 860px the side panel does too. | `App.tsx`, `layout.tsx` |
| Design system | One stylesheet with tokens for colour (dark and light), spacing, radius, type, z-layers, motion and control sizes, plus utilities. | `styles.css`, `docs/DESIGN_SYSTEM.md` |
| Session modes | Manual, Accept Edits, Auto and Plan. All four are **enforced in the main process** through `decide()` (Gate 4K). The mode menu is in the composer, Shift+Tab cycles the mode, and the plan banner offers approve/reject. | `modeSelector.tsx`, `chat.tsx`, `main/agent/permissionPolicy.ts` |
| Chat | Markdown (no raw HTML), code blocks with copy, tool cards with separate input/output and collapsed long output, empty hero state, streaming from real provider deltas. | `chat.tsx`, `markdown.ts` |
| Multi-agent | Separate **Agents tab**: hierarchy tree, agent cards, timeline, detail pane (diff and transcript), Pause/Resume/Cancel/Cancel all/Retry/Report controls, live refresh on `agents:changed` (throttled to 250 ms). Progress is the real ratio of completed to non-cancelled tasks in the task graph. | `agents.tsx`, `main/orchestrator/taskGraph.ts:293` |
| Providers | List, editor, connection test, model discovery, catalog picker with search, filters and data-driven pricing badges. | `providers.tsx`, `catalogPicker.tsx`, `modelSelector.tsx` |
| Settings | Dialog with search and seven tabs: General, Providers, Agent, Agents, Permissions, MCP, About. | `settings.tsx` |
| Terminal | Real xterm and PTY, themed from tokens, running/exited chip, resizable. | `terminal.tsx` |
| i18n | English, Arabic (RTL) and German; `html[dir]` follows the UI language. | `shared/i18n/*` |

## 2. Findings

Severity: **High** means it blocks a user or breaks a stated requirement. **Medium** means it is clearly wrong but has a workaround. **Low** means it is cosmetic or a consistency issue.

### 2.1 Accessibility

| # | Sev. | Finding | Where |
| --- | --- | --- | --- |
| A1 | **High** | **Eleven interactive rows are plain `div`s with `onClick` and no `tabIndex`, role or key handler.** None of them can be reached with the keyboard. They include the editor **tabs**, the **session list**, **search results**, **changed files** (in the git panel and in the activity panel), **MCP server rows**, **model rows** in the model selector, and **detected local providers**. Of the 11, 0 have keyboard support. The explorer tree, by contrast, is done correctly. | `App.tsx:752`, `panels.tsx:152, 205, 325, 434`, `chat.tsx:539`, `mcp.tsx:73`, `modelSelector.tsx:33, 167`, `providers.tsx:400` |
| A2 | Medium | The tab strip has no `role="tablist"` / `role="tab"` / `aria-selected`, so screen readers do not announce which tab is active. | `App.tsx:750` |
| A3 | Medium | *Refined in Gate I:* a scan of every `<button>` found none without a visible text or `title`. The real gaps were in `mcp.tsx`: the filter field had only a placeholder, and every tool checkbox and permission menu had the same generic name without the tool's name. `updates.tsx` had no gap. | `mcp.tsx` |
| A4 | Low | The scrims (`.scrim`) close overlays on click only; Escape handling has to be checked for the side and right overlays. | `App.tsx:736, 849` |

### 2.2 Layout and responsive behaviour

| # | Sev. | Finding |
| --- | --- | --- |
| L1 | Medium | *Note from Gate J:* the main window's minimum size is **1040×640** (`main/index.ts:73`), so CSS widths below 1040px occur only with View → Zoom in. Gate 4L validated 800–1920px. **760×600 was never measured**, although Gate 4M names it and `styles.css` has two `max-width: 760px` blocks (lines 796, 2096). Whether the earlier 760px overflow still exists is **unknown** until it is measured (Gate J). |
| L2 | Medium | There are **twelve media-query breakpoints** (1100, 1024 ×2, 900, 860 ×2, 820, 760 ×2, 720, plus height 640). Several are close to each other and were added per component, so compact layouts switch at slightly different widths. They should become 3–4 shared breakpoints. |
| L3 | Medium | **The right activity panel shows nothing about delegated agents.** Its sections are session, changed files, tool timeline and MCP servers. Multi-agent state lives only in the Agents tab, so while chatting the user cannot see that agents are running, waiting for approval or failed. Gate 4M Phase C/E asks for this in the right panel. |

### 2.3 Design-system consistency

| # | Sev. | Finding |
| --- | --- | --- |
| D1 | Low | **38 raw `font-size` values** in px or em (for example 9px, 11px, 11.5px, 12.5px, 34px) bypass the `--fs-*` scale. Some are deliberate (the brand mark at 34/28px); most should map to tokens. |
| D2 | Low | **35 raw `border-radius` values** bypass `--r-*`. |
| D3 | — | **7 physical direction properties.** *Checked in Gate B: all are correct.* Six are inside the code view and diff, which are forced LTR (`styles.css`, `direction: ltr` rule), and one is an explicit `html[dir="rtl"]` rule. |
| D4 | Low | **37 inline `style={{…}}` uses.** The guideline allows only runtime values. The largest groups are `mcp.tsx` (9), `mcpSettings.tsx` (7) and `updates.tsx` (6). These files were not part of Gate 4L. |
| D5 | — | *Corrected in Gate B:* the multi-agent styles (`.ag-*`) already use the `--fs-*` and `--sp-*` tokens. The original finding was overstated. |
| D6 | — | *Corrected in Gate B:* the `rgba(255,255,255,0.12)` is an inner edge on the coloured integration tiles (white text on brand colour) and is correct in both themes. |

### 2.4 Multi-agent dashboard (Phase E)

| # | Sev. | Finding |
| --- | --- | --- |
| M1 | Medium | Not visible outside its own tab (see L3). There is no badge on the activity-bar button when agents are running or waiting for approval. |
| M2 | Low | **Terminology.** Gate 4M says "at most four sub-agents". The backend has **up to 4 primary agents** (`HARD_MAX_PRIMARY`), each with up to 2 subagents (`HARD_MAX_SUBAGENTS_PER_PRIMARY`), and 13 agents in total. The UI must keep the backend's real levels (main, primary, sub) and limits, not a simplified "four sub-agents". |
| M3 | — | No fabricated data was found. Status, progress, model and tokens come from `Orchestrator.dashboard()`. Any redesign must keep it that way. |

### 2.5 Settings (Phase H)

| # | Sev. | Finding |
| --- | --- | --- |
| S1 | Medium | There are seven tabs today. **"Agent" (the single session agent) and "Agents" (multi-agent) sit next to each other**, which is confusing. |
| S2 | — | Gate 4M lists 13 groups. **Skills, Terminal, Keyboard Shortcuts and Advanced have no settings in the backend** (`shared/types.ts`); Appearance and Language are fields inside General. Empty groups must not be created just to match the list. A read-only Keyboard Shortcuts reference **can** be built from the shortcuts that already exist. |

### 2.6 Performance

| # | Sev. | Finding |
| --- | --- | --- |
| P1 | Low | `App.tsx` (869 lines) holds the shell state and passes about 20 props to `ChatPanel`. Every status event re-renders the shell. This has to be measured before any change (React Profiler), not guessed. |
| P2 | — | The dashboard refresh is throttled (250 ms) and the terminal is lazy-loaded. No issue found. |

### 2.7 Things that are already fine (do not redo)

The explorer tree's ARIA and keyboard handling, the four-mode enforcement, the plan review banner, the token-driven terminal theme, layout persistence, the German dictionary, the reduced-motion support, and data-driven pricing badges.

## 3. Proposed scope for the next gates (for approval)

Ordered by value to the user. Each line names the findings it fixes.

1. **Gate B, design system:** map raw font sizes and radii to tokens (D1, D2); fix the light-theme rgba (D6); fold the `.ag-*` styles into the shared scale (D5); reduce the breakpoints to a shared set (L2). No visual redesign.
2. **Gates C and E, agent visibility:** an "Agents" section in the right activity panel, shown only while a run exists, with the live count, agents waiting for approval and failed agents, and a link to the Agents tab; a badge on the activity-bar button (L3, M1).
3. **Gate I, keyboard access:** turn the 11 clickable `div`s into buttons or proper `role` + `tabIndex` + key handling; tab strip ARIA; labels in `mcp.tsx` and `updates.tsx` (A1–A3).
4. **Gate G, settings:** clarify Agent vs Agents (S1); add a read-only Keyboard Shortcuts page built from the real shortcuts (S2). No empty groups.
5. **Gate J, validation:** measure 760–1920px including 760×600 (L1), in dark and light, RTL and LTR.

## 4. Validation method for later gates

Playwright is **not installed** in the repository, and Gate 4M forbids unnecessary dependencies. Two options:

- **Real Electron (preferred):** a dev-only script that starts the built app and uses Electron's own `BrowserWindow.capturePage()` at each size. It needs no new dependency and gives real Windows rendering.
- **Browser with a stubbed bridge** (the Gate 4L method), only if Electron capture is not practical. Reports must say which method produced each result.

## 5. Baseline

- Windows CI on `main` (`9af7cbb`) and on PR #23: typecheck, tests and build passed.
- A local full test run is not a reliable baseline right now: the machine's CPU was at 100% from other processes and timing-sensitive tests hit their limits. Gate K will use CI as the reference and record actual counts.
