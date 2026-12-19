# Attention items and resume hints

Records the objects that need the person's attention, the reason, a later reminder and resume clues, so that entry points such as Feed can express follow-up state.

Package name: `@molis-ai/molis-work-module-attention-resumption`. It is an internal workspace package, used through the repository build and Host assembly.

## A typical call

The owner plugin writes entries in its own database. When the person handles one in Inbox or the overview, the Local Host records the disposition through `AttentionDispositions`. On a read, `attentionReader` takes the owner's row, overlays the disposition (`effectiveAttention`) and hands the result to the caller. State transitions are constrained by the contract's `ATTENTION_STATUS_TRANSITIONS`.

## Where to read the code

The public entry is [src/index.ts](src/index.ts). Production callers use the package name or the subpaths declared in package.json; the links below are for locating the implementation and are not examples of deep imports.

| File | Purpose |
| --- | --- |
| [src/index.ts](src/index.ts) | The disposition table, effective-state composition, reading rows by database; the old-path AttentionModule |
| [src/replication.ts](src/replication.ts) | The project consistency unit: sync and restore of dispositions and old shared-database entries |

To see how it is assembled, read the existing caller [Feed Runtime assembly](../../plugins/native/feed/src/runtime-ports.ts).

## Integration and boundaries

An attention item is not an OS notification, a scheduled task or an instruction to execute automatically. This package does not start a Runtime, and it does not own Feed entries, Session content or Goal content.

Entries belong to the owner plugin (the unified partition database of batch 113). Each plugin writes its entries to `molis_attention_entries` in its own partition database (`databases.partition`) (contract `ATTENTION_TABLE_SQL`, SDK `attentionEntries(tx)`), and this package does not write it. This package holds the person's disposition table `attention_dispositions` (`AttentionDispositions`), and `effectiveAttention`, which composes the owner's row and the disposition into the effective state. If the revision the disposition saw is not lower than the owner's revision, the person wins (a diagnostic is recorded when the content changed). Only when the owner writes a higher revision does it go back to the owner's state; time is not considered. The read entry is the Local Host's `attentionReader`; this package gives only the functions that read rows by database (`ownedAttentionRows`, and the kept `sharedAttentionRows`).

The Local Host assembles the database and the collaboration ports. Cross-Module collaboration uses public Contracts and does not deep-import an implementation from another Module. For the full dependencies see [package.json](package.json).

## Local development

`attentionContentReplicationDefinition` declares the project consistency unit for dispositions, old shared-database entries and events. It carries only references, reasons, dispositions and history, and a restore calls no object resolution, judgment or execution. When a referenced object is temporarily unavailable, the location is kept and no body is copied. A received revision does not move back: if the content differs it jumps past the target's revision, and if the content is the same the target keeps its revision. Entries from owners with their own database do not go through here; they sync with the owner database's `ATTENTION_SYNC_COLLECTION`.

Run the commands below in the **repository root**, with Node.js 24+ and the pnpm the repository configures. For first-time setup, run `pnpm install --frozen-lockfile` and `pnpm build`; after that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-module-attention-resumption typecheck
pnpm --filter @molis-ai/molis-work-module-attention-resumption build
```

Examples of existing behavior and regressions: [feed-module-repositories.test.ts](../../tests/feed-module-repositories.test.ts). After the build above, run:

```bash
node scripts/run-tests.mjs tests/feed-module-repositories.test.ts
```

Read the inputs and assertions in the test to see how to attach, what results come back and the error branches.

## Development requirements

- Owns: entries that need the person's attention, reasons, later reminders and resume clues.
- Does not own: Feed entries, Actions, Goals, Sessions, notifications, Runtime processes.
- Public entry: `@molis-ai/molis-work-module-attention-resumption` (`src/index.ts`, exported through `dist`; do not import into `src/`); contract `@molis-ai/molis-work-contracts/modules/attention-resumption`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk` (takes only the generic `parseJson` from the root export, the same rule as other layers). Direction: it depends only on contracts/modules, contracts/services, the kernel and the public SDK, and imports no other Module's implementation or Store ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - A disposition state cannot replace a Goal's work state or its completion conclusion.
  - Resuming a completed or cancelled Goal belongs to Goals' `resumeWork` and must give a reason.
  - Switching the object of attention does not rebind a terminal and sends no message.
- Run after a change: `node scripts/run-tests.mjs tests/feed-out-rules.test.ts tests/context-owner-isolation.test.ts tests/goal-decision-attention.test.ts tests/attention-atomic-effects.test.ts tests/feed-inbox-lifecycle.test.ts tests/security-invariants-attention-inbox.test.ts tests/security-invariants-attention-sync.test.ts`
- Related handbooks: [docs/modules/attention-resumption.md](../../docs/modules/attention-resumption.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Responsibilities and integration notes](../../docs/modules/attention-resumption.md)
- [Architecture and current implementation index](../../docs/SSOT-MATRIX.md)

The notes above track the scope of the architecture implementation. Current behavior is defined by this package's public entry, its callers and the matching tests.
