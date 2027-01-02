# Scheduler (the Home's unified due registry)

**In plain words:** it is the one clock of the Home. It stores the due entries and overview reminders that partition plugins register through `services.due`, and puts an entry that repeats on its next time by itself. At the due time it only cold-wakes the matching (plugin, partition) instance and calls its `PluginDefinition.onDue`. It does not run business work and does not understand why something is triggered.

**Authoritative package description:** [`horizontal/scheduler/README.md`](../../horizontal/scheduler/README.md) (package name `@molis-ai/molis-work-service-scheduler`; the implementation is in `src/index.ts`).

## Provides

- **The Home's unified due registry (`DueRegistry`) and a single timer (`DueTimer`)**: persisted in the Home block `home` (`<Home>/home/home.db`, see [HOME-DATA.md](../system/HOME-DATA.md)), obeying `L5-12` (`MAX_TIMER_MS = 2 ** 31 - 1`).
- **The plugin public entry `services.due` + `PluginDefinition.onDue`**:
  - A plugin registers or updates a due entry through `services.due.register({ entry_key, due_at })`, and reads its own due entries with cursor paging through `services.due.list({ cursor, page_size })`.
  - At the due time the Host, through `PartitionPluginHost`, cold-wakes only the matching `(plugin_uuid, partition_id)` instance and calls `PluginDefinition.onDue(entry, context)` once for each due entry. Different owners are woken side by side; one owner's entries run one after another, each waiting at most five minutes for the one before it. It does not wake other dormant partitions (`S-partition-wake-scope`). Built-in plugins and externally installed plugins share the same wake path.
  - `services.due.repeat(entry_key, timing)` registers an entry that repeats. `timing` is a calendar rule (`RecurrenceTiming`: every N days, weeks, months, quarters or years, with the day, the month end, an end date or a count, the clock time and the time zone) or a plain interval (`{ every_minutes, from }`). The plugin neither registers it again nor works out dates. The same rule again changes nothing; another rule replaces it; `null` means the rule has no time left.
  - `time_zone: null` follows this computer's clock, and the entry is put on its new time when the computer moves to another zone.
  - `services.due.watch(entry_key, { subject })` registers an entry that waits for one object to change. It has no time of its own: a change puts it in the list, two minutes after the last one and half an hour after the first at the latest (`quiet_ms`, `most_ms`), and it leaves the list once it is handed over. It is never overdue: what changed while the Host was off is handed over when it returns, once. `onDue` gets `change` (which of the plugin's own pieces of work did it, which of them set off whoever did, whether anyone did with none of its work behind it, whether it was deleted). The registry keeps the pieces of work behind each change, whoever's they are, and the Host lets what the wake does carry them on. A version already heard is not a change. Another plugin's object needs `actions:delegate`, asked when it registers and before it is handed over. `{ thing: { slot_id, kind, name } }` waits for one thing of an outside service instead (S-97): the platform asks the service for it with the account bound to the plugin's own slot (`apps/local-host/src/plugin-service-watches.ts`) and reports the change here; that needs the two permissions of `connector.pull` as well, asked again each time.
  - `services.due.missed()` answers the times this instance missed in the last 30 days, so a page can say so without keeping its own list.
  - Before any write, the `onDue` callback must first call `await context.beforeEffect()` (to keep `C-09`: zero writes after cancel, revoke or disable).
- **The change register, for the platform itself**: every change of an object that its owner names is reported to the registry through `partitionObjectsChanged`, with what happened and where the object stands now, never its contents, and is kept for 30 days. A part of the platform (`system.*`) subscribes to one object, one kind or the whole project through `platformDueEntries(home, owner).subscribe`, also from a time or version before it began to wait, or reads what changed since a time without waiting (`since`); plugins can do neither (`S-partition-wake-scope`). What another device did is reported as it comes in by sync (`partitionObjectsSynced`), gathered for half a second, and only the platform's own subscriptions and `since` have it: a plugin's `watch` does not. See the [package description](../../horizontal/scheduler/README.md).
- **Overview reminder sync**: when a plugin writes `molis_overview_rows.remind_at` in a transaction on its own separate partition database, the platform keeps the matching due registration in sync and, at the due time, wakes only the plugin in that partition.

## Overdue and no catch-up (D14)

- The single constant for the overdue grace period is `RUN_MISSED_GRACE_MS = 10 * 60 * 1000` (10 minutes, defined in `packages/contracts/src/platform/work-schedule-types.ts`).
- A repeating entry notes each time it missed and goes on to the next one; a gap of a plain interval is noted once.
- An entry that waits for an object to change has no time to miss (see `services.due.watch` above).
- A scheduled entry whose grace period was missed while offline or asleep is always recorded as overdue and **is not run to catch up** (user ruling 2026-12-06 §5.3 and [decision 88](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-88) D14 of 2026-12-08).
- When a scheduled task runs at its due time, the executor's permissions are checked again. Notifications that are already queued are still delivered as they stand ([decision 88 supplement A6](../../specs/slimming-and-unified-permissions/spec.md#ruling-28-supplement)).

## Retired old interfaces (never reference them again)

Batch 113 (`113-4 ②`) removed for good the old shared project database `ScheduleService`, `services.scheduler` (`PluginScheduleClient`), the Manifest `background.wakeups`, the 30-second all-project polling timer, and the old Builder migration compatibility logic. For details and examples of the current way, see [`skills/molis-plugin-dev/elements.md`](../../skills/molis-plugin-dev/elements.md).

## Does not own

Cron expressions, Automation rules, Feed source intent or business task state. The rule's type and schema are in the contract (`packages/contracts/src/platform/recurrence.ts`), and its calendar arithmetic is in the plugin SDK (`packages/plugin-sdk/src/recurrence.ts`), because plugins may not import a horizontal service and need both to show the next times. Task state, leases and idempotency receipts belong to each plugin's own separate partition database (such as `plugins/native/schedule` and `plugins/native/feed`).

## Current source and requirements

`horizontal/scheduler` + the Host wiring in `apps/local-host/src/partition-platform-services.ts`. For requirements see `specs/unified-partition-plugins/spec.md` §6.1 and `specs/archive/schedule-plugin/spec.md`.
