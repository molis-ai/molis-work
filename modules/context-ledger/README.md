# Cross-object links and context reads

Stores the reference edges between objects such as Goals, Feed items, Artifacts and Sessions, so that context relations have one shared history without copying object bodies.

Package name: `@molis-ai/molis-work-module-context-ledger`. It is an internal workspace package, used through the repository build and Host assembly.

## A typical call

createContextLedger(db, { authorize }) provides querying, writing and deleting of edges. createContextMaterializer starts from selected relations, reads temporary context through the injected owner Query, and returns nodes and source edges.

## Where to read the code

The public entry is [src/index.ts](src/index.ts). Production callers use the package name or the subpaths declared in package.json; the links below are for locating the implementation and are not examples of deep imports.

| File | Purpose |
| --- | --- |
| [src/index.ts](src/index.ts) | Public entry, Ledger service, grants, link operations, and context materialization |
| [src/repository.ts](src/repository.ts) | Schema, link persistence, error codes, and reference equality helpers |
| [src/replication.ts](src/replication.ts) | Plugin relation-edge sync definitions and passive history replication |

To see how it is assembled, read the existing caller [plugins/native/feed/src/runtime-ports.ts](../../plugins/native/feed/src/runtime-ports.ts) (it reads and writes through the platform's context ledger service and does not open the database directly).

## Integration and boundaries

An exact Artifact reference includes the version; a historical unknown version stays null. Materialization reports missing/denied/unavailable/stale or budget truncation explicitly; a cycle is visited only once. There is no second body cache, and the future async materialization or the Publication Receipt lifecycle is not implemented.

The Local Host assembles the database and the collaboration ports. Cross-Module collaboration uses public Contracts and does not deep-import an implementation from another Module. For the full dependencies see [package.json](package.json).

## Local development

Run the commands below in the **repository root**, with Node.js 24+ and the pnpm the repository configures. For first-time setup, run `pnpm install --frozen-lockfile` and `pnpm build`; after that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-module-context-ledger typecheck
pnpm --filter @molis-ai/molis-work-module-context-ledger build
```

Examples of existing behavior and regressions: [context-ledger.test.ts](../../tests/context-ledger.test.ts). After the build above, run:

```bash
node scripts/run-tests.mjs tests/context-ledger.test.ts
```

Read the inputs and assertions in the test to see how to attach, what results come back and the error branches.

## Development requirements

`createContextLedger` does not create tables; it only checks that `context_edges` already exists. Creating the table belongs to the database's owner, who calls `createContextLedgerSchema(db)` explicitly when opening or creating the database (`CREATE TABLE IF NOT EXISTS`). An ordinary query triggers no DDL.

`createContextHistoryReplication` is a passive sync port on the same connection. The trusted semantic owner states the source Module, the partition and the relation/target types that may be carried. It fully validates the stable keys, the source, the fields, the per-key continuous history and the ownership, then replaces those relations of that source inside the original transaction. It writes no SQL across owners, does not replay history through the normal binding commands, and grants no permission on the referenced content. Keys already taken by a foreign source or relation, and a revoke in the middle, are both refused and rolled back. The ordinary `commands` stay append-only. Who has to know which of one plugin's objects a carried relation touches asks `relationEdgesByObject`, and does not read the table. What is kept and restored after an explicit choice of the sync branch is the caller's replica's job; this port cannot be used to bypass conflict confirmation or to run a restore.

- Owns: object references, cross-owner relations, publication and materialization records.
- Does not own: the content of the referenced objects (Goals, Artifacts, Feed items, Sessions).
- Public entry: `@molis-ai/molis-work-module-context-ledger` (`src/index.ts`, exported through `dist`; do not import into `src/`); contract `@molis-ai/molis-work-contracts/modules/context-ledger`.
- Depends on: `@molis-ai/molis-work-contracts`. Direction: it depends only on contracts/modules, contracts/services and the kernel, and imports no other Module's implementation or Store ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - It stores only reference edges: no body copy, no cross-Store Join.
  - An edge existing does not grant content permission. Materialization goes through the target owner's query, and the owner may refuse.
  - A new Artifact reference must carry the exact version. When an old reference points at a missing Goal, the reference is kept; nothing is made up or guessed.
- Run after a change: `node scripts/run-tests.mjs tests/context-ledger.test.ts tests/context-materialization.test.ts tests/context-owner-isolation.test.ts`
- Related handbooks: [docs/modules/context-ledger.md](../../docs/modules/context-ledger.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Responsibilities and integration notes](../../docs/modules/context-ledger.md)
- [Architecture and current implementation index](../../docs/SSOT-MATRIX.md)

The notes above track the scope of the architecture implementation. Current behavior is defined by this package's public entry, its callers and the matching tests.

A query can pass `keys` to select at most 200 reference keys exactly. An empty array returns an empty set, and an over-limit or empty key is refused. The SQL filters inside the owner, and the plugin service adds this plugin's namespace to every key. The consumer of the current page can read the relations in one call, which avoids loading the whole table or checking grants entry by entry.
