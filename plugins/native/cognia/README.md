# Cognia

Per-partition knowledge workspace (personal space or project, since batch 108) stored at `<partition>/libraries/<plugin_uuid>.db` (`databases.partition` is `COGNIA_DATABASE`).

## Reading, Publishing and Refresh

While reading a material or draft, use the marks on the right (the current chapter at the top in a narrow pane) to jump to rendered headings, sources and links. A reference column beside the article stays available without overriding the current chapter. Switching to raw text, an attachment or the editor clears the index.

Domains and sources are published separately; publishing does not bring out the materials under them. A source saved as a copy can upload files; reading local files needs a new choice of local folder. A published material keeps its body or original attachment without the original folder, grant or domain id. A saved attachment can change its title and domain; the update action keeps an empty body and the original file bytes. An imported attachment is still edited in its source.

The library rereads on a manual refresh and on this plugin's own write notices. Material search returns `items` and `next_cursor`; the workspace cursor advances materials, domains, sources and drafts together. A refresh keeps the open fixed revision and the text being written.

## Import, Storage, Search and Undo

Import a local Obsidian, LLM Wiki or Markdown folder, preview the fixed snapshot, then explicitly commit (see [format compatibility](../../../specs/archive/cognia-plugin/compatibility.md)). A folder chosen in the system's own window goes through a Host directory grant and is known by its place (`local:<root>`), so choosing it again updates the same source. A folder dropped on the page is read by the browser; when one of the same name was dropped before, the preview asks whether to update that one or add another. Source files are never changed, and deleting source files does not delete imported materials. An imported material can be edited here; it is then marked as edited here, and importing its source again keeps that version (listed as kept in the receipt).

Materials preserve paths, original bytes, Markdown, frontmatter, common title/tags/aliases and every changed version; source/path pairs are unique. Import previews expire after 30 minutes; cancelled previews add no materials; repeated commits and draft saves are idempotent; conflicting previews require a fresh preview. Limits: 1,000 entries / 32 MB per batch, UTF-8, UTF-16 with a byte-order mark or GB18030 text up to 2 MB, attachments up to 8 MB. Hidden/cache directories and symlinks are skipped; unsupported formats and read failures appear in the receipt. Images/PDF/audio/video are retained as attachments without OCR or extraction; downloads use attachment disposition and never execute HTML or SVG.

Search supports full text, domain and source filters. Internal links resolve within their own source with ambiguity kept visible. Source versions referenced by knowledge remain readable after reimport. Directly entered materials and domains are persisted in the same store.

Each library change answers with an `undo_id`. `cognia_undos` keeps touched records for 30 days on this device only (a material by its version); `cognia.restore` puts them back together, or refuses when any of them changed since.

## Concurrent Edits, Merge Undo and Recheck

`cognia.material.update` never refuses a concurrent save (D6). With `read` (the starting title, body and domain) it merges what was saved since; lines of the body both sides changed are both kept, and the editor offers one-step undo for conflicted fields. Without `read` the last write wins. It returns `previous` alongside the new revision (prior revisions remain in `cognia_versions`). MCP tools are `cognia.material.get` and `cognia.material.update`.

For merge undo, pass the saved result as `read` with `undo_merge: true`: restores the writer's text for a body merge and the previous title for a title conflict. A title-only edit leaves another writer's body intact, including its line breaks. Later renames and domain changes survive undo, later text still merges, and an undo with nothing left to restore adds no revision (verified in `tests/cognia-actions.test.ts` and `tests/cognia-directory-navigation.e2e.test.ts`).

A conclusion written from a material is due a second look (`cognia.recheck.list`) while the text it cited differs from the material's current text (a new title or domain does not count; text changed back clears it). Settling (`cognia.recheck.settle`, the person's alone) records the versions looked at, so text changed after them asks again. Undo keeps later reviews of other content. Repeated reviews of the same content share one mark. Synthesis with `replaces` (the conclusion's id, alone) answers the conclusion's own question from its current materials; saving that draft makes the next version while the prior version stays readable and a person-given title stays.

## Sourced AI Synthesis and Questions

AI is explicit through the partition Runtime's `services.model` (current model-settings catalog and shared Prologue runtime, accepting HTTPS and explicitly authorized loopback HTTP endpoints). The model has no filesystem access. Discovery reads provider and model labels without decrypting credentials or issuing a request. Missing configuration, disabled models or model failure leave local reading and import intact; actual usage follows provider billing. Tests exercise the packed SDK against controlled HTTP/HTTPS providers and the actual desktop/narrow UI, without establishing commercial model quality.

Cognia registers three editable English prompts in its Manifest (one edit applies across zh, en and ja). The Host prepends `cognia-evidence` to both calls and adds the person's reply language only when drafting. Questions first call `cognia.pick` with a catalog of titles, paths, tags and aliases from the chosen domain (an empty selection stops there); synthesis uses the selected text materials directly. Both call `cognia.answer` with the mode and the person's full task (a blank synthesis sends a null task so the active prompt supplies the default), putting task parameters in `data` and the catalog or selected versions in `materials`. The Runtime fences JSON evidence in the user message and records the materials notice with the selected prompt.

Synthesis accepts either `material_refs` (`{ id, revision }` with positive revision) or `material_ids` (current versions), never both; the UI sends displayed revisions, including historical citations. AI reads immutable version snapshots in a short store operation, releases the store while awaiting Prologue, and persists a validated draft in another short transaction. Edits during generation do not change its evidence; deleting the target domain rejects draft persistence and leaves materials available for retry. Execution resolves the selected credential and revalidates the model/connection before and after the run; cancellation, model failure and an empty answer save no drafts.

The model supplies `title`, `body` and `cited` labels. Only supplied sources matching fixed-version materials become fixed references; markers in the body stay as written and a marker alone creates no link. With no matching labels, the draft is marked **No sources cited** in the list and carries a note above the text in the draft and after adoption. An answer outside the schema stays verbatim in an uncited review draft named after the question or selected materials. If material selection fails schema validation, the call fails with `cognia.model_invalid`, no answer is requested, no draft is created, and the original reply reaches the ask row via `details.text` (shown as plain text under the localized message; error message and logs carry no body). Drafts survive restart and enter knowledge only after **Save to library**.

## Manifest, Permissions, MCP and Personal Sync

The [Manifest](src/manifest.ts) derives all actions and required permissions from [action declarations](src/actions.ts), including pinning, previewing and saving as a copy for domains, sources and materials. Each partition registers its own handlers; HTTP, guided import and authorized MCP tools all go through the same action service, and `CogniaStore` owns reads and writes. `cognia:read` covers imported knowledge; mutations require `cognia:read` and `cognia:write`; synthesis and questions also require `model:invoke`; only the person can request directory scans and local previews (`directory:read`, while upload previews need no filesystem access). Declared permissions never self-grant, and directory import declares scan/preview dependencies in the same catalog. Authorized MCP clients use registered capabilities including writes; download actions return Base64 bytes, filename and MIME; HTTP mutations retain the Host same-origin/control-token gate.

Personal synchronization declares `knowledge`: one owner-consistent graph for domains, source descriptions, current materials, every fixed version and draft/adoption references. Concurrent graph edits retain both sides; partial graphs are never applied. Cognia exports pure `cogniaSyncProjection`; the composition root connects it to the common SDK codec for private R2 bytes without adding an SDK dependency to Cognia. Local scanner paths, unfinished import previews and receipts stay device-local; a receiving device sees an upload source while keeping its existing local source association, and never scans, synthesizes, adopts drafts or executes attachments. The current baseline keeps its technical journal; older libraries are refused intact. Background watching, proprietary database migration, graph view, Dataview execution, block-reference reconstruction and PDF/OCR extraction are excluded.

Verification:

```sh
pnpm --filter @molis-ai/molis-work-plugin-cognia typecheck
node scripts/run-tests.mjs tests/cognia-*.test.ts tests/context-onboarding.test.ts
pnpm boundary:check
```

## Development requirements

- Owns: import, reading and sourced synthesis of personal knowledge.
- Does not own: changing the source library, project facts, a second runtime.
- Public entry: `@molis-ai/molis-work-plugin-cognia` (`src/index.ts`, exported through `dist`; do not import from `src/`); contract `@molis-ai/molis-work-contracts/platform/plugin`.
- Depends on: `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-contracts`. Direction: depend only on contracts, the SDK and declared Module/Service/UI packages; do not import another plugin's implementation ([package boundary rules](../../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - Runs per partition (`registration` factory in `src/registration.ts` with `create`, `package_name`, `factory_export`; page entry is `workbench` in the same file): one isolated instance and library per enabled partition. Reads go through the Runtime library port; writes go through `database.transaction(…)`, which rechecks the call so a late draft cannot save after stop, revoke or cancel.
  - The page calls `/projects/<partition>/api/plugins/<plugin_uuid>/library` via `molisWorkRequest`; only import preview declares a 45,000,000-byte limit (for Base64 JSON of a 32 MB upload).
  - The workbench directory opens reading by material id even outside current filters or loaded pages; going back keeps filter, selection and progress, a late read cannot overwrite a newer selection, narrow-screen collapse keeps focus on the directory button, and a save shows the new version first before refreshing the list so an immediate second edit uses the saved body.
  - After a directory scan returns and before building the preview, authorization, cancellation and run eligibility are rechecked, carrying the original caller's identity across nested scans/previews. Returning to the list, moving the current material out or deleting its source clears the page's current object while fixed historical citations stay readable from the owner.
  - After commit, the preview keeps only its receipt (returned on repeated commits) and drops the file batch. Deleting a material resets drafts that adopted it to unadopted so they can be adopted again; fixed versions keep their source citations through the adopting draft.
  - HTTP, MCP action tools and import all flow through the bound action service with `CogniaStore` as sole data owner; source files are never altered, downloads stay inert attachments, and discovery makes no request and decrypts no credentials.
  - Refusals are declared with `cogniaErrors` (HTTP status by error kind; user-facing text from the three-language dictionary; English diagnostic for troubleshooting only). Model availability passes through unchanged; missing text model uses `actions.model_required` (503) to open model settings, invalid model output uses `cognia.model_invalid` (502), over-limit scans use `cognia.too_large` (413), and unreadable single files record their skip reason.
- Build before running: `pnpm --filter @molis-ai/molis-work-plugin-cognia run build`; if source or shared dependencies changed, run `pnpm build` at the repository root first.
- Run after a change: `node scripts/run-tests.mjs tests/cognia-actions.test.ts tests/cognia-store.test.ts tests/cognia-ai.test.ts tests/cognia-http.test.ts tests/cognia-prologue.test.ts tests/cognia-runtime.test.ts tests/cognia-workbench.test.ts tests/cognia-review.e2e.test.ts tests/plugin-client-bundles.test.ts tests/shelf-jelly-cognia-images-error-model.test.ts tests/security-invariants-plugin-installations.test.ts`
- Also run for UI changes: `node scripts/run-tests.mjs tests/cognia-directory-list.test.ts tests/cognia-directory-navigation.e2e.test.ts`
- Targeted regression for authorization waits and visible objects: `node scripts/run-tests.mjs tests/content-owner-regressions.test.ts` (in the owner cases the authorization is a controlled policy callback).
- Related handbooks: [skills/molis-prologue-ai/SKILL.md](../../../skills/molis-prologue-ai/SKILL.md), [specs/archive/cognia-plugin/spec.md](../../../specs/archive/cognia-plugin/spec.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Browser Page and Folder Import

**Choose folder** opens the Host system's folder chooser; the UI cannot submit an absolute path for a grant. The grant applies only to the active plugin instance, current project and caller; cancel, revoke, restart and project deletion invalidate it (SYS-15). A dropped folder is captured by an unseen directory input overlaid during drag because a sandboxed page may not walk dropped folder entries.

Cognia's list, sheet and dialogs share one isolated frame loading `dist/client.mjs` on demand (`src/browser/factory.ts`, type-checked by `tsconfig.browser.json`). Requests go only through `molisWorkRequest` (never raw `fetch`), using `host.pluginRoute`. UI text uses stable `cognia.*` keys declared in `ui.locales` ([Chinese](locales/zh.json), [English](locales/en.json), [Japanese](locales/ja.json)), shared by server and browser.

The page (`src/browser/`), per the [design](../../../docs/design/cognia-library/README.md):

- **One box searches and asks** (`list.ts`, `asks.ts`): filters the list, while ⌘↵ or the line underneath asks the chosen domain verbatim. Each ask has its own row with **Stop** (aborting both request and model call). A failed ask keeps its words, states why and retries with the same one-time key so it never creates a second draft. Search words are not kept as unsaved work—only a question waiting for model settings is; with an empty search box, visiting model settings from a material neither carries a question nor pulls one back from another window.
- **Drafts stand above the library** across source and domain filters until saved or discarded. A text search hides them temporarily.
- **Read and edit on the same sheet** (`reading.ts`): in personal and team spaces, local `formDraft` keeps only edited text fields and their starting originals, with the domain choice stored separately. It loads before typing starts so reopening merges title and body independently. Typing during a save uses the submitted words as the next edit basis even when the saved result includes concurrent additions; reopening during a save continues that edit. Write receipts move further typing to the newly saved material before refreshing, while late receipts leave newer drafts alone; a failed initial draft read leaves the editor closed for retry. Saving or discarding (with confirmation) clears the local draft and its originals together. Links and citations push a trail so Back returns to the source text.
- **Citations** open the named version; `changed` on a reference and `current_revision` on a material indicate a newer version or missing material.
- **Import** (`importing.ts`) previews immediately on folder choice or drop and writes nothing before **Import**. Only LLM Wiki changes file classification (controlled by a checkbox); every other folder is sent as `markdown`.

Project reclaim check: knowledge inside a project lives in that project's partition library and is removed with the project without affecting the personal space; a reference to a material or artifact source does not change ownership.
