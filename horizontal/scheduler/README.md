# Wake at the due time (the Home due registry)

The Home-level unified due registry (`DueRegistry`) and timer (`DueTimer`). It stores the due entries that partition plugins register through `services.due` and the reminders from the overview table. At the due time it wakes the matching (plugin, partition) instance through per-partition assembly. It runs no business logic.

Package name: `@molis-ai/molis-work-service-scheduler`. It is an internal workspace package, used through the repository build and Host assembly.

## A typical call

A plugin registers a due entry in the Home database (`home/home.db`, `DUE_REGISTRY_HOME_TABLES`, block `"home"`) with `services.due.register({ entry_key, due_at })` (batch 113, `113-4 ②` deleted the old shared project database `ScheduleService` / `services.scheduler` / `background.wakeups`). At the due time, `DueTimer` wakes only the matching (plugin, partition) instance through per-partition assembly and calls the instance’s `onDue` handler. It does not wake other partitions that are asleep (`S-partition-wake-scope`). An entry that is missed beyond the grace period (`RUN_MISSED_GRACE_MS`) is never run late; it is recorded as expired (user decision 2026-12-06 §5.3).

An owner that offers undo until the first missed occurrence calls `services.due.trackUntilMissed(entryKey)` once before registering a new entry. Its undo action calls `confirmUnmissed(entryKey)` to expire the local mark if a time was already missed before the next scan. The mark holds no timestamps or task contents. A missed occurrence or explicit cancellation removes it. Disabling the plugin clears wakes but preserves unexpired marks with retained local data. The 30-day history remains independent.

An entry that repeats is registered with `services.due.repeat(entryKey, timing)`. The registry keeps the rule or interval, works out the next time with the SDK's one calendar arithmetic, and advances the entry after each wake and past each missed time. When the original occurrence has expired, an interval wakes only for its latest tick within the grace period, including its exact boundary. A time skipped during a hold stays skipped when the Host returns. Platform services register in the same way under their own owner: the assistant's follow-ups are entries of `system.assistant`.

The person can hold back what a partition does by itself until a time (`DueRegistry.hold`, the Host's `automatic.hold`). Entries that repeat skip the times in between. Ending a hold early restores all remaining occurrences, including those of a finite rule whose last date was inside the hold. Entries that watch, and single ones registered with `work: true`, keep their own time and are handed out once the hold is over (`held_until`), so they are not missed. What is under way goes on, and a watch that only waits for its end says so (`under_way`) and hears of it at once. Reminders are registered without it and still come.

The registry is also where every change of an object that its owner names is reported, whether or not anyone waits for it (`DueRegistry.report`; the Host's one way in is `partitionObjectsChanged`). Each line says which object it was, what happened (`made`, `changed`, `gone`), its version and its state where the owner said them, and the pieces of work it was done for. It never says what is in the object: a state that is not one plain word is left out, a version that is no plain token is kept as its digest, and a kind or id too long for an address is refused. The same version told again is no change, and an object that was deleted and is there again is `made`. Lines are kept for 30 days, and longer while an entry has still to hear of them.

An entry can wait for one object to change (`services.due.watch`, `DueRegistry.watch`). It keeps only how far it has heard; the registry places it a while after the last change it has not heard of and hands it over once. Such an entry is never expired.

A part of the platform (an owner named `system.*`) can subscribe to more (`DueRegistry.subscribe`, in the Host `platformDueEntries(home, owner).subscribe`): one object, all of one kind, or whatever changes in the project, and from a time or a version on that lies before the subscription. What is handed over names each object once, as it last changed (`entry.change.changes`), at most 500 changes at a time; the rest falls due right after. `missing: true` says that the register does not reach back to that beginning, so what happened before has to be looked up with the owners. With `not_of` it does not hear what one piece of its owner's own work did or had done, so that nothing waits for itself; what somebody else did because of that is heard. `DueRegistry.lastOf` says what was told last of one object, whoever did it. A plugin is refused.

When a wake fails, the timer waits a minute after the failure before retrying, doubling the delay on each consecutive failure up to 30 minutes. Waiting for the previous wake and attempting delivery do not count towards the delay. The original due time and missed-run rules still apply. The 124-8 timer test in `tests/scheduler.test.ts` checks both sides of the first two retry times.

## Where to read the code

The public entry is [src/index.ts](src/index.ts). Production callers use the package name; the links below are for locating the implementation and are not examples of deep imports.

| File | Purpose |
| --- | --- |
| [src/index.ts](src/index.ts) | The package's public entry, Home due registry, cursor paging, overview reminder sync and `DueTimer` |

To compare with an existing caller, read [apps/local-host/src/partition-platform-services.ts](../../apps/local-host/src/partition-platform-services.ts).

## Integration and boundaries

It owns no cron expressions, Automation rules, Feed source intent or business task state. Task state, leases and idempotency receipts belong to each plugin's own partition database (for example `plugins/native/schedule` and `plugins/native/feed`).

Workspace dependencies: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`.

## Local development

Run the commands below in the **repository root**, with Node.js 24.15.x and pnpm 11.9.0. For first-time setup, run `pnpm install --frozen-lockfile --offline` and `pnpm build`; after that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-service-scheduler typecheck
pnpm --filter @molis-ai/molis-work-service-scheduler build
```

Examples of existing behavior and regressions: [scheduler.test.ts](../../tests/scheduler.test.ts), [partition-platform-services.test.ts](../../tests/partition-platform-services.test.ts). After the build above, run:

```bash
node scripts/run-tests.mjs tests/scheduler.test.ts tests/partition-platform-services.test.ts
```

## Development requirements

The due list pages stably by time, install, partition, entry key and source. The timer uses the due time as of the start of the current pass, and when it handles later pages it still confirms delivery by the original key and due time.

- Owns: the Home-level due registry (`DueRegistry`), the repeat rules and intervals of entries, the wake of `DueTimer`, marking entries missed beyond the grace period as expired, and cleanup by partition or install.
- Does not own: cron expressions, automation rules, source plan intent, business task state and action parameters.
- Public entry: `@molis-ai/molis-work-service-scheduler` (`src/index.ts`, exported through `dist`; do not import into `src/`); contract `@molis-ai/molis-work-contracts/services/scheduler`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`. Direction: contracts, shared utilities and storage adapter ports; it decides no business state ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - The due registry (`src/index.ts`, unified work partition §6.1): the `due_*` tables in `home/home.db` (`DUE_REGISTRY_HOME_TABLES`, block `"home"`) register plugins' own due entries and the reminders read from the overview table's reminder column, by (install, partition, key). One `DueTimer` wakes, at the due time, only that one (plugin, partition) through per-partition assembly and starts no other partition. Different owners are woken side by side, so a slow one holds up only itself, whenever the others fall due (`S-partition-wake-scope`); an entry waits for the one before it of its own owner, at most five minutes. An entry missed while the machine was off or asleep (beyond the grace period `RUN_MISSED_GRACE_MS`) is never run late; it is recorded as expired directly and nothing wakes (ruled by the user, 2026-12-06 §5.3). An overview reminder fires once per key and time. When a partition is deleted, or a plugin is disabled in a partition or uninstalled, its entries here are cleared with it (`tests/partition-platform-services.test.ts`).
  - Changes are reported in one place (`due_changes`, with `due_change_works` for the pieces of work behind each). One that tells the version told last is none. Nothing of an object's content gets in.
  - An entry that waits for a change (`due_waits` with how far it has heard, and `due_waits_under_way` for those that only wait for the end of what goes on, which a hold does not keep back) is due only while there is a change it has not heard of. It is handed over however late, and only what it carried counts as heard afterwards.
  - Only the platform's own parts wait for a kind or a project, or from before they began to wait (`S-partition-wake-scope`).
  - It runs no business logic; it only wakes the matching plugin instance as registered.
- Run after a change: `node scripts/run-tests.mjs tests/scheduler.test.ts tests/recurrence.test.ts tests/partition-platform-services.test.ts`
- Related handbooks: [docs/horizontal/scheduler.md](../../docs/horizontal/scheduler.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Architecture and current implementation index](../../docs/SSOT-MATRIX.md)
- [Scheduler service notes](../../docs/horizontal/scheduler.md)

- SSOT: `docs/SSOT-MATRIX.md`
- Contract: `@molis-ai/molis-work-contracts/services/scheduler`
