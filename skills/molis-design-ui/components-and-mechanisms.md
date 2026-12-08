# Component Primitives, Shared Mechanisms & Spatial Layout

**First rule**: Always check `/__ui/catalog` and `@molis-ai/molis-work-plugin-sdk/ui` first. Reuse `mw-*` primitives whenever available; if a genuinely reusable primitive is missing, add it to `packages/design-system` and `/__ui/catalog` — **never invent a parallel plugin control dialect (`.as-*`, `.wf-*`, `.shelf-*`)**.

---

## 1. Six Laws of Alignment, Container Hierarchy, Three-Tier Tabs & Icon-First Clarity

### Six Laws of Alignment
1. **Shared grid axis**: Every block on a page shares one left edge and measure (`--measure-reading: 700px`, `--measure-form: 760px`, `--measure-stage: 960px`, `--measure-wide: 1152px`); left rail is fixed at `--master-w: 240px` (`228px` in settings) with zero horizontal axis jump across views.
2. **First-line optical axis**: Leading icons and state rings lock to the `22px` first-line optical center rather than vertically drifting when a row wraps.
3. **Single text-start axis (`--text-start: 44px`)**: Dividers and inline drawers inside icon lists and inset groups (`.mw-inset-row`, `.mw-object-row__body`) align at `44px` — **never slicing through leading icons**.
4. **Aligned numerals (`tabular-nums`)**: Times, counts, ratios, durations, and status columns use `font-variant-numeric: tabular-nums` and right-aligned column widths to prevent horizontal jitter.
5. **Concentric radii (`R_outer − padding = R_inner`)**: Outer `.mw-section-well` (`14px`) + `4px` padding → inner paper card (`10px`); segmented control track (`10px`) + `3px` padding → thumb (`7px`). Never invert radii.
6. **Refresh-free continuous displacement**: List filtering, insertion, deletion, and expansion use persistent DOM + FLIP (`molisListTransition` / `molisReflow` with smooth container height breathing; natural `0fr → 1fr` height is whitelisted for `<details class="mw-collapsible">::details-content`, and `.mw-inset-row__drawer` uses compositor-only `craft-rise`), never tearing down and flashing the DOM.

### Three-Tier Container System
- **Continuous white paper (main stage)**: `--paper`; separate ordinary sections with whitespace and weight, never nested cards.
- **Recessed section well (`.mw-section-well`)**: `--surface-soft` + `1px solid var(--line)` + `14px` radius + `4px` padding to group related toolbars, controls, or summaries; nested paper cards naturally take `10px` concentric radius.
- **Inset grouped list (`.mw-inset-group` + `.mw-inset-row`)**: Outer `--paper` card (`12px` radius + `1px solid var(--line)` + dark `--edge-highlight`), `44px` aligned row dividers inside, and optional in-place expansion drawer (`.mw-inset-row__drawer`).
- **Shared across shell and plugin iframes**: `.mw-section-well`, `.mw-inset-group`, `.mw-inset-row*`, `.mw-tabs__list--underline`, `.mw-badge--chip`, `.mw-glyph-status`, `.mw-signal-dot`, and `.mw-signal` are included in `PRIMITIVE_PLUGIN_STYLES` (`molis-work-plugin-base.css`, `<80 KB`) so every framed plugin consumes them directly.

### Three-Tier Tab System (Never Mix)
- **T1 Page-level workspace tabs**: Plan C top bar "paper ear" tabs (`.tab-item`, active tab joins the paper sheet with a `2px --accent` top crown).
- **T2 View / filter switch**: `.mw-toggle-group` (compact segmented control with spring thumb for 2–5 mutually exclusive modes).
- **T3 In-stage flat tabs**: `.mw-tabs__list--underline` (`2px` misty-blue bottom indicator + `1px` baseline for sub-panels inside a detail view).

### List Wrapping, Dimmed Readability & Icon-First Signals
- **Wrapping**: Titles truncate on a single line (full text available on hover/focus via platform tooltip); descriptions take a second line (max 2 lines) only when needed for a decision. Standard 3-slot row: **left (icon/state ring) → middle (title + optional single-line summary/chip) → right (tabular metadata + hover/focus actions)**.
- **Dimmed rows stay interactive (`[data-dimmed]`)**: Never put `opacity: .5` on a completed/archived/disabled row (it grays out row buttons and links). Redirect `--ink` / `--ink-2` on the row to muted tokens while restoring `--ink` on `:is(button, a, input, select, [role="button"])`.
- **Desktop unfocused window two-tier dimming (`[data-window-active="false"]`)**: Soften `--accent`, active tab crown, and normal primary buttons via root token redirection while **deliberately preserving `--amber` ("your turn")** for peripheral visibility.
- **Icon + color before verbose status prose**: Express healthy / running / needs-you / error states through semantic glyphs (`.mw-glyph-status`, `.mw-signal-dot`, `.mw-signal`, `renderStateRing`), color, and restrained motion instead of repeating "Status: Running" on every row. Tuck explanations into inline drawers, `<details class="mw-collapsible">`, or on-demand help. Non-urgent first-run tips use the single-slot NUX queue (at most 1 on screen).
- **Optical prose indent & find-in-page folds**: Plain AI prose paragraphs may carry a `4px` optical indent that resets to `0px` on cards, code blocks, tables, and decision cards. Long user messages (`> 300px`) auto-collapse with shared `[data-overflow-fade][data-more]` (vertical `--mw-fd: to bottom`; never write custom `mask-image: linear-gradient(...)`). Collapsible steps/thinking/code wire `hidden="until-found"` + `beforematch` auto-expand with `data-user-toggled`. Sticky header seam lines use progressive-enhancement CSS `@property` + longhand `animation-name` / `animation-timeline: scroll()`.

### Task-Driven Component Assembly
See [`DESIGN.md` Tables & Cards](../../DESIGN.md#tables-and-cards) and [Data Charts](../../DESIGN.md#data-charts). Use `formatDirectoryDate(value, uiText)` from `@molis-ai/molis-work-plugin-sdk/ui` for same-year month/day vs cross-year dates (leave blank when invalid). When authoring `/__ui/catalog` specimens, include discriminating data (one running item alongside a failed one, duplicate titles, long titles next to short dates, single- and multi-select responses) and verify dark mode, keyboard focus, legends, and inline row actions.

---

## 2. Core `mw-*` Primitives

| Primitive | Class / Renderer | Material & behavior | Anti-pattern |
| --- | --- | --- | --- |
| **Primary button** | `.mw-btn.mw-btn--primary` | Sole ink-teal/deep-ink solid fill + top highlight + press `scale(.97)` returning cleanly; max 1 per plane | 2+ primary buttons on one plane; using `--accent` as solid primary fill |
| **Secondary button** | `.mw-btn.mw-btn--secondary` | `--paper` fill + `1px solid var(--line-strong)` + `--lift-1` subtle shadow | Borderless low-opacity gray pill |
| **Ghost / Danger** | `.mw-btn--ghost` / `.mw-btn--danger` | Destructive actions use concrete verbs ("Delete project", "Revoke grant") on the right of confirmation dialogs | Primary button color for irreversible delete; generic "OK" |
| **Input / Textarea** | `.mw-input` / `.mw-textarea` | Paper fill + crisp `1px` border + subtle inner shadow; misty-blue border + `3px` halo on focus; add `data-fit` for auto-grow | Borderless gray box; stretching settings inputs to `36px` |
| **Select** | `.mw-select` (`SELECT_MENU_CLIENT_SCRIPT`) | Unified popover menu, arrow keys + `Escape`, `44px` touch targets | Visible raw OS `<select>` or `<datalist>` |
| **Date / Time** | Unified progressive enhancer (`.mw-calendar` + `.mw-popover`) | Light/dark consistent, keyboard accessible, localized via `format` | Bare `<input type="date|time|datetime-local|month">` |
| **Check / Switch / Toggle** | `.mw-check` / `.mw-switch` / `.mw-toggle-group` | Animated check stroke, tactile switch thumb, spring segmented thumb; standard height `32px` (compact `28px`) | Custom `input.settings-switch` or wrong `.mw-checkbox` class |
| **Status chip / ring** | `.mw-badge` / `.mw-status` / `.mw-ring` | Fixed `var(--r-tag, 6px)` soft wash chip; spin state ring only while actively running | `999px` pill; spinning idle/completed states |
| **Dialog / Confirm** | `.mw-dialog` / `pageConfirm()` (workbench/shell) / `host.confirm()` (plugins) | Workbench & shell pages use `pageConfirm()` (`apps/workbench/src/browser/page-dialog.ts`: Cancel default focus, `⌘+Enter` submit, `Esc` focus return, `AbortSignal`); plugins use `host.confirm({ title, confirmLabel, tone })`. Always Cancel left / concrete verb right | `window.confirm` / `alert` / `prompt`; bespoke `<dialog>`; danger button on left |
| **Chat / Quick-Capture Input** | `.mw-textarea` (`data-fit`) + shared Enter/IME guard | Site-wide convention across Assistant, Lingguang, Coding, Discussion, and all conversational plugins: **Enter sends / Shift+Enter inserts newline**, guarded by `event.isComposing \|\| event.keyCode === 229` plus a **500ms `compositionend` tail guard** for WebKit/Tauri macOS | Using `⌘+Enter` to send in one chat view; missing IME guard so Enter commits send half-composed CJK text |
| **Empty / Error** | `.mw-empty` / `.mw-empty--error` | Centered icon + concise title (no period) + one plain sentence + next action; error preserves input and offers retry | Bare "No data" / "Load failed" or swallowed error |
| **Help & facts** | `.mw-facts` / `.mw-help-card` / `.mw-help-tip` / `.mw-help-side` | Soft `--surface-soft` backing; narrow-screen bottom offset `calc(var(--helm-h, 74px) + 8px)` | Using `--surface` (same white as paper) or obsolete `--dock-h` (52px) |

---

## 3. Nine Shared Client Mechanisms (Reuse, Never Re-Implement)

1. **`window.molisCopy(btn, text, { done, failed })`**: Switches label only after real clipboard write; locks button width; localized via `t()`.
2. **`window.molisFollow(container)`**: Sole scroll owner for conversations and logs — follows bottom until the user's first `wheel` / `touchmove` / upward scroll / text selection detaches immediately; call `pin()` on new content, `toLatest()` to jump down, save/restore `{ scrollTop, followState }` across threads, and `dispose()` on unmount.
3. **`window.molisStreamText(container, html, { reveal, grow, pace })`**: Adaptive-FPS ink-reveal streaming with continuous `.mw-fresh` wave (never interrupting in-flight fade) and flicker-free inline Markdown closure; pairs with `growCodeTokens` from `@molis-ai/molis-work-plugin-sdk/highlight`.
4. **`window.molisShowMore(list, { key, label, keep })`**: Collapses long lists to 5 items by default (auto-expands if only 1 extra item), preserves failed/attention items via `keep`, and retains expansion across redraws.
5. **`<details class="mw-collapsible">`**: Plugins call `renderCollapsible({ summary, body })` from `@molis-ai/molis-work-plugin-sdk/ui` (plain-text summary, sanitized HTML body). Workbench connection rows/cards use `naturalFold` to animate true height and return focus to the toggle on collapse. Manually opened `<details>` carry `data-user-toggled` so AI completion never snaps them shut.
6. **`window.molisMediaZoom`**: Unified click-to-lightbox zoom for image thumbnails and attachments.
7. **`window.molisDropZone`**: Unified drag-and-drop highlight and feedback hiding raw `<input type="file">`.
8. **`data-overflow-fade`, `data-fit`, `.mw-num`**: Directional fade on scrollable bars, auto-growing textareas, and `data-num-ghost` width-locked counters.
9. **`window.molisReflow`**: Smooth FLIP reflow when list items are added, removed, or reordered.

> Always sanitize untrusted external text (webpages, feeds, model replies) via `renderRichText` / `richPlainText` from `@molis-ai/molis-work-plugin-sdk/rich-text` and pass through `redactSecrets` before displaying or sending to a model.

---

## 4. Spatial Layout: `@container plugin-stage` & Standard Measures

### Pane-Level Container Queries (Never Viewport `@media` Inside Plugins)
Every stage responds to `plugin-stage` (`container: plugin-stage / inline-size` on `.tab-pane-body` / `.tab-workspace-exclusive`). Only the outer shell chrome and `(pointer: coarse)` / `(hover: none)` / `(prefers-reduced-motion)` may use `@media`:
- **Wide (`≥ 960px`)**: Full master-detail two-column layout, or main content + side inspector rail.
- **Compact two-column (`680px–959px`)**: Collapse tertiary inspector rail (stack or drawer), narrow master list to `220px`, hide secondary metadata columns.
- **Single-column push (`< 680px`)**: Master-detail switches to full-width list → full-width detail with top-left Back button; `600px` split panes keep zero horizontal overflow and ≥ `280px` content column width.

### Master Rails & Four Centered Measures
- **Master left rail**: Standard `--master-w: 240px` (`220px` compact), rich summary `--master-w-wide: 280px` (max `300px`, no percentages); `--surface-soft` + `1px solid var(--line)` on left, `--paper` on right — no card-in-paper nesting.
- **Four centered measures**:
  - `--measure-reading: 680px–720px` (long reading, chat, notes, feed/inbox bodies)
  - `--measure-form: 760px–880px` (settings `760px`, forms, Goals doc `880px`, Home, Work Brief)
  - `--measure-stage: 960px` (object directories, two-column plugin directory cards)
  - `--measure-wide: 1152px` (Dataset wide tables, PPT workspace, Goals canvas/board, Workflows)
- **Detail bar (`.plugin-stage-detail-bar`)**: Fixed `48px` single row (Back + title + max 1 primary + 1 secondary + `···` overflow menu); **never set `overflow-x: auto`** (clips popovers).
- **Split code diff (`.mw-diff-split`)**: Intentionally keeps side-by-side row alignment under `@container` rather than stacking vertically so line numbers and edits remain aligned.
- **Home layout adoption primitives (`@molis-ai/molis-work-design-system/home-page-adoption`)**:
  - `renderCompareAdoptBar` (`.mw-compare-adopt-bar`): Side-by-side footer decision bar with check summary on left, dismiss/cancel + single primary adopt CTA on right (inverted high-contrast `.mw-kbd`).
  - `renderCheckSummary` (`.mw-check-summary`): Expandable check badge + popover listing each check with `renderStateRing` (`state: "failed"` for failures) and plain explanation (`placement: "up"` inside bottom bars).
  - `renderEditConflict` (`.mw-edit-conflict`): Field-level manual-vs-draft comparison card with amber prompt, side-by-side diff (stacks at `≤ 360px`), and three secondary resolution buttons that collapse to a quiet confirmation line with an undo/change link.
