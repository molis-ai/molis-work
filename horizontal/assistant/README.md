# Assistant (the person's conversations with it, and the work it does)

The person's own assistant: a conversation it always answers for, the rounds of each, the parts it hands to a plugin or a role, and what it keeps of all that. The package is `@molis-ai/molis-work-service-assistant`, an internal workspace package used through the repository build and the Host.

## Integration and boundaries

**A conversation** (`StoredWork`, `assistant-store.ts`) is one piece of work with its rounds, cards, drafts and settings, in twelve tables of the Home block `home` (`ASSISTANT_HOME_TABLES`, `assistant-tables.ts`). What it started from, used and produced are relations in the Context Ledger (`assistant-relations.ts`), and what it changed can be taken back from the change records it shares with the plugins (`change-undos.ts`).

**A round** begins in `AssistantService` (`assistant-service.ts`): `assistant-send.ts` takes the person's message, `assistant-round-materials.ts` puts together what the round is given, `assistant-dispatch-rounds.ts` starts it on the Agent Host, and `assistant-round-actions.ts` says which actions it may see and run. `assistant-round-projection.ts` and `assistant-present.ts` read rounds back for the page. The instructions are in `prompts/` and are registered in `assistant-agent.ts`.

**Proactive help** (`assistant-proactive.ts`, decisions [141](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-141) and [161](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-161)): `ProactiveGate` is the one gate for work the Assistant begins with nobody asking. It says whether a project may be looked over now, keeps each look and what it said, and counts both by the person's own day over every project. It is asked again inside the write that begins a look, so two windows never begin one too many.

- **When it looks.** The first time a day the person opens a project, at once. After that only for what changed there, as the platform's change register has it (`DueRegistry.changesSince`), without what the Assistant did itself and without what an outside service told of, which a look may not read: ten minutes after the last change or thirty after the first, and an hour after the look before. A look that failed saw nothing: what changed before it is told to the next one, and the day's first is made up for when the person comes back after an hour, once. Nothing runs in the background for it: the open page asks (`arrive`), and is told when to ask again (`again_at`). A project nobody has open is not looked at.
- **A glance first.** One short judgment says whether what changed is worth a whole look, from names, states and the beginning of what each says now, read as the Assistant may read it, which is asked again as it is sent. What is not worth it is not asked about again; what could not be read or answered is, ten minutes later and for an hour at most (`unread`); a model that took the same change up twice without an answer is not asked again. Its use counts against the person's limit (`GLANCE_USE`).
- **What came of it.** `cameOf` reads how the conversation stands that the person started from a suggestion; nothing is kept beside it. The next look is told, and may remind of one left unfinished, which leads back to that conversation. One handed in as new on a passage that is already in hand is refused, so the same work is not started twice. One the person archived unfinished is `put_away`: nothing came of it, and nothing reminds of it. `assistant.suggestions.list` gives the same to whoever reports on a period, of all that was said in it or moved in it and of what is still not finished, without the name of a conversation that may not be told.
- **Across projects.** A look in the personal space may rest a suggestion on rows of the joined projects' overviews (`assistant-overview-sources.ts`). Which project a row is in is looked up, never asked of the model; the card says it and opens it there. What changed there counts by the same clock and without what the Assistant did itself (`DueRegistry.ownSince`). A project the person left out is left out here too: it sets nothing off, its overview, its line of matters and its conversations are not given to the round, and what rests on it is put aside (`isLeftOut`). Any other project only cites its own things.
- **Quiet has a reason.** A look with nothing to say hands in which kind of quiet it is, and the settings show it project by project. A look that is over, or whose permission is gone, hands in nothing. Once a look is over, the earlier conversations of looks in that project are erased, in the runtime too; what they said and used stays.

**A part it hands out** (`assistant-delegation.ts`) goes to one of its own sub-tasks, to a role, or to a plugin found by protocol and plugin id (`work-executor.ts`), never by name. The conversation stays the Assistant's: what comes back is told there, and it goes on by itself when what it waited for is here (`assistant-continuations.ts`).

What the Host hands over, each written out where it is taken:

- the store: the tables it writes beside its own, the Context Ledger on the same connection and the Home's permission service (`AssistantStoreParts`);
- the service: one Home's ports (`AssistantServicePorts`), and what every Host brings, such as the name of the reply language and how the page reads a citation (`AssistantHostParts`);
- a round's actions: the directory, the clients and the installations behind them (`RoundActionHost`, `ActionInstallationHost`);
- the person's login terminals (`LoginTerminals`), their connected accounts (`WorkAccounts`), and the platform's due registry (`AssistantDueEntries`).

What stays with the Host, in [apps/local-host/src/assistant](../../apps/local-host/src/assistant): the page's routes and streams, how a round is drawn as HTML, the settings page's switches, the marks only the Host may put on a call to an executor, the connection card, and telling other owners that a work changed.

## Local development

Run these in the **repository root**, with Node.js 24+ and the pnpm the repository configures, after a first `pnpm install --frozen-lockfile` and `pnpm build`.

```bash
pnpm --filter @molis-ai/molis-work-service-assistant typecheck
pnpm --filter @molis-ai/molis-work-service-assistant build
```

## Development requirements

- Owns: conversations, their rounds, cards, drafts, follow-ups, usage and settings; what a round is given and told; sending, stopping, pausing and going on; handing parts out and taking them back; the Assistant's registered actions (`assistant-line-actions.ts`, `assistant-work-line.ts`, `assistant-scheduled.ts` and the rest; `assistant-scheduled.ts` is what a plugin has done at a time, and what of it the plugin is handed) and prompts; the record of changes that can be undone (`change-undos.ts`).
- Does not own: running a round, sub-tasks and the task board (`horizontal/agent-host`); memory bodies and rules (`horizontal/memory`); files and attachments (`horizontal/materials`); accounts (`horizontal/connectors`); what the person is told and how (`horizontal/notifications`); page routes and drawing (`apps/local-host/src/assistant`, `apps/workbench`); what an object of a plugin says.
- Public entry: `@molis-ai/molis-work-service-assistant` (`src/index.ts`), exported through `dist`; contract `@molis-ai/molis-work-contracts/services/assistant`. Tests read single files through `dist/`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-host-base`, `@molis-ai/molis-work-kernel`, `@molis-ai/molis-work-plugin-runtime`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`, `@molis-ai/molis-work-sync-journal`, `@molis-ai/molis-work-service-agent-host`, `@molis-ai/molis-work-service-attention`, `@molis-ai/molis-work-service-connectors`, `@molis-ai/molis-work-service-materials`, `@molis-ai/molis-work-service-memory`, `@molis-ai/molis-work-service-notifications`, `@molis-ai/molis-work-service-permissions`, `@molis-ai/molis-work-service-prompts`, and `@xterm/xterm` to read what a terminal shows. Direction: a platform product service; `apps/local-host` depends on it, and it depends on no app, module or plugin ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1). What it needs of them is handed over as above.
- Invariants:
  - No plugin is named here: an executor is found by protocol and plugin id (S-62), and `tests/security-invariants-assistant-executor.test.ts` reads every file for one.
  - A part goes to a plugin only with the person's yes, and what that plugin may not read is not given to it (S-agent-handover).
  - Actions are asked for again at dispatch: one switched off or refused after a round began is refused (`assistant-round-actions.ts`).
  - The person's words are stored and sent as they typed them (decision 91).
  - The person's terminal is read only when they send a message there, never while they keep it to themselves (S-assistant-terminal).
- Run after a change: `node scripts/run-tests.mjs --jobs 2 tests/assistant-business-gateway.test.ts tests/assistant-delegation.test.ts tests/assistant-continuation-control.test.ts tests/assistant-work-view.test.ts tests/security-invariants-assistant-executor.test.ts tests/security-invariants-agent-handover.test.ts`.
- Related handbooks: [Call chains](../../docs/system/CALL-CHAINS.md), [Prologue and AI](../../docs/platform/PROLOGUE-AI.md), [Security invariants](../../docs/system/SECURITY-INVARIANTS.md).
