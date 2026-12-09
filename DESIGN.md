# Molis Work Design Specification (Soft Workbench)

> Single source of truth for visual craft and interaction taste. Exact color, typography, shape, and motion token values live in `packages/design-system/resources/` (`ui-spec.json`, `skins/*.json`, `fonts/*.json`) and are enforced by `tests/ui-baseline.test.ts` and `tests/soft-workbench-refinement.test.ts`. Plugin view frame rules: [`skills/molis-plugin-dev/ui.md`](skills/molis-plugin-dev/ui.md).

## 1. Visual Character & Surfaces

- **Soft Workbench**: A calm translucent desk (`--page` / `--nav-bg`) lifting one continuous white paper sheet (`--paper`), with `1px` crisp borders (`--line`, `--control-border`), soft inset surfaces (`--surface-soft`), and `1px` top glass highlights (`--edge-highlight`) defining dark-mode elevation.
- **Four built-in skins** (`soft-workbench`, `pure-studio`, `warm-atelier`, `folio`), each providing paired light and dark semantic tokens meeting WCAG AA (`>= 4.5:1`). Component and plugin CSS must use semantic variables only — never raw `#hex`/`rgb()` or local `[data-resolved-theme="dark"]` color overrides.
- **Home & plugin surfaces**: Home is a neutral per-user declarative surface (`surfaces.home-layout.*`). All plugins (built-in, Studio, installed) render in lazy `srcdoc` iframes sharing `molis-work-plugin-base.css`. Goals is an ordinary optional plugin (removable, no embedded terminal).

## 2. Color, Typography & Shape Semantics

- **One primary CTA per plane**: At most one `.mw-btn--primary` per visual plane.
- **Secondary & Danger buttons**: `.mw-btn--secondary` keeps `--paper` fill + `1px` `--control-border` + subtle lift shadow; `.mw-btn--danger` uses a soft red wash (`color-mix(in srgb, var(--red) 10%, transparent)`) with `--red` ink.
- **Amber strictly = "your turn"**: Reserve `--amber` / `--amber-soft` solely for approvals, pending questions, decisions, and urgent user attention — never for normal filter toggles, favorites, tags, or neutral highlights. Healthy idle states stay quiet.
- **Shapes**: Controls use `8px` (`--r-control`), list items `10px` (`--r-item`), surfaces `14px` (`--r-surface`), status chips `6px` (`--r-tag`) — never `999px` stadium pills on status chips.
- **Typography**: `Inter Variable` + `Noto Sans SC` (`400 / 500 / 600` true weights); `:lang(ja)` switches to native Japanese sans stacks. CJK body text keeps `letter-spacing: 0` and `text-autospace: normal`. Numeric counts and columns use `.mw-num` (`tabular-nums`).

## 3. Focus, Touch & Accessibility

- Controls and inputs use the shared misty-blue focus ring (`var(--focus-stroke)` on `:focus-visible`).
- **Touch windows.** Coarse-pointer and touch viewports enforce the `44px target` floor (`tests/touch-targets.e2e.test.ts`).

In a touch window the Assistant's composer stays reachable and holds on the line from 320px; secondary controls fold behind 更多 when the composer is narrower than 480px.

- **Exception: the desktop window's chrome.** In a fine-pointer window the titlebar, tabs and compact chrome keep desktop dimensions because touch sizing goes by the input, not by the width.
- Every interactive control must be keyboard-operable with clear ARIA states (`aria-pressed`, `aria-expanded`, `aria-label`, `role="status"`).

## 4. Motion, Feedback & Dialogs

- **One-change-one-move**: Animate transform and opacity only using the shared motion tokens (`--dur-hover`, `--dur-move`, `--dur-arrive`, `--ease-quint`, `--ease-spring` on small `<= 32px` marks only).
- **250 ms feedback loop**: Silent under `250ms`; slower writes use `molisBusy` without freezing the whole page.
- **Dialogs**: Never use `window.confirm` / `alert` / `prompt`. Place **Cancel on the left, primary/danger action on the right**. Use `host.confirm(..., { tone: "danger" })` with a concrete verb only for irreversible deletions or external sends.
- **Settings**: 6 global groups (Device, Personal, AI, Tools & Access, Permissions, Plugins) and 9 space settings categories (General, Workspaces with per-folder read-only/read-write switches, Guidance, Memory, Knowledge, Plugins, Kit, Characters, Rules).
