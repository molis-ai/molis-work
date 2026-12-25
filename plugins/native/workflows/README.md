# Workflows

A workflow is an ordered list of steps. The person starts it once and it goes on by itself, stopping only when something is theirs to decide. What a step can do comes from the action catalog: whatever a plugin opens to workflows is there, whoever made the plugin.

| Step | What it does | What it hands on |
| --- | --- | --- |
| `ability` | Runs one catalog action, its input filled from fixed values and earlier results | The action's output |
| `ai`, `how: "write"` | Has the text model write from chosen results (`prompts/workflows.write.md`), in the way of the role it names | `title`, `text`, and each further part the person named |
| `ai`, `how: "work"` | Hands the request to the Assistant or a role chosen for it (the person's, or one a plugin brings): a conversation that works with its own tools | `text`, its answer |
| `judge` | Decides how the run goes on, by a published judgment rule or a plain comparison: on, ended, or by the path its answer is on | `choice`, `passed` |
| `each` | Does its own steps for each thing in a list, one after another | `done`, `skipped`: how many went which way |
| `review` | Waits for the person to read, and change, a text | `text` as they left it |

## Where things are

- `shape.ts`, `steps.ts`: the steps, reading a value by path (`rows[].email`), filling a blank, reading saved or received steps.
- `tree.ts`: steps inside steps. Walking, finding and changing them, which steps surely ran before one, and how one is named by number (`3.1`, counted on from path to path).
- `catalog.ts`: abilities, their blanks and what they hand on, the objects a person can pick, judgment rules. Everything is read from the caller's own directory.
- `run.ts`: a run and how a step changes it. `execute.ts`: carries a run on, one step after another.
- `runs.ts`: which runs are being carried on here just now, how each really stands, and going on with and stopping them, for whoever pressed or as the workflow itself. `uses.ts`: what a workflow's steps use as it is now, and what keeps one from running.
- `actions.ts`, `store.ts`, `search.ts`, `replication.ts`: what a caller may ask for, one library per partition, search and sync.
- `auto.ts`: what the person agreed to when they let a workflow start by itself, as one line for each thing it does and on which way. `auto-actions.ts`: turning that on and off, its times, and what comes of them.
- `carried.ts`: a workflow as another project takes it with a saved setup, and how one comes in (`adopts`).
- `browser/`: the page. `start.ts` is its first line: when the workflow starts, and whether it may do so by itself. `words.ts` is how a step reads as a sentence, `picker.ts` what opens under a word, `draw.ts` the page, `client.ts` what a press does.

## Rules

- **Steps run as whoever started the run**: the person, a client, or the workflow itself. They go through `actions:delegate`, checked again before every step. The plugin's own identity runs nothing.
- **It starts by itself only where the person turned that on**, on this computer, on the platform's own card (`host.grantCard`, [S-unattended-work](../../../docs/system/security-invariants/S-unattended-work.md)). Anyone who edits a workflow may write down when it starts (`start`); that turns nothing on. A run that started this way (`by`) goes as the workflow itself: it reaches what the card listed and nothing else (a search or another action that declares `reads_project` may read what the person can see in the project, where the card said so, but not what a plugin keeps to the person alone and no file in the project's folders; an action that goes through one that the card did not name is refused), a letter and work with tools wait for the person. Their press does that one step as them, and so it does with a step that was refused with nobody there; everything after it goes on as the workflow again. What the person edits is weighed against what they agreed to (`agreementOf`, `beyond`): doing more, or taking out what held back the steps after it (a judge, a text to read first, a step done for each new thing), stops it until they have looked. Once it is off, what they take up again of a run it had begun is theirs (`by.taken`) and goes on as them.
- **An edit that adds nothing leaves it on.** The person's own words, order, time and steps taken away do not matter; a new thing to do, another answer, another object or another query stops it until they have looked, and taking the addition away puts it back. An edit by the Assistant, an outside tool or another computer turns it off.
- **It can start because one object changed** (`start.watch`, `services.due.watch`). What its own runs changed starts nothing: each call says which run it is for. A change another workflow made does, and the run remembers whose (`by.from`); when that leads back here the two would go on for ever, so this one stops and says which other it was. So it does when another plugin made the change because of what this one did (`led`), and then which plugin that was is not known here. A change that comes while a run is not over is owed (`owes`): one more run follows it. If the object is deleted it is turned off.
- **A time that passed is not made up**, and one that comes while the last run is not over is let go; both are said on the workflow's page. A run cut off while nobody was there is found at the next start of the Host (`OVERVIEW_REFRESH_ENTRY_KEY`). Each time such a run comes to stand still the person is told once.
- **A run goes on in the background** (`services.background.start`) from `runs.start`, `runs.answer` and `runs.send`. Each declares `background_job`, and `runs.get` declares `job_report`, so a run started in a conversation is on that conversation's task board under its own name, with its steps below it.
- **Nothing is sent without the person** ([S-irreversible-callers](../../../docs/system/security-invariants/S-irreversible-callers.md)). An `external_send` step saves what it would send and waits. `runs.send` needs the platform's protected decision, which the person makes on the platform's own send card (`host.sendCard`, [S-plugin-send-card](../../../docs/system/security-invariants/S-plugin-send-card.md)): the page only keeps the place for it, and one call with exactly those words is let through (`trusted_send`). Deletions cannot be steps.
- **Work with tools is a conversation** (`services.agents`), one per attempt: in the Assistant, or with the plugin whose role was chosen where that one takes work. The run keeps its id, waits when it waits, goes on with what it answers, and stops it when the run is stopped. What the role wants to change or send is asked in that conversation.
- **What may have happened is not repeated.** `attempted_at` is saved before an action that changes or sends something. If it is still there with nothing carrying the run on, the step is `checking` and the person says what happened. A step under way when the person stops the run is `checking` too. A run cut off anywhere else is `held` and can be tried again. How a run stands is worked out from what was saved each time it is read, and nothing is rewritten at start. A start of the Host only looks for runs that began by themselves and were cut off, so that the person is told.
- **A draft saves unfinished.** `get` answers `gaps`, what keeps each step from running as it stands; `runs.start` refuses while there is one.
- **The last save of a workflow wins** and hands back what stood before. A run is saved only over the run it was computed from (`updated_at`).
- **A run keeps the steps it started with.** Editing the workflow does not change it.
- **A judge step can hold paths** (`JudgeStep.paths`): for each answer, the steps done before the run goes on below. A run keeps one state for every step, those inside paths too, in the order they stand on the page (`laneSteps`); the steps of the paths not taken are `skipped`. An answer on no path ends the run, or with `otherwise: "show"` waits for the person to look first.
- **A step reads only what has surely run** (`stepsBefore`): the steps before it in its own list and around it, never what is inside a path beside or above it.
- **A step can be done for each thing** (`EachStep`). Each thing is a small run of its own (`RunItem`, `runOf`), kept in its own row and under the same rules as a run, so one that waits or failed keeps none of the others back, and a send of one goes out while the rest go on. What comes after waits until each has come to its end. One thing done again in a step the run is past (`RunStep.back`) is done beside whatever the run stands at and moves nothing else.
- **Nothing is done twice for the same thing.** What was finished, ended or left out by the person, and whatever already changed something, is remembered by the id its list declares (`result_items`), within the account it was read with. Only a plain refusal says that nothing was changed; one the person has done again is still to be done until it is. The first run on a list, and the first after its query changed, asks what becomes of what was there before. What another open run of the same workflow has taken up is left to that run. A thing with no id, or with one another has, is counted and left out; if that is all of them, the step fails. A list that declares no id is done whole every time, and the page says so. That memory is this computer's own and is not synced.
- **A list is read to its end before anything is done with it**, page after page; one that cannot be is a failed step, never a shorter list.
- **A run synced from another computer can only be read.** A run still open here is never replaced by another computer's copy.
- Text is never cut on its way to the model, to the next step or into a send.
- Each step is reported to the work records (`<plugin_uuid>.step`); a report that fails changes nothing.
- **A workflow that goes to another project takes its steps, judgments and written words.** The objects and accounts picked here, what it watches and starting by itself stay behind. A role is looked up by name there; unless exactly one that is turned on is called that, the step says so (`role` without `ref`) and the workflow does not run until the person picks one. The Assistant never does it in the role's place.
- A published version holds the title and steps only. Opening it again gives the steps new ids and starts nothing.

## Development requirements

- Owns: workflows, their steps and runs, and carrying a run on.
- Does not own: what an ability does, the model, roles and conversations, or the protected decision a send needs.
- Public entry: `@molis-ai/molis-work-plugin-workflows` (`src/index.ts` via `dist`, no deep imports into `src/`; `createWorkflowsPlugin` is the Runtime entry). Contract: `@molis-ai/molis-work-contracts/platform/plugin`.
- Depends on: `@molis-ai/molis-work-contracts` and `@molis-ai/molis-work-plugin-sdk`. Do not import other plugins' implementations ([package boundary rules](../../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - A run sends nothing without the person's protected decision and never deletes ([S-irreversible-callers](../../../docs/system/security-invariants/S-irreversible-callers.md)).
  - Every step reaches its target as whoever started the run, asked again before each one ([S-43](../../../docs/system/security-invariants/S-43.md)), and is never the person's own act ([S-99](../../../docs/system/security-invariants/S-99.md)).
  - Canceled or revoked work writes nothing further (`C-09`); what may have happened is checked by the person, not repeated.
  - A step that stands still keeps the platform's or this plugin's words (`errors.ts`), never another plugin's.
- Run after a change: `tests/workflows-run.test.ts`, `tests/workflows-each.test.ts`, `tests/security-invariants-workflow-watch.test.ts`, `tests/workflows-replication.test.ts`, `tests/workflows-delegation.test.ts`, `tests/workflows-plugin.test.ts`, `tests/workflows-assistant-board.test.ts`, `tests/security-invariants-send-card.test.ts`, `tests/workflows-auto.test.ts`, `tests/security-invariants-unattended.test.ts`; for the page, `tests/workflows-ai.e2e.test.ts`, `tests/workflows-each.e2e.test.ts`, `tests/workflows-watch.e2e.test.ts`, `tests/security-invariants-unattended.e2e.test.ts` and `tests/security-invariants-send-card.e2e.test.ts`.
- Related handbooks: [plugin development](../../../docs/platform/PLUGIN-DEVELOPMENT.md), [models and Agents](../../../docs/platform/PROLOGUE-AI.md), [call chains](../../../docs/system/CALL-CHAINS.md).
