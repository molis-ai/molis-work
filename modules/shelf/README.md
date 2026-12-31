# Personal Shelf

Keeps personal copies of materials, the results of processing them and the local clipboard history. Editing a copy leaves its original and its import hash intact.

Package name: `@molis-ai/molis-work-module-shelf`. Internal workspace package, used through the repository build and Host assembly.

## A typical call

The Host passes the file client for `<Home>/plugin-files/system.shelf/` and its root to `openShelfService`. The [file declaration](src/surface/owner-files.ts) covers `catalog.json`, `files/` and `jobs/`. Startup only clears `jobs/`. Shelf runs as the platform part `system.shelf` and serves `/api/platform/shelf/…`.

Read the catalog synchronously and await each change. For example, after `const item = await store.admit({ filename, bytes })`, call `await store.runJob({ recipe: "extract_text", item_id: item.item_id })` to extract text from the copy and file the result.

## Where to read the code

The public entry point is [src/index.ts](src/index.ts).

| File | Purpose |
| --- | --- |
| [src/service.ts](src/service.ts) | `ShelfService` exposes device preferences, snapshots and the operations below |
| [src/catalog.ts](src/catalog.ts), [src/catalog-shape.ts](src/catalog-shape.ts) | Catalog shape, document storage, active-job registry, read/write entry (`createCatalogAccess`), device preferences, and operations on existing copies |
| [src/admissions.ts](src/admissions.ts) | Admission (files, folders, text, links, samples, reusing results), initial seeding (`initializeShelfFiles`), and clipboard history |
| [src/jobs.ts](src/jobs.ts) | Jobs: plan, stage, generate/extract, commit, record failure, and cancel |
| [src/readable.ts](src/readable.ts) | Who can read an item (this device, a model), from the platform's own readers, and why an action cannot take it: the one check behind the bar, the recipe editor and the jobs |
| [src/copy-tree.ts](src/copy-tree.ts) | Safe tree paths, read-only freezing, content hashes, and checking the original before a job starts |
| [src/material-use.ts](src/material-use.ts) | What became of each picked material: which failures leave one file out and which stop the run, the reasons as dictionary keys, and the minimum an action needs |
| [src/run-progress.ts](src/run-progress.ts) | Tells the page that started a run which material it is on; nothing is stored |
| [src/extract.ts](src/extract.ts) | Extraction Markdown/names, OCR Markdown, sample PDF generation, and website capture representation |
| [src/sync.ts](src/sync.ts), [src/sync-data.ts](src/sync-data.ts), [src/file-gc.ts](src/file-gc.ts) | Sync owner projection, portable validation/content codec, and bounded local/sync garbage collection |
| [src/action-schema.ts](src/action-schema.ts), [src/errors.ts](src/errors.ts) | Browser-safe schemas/helpers (`editableFile`, `shortcutOutputName`, `clipLabel`) and `shelfErrors`, hashing, IDs, and intake buffer guards |

## Integration and boundaries

Shelf adds its preamble once per recipe request. Recipe instructions are internal: edits in Settings › Shelf are stored as a `ShelfShortcutAction` with `replaces` and used only when run from Shelf. Each request carries the chosen `option`; custom words also carry `choice_requirement` (that option in English) to fill gaps. `POST /jobs` reads the currently saved words; `shelf.recipe.try` runs unsaved words and files nothing. Editor defaults (`shelf.recipe.*.method`) mirror `methods/*.md` in the reader's language—update both together.

The platform keeps original paths through `claimOriginal`. Shelf keeps them out of model inputs and responses. It verifies per-item hashes through `materials.readOriginal` before starting a job. A folder job reads only files in the import manifest and checks their digests. Extra files cannot become model inputs.

Catalogs accept only the current format and item/job/clipboard shapes (wrong versions or missing fields are refused untouched; single-item job input may still accept `item_id`). Local catalogs require `replication: null`; personal catalogs receive atomic file CAS via `ShelfSyncOptions`. The catalog holds the items and jobs, device settings in `settings`, and revision numbers and request receipts in `preferences`.

`replica()` applies only to the personal space: each material, result, and finished job is an independent key, with bodies, binaries, and folder manifests carried via the shared content codec/R2. Local catalogs, original paths, clipboard, runner settings, run receipts, and in-flight jobs never upload. Files validate and write to immutable version locations before an atomic catalog swap; failed conditions leave originals untouched, and frozen upload packages preserve bytes queued for confirmation. Remote deletes remove only the business locator (shared sync history handles version recovery). Temporarily unavailable originals stay queued while other materials proceed; running jobs refuse replacement and never auto-resume or re-seed on recovery.

`POST /items` reads a website only when the request contains just `text` and the trimmed value is one HTTP(S) URL. Mixed text, explicit file metadata, sensitivity flags and `capture: false` suppress automatic lookup. `ShelfMaterialPorts.readWebsite` supplies the title, link and Markdown. Direct local HTTP loopback fetches use `materials.readLocalPage` (S-44); LAN, HTTPS loopback, and Host-port URLs save only the link. Workbench pastes use `materials.readSource` (D-19), preserving HTTP status codes; offline or missing ports save only the link, and proxy errors report remediation. Async admission passes `ShelfExecutionControl`, admitting nothing on cancel/revoke and re-checking clipboard sources before write. General HTML parsing stays in the Host.

Text extraction uses the same port's `extract`. `reads(file_name)` queries `services.materials.extractors`, and `imageTextAvailable` reflects local OCR support. `admitFile` prepares PDF previews asynchronously and re-checks authority before committing; lower-level `admit` writes an already authorized copy and preview in one file-client write. Without an extraction port, Shelf reads plain text only (32 MiB limit) and starts no processes. OCR language choice, per-line "to confirm" marks, and incomplete-extraction notes live here.

`shelf.subject.read` (`shelf:read`) reads text, Markdown, links, and web pages; for PDF/Office it directs callers to `shelf.documents.read` (`shelf:read` + `materials:read`, S-39), which extracts via the materials catalog, honors cancel, and reports why extraction failed. PDF previews are display/search-only; Office files get none (`GET /items/:item_id/text` reads via `shelf.documents.read`). Both actions support `subject_id`, `page_size`, `next_cursor`/`cursor`, and `truncated: true`. Sensitive items remain refused for AI (C-03), reference-only items never read originals, and images are not auto-OCR'd.

Explicit artifact reception supplies `artifact_source` to `admit` (stable project + version; unresolved `project_path` stays empty and grants no authority). Re-receiving the same `(project, artifact, version)` returns the existing copy, unhides it if hidden, and keeps edits; fingerprint conflicts or missing files fail explicitly. Deleting a project keeps received copies on the shelf (decision 2026-10-26, BL-680); on snapshot read, [the Home part](src/surface/part.ts) queries `services.projects.exist` to attach transient `origin_project_deleted` so the UI displays "Project deleted".

Workspace dependencies: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-host-base`, and `@molis-ai/molis-work-plugin-sdk`. The Host injects the file mutex via Storage ports, avoiding a direct Storage dependency.

## Local development

```bash
pnpm --filter @molis-ai/molis-work-module-shelf typecheck
pnpm --filter @molis-ai/molis-work-module-shelf build
node scripts/run-tests.mjs tests/shelf-plugin.test.ts
```

## Development requirements

- Owns: the personal shelf: material copies, runs over them, hashes, organizing extraction results, and clipboard history.
- Does not own: project Goal facts, Artifact versions, the desktop wheel and hotkeys.
- Public entry: `@molis-ai/molis-work-module-shelf` (`src/index.ts`, `./board-specimens` for dev catalog specimens, exported through `dist`; do not import from inside `src/`) and the platform-part surface export `@molis-ai/molis-work-module-shelf/surface` (`src/surface/index.ts`, which carries the actions, prompts and `/api/platform/shelf` UI of `system.shelf` and is assembled by the Host and the Workbench); contract entry `@molis-ai/molis-work-contracts/platform/plugin` (Shelf's own contract is this package's `@molis-ai/molis-work-module-shelf/contract`, `src/contract.ts`, owned by this package since PG-111; the contracts package has no Shelf subpath).
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-host-base`, `@molis-ai/molis-work-plugin-sdk`. Direction: depends only on contracts/modules, contracts/services, host-base (`homeSlot`), and plugin-sdk (execution lifecycle); does not import another Module's implementation or Store ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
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

`snapshot()` returns visible materials and results, running jobs, clipboard history, device settings and `image_text`. It computes each item's `readable` flags from the available readers. `system.shelf` implements `ShelfAiPorts` through `services.model` and `services.materials` in [part.ts](src/surface/part.ts). After the model returns, `beforeEffect` checks the job and its authorization again. Original files are checked once before the job starts. For AI changes, also run `tests/shelf-ai-host.test.ts` and `tests/shelf-actions.test.ts`.

Project recycle check: personal Home content is independent of projects; the sync adapter reports no project-owned unsettled content while still validating account and format.

Unknown forward-compatible fields synced from newer versions are preserved in `synced_extras` (`sync-data.ts`) and re-emitted on `read` without exposing them to UI/actions/models; local-only fields (`sensitive`, paths, receipts, settings, clipboard) in synced payloads are refused.

An Agent's edit keeps the version it replaced until the next edit, at most 30 days, so the person can take it back (`shelf.items.restore`); what an Agent just put on the shelf is taken back with `shelf.items.discard`, a true delete that refuses once the copy changed. True deletes (C-08, decision 2026-12-21) have no local undo: after catalog commit they remove `files/<item_id>` (including missing/damaged files) and propagate to sync (CAS failure leaves the copy intact). Both local and sync modes run bounded orphan GC (leaving versions read by active runs alone): local mode cleans on `initialize()`, delete, and `collectGarbage()`; sync mode cleans staged files older than 24 h under the checked file CAS lock (re-verifying reused paths; keeping current paths, unknown folders, and symlinks). Each GC batch scans at most 5,000 entries and deletes at most 20 files, advancing a reusable cursor while reusing the Host document adapter within the active authorization lifecycle.
