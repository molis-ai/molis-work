# Design system component board (development only)

Holds the shared specimen chapters, example blocks and board demo scripts of the development-time component board (`/__ui/catalog`, `BLIND-27`). This package is listed only as a development dependency (`devDependencies`), and it does not enter the product runtime dependency tree, the desktop installer payload, the Home distribution or the npm archive.

Package name: `@molis-ai/molis-work-design-board`. A workspace development tool package, loaded on demand only under `MOLIS_WORK_DEVELOPER_MODE=1`, by the Host (`apps/local-host/src/web-catalog-board.ts`) and by the board half of the workbench (`apps/workbench/src/board/`).

For the general UI, component and interaction requirements see the [design guide](../../docs/design/DESIGN.md). A specimen can verify a shared part, and a composed example can try a new arrangement. The behavior of a real page must be verified separately from the product entry.

## Local development

The [reading index](../../packages/plugin-sdk/src/ui/reading-index.ts) is under Platform at `/__ui/catalog?chapter=platform#reading-index`. Try a long document, the same document in a phone-width pane, and a conversation. Each example uses the SDK control with local sample content. Scroll the text, open the index, try the arrow keys and jump to a heading or an exchange.

Open `/__ui/catalog` in development mode to operate the examples. The to-dos, attachments and send in the overview are demonstrated only in the current page and are restored by a reset. Press `⌘ K`, `Ctrl K` or `/` to search all chapters. In the overview, "Specs" shows measured sizes, and in a chapter it shows usage and copyable class names.

Each chapter is grouped by purpose. Click an example name to choose a state, or step through them one by one with the left and right arrows. "Expand all" at the top right restores the continuous specimens of this chapter, and `?chapter=all` opens the whole catalog. The old `#anchor` and `?section=anchor` still locate. The catalog, the specs and the size comparison keep the development information.

- Welcome (`?chapter=patterns#arrival`) can pick materials, preview the brief and reset. Review (`?chapter=patterns#compare-adopt-bar`) can adopt or drop a draft, and then undo the decision.
- Appearance (`?chapter=composition#composition-settings`) can try fonts, spacing and the accent color. Buttons (`?chapter=controls#button`) let you vary side padding, corner radius and accent color while preserving the [shared button height](../../docs/design/DESIGN.md#focus-and-accessibility). On a touch screen, open “Specs” in the overview to compare the painted height with the full tap target. An adjustment affects only the example beside it. Expanding shows the original specimens and the comparison.
- The overview links to the Garden & Pottery palette (`?chapter=language#palette`). Pick one of the 24 category colors or browse by purpose, hue family or content mark. A swatch copies its HEX value or CSS variable and shows the active and completed fills alongside the shared status marks. The appearance menu switches light and dark and compares Garden & Pottery with the workbench skin. Only this tab remembers the preview skin.
- The button and document inspectors offer the same 24 colors. Choose ink to restore the original emphasis. These choices affect just the sample and leave the clipboard alone.
- The workbench frame (`?chapter=workspace`) consists of workbench parts from decision 101 and 91-2T, using the same styles and implementation as the product: you can open the directory, split the screen, open several panes on the right, and click a task to see its progress. The section "Bottom bar and floating layers" is the whole product bottom bar, and the panels in the circles open the way the product opens them.
- The work line (`?chapter=workspace#work-line`) uses the workbench parts and a preview style used only on the development page. You can select an event, switch the card stack, try confirming and undoing, remove and restore an attachment, or enter the conversation list from the bottom-bar count. "Specs" shows the notes, and "Expand all" compares the states. Every example is independent and not connected to a real task.

```bash
pnpm --filter @molis-ai/molis-work-design-board build
pnpm --filter @molis-ai/molis-work-design-board typecheck
node scripts/run-tests.mjs tests/design-system-giants.test.ts tests/primitives.test.ts tests/design-language.test.ts
node scripts/run-tests.mjs tests/catalog-studio.e2e.test.ts tests/catalog-gallery.e2e.test.ts
```

## Development requirements

- Owns: the specimen chapters for generic primitives, the example blocks, the design-language and contrast boards, and the board's browser demo script (`src/browser/catalog.ts`) of the development-time component board (`/__ui/catalog`).
- Does not own: production UI components and styles (owned by `packages/design-system` and `packages/plugin-sdk`), product routes or the desktop packaging payload.
- Public entry: `@molis-ai/molis-work-design-board` (`src/index.ts`, exported through `dist`; do not import deeply into `src/`); contract `@molis-ai/molis-work-contracts/platform/ui`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-design-system`, `@molis-ai/molis-work-module-shelf`, `@molis-ai/molis-work-plugin-coding`, `@molis-ai/molis-work-plugin-diff`, `@molis-ai/molis-work-plugin-sdk`. Direction: a development tool package consumes only the contracts, the design system, the SDK, and the public `./board-specimens` entry that exists only for development-time board specimens, and never goes back into the `dependencies` of any production package ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - This package is never added to the `dependencies` of the root package, `apps/workbench` or `apps/local-host`, so that it is fully stripped from the desktop payload, the Home installer and the npm release archive (`BLIND-27`).
  - Specimens reuse the real production primitives, styles and browser helper functions of `packages/design-system` and `packages/plugin-sdk` (`@molis-ai/molis-work-design-system/browser`), and the board does not maintain a second set of production styles or color values (FSS-67).
  - The plugin-row view calls the drawing functions of fixed samples from the [browser script](src/browser/plugin-rows.ts). The Host provides only the identifier, name, styles and dictionary according to the [component board declaration](src/catalog-examples.ts). Opening other chapters does not load the sample modules in the Host.
  - The board's browser demo script is compiled from `src/browser/catalog.ts` into `dist/catalog-client.js` and read by `src/catalog-examples.ts`.
- Run after a change: `node scripts/run-tests.mjs tests/design-system-giants.test.ts tests/primitives.test.ts tests/design-language.test.ts tests/appearance-parts.test.ts tests/work-records-board.test.ts tests/capability-pack-board.test.ts`
- Related handbooks: [general development requirements](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).
