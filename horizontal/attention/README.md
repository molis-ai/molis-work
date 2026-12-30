# Attention (what waits on the person)

Every plugin keeps what waits on the person in its own library. This package reads those entries as one list, keeps what the person did with each, and syncs both between the person's devices.

Package name: `@molis-ai/molis-work-service-attention`. It is an internal workspace package, used through the repository build and Host assembly.

## A typical call

The Host finds who keeps entries in a partition now and passes that in as an `AttentionPartition`: the main database, the Home, the project and its owners. `attentionReader` reads the owners page by page, checks each row again against what its owner declared, and lays the person's handling over it. `handleAttentionEntry` records that the person finished an entry, put it aside or opened it again, and answers with the entry as it now stands.

Anything that may change the list calls `attentionChanged`. Listeners subscribe with `onAttentionChangeOf` and read again; nothing is polled.

## Where to read the code

| File | Purpose |
| --- | --- |
| [src/reader.ts](src/reader.ts) | `AttentionPartition`, `attentionReader`, the overview's rows, the home page's entries, and `handleAttentionEntry` |
| [src/dispositions.ts](src/dispositions.ts) | The `attention_dispositions` table, the status in effect (`effectiveAttention`), and the handling between devices |
| [src/sync.ts](src/sync.ts) | An owner's entries between devices (`attentionCollection`) |
| [src/changes.ts](src/changes.ts) | That something may have changed, said once per turn of the event loop |

The Host's side is [apps/local-host/src/attention-owners.ts](../../apps/local-host/src/attention-owners.ts) (`attentionIn`), and `services.attention` in [plugin-attention-service.ts](../../apps/local-host/src/plugin-attention-service.ts).

## Integration and boundaries

It knows no plugin by name, and does not look up installations or permissions: only the owners passed in are read. A caller asks whether a call may write before it calls `handleAttentionEntry`.

Workspace dependencies: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-host-base`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`, `@molis-ai/molis-work-sync-journal`.

## Local development

Run the commands below in the **repository root**, with Node.js 24+ and the pnpm the repository configures. For first-time setup, run `pnpm install --frozen-lockfile` and `pnpm build`; after that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-service-attention typecheck
pnpm --filter @molis-ai/molis-work-service-attention build
```

## Development requirements

- Owns: the `attention_dispositions` table in each partition's main database and its sync journal, the one reading of all owners' entries, the status in effect, and telling pages that something changed.
- Does not own: the entries (`molis_attention_entries` in each plugin's own library), which plugins are owners now, their permission, the service plugins call, and every page.
- Public entry: `@molis-ai/molis-work-service-attention` (`src/index.ts`, exported through `dist`; do not import into `src/`); contracts `@molis-ai/molis-work-contracts/modules/attention-resumption` and `@molis-ai/molis-work-contracts/platform/plugin-attention`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-host-base`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`, `@molis-ai/molis-work-sync-journal`.
- Invariants:
  - An owner's row is never written here: the person's handling is a row of its own.
  - The person's handling holds by revision, never by a time the owner wrote.
  - A row its owner did not declare is dropped and logged without its content.
  - An owner that cannot be read is named as unavailable, never shown as having nothing.
- Run after a change: `node scripts/run-tests.mjs tests/security-invariants-attention-inbox.test.ts tests/security-invariants-attention-sync.test.ts tests/attention-entries-last-write.test.ts tests/goal-decision-attention.test.ts`
- Related handbooks: [docs/horizontal/attention.md](../../docs/horizontal/attention.md), [docs/modules/attention-resumption.md](../../docs/modules/attention-resumption.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Architecture and current implementation index](../../docs/SSOT-MATRIX.md)
