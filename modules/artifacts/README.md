# Artifact identity and versions

Stores two sets of fixed versions: the Artifacts library (versions that people want to keep and reference) and process items (data handed over between plugins). Each carries an identity, a version, a content reference, a privacy scope and producer information, so that they can be referenced and read precisely.

Package name: `@molis-ai/molis-work-module-artifacts`. It is an internal workspace package, used through the repository build and Host assembly.

## A typical call

ArtifactsModule (the Artifacts library) and ProcessItemsModule (process items) publish and read through query/commands. Every version has its own `version_uuid`, and everything outside the Artifacts library references it by that. `artifact_id` (the artifact line) and `version` (which version number) are used only for display and grouping. Every version in the Artifacts library is a reference to a body: a version a plugin stores itself has only an index row here and is rebuilt from its owner. For a file the person imported and a version restored from a work asset package, the Artifacts library itself puts the body in the Home's blob store. Only process items store normalized opaque JSON in the row.

## Where to read the code

The public entry is [src/index.ts](src/index.ts). Production callers use the package name or the subpaths declared in package.json; the links below are for locating the implementation and are not examples of deep imports.

| File | Purpose |
| --- | --- |
| [src/index.ts](src/index.ts) | ArtifactsModule, ProcessItemsModule |
| [src/service.ts](src/service.ts) | Identity and version write rules |
| [src/content.ts](src/content.ts) | Opaque content handling |
| [src/repository.ts](src/repository.ts) | Records and queries |
| [src/replication.ts](src/replication.ts) | The portable protocol, validation and atomic restore of fixed versions embedded in the personal space |
| [src/replication-journal.ts](src/replication-journal.ts) | The owner chooses the business tables and stable identifiers; the Host injects the generic transactional queue operations |
| [src/library-bodies.ts](src/library-bodies.ts) | Bodies the Artifacts library stores itself and imported originals over 6 MB: asset ids (`libraryBodyUuid`, `libraryOriginalUuid`), how the assets are registered, and taking turns for writes to the same artifact line |
| [src/owner-versions.ts](src/owner-versions.ts) | Index rows for versions an owner stores itself: the registered content and the artifact line id are computed from the owner's fixed version; rebuilt from the owner, not synced |
| [src/sync-content.ts](src/sync-content.ts) | Encoding for Artifacts library sync: an artifact line carries the bodies and large originals the library stores itself as attachments; on read it checks the digest and size, and on receipt it stores the body first and then writes the row |

To see how it is assembled, read the existing caller [plugins/native/goals/src/plugin.ts](../../plugins/native/goals/src/plugin.ts).

## Integration and boundaries

The `text_available` of an import receipt is derived only from the body of this fixed version. A saved original may have no body (audio and video save only the original and are not transcribed into a body); consumers must use it to judge whether they got a body. A retry after a failure still goes through the same import, and the same body version is reused (QEA-27/28).

The `warnings` of `artifacts.import.file/external` are `OwnedTextRef[]` bound to the Workbench dictionary, and the page translates them when it shows them. An imported fixed artifact writes `IMPORTED_DOCUMENT_SCHEMA_VERSION` (1), and warnings in the body store only keys and arguments. Before 1.0 there is no old format to support. For acceptance see [QEA-79/80](../../specs/quality-experience-audit/spec.md#第三十四批导入警告按显示语言呈现固定版本保留原文qf-15).

The platform does not interpret a plugin's custom payload, and it does not invent an Artifact from an old string. The personal scope is the default path, and Team sharing needs authorization. Without a compatible consumer, the data can still be read as opaque data.

Personal sync packs all fixed versions by identity: process items carry their content, and the Artifacts library carries only the versions with a body it stores itself (references), with the body as an attachment. `createArtifactReplication` and `createProcessItemReplication` reuse the same private version engine and read and write the combined `artifacts` / `artifact_versions` tables by `visibility` (`'library'` / `'internal'`) (D2-01). Process items do not enter the Artifacts library through sync. `validateArtifactReplication` / `validateProcessItemReplication` let the trusted Host validate the full content before it creates the target project; validation itself writes no database. The two collections each choose, each have their own log and cursor, and do not guess an overwrite from a list of producers.

For artifacts, `createArtifactSyncContent` makes the bodies the Artifacts library stores itself and the imported originals over 6 MB into attachments of this sync event (private R2 references). An artifact line always travels this way; a row without a body it stores itself does not travel. Process items carry the whole body through the shared JSON/R2 codec. In the end everything goes back to this owner's transaction to be restored. The body of the same version, the source identity and the history time cannot be overwritten. An archive or unavailable change goes through an owner command and records an event. External content references and device file/blob links are still refused. A complete aggregate is at most 100000000 bytes, and network metadata is still limited to 512 KiB. A restore does not install or start the producer and does not add approval for a fixed plan. The database send/receive cursors and the queue still belong to the generic sync layer. This Module sends no network requests and does not interpret a plugin's private drafts.

The Local Host assembles the database and the collaboration ports. Cross-Module collaboration uses public Contracts and does not deep-import an implementation from another Module. For the full dependencies see [package.json](package.json).

## Local development

Run the commands below in the **repository root**, with Node.js 24+ and the pnpm the repository configures. For first-time setup, run `pnpm install --frozen-lockfile` and `pnpm build`; after that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-module-artifacts typecheck
pnpm --filter @molis-ai/molis-work-module-artifacts build
```

Examples of existing behavior and regressions: [artifacts-module.test.ts](../../tests/artifacts-module.test.ts). After the build above, run:

```bash
node scripts/run-tests.mjs tests/artifacts-module.test.ts
```

Read the inputs and assertions in the test to see how to attach, what results come back and the error branches.

## Development requirements

- Owns: the identity, version, type, content reference, scope and source of the Artifacts library and process items.
- Does not own: plugin implementations, cross-object relations, transport receipts, plugin private drafts.
- Public entry: `@molis-ai/molis-work-module-artifacts` (`src/index.ts`, exported through `dist`; do not import into `src/`); contract `@molis-ai/molis-work-contracts/modules/artifacts`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk` (takes only the whole-character truncation of `whole-units`, the same rule as other layers). Direction: it depends only on contracts/modules, contracts/services, the kernel and the public SDK, and imports no other Module's implementation or Store ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - The Repository is assembled only inside the package. The Modules, service/query/commands of artifacts and process items offer no `repository` member; callers publish and read fixed versions through the business services.
  - Errors are declared and thrown by this package as the shared `ActionError`, and the Host injects no error factory. The current codes, messages, details and response classes stay with the owner.
  - Replaying the same thing for the same artifact line and the same version number is idempotent, and different content cannot overwrite it. No canonical head is kept.
  - Every version in the Artifacts library is a reference (batch 111-3b): either a version the owner stores itself or a body the Artifacts library stores itself. The create-table constraint of `artifact_versions` lets only process items (`visibility = 'internal'`) store content in the row, and an artifact registered with inline content is refused with `artifacts.artifact.content_invalid`.
  - Without a compatible consumer, it can still save, sync and replay.
  - A version's producer (`actor_id`, recorded as `created_by`) and its ownership (`owner_actor_id`, defaulting to the producer) are separate. In a Home assembled with `homeOwner`, personal artifacts always belong to that person: an identity that was stored under some actor is read as the person's, with no migration. Writing a different owner on a personal artifact fails with `artifacts.artifact.owner_invalid`. `team_project` and process items do not apply.
  - A `team_project` version can be registered only when the person explicitly shares it in a plugin or a Team plugin has been authorized.
  - The event log (the `events` table) belongs to storage. Event appends and read cursors both go through `appendEvent` and `eventCursor` passed in at assembly (the Host passes storage's log functions). The package has no SQL for `events`, and the `table-owners` guardrail of `pnpm health:check` guards this.
  - After an artifact or process item version is written, observers in this process that watch the same database file are notified (`onVersionStoreWrite` in `committed.ts`, W4-09). When the write happens inside a transaction someone else opened, the notification waits until that transaction ends (commit or rollback), and the observer reads the log itself to judge whether anything is new. Writes by other processes are not notified; the observer's low-frequency fallback read picks them up.
  - An open project database has only one artifact service. When the project Runtime opens a database, it opens a pair of `ArtifactsModule` and `ProcessItemsModule` with `projectVersionStores(options)`. The Host's actions, the plugin platform and the hosts of installed plugins all take writes from the Runtime through this pair, and the event append, `homeOwner` and the check of declared types are wired once. This package does not cache per database. A caller that opens a database of its own to read or restore opens a pair of its own with it. The `declared` check passed in at restore is the only one allowed to accept a producer that this project has not installed (S-81). `new ArtifactsModule(` appears in the source only in this factory (`tests/project-version-stores.test.ts`).
  - A plugin reading artifacts it produced itself (`content` on a version it produced) uses the same identity rule as process items (`ownsRecord` in `plugin-operations.ts`). The record's `producer_plugin_id` and `producer_binding_signature` must both equal the plugin UUID in the caller's Manifest (the binding the platform stamps on every version is the producer's UUID, decision 70). A record whose binding is not this UUID cannot be read and is refused with `artifacts.plugin_denied`. The type names of the Artifacts library are likewise borrowed only from versions whose binding is the producer's UUID (`apps/local-host/src/artifact-display-words.ts`). A personal version of a process item also compares the owner (the actor who recorded it), while a personal version of an artifact belongs to the Home's person and does not compare the recorder. The identity comes from the call context, not from the input.
- Run after a change: `node scripts/run-tests.mjs tests/artifacts-module.test.ts tests/artifacts-actions.test.ts tests/plugin-artifact-client.test.ts tests/personal-artifact-owner.test.ts tests/plugin-platform-composition.test.ts tests/security-invariants-process-items-sync.test.ts`
- Related handbooks: [docs/modules/artifacts.md](../../docs/modules/artifacts.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Responsibilities and integration notes](../../docs/modules/artifacts.md)
- [Architecture and current implementation index](../../docs/SSOT-MATRIX.md)

The notes above track the scope of the architecture implementation. Current behavior is defined by this package's public entry, its callers and the matching tests.

"Referenced by" groups the plugins that declare link kinds (Manifest `artifacts.links`). For inputs, outputs and proposals, the declaring plugin's `link_subjects` action gives the name and the open location under the current caller's identity. When it cannot give a name, only the object id is shown, and other references that are not recognized are still counted. The platform artifact UI consumes this model, while the facts and permissions are still managed by their own owners.
