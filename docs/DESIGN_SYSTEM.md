# KingAgent design system

All visual decisions live in one stylesheet, `apps/kingagent/src/renderer/src/styles.css`. Gate 4L extends the tokens and classes that already existed; it adds no second system and no CSS framework.

## Principles

- **Dark first, gold accent.** Dark is the primary theme and light is fully supported. Gold (`--accent`) marks the active, primary and focused elements, and nothing else.
- **Content over chrome.** Panels use quiet surfaces and hairline borders. Emphasis comes from type weight and the accent, not from boxes.
- **Logical properties.** Use `margin-inline-*`, `padding-inline-*` and `inset-inline-*` so Arabic RTL works without overrides. Code, paths, commands and the terminal always run left to right.
- **No inline styles for static values.** Use a token or a utility class. Inline `style` is kept only for values computed at runtime, such as tree depth indentation and dynamic heights.

## Tokens

### Colour (per theme: `[data-theme="dark"]`, `[data-theme="light"]`)

| Palette token | Semantic alias | Use |
|---|---|---|
| `--bg` | `--surface-0` | app background, code backgrounds |
| `--panel` | `--surface-1` | panels, bars, dialogs |
| `--panel-2` | `--surface-2` | inputs, raised controls |
| `--panel-3` | `--surface-3` | hover, user bubble |
| `--border`, `--border-strong` | | hairlines, control borders |
| `--text` | `--text-1` | primary text |
| `--muted` | `--text-2` | secondary text |
| `--faint` | `--text-3` | tertiary text, never for essential info at small sizes |
| `--gold`, `--gold-2`, `--gold-ink`, `--gold-soft` | `--accent`, `--accent-ink`, `--accent-soft` | brand accent |
| `--info`, `--ok`, `--warn`, `--err` | | status |
| `--add-bg`, `--del-bg` | | diff rows |
| `--shadow`, `--shadow-sm`, `--overlay-bg` | | elevation, modal scrim |
| `--term-bg`, `--term-fg`, `--term-cursor`, `--term-selection` | | xterm theme (read at runtime by `terminalTheme()`) |
| | `--focus-ring` | box-shadow ring for focused inputs |

### Scale (shared by both themes, on `:root`)

- Spacing, on a 4 px grid: `--sp-1` 4, `--sp-2` 8, `--sp-3` 12, `--sp-4` 16, `--sp-5` 20, `--sp-6` 24, `--sp-8` 32.
- Radius: `--r-xs` 4, `--r-sm` 6, `--r-md` 8, `--r-lg` 12, `--r-xl` 16, `--r-pill`. Use `50%` only for circles.
- Type:
  - Font families: `--font-ui`, `--font-ar` (Arabic stack, applied when `lang="ar"`) and `--font-mono`.
  - Sizes: `--fs-2xs` 10, `--fs-xs` 11, `--fs-sm` 12, `--fs-code` 12.5, `--fs-base` 13, `--fs-md` 14, `--fs-lg` 16, `--fs-xl` 20.
  - Line heights: `--lh-tight` 1.3, `--lh-base` 1.5, `--lh-relaxed` 1.6 (Arabic body).
- Layers: `--z-sticky`, `--z-resizer`, `--z-popover`, `--z-overlay`, `--z-toast`.
- Motion: `--dur-fast` 0.12 s, `--dur-med` 0.2 s, `--ease`. `prefers-reduced-motion: reduce` cancels animations and transitions globally.
- Control sizes: `--control-h` 30, `--control-h-sm` 24, `--icon-btn` 28.

## Components (classes)

| Class | Variants | Notes |
|---|---|---|
| `.btn` | `.primary`, `.ghost`, `.danger`, `.sm`, `.block` | one primary action per area |
| `.icon-btn` | `.active`, `:disabled` | always give `aria-label` or `title` |
| inputs, `select`, `textarea` | | shared look, accent focus ring |
| `.segmented` | `button.active` | switches (theme, font scale) |
| `.chip` | `.ok`, `.warn`, `.err`, `.gold` | pill status / label |
| `.badge-ok/-warn/-err/-info/-muted` | | compact square badges (pricing, kinds, git status) |
| `.dot` | `.ok`, `.err`, `.busy` | status dot; `.busy` pulses |
| `.spinner` | | inline running indicator, uses `currentColor` |
| `.skeleton` | | loading placeholder |
| `.card`, `.notice` | notice: `.info`, `.ok`, `.warn`, `.error` | |
| `.kbd` | | keyboard shortcut hint |
| `.panel-head`, `.panel-head-sub`, `.section`, `.section-label` | | panel chrome |
| `.dialog*`, `.overlay`, `.toast` | | modal and toast surfaces |
| `.empty` | | empty states |
| `.composer-box`, `.composer-field`, `.composer-bar`, `.composer-foot` | `.composer-drop` while dragging | message box: rounded field with the square send/stop button; the bar below holds the `+` menu, `.model-picker`, the mode button and the context ring |
| `.worked-line`, `.worked-files`, `.worked-file` | | the folded "Worked for …" line of a finished turn and its changed files |
| `.annotate*` | | the image annotation editor (canvas, tool bar, colours, text input) |
| `.remote-*` | | Settings → Phone & web: routes, status, QR pairing, certificate fingerprint (`.remote-fp`), devices and their permissions |

### Utilities

- Type: `.fs-2xs`, `.fs-xs`, `.fs-sm`, `.fs-code`, `.fs-base`, `.fw-600`. These are `!important` so they beat element rules on inputs.
- Spacing: `.m-0`, `.mt-0/4/6/8/10/12/14/18`, `.mb-0/4/6/8/10/12/14`, `.gap-4`, `.gap-6`.
- Layout: `.row`, `.spacer`, `.wrap`, `.minw-0`, `.truncate`, `.break-any`.
- Text: `.muted`, `.faint`, `.error-text`, `.ok-text`, `.warn-text`, `.link`, `.clickable`.

### Rules since Gate 4M

- Every `font-size` and `border-radius` uses a token. The only exceptions are the brand wordmark (34/28/24 px), the relative markdown heading sizes (`em`) and circles (`50%`). Values between two steps were rounded to the nearer step (for example 11.5 → `--fs-sm`, 10 px radius → `--r-lg`).
- Physical `left`/`right` properties appear only inside code, diff and terminal areas, which are always LTR (`direction: ltr` on `code, pre, .mono, .codeview, …`).

## Terminal

The terminal reads `--term-*` and `--font-mono` through `getComputedStyle`. A `MutationObserver` on `<html data-theme>` re-applies the theme while the terminal is open. In the light theme, ANSI white and yellow are darkened so they stay legible.

## RTL

- `html[dir="rtl"]` is set from the UI language.
- Use logical properties. Mirror direction icons with `.flip-rtl`.
- Letter-spacing is removed for Arabic labels (`.panel-head`, `.section-label`).

## Phone page

The phone page (`remote.html`, dark theme) loads the desktop stylesheet (`styles.css`, so the same tokens and components) and adds `renderer/remote/remote.css` for a single column: safe areas, touch targets of at least 44 px, 16 px text in the message box (no zoom on iPhone), and approval cards with a warning border (`.remote-approval`, `.risk-high` in the error colour). The back arrow is mirrored in Arabic with `.flip-rtl`.
