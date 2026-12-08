# Gate 4L — UI/UX Audit

Baseline: `main` at `49d6b90` (KingAgent 0.3.2). This audit was done before any Gate 4L change.
Its evidence comes from reading the renderer sources and from Playwright screenshots of the built renderer (`out/renderer`).
The screenshots ran against a stubbed `window.king` bridge that carries real-shaped data: a transcript with tool calls, four providers, git changes, MCP servers and logs.
The live Electron app, real providers and the real PTY cannot run in this container.

Baseline tests: `vitest run` gives **346 passed, 26 skipped (372)** in 16 + 4 skipped files. `tsc --noEmit` is clean.

## 1. Screens and components

| Area | File | Lines | Notes |
|---|---|---|---|
| Shell, top bar, status bar, welcome, routing of dialogs | `renderer/src/App.tsx` | 601 | ~20 `useState`; single toast state |
| Chat transcript, tool cards, composer, activity panel | `renderer/src/chat.tsx` | 363 | |
| Code view, diff view, terminal, Markdown renderer | `renderer/src/views.tsx` | 282 | hand-written Markdown |
| Explorer, sessions, git, logs | `renderer/src/panels.tsx` | 414 | |
| Settings dialog (6 searchable sections) | `renderer/src/settings.tsx` | 407 | |
| Provider list + editor + tests | `renderer/src/providers.tsx` | 860 | 53 inline `style={{}}` |
| Catalog picker | `renderer/src/catalogPicker.tsx` | 359 | 27 inline styles |
| Model selector (discovery) | `renderer/src/modelSelector.tsx` | 237 | 25 inline styles |
| MCP panel | `renderer/src/mcp.tsx` | 188 | |
| Approval / About dialogs | `renderer/src/dialogs.tsx` | 180 | |
| Updates | `renderer/src/updates.tsx` | 133 | |
| Brand + icon set (SVG paths) | `renderer/src/brand.tsx` | 126 | |
| REA panel | `rea/renderer/ReaPanel.tsx` | 204 | must be preserved |
| Styles | `renderer/src/styles.css` | 1217 | the only stylesheet |

## 2. Layout

- `.body` is a fixed CSS grid, `50px | var(--side-w,290px) | 1fr | var(--right-w,320px)`. Nothing ever sets `--side-w` or `--right-w`. Panels cannot be resized and nothing persists.
- The side panel collapses by clicking the active activity-bar item (`side === null`). The right "Agent activity" panel is **always visible** and cannot be collapsed.
- The terminal is a fixed 260 px band under the chat column, toggled from the top bar and by the menu (`CmdOrCtrl+\``).
- The top bar holds the logo, the wordmark, "by Alking.ai", a project chip (name + branch + switch), a **native `<select>` of providers** that stretches to fill the bar, and then the terminal, theme, settings and about buttons.

## 3. Theme and design tokens

- Colour tokens exist in dark and light: `--bg`, `--panel`, `--panel-2/3`, `--border(-strong)`, `--text`, `--muted`, `--faint`, `--gold*`, `--info/ok/warn/err`, `--add-bg/--del-bg`, `--shadow`.
- **There are no spacing, radius, type-scale, z-index or motion tokens.** Sizes are literal pixel values throughout.
- The terminal background `#07090e` and the xterm theme are hard-coded. **In the light theme the terminal is a black slab** (screenshot `11-terminal-en-light`).
- Inline styles bypass the stylesheet in many places: 53 in providers, 27 in catalog, 25 in model selector, 20 in panels, 13 in REA.
- There is only one `@keyframes` (pulse). There is no `prefers-reduced-motion` handling.

## 4. Responsive behaviour

- **The stylesheet has no `@media` rules.**
- **At 800×600 the document is 1244 px wide.** The top-bar select and icon buttons, the composer textarea, Send/Stop and the "Approve plan & build" button are pushed off-screen.
- In RTL at 800×600 the overflow is on the left. The explorer and activity bar are not visible at all.
- The welcome and Settings screens also overflow by about 23 px, caused by a top-bar icon button.
- Opening the terminal at 800×600 pushes the activity bar off-screen.
- The Settings dialog has a fixed two-column layout. At 1440×900 the providers pane scrolls inside a dialog that has free space.

## 5. Chat and composer

- **Markdown** (`views.tsx`):
  - Code fences drop the language and have no copy button.
  - Lists are one level only; nested items are flattened.
  - GFM tables render as raw `| a | b |` text, and `---` renders as text.
  - No raw HTML is rendered, which is correct and stays.
- **Tool cards:** each is a `<details>` that dumps input and output in one `<pre>`. There is no separation and no "show more" for long output.
- **Transcript:** items are keyed by array index.
- **Stop reason:** `done.reason` is received but never shown, so a cancelled or errored turn ends silently.
- **Composer:**
  - Enter sends, with no IME `isComposing` guard, so Arabic and CJK input methods can send by accident.
  - The textarea has a fixed height and does not auto-grow.
  - Model and provider selection is not near the composer. It lives only in the top-bar `<select>`.
- **Modes:** Plan / Build is a segmented toggle, and a hint line explains the active mode.

## 6. Accessibility

- 15 `aria-*` attributes across the renderer. Icon buttons mostly rely on `title` (64 occurrences), and some lack an accessible name.
- Dialogs (Settings, Approval, About) have `role="dialog"` but **no focus trap**, and focus is not restored on close. The approval dialog focuses the container, not the primary action.
- `:focus-visible` exists (gold outline). Status changes and toasts are not announced (`aria-live` is missing).
- Contrast: `--faint` on `--panel` is low in the dark theme for small text, such as stat labels and timestamps.

## 7. Inconsistencies

- There are three ways to style a list row: `.tree-row`, inline-styled provider rows, and catalog rows.
- Badges mix `.chip` variants with inline coloured spans.
- Section headers in the side panels use letter-spaced caps, while dialogs use `h2`/`h3`.
- Buttons use `.btn`, `.btn sm`, bare `<button>` in segmented controls, and links styled as buttons.

## 8. Performance notes

- The transcript renders every item on each delta. That is acceptable at current sizes, and index keys make reorders costlier.
- Catalog and model lists are capped at 300 rows, which is already a guard.
- The xterm instance is created when the terminal opens and disposed when it closes. That is correct.

## 9. Existing keyboard shortcuts

- The Electron menu defines `CmdOrCtrl+O` (open folder), `CmdOrCtrl+N` (new session), `CmdOrCtrl+,` (settings) and `CmdOrCtrl+\`` (toggle terminal), all in `main/index.ts`.
- The renderer handles only Esc in Settings.
- `Ctrl+J` and `Ctrl+B` are free. The renderer must not re-handle the menu accelerators, or they would fire twice.

## 10. Feature inventory

| Feature | Status | Notes |
|---|---|---|
| Plan / Build session modes | EXISTING | `SessionMode = plan \| build` |
| Per-category permissions ask/allow/deny | EXISTING | enforced in `main/agent/manager.ts`; UI only edits settings |
| Claude CLI permission mode | EXISTING | provider-level `cliPermissionMode` |
| Plan approval banner | EXISTING | |
| Tool approval dialog | EXISTING | IMPROVEMENT NEEDED: focus handling |
| Activity panel (status, stats, changed files, timeline, MCP) | EXISTING | IMPROVEMENT NEEDED: collapsible |
| Explorer / sessions / git / REA / MCP / logs panels | EXISTING | IMPROVEMENT NEEDED: visual polish |
| Terminal (xterm + PTY) | EXISTING | IMPROVEMENT NEEDED: theming, resizable height |
| Diff view | EXISTING | |
| Settings (search, 6 sections, live preview) | EXISTING | IMPROVEMENT NEEDED: responsive |
| Provider editor, tests, catalog, model discovery | EXISTING | IMPROVEMENT NEEDED: inline styles, grouping |
| Arabic UI + RTL | EXISTING | |
| German UI | MISSING | to add (user decision) |
| Model picker near the composer | MISSING | reuse the existing provider data and `activeProviderId` |
| Resizable / persistent panels | MISSING | |
| Responsive layout | MISSING | |
| Code-block copy + language label | MISSING | no new library (user decision) |
| Markdown tables, hr, nested lists | MISSING | |
| Visible stop reason | MISSING | |
| Keyboard shortcuts in renderer (Ctrl+J, Ctrl+B, Ctrl+Enter, Esc) | MISSING | |
| Focus trap, aria-live | MISSING | |
| Syntax highlighting | DO NOT IMPLEMENT | would need a new dependency |
| "Auto" / "Accept Edits" session modes | DO NOT IMPLEMENT | they do not exist in the agent; adding a UI-only mode would be fake |
| UI-side permission enforcement | DO NOT IMPLEMENT | enforcement stays in main |
| Pricing not backed by provider/catalog data | DO NOT IMPLEMENT | |

## 11. Reusable parts

- `Icon` and the SVG path set (`brand.tsx`).
- `useT` / `tx` / `num` / `ago` and `sessionTitle` (`i18n.tsx`).
- The `.btn`, `.chip`, `.card`, `.notice`, `.segmented`, `.setting-row` and `.dialog*` classes.
- The settings search index (`haystack`).
- The existing toast state, and the `king.*` IPC surface in `api.ts`.

## 12. Baseline evidence

Screenshots were taken with the Gate 4L harness: 18 scenarios, at 1440×900 and 800×600, in en-dark, en-light and ar-dark.

The harness's model-picker scenario timed out on the baseline, as expected, because the control does not exist yet.
