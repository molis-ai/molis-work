# Schedule: things done at a time

Schedule does one thing: at a time, once or by a repeat rule, it has something carried out in the background. What a person sets is done by the Assistant in an ordinary conversation of its own; what another plugin sets is that plugin's own action. Days, appointments and reminders for people are not here: they belong to Jelly's calendar and to Todo.

Package name: `@molis-ai/molis-work-plugin-schedule`. An internal workspace package, used through the repository build and Host assembly.

## A typical call

A person writes a task on the page, or the Assistant drafts one, and both call `schedule.tasks.create` with `at` or `repeat`. Schedule stores the task and puts one entry in the platform's due registry (`services.due`). At the time the platform wakes only this plugin in this partition (`onDue`). Schedule calls `assistant.scheduled.run`, which opens the conversation, and writes down which conversation it was. The page asks the Assistant how that conversation stands; it never copies what was said.

Another plugin calls `schedules.add` with the local name of one of its own actions, and `schedules.cancel` to take it back.

## Where to read the code

The public entry point is [src/index.ts](src/index.ts). Production calls use the package name; the links below only help you find the implementation and are not deep-import examples.

| File | Purpose |
| --- | --- |
| [src/manifest.ts](src/manifest.ts), [src/registration.ts](src/registration.ts) | The Manifest and the one main page |
| [src/actions.ts](src/actions.ts), [src/action-schema.ts](src/action-schema.ts) | Every action, its input and what a row answers |
| [src/runtime.ts](src/runtime.ts) | What happens when a time comes, and which entries the registry holds |
| [src/database.ts](src/database.ts), [src/store.ts](src/store.ts) | The three tables and their reads and writes |
| [src/runs-overview.ts](src/runs-overview.ts) | Upcoming and missed runs for the running panel and the home page |
| [src/replication.ts](src/replication.ts) | Copying tasks to another device in the personal space |
| [src/browser/client.ts](src/browser/client.ts), [src/browser/views.ts](src/browser/views.ts) | The page: the table, one row's detail and the form |

## Integration and boundaries

Schedule keeps no clock and no next time. The registry in [`horizontal/scheduler`](../../../horizontal/scheduler/README.md) owns both, repeats an entry by its rule, and passes over a time nobody was running for. How a rule is written and edited is the platform's too: `RecurrenceTiming` in the contract, the calendar arithmetic in `@molis-ai/molis-work-plugin-sdk`, and the editor in `@molis-ai/molis-work-plugin-sdk/recurrence-editor`.

It uses `services.database`, `due`, `installations`, `notifications`, `model`, `background` and the public action catalog. It declares no Agent role, prompt or model call of its own.

Workspace dependencies: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`.

## Development requirements

- Owns: what is to be done and when (`schedule_tasks`, `schedule_operations`), one row for each time that came (`schedule_runs`), and the notices still to be handed over (`schedule_pending_notifications`).
- Does not own: the clock, repeat arithmetic, the conversation a time opened, the execution of another plugin's action, people's reminders.
- Public entry: `@molis-ai/molis-work-plugin-schedule` (`src/index.ts`, exported through `dist`; do not import deeply into `src/`); contract `@molis-ai/molis-work-contracts/platform/plugin`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`. This package uses Runtime services through contracts and does not import another plugin's implementation ([package boundary rules](../../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - A task's round is unattended, so it only reads (`assistant.scheduled.run`, decision D-23). What the person says in that conversation afterwards starts rounds like any other. Deleting a task keeps the conversations it opened, and turning Schedule off does not stop one already open: they are the Assistant's.
  - One time is carried out once. The run row is written before anything is asked for, and the conversation is opened under a request id made of the task and the time. One of a task's own times that was cut off (the Host stopped, the plugin started again) is asked for again within the grace under the same request, which answers the conversation already opened; after the grace it says it was interrupted. A "run now" is never asked for again: its caller may have called it off (C-09).
  - A project's times are carried out one after another, each waiting at most five minutes for the one before it. An operation whose last run is still under way at its next time is tried again within the grace, and then missed.
  - What Schedule would not hear of otherwise (a missed time, a run cut off) is caught by the platform's reserved refresh (`OVERVIEW_REFRESH_ENTRY_KEY`), kept for just after the first of them.
  - A missed time (`RUN_MISSED_GRACE_MS`, 10 minutes) is never made up. It is read from the registry (`services.due.missed`) and shown among the runs; nothing about it is stored here.
  - The person is told under two kinds (`notifications.channels`): `done` and `failed`, which takes in a missed time. How a conversation ended is told by the Assistant under these kinds (`tell` of `assistant.scheduled.run`); one that never opened, an operation's failure, a run of one whose outcome is unknown, its result when its plugin asked (`notify_done`), and the times missed since a timer last ran, as one notice, are told here.
  - An operation whose outcome is unknown, or that was stopped part way, is never repeated on its own (C-08). It waits under "review", its later times wait with it, and only a person decides (`schedule.operations.recover`, not offered to plugins). They are told once each time it comes to that; deciding takes it down. `retry` can repeat what the run already did; the page says so before the choice. It is refused while the plugin cannot be asked, and a retry that was paused, or whose plugin went before its turn, leaves the run unknown again.
  - While an operation's plugin is not running, its time is tried again within the grace and then missed. Once the plugin is uninstalled, its operation is removed at the next time.
  - A failure is stored as the dictionary key its owner sent, when Schedule may name that key (`pluginMayNameTextKey`); other words are not kept. Every failure of its own is an `ActionError` with the code `schedule.invalid`, `schedule.not_found` or `schedule.plugin_unavailable`.
  - Deleting is permanent (C-08): the page asks through a danger confirmation that names it.
  - There is no limit on how many tasks or operations are kept, nor on how far ahead a time may be.
- Personal-space sync can carry tasks. On the receiving device they arrive turned off; the registry's entries, the runs and other plugins' operations are not copied.
- The page reads its first screen with the frame (`stage_data`) and again on `host.onRefresh`. A refresh keeps the open row, how far the table was read and what is being written.
- Run after a change: `node scripts/run-tests.mjs tests/schedule.test.ts tests/schedule-host.test.ts tests/schedule-replication.test.ts tests/schedule-resident-runtime.test.ts tests/feed-inbox-schedule-error-model.test.ts`
- Also run for page changes (needs local Chrome): `node scripts/run-tests.mjs tests/schedule-isolated-page.e2e.test.ts`
- Related handbooks: [docs/horizontal/scheduler.md](../../../docs/horizontal/scheduler.md), [skills/molis-plugin-dev/elements.md](../../../skills/molis-plugin-dev/elements.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Local development

Run the commands below from the **repository root**, with Node.js 24+ and the pnpm configured by the repository. For the first setup run `pnpm install --frozen-lockfile` and `pnpm build`; after that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-plugin-schedule typecheck
pnpm --filter @molis-ai/molis-work-plugin-schedule build
node --import tsx --test tests/schedule.test.ts
```

## Further reading

- [Architecture and current implementation index](../../../docs/SSOT-MATRIX.md)
- [The confirmed screens, `#time-125`](../../../docs/design/whole-product/README.md)
- [Batch 125](../../../specs/post-anticorruption-roadmap/reference/batches/125.md)

- SSOT: `docs/SSOT-MATRIX.md`
- Contract: `@molis-ai/molis-work-contracts/platform/plugin`
