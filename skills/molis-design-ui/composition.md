# Composition: Assembling Parts Into a Calm Page

Individual primitives can all be correct and still produce a noisy page — that is a composition problem. See [`DESIGN.md` "Composition"](../../DESIGN.md#composition), the component board chapter (`/__ui/catalog?chapter=composition`), and the interactive reference in [`docs/design/composition-language/`](../../docs/design/composition-language/README.md). Direction: **Modern Minimal**.

## Aesthetic: Modern Minimal

Rely on crisp scale contrast, generous whitespace, flat tonal planes, monochrome plus one deliberate accent, and aligned axes. **No gradients, glow effects, colored drop shadows, or skeuomorphism.** If a page feels plain, fix it with typography, spacing, and alignment — never added decoration.

## Eight Composition Rules

| Rule | Practice |
| --- | --- |
| One sheet | No boxes inside the paper sheet. Separate groups with whitespace and a single-line group heading; separate rows with a hairline starting on the text axis |
| One hero | At most one largest heading and at most one solid primary button per screen |
| Four rails | Row = `state · name · fact · date`, single line without wrapping. Page title, group headers, and row names share one left text axis; trailing metadata shares the right rail |
| Speak less | Omit default values; express state via ring and color rather than wordy pills; keep explanations folded; say each fact in one place only |
| Color has one job | Ink for content, misty-blue for assistant activity, amber for "your turn" (at most once per screen), green only for just-completed moments |
| Timely actions | Row actions appear on hover/focus; page tools are icon buttons; solid primary button belongs solely to the next step |
| One continuous line | Opening details does not jump pages; completed rows move smoothly to their new slot; the bottom bar speaks about one consistent subject |
| Flat hierarchy | Depth comes from typography, space, and tonal planes; only temporary lifted layers cast shadows |

## Four Elevations

| Elevation | Used for | Treatment |
| --- | --- | --- |
| Well | Secondary groups (settings sections, key-value groups) | `.mw-well`: `--surface-soft`, no border, no shadow |
| Paper | Main content | Directly on `--paper`, no extra wrapping card |
| Active | Selected row or the single item waiting on you | Single tonal wash (`--nav-active` / `--amber-soft`), no shadow, no leading bar |
| Popover | Menus, tooltips, dialogs, toasts | Lift 3 (`--lift-3`) |

Reserve `mw-card` for "another kind of object embedded inside content" (a file inside chat, a decision card, an inspectable source) — never for the page's own list rows.

## Composition Renderers

- **Page header**: `renderPageHead({ title, count, actions })` — title `30px / 600`, count `13px`, tools as icon buttons.
- **Rows & groups**: `renderRails({ label, groups })`; mark the single row awaiting human action with `lead: { note, action }` to render it as the hero (`.mw-lead-row`) carrying the solid primary button.
- **Assistant activity**: Pass `agent: "working" | "holding"` on a row to render the misty-blue dot (`renderAgentDot`) ahead of the fact; progress is a `2px` hairline (`progress`), never a second row.
- **Settings & values**: `renderWell({ label, rows: [{ name, value }] })` — one item per row, label on the left, current value on the right, without per-row paragraphs below.
- **Data visuals**: Lead with one hero number (`renderFigure`, `56px`, at most one per screen) paired with flat monochrome charts (`renderColumnChart`, `renderTrendChart`, `renderShareBar`, `renderHeatGrid`, `renderSparkline`). No chart borders; today/current bar in solid ink; accent appears only on the hovered point.

Vertical rhythm: `48px` above page title, `36px` between groups, `28px` group header, `44px` row height (`48px` inside wells), status ring `28px` left of the text axis.

## Screen Density Budget (Informational, Non-Blocking)

Target per screen: boxes ≤ 4, shadows ≤ 10, buttons ≤ 12, words ≤ 420, text colors ≤ 5, font sizes ≤ 4 (`COMPOSITION_BUDGET`). Stages tagged `data-budget-stage` on `/__ui/catalog` display live readings and flag overages in red to guide review.

## Adoption Scope

Pages migrate onto this composition language as their own batch comes due. Existing pages not yet migrated still observe the four reading-load invariants: buttons have clear edges, distinct content stays separated, list rows do not wrap unpredictably, and embedded files/records sit inside clear containers.
