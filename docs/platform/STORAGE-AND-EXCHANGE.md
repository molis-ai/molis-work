# Storage and Exchange

## 1. Storage

The storage service provides the technical ports for SQLite (WAL with `synchronous=NORMAL` everywhere and idempotent `CREATE TABLE IF NOT EXISTS` table creation, with no runtime version refusal and no in-place upgrade engine), the filesystem, blobs, transactions, and backup and restore. Home-level persistent tables are gathered into **4 blocks** (`HOME_BLOCKS = ["home", "observation", "search", "sync"]`), plus `projects/catalog.db`, `server/server.sqlite`, each partition's main database `<partition>/molis-work.db` and each partition's plugin databases `<partition>/libraries/<plugin_uuid>.db` (the personal space is at `projects/personal/` and has exactly the same layout as an ordinary project). Each Module and plugin keeps its own Store and schema logically separate; sharing a SQLite process does not allow queries across Stores.

- A plugin database is `<partition>/libraries/<plugin_uuid>.db`, and its file name depends only on the plugin UUID. It uses WAL with `synchronous=NORMAL` and idempotent `CREATE TABLE IF NOT EXISTS` initialization, with no version lock and no upgrade step. It opens lazily by key and closes when idle. The database file and its `-wal`/`-shm` files must never be symbolic links.
- A Module owns the business meaning of its tables and fields.
- A plugin's private Store must not become a query interface for other plugins.
- Writes across owners use local transactions, idempotent Events and compensation; a durable outbox is a later goal.
- Secrets are stored only as secure references; logs, Artifacts and ordinary databases never keep plaintext.

### 1.1 Data lifecycle rules

| Case | Business data (each owner's databases) | Derived data (system search index) |
| --- | --- | --- |
| Home isolation | Each database follows the Home that opens it (`openHomeSqliteDatabase(home, name)`; project database paths are derived from the trusted Home and the `project_id`). Different Homes share no databases, keys or indexes | `{home}/search/search.db` belongs only to this Home |
| Structure initialization | Before 1.0 there is zero migration, zero compatibility and no in-place upgrade chain. The 4 unified Home blocks (`home/home.db`, `observation/observation.db`, `search/search.db`, `sync/sync.db`), the partition main databases and the partition plugin databases all create their tables with idempotent `CREATE TABLE IF NOT EXISTS`. There is no runtime `user_version` refusal and no dormant upgrade engine. The safety floors are kept strictly: [`C-11`](PLUGIN-PLATFORM.md#safety-floors-c-01c-12) space ownership, `C-03` protection against linked paths and the `C-12` exclusive write lock. The catalog database `projects/catalog.db` keeps its `catalog_meta` ownership check and its required-table check | When it is missing, damaged or has a mismatched structure, it is cleared and rebuilt, never migrated |
| Backup and restore | `molis-work home snapshot` (online while the Host runs, offline otherwise) and the offline `molis-work home restore` (`C-12` exclusive write lock, no `--recover` lock engine). Replaced content goes to `<Home>/restore-originals-<op>`. The catalog database stores no absolute paths, and encrypted content needs its original key | May be restored with the backup, or may be missing: the next query catches up or rebuilds from each source's version |
| A plugin is disabled in a project | Data is kept, actions are unavailable (`actions.plugin_disabled`), long-lived grants are kept | That source's index content is deleted; after re-enabling it is rebuilt from the owner's data |
| A Runtime plugin is uninstalled | The install record is set to uninstalled. Unless asked to keep it, the Host deletes the plugin's private storage (`retain_private_data` keeps it). **Uninstalling and reinstalling never clear the long-lived grants in the Unified Permission Service** | Once the source leaves the catalog, its index content is deleted |
| Deleting a project | The settings page and MCP's `project_delete` use the same Host deletion service. It refuses while a terminal is still alive, releases the project's runtime environment, then deletes through the catalog. Terminals and runtime environments live in the resident Host, so stdio MCP hands the deletion to it when a resident Host exists, and otherwise deletes with the same service itself. The project database folder is staged, then deleted, and a receipt is kept. The receipt also records one step for each registered data owner (`project_deletion_steps`). After the catalog commits, each owner clears the data it keeps by `project_id`: every stateful plugin clears its own partition database by `databases.partition`, and the Host and the platform modules clear the project's rows in `home/home.db` / `observation/observation.db` / `search/search.db` (Characters, Artifacts originals, judgment rules, Plugin Studio, assistant work, Mainline, the home page arrangement, Knowledge, imported originals, conversation attachments, connection bindings, automation suggestions, Observation, Blueprints, the partition platform's due entries, overview and evidence retention, Evaluation, external sessions, Prologue conversations (`agent-sessions`, deferred only when deleted offline without a resident Host), memory and the search index). If a step fails, is postponed by its owner, or its owner is not in the finishing process, the receipt stays pending with the error; retry with the same delete request, and a running Molis Work (the Web service) finishes it at start and while it runs. **Not yet cleaned**: the encrypted content in Feed's evidence store that is content-addressed and shared across the whole Home (see the next row) | All of the project's index content is deleted (a running Host deletes it directly in the owner steps; otherwise the next query catches up once the project is not in the catalog and no runtime environment is open) |
| Deleting a Feed source together with its local history | The source's Items, Materials, pull records and failure entries are deleted from the project database. The encrypted content in the Home evidence store (`{home}/security/evidence`), which is content-addressed and shared across the whole Home, and the records SEL saved in the project database for each pull, are cleaned in the same deletion. Only content that no Material or pull receipt of any project references is deleted; if any project database cannot be read, everything is kept (the event `feed_source.history_released` records the result). Deleting a whole project does not take this path; its content stays in the evidence store | Not affected |
| Uninstall with `--purge` | Clears the Home-level databases in the Home store registry (installed plugins' databases join it through the ledger), `search` and the discussion database `server/server.sqlite` included, and the person's projects. Needs a second confirmation | Deleted with them |

Derived data is only a rebuildable cache. It is never read as a business fact and never written back; business facts are always read through the owner's actions.

### 1.2 Space ownership

Ownership and sync state are kept apart. `StorageSpace` names a space by `spaceId` and tells the kinds apart with `kind: local | personal | team`; it never mixes `-1/0` into project or team IDs.

- The root Home's `storage-space.json` sets up local ownership the first time; existing data stays in place. Signing in never relabels, migrates or uploads existing data.
- The personal space ID is derived from the Auth issuer, the applicationId and the stable userId; names, emails and local paths play no part. A personal Home is at `{root}/spaces/{spaceId}`. Signing in again with the same account reuses it; different accounts share no databases, attachments, keys, indexes or Host caches.
- The project catalog, managed project databases and plugin databases opened by `openHomeSqliteDatabase` keep exactly one `molis_storage_space` row. A conflict refuses to open and never overwrites ownership. Assets and their versions inherit the space through their Store or project, instead of copying an editable field into every business table. Other files and private Stores inherit it through their Home; not every SQLite file gets this table.
- The Host injects `ProjectRecord.spaceId` into the project module. Standalone exchange references use `SpaceAssetRef {spaceId, owner, assetId, projectId?}`; an assetId or a projectId alone is not enough to address something across spaces.
- Web `/api/spaces` returns the current space and the spaces that can be chosen; the account menu switches explicitly among the local space, the personal space and any authenticated team space where the member holds active access. The server decides personal and team ownership only from verified Auth membership and Billing seat state and never lets the front end name the owner by userId. Per-project team access roles and member-scoped team workbenches are held by [S-team-project-access](../system/security-invariants/S-team-project-access.md) and [S-team-workbench-ownership](../system/security-invariants/S-team-workbench-ownership.md).
- Switching account or space disconnects old page connections and stops any personal Host that no valid session still uses; the same Home can be opened again only after it has finished closing. The internal MCP gateway must hold the control token of the matching Home, and the personal space must be open in a valid signed-in session. Standalone CLI and MCP still use their configured Home by default and do not follow any browser switch. When a terminal starts, the Host fixes `MOLIS_WORK_HOME`.
- This is data ownership and access routing for the local product, not a file-access sandbox against the same operating-system user. An external working folder that was linked explicitly is still the person's own file on disk and is not copied into the personal Home.

Space ownership itself does not depend on the sync switch. Incremental cloud sync of Personal Space is off by default and turns on only after a sync address is configured explicitly and the person consents on each device (see [Sync & Replication](../modules/sync-replication.md)). The personal space partition has the same layout as an ordinary project and is stored under `projects/personal/`. Team spaces, per-project access grants and member-scoped team workbenches (`specs/team-collaboration/project-access.md`, `specs/team-collaboration/workbench.md`) are implemented in `server/` and `apps/local-host`; generic cross-plugin artifact Exchange (`packages/exchange`) remains proposed below.

## 2. Exchange (proposed design)

Exchange is a proposed design for teams. It would provide Envelope, routing, ordering, CAS, ACK, Cursor, Replay, Blob, Quota, Retention and audit. The Server understands only the official Envelope shell and the platform control fields and does not interpret plugin payloads.

```text
Local Module / Plugin
→ Artifact Envelope
→ Exchange client
→ Lightweight Server
→ Exchange client
→ Receiving Local Host
→ compatible Module / Plugin consumer
```

When the receiver has no compatible plugin, an opaque Artifact can still be stored, synced and replayed; a consumer installed later interprets it.

## 3. Exchange and Sync: who does what (target design)

- Exchange owns the transport facts: acceptance, ordering, replay, Blob, ACK/Cursor, CAS.
- The Sync & Replication Module owns the business facts: publish intent, replica, conflict, waiting for a consumer, the person's handling, and the materialized version.
- A Server Receipt means only the transport result; it does not mean that the local business object was materialized.
- By default each Team Project uses its own data key; a plugin only declares the share target and implements no cryptography.

Personal cloud sync is available by collection and is off by default. See [Sync and Replication](../modules/sync-replication.md).

## In this repository

Current state: `packages/exchange` is still `absent` (a future generic team Exchange needs its own spec). `modules/sync-replication` has landed as a `slice`: together with `apps/sync-worker` it provides personal cloud sync that is off by default and chosen per collection, plus a private R2 attachment projection (see [Sync & Replication](../modules/sync-replication.md)).

Partition databases are all opened through `openPartitionLibrary` in `packages/storage`. The file name comes from `pluginLibraryPath` in the contracts and `pluginLibraryFile` in storage. Lazy opening by key and closing when idle is `createLibraryPool`; the pool is registered per owning Home and closed together with it by `releaseHeldHomeSqlite`. The old `databases.project`, `partitionLibraryPath` and the dormant upgrade chain (the former `platform-upgrade-stores.ts` / `sqlite-upgrade.ts`) are removed completely.

The data owners that project deletion records a step for are listed in `apps/local-host/src/project-deletion-service.ts`. The Home store registry that `--purge` clears is `homeStores()` in `apps/local-host/src/home-stores.ts`.

Tests: `tests/security-invariants-home-backup.test.ts` (backup and restore), `tests/space-ownership.test.ts` and `tests/personal-http.test.ts` (space ownership).
