# Notifications (what the person is told)

One record for each thing the person is told, whoever it came from: a plugin, the Assistant, a connection, the platform. It keeps the record, tells it once, shows it at the level the person has, and drops it when it is over. It also keeps what the person chose: the level of each kind, and the times when no banner should show.

Package name: `@molis-ai/molis-work-service-notifications`. It is an internal workspace package, used through the repository build and Host assembly.

## A typical call

The Host opens the Home block `home` with `NOTIFICATION_HOME_TABLES` and builds `Notifications` over that connection. An owner says that something happened with `post`: its id, the space, the kind, a key for this one occurrence, and the words. `close` says that it was seen, put away or is over, by its id, its conversation, the object it opens, or the start of its key.

Saying the same occurrence again in the same words changes nothing, whatever the person did with it. In other words, it has arrived again.

`current` is what counts now, `earlier` the rest, a page at a time. `later` puts one off, `putOff` puts off something where it waits (a card) together with what was said about it, and `comeBackDue` brings back everything whose time has come; the Host only says when to look. `standing` lists what an owner has said and not taken back. A window asks `claimBanners` before it shows a banner, so that only one does. `choose` sets the level of a kind, `changeQuiet` checks and keeps a quiet time, `quiet` says which quiet time holds a banner back now.

## Where to read the code

| File | Purpose |
| --- | --- |
| [src/notifications.ts](src/notifications.ts) | The tables, `Notifications`, and how long things stay |
| [src/person-notices.ts](src/person-notices.ts) | `PersonNotices`: the kinds the platform has of its own, the words of a conversation's news, and how what the platform and the plugins say is kept |
| [src/quiet.ts](src/quiet.ts) | What a quiet time may say, and whether one holds now |

The Host's side is [apps/local-host/src/notifications](../../apps/local-host/src/notifications): who says what and when, and the page's list.

## Integration and boundaries

`Notifications` knows no owner by name. Which kinds there are and the level each starts at come from its caller, and so does whether something still waits for the person. `PersonNotices` is that caller for what the platform says itself; a plugin's kinds come from its own Manifest (`declaredChannel`).

Workspace dependencies: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`.

## Local development

Run the commands below in the **repository root**, with Node.js 24+ and the pnpm the repository configures. For first-time setup, run `pnpm install --frozen-lockfile` and `pnpm build`; after that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-service-notifications typecheck
pnpm --filter @molis-ai/molis-work-service-notifications build
```

## Development requirements

- Owns: the `notifications` and `notification_settings` tables in the Home block `home`, telling an occurrence once, the person's levels and quiet times, putting things off, giving out banners, the lower of two levels, the 48 hours something is news, dropping old words after 30 days, and forgetting a deleted project or installation. For what the platform says itself: its kinds and the level each starts at (`OWN_KINDS`), how a conversation's news reads (`NEWS`), and which kind of its own Manifest a plugin says something under (`declaredChannel`).
- Does not own: when something is worth telling, the words of anyone else, permission to tell, what waits for an approval, and every page.
- Public entry: `@molis-ai/molis-work-service-notifications` (`src/index.ts`, exported through `dist`; do not import into `src/`); contracts `@molis-ai/molis-work-contracts/services/notifications` and `@molis-ai/molis-work-contracts/platform/notifications`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`.
- Invariants:
  - A record is kept at every level, `off` too: owners ask it whether something was told before.
  - Turning a kind down hides what is there at once; turning it up shows only what arrives from then on.
  - What waits for the person does not grow old, counts until it is over though they have seen it, and keeps its words until then.
  - A quiet time holds back the banner alone.
- Run after a change: `node scripts/run-tests.mjs tests/notifications.test.ts tests/assistant-reminders.test.ts tests/assistant-attention.test.ts tests/security-invariants-notification-source.test.ts tests/security-invariants-plugin-notifications.test.ts`
- Related handbooks: [docs/horizontal/notifications.md](../../docs/horizontal/notifications.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Architecture and current implementation index](../../docs/SSOT-MATRIX.md)
