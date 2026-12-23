# Private work context

Stores the Runtime project binding semantics: which project a Runtime work entry or working folder belongs to, so that an external Runtime can continue in the right project.

Package name: `@molis-ai/molis-work-module-private-work-context`. It is an internal workspace package, used through the repository build and Host assembly.

The Sessions plugin has been taken offline (SC-4): the implementations of Session identity, messages, content references, handoff and the session directory are all deleted, and this package keeps only the Runtime project binding. For the Sessions rebuild see BL-177 in `specs/BACKLOG.md`.

## A typical call

At the project catalog, the Host calls `createRuntimeContextModule`, which assembles the binding, create-and-bind, refused-suggestion and cleanup services on the same database connection. Cross-module relations are handed to the Context Ledger, and this package builds no relation table of its own.

## Where to read the code

The public entry is [src/index.ts](src/index.ts). Production callers use the package name or the subpaths declared in package.json; the links below are for locating the implementation and are not examples of deep imports.

| File | Purpose |
| --- | --- |
| [src/index.ts](src/index.ts) | Public entry, project setup replay, and assembly of the binding, create and cleanup services |
| [src/project-binding-commands.ts](src/project-binding-commands.ts) | The project binding commands and surrounding reads/writes (binding and event lists, catalog membership, create request replay) |
| [src/project-binding-validation.ts](src/project-binding-validation.ts) | Binding error codes and input validation/normalization helpers |
| [src/project-resolution.ts](src/project-resolution.ts) | Resolves a Runtime work entry to an already bound project and collects linked-folder suggestions |
| [src/context-bindings.ts](src/context-bindings.ts) | The tables of binding, suggestion and refusal records and their Ledger project-relation helpers |

## Integration and boundaries

The Local Host assembles the database and the collaboration ports. Cross-Module collaboration uses public Contracts and does not deep-import an implementation from another Module. For the full dependencies see [package.json](package.json). The Host resolves environment variables and starts Runtime processes.

## Local development

Run the commands below in the **repository root**, with Node.js 24+ and the pnpm the repository configures. For first-time setup, run `pnpm install --frozen-lockfile` and `pnpm build`; after that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-module-private-work-context typecheck
pnpm --filter @molis-ai/molis-work-module-private-work-context build
```

Examples of existing behavior and regressions: [runtime-binding-ledger.test.ts](../../tests/runtime-binding-ledger.test.ts), [runtime-context-entry.test.ts](../../tests/runtime-context-entry.test.ts), [runtime-binding-error-codes.test.ts](../../tests/runtime-binding-error-codes.test.ts). After the build above, run:

```bash
node scripts/run-tests.mjs tests/runtime-binding-ledger.test.ts tests/runtime-context-entry.test.ts tests/runtime-binding-error-codes.test.ts
```

Read the inputs and assertions in the test to see how to attach, what results come back and the error branches.

## Development requirements

- Owns: the binding between a Runtime work entry and a project, suggestion and refusal records, and the error codes of the binding semantics.
- Does not own: Sessions and messages (offline), executing a Run, Goals, Artifacts, Runtime process handles.
- Public entry: `@molis-ai/molis-work-module-private-work-context` (`src/index.ts`, exported through `dist`; do not import into `src/`); contract `@molis-ai/molis-work-contracts/modules/private-work-context`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-storage`. The connection type of the project database comes from storage. The module uses the connection the caller holds, loads no driver itself, and imports no other Module's implementation or Store. See the [package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md).
- Invariants:
  - The Runtime project binding is assembled by `createRuntimeContextModule` on the same connection. The Repository is not exported outside the package. The Host provides only the project create and compensation ports, and calls the binding, create-and-bind and cleanup services.
  - Relation facts exist only in the Context Ledger, and no relation table is built of its own. On open, `ledger` must be provided (an option of `createRuntimeContextModule`, of type `ContextLedgerApi`) and it reuses the transaction connection.
  - When the project relation is missing, it refuses (`work.context.project_relation_missing`) and does not guess a binding.
  - Every folder this module brings into a project counts as brought in by a tool, so it does not assemble `bound_by`; Projects writes the mark. A `workspace`-scope `context_unbind` cannot undo a folder relation that the person made: it returns `changed: false`, `unbound_project: null` and `kept` (`work.context.person_relation_kept`), and does not claim it was undone. The judgment is made in Projects.
  - This package does not open `<home>/sessions/`: that is the old storage of the offline Sessions, held only by the Host's storage registration (backup and uninstall cleanup still recognize it), and deleting it must be done separately on a backup copy (SC-5).
- Run after a change: `node scripts/run-tests.mjs tests/runtime-binding-ledger.test.ts tests/runtime-context-entry.test.ts tests/runtime-binding-error-codes.test.ts tests/session-project-binding-router.test.ts tests/project-deletion-owners.test.ts` (after the build).
- Related handbooks: [docs/modules/private-work-context.md](../../docs/modules/private-work-context.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Responsibilities and integration notes](../../docs/modules/private-work-context.md)
- [Architecture and current implementation index](../../docs/SSOT-MATRIX.md)

The notes above track the scope of the architecture implementation. Current behavior is defined by this package's public entry, its callers and the matching tests.

Binding errors use `work.context.*`; business relations, action ids and database file names keep their own contracts.
