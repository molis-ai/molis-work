# PPT presentation entry

The presentation, its colors, the slide order, the points, the speaker notes, the pictures and the charts sync together. A picture travels as its own content, named by digest, so a change to the words does not send it again. In the personal space or a project, the original deck can be edited and synced even when there is no matching fixed version yet. Fixed versions are synced separately by the platform, and the save-as receipt stays on the receiving end. See `tests/plugin-aggregate-replication.test.ts`.

A local presentation: change the theme color, add slides, preview, and export JSON and PowerPoint files. The data is in each partition's own `libraries/<plugin_uuid>.db`, and the Host's per-partition wiring (`apps/local-host/src/partition-plugin-host.ts`) starts one instance in each partition that enables it (the personal space and projects).

Package name: `@molis-ai/molis-work-plugin-ppt`.

In `src/actions.ts` the plugin declares these abilities: list, read, create, edit, delete, JSON export, PPTX export, generating an outline from text or from an authorized document, AI outline polishing, pictures and charts on slides, and saving as an artifact. The project Host wires `createPptPlugin` through the Plugin Runtime, and database transactions use the Runtime port. The 20 HTTP routes of the Manifest forward to the same action client through the SDK, MCP goes only through authorized action tools, and the trusted project, caller and permissions are injected by the Host. The original document text comes from the content-read action in the Host's action catalog and uses the original caller's permission. Each publish stage re-checks cancellation and authorization before it actually writes.

JSON export reads the saved presentation through the action service and returns the file name, the MIME type and the complete JSON. The browser downloads the same result. `ppt.pptx` exports a PowerPoint file (title, points, speaker notes, colors, pictures and charts).

An edit carries the version it read. A save keeps slides that others added in the meantime. When both sides changed the same slide, both versions stay. When saving fails, the current input is kept, and publishing, export and leaving are blocked.

## Editing and preparing a talk

The slide strip and the current slide share the same layout as the player and the print view. On a narrow pane the strip runs horizontally and the text opens at reading size. The page menu moves, duplicates or deletes the current slide. To duplicate through `ppt.update`, include the original in the ordered list and add a slide with `duplicate_from` set to its ID. Send the current `read_version` and mark a caller-assigned new ID as edited. The store copies the saved text, notes, image and chart from this deck and refuses a stale source.

The workbench previews pasted text or a selected document with `ppt.preview` or `ppt.preview_ai`. Both return an outline without changing the deck. Applying the reviewed `draft` through `ppt.outline` sends the version seen before preview. The existing direct text and document actions are available to other callers. Only the model path invokes the model.

The plugin packages [Make a presentation](methods/ppt-compose.md) for the Assistant. The method covers audience, source checks, editable slides, speaker notes, data aggregation and verification before handoff. The outline dialog uses the separately registered `ppt.draft-outline` prompt.

## Pictures and charts

`src/visuals.ts` is the one place that says where a slide's words, picture and chart stand and what a chart is made of. The preview, the presenting stage, the printed page and the `.pptx` file all draw from it, so a file shows what the person saw. In the file a chart is a group of plain shapes: every presentation app shows it alike, and it holds no link to a table.

A picture is a row of `presentation_pictures` beside its deck, and the slide names it by id (`image`). A save sends the id only. `ppt.images.add` reads the format and the size from the bytes and takes PNG, JPEG and GIF; the page draws WebP, pictures over 4 MB and photos that only their EXIF data turns upright again before it sends them. A picture no slide shows is removed with the save that took it off. When a whole slide is removed, its picture and chart wait ten minutes in `presentation_removed_slides`, so the undo offered on the page brings them back; a save itself never carries them. Pictures come from this computer, or from another plugin whose content station serves the `pictures` role. A picture a document only links to is counted and never fetched.

`presentation_undos` keeps for 30 days, on this device only, what the last write of each deck replaced, or the whole of a deleted deck with its pictures. `ppt.restore` takes exactly that write back and refuses after any later one.

A chart (`chart`) holds its own figures: up to 12 bars, the total, the names of the table and its two columns, and when they were read. `src/charts.ts` finds tables by the `summary` role of a content station, never by a plugin's name, and asks with the caller's own authority. With more than 12 values the largest are drawn and the others are one bar that says how many they are.

- Figures change only through `ppt.charts.set` and `ppt.charts.refresh`. A save can rename a chart or take it off; figures it carries are ignored.
- `ppt.charts.check` compares without writing. The page asks when a deck opens, when the pointer or the focus comes back to it, and after a refresh of the list.
- A refresh that reads the same figures writes nothing. A chart someone else replaced while the table was read keeps the later one.
- When the table, a column or its plugin is gone, the slide keeps its figures and says why they cannot be refreshed.
- Which table a chart was read from (`source.table`) stays with the deck, also when it moves. A fixed version, a copy and an export do not have it, because they may be opened where the table may not. A chart without it says so (`detached`) and keeps its figures until its data is chosen again.
- A picture's bytes are read once and given to the places that show it; the slides are not drawn again for it.

"Finalize" saves a fixed version. With charts on the deck the person first sees the figures it will keep, and is told when a table has newer ones. `ppt.artifacts.pin` takes the version the person saw (`read_version`) and refuses with `ppt.seen_changed` when the deck has changed since; the window then shows it as it is now. The draft stays editable.

## Fixed versions and publishing

`push.kinds` declares `presentation`. `ppt.artifacts.pin` saves the current content with `services.fixedVersions.fix` for the page, Goals, agents and outside clients alike, and returns `artifact.version_uuid` with an `ordinal` for display. Fixing does not change the original deck's edit version or time. When the content has not changed, the latest version that has not been withdrawn is reused. Both the directory and a single-item refresh read the latest fixed version number from the platform. When a presentation moves, its fixed versions move with the original deck, and the numbering continues. A fixed version belongs to the person on this machine, and the actual operator is recorded in `created_by`.

`fixedDeckContent` in `store.ts` keeps only the presentation title, the description, the three colors, and the title, points, speaker notes, picture (with its bytes) and chart of each slide in order. In a conflict, both slides that were kept are published, and the original deck, the slide numbers and the merge marks are removed. Preview, compare and save-as read from `fixedVersions.readJson` by UUID. The preview gives a Markdown outline with the pictures in it and each chart as a table. On save-as, `copyDeck` assigns new slide numbers, and the new deck and the request receipt are committed together. Retrying the same request returns the existing copy and keeps later edits. After a publication is withdrawn, the project can no longer open or save as that version, and an already saved copy can still be edited.

The browser loads `dist/client.mjs` on demand in the isolated frame and draws the generated list, the editing area, the palette and the outline dialog. At build time esbuild bundles from `src/browser/factory.ts`, and `tsconfig.browser.json` checks the types. Requests go through the shared `molisWorkRequest`, the path comes from `host.pluginRoute`, and browser code does not write the plugin id.

The UI text uses stable `ppt.*` keys. The Manifest's `ui.locales` declares the [Chinese](locales/zh.json), [English](locales/en.json) and [Japanese](locales/ja.json) dictionaries, shared by the server and the browser.

For verification and the remaining scope of the system, see the [action architecture migration record](../../../specs/action-architecture/migration.md). For how plugin authors connect, see [Plugin development · External MCP](../../../docs/platform/PLUGIN-DEVELOPMENT.md#the-molis-work-mcp-server).

- Contract: `@molis-ai/molis-work-contracts/platform/plugin`
- Migration: `goal-reorg-f2`

The presentation directory `ppt.list` and the outline document picker `ppt.outline_pages` accept `cursor` and `page_size` and return `items` and `next_cursor`, with 50 items per page by default. The directory has "Show more", and the outline picker reads to the end by cursor. The directory and search refresh by the presentation they belong to, and switching back to the page re-reads the range that was expanded.

When a document is selected, the `id` and the `page_source` returned by `ppt.outline_pages` together identify the source. When calling `ppt.preview`, `ppt.preview_ai`, `ppt.outline` or `ppt.outline_ai` with a document, pass `page_id` and the `page_source` unchanged (the `provider_id` and `capability_id` of the read action). The page always carries both fields. When the selected source is no longer valid, the person must select again, and a document with the same number must not be read instead. When an action is called directly with only `page_id`, the current caller must have exactly one content station that it can list and read, and with several stations the source must be specified.

## Development requirements

- Owns: the slide directory, the outline, the preview, the pictures and charts on slides, and the JSON/PPTX export.
- Does not own: Goal and artifact library facts, the tables a chart reads, free layout and masters.
- Public entry: `@molis-ai/molis-work-plugin-ppt` (`src/index.ts`, exported through `dist`; do not import deeply into `src/`); plugin protocol `@molis-ai/molis-work-contracts/platform/plugin`, data contract `@molis-ai/molis-work-plugin-ppt/contract` (`src/contract.ts`).
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk` (`defineErrorCodes`; every error code is `ppt.<reason>`, the status is decided by the error kind, and PPT carries no status table of its own). Direction: it depends only on the contract, the SDK and the declared Module/Service/UI packages, and does not import another plugin's implementation (section 1 of the [package boundaries rule](../../../docs/system/PACKAGE-BOUNDARIES.md)).
- Invariants:
  - `ppt.draft-outline` is the editable English prompt shared by pasted text and document reads, and the Host specifies the reply language by the current UI language. The plugin hands the source type and the body to `materials`. At run time the Runtime fences them separately in the user message and records the material declaration and the outline prompt under the same call id. When a document is selected, the heading rule of the Markdown outline is followed: when the body does not start with a level-1 heading, the document title is placed first. The defaults of 12 slides, 2 to 5 points per slide and 40 characters per point are writing requirements, and a well-formed structured answer is not truncated to these numbers.
  - `ppt.outline_ai` reads the presentation title, and the title, points and speaker notes of each slide, from the `value` that the Host validated. On `json_invalid` it refuses with `ppt.invalid` and keeps the existing slides. The original answer is passed to the caller only through `details.text` of the error. The dialog shows it as plain text in its original form under a localized prompt, and the body is not written into the error message or the log. Local paste, Pages and content station import still split pages by Markdown.
  - The presentation title, the description, each slide's title, the number of points, the length of a point and the speaker notes have no artificial length or count limit, and are not silently truncated in storage, in `slidesFromMarkdown` or in personal-sync validation (decision 70 / C14). Only the `.pptx` export file name is cut to 80 whole Unicode characters in `src/pptx.ts`, to keep it a safe POSIX file name.
  - An outline may carry the version the caller read (`read_version`, optional; when not carried, the version at the start of the call is used). While waiting for the selected source to return the document, or for the model, the authorization of the original call is kept, and after it returns, execution eligibility is checked again through the shared action control. When the presentation was changed after the read, "Replace" becomes an append after the existing slides, both sides are kept, and nothing is overwritten wholesale. Only the single initial slide whose title, body and notes are all empty may be filled automatically, and a slide with only a title keeps its existing content.
  - A single request of the outline dialog adopts only the presentation, edit version and input at the time it started. Close or Escape aborts that request, and a late reply cannot clear later input or close a reopened dialog.
  - A conflict keeps the current input and blocks publishing, export and leaving.
  - A fixed version and a save-as both re-check the original call's permission before writing. A cancel, a revocation or a provider change before commit blocks the write. See `tests/creative-promote-authority.test.ts` and `tests/ppt-fixed-versions.test.ts`.
  - When a project is deleted, the platform deletes this partition's whole database (`<partition root>/libraries/<plugin_uuid>.db` and its journal), which deletes the presentations together with the copy receipts. The wording and order in the confirmation dialog come from the Manifest's `databases.partition.deletion` (`src/store.ts`). The plugin's code takes no part, a database that does not exist is not created, and running it again has no side effect (PG-024, since batch 107).
- Run after a change: `node scripts/run-tests.mjs tests/ppt-actions.test.ts tests/ppt-visuals.test.ts tests/ppt-visuals.e2e.test.ts tests/ppt-outline.e2e.test.ts tests/ppt-fixed-versions.test.ts tests/ppt-mcp.test.ts tests/plugin-client-bundles.test.ts tests/creative-tools-plugins.test.ts tests/document-pin-after-move.test.ts tests/artifact-compare-moved.test.ts tests/project-deletion-owners.test.ts tests/document-plugins-error-model.test.ts tests/security-invariants-plugin-installations.test.ts`
- Targeted regression for outline waiting, the title slide and the dialog: `node scripts/run-tests.mjs tests/content-owner-regressions.test.ts` (a provider being disabled is simulated by the disposer registered with the catalog and does not stand in for a real Host Catalog disable).
- Related handbooks: [skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

Project copy is handled by the platform according to the `presentation` declaration in `src/store.ts`. Placing, moving and copying a single presentation use the `placement` action. When copying, each slide is given a new number. Retrying a copy request does not overwrite a copy that has already been edited.
