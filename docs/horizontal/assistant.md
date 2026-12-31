# Assistant (the person's own assistant)

**In plain words:** the person writes to the Assistant, and the Assistant answers for that conversation from beginning to end. It does the work itself or hands a part to a plugin or a role, waits for what comes back, and goes on. This package keeps the conversations and decides what each round is given and may do.

**Authoritative package description:** [`horizontal/assistant/README.md`](../../horizontal/assistant/README.md) (package name `@molis-ai/molis-work-service-assistant`).

## Provides

- `AssistantService`: sending, answering, stopping and going on; the cards, follow-ups and jobs of a conversation; what its page reads.
- `AssistantStore`: the conversations and all that is kept under them, in the Home block `home` ([HOME-DATA.md](../system/HOME-DATA.md)).
- `assistantRoundActions`: which actions a round sees, and the checks each of them passes when it runs.
- The Assistant's own actions for plugins and the work line, and its registered prompts (`horizontal/assistant/prompts`).
- Whether the person goes on with a conversation (`goes_on`, 122-4): the call that names a new conversation answers it, and the person or the Assistant's own round can change it since (`assistant.conversation.set-finished`, `assistant.conversation.finish`). While it holds, the conversation stays on their line after a reply (`WorkEvent.left_open`), without a notification and without counting as something that waits.
- Which open work item a new conversation goes into (`ownMatter`, decision 150): the same naming call is given what the project's open work items are called and answers one of them or none, and the Host puts it there with the person's own actions. The conversation says so where it was asked, and takes it back (`AssistantUndoable.put_in`). No item is made this way.

## Does not own

Running a round and its sub-tasks ([Agent Host](agent-host.md)), memory ([Memory](memory.md)), files and attachments ([Materials](materials.md)), accounts ([Connectors](connectors.md)). The page's routes, its drawing and what only the Host can vouch for stay in [`apps/local-host/src/assistant`](../../apps/local-host/src/assistant).

## Current source and requirements

Who answers for a conversation is [decision 129](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-129). What must be refused: [S-62](../system/security-invariants/S-62.md), [S-agent-handover](../system/security-invariants/S-agent-handover.md), [S-delegation-actions](../system/security-invariants/S-delegation-actions.md), [S-assistant-round-folder](../system/security-invariants/S-assistant-round-folder.md), [S-assistant-terminal](../system/security-invariants/S-assistant-terminal.md).
