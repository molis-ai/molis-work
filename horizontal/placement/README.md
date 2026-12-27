# Placement service

Where an object lives (the personal space or a project), who can see it, which work it relates to, and how to move it, copy it or turn it into other content.

Package name: `@molis-ai/molis-work-service-placement`. A workspace-internal package, used through the repository build and Host assembly.

## A typical call

The person publishes a document in the personal space to project Q4. The Host's `placement.publish` hands over to `PublishingService`. The service calls Pages' fixed action to get one version, records in the personal space's `push_targets` who it was sent to, gives Q4 the grant to read this version, and then registers a reference in Q4. Q4's directory lists it through `placement.references`, and opening it reads only this version. If the original is later changed or deleted, this version still opens as before, until the person withdraws it.

## Where to read the code

The public entry is [src/index.ts](src/index.ts). Production calls use the package name; the links below locate the implementation and are not examples of deep imports.

| File | Purpose |
| --- | --- |
| [src/index.ts](src/index.ts) | `PlacementService`, carry/move settlement (`CarrySettling`, `CARRY_RETRY_MS`), and `placementRelationsFor` |
| [src/operations.ts](src/operations.ts) | `PlacementScope` / `PlacementPorts`, `readPlacementIn`, attachment relations, `describePlacement`, `copyPlacement`, `convertPlacement`, `discoverConvertTargets`, `prepareCarriedKeptVersions`, `carryObjectKeptVersions`, and location display helpers |
| [src/publishing.ts](src/publishing.ts) | `PublishingService` (batch 111) and the four publishing tables (`PUBLISHING_SCHEMA_SQL`, `publishingTargets`, `publishingReferences`, `publishingRows`, `publishedVersionUuids`) |
| [src/publishing-replica.ts](src/publishing-replica.ts) | Those tables with their sync tracking (`publishingLibrarySql`), and publishing between the person's devices (`publishingReplica`) |
| [src/correspondence.ts](src/correspondence.ts) | Which plugin publishes a kind (`publisherOf`), and the lineages that stand for the objects a version names (`portableContent`) |
| [src/project-copy.ts](src/project-copy.ts) | `projectCopyIdentities`, `createProjectCopyJournal`, `previewProjectCopy`, and `executeProjectCopy` |
| [src/titles.ts](src/titles.ts) | Home-wide last-known title cache (`PLACEMENT_TITLES_SCHEMA_SQL`, `PLACEMENT_HOME_TABLES`, `placementTitles`) |

The contracts are in `@molis-ai/molis-work-contracts/services/placement` (system actions) and `@molis-ai/molis-work-contracts/platform/actions` (the placement protocol that plugins implement: it discovers move and copy actions by input type; the type ids are `molis.placement.move.input.v1`, `molis.placement.move.output.v1`, `molis.placement.copy.input.v1` and `molis.placement.copy.output.v1`, and the constants are in `packages/contracts/src/platform/placement-review-types.ts`). The Host wiring is in [apps/local-host/src/placement-actions.ts](../../apps/local-host/src/placement-actions.ts). Plugins declare placement actions by `input_type`; there is no action named `molis.placement.move/copy.v1`, and the action names look like `pages.placement.move` and `pages.placement.copy` (see the action declarations in each plugin's Manifest).

## Wiring and boundaries

A plugin that declares an object reader can be described and linked. A plugin that declares the move and copy protocol actions can move and copy. A plugin can be a destination for "convert" by any one of these: a workflow content station `receive`; an entry for a passage (`intake` that takes text, with a `prepare` and without `effect: "proposes"`), offered where no station of the plugin already makes that kind of object; or an attach relation with both `list` and `create`. "Put it in…" on the card of something done offers the same list. A station that declares `receive: "table"` is left out of the choices, and gets only content a caller hands over itself. Neither the Host nor this service needs to change.

Workspace dependencies: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk` and `@molis-ai/molis-work-sync-journal` (publishing between devices).

## Local development

Run these commands from the **repository root**, with Node.js 24+ and the pnpm the repository configures. For first-time setup run `pnpm install --frozen-lockfile` and `pnpm build`; after that you can check this package on its own.

```bash
pnpm --filter @molis-ai/molis-work-service-placement typecheck
pnpm --filter @molis-ai/molis-work-service-placement build
```

## Development requirements

- Owns: describing location, access scope, links and open location by object identity; "used for a project" (links) and removing it; the location index after a move; the source records of copy and convert; calling plugins' move, copy and receive through the protocol.
- Does not own: plugin storage and business rules, object body text (always read from the owner), Goal facts, granting permissions, and the source of trusted identity.
- Public entry: `@molis-ai/molis-work-service-placement` (`src/index.ts`, exported through `dist`; do not deep-import into `src/`); contract `@molis-ai/molis-work-contracts/services/placement`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-sync-journal`. Direction: depends only on the contracts, the public SDK and the sync journal; the relation store, the location list and the action client that opens by location are injected by the Host ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - On every call the Host creates a service port that keeps the original signal and the synchronous grant check. Relations, the title cache and cross-owner target commits are rechecked at their own actual write points. A shared service does not keep an overwritable current caller, and a known partial commit is kept for a person to check.
  - Object body text and whether it exists are read only from the owner; this service stores only the relations it records itself and the titles it saw most recently (a cache).
  - The workbench card preparation borrows the same describe action, uses only the exact original reader, does not follow a source partition that has been moved, and does not record the read title or the Home ownership. Confirmation still goes through `placement.link` or `placement.convert`. A handover uses only the receiver of the current project that was checked, and the derived relation is recorded only after a reader from the same provider verifies the product. When a known receiver may have committed but its receipt was lost, the person needs to check first.
  - An object-to-target relation such as "attach to..." that the target's owner stores is found in the catalog by each action's `placement_relation` declaration (five roles: list, attach, detach, candidates, create). It accepts only the platform-shaped part (`definePlacementRelationAction`, type `molis.placement.relation.v1.<role>`). The kinds that can be attached are the `target.kind` written by the `list` role. It does not go by action id and does not name a plugin. Without a usable `list` there is no such relation, and when another role is missing that operation is `placement.target_unavailable`. When a relation is declared by more than one usable provider, or two relations land on the same kind, every operation is `placement.relation_ambiguous` (PG-032, batch 44 C1). Attach and create carry the title and version the person read (`read`), and the owner decides whether to record them. The created target comes first in the result.
  - A move keeps the object identity, and an old reference finds the new location through the location index. When an object moves into a project, the "used for a project" relation pointing to that project is removed automatically.
  - Move, copy and move back to the original place select only the single usable matching action. When more than one matches, it reports `placement.target_unavailable` with `kind: conflict` and `details.actions` listing the conflicting actions, and calls neither and writes no placement ledger. When it runs only a move or copy, it does not resolve the other protocol; describe checks both. A payload conversion caches the source title only after the target is created successfully and the original call control allows it.
  - Deleted and unreadable are kept apart: only when the owner reports `not_found` is it "the original object has been deleted"; anything else is "temporarily unreadable" and carries the reason.
  - Actions that change location and access scope are open only to the local person; the assistant and workflows may read the description only.
- Run after a change: `node scripts/run-tests.mjs tests/work-placement-restart.test.ts tests/work-placement.test.ts tests/placement-relation.test.ts tests/placement-relation-declarations.test.ts tests/placement-provider-ambiguity.test.ts tests/call-budget.test.ts tests/security-invariants-sync-outbound-scan.test.ts`

- Run separately for project copy preview changes: `node scripts/run-tests.mjs tests/security-invariants-project-copy-preview.test.ts tests/security-invariants-project-copy.test.ts`.
- Related handbooks: [docs/SSOT-MATRIX.md](../../docs/SSOT-MATRIX.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Responsibilities and wiring](../../docs/SSOT-MATRIX.md)


The status above tracks the architecture implementation scope; the current behavior is defined by this package's public entry, its callers and the matching tests.

Project copy preview proves only the owner ports passed in: a missing port is not treated as no data, and it does not claim whole-project coverage on the Host's behalf. When an explicit dependency is missing, an owner is unavailable, or a dependency points to a project that was not selected, the blocking reason is kept and confirmation is refused; dependencies already read that form a cycle are deduplicated. Confirmation rereads all root records (including projects that were empty) and their dependencies, and any addition, deletion or change in the original requires a new preview. Body text stays on the server and does not enter the preview view; `savedBytes` is only the JSON bytes of the saved graph, and does not stand in for the total attachment size or cloud capacity. There is no upper limit on the number of assets and dependencies or on bytes (batch 113 removed 50,000 items / 512 MiB); only a stack-depth floor of nesting depth 100 stays, and anything deeper is refused rather than truncated.

The mapping is determined jointly by the trusted source space, the target space and the durable operation identity. A retry gives the same result, and a different account, project, operation or kind is isolated. Generating the mapping does not mean the operation has been persisted, and it grants no sync, run or approval permission; the durable receipt, all the owners, commit orchestration and the entry for people still have to be wired up separately.

`createProjectCopyJournal` saves a format v1 local receipt through an injected atomic conditional document: the confirmation fingerprint, stable identities, the target content digest, the owner commit and the project publish stage. It saves no source body text or grants. An old format, a wrong space, and a different plan for the same operation are refused and never converted. `executeProjectCopy` first saves the complete plan and then calls the target owner; a late ACK can be replayed idempotently along the same identity. A new attempt token at once invalidates the old attempt, the target factory must wire the check into the owner's final transaction, and asynchronous prepare / publish must recheck after waiting. The prepare stage cannot create a visible project, and nothing can be published before all content is committed. A completed request returns the original receipt directly and does not overwrite a later independent edit. At present the Host provides only the personal Home receipt adapter; the actual project file staging, all the owners and the HTTP/UI assembly are not finished.

## Candidate lookup

The candidates role returns a page of subjects and their attachment state. The picker follows each cursor with the same caller and provider. Bind and release continue to return the resulting set of associated targets.
