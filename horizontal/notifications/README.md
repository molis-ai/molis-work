# Notifications (what the person is told)

One record for each thing the person is told, whoever it came from: a plugin, the Assistant, a connection, the platform. It keeps the record, tells it once, shows it at the level the person has, and drops it when it is over.

Package name: `@molis-ai/molis-work-service-notifications`. It is an internal workspace package, used through the repository build and Host assembly.

## A typical call

The Host opens the Home block `home` with `NOTIFICATION_HOME_TABLES` and builds `Notifications` over that connection. An owner says that something happened with `post`: its id, the space, the kind, a key for this one occurrence, and the words. `close` says that it was seen, put away or is over, by its id, its conversation, the object it opens, or the start of its key.

Saying the same occurrence again in the same words changes nothing, whatever the person did with it. In other words, it has arrived again.

## Where to read the code

| File | Purpose |
| --- | --- |
| [src/index.ts](src/index.ts) | The table, `Notifications`, and how long things stay |

The Host's side is [apps/local-host/src/notifications](../../apps/local-host/src/notifications): which kinds the platform has, who says what, and the page's list.

## Integration and boundaries

It knows no owner by name. Which kinds there are and the level each starts at come from the caller, and so does whether something still waits for the person.

Workspace dependencies: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`.

## Local development

Run the commands below in the **repository root**, with Node.js 24+ and the pnpm the repository configures. For first-time setup, run `pnpm install --frozen-lockfile` and `pnpm build`; after that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-service-notifications typecheck
pnpm --filter @molis-ai/molis-work-service-notifications build
```

## Development requirements

- Owns: the `notifications` table in the Home block `home`, telling an occurrence once, the lower of two levels, the 48 hours something is news, dropping old words after 30 days, and forgetting a deleted project or installation.
- Does not own: when something is worth telling, the words, permission to tell, what waits for an approval, and every page.
- Public entry: `@molis-ai/molis-work-service-notifications` (`src/index.ts`, exported through `dist`; do not import into `src/`); contracts `@molis-ai/molis-work-contracts/services/notifications` and `@molis-ai/molis-work-contracts/platform/notifications`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`.
- Invariants:
  - A record is kept at every level, `off` too: owners ask it whether something was told before.
  - Turning a kind down hides what is there at once; turning it up shows only what arrives from then on.
  - What waits for the person does not grow old and keeps its words until it is over.
- Run after a change: `node scripts/run-tests.mjs tests/notifications.test.ts tests/assistant-reminders.test.ts tests/assistant-attention.test.ts`
- Related handbooks: [docs/horizontal/notifications.md](../../docs/horizontal/notifications.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Architecture and current implementation index](../../docs/SSOT-MATRIX.md)
