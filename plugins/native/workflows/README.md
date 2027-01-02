# Workflows

A workflow runs a sequence of steps. For example, it can read new form submissions, draft a reply for each person and ask you to review each message before sending. Available actions depend on the installed plugins and the caller's permissions.

| Step | Purpose | Result |
| --- | --- | --- |
| `ability` | Call an action with fixed inputs or earlier results | The action's output |
| `ai`, `how: "write"` | Generate text using the chosen role, instructions and inputs | `title`, `text` and any requested fields |
| `ai`, `how: "work"` | Ask the Assistant or a selected role to work in a conversation with tools | The reply as `text` |
| `judge` | Compare values or apply a published rule, then continue, stop or follow a branch | `choice`, `passed` |
| `each` | Run a set of steps for each item in a list | Counts of `done` and `skipped` items |
| `review` | Pause for the person to review or edit text | The reviewed `text` |

## Implementation

- `shape.ts` and `steps.ts` define steps, validate drafts and resolve values such as `rows[].email`. `tree.ts` handles branch traversal, step numbering and edits.
- `catalog.ts` lists available actions, fields, objects and judgment rules. `uses.ts` checks prerequisites. `prompts/workflows.write.md` supplies instructions for writing.
- `run.ts` defines state transitions. `runs.ts` coordinates active and interrupted jobs. `execute.ts` and `execute-steps.ts` advance runs and invoke each step.
- `actions.ts` and `action-handlers.ts` define and handle public requests. `store.ts` persists definitions and runs in each partition. `search.ts` indexes workflows. `replication.ts` validates incoming records.
- `auto.ts` compares grants and edits. `auto-schedule.ts` registers triggers and handles approval. `auto-actions.ts` handles scheduled calls and notifications.
- `carried.ts` exports workflow templates and processes adoption receipts.
- In `browser/`, `start.ts` renders and edits triggers, `words.ts` describes steps, `picker.ts` builds menus, `draw.ts` renders the page and `client.ts` handles interactions.

## Execution and recovery

Drafts may have missing inputs. `get` lists the affected steps in `gaps`. `runs.start` requires a complete draft. The last save wins for each edited field and returns the previous definition. A run keeps its starting definition. Writes check `updated_at` and preserve concurrent changes to other steps.

`runs.start`, `runs.answer` and `runs.send` use `services.background.start` and declare `background_job`. The `runs.get` job report lets a conversation display the run and its steps on the task board. Each step records its outcome under `<plugin_uuid>.step`. Reporting failures leave the outcome unchanged.

A step delegates as the caller who started the run. The host checks `actions:delegate` before each call ([S-43](../../../docs/system/security-invariants/S-43.md)) and distinguishes delegated calls from direct user actions ([S-99](../../../docs/system/security-invariants/S-99.md)). A cancellation or revoked grant prevents further writes (`C-09`).

- **Sending.** An `external_send` step saves a draft and pauses. The host renders `host.sendCard` for the person to review, edit and confirm. One protected decision authorizes one exact message through `runs.send` and `trusted_send` ([S-plugin-send-card](../../../docs/system/security-invariants/S-plugin-send-card.md)). For a list item the request uses its fixed position within the run so a long item ID fits the card contract. A reopened send gets a new version. Deletions are unavailable as steps ([S-irreversible-callers](../../../docs/system/security-invariants/S-irreversible-callers.md)).
- **Tool use.** Each attempt gets a conversation through `services.agents`. The run tracks its ID and waits for a reply. The conversation handles confirmation for its own actions. Stopping the run also stops the conversation.
- **Interrupted writes.** The runner records `attempted_at` before changing data or sending. An interrupted operation with an unknown outcome enters `checking` so the person can verify what happened before retrying. Other interrupted steps enter `held`. Reads derive the current state from saved records. Startup leaves the history intact.
- **Review.** Text passes in full to the model, the next step and the send card. The page displays errors from the platform or this plugin's dictionary (`errors.ts`).

Unsaved changes stay with their workflow on this page. A run cannot start with an older version. If only the refresh failed, retry reads the saved definition without writing again.

## Triggers and approval

Anyone with edit access can configure a schedule or watch an object. Automatic runs require the person's approval on this computer through `host.grantCard` ([S-unattended-work](../../../docs/system/security-invariants/S-unattended-work.md), decision 119).

1. An automatic run acts as the workflow and uses only approved actions, including nested calls. An approved action with `reads_project` may read project content visible to the person. Private plugin data and files in project folders remain outside that grant.
2. Sending, tool use and actions that need the person pause until they intervene. The selected step then runs as the person. Subsequent steps resume as the workflow. If automatic running has been turned off, resuming the run transfers it to the person (`by.taken`).
3. `agreementOf` and `beyond` compare each path with the approved actions. Changes to text, order or timing that stay within the grant can proceed. New actions, objects, queries or paths, and removal of conditions that restricted later steps, require review. Removing those additions can restore the approved scope. Edits by the Assistant, external tools or another computer turn off automatic runs.
4. A watch (`start.watch`) ignores changes made by this workflow. `by.from` and `led` track causes across workflows and plugins so a cycle stops. Changes that arrive during a run queue one follow-up (`owes`). Deleting the watched object turns off the trigger.
5. Scheduled starts beyond the grace period and starts during another run are skipped. The page reports the missed start. On startup, `OVERVIEW_REFRESH_ENTRY_KEY` checks for interrupted automatic runs. A run that needs attention raises one notice for each new pause.

## Branches and lists

`JudgeStep.paths` maps answers to branches. `laneSteps` keeps a state for each step in display order and marks unused paths as skipped. An unmatched answer ends the run. With `otherwise: "show"` the person first reviews that answer. A step can read only results guaranteed to exist on its path (`stepsBefore`).

An `EachStep` reads one complete list. A failed page fails the step. Each item has its own row and state (`RunItem`, `runOf`), so one paused item leaves others free to proceed. The next step waits for all items to finish. Redoing an earlier item (`RunStep.back`) leaves subsequent steps unchanged.

When a list declares `result_items`, the runner remembers completed, ended, explicitly skipped and already changed items by ID and account on this computer. A definite refusal leaves an item eligible to retry. An explicit redo stays pending until completion. The first run and changes to a query ask how to handle existing items. Other open runs retain their items. A missing ID or a duplicate after the first occurrence is skipped and counted. If every item is invalid, the step fails. Lists without stable IDs run in full each time.

## Sync and reuse

Synced runs are read-only here. An open local run keeps its own state during sync. Processing history used for deduplication stays local.

Reusing a saved setup copies steps, rules, text and schedule settings. Accounts, selected objects, watched objects and automatic grants stay in the source project. Local roles resolve by name only when exactly one active match exists. Otherwise the user must choose a role before running. Each adoption stores its receipt with the workflow change. Reusing or editing a workflow prevents an earlier adoption from undoing the newer change.

Published versions contain the title and steps. Reopening a version assigns fresh step IDs and leaves the workflow idle.

## Development requirements

- Owns: workflow definitions, steps and run state.
- Does not own: provider actions, models, roles, conversations or protected send decisions.
- Public entry: `@molis-ai/molis-work-plugin-workflows` (`src/index.ts` via `dist`, no deep imports into `src/`; `createWorkflowsPlugin` is the Runtime entry). Contract: `@molis-ai/molis-work-contracts/platform/plugin`.
- Depends on: `@molis-ai/molis-work-contracts` and `@molis-ai/molis-work-plugin-sdk`. Do not import other plugins' implementations ([package boundary rules](../../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - A run sends nothing without the person's protected decision and never deletes ([S-irreversible-callers](../../../docs/system/security-invariants/S-irreversible-callers.md)).
  - The host checks the caller's permission before each step ([S-43](../../../docs/system/security-invariants/S-43.md)), and distinguishes delegation from a direct user action ([S-99](../../../docs/system/security-invariants/S-99.md)).
  - Cancellation or revocation prevents further writes (`C-09`). The person must verify an uncertain outcome before retrying.
  - Errors shown on the page use platform or workflow messages (`errors.ts`).
- Run after a change: `tests/workflows-run.test.ts`, `tests/workflows-each.test.ts`, `tests/security-invariants-workflow-watch.test.ts`, `tests/workflows-replication.test.ts`, `tests/workflows-delegation.test.ts`, `tests/workflows-plugin.test.ts`, `tests/workflows-assistant-board.test.ts`, `tests/security-invariants-send-card.test.ts`, `tests/workflows-auto.test.ts`, `tests/security-invariants-unattended.test.ts`; for the page, `tests/workflows-ai.e2e.test.ts`, `tests/workflows-each.e2e.test.ts`, `tests/workflows-watch.e2e.test.ts`, `tests/workflows-press.e2e.test.ts`, `tests/security-invariants-unattended.e2e.test.ts` and `tests/security-invariants-send-card.e2e.test.ts`.
- Related handbooks: [plugin development](../../../docs/platform/PLUGIN-DEVELOPMENT.md), [models and Agents](../../../docs/platform/PROLOGUE-AI.md), [call chains](../../../docs/system/CALL-CHAINS.md).
