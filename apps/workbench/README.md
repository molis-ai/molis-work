# Web product UI and page composition

Renders the Molis Work browser workbench, arrival flow, standalone settings pages, plugin `srcdoc` frames, and localized asset bundles.

Package name: `@molis-ai/molis-work-app-workbench`. Internal workspace package consumed through `apps/local-host` and `apps/desktop`.

## Typical call

`apps/local-host/src/web-http.ts` calls the workbench renderer created with explicit Host ports (`createMolisWorkWorkbenchRenderer`). The renderer emits HTML documents, content-hashed stylesheets (`workbench.css`, `arrival.css`, `settings.css`, `plugin-base.css`), browser module bundles built by esbuild (`tooling/build-client.mjs`), and sliced locale dictionaries (`resources/locales/{en,zh,ja}.json`).

## Where to read the code

Public entries are [src/index.ts](src/index.ts) (production exports only) and the declared subpaths `./terminal`, `./board`, `./board-parts`, and `./testing` ([src/testing.ts](src/testing.ts), test-only — never imported by production code). Production code imports the package name or declared non-testing subpaths, never deep `src/` paths.

| Path | Responsibility |
| --- | --- |
| [src/renderer.ts](src/renderer.ts) | Composes workbench, arrival, settings, and framed page HTML |
| [src/page-assets.ts](src/page-assets.ts) | Assembles `workbench.css`, `arrival.css`, `settings.css`, and layered `plugin-base.css` |
| [src/plugin-directory.ts](src/plugin-directory.ts) | Sanitizes and projects plugin directory metadata for the shell (no manifest `hue` since Decision 102) |
| [src/client-directory.ts](src/client-directory.ts) | Reads client plugin directory and localized plugin titles from page data |
| [src/browser/shell/](src/browser/shell/) | Tab workspace, directory rail, global search, menus, and spatial transfer client |
| [src/browser/plugin-frame/](src/browser/plugin-frame/) | Opaque `srcdoc` plugin frame host bridge, file picker, drag-slot layout, and terminal view |
| [src/styles/](src/styles/) | Garden & Pottery (`garden-pottery@1`) shell, settings, arrival, and surface-language styles |
| [resources/locales/](resources/locales/) | Platform UI dictionaries (`en.json`, `zh.json`, `ja.json`) and dev-only `catalog/` slices |

## Integration and boundaries

- **Single CSS cascade**: All product sheets share `@molis-ai/molis-work-design-system` tokens (`garden-pottery@1` default skin). Opaque plugin `srcdoc` frames load `plugin-base.css` using CSS `@layer reset, tokens, foundation` so plugin styles resolve predictably. Dev-only `.mw-catalog*` specimen styles live in `tooling/design-board/`.
- **Plugin isolation (`C-10`)**: Each plugin loads only its own script and stylesheet inside a sandboxed `srcdoc` frame (`origin === "null"`). Plugin placement, icons, search rows, and record rows are projected equally from `Manifest.ui` without built-in privilege tables.
- **No Host control token in pages (`C-01`, `D0038`)**: Browser requests attach only the HttpOnly cookie-paired `x-molis-work-page-session` token on protected same-origin calls.
- **Words belong to their owner (Decision 97)**: Every user-facing string comes from its owner's dictionary in `en`/`zh`/`ja` parity.
- **Memory & recovery**: Clearing/removing memories preserves explicit versions and partial-clear semantics; write actions with unknown replies follow the single receipt/reconcile chain without silent replay.

## Local development

Run from the repository root with Node.js 24+ and pnpm:

```bash
pnpm --filter @molis-ai/molis-work-app-workbench typecheck
pnpm --filter @molis-ai/molis-work-app-workbench build
node scripts/run-tests.mjs tests/plugin-directory.test.ts tests/plugin-hue-declaration.test.ts tests/scrollbars-hidden.test.ts
```

Browser scripts under `src/browser/` are bundled by [tooling/build-client.mjs](tooling/build-client.mjs) into `dist/` during package build; do not hand-edit generated bundles.

## Development requirements

- Owns: HTML/CSS composition, browser interaction controllers, client plugin directory projection, and platform locale dictionaries.
- Does not own: persistence, credentials, permission decisions, plugin runtime assembly, or second domain state machines.
- Public entry: `@molis-ai/molis-work-app-workbench` (`src/index.ts`, `./terminal`, `./board`, `./board-parts`, `./testing` for tests only).
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-design-system`, `@molis-ai/molis-work-module-artifacts`, `@molis-ai/molis-work-module-shelf`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-plugin-studio`, `@molis-ai/molis-work-ui-host`.
- Invariants:
  - Built-in and installed plugins follow the same `Manifest.ui` registration and `srcdoc` frame contract (no cross-plugin DOM injection; `catalogProblems` validates duplicates and `enable_with`).
  - Hidden scrollbars apply only outside `@media not (forced-colors:active)`.
  - Floating `--lift-3` overlays rely on shadow and scrim without `1px` solid perimeter borders; coarse-pointer controls keep `>= 44px` hit targets.
  - Project monograms use the unified `--accent` tone (`garden-pottery@1`, [Garden & Pottery](../../specs/garden-pottery/spec.md)), and plugin tab groups use neutral gray (`3C #32`).
  - Live refresh flows through the Home session's shared event stream (`host.onRefresh`), never per-plugin polling loops.
- Run after a change: `node scripts/run-tests.mjs tests/plugin-directory.test.ts tests/plugin-hue-declaration.test.ts tests/scrollbars-hidden.test.ts`
- Related handbooks: [docs/design/DESIGN.md](../../docs/design/DESIGN.md), [docs/platform/UI-PLATFORM.md](../../docs/platform/UI-PLATFORM.md), [docs/system/PACKAGE-BOUNDARIES.md](../../docs/system/PACKAGE-BOUNDARIES.md), [docs/SSOT-MATRIX.md](../../docs/SSOT-MATRIX.md).
