# Agent Host

**Provides:** registration of Agent Runtimes and their capability matrix; the start authority of a run; the Host-owned review queue for side effects (request, decision, one-time consumption, receipt); the Prologue inference wiring.

**Technical state it keeps:** registered adapters, the capability matrix each Runtime declares, pending operations with their one-time authority and execution receipts.

**Does not own:** the business meaning of coding work, role and prompt text (the plugins'; the one exception is the task board usage, below), model choice and credentials (Host settings), or the approval decision itself (the person's).

**Adapters** live next to the package in `horizontal/agent-host/src/adapters/`; there is no top-level adapters package. The package is the only one in the repository that depends on `@prologue/sdk`. The SDK package in use and its provenance are in [`vendor/prologue-sdk/README.md`](../../vendor/prologue-sdk/README.md); how AI capabilities use this package is in the [Prologue AI handbook](../platform/PROLOGUE-AI.md); package-level development rules are in [`horizontal/agent-host/README.md`](../../horizontal/agent-host/README.md).

## Start authority: three gates and one recheck

Before handing a request to any Runtime, the Host passes three gates:

1. The role must be declared in the plugin's Manifest (`agent.role_not_declared`).
2. The Runtime must really support every capability the role needs. `unsupported` in the matrix means unusable; nothing is degraded or faked (`agent.capability_unavailable`).
3. Directories must be Host-authorized with their realpath checked (`agent.directory_unauthorized`).

Then the Host **freezes the role from the plugin's own declaration** (execution level, prompt text, Host tools) and hands it to the adapter. The adapter never parses the role or invents prompts.

After start there is one recheck: if the permissions the Runtime reports as frozen differ from the Manifest, the run is **cancelled at once** (`agent.role_execution_exceeded`). A read-only role that claims write access does not continue.

A selected Character only narrows a round's tools. A child role that no longer fits the narrowed tools, but whose own declaration fits, is simply not offered in that round; if no child role fits, the dispatch, wait and guide tools for sub-tasks are left out of the round, and the round runs normally. A declaration that does not fit at all is still refused with `agent.role_execution_exceeded`. The check lives in one place, `childRoleToolsFit` in `horizontal/agent-host/src/tool-catalog.ts`.

## Text a caller keeps for a round

`AgentStartAuthority.readHeldText` lets an in-process Host caller name text to a round without sending it. The caller lists ids and titles in one of its materials, and the round text reader (`read-round-text`) asks the caller for an id each time the model reads it. The caller answers from what it holds at that moment, so text withdrawn after the round started is refused. The text does not count toward the round's materials, is not saved with the round and is never given to a sub-task. A plugin's start cannot supply this reader.

The assistant uses it for text attached in earlier rounds of the same conversation (`apps/local-host/src/assistant/assistant-earlier-attachments.ts`). A later round gets an `earlier-attachments` material with each title, its round and when it was sent. It lists only the person's own copies: pasted text, files and web pages they brought. External session text stays with the round it was sent in, and so do drafts, terminal text and content that belongs to another owner. Text handed to a sub-task is not listed in the sub-task's later rounds. Pictures are not reread either: the round is only told their names. Text attached while a round is running is not in the list, because it goes into the session's messages whole and stays in the history later rounds receive.

## Skills in a round

Skills come from one place, the Host's Skill catalog (`system.skills`: Manifest `methods` and content packs), for a plugin's own Agent as for every other. A round accepts only exact `SkillRef`s. The Agent Host keeps no Skill library of its own.

- **What is frozen.** The Host separates account bindings from the body in `AgentRoundSkill`. The frozen record keeps the reference, name, tools and selection source. A catalog update cannot silently replace the text the round already received. New reads must still pass the catalog's current checks.
- **A selection sent later.** The Host ties the chosen references, account categories and internal prompt identities to the exact input key and payload digest in the session index. Only `steer-applied` activates them. Queueing a message, withdrawing it or receiving its acceptance receipt grants no access. The same check runs for a carried input after restart. JSON sent through an action cannot supply the Host marker.
- **Long read results.** A large Skill body or resource returns a `read-round-text` reference. The Tool signal, round and authority are checked inside the session update before recording the reference and name. Each subsequent page checks the original provider, the action and the catalog's current installation and settings. `ActionSkillRound.hold_read` carries this check only between trusted Host code and the catalog. The reader never re-invokes the action or counts it again. An earlier step read back by its call id gives no Skill text and no page of one: the Skill is read from the catalog again, which decides now (`adapters/prologue-earlier-steps.ts`).
- **Tools only describe.** The tools a Skill names are not compared with the round's: those come from its role alone, so a Skill never widens them, whichever plugin it is from.
- **Told among the opening materials.** `skillMaterials` in `start-materials.ts` gives the round each Skill's name and its authored body exactly, literal placeholders included, never in the system part: whole while it fits a material and the window's share for Skills, else read by range. Prologue registers none of them, or it would announce each in the middle of a round. A text leaves the conversation once its Skill is turned off or uninstalled (`goneSources`). Package limits, automatic selection budgets and a call's context window are separate constraints.
- Scripts in a Skill's `scripts/` are not executed ([BL-skill-scripts-sandbox](../../specs/backlog/BL-skill-scripts-sandbox.md)); an expanded body does not mean the task was done or accepted.

## The review queue: approval is single-use

The queue is `AgentReviewQueue` in `horizontal/agent-host/src/reviews.ts`.

- `request` only puts a pending operation on display; it authorizes nothing by itself.
- A request records `requested_at`; receipt states are `pending`, `approved`, `rejected` or `cancelled`. Reviews and `ask-user` questions wait for the person with no countdown. Cancellation or stopping the executor closes the original wait; after revocation the executor refuses to write.
- `respond` records the person's decision on the exact proposal version shown. The executor rechecks that the review is still open and the original authority still holds, then delivers the decision. Decisions go through `ReviewDecisionStore` atomically before the SDK is answered; the SDK still owns the execution facts.
- `consumeApproval` is single-use: once consumed it cannot authorize a second write, and a replayed decision authorizes nothing.
- `settle` records the real receipt. **Approval is not execution**: `effect_settled` is true only with a real result. An unknown result is never resent.
- Stopping a run withdraws its pending entries. Ending a plugin activation withdraws all its pending reviews; revoking a review grant withdraws only that plugin's pending reviews of the matching kind and scope.

Action lookup rereads the visible catalog on every page; continue with the same query and the returned `next_cursor` until it is `null`. Capabilities with the same name keep their own `provider_id`. Executing tools follow the Runtime's and the action's declared deadlines. Prologue checks mounted text materials against the Runtime's `resource.intake` configuration.

## The adapter and its honest boundaries

| Adapter | Wired | Declared unsupported, and why |
| --- | --- | --- |
| Prologue (`adapters/prologue-node.ts`, `adapters/prologue-run.ts` with its stages `prologue-round-setup.ts`, `prologue-round-children.ts`, `prologue-round-lifecycle.ts`) | Sessions; start, observe and control of runs; event stream projection; the Host review bridge, fixed command proposals and SDK durable receipt reads in the Node assembly | Writes without the review bridge; commands without a receipt-read port. Checkpoints, sub-agents and the rest are declared by what is really wired |

The capability matrix comes from the real assembly: something unwired is never reported as supported, and something wired does not keep an old "unsupported" note.

There is no second adapter. External Agent runtimes are out of scope (see the start of the [Prologue AI handbook](../platform/PROLOGUE-AI.md)); adding one would be a new adapter and a new review.

## Project MCP configuration and execution

Coding's MCP configuration goes through `agent.mcp.list`, `agent.mcp.save` and `agent.mcp.control` (defined in `packages/contracts/src/services/agent-host-capabilities.ts`) to the Node adapter; the owner comes from the Host's project and plugin scope. A stdio server's working directory must be in the project's authorized directories and is rechecked on connect; the program runs isolated to that directory and a folder of its own (`mcp-programs/own/project-<server>`, removed with the server), with the network open; HTTP authentication uses SDK credential references, and public configuration holds no secrets.

A selection pins `server + configuration_version + tool + version`; the last two pin the server configuration and the parameter shape. The adapter gives every configuration version its own SDK connection identity, so editing a configuration never sends an old pending request to a new address. Restarts keep configuration and history but reconnect; a stale selection is never silently replaced.

MCP proposals enter the review queue with the SDK's durable tool name and real arguments, bound to the round's pinned reference. After approval the SDK dispatch receipt is still awaited; rejected, stopped, failed or unknown is not success, and external side effects are never retried automatically. Grants for MCP follow `UnifiedPermissionService`: long-lived until the person revokes them; compatible upgrades, new optional parameters or restarts never invalidate them. The Host's synchronous `assertCurrent` closure covers connect, refresh, the real dispatch and result delivery (see the handbook, section 3).

## Where to read the code

`horizontal/agent-host/src/index.ts` (registration and start authority), `src/reviews.ts` (review queue), `src/capability-registration.ts` (exposed actions, authority, and a conversation's goal, step pause, next session and side question, see the [AI handbook](../platform/PROLOGUE-AI.md#conversation-goal)), `src/agent-actions.ts` (collaboration waits, input supplements and recovery actions), `src/adapters/` (the Prologue adapter and projections). Tests: `tests/agent-host.test.ts`, `tests/prologue-approval-bridge.test.ts`, `tests/prologue-stream.test.ts`, `tests/agent-review-lifecycle.test.ts`.

## Display times in restored runs

Prologue's event ledger owns text, order, state, results and usage; only prompts have a Host event time. The time Molis shows for assistant and tool items is when the Host first observed or updated that item, not when it happened remotely, and recovery never substitutes the restart time for the past.

The Host keeps this display-time metadata in the existing encrypted SessionIndex entry of the same attempt: the `at` of each turn_id / call_id and the `ended_at` the Host observed for the terminal state. It stores no text, state or second ledger. After the SDK commits the terminal state, the Host saves the metadata and then publishes the round's end; a failed save keeps the SDK's real result, says the display time was not saved, and does not rerun anything. Missing items stay unknown; an unknown id never creates a display item; the original ledger still decides recovery and control. An interrupted round the SDK did not commit still needs reconciliation and is never judged complete by its times. Tests: `tests/prologue-run-timing.test.ts`, `tests/prologue-recovery.test.ts`.

### Context compaction

A plugin's `agent.conversation.full` names its own prompt and the share of the window ([fields](../platform/PLUGIN-DEVELOPMENT.md#agent-conversation)). A plugin that names none is compacted in the platform's own words alone. The Host reads a named prompt, keeps the executing role's default prompt out of it, and overrides anything a caller forges; the configuration is frozen only on adapters that support compaction. Prologue Node composes the shared [guidance on summaries](../platform/PROLOGUE-AI.md) with that Manifest's emphasis. The SDK uses the round's current model, reusing its prefix when possible. It protects instructions and complete recent tool turns, writes each stretch of what came before once, and replaces only the page on where things stand, all as untrusted data. The original ledger is unchanged, and `read-round-text` opens an earlier round by the entry its summary names (`r5`), then a step by its call id. A helper with a gateway of its own reads its own rounds back the same way, never those of the conversation that sent it off.

The Host replays activity from SDK events. The frozen threshold estimates when to compact. The SDK checkpoints accepted summaries, each with its place and sources, in persistent sessions and reports compaction usage to the parent run. Both same-prefix and cold calls use the round's output limit. If the model stops at that limit, the SDK accounts for the call. A stretch that was not written keeps its original messages; without the page, all of the old history stays. The next request can still use it while it fits the window. The optional `beforeCompaction` selector leaves memory access under the SDK's existing permission checks.

### Correcting undeclared tool calls

The current Prologue SDK can reject an individual call with `AGENT_TOOL_NOT_ALLOWED` while other allowed calls in the same batch still run. Check each result before describing what executed or deciding whether to retry. The Host records `model-response-repair` only when the SDK reports a repair event. A rejected tool call alone does not establish recovery or prove the rest of the batch had no effects.

### Manual checkpoint rewind

The Node assembly wires checkpoints when a Host review queue exists. Listing and preparing a rewind are declared capabilities (`agent.checkpoints.list`, `agent.checkpoints.prepare-rewind`); the Host checks the project, authorized directories and a writable role. An `AgentReviewRequest` must carry either a real run or a manual-rewind operation identity; a manual rewind has no model run, only a session and a unique operation id.

The SDK owns file checkpoints, full review text, preview fingerprints and execution receipts. The Host stores only ownership and the person's decision, never file snapshots. After approval a real receipt is still required; an expired preview writes nothing; an unknown result is not re-executed. On restart, undispatched old waits are withdrawn and historical decisions and receipts are read without calling rewind again. Callers should know: a file rewind does not undo commands or external operations; the model's old tool results remain history and the current files must be reread; a successful rewind does not deny that the original edit happened.

### Reconciling unknown results of manual Git operations

The Host review queue can register a reconciliation handler for the original operation. The HTTP entry uses project ownership and the Host control token; plugins have no such decision capability. The Host reads the current index from the still-authorized workspace; the browser submits only the original review id, the observation version, the grounds and an explicit confirmation, and cannot submit or replace review or observation text. The original SDK Effect, dispatch receipt and reconcile remain the only execution facts.

Reconciliation never replays. With an SDK execution receipt, the receipt decides; without one the result stays unknown. Only when the executor has finished, the current content equals the pre-operation content and differs from the target, the operator has reliable grounds that nothing happened and confirms explicitly, and both snapshots and the authority check agree, is the original Effect closed as known-not-happened. Equal content alone is not proof of execution. When nobody can tell, the person looks at how the place stands (the plugin's own labelled values on the card) and goes on (`acknowledge`): the receipt keeps `effect_uncertain` and adds who looked and when, the Effect is neither closed nor run again, and only the hold on the folder ends. It is held to the observation version they were shown, survives a restart, and gives way to a real receipt that is found later. The reconciler, time and grounds are stored in the existing encrypted review decision; if the snapshot changes after saving or the SDK close fails, the result stays unknown, and a restart cannot turn these fields into success. After closing, a new preview and a new operation are needed; the original operation id returns only historical review.

The Git plugin's `git.results` query reads settled review results and saved archives for a project folder; pending, unknown or undelivered decisions never count as settled. Git indexes pinned references only; the SDK keeps owning execution facts.
