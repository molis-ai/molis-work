# Plugin Sync Integration (Personal Space Local & Cloud Sync)

All stateful plugins store data in their own partition library (`<partition>/libraries/<plugin_uuid>.db`) with zero built-in vs. third-party split. Cloud sync namespaces are keyed strictly by `[plugin_uuid, collection_id]` (zero runtime `publisher_id`, `publisher_signature`, or plugin version locks), payload decoding follows Postel's Law (tolerant reading of unknown fields), storage quotas come dynamically from the sync server (`GET /v1/quota`, no hardcoded client 100 MB ceiling), and large binary payloads stream via `BlobHandle` / chunked R2 projection. Newly enabled plugins join sync by default with event-driven scheduling and idle backoff.

`SyncReplicaAdapter.hasProjectChanges(projectId)` is an owner's read-only check for unsettled content belonging to a project—covering pending local changes, frozen uploads, and retained conflicts (including waiting dependencies). Deleted keys must still map to their owning project without misattributing other projects. Missing ports or unknown ownership must report unsupported/unavailable rather than returning `false` to fake a clean sync; this check never confirms an upload or authorizes deletion. SQLite owners project ownership through trusted `belongsToProject(key, projectId)` without shared storage guessing keys or reading cross-owner tables.

The stack includes public contracts, incremental adapters, Runtime discovery wiring, SQLite persistent queues, space sync settings, and isolated Rust Worker/D1/R2 end-to-end coverage (off by default; trusted Host configures canonical HTTPS origins or explicit localhost debugging). Do not treat a Manifest declaration alone as a production launch commitment.

## What Plugin Authors Provide

In a personal Home, trusted Host activation provides `context.sync` (`spaceId` / `assertActive`); local-only spaces and bare runners do not, and authors must never substitute it from business input. `start()` returns `sync: [{ collection_id, replica, content? }]` fulfilling the collections declared in the Manifest. Undeclared or duplicate collection implementations fail startup; missing implementations stay unavailable. `bindRuntimeSyncCollection` checks only enabled installations, invalidating stale handles across content replacement, disable, restart, reinstall, or revocation (including before and after async waits). See `examples/personal-sync-plugin/README.md`.

### JSON Document Owners (`createSyncDocument`)

JSON owners can use `createSyncDocument`, keeping business data and technical sync journals in one conditional-replace document with explicit `validate / observe / read / apply`:

- `observe` returns stable keys and complete content tokens (changes outside previews must still change the token).
- `read` returns frozen portable content—never a lone reference to a mutable or deletable file.
- `apply` validates, stages immutable bytes, and updates the catalog atomically; never executes tasks.
- All writes go through `update` with atomic underlying CAS (no sidecar logs); CAS conflicts fail explicitly without re-running side-effecting callbacks.

### Manifest Declaration & Tolerant Reading

Manifest optionally declares `sync: { protocol_version: 1, collections: [{ id, title, schema_version, requires }] }`. A collection is a user-meaningful business asset, not a raw SQL table. `requires` references other collections in the same plugin (no missing, duplicate, or cyclic dependencies). Structural dependencies such as folders belong in the same collection as their documents.

- **Namespace:** `[plugin_uuid, collection_id]` only. `schema_version` is the plugin's own payload format tag and does not enter the namespace or sync selection; incompatible formats ship as a new plugin with a new UUID.
- **Tolerant manifest parsing:** `parsePluginSyncDeclaration` and `expandPluginSyncSelection` read known fields and ignore unknown keys at install time (surfacing build-time `unknown-sync-field` advisories via `manifestAdvisories` without blocking install). Invalid known fields (empty collections, duplicate IDs, missing/cyclic dependencies) are still rejected. `cascade_children` is host-only for the project catalog and ignored in plugin manifests. Dependency expansion never grants permissions or auto-selects newly added optional collections.
- **One-way tolerant receiver decoding (`D-03`, `SLIM-08`):** decode incoming objects with SDK `readFields(value, fields, invalid)` and SQL rows with `readRow(value, columns, invalid, badCell?)`. Missing or `undefined` named fields fail (`null` counts as present); unknown extra fields are ignored. Both return fresh objects containing only named fields—comparisons, saves, and readable conflict copies use only that return value, while unreadable copies (where `readReceived` throws) are kept verbatim as unapplied conflicts for user inspection. Newer receivers still reject payloads missing required fields unless an explicit default rule is registered in `docs/system/CONTRACT-CHANGES.md`. Note that editing and re-uploading an asset on an older client drops fields that client did not recognize.

### Synced Tables and Columns Are Additive-Only

Only **add** synced tables or columns—never rename or drop them. New columns must be nullable or define a `DEFAULT`. Devices running another version preserve unknown columns and send them back; columns absent from a remote copy retain the local value (or take the column `DEFAULT` on new rows; a `NOT NULL` column without a `DEFAULT` turns that row into a user-resolvable conflict). To change a column's semantics, add a new column and stop writing the old one. Truly breaking changes ship as a new plugin UUID.

### Content Chunking, Queues, Conflicts & Local Protection

- **Content codec (`createSyncJsonContent`):** projects owner-declared portable JSON fields and bytes into 1 MiB content chunks with full manifests (`project / restore` never scan arbitrary tables or Home files). Mismatched formats, spaces, assets, lengths, or SHA-256 digests fail before touching owner transactions.
- **Queues & retries:** `next({ excludeKeys })` keeps quarantined items out of the forward queue without deleting the sole local copy. `receive(event, { retry: true })` supports authorized explicit retries and bounded transient replays (up to 20 retries per round without stalling healthy assets, never moving cursors backward or overwriting newer heads).
- **Acknowledgements:** `acknowledge(key, operationId, revision)` confirms only the matching frozen operation and its captured sequence prefix, preserving subsequent local edits and never advancing the collection pull cursor globally.
- **Conflicts & recoveries:** `inspectConflict`, `recoveries`, `inspectRecovery`, `resolve`, and `restoreRecovery` verify exact revisions and conflict state (`createSyncConflictState`) inside the same transaction. Web confirmations must return the exact `state` previously displayed; subsequent local edits invalidate stale confirmations. Sync history never grants execution authority.
- **Errors & waiting dependencies:** define errors with `defineErrorCodes` and throw `ActionError` (never custom cross-layer subclasses). Signal missing related assets via `details: { sync_waiting: true }`. Known transient byte unavailability maps to `plugin.sync_unavailable` (no raw paths or private diagnostics) without quarantining the asset.
- **Local payload protection (`SyncLocalProtection`):** sensitive owners seal pending, conflict, and recovery payloads via `createSqliteReplica(..., { protection })` and `SyncRegistration.protection` using Host-injected `createLocalPayloadProtection` (AEAD backed by `SecretStore`). Protected mode rejects plaintext or decode failures with zero silent downgrade; lost/replaced keys block read/write rather than overwriting protected data.
- **Portable context relations:** trusted owners use `ContextHistoryReplication` (`createContextHistoryReplication`) to replace same-source relation history atomically inside one transaction; plugins never execute raw Ledger SQL or replay actions from history.
- **Attention entries:** owners list `ATTENTION_SYNC_COLLECTION` in `sync.collections` (see [partitions.md](partitions.md#attention-entries-items-waiting-on-the-person)). Incoming entries never lower local revisions; user handling syncs separately under `system.attention` and restoring never executes or decides anything.
- **External AI sessions:** managed locally by `horizontal/sessions`—raw transcripts are read on demand under authorization and are excluded from personal space sync ([External AI Sessions](../../docs/horizontal/sessions.md)). Old Work session/handoff sync has been removed ([Changelog](../../docs/releases/CHANGELOG.md)).

## Space Policy, Device Toggle & Quotas

- **`SpaceSyncPolicy`** belongs to `spaceId`, binding `(plugin_uuid, collection_id, schema_version)`. Missing, disabled, or format-changed selected collections keep the round explicitly incomplete without advancing last-success timestamps; healthy collections continue syncing and user selections are preserved for review. Dependency closures are verified before saving policy (never auto-checked). Local spaces never upload.
- **Device auto-sync (`sync/device.json`):** stored per device in the account Home, never uploaded as shared policy. First entry into a personal space asks the person before starting background transfers. Signing out or switching back to a local space cancels in-flight sync immediately. Plugins never maintain their own device sync toggles.
- **Server-driven quotas & R2 blobs:** quota is read from `GET /v1/quota` and enforced atomically in D1. `next({ deletionsOnly: true })` emits tombstones even when full without clearing the upload queue or blocking downloads. `SyncBlobReference` carries exact SHA-256 + byte size (never file paths); uploads reserve in D1 and transfer in fixed 4 MiB chunks to private R2 (bounded per-round attachment budget with preserved prefixes; late writes after sign-out/account switch are rejected).
- **Real Host authorization:** re-checks policy, account, project permissions, lifecycle, and implementation availability before and after async waits; configuration is never authorization.

## Built-In Owners, Project Replicas & Local Copy

- **Unified registration:** built-in plugins expose `sync` factories in `registration.ts` (`builtinSyncBindings` matches Manifest collections 1:1; Host derives all registrations from the single catalog with no hand-maintained allowlists). First incoming content may enable a never-installed plugin, but never re-enables a plugin the user explicitly removed.
- **Fixed v1 baselines:** sync journals, edit high-watermarks, and policy caches live in each owner's v1 schema (no `ALTER` or runtime migrations during pre-release). Plugins interact only with Storage's public replica ports.
- **Project replicas (`ProjectReplicaDefinition`):** declare `assetKind`, tables/columns, `beforeClear` (pre-delete transactional guardrail protecting active runs/commands—e.g. Coding preserves active execution and never imports runtime bindings or execution grants), `restore` (merges only same-transaction local state), `contentRefs` (exact verified blob refs for Feed/Signal re-encrypted under destination Home keys), `prepareUpload` / `prepareUploads`, and `journalUpdateCondition`. Missing target projects are created only after full pure validation succeeds.
- **File-backed Home owners:** declare `scope: "home-document"` with atomic file CAS and access companion files exclusively via `storage.files` scoped by Manifest `owner_files` (unsafe links/special nodes are rejected; never import `node:fs` directly). Shelf uses this model.
- **Aggregate owners (`createAggregateReplica`):** Goals, Form, Dataset, PPT, Lingguang, and Images use explicit portable field lists, child ordering, semantic validation, and high-watermark revisions (`images.jobs.list/get/cancel/start@1` allow `connection_id: null` on restored terminal records without fabricating connections).
- **Host lifecycle admission (`withMutation`):** normal receives, retries, conflict resolution, and recovery restores share one reservation boundary; closed commit callbacks reject late writes. Project deletion/restore goes through `ProjectDeletionService.admitSync`.
- **Offline deletion undo & bounded maintenance:** `local_delete` / `retainLocalReplicaSnapshot` retain full preimages atomically so un-uploaded deletes can be undone offline; optional `maintain()` runs bounded cleanup inside cross-process locks without deleting sole un-uploaded originals.
- **Local project copy (`ProjectCopyOwner`):** uses `previewProjectCopy`, `projectCopyIdentities`, `createProjectCopyJournal`, and `executeProjectCopy` as an independent local copy port (never widens cloud `replica()` admission). Yields every 20 commits to re-check revocation; failed or revoked copies roll back cleanly without publishing partial projects.

## Verification

Run `node scripts/run-tests.mjs tests/plugin-sync-foundation.test.ts tests/personal-sync.test.ts tests/personal-sync.e2e.test.ts`. For real WASM/D1 Worker tests and boundaries see `apps/sync-worker/README.md`.
