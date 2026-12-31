# Shared visual and control primitives

`@molis-ai/molis-work-design-system` owns the product UI's color, type, icons, themes, stylesheets, and shell primitives. Plugins build inside isolated frames with `@molis-ai/molis-work-plugin-sdk/ui`; the Host supplies page data only. For visual intent, layout, and component selection see [DESIGN.md](../../docs/design/DESIGN.md).

## How to use it

String UI parts (buttons, inputs, icons, state rings, catalogs, stage shell, AI interaction views) live once in the Plugin SDK's `/ui` and are not re-exported here (PG-055). They emit `mw-*` classes and `data-slot` attributes. Styles, icon sprite, themes, and client enhancement scripts live in this package:

```ts
import { renderButton, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderIconSprite } from "@molis-ai/molis-work-design-system";

renderButton({ label: "Save", variant: "primary" });
icon("copy"); // or <svg><use href="#icon-copy"></use></svg> when the sprite is injected
```

- **State rings:** `renderStateRing({ state, label?, size?, progress? })` / `renderStatusMark({ state, label })` map 43 states (`packages/plugin-sdk/src/ui/state-ring.ts`) across 21 ring tick styles; callers own business meaning and localized text. Omit `size` inside text rows so the ring tracks `1em + 2px`. Attach `STATE_RING_CLIENT_SCRIPT` if a page skips `VISUAL_FOUNDATION_CLIENT_SCRIPT`.
- **AI interaction parts:** `renderInteraction*` only renders caller-supplied display views and text; plugins declare `ui.style_features: ["interaction"]` and connect via `host.interaction`.
- **Media zoom:** `window.molisMediaZoom(viewport, image, { onChange })` (`src/browser/media-zoom.ts`, VUX-32) handles pan/zoom with `0` resetting to fit.
- **Component board:** `/__ui/catalog` lives in dev-only `tooling/design-board` (`@molis-ai/molis-work-design-board`, `devDependencies` only). Product code never imports the board package; shared product parts live here.
- **Sheet assembly:** Standalone consumers (such as `/__ui/catalog`) use full `VISUAL_FOUNDATION_STYLES`. The product sheets in [apps/workbench/src/page-assets.ts](../../apps/workbench/src/page-assets.ts) use `VISUAL_FOUNDATION_PAGE_STYLES`, append Coss / Primitive / Typeface once, then layer `CRAFT_FINISH_STYLES` (Pure Studio final layer; legacy module name kept).

> Legacy non-`.mw-*` class names remain in transitional style layers and are scheduled to retire with batch `91B-3` (`3C #18`).

## Files

Public entry: [src/index.ts](src/index.ts) (plus subpaths `./capability-pack`, `./navigation`, `./workspace-frame`, `./work-records`, `./session-sources`, `./unsaved-inputs`, `./browser`, `./voice-port`). Browser-safe floating/scroll helpers live in `@molis-ai/molis-work-plugin-sdk/browser` because this package's root entry carries Node modules. Never deep-import into `src/`.

| Path | Purpose |
| --- | --- |
| [src/primitives/](src/primitives) | HTML helpers: overlay, navigation, layout, arrival, look cards, capability packs, work records, workspace frame, capsule |
| [src/styles/primitives.ts](src/styles/primitives.ts) | `mw-*` CSS |
| [resources/](resources) | Single source of tokens: `ui-spec.json`, `skins/` (default `garden-pottery`), `fonts/`, and `registry.json` |
| [src/baseline.ts](src/baseline.ts) | Parses `resources/` via SDK `/ui` on load (throws `ui.baseline_invalid` on malformed baseline); Node-only |
| [src/palette.ts](src/palette.ts) | Emits baseline CSS tokens (`renderPaletteTokens`, `renderShellTokens`, `renderShapeTokens`, `renderControlMetrics`, `renderPluginTintBindings`) |
| [src/icons.ts](src/icons.ts) | Lucide library and icon sprite (`status-*` routes to shared state rings) |
| [src/state-ring-client.ts](src/state-ring-client.ts) | Browser enhancer for ring ticks; static rendering and geometry live in SDK `/ui` |
| [src/typeface.ts](src/typeface.ts), [fonts/](fonts) | `FONT_STACK`, `MONO_FONT_STACK`, weight-role vars, and font file path helpers for Local Host |
| [src/page-clients.ts](src/page-clients.ts) | Theme, density, layered stylesheet entry, and page client wrappers |
| [src/styles/](src/styles) | Surface layers (`craft-finish.ts` Pure Studio final layer, `chrome-layout.ts`, `workflows.ts`, `motion-finish.ts`, `interaction.ts`, `surfaces.ts`, `primitives-plugin.ts`) |
| [src/browser/craft-finish.ts](src/browser/craft-finish.ts) | Client behavior (`CRAFT_FINISH_CLIENT_SCRIPT`, `window.molisCraft`), bundled to `dist/craft-finish-client.js` |
| [src/micro-rules.ts](src/micro-rules.ts) | Project monogram helper (monochrome theme accent per Decision 107 / `3C #12`) and small UI helper rules |
| [src/primitives/index.ts](src/primitives/index.ts), [src/interaction-client.ts](src/interaction-client.ts) | AI interaction parts and `createInteractionClient(root, host)` (with IME composition guard, 250ms reference debounce, `data-ix-*` hooks) |
| [src/unsaved-inputs.ts](src/unsaved-inputs.ts) | Language-switch unsaved-input detection leaf (`./unsaved-inputs`), shared by workbench, plugin frame, and `/im` |
| [src/context-toolbar.ts](src/context-toolbar.ts) | Context toolbar script (via `compactScript`), styles, and owner tool sanitizer |

## Hard rules

- **Stack:** HTML Slot. New controls use `render*` / `mw-*` and adapt to every built-in skin via shared tokens.
- **Tokens live only in `resources/` (`src/baseline.ts`).** Never hardcode hex colors, redeclare tokens with different values in later layers, or override with `!important`. Skins define four elevation levels (`--sheet-shadow`, `--lift-1`, `--lift-2`, `--lift-3`). Aliases bound in later layers stay in structural styles with `alias_of` in the spec.
- **Frozen token names:** The 194 public names are locked in `tests/fixtures/baseline-token-names.json`; update spec, baseline skins, and this fixture together.
- **Release registry:** Every file under `resources/` or `fonts/` (except `fonts/README.md` and `registry.json`) needs a row in `resources/registry.json`, matching `apps/local-host/src/web-assets.ts` routes; font changes update `sha256`.
- **No drawn scrollbars:** `HIDDEN_SCROLLBAR_STYLES` (`src/styles/interaction.ts`) hides scrollbars everywhere except forced colors; never add `scrollbar-width`, `scrollbar-color`, or `::-webkit-scrollbar` elsewhere.
- **Escaping:** Server-side HTML uses `escapeHtml` (`&`, `'`, `"`).
- **Focus & menus:** `roving-focus` observes only affected focus groups on DOM updates (VUX-28/36). `details` menus use shared opacity/transform transitions in `styles/motion-finish.ts` (250ms enter, 130ms exit) without `:has()` on `::details-content`.
- **Buttons and touch targets.** [Shared controls](src/styles/controls.ts) draw the compact face inside the native button. Follow the [design guide](../../docs/design/DESIGN.md#focus-and-accessibility) for sizing. Test fine and coarse pointers separately at the same width.
- **No business state:** This package owns no routing, data, or Goal state. Test real pages in light/dark, compact density, and narrow screens.

## Local development

Run from the repository root and compile to `dist` before previewing or testing (consumers read built exports, not `src/`):

```bash
pnpm --filter @molis-ai/molis-work-design-system run build
node scripts/run-tests.mjs tests/ui-baseline.test.ts tests/ui-resources.test.ts tests/style-has-scope.test.ts tests/style-source-rules.test.ts tests/visual-foundation.test.ts tests/design-system-giants.test.ts tests/arrival-components.test.ts tests/interaction-components.test.ts tests/design-system-floating.test.ts tests/context-toolbar.test.ts
```

Extra checks:
- `tests/ui-baseline-release.test.ts` (after changing `resources/`, `package.json.files`, or font paths; needs `pnpm build`).
- `tests/presentation-forms.test.ts`, `tests/keep-edits-parts.test.ts`, `tests/appearance-parts.test.ts`, `tests/work-records-board.test.ts` (when changing those sections).
- `tests/touch-targets.e2e.test.ts` (when changing shell control sizes; isolated test browser).

Isolated component board preview (do not touch port 4180):

```bash
node --import tsx apps/desktop/launchers/web/server.ts --port 4182 --home /tmp/molis-ui-catalog-isolated-home
```

Open `http://127.0.0.1:4182/__ui/catalog`.

## Development requirements

- Owns: design tokens, controls, icons, themes, and accessibility basics.
- Does not own: business decisions of product pages, plugin state, or routing.
- Public entry: `@molis-ai/molis-work-design-system` (`src/index.ts`, `./capability-pack`, `./navigation`, `./workspace-frame`, `./work-records`, `./session-sources`, `./unsaved-inputs`, `./browser`, `./voice-port`); contract `@molis-ai/molis-work-contracts/platform/ui`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk` (`/ui`, `/browser`, `/page-globals`); direction follows [PACKAGE-BOUNDARIES.md](../../docs/system/PACKAGE-BOUNDARIES.md).
- Invariants:
  - Token values live only in `resources/` (loaded via `src/baseline.ts`); the 194 public names stay locked in `tests/fixtures/baseline-token-names.json` (`tests/ui-baseline.test.ts`).
  - Every shipped file under `resources/` or `fonts/` (except `fonts/README.md` and `registry.json`) has a row in `resources/registry.json` matching `apps/local-host/src/web-assets.ts` (`tests/ui-resources.test.ts`).
  - Server-side HTML escapes text and attributes with `escapeHtml`; browser-safe floating helpers stay in `@molis-ai/molis-work-plugin-sdk/browser` (`tests/design-system-floating.test.ts`).
  - `HIDDEN_SCROLLBAR_STYLES` hides scrollbars except under forced colors; `roving-focus` updates only affected focus groups; `styles/motion-finish.ts` avoids `:has()` on `::details-content`.
- Run after a change: `node scripts/run-tests.mjs tests/ui-baseline.test.ts tests/ui-resources.test.ts tests/style-has-scope.test.ts tests/style-source-rules.test.ts tests/visual-foundation.test.ts tests/design-system-giants.test.ts tests/arrival-components.test.ts tests/interaction-components.test.ts tests/design-system-floating.test.ts tests/context-toolbar.test.ts`
- Related handbooks: [DESIGN.md](../../docs/design/DESIGN.md), [UI-PLATFORM.md](../../docs/platform/UI-PLATFORM.md), [SSOT-MATRIX.md](../../docs/SSOT-MATRIX.md), [tooling/design-board](../../tooling/design-board/README.md), [DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md). Historical rollout notes live in `specs/archive/soft-workbench-rollout/` and `specs/archive/coss-primitive-library/`.
