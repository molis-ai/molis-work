# System search

Searches the real content of connected plugins in the current project and the personal scope (and, when the person presses ⌘K, in all open projects). It finds the search sources that plugins declare through the shared action catalog, keeps a rebuildable local index for each at its own version, and hands the caller only the sources the caller can currently read. It reads no plugin's private database and builds no permissions of its own.

Package name: `@molis-ai/molis-work-service-search`. It is an internal workspace package, used through the repository build and Host assembly.

## A typical call

The person searches “预算” in the workbench. The Host's `search.query` system action hands the caller context to `SearchService.query`. The service finds the search sources in the catalog with the caller's own permissions (`molis.search.entries.v1`). For sources marked as changed or past their freshness period, it runs an incremental sync as the local person (first it compares the collection version, then the version of each entry, and reads only the bodies that changed). It queries the index within a time budget and returns object references, summaries, match locations and the status of each source. When a result is clicked, `search.open` checks again with the original plugin's object reader.

## Where to read the code

The public entry is [src/index.ts](src/index.ts). Production callers use the package name; the links below are for locating the implementation and are not examples of deep imports.

| File | Purpose |
| --- | --- |
| [src/index.ts](src/index.ts) | `SearchService` keeps the instance state, the lifecycle and authorized queries; functions in the same file do index sync, body reads, and source and status projection |
| [src/text-index-store.ts](src/text-index-store.ts) | The local full-text index of system search (write, query, rebuild) |
| [src/overview-index.ts](src/overview-index.ts) | The overview index (`overview_libraries`, `overview_rows`) |
| [src/references.ts](src/references.ts) | Objects that can be referenced: `findReferenceCandidates` (the `search.references` action; it looks by kind in the caller's projects and re-reads each one from the object's owner) and `confirmReferences` (before a reply that carries references is handed to the run, the Host re-reads each one; security invariant S-26). The context bar's landing spot also takes its candidates through this pair |

The contracts are in `@molis-ai/molis-work-contracts/services/search` (the consumer contract and the index port) and `@molis-ai/molis-work-contracts/platform/actions` (the search source protocol that plugins implement). Index persistence is implemented by this package's `openTextSearchIndex` ([src/text-index-store.ts](src/text-index-store.ts)); splitting and opening the database use the public part of `@molis-ai/molis-work-storage`; the Host assembles it in [apps/local-host/src/search-actions.ts](../../apps/local-host/src/search-actions.ts).

## Integration and boundaries

A plugin connects by declaring only a search source action and an object reader; neither the Host nor this service changes. The index is a derived cache: it can be deleted and rebuilt and is not a business fact.

Workspace dependencies: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`.

`SearchService.indexedCatalog` gives trusted consumers a snapshot of the index catalog of the same project. The same source/reader rules filter it down to sources that are currently available and synced successfully; when a reader is missing, no body is handed over. The original grant check that the returned sync carries must be kept across the consumer's async waits. After the provider changes, the old snapshot is refused and registering again does not restore it. `unsettled()` lists the sources the owner has registered now but whose index does not yet hold one complete pass (an empty index after a Home restore or rebuild, a first pass not finished, a failed sync); entries missing from the catalog for them do not mean the owner deleted anything. The knowledge catalog still belongs to Knowledge.

## Local development

Run the commands below in the **repository root**, with Node.js 24+ and the pnpm the repository configures. For first-time setup, run `pnpm install --frozen-lockfile` and `pnpm build`; after that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-service-search typecheck
pnpm --filter @molis-ai/molis-work-service-search build
```

## Development requirements

The overview rechecks partition and field grants on each page separately. Even when all candidate rows on a page are filtered out, the caller can still keep paging with a non-empty cursor.

- A collection revision permits reuse until a search invalidation from that provider and partition. An unversioned source or one that has not opted into search invalidation is listed again on the next read. Elapsed wall time does not make a versioned source stale.

- Owns: search source discovery, the first index build and incremental comparison, deletion cleanup, recovery from failures and restarts, query ranking, de-duplication and aggregation, filtering by the caller's permissions, and the check before opening.
- Does not own: a plugin's storage and business rules, interpreting an object's body, granting permissions, where a trusted identity comes from, sessions and assistant interaction.
- Public entry: `@molis-ai/molis-work-service-search` (`src/index.ts`, exported through `dist`; do not import into `src/`); contract `@molis-ai/molis-work-contracts/services/search`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk` (overview rows are rechecked with the same `checkOverviewRow` that plugin writes use), `@molis-ai/molis-work-storage` (the SQLite connection and the shared splitting of `search/search.db`). Direction: it depends only on contracts, the SDK and the storage base, and decides no business state ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - It calls only the actions that plugins declare, through the action catalog, and reads no plugin's private database. Sources are found through the protocol declaration; no list is kept. The one exception is the overview index (`src/overview.ts`, unified work partition §6.1, batch 106): it uses a read-only connection (`SQLITE_OPEN_READONLY`) to read the overview table `molis_overview_rows` that a plugin declares in its partition database. It starts no supervisor for a plugin or a partition. The platform stamps the partition and install from where it reads, so a plugin cannot write them. When a plugin writes the overview table, the Host marks that database as pending read before the plugin's transaction commits and reads it once after the commit. A sync write or a restore likewise only marks it as pending read. When the overview opens, only databases pending read are read, and a partition not yet read shows “Still reading”. When to mark and when to read belongs to the storage `derivedIndex` (`packages/storage`, batch 113 item 20 S2); this package's `OverviewService` only handles marking, the staleness check, reading one database and clearing one install, and sets up no scheduling of its own.
  - Who may read the overview is a platform rule (`overview-readers`). The person on this machine reads the partitions they can read now. The personal assistant reads only the partitions and summary fields the person granted it, intersected with what it can read at this moment. Project Agents, MCP, workflows, plugins and work delegations are always refused. The check runs once before reading and once before delivery, and delivery keeps only the partitions and fields that both allowed (`tests/security-invariants-partition-isolation.test.ts`). The time in the overview table's reminder column goes to the due registry (`horizontal/scheduler`).
  - Query results and summaries come only from sources the caller can currently use; for a kind whose body the reader supplies, the caller must also be able to use that reader. After waiting for the index and before disclosing the body and location information, it rechecks asynchronously and does a synchronous final check of the original source/reader grant for this call. A new grant or a new reader does not revive an old request (ACA005), and the personal space still checks the scope of its original owner.
  - The scope `everywhere` (BLIND-21) is given only to the person's own direct operation (`audience: "user"` and `isDirectHuman`); every other caller gets `actions.forbidden`, and results from other projects are likewise opened only to the person (C-11, `tests/security-invariants-search-cross-project.test.ts`). Other projects are taken only from those open at this moment in the Host's `projects()`. Each is read with the person's access that `indexer(projectId)` gives, and checked with that project's own reader (the same path as the personal space, `reach`). A project that is not open is only listed by name in the result's `projects` (`searched: false`); the query does not open a partition for it.
  - The index is built with the local-person context the Host provides, and its results do not change with who asks. A disabled plugin leaves no content in the index.
  - A failed sync does not delete existing entries; deletion happens only after a complete listing.
  - When an object reader reports an error at open time (encrypted and locked, only a file reference, temporarily unreadable, or an ordinary error the plugin throws itself), that says only "cannot be read now". The service then asks the source for its own complete listing. If the entry is still listed, it returns `unavailable` and keeps the index entry. If not, it returns `missing` and removes it from the index. Neither the error code nor the wording of a reader error is used as a basis for judging. If this call has been cancelled, it refuses at once and does not check existence or delete from the index; when the personal space switches to the project that holds the object, the cancel of the original call is kept too.
  - A request cancel ends only this wait and its private reads. The index sync that the Search owner holds, merged per source, continues to finish and can be reused by the next query; it does not stop because one HTTP request disconnects. The Host binds the request signal at the HTTP entry, and a normal completed response does not cancel the call.
  - The whole index can be deleted and rebuilt, and after a rebuild the results are the same as before the deletion.
  - Referable candidates and the recheck before submit use the same read: the caller's permissions and the object owner's reader (`resolveActionSubject`). An entry in the index, or a title given by the page or the model, does not count. Only objects in the caller's own projects and in the Home scope are given.
- Run after a change: `node scripts/run-tests.mjs tests/system-search.test.ts tests/search-references.test.ts tests/security-invariants-object-references.test.ts tests/security-invariants-partition-isolation.test.ts`
- Related handbooks: [docs/horizontal/search.md](../../docs/horizontal/search.md), [specs/archive/system-search/spec.md](../../specs/archive/system-search/spec.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Responsibilities and integration notes](../../docs/SSOT-MATRIX.md)

The notes above track the scope of the architecture implementation. Current behavior is defined by this package's public entry, its callers and the matching tests.

## Index coverage

The index stores complete authorized titles, summaries and bodies. It follows a range only while its subject and revision still match. Search ranks all matching, readable candidates before applying the caller’s result window. The catalog records whether an owner supplied partial content.

Overview refresh stages keyset batches from the owner’s read-only snapshot. Readers switch to the complete generation when it is ready. Full-text continuation seeks the relevance, date, title and document ID position in SQLite.
