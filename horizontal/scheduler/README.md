# Wake at the due time (the Home due registry)

The Home-level unified due registry (`DueRegistry`) and timer (`DueTimer`). It stores the due entries that partition plugins register through `services.due` and the reminders from the overview table. At the due time it wakes the matching (plugin, partition) instance through per-partition assembly. It runs no business logic.

Package name: `@molis-ai/molis-work-service-scheduler`. It is an internal workspace package, used through the repository build and Host assembly.

## A typical call

A plugin registers a due entry in the Home database (`home/home.db`, `DUE_REGISTRY_HOME_TABLES`, block `"home"`) with `services.due.register({ entry_key, due_at })` (batch 113, `113-4 ②` deleted the old shared project database `ScheduleService` / `services.scheduler` / `background.wakeups`). At the due time, `DueTimer` wakes only the matching (plugin, partition) instance through per-partition assembly and calls the instance’s `onDue` handler. It does not wake other partitions that are asleep (`S-partition-wake-scope`). An entry that is missed beyond the grace period (`RUN_MISSED_GRACE_MS`) is never run late; it is recorded as expired (user decision 2026-12-06 §5.3).

An owner that offers undo until the first missed occurrence calls `services.due.trackUntilMissed(entryKey)` once before registering a new entry. Its undo action calls `confirmUnmissed(entryKey)` to expire the local mark if a time was already missed before the next scan. The mark holds no timestamps or task contents. A missed occurrence or explicit cancellation removes it. Disabling the plugin clears wakes but preserves unexpired marks with retained local data. The 30-day history remains independent.

An entry that repeats is registered with `services.due.repeat(entryKey, timing)`. The registry keeps the rule or interval, works out the next time with the SDK's one calendar arithmetic, and advances the entry after each wake and past each missed time. When the original occurrence has expired, an interval wakes only for its latest tick within the grace period, including its exact boundary. A time skipped during a hold stays skipped when the Host returns. Platform services register in the same way under their own owner: the assistant's follow-ups are entries of `system.assistant`.

The person can hold back what a partition does by itself until a time (`DueRegistry.hold`, the Host's `automatic.hold`). Entries that repeat skip the times in between. Ending a hold early restores all remaining occurrences, including those of a finite rule whose last date was inside the hold. Entries that watch, and single ones registered with `work: true`, keep their own time and are handed out once the hold is over (`held_until`), so they are not missed. What is under way goes on, and a watch that only waits for its end says so (`under_way`) and hears of it at once. Reminders are registered without it and still come.

An entry can also wait for one object to change (`services.due.watch`, `DueRegistry.watch` and `changed`). Whoever writes the object tells the registry, which places the entry a while after the last change and hands it over once. Such an entry is never expired.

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
  - An entry that waits for a change (`due_watches`, `due_watch_changes`, `due_watch_change_works` for the pieces of work behind each, and `due_watches_under_way` for those that only wait for the end of what goes on, which a hold does not keep back) is due only while there is a change to hand over; one whose version was heard before is none. It is handed over however late, and only what it carried is let go of afterwards.
  - It runs no business logic; it only wakes the matching plugin instance as registered.
- Run after a change: `node scripts/run-tests.mjs tests/scheduler.test.ts tests/recurrence.test.ts tests/partition-platform-services.test.ts`
- Related handbooks: [docs/horizontal/scheduler.md](../../docs/horizontal/scheduler.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Architecture and current implementation index](../../docs/SSOT-MATRIX.md)
- [Scheduler service notes](../../docs/horizontal/scheduler.md)

- SSOT: `docs/SSOT-MATRIX.md`
- Contract: `@molis-ai/molis-work-contracts/services/scheduler`
