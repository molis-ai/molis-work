# Schedule

Use Schedule to run one-time or recurring Assistant tasks in the background. Each run opens its own conversation. The page also lists automatic tasks managed by other plugins. Those plugins register their own times through `services.due` and publish their tasks through `defineSelfRunningAction`. Jelly handles calendar events and Todo handles reminders.

Package name: `@molis-ai/molis-work-plugin-schedule`. An internal workspace package, used through the repository build and Host assembly.

## A typical call

The workbench, the Assistant and other approved callers use `schedule.tasks.create` with either `at` or `repeat`. Schedule stores the task and registers it with `services.due`. When it is due, the platform wakes this plugin in the relevant partition (`onDue`). Schedule invokes `assistant.scheduled.run` and saves the conversation ID. The page reads the status and latest reply from the Assistant. Editing a time or repeat rule re-enables an inactive task unless setup is unfinished. Editing only the name or instructions leaves its state unchanged.

For a task described in one sentence, `schedule.sentence.read` uses the default text model to suggest a name, instructions, and time. The page previews them for confirmation before calling `schedule.tasks.create`. With no model, the page opens the form directly. If the model returns a missing, invalid or conflicting time, the form retains the task text for manual scheduling.

The first save of a new task and retries from that same editor, including a sentence continued by hand, share one `request_id`. The plugin records the task ID with the platform request in the same write. A repeated input finds the task in its current state, even after a restart. If the Assistant is still accepting the chosen plugin, the check waits for the outcome without assigning the work again. A different input cannot reuse the request. A fresh editor starts a new request, even for identical words.

If a reply was lost and the person has since made changes, open the task already created. Keep the new edits for review alongside its saved schedule. Only a further explicit save changes its timing, words or choice of plugin. If the task was removed, including after a refused hand-off, keep the draft and require a new press to create it again. Never run the model again to recover an answer or offer a new undo for a recovered task. Verify with the Schedule bench and the isolated page's lost-response scenario.

Record one undoable creation when the task is ready, in the same write that enables it. Replaying a request or looking up its result issues no new undo. Deleting and restoring an unfinished task, or undoing its activation, leaves it paused for review. A review made before an undo is no longer current, even within the same clock tick.

Before confirming a recovered edit, check the same task again. A different time, a later pause or a changed choice of plugin leaves the task as it stands. Show the latest schedule and keep the person's edits for another decision. A lost reply to the edit itself must not discard a change back to the original time or repeat a change already saved. Changes to unrelated fields stand.

When creating a task with a chosen plugin, save the task paused until the Assistant has recorded that choice. A power cut or forced stop before activation leaves **one unfinished, paused task**, even if the Assistant already kept the choice. On restart and on a retry show the actual choice, if any. Keep unsaved choices in the open editor for review. Never retry the hand-off, ask for permission or run the unfinished task on its own. The person checks the words, time and plugin on the task page and turns it on explicitly. Wait for the task and chosen plugin to be readable. Check both the task revision and the Assistant's actual plugin and folder against what the person saw: a stopped change can leave a new choice with the old task revision. Editing its time alone leaves it paused. An ordinary pause still works as before. The local marker belongs to Schedule, and the choice and authorization still belong only to the Assistant.

An outright refusal before the choice is made still removes the new task. Once the task and plugin are both ready, ask for authorization as usual. Stopping at that card leaves the completed setup in place. Check both stoppages by restarting the Schedule bench, replaying the original request and advancing the clock.

`schedule.others.read` delegates to `automatic.read` with the caller’s permissions. It lists workflows, recurring source updates and conversation follow-ups. Owners can offer `automatic.stop` through `schedule.others.stop`. Edit or restart a task in the plugin that owns it. The page delegates project-wide pauses to `automatic.hold` through `schedule.others.hold`.

## Where to read the code

The public entry point is [src/index.ts](src/index.ts). Production calls use the package name; the links below only help you find the implementation and are not deep-import examples.

| File | Purpose |
| --- | --- |
| [src/manifest.ts](src/manifest.ts), [src/registration.ts](src/registration.ts) | The Manifest, action definitions, database schema, page styles and workbench registration |
| [src/plugin.ts](src/plugin.ts), [src/shared.ts](src/shared.ts) | Plugin entry, action handlers, input schemas, timing rules and error codes |
| [src/runtime.ts](src/runtime.ts) | What happens when a time comes, and which entries the registry holds |
| [src/store.ts](src/store.ts) | Reads and writes for the schedule tables |
| [src/sentence.ts](src/sentence.ts), [prompts/](prompts) | Reading one line into a time and what to do |
| [src/directory.ts](src/directory.ts) | The directory beside the page: what is still to come |
| [src/replication.ts](src/replication.ts) | Copying tasks to another device in the personal space |
| [src/browser/client.ts](src/browser/client.ts), [src/browser/views.ts](src/browser/views.ts) | The task list, its search and filters, and navigation in the order shown |
| [src/browser/detail.ts](src/browser/detail.ts), [src/browser/editor.ts](src/browser/editor.ts) | Task details, latest result, recent runs, and the dialog for creating or editing a task |

## Integration and boundaries

Schedule keeps no clock and no next time. The registry in [`horizontal/scheduler`](../../../horizontal/scheduler/README.md) owns both, repeats an entry by its rule, and passes over a time nobody was running for. How a rule is written and edited is the platform's too: `RecurrenceTiming` in the contract, the calendar arithmetic in `@molis-ai/molis-work-plugin-sdk`, and the editor in `@molis-ai/molis-work-plugin-sdk/recurrence-editor`.

It uses `services.database`, `due`, `notifications`, `model`, `background` and the public action catalog. It declares no Agent role. Its one model call is the reading of a line above, with its own editable prompt.

Workspace dependencies: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`.

## Development requirements

- Owns: what is to be done and when (`schedule_tasks`), one row for each time that came (`schedule_runs`), local undo records (`schedule_changes`), and the notices still to be handed over (`schedule_pending_notifications`).
- Does not own: the clock, repeat arithmetic, the conversation a time opened, the times other plugins keep, people's reminders.
- Public entry: `@molis-ai/molis-work-plugin-schedule` (`src/index.ts`, exported through `dist`; do not import deeply into `src/`); contract `@molis-ai/molis-work-contracts/platform/plugin`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`. This package uses Runtime services through contracts and does not import another plugin's implementation ([package boundary rules](../../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - A task's round is unattended, so it only reads (`assistant.scheduled.run`, decision D-23). What has to be changed goes to the plugin the person chose for the task (`hand_to`, decision 129 ⑨). The Assistant keeps that choice under the task's ID (`assistant.scheduled.arrange`) and reads it back with the runs. Only the prior choice is kept here for undo. It does not sync to another device, where the person chooses again. It holds for the words it was made for: whoever may not choose (an external tool, a workflow, another plugin) and changes them leaves nobody chosen. The page asks for the person's yes by itself after saving (`schedule.tasks.let`); an Agent's call asks before it answers, once the task and its plugin are written, which stand whatever comes of the card. What the person says in that conversation afterwards starts rounds like any other. Deleting a task keeps the conversations it opened, and turning Schedule off does not stop one already open: they are the Assistant's. The same card says to which repository that plugin's work could be pushed from there, and lets it with the yes or leaves it out; at its times nobody is asked anything, and a step that was not allowed is left undone and named in the result (S-push-standing).
  - One time is carried out once. The run row is written before anything is asked for, and the conversation is opened under a request id made of the task and the time. One of a task's own times that was cut off (the Host stopped, the plugin started again) is asked for again within the grace under the same request, which answers the conversation already opened, or opens one where no round had begun; after the grace it says it was interrupted. A "run now" is never asked for again: its caller may have called it off (C-09).
  - A project's times are carried out one after another, each waiting at most five minutes for the one before it.
  - What Schedule would not hear of otherwise (a missed time, a run cut off) is caught by the platform's reserved refresh (`OVERVIEW_REFRESH_ENTRY_KEY`), kept for just after the first of them.
  - A missed time (`RUN_MISSED_GRACE_MS`, 10 minutes) is never made up. It is read from the registry (`services.due.missed`) and shown among the runs; nothing about it is stored here.
  - The person is told under two kinds (`notifications.channels`): `done` and `failed`, which takes in a missed time. How a conversation ended is told by the Assistant under these kinds (`tell` of `assistant.scheduled.run`); one that never opened, and the times missed since a task last ran, as one notice, are told here.
  - A failure is stored as the dictionary key its owner sent, when Schedule may name that key (`pluginMayNameTextKey`); other words are not kept. Every failure of its own is an `ActionError` with the code `schedule.invalid`, `schedule.not_found` or `schedule.conflict`.
  - The page offers the creator one undo via `schedule.tasks.revert` with the original `change_id`. An edit, a run or a missed time prevents undo. `services.due.trackUntilMissed` starts when the creation finishes. Undo checks `confirmUnmissed` even after the 30-day history expires. A restart does not renew or expire that mark, and an occurrence skipped during a hold is not a miss. A refused undo never falls through to deletion.
  - The page names the task and asks before deleting it. A different revision cancels the deletion. Deletion clears the run history and pending notifications. The Assistant retains existing conversations. A deletion can be undone within 30 days, including the list of runs.
  - There is no limit on how many tasks are kept, nor on how far ahead a time may be.
- Personal-space sync can carry tasks. On the receiving device they arrive turned off; the registry's entries and the runs are not copied.
- The page reads its first screen with the frame (`stage_data`) and again on `host.onRefresh`. A refresh keeps the selected task, filters, expanded run, loaded pages and unsaved draft. Search and filters cover loaded tasks and the page offers to load more when needed.
- An open page follows a run by itself (running, waiting for your reply, done or failed). The Host sends `host.assistant.work.changed@1` to the plugin whose time opened a conversation, and the `directory` view names that event in `refresh.triggers`. The page keeps no timer for it.
- Run after a change: `node scripts/run-tests.mjs tests/schedule.test.ts tests/schedule-host.test.ts tests/schedule-replication.test.ts tests/schedule-resident-runtime.test.ts tests/feed-inbox-schedule-error-model.test.ts`
- Also run for page changes (needs local Chrome): `node scripts/run-tests.mjs tests/schedule-isolated-page.e2e.test.ts tests/schedule-live-status.e2e.test.ts`
- Related handbooks: [docs/horizontal/scheduler.md](../../../docs/horizontal/scheduler.md), [skills/molis-plugin-dev/elements.md](../../../skills/molis-plugin-dev/elements.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Local development

Use Node.js 24.15.x and pnpm 11.9.0 from the **repository root**. On the first run, use `pnpm install --frozen-lockfile --offline` and `pnpm build`. Then check this package with the following commands.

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
