# @molis-ai/molis-work-plugin-diff

One comparison surface for three interchangeable kinds of input: two snapshots
captured in Files, a change set a Coding Run prepared, and a change already in
the Git working tree.

Open project materials keeps the comparison in place and opens Files in the side
panel. Pin a version there to update the comparison. This action is in the
empty page header, beside the two version numbers, and in the comparison's
More menu. The current file's name, totals, folder and receipt lead the rows.

Each kind of input can have something to compare at the same time. The page
shows the one pinned last and offers the others beside the title; the choice
is the page's own and changes neither the project's selected input group nor
any binding. Unchanged lines further than three from a change are folded, the
rows can be read unified or side by side (one column below 680px), and Copy
takes the change as a patch.

The change-set process-item type (`workspace.changeset.v1`) is defined around this
consumer rather than by any producer. Producers conform to what a comparison needs, which is what keeps one
surface able to render all of them instead of growing a branch per upstream.

Coding's fixed text-review records preserve both original sides and
use the same bounded text comparison as file snapshots. Repeated edits to one
path are addressed by their original change index. For each selected proposal,
`diff.state` returns the saved decision and execution outcome in `view.review`.
Only an `applied` receipt confirms that the change took effect in that turn.
The comparison does not check the current working tree or cover commands and
external effects.

The production default binding delivers Coding's selected `changeset` output
to Diff without changing the user's selected input group. An exact change-set
reference can also be opened independently of the live input group. Coding's
embedded reader adds feedback anchors only after saving a fixed version; no
feedback action authorizes or applies an edit.

Diff's workbench file buttons carry the original change index, including
separate occurrences of the same path. The existing state action reads that
index from the fixed Coding input; refresh and hiding/reopening the surface
retain the selection, and late responses cannot replace a newer choice. The
file list remains available when the chosen file has no text rows. Coding's
embedded reader keeps its own selector rather than rendering duplicate buttons.

Use the changed-files menu or the previous and next arrows to move within a turn.
The picker shows the receipt for each occurrence using `display.fileReviews`,
in the same order as `files`. It receives no other files' text. The standalone
reader uses `renderDiff` with `sides: false` and the SDK tokenizer to decorate
text nodes. Layout and highlighting leave the copied patch unchanged.

The `browse` and `comparison` views declare `refresh: { revalidate_on_visible: true }`: the page reads once when first shown,
and the Host's refresh notice (`host.onRefresh`) brings every later showing and every input that becomes ready or
unavailable (Diff invalidates both views from `onUpstreamReady` / `onUpstreamUnavailable`). Each reread keeps the chosen
file index; the view lifetime and the notice's signal stop a stale read before it touches the page.


## Development requirements

- Owns: one comparison surface for snapshots, prepared changes and Git changes.
- Does not own: producing change sets, reading files, applying changes.
- Public entry: `@molis-ai/molis-work-plugin-diff` (`src/index.ts`, `./board-specimens` for dev catalog specimens, exported through `dist`; do not import from `src/`); contract `@molis-ai/molis-work-contracts/platform/plugin`.
- The page registers only `UiPageContribution.descriptor` and the module address `new URL("./client.mjs", import.meta.url)`. At build time `tsconfig.browser.json` type-checks the page, and esbuild bundles the [entry](src/browser/factory.ts) into `dist/client.mjs`. The browser mounts the toolbar, the read state and the comparison area on `host.root`, and requests `/state` through its own `host.pluginRoute`. The UI dictionaries cover [Chinese](locales/zh.json), [English](locales/en.json) and [Japanese](locales/ja.json).
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk` (the line-by-line comparison `compareTexts` and the like come from the SDK, and Diff no longer re-exports them; the comparison view's model and drawing `compareChange` and `renderDiff` come from the SDK's `/diff-view`, moved there from Diff on 2026-10-23, and Diff no longer exports them). Direction: depend only on contracts, the SDK and declared Module/Service/UI packages; do not import another plugin's implementation ([package boundary rules](../../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - The three kinds of input are interchangeable through `input_groups`. The selected group is the default of `diff.state` and decides when the plugin is told that an input is ready; `group` reads another one for that call, through the same `inputs.reference` and `artifacts.read` checks, and selects nothing.
  - All three kinds of input can read a process item or an explicitly selected fixed version in the Artifacts library; reading still follows the Manifest's consumed types and the current authorization, and when a fixed input becomes invalid, Diff does not read the latest version instead. For the regression see [plugin-fixed-input-sdk.test.ts](../../../tests/plugin-fixed-input-sdk.test.ts).
  - What is compared is a fixed version (with execution receipts), not an assertion about the current working tree; feedback anchors are added only after a fixed version is saved.
  - `diff.state` returns `{ view, sources }`: the comparison, and for each kind of input whether it is ready, which ports hold a fixed version and since when. `sources` is left out when one fixed version is asked for by reference. The page and consuming plugins can read text references that carry their owning plugin from the optional `view.display`, for hints, recovery suggestions and rename or permission changes. Models, workflows and MCP get only the raw comparison facts. See the [comparison data and browser display test](../../../tests/companion-state-html.test.ts).
  - The three kinds of input are converted into generic two-text pairs and handed to the SDK for comparison. The [browser drawing](src/browser/page.ts) resolves references in the page's current language, then hands the comparison result and [DIFF_LABELS](src/comparison.ts) to the SDK's `renderDiff`. Paths and file contents are escaped as given. See the [fixed version and refresh test](../../../tests/diff-comparison.e2e.test.ts).
- Run after a change: `node scripts/run-tests.mjs tests/diff-plugin.test.ts tests/workspace-plugin-graph.test.ts tests/companion-actions.test.ts tests/companion-state-html.test.ts tests/git-product-http.test.ts tests/coding-changeset-http.test.ts tests/coding-companion-inputs.test.ts tests/diff-patch.test.ts tests/diff-git-english-sentences.test.ts tests/plugin-sdk-subpaths.test.ts tests/coding-companion-http.test.ts tests/coding-companion-stages.test.ts tests/diff-comparison.e2e.test.ts tests/security-invariants-plugin-installations.test.ts`
- Related handbooks: [skills/molis-plugin-dev/elements.md](../../../skills/molis-plugin-dev/elements.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md).
