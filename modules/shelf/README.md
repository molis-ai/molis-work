# Personal Shelf

Keeps material copies, task workspaces and generated results. The original's hash never changes.

Package name: `@molis-ai/molis-work-module-shelf`. Internal workspace package, used through the repository build and Host assembly.

## A typical call

The Host hands the person's `shelf/` folder under the Home to `openShelfService` as a file client (contract `PluginOwnerFilesClient`). The declared entries are `catalog.json`, `files/` and the former `jobs/`, which a start only empties, listed by the [file declaration](src/surface/owner-files.ts) of this module's surface export `@molis-ai/molis-work-module-shelf/surface`. `admit` writes material copies through it, and `runJob("extract_text")` extracts text from those copies and files the result beside them. Reading the catalog is synchronous. Every method that changes the catalog is asynchronous, so callers must `await`. Since batch 44B, Shelf is a pure platform module (`system.shelf`, routes `/api/platform/shelf/…`), hosted by the runtime as a platform part and no longer a dual-instance plugin.

## Where to read the code

The public entry point is [src/index.ts](src/index.ts).

| File | Purpose |
| --- | --- |
| [src/service.ts](src/service.ts) | `ShelfService`: settings, runtime environment probing, snapshots; the rest delegates to the domain functions below |
| [src/catalog.ts](src/catalog.ts), [src/catalog-shape.ts](src/catalog-shape.ts) | Catalog shape, document storage, active-job registry, read/write entry (`createCatalogAccess`), device preferences, and operations on existing copies |
| [src/admissions.ts](src/admissions.ts) | Admission (files, folders, text, links, samples, reusing results), initial seeding (`initializeShelfFiles`), and clipboard history |
| [src/jobs.ts](src/jobs.ts) | Jobs: plan, stage, generate/extract, commit, record failure, and cancel |
| [src/copy-tree.ts](src/copy-tree.ts) | Safe tree paths, read-only freezing, content hashes, and checking the original before a job starts |
| [src/material-use.ts](src/material-use.ts) | What became of each picked material: which failures leave one file out and which stop the run, the reasons as dictionary keys, and the minimum an action needs |
| [src/run-progress.ts](src/run-progress.ts) | Tells the page that started a run which material it is on; nothing is stored |
| [src/extract.ts](src/extract.ts) | Extraction Markdown/names, OCR Markdown, sample PDF generation, and website capture representation |
| [src/sync.ts](src/sync.ts), [src/sync-data.ts](src/sync-data.ts), [src/file-gc.ts](src/file-gc.ts) | Sync owner projection, portable validation/content codec, and bounded local/sync garbage collection |
| [src/action-schema.ts](src/action-schema.ts), [src/errors.ts](src/errors.ts) | Browser-safe schemas/helpers (`editableFile`, `shortcutOutputName`, `clipLabel`) and `shelfErrors`, hashing, IDs, and intake buffer guards |

## Integration and boundaries

Shelf adds its preamble once per recipe request. The instructions are internal: what a recipe does is changed as a whole in Settings › Shelf, where the person's words are kept as a `ShelfShortcutAction` with `replaces` and used only when they run it from the Shelf. Each request carries the chosen `option`; with the person's words it also carries `choice_requirement`, that option in English, which fills in what their words leave unsaid. The page names only the recipe: `POST /jobs` picks the words kept at that moment. `shelf.recipe.try` runs words that may not be saved yet and files nothing. The words the editor opens with (`shelf.recipe.*.method`) are `methods/*.md` in the reader's language: change both together.

It writes no project database and publishes no Artifact. The path of an original lives only with the platform: a request to put a file in registers it through `claimOriginal`, and the Module neither stores nor reads the path. Before a job starts and before every write, it compares the hash again per item through `materials.readOriginal`. The original does not enter a Prompt or the API display.

The catalog reads only the current version and the current item/job/clipboard shapes. A wrong version or a missing old field is refused explicitly and the original file is kept; historical fields are not filled in on read or on a later save. The current single-item job API input may still use `item_id`. A local catalog requires `replication:null`, and for a personal catalog the Host injects the atomic file CAS of `ShelfSyncOptions`. Business data and logs live in the same catalog, and the top-level settings location does not change. The two space formats never stand in for each other.

`replica()` is honored only in the personal space: each material or result, and each job in a final state, is an independent key. The full body, binaries and the explicit folder manifest travel through the shared content codec/R2. The local catalog, original paths, the clipboard, runner settings, run receipts and in-flight jobs are not uploaded. A file is first validated and saved to an immutable version location, then the catalog is replaced atomically. If the condition fails, the original catalog and the original copy are untouched. A frozen upload package holds the complete bytes, so a later edit or delete loses no content that is waiting for confirmation. Job history keeps references and does not run or fabricate objects because a related object is missing. A received artifact source keeps its stable project and version; an unresolved local `project_path` is empty and is not used as authorization. A repeated receive is recognized by stable project and version.

A remote delete of a material removes only the business locator. It does not delete files before the catalog commit, and the shared sync history handles version recovery. Cleanup of unreachable staged files must still be confirmed in the unified recycle acceptance. When an original is temporarily unavailable, the queue is kept and other materials continue. A job that is running, and its materials, refuse replacement and wait; recovery does not generate a sample or run a job on its own.

Web materials are read through `ShelfMaterialPorts.readWebsite`, which the Host injects, and Shelf stores the title, link and Markdown. When the person fetches a local HTTP loopback page directly, it goes through `materials.readLocalPage` (S-44); for a LAN address, an HTTPS loopback or the Host's own port, only the link is saved. A paste in the workbench goes through `materials.readSource` (D-19): the Host checks the exact URL the person submitted this time, and keeps the website's status code on success or on an HTTP error. When offline, or when there is no read port, only the link is kept. A proxy configuration error says how to fix it, and when the call is revoked or the paste goes out of bounds, no material is created. Asynchronous admission passes `ShelfExecutionControl`; on cancel or revoke nothing is admitted, and the clipboard re-checks its source before the final write. General HTML parsing belongs to the Host.

PDF/OCR uses the `extract` of the same port, and native availability is provided passively by `imageTextAvailable`. `admitFile` prepares the PDF preview asynchronously, re-checks the execution authority, then admits. The lower-level `admit` saves an already authorized copy and an already prepared preview (asynchronous, one file-client write) for samples and Coding text results. A pure Module without an extraction port does not parse PDFs or start processes on its own. The file limit stays 32 MiB. This module organizes OCR language choice, the per-line "to confirm" marks and the incomplete-extraction note.

`shelf.subject.read` needs only `shelf:read`, and reads text, Markdown, links and web pages from a copy. For documents such as PDF and Office, it tells the caller to use `shelf.documents.read` instead. That action also needs `materials:read` (S-39), extracts the body from the copy by the materials catalog, and follows the caller's cancel. When extraction is impossible, it says why. The PDF preview made at admission is for display and search only.

Both actions accept `subject_id` and an optional `page_size`; pass the returned `next_cursor` as the next `cursor`. If the last page still has `truncated: true`, the body is incomplete. Sensitive items are still refused for AI reading under C-03, reference-only items do not read the original, and images are not automatically read for text.

When the Host explicitly receives a fixed artifact, it can supply `artifact_source` with `admit`; the source is kept in the original Shelf catalog record. Receiving the same project, artifact and version again returns the existing copy and keeps the person's edits. A hidden copy is shown again, and a content fingerprint conflict or a missing copy file is reported explicitly and never overwrites existing content. The source itself grants no execution or project-write authority. After a project is deleted, the copies that came from it stay on the shelf (user decision by popup, 2026-10-26, BL-680; the project deletion path is untouched, and Shelf is not a step in it). When a snapshot is read, the [Home instance](src/surface/part.ts) of the platform part `system.shelf` asks the platform service `services.projects.exist` and adds `origin_project_deleted` to each copy that has a source (on the snapshot only, never stored; if it cannot find out, it does not mark). The page replaces the original artifact link with "Project deleted".

Workspace dependencies: `@molis-ai/molis-work-contracts` and `@molis-ai/molis-work-plugin-sdk` (execution lifecycle, shared sync documents and content tools). The trusted Host injects the file mutex through the public Storage port, so no new dependency from this Module to Storage is added.

## Local development

```bash
pnpm --filter @molis-ai/molis-work-module-shelf typecheck
pnpm --filter @molis-ai/molis-work-module-shelf build
node scripts/run-tests.mjs tests/shelf-plugin.test.ts
```

## Development requirements

- Owns: the personal shelf: material copies, runs over them, hashes, organizing extraction results, and clipboard history.
- Does not own: project Goal facts, Artifact versions, the desktop wheel and hotkeys.
- Public entry: `@molis-ai/molis-work-module-shelf` (`src/index.ts`, exported through `dist`; do not import from inside `src/`) and the platform-part surface export `@molis-ai/molis-work-module-shelf/surface` (`src/surface/index.ts`, which carries the actions, prompts and `/api/platform/shelf` UI of `system.shelf` and is assembled by the Host and the Workbench); contract entry `@molis-ai/molis-work-contracts/platform/plugin` (Shelf's own contract is this package's `@molis-ai/molis-work-module-shelf/contract`, `src/contract.ts`, owned by this package since PG-111; the contracts package has no Shelf subpath).
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`. Direction: depends only on contracts/modules, contracts/services and plugin-sdk (execution lifecycle); does not import another Module's implementation or Store ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - Text edits go through `writeCopy` and write a new content-addressed version file directly (the old version's immutable bytes stay in `files/<item_id>/versions/<hash>/`). `expected_content_hash` is optional observation information, and a single-person local save is not blocked by a stale fingerprint (decision 88 / P1-06), while contention on the storage/cloud-sync atomic `compareAndSet` is still guarded by `S-139` / `C-12`. The original import hash does not change with edits.
  - Never writes back to the original. The original path is used only for after-the-fact hash checks and never enters a Prompt or the API.
  - Files on the shelf are read and written only through the injected file client (there is no `node:fs` path). Each logical operation is one `files.write(run)`, and `run` finishes synchronously and reads the current catalog before changing it, so two operations that start at the same time never overwrite each other's catalog rows. Only `src/surface/surface.ts` still uses `node:fs` directly, to read the bundled browser client script (`shelf-client.js`) serving the side panel's main surface and the `workbench.settings` settings frame. The original hash check goes through the platform's read of the original (`assertOriginsUntouched` in `copy-tree.ts`) and never touches paths.
  - Writes no project database and publishes no Artifact automatically. Receiving the same project, the same artifact and the same version again returns the existing copy and keeps the edits.
  - The [Home instance](src/surface/part.ts) of the platform part `system.shelf` calls [`initializeShelfFiles`](src/admissions.ts) at startup, before the first query. If `seeded_sample` is false and the shelf is empty, it puts in one "试用示例.pdf" (a real PDF whose text can be extracted, generated by `src/extract.ts` and shelved through `shelveItem`). Reading a snapshot writes nothing. This is a deliberate first-use guide, not demo data: once any material is admitted or the sample is put in, `seeded_sample` is true, and a later delete or hide never puts it back automatically. The person can put one in again on purpose under "Guide" in settings (action `shelf.sample.seed`, through `seedSample`). It writes no project database.
  - Automatic jobs go only through the injected ShelfAiPorts. A run makes no copy of its materials: it reads the version each had when it started, an edit meanwhile files a new version beside it, and until the run ends that version is neither collected nor deleted. The domain module starts no model or any process.
  - The shelf has no terminal or external AI tool entry: it does not look for or start a local CLI, the Manifest declares no `local_tools`, and it requests no terminal permission. Processing goes only through the AI model above or local extraction.
  - Jobs use the SDK execution lifecycle, and in-flight executions are isolated by Home/root/job. The original files are compared once, before a run gets its row. After an asynchronous wait, the original Action and the job are re-checked before writing a result or a failure record. An execution that was cancelled or revoked writes no failure; an old running record after a termination or restart is not re-run automatically and no longer blocks the material. An explicit cancel can close the original record.
  - The shelf's own refusals are declared by `shelfErrors`, and `isShelfFailure` recognizes them by `shelf.<reason>`. The HTTP status is decided by `kind`. The English diagnostic is for developers only.
  - A failed job's `error` and a result's `failure_reason` keep the error code and, where available, `text_key` and `text_args`, and the words are looked up in the current language when the result is read. The model run receipt is still kept in the job's `execution`. Across devices only the failure state syncs; the specific reason and arguments stay on the original device.
- Build before running: `pnpm --filter @molis-ai/molis-work-module-shelf run build`; if you changed source or shared dependencies, first run `pnpm build` in the repository root.
- Run after a change: `node scripts/run-tests.mjs tests/shelf-plugin.test.ts tests/shelf-actions.test.ts tests/plugin-local-tools-service.test.ts tests/shelf-settings.test.ts tests/shelf-project-results-http.test.ts tests/shelf-jelly-cognia-images-error-model.test.ts tests/shelf-current-format.test.ts tests/shelf-owner-files.test.ts`
- Extra verification for material migration: `node scripts/run-tests.mjs tests/shelf-material-extraction.test.ts tests/shelf-recipes.test.ts tests/shelf-settings.test.ts tests/material-extraction.test.ts`
- Related handbooks: [docs/modules/shelf.md](../../docs/modules/shelf.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Responsibilities](../../docs/modules/shelf.md)
- [Architecture and current implementation index](../../docs/SSOT-MATRIX.md)
- [Shelf project requirements (history)](../../specs/archive/shelf-plugin/spec.md)


## Execution

`snapshot()` reports only materials, jobs, the clipboard and device settings, plus `image_text` (whether this machine has local text recognition). It reads no environment variables and starts no CLI. `runJob()` neither probes nor starts a CLI. AI availability comes from the Host's model catalog; when no AI port is injected, AI is explicitly unavailable, and local extraction still runs.

The automatic generation contract is `ShelfAiPorts`, implemented by the platform part `system.shelf` through `services.model` and `services.materials` (`modules/shelf/src/surface/part.ts`), and the copies are read through Shelf's own owner files. The Module owns the job, the input hash, the result and the receipt storage. After the model port returns, it must still pass the original Action's beforeEffect and re-check the source. For AI changes, also run `tests/shelf-ai-host.test.ts` and `tests/shelf-actions.test.ts`.

Project recycle check: this owner's personal Home content is stored independently across projects and is not deleted because a project is recycled. The sync adapter explicitly returns that there is no unsettled content that belongs to the project. A reference to a material or artifact source does not change ownership. The check still runs the account and format validation.

A copy from another device may carry fields a newer version added. `sync-data.ts` keeps them in the catalog's `synced_extras`, under the item's or job's sync key, and `read` puts them back into the copy it sends; no page, action or model is handed them, and they go when the item or job goes. Every known field is checked as before, and a copy that carries a field this version keeps local (paths, `sensitive`, run receipts, settings, clipboard) is refused.

Both the SDK technical journal and the business catalog of a personal catalog accept only the current format, and an old format is refused as is, with no conversion. Deleting a copy keeps nothing of it on this device (user decision 2026-12-21): there is no undo, a copy that was never uploaded is gone for good, and a copy whose stored file is already missing or damaged can be deleted too. The deletion still goes to the person's other devices, and one that meets a newer copy from elsewhere is a conflict to decide. If the CAS fails, the copy stays. A true delete (C-08) commits the catalog and then deletes the whole `files/<item_id>` folder (the original and all history `versions/*`). A run makes no copy of its materials, so there is nothing else to clean. Both local mode and sync mode have a bounded collector that cleans orphans in `files/` against `catalog.json` and leaves alone what a run is reading. In local mode, `initialize()`, delete and `collectGarbage()` immediately collect orphan files and expired history versions under the write lock. In sync mode, at the end of a normal sync of the selected set, it checks old staged files in bounded fashion under the same file CAS lock, and keeps current paths, unknown folders, symbolic links and staged files younger than 24 hours. A CAS that reuses an old file is verified again under the same lock, so a cleanup race cannot commit a missing path. A store without a lock or a checked CAS does not enable sync file cleanup.

Each cleanup batch checks at most 5,000 folder entries and deletes at most 20 files; kept, unknown and link entries also advance the cursor. The same owner continues across batches, and a reopen rescans safely, without keeping folder handles or dropping delete history by local time. The Host reuses the document adapter within the current authorization lifecycle to keep the cursor, and the cache still re-checks the account and path authorization each time. The folder listing is reused within one batch, so the whole parent folder is not re-read for each child folder processed.
