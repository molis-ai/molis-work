# Prologue AI handbook

Symbols below are real code unless a line says "planned" or "requirement". The step-by-step checklist is the Skill [`skills/molis-prologue-ai/SKILL.md`](../../skills/molis-prologue-ai/SKILL.md); this handbook explains the architecture, the call chains and the reasons. How to write a plugin in general is [`skills/molis-plugin-dev/`](../../skills/molis-plugin-dev/SKILL.md).

Scope, a product decision (do not widen it): "AI capabilities all use Prologue" means **every model call goes through the one Prologue Runtime of the Home**. It does not mean models run locally, and it does not mean Prologue manages every process. Host-local OCR (`molis-material`) and external CLI runtimes are out of scope.

**This is the only handbook for AI capabilities in Molis Work. It has two parts.**

| Part | Covers | Read it when |
| --- | --- | --- |
| Part 1, integration contract (sections 1–11) | Which path a call takes, who owns what, permissions, cancellation, budgets, errors, recovery, test seams | You touch a model call, an Agent turn, model settings or the Agent Host |
| Part 2, AI behavior design and quality (sections 12–17) | Context over control: what the system prompt, Skills, context, tools and runtime each own, how to write them well, the verified reference implementations, cases, and how to evaluate on real tasks | You write or change a prompt, role, method (Skill), model material or tool description, or the AI does worse than expected |

Order for a new AI capability: section 12 (decide what the AI is trusted to judge) → section 2 (pick the usage) → section 13 (write the prompt, Skill, context and tools) → section 4 (wire it) → section 16 (prove it works). Part 1 is a contract: follow it. Part 2 is judgment and method: use what fits the case. Neither part adds an approval step or a gate.

**Three layers.** Each rule in this handbook belongs to one of three layers. **Contract**: what the Host enforces or refuses, such as the safety floors [`C-01`..`C-12`](PLUGIN-PLATFORM.md#safety-floors-c-01c-12), Manifest fields, `services.model`, `services.agents.run` and the Host's `agent.*` actions; these rules say "must" or "the Host refuses". **Guidance**: craft advice the platform does not enforce, most of Part 2; these rules say "prefer", "we recommend" or "avoid". **In this repository**: rules that bind only code inside the molis-work repository (built-in plugins, Host and Agent Host internals, the repository's tests and checks), collected in the last section, [In this repository](#in-this-repository). Part 1 also describes what the Host and the Agent Host do behind each contract, so you know what happens to your call; built-in plugins (Pages, Lingguang, Coding, Cognia, …) serve as worked examples.

## 1. Who owns what

| Layer | Owns | Does not own |
| --- | --- | --- |
| Business plugins and modules (Pages, Lingguang, Coding, …) | The person's intent, the prompt text, which materials go in, how the result is written back, what is kept on failure | Choosing a model, holding keys, calling a provider directly, building a Runtime |
| Local Host | `services.model` for plugins; `hostTextGeneration` and `resolvePrologueInference` for its own callers. Resolves the model, credentials, caller identity and project; records action authority and the call | Business prompts, plugin data |
| Agent Host | The only package that depends on `@prologue/sdk`: bounded inference, Agent turns, role freezing, directory authority, the review queue, budgets, MCP, the task board, subagents, checkpoints, background commands | Business meaning, the approval decision itself |
| Prologue SDK (`vendor/prologue-sdk/*.tgz`, source in `molis-ai/molis-prologue`) | Protocol adapters, streaming events, usage receipts, cancellation, timeouts, session/run persistence, the tool loop | Product identity, permission policy, UI |

Anything about product identity, domain meaning, permission policy or experience stays in the business layer.

## 2. Three usages: pick the right one

| Case | Use | Examples |
| --- | --- | --- |
| One bounded text, structured, image or judgment call, no tools | Plugins: `context.services.model` (section 4). Host code: `hostTextGeneration` for text, structure, progress and the execution receipt; `hostJudgment` for a short judgment that picks one listed option per question ([section 8](#8-streaming-structured-output-errors-cancellation-timeouts-recovery)). Images and TypeSafe judgments: `generateImages` and `evaluateTypeSafe` on `resolvePrologueInference(home)` | Lingguang conversation, the Pages writing helper, Form/Dataset AI drafting, Images, judgment functions |
| Multi-step work with tools, a workspace and review | Declare roles in the Manifest `agent` block. From a plugin's own background action: `services.agents.run`. From pages, workflows or MCP: the Host capabilities `agent.session.create`, `agent.run.start`, `agent.run.wait`, `agent.run.control`. Host callers in-process: `AgentHost.start` | Coding (`agent.run.*`), the personal assistant, Schedule wake-ups (via `services.agents.run`). Characters come from the Characters module by stable reference; the Agent Host fixes their current content when a turn starts |
| A new Agent that needs its own orchestration boundary | A new adapter in the Agent Host, on the same Home Runtime | None today |

Do not push a single call into an Agent loop for uniformity. Do not depend on `@prologue/sdk` from a plugin or from the Host: only the Agent Host declares it; everything else goes through its public entry.

Every built-in and installed plugin is hosted by the Plugin Runtime and gets the same `services` (there are no build-time plugins and no per-plugin Host binding files). The Host's TypeSafe inference adapter belongs to the judgment service; it is not a text model binding.

Text model entries can return Prologue's terminal run, model and usage receipt through `onReceipt`; its `attempts` list every request actually sent (first, retry or the person's backup), each with its handle, the model it went to, the model that answered, the outcome and its usage. Drafting, revision, replay and plugin model actions share the Host's accounting function and write the real usage receipt into the existing work record; delivering the text still rechecks the original call's authority. See [observation: adding a new fact](../horizontal/observation.md).

## 3. Call chains

### Bounded inference (Pages writing helper as the example)

```text
page → plugin HTTP route (forwards only)
  → action pages.ai (declares model:invoke and scheduling: "concurrent")
  → Plugin Runtime services.model (wired in the plugin's own code); no model configured → actions.connection_required
  → hostTextGeneration (the Host): fixes this call's provider, model and credential snapshot,
    rechecks before dispatch, adds the person's confirmed backup for a call that names no model,
    returns the original execution receipt and checks the result against the model that gave it
  → resolvePrologueInference(home): the Home's single inference binding,
    assembled by the Host
  → createPrologueInference (the Agent Host): temporary session, SDK collectRun,
    cancellation and timeout
  → Prologue Runtime (the one retry and fallback chain) → provider
  ← the handler runs beforeEffect() (C-09 cancellation/revocation gate), then hands the candidate text back to the page (local saves merge or keep both rather than refusing on single-user CAS)
```

### Coding drafts and Cognia single calls

Every model call a plugin makes itself goes through `services.model` (`complete()`), inside one of its own actions that declares `model:invoke` and `scheduling: "concurrent"`. A page route or a background job asks by calling that action through `services.actions.invoke` with its original `signal` and `beforeEffect`. Coding's three drafts share one such action, `coding.drafts.write` (`plugins/native/coding/src/drafts.ts`). The unified permission service checks `model:invoke` with effect `local_write`. An enabled plugin in the same space passes by default, and a person who turns that permission off stops only the drafts.

Coding's Manifest declares its commit message and continuation summary prompts in `prompts`, with the bodies in the plugin's `prompts/` folder, and each call names one by `prompt_id`. `services.model` uses the declaration bound to the calling activation by the Host. Another installation or a newer package running in another project cannot supply the default. The person's edit applies across installations. A missing identity or a prompt absent from the caller's declaration or the register stops the call before dispatch. Materials travel separately.

Omitting `output` or passing `"text"` returns the text. A cut answer sets `truncated: true` for both plain and structured drafts. Coding flags it beside the commit draft, original title reply or history summary. Pass `output: { schema, name? }` to have the answer asked for and checked against that JSON Schema the way every Host caller's `structured` is. The call copies the schema before its first wait. A matching answer adds its decoded `value`, including JSON `null`. A schema mismatch or extra prose returns the text and usage with `json_invalid: true` (a paid answer is not thrown away).

Cognia owns its material selection, prompts, Markdown and citation checks. It reads availability and the actual provider/model label from `services.model`, which calls the same Host/Prologue service. The evidence role and answer instruction are registered by the plugin. After the model returns, the review draft is stored only after the Runtime database transaction rechecks the original call's authority. Discovery reads metadata only; credentials are decrypted only to execute.

The first authority wait and the model call share one lifetime from the Plugin SDK's `createExecutionLifetime` (`@molis-ai/molis-work-plugin-sdk`). A fixed model that is unavailable is refused. For `services.model.complete`, `output: { schema }` is asked for and checked by protocol. The plugin owns domain checks and decides whether its budget permits a corrective call. A corrective call goes through the original dispatch authority again.

`hostTextGeneration` and `hostCompleteText` share configuration and credential checks. Omitting `maxOutputTokens` or passing `"model-window"` uses the model’s configured `max_output_tokens` when set, or leaves `maxOutputTokens` unset so the model protocol/provider default ceiling applies (the Host derives no window-based ceiling and imposes no token cap of its own). An explicit positive integer supplies the caller’s own budget. Onboarding keeps `kept` on the answer and records `truncated` with each batch note. The summary warns if any note used or the final proposal was cut. `hostTextGeneration` returns `value`, `run_ref`, `state: completed`, the configured model, the reported models and typed usage; `structured` appears only when the answer fits the requested schema. The Agent Host asks for a `structured: { schema, name? }` answer this way: exactly one `submit_answer` tool with `toolChoice: "required"` wherever the protocol can force a tool, whose arguments Prologue checks against the schema (`value` is then those arguments as JSON text); else, or when a provider ignores the required tool, the schema given to the model and the text checked against it. No protocol's own structured-output field is sent; marking the models that keep a native format is separate, planned work. An answer is never dug out of prose around it. An answer that came back but is not all it was asked to be is still returned, marked `kept`: `"structure_invalid"` (no `structured`; `value` is the submitted arguments as JSON text, or the model's text) or `"truncated"` (the text outgrew what the requested output tokens, or one string, can hold, and the run was stopped there). The caller decides what to do with it; a paid answer is not thrown away. Options include `system`, `structured: { schema, name? }`, `onProgress`, `timeoutMs` (a number, or `"until-cancelled"` with a `signal`), `maxOutputTokens` and `images`. Progress is display-only and does not mean the result passed domain validation. A failed `PrologueInferenceError.execution` can carry the original run and the usage already spent; cancellation and revocation keep their own error meaning and must not lead to a business failure record.

Cancellation covers Runtime preparation, the async authority checks, the model call and the recheck after the result; the signal is checked again after every wait. The clock covers only the wait for an answer: once the model has answered, its clock running out discards nothing, while a cancellation or a revocation still does (C-09). A clock that runs out first is `actions.timeout`, not a model failure. A caller's revocation keeps its meaning and is never rewritten as a provider failure.

Prologue's `local` check enforces its supported JSON Schema keywords, including explicit types, nullability, `anyOf`, `required`, `enum`, object properties, array items, length and numeric bounds. Additional keywords are preserved for native providers. A caller requesting `native` needs a provider that supports it. OpenAI-compatible strict output requires a closed schema for every object. The business owner decides whether to pay for a corrective call.

### Agent turns (Coding as the example)

```text
Coding page → Coding's plugin routes
  → agent.run.start → AgentHost.start
      freeze the role (the caller's activated Manifest and the prompt bodies in its definition; no caller, no role)
      → check directory authority → check the original session's owner (project/plugin/install/actor)
      → read this turn's Character by stable id → assemble Host tools and action tools (exact references)
  → Prologue adapter runs the tool loop
      writes, commands and write actions → AgentReviewQueue waits for the person
  → reports and change sets are published as Artifacts
  ← host.runs.follow streams live run views to the page over /api/host/plugin-run-stream;
    agent.run.read / agent.run.wait serve one-shot reads and non-page callers; agent.run.control pauses, resumes, stops or adds instructions
```

Text materials are `material_id/title/text`; the model sees the data header `{title, material_id}`. Only a real pinned reference carries `source_version_uuid`, the version's UUID, with the header `{title, version_uuid}`; a pinned reference may come from an Artifact or a process item and keeps its owner. The text goes verbatim into an SDK data resource; header plus text must fit `AGENT_TEXT_MATERIAL_CHARS` (`@molis-ai/molis-work-contracts/services/agent-host`), which the Node adapter also hands to Prologue as `context.maxUntrustedChars`. An invalid one is refused before dispatch. The frozen record keeps only sources that were really provided; Work, Session, Question and live Page ids are never passed off as pinned references. Byte budgets per item and per batch come from `RUN_MATERIAL_BYTES` and the Home's shared resource pool (section 5); when room runs out the page says so in the current UI language and suggests sending in batches, narrowing the selection or waiting for shared room.

**The person's picks** are not read by the plugin. `agent.run.start` takes them as `materials: [{ ref, title, changed? }]` and `materials_at`, the index in `text_materials` they go before. `AgentHost.start` reads each one as the turn starts through the caller's `AgentStartAuthority.materialReaders`: the Host binds them to the caller's own call and grants (for a plugin, `materials.read` and `knowledge.read` as the plugin, keeping the plugins and artifact readers its call came through and ending when that call or the plugin stops), never the turn's. A file or folder of the project's folders, a quote or a snapshot goes through `materials.read`; any other piece through the caller's reader for it (`knowledge.read` for a plugin). A folder (`WORKSPACE_FOLDER_SUBJECT_KIND`, pinned to `workspaceFolderRevision`, the sha256 of its listing) reads as its one-level listing, one name a line, folders first with a trailing “/”, every name the workspace read lists; when that read stopped short (its own `truncated`), the pick says `truncated` and goes as clipped, with nothing further to read. A file with `range.line` (and `range.length`) reads as those whole lines with their UTF-16 `selection`, cut from the file read whole, so every later read of the reference (a `next`, a listed pointer, a supplement) gets the same lines; a file too long for one read has no lines to cut (`actions.input_too_large`), and lines no longer in a file that changed since the reference was read are refused as that change (`actions.subject_changed`, which a pick reports as `changed`). A pick of one definition (`range.anchor`, its name, at `range.line`) is found first through `AgentMaterialReaders.symbols`, the caller's own `projects.workspace.symbols.read` (bound for a plugin as the plugin; the Assistant has none, so such a pick is `unavailable` there): in a file unchanged since the pick, the definition of that name at that line; in a changed one, `changed` under `refuse`, and under `read-latest` the only definition of that name, else the one at the same line, else `changed`; none of that name is `not_found`. It is then read as the whole lines it spans, pinned to the revision the definition was found in, and a file that moved on in between is `changed`. Cut short, its `next` is the same reference, range included, so reading on gets the same whole lines in full. The first `AGENT_INLINE_PICKS_MAX` (30) travel inline, cut at `AGENT_PICK_TEXT_CHARS` (12,000) with where to read on; the rest are only checked and go as one on-demand list, each pinned to the revision it was checked at. A live pick keeps the revision it was read at, and only a live pick of a plugin's turn pins that turn's later reads of the same piece to it (`pinnedMaterialRevisions`); a quote, a snapshot or a fixed version never pins, nor does any pick of the Assistant's turn (`pins_round: false`). A file changed since it was picked goes by the pick's own `changed`, else the caller's policy, `materials_changed`: `refuse` (the default; Coding's “+” picks) names it `changed`, `read-latest` takes the latest revision (Coding's `@` picks, the file as it is when the person sends; a redo or a continuation that carries an earlier turn's `@` picks checks them on their own and leaves out, naming them to the turn, the ones that cannot be read now). Any pick that cannot be read refuses the turn before anything is sent with `agent.material_unreadable`, listing each one in `details.failed_materials` (`AgentUnreadableMaterial`: index, key, title, `failure_kind`) so the page can drop or replace those picks and keep the draft and the rest. One core serves every caller: `readPickedMaterials` reads the picks with the caller's readers and changed policy and returns each read (`AgentPickRead`: reference and revision read, title, which reader, whether its text goes only part way, and the text) and each failure as data; `pickedTextMaterial` puts one read in the one envelope for picks (`fencedMaterialText`: one fenced JSON line naming its reader, reference or subject and revision, title, the `selection` lines were cut from, a folder listing's `truncated`, `clipped`, `next` and, when the caller gives it an address (`AgentPickMaterialOptions.cite`, SDK `citationAnchor`), `cite` with its first line's address and how many lines it has, recorded on the material and in the turn's frozen view as `cite: { anchor, lines }`, with the text as `lines`, split at each line feed with a carriage return kept in its line, so line N is entry N and the lines joined with line feeds are the text exactly as read), within the caller's limits (`AgentPickLimits`: how many inline, how much of one pick's text, how much room one takes; the platform's are `AGENT_PICK_LIMITS`). A plugin whose answer cites its picks (Coding, for example) names its send with `materials_cite` (eight lowercase hex digits, SDK `citationPrefix`): each pick that travels with its text is then addressed `#ref-<materials_cite>-<n>`, n its place among the picks; a listed one is not, and a caller's own `text_materials` cannot carry `cite`. The plugin finds what its answer may cite, and re-reads it when the person opens it (by the same reader, `agentPickReadsMaterials`), from the turn's frozen `cite`. A plugin checks picks it carries for a later turn (a queued turn, a delegation, an accepted delivery, a supplement) with `agent.materials.check` (`{ materials, changed, inline }`): read as its start would read them and refused the same way, it returns each pick's reader and revision (`AgentInputMaterial`) for a supplement to carry, and keeps nothing. The Assistant reads the person's “+” picks in-process before any write of its send with its own readers as the person: `materials.read`, and the piece owner's own reader, current and whole (`AgentMaterialReaders.owner`); it takes the latest revision (`read-latest`), refuses an unreadable pick in its own shape (`assistant.invalid`, `details.unreadable` by material id), keeps the text and the platform's read for re-opening, citations, supplements and plugin executors, and builds its turn's pick materials with `pickedTextMaterial` within the person's budget (`materialChars`, `materialCharsPerSend`).

<a id="one-round-folders"></a>
**One-turn folders and conversation handoff**

- The workbench presents `AssistantFolder` values with `workspace_id`, `name` and `access` (`read`, `read_write` or unavailable as `null`). Only the person's Send or answer to a single optional text question with id `project-folder` can select a folder. The answer binds the original run, pending id and revision. Acceptance finishes the request. A completed question turn can start a separate `folder-answer` turn. A pause or another question leaves the folder unused and the person gets a notice.
- At start and dispatch the Host rechecks project membership, canonical path and access. `AgentWorkingDirectory.read_only: true` restricts the SDK root. Only the Host can supply a matching `AgentStartAuthority.readFolder` with `canonical_path` and `workspace_id`. This read root permits no writes, commands or stdio launch. For a writable selection the Host supplies just the selected path in `authorizedDirectories` and freezes `directories.review_each_change: true` into `RunDirectories.review_each_change`. The Assistant may propose `write` and `edit-file` under its role. Each change requires the original review and the current UPS permission. A role's existing restrictions still apply. `AssistantRound.folder` is a display receipt. Later turns and successors receive no folder tools without a new selection.
- The personal workbench reads `AssistantHandoffPreview` (`facts`, `revision`, `busy`) and submits `AssistantHandoffChoice` (`revision`, optional fact indexes in `omit`). The Host checks the same project, person, review versions and original session. The SDK creates one successor per handoff key. The new work retains its title, character and `ask_each_step`. The first turn receives `AssistantWorkView.handoff` as untrusted facts. Later inputs are `later`, the latest correction per input is required, and earlier approvals become optional `history`.
- For a pending original approval, the Host pauses the run and rejects the exact review through the review queue. A person decision with `source.handoff: true` records the reason without steering the old run. `withdrawn_reviews` displays the original receipts. The successor's `handoff_source` opens those cards read-only. A held Host step records a rejection in its own step gate without starting the step. The required `approval` fact conveys no grant. A new proposal requires a new review.
- **Check first.** The preview lists each unknown write in the run tree, including carried writes from earlier sessions. Its required `unknown` rows show the original operation and target. Selecting “Start handoff” acknowledges only the displayed set. After withdrawing pending reviews the Host reads the set again. The adapter calls `runtime.effects.inspectDispatch` and passes the exact run, effect and dispatch fingerprint to `runtime.handoffSession` as `acknowledgeUnknown`. The SDK checks the set atomically. A changed set requires a fresh preview and confirmation. A fingerprint can contain tool input. Keep it inside the SDK adapter, out of logs, facts, UI and model input.
- Work keeps the confirmed preview on the source until archive completes. If the SDK archived the source before Work saved its successor, the same key replays `handoffSession` without a new acknowledgement. The SDK returns the original `checkFirst` order even after settlement and restart. Work uses the saved positions for omitted facts and the original operation titles. An active source still requires a fresh check of the preview.
- The successor's Host index binds the SDK's `checkFirst` effect IDs to its owner. Work stores each ID and title. The view and turn materials read current outcomes from the SDK through `readHandoffWrites`, including late receipts. The successor can read and take questions while the SDK holds writes until all results settle. Only the person's `works.handoff_check` can request an active inspection by index. Plugin pages cannot call it. The review path reconciles the original dispatch once with `effects.reconcile(effect, { kind: "host-receipt", receiptId })`. A missing result stays pending. Neither handoff nor checking issues another tool call.
- The person's MCP settings read `McpTrustDetails` for the connection identity and scope. `reads` lists tools labelled read-only, `enabled` controls trust in those labels, and `ask` lists tools requiring a decision. `remembered` groups grant ids by tool and validity. `expired: true` means the current required input shape or tool no longer matches. Revocation supplies the displayed identity, tool, grant ids and expiry group, leaving any new group for the same name intact.

**Each turn carries a call id** ([call chains](../system/CALL-CHAINS.md) §1). When a turn starts (assistant, Coding, a scheduled Agent), the Host gives it a call id. `AgentStartAuthority.call_id` goes through `AgentHost.start` to the adapter, which writes it into the frozen record (`AgentRunView.frozen.call_id`, frozen with the role, prompts and tools). Every tool call in the turn carries the same id, so the call records show every step of the turn. The id stays in Molis Work's frozen record and is never sent to Prologue. Only the Host assigns it: the adapter reads the start authority, not the `agent.run.start` body, so a `call_id` a plugin puts in the request does nothing. Bounded inference has no run record to attach to; the call record of the action it runs in carries the id. `frozen.call_id` and `AgentToolActivity.call_id` (Prologue's id for one tool call) are different things.

The formal start input accepts an existing `original_input` draft and `continued_from`, but project, plugin, install and actor come only from the Host's call context, and the frozen role is never read from input. An original-input draft is not proof of the person: the Host still compares the protected input's install, text, author, id and first time. The run, the session's latest round and wait output keep the canonical `original_input`; unknown top-level fields are refused. When the assistant forwards a supplement to a general executor, it matches only the exact `run.control` action of the chosen plugin's current install, and the person's words travel in the Host context, not in a business `original` field.

**Going on from where a turn stopped** (`resume: "from-stop"` beside `continued_from`). The caller's task stays its own words (Coding sends the stopped turn's original task); what that turn did is the Host's to state, never the caller's. The Host reads its own records of the `continued_from` turn, which must be in this session and have ended, and gives the new turn one English JSON material (`source: "stopped-round"`, id `STOPPED_ROUND_MATERIAL_PREFIX` + its run id): its position and how it ended, writes by their review receipts, commands by their receipts (`activity_kind`), files read, calls left unfinished, whether a file changed after the last passing check, the board's leaf steps with the person's own reports and decisions, the sub-tasks of every turn of an unfinished plan (`null` when they cannot be read), an announcement made without any tool call, and the result tool when the new turn has one. The registered internal `system:agent-host/round.resume-from-stop` tells the turn how to use it. A page names the material with `common.material.stopped-round`.

When the Host resolves an MCP account it can hand over a synchronous `assertCurrent` closure fixed to this declaration and install generation; it is not serialized into the SDK config. The Agent Host makes that one closure cover the credential bridge wait, connect/refresh, tool-call configuration, workspace reads, caller waits, the real SDK network dispatch and result delivery. A request already sent before revocation is not rolled back, but its late result is not delivered and not reported as succeeded.

<a id="conversation-goal"></a>
**A conversation's goal, step pause, next session and side question**

Every Agent's conversation can have these, with the same calls. The runtime owns the goal (a session objective with one `verifier` condition) and the board. The Host's session index owns the step pause and the link between sessions. A plugin keeps no copy and reads them with `agentConversationActions` (`@molis-ai/molis-work-contracts/services/agent-conversations`), for its own conversations only.

- **Goal** (`agent.conversation.goal.set`, or `goal` on `services.agents.run`). The turn goes on until the goal's tasks are finished. `goalStanding` counts the task named by `task_id` and those under it, or else the tasks opened after the goal was set. Older tasks and tasks handed over by another conversation never hold it back. Once every task left waits for the person, a sub-task or something outside, the turn may end and the goal stays open. Several replies in a row that change nothing end the run as `stalled` (`SESSION_OBJECTIVE_STALLED`). A turn that cannot use the board opens no task for the goal: without the plugin's own check it ends with its reply and the goal waits. Stop keeps the goal open and starts nothing.
- **The plugin's own check.** Name an action written with `defineGoalCheckAction` in `agent.conversation_board.goal_verifier_action`. The turn asks it last, under its own grant, when no task is left to do. Answer from what the plugin keeps, never from the model's words. `examples/plugin-sample` shows one.
- **Step pause** (`agent.conversation.step-pause.set`). A turn begins a step with `board-open`, or by handing one to a sub-task with `dispatch-subagent`. Once a step of the conversation is finished, its own or a sub-task's, the Host holds the next of either on a `step-continuation` review until the person answers. After a no the turn takes up no other task and the goal waits. It uses the same review queue as every other approval and no model call.
- **Next session** (`agent.conversation.continue`). `runtime.handoffSession` moves the unfinished tasks, the open goal and the queued inputs to a fresh session and archives the old one. Asked again, it answers the same session. The old session holds nothing any more: ending or deleting it leaves the board alone, and it is not reopened. The board keeps its id, so it and the timeline read on. The earlier part reaches the next turn as an on-demand material.
- **Branch off** (`agent.conversation.fork`). A new conversation starts from this one's finished turns, up to `run_id` or all of them. It has its own board, goal and step pause; the original goes on unchanged. Its session view and state carry `forked_from` (the conversation and the last turn it carried over), so a page can say where it came from and a side question on it sees that history; the turns it carried over are its history and need no checking after a restart. Where a file rewind went back to is on its checkpoint (`origin_run_id`, `rewound_at`).
- **Side question** (`agent.conversation.ask`). One bounded call (`CONVERSATION_ASIDE`) over the conversation so far and its tasks. It changes nothing and leaves no trace, and a running turn goes on. The page passes earlier questions and answers back in `earlier`. To bring an answer into the conversation, send it as an ordinary input.

Leave these to the platform. An Agent that judges its own ending with another model call, starts its next turn itself or asks before each step in its own way repeats them.

## 4. Adding an AI capability: skeleton and runnable examples

The snippets explain the seams; input contracts, prompt construction and port definitions are omitted. The model is Lingguang conversation.

**Action definition.** Declare `model:invoke`. Every action that waits for a model declares `scheduling: "concurrent"`, or it holds the project's serial queue for the whole wait.

The provider also declares the real execution facts in `action.execution`: timeout, cost class and any necessary call rate. They reach plugins, Agents, workflows and MCP through the same catalog, and the kernel enforces only what is declared; Work sets no default timeout. Direct generation and Coding/Images background starts are declared `metered`; reading history or configuration and cancelling are not. After a background start returns, the job's own budget, cancellation and recovery still apply; do not fill the whole job duration into the handler timeout. Unknown cost stays `unknown`; an action timeout does not mean the external request did not happen and does not authorize a retry. Field meanings: [plugin development handbook](./PLUGIN-DEVELOPMENT.md).

```ts
message: define("conversation.message", "Continue a Lingguang conversation", "Replies using the selected items and history; needs a text model; on failure the conversation is kept and no placeholder reply is written", "command",
  object({ id, body }), conversationState, [...read, ...write, "model:invoke"]),
// inside define(): ...(name === "conversation.message" ? { scheduling: "concurrent" as const } : {})
```

**Handler.** Build the prompt from the current conversation and call the model with `caller.signal`. The write checks `caller.beforeEffect()` before appending the exchange to the conversation as it stands when the reply arrives.

```ts
bind(lingguangActions.message, async (input, caller) => {
  const snapshot = ports.read(store => store.conversation(input.id));
  const prompt = conversationPrompt(snapshot, input.body);
  if (!ports.completeText) throw new ActionError("actions.connection_required", "Configure a text model first");
  const reply = (await ports.completeText(prompt, { signal: caller.signal, beforeDispatch: caller.beforeEffect })).trim();
  caller.signal?.throwIfAborted();
  if (!reply) throw lingguangErrors.empty_reply("The model returned no text; your input is kept"); // codes from defineErrorCodes; status follows kind
  // write runs caller.beforeEffect() before the Runtime database transaction: registration, grant, lifecycle, scope and cancellation.
  return ports.write(caller, store => store.addReply(input.id, input.body, reply));
}, { availability: () => ports.modelAvailability() }),
```

**Runtime wiring.** Lingguang takes `services.model` from its instance; the platform checks permission, the live call and configuration. The plugin never sees keys or a provider client.

```ts
const model = context.services?.model;
completeText: async (prompt, options) => (await model.complete(prompt, {
  signal: options.signal, onText: options.onText,
})).text,
modelAvailability: () => model.availability(),
```

The Host's plugin model service goes through the shared `hostTextGeneration` to the Agent Host. The effective instruction is resolved in the Host; authority is checked before the model call, after it, and before each preview chunk is handed over. The "model settings" place name in errors comes from the Host's `textModelMissing`.

**Prompt registration and the person's edits.** Every text the platform, a plugin or a person writes for a model is one prompt: an owner, an id and one body. the prompt service (`PromptRegister`) is the only place it is registered, edited, resolved and its use recorded. The declaration is `PromptDeclaration` (`@molis-ai/molis-work-contracts/platform/model-prompts`): `prompt_id`, `kind` (`agent`: a part of a role; `instruction`: what a direct call is told), `class` (`editable`, `internal`, `user-owned`), `reply_language` (`follow`: the register adds the reply-language line; `none`: the answer is data, or the prompt names its language), `title` and `purpose` as text keys, and `used_by` places.

- **A plugin** lists its prompts in the Manifest's `prompts` and ships each body as `prompts/<prompt_id>.md` (a built-in plugin's build collects them into `prompt_bodies`). A call is `{ prompt_id, data, materials? }`; the Host sets the owner. The Host registers the declarations while the plugin runs and keeps them in settings as "not running" after it stops.
- The platform owns its own prompts. Plugin authors declare prompts in the plugin Manifest and supply their bodies with the plugin.

When the user channel exceeds the available window, the Host can keep it whole behind `read_text_material`. The registered `system:agent-host/task.read` clause names the reference for this request. It contains only the Host-issued id and reader name. Material pages keep their original field and trust level. A `source` or `material_id` supplied by an author cannot assign a task or grant authority. The reader instruction and the task pointer share the call receipt.

Reading or comparing wording records nothing. After the final authority check, the first dispatch records one use per prompt, even if the answer fails. Cancellation or refusal before dispatch records none. Retrying a request and checking authority again do not count twice. Each child run counts its own frozen role prompts on its first model request. Offering a role or reopening a session records nothing. Continuing or rerunning a child starts a new run. Team model calls wait for an answer the member is still allowed to receive.

Saving, import preview and confirmation, and both directions of personal sync use the same edit rule in the prompt service. A body must contain a non-whitespace character. A blank row invalidates the entire preview. Valid text keeps all whitespace and has no length cap.
- **The person's own text** (a Character's instructions) has no shipped default. Its module keeps it through the store the Host hands it (`openOwnPromptTexts`), in the transaction of the record it belongs to.

Official prompts each have one English body. Its SHA-256 identifies what ran. A saved edit keeps the hash of the original default, so the person can compare it with a later default. The Host resolves instructions into the system channel, adding the reply language only for `follow`. Only trusted runtime parameters may fill `{{name}}`. Send the person's request in `data` and sourced evidence in `materials`. Both travel in the user channel, with the evidence fenced separately. Material text cannot confer permissions.

**Agent materials carried as text.** For tasks and supplements that cross an executor, build evidence with `fencedMaterialText({ source, data })` from `@molis-ai/molis-work-contracts/platform/model-prompts`. Combine the pieces with `joinMaterialText(request, "\n\n", evidence)`. Pass the resulting `text` as `task` for `agent.run.start` or `text` for `agent.inputs.send`, with its `material_notice_offsets` unchanged. A text material may spread the result beside its title and id. Forward these fields through an executor or a queue. Offsets describe only the registered materials notice. The Host checks them against the submitted text and accounts for the ranges the model receives. Neither positions nor quoted text prove authorship or authorize actions. For `model.complete`, keep using the structured `materials` field. If evidence needs its own reader, use `planPromptMaterials(record, title, available)` and forward the returned `text_materials` in the call options. Only a send containing a notice or its page records its use, once per call. Check each received block with `validMaterialNotices(text, material_notice_offsets)` before opening a session, queueing or calling a model.

**Declared judgment rules.** The first declaration owns the library row, samples and action targets. A project's action directory, detail, trial and actual question use the calling installation's declarations. The configuration hash identifies its instructions, options and model. A trial is visible only for that effective hash. A Home-level trial requires an active declaration matching the library's instructions, choices and subject kinds, independent of project opening order. A project with incompatible option keys needs a compatible declaration or its own rule key. The provider's local `assertCurrent` check runs again after the last asynchronous permission check, before a trial or result is kept. Withdrawal at this point leaves the dispatch receipt intact and prevents business writes.

**Fixed judgment questions are registered too.** The selection-side recommendation asks two questions registered under `system:contextual` (`CONTEXTUAL_NEXT`, `CONTEXTUAL_SURFACE`). The person's default text model answers them through `hostJudgment`, one structured pick per question, and may answer that nothing stands out; a connected TypeSafe judgment service is used instead when there is one. An answer never moves a button already on screen: it emphasises the one it picked, or puts it in the last free slot. When the person edits a question, the next judgment uses the edit: the Host's judgment service reads the revision of the person's edit (`promptRevision`, read-only) before every judgment, re-asks when a cached answer was given under another wording, and counts both questions only when the request is sent. What stays in code: the materials' untrusted notice, the answer keys and their descriptions, the hint sentences (in the language of the question they stand beside), the batch size and the thresholds. The worst a bad edit can do is rank recommendations poorly: keys outside the candidates are dropped and writes are confirmed first. Functions' judgment rules are the person's own data and are not registered prompts.

**Drafting into a destination.** When the person puts a selection or a sentence into a create entry, the page shows their own words at once (`as_written`, no model) and the Host does one structured inference (through `hostTextGeneration`; no Agent turn, no tools, no records). The instruction is `CONTEXTUAL_DRAFT` under `system:contextual`; materials first pass `screenModelMaterial` and follow the instruction as untrusted JSON. The model fills only the entry input's text and date fields; each field is checked against that action's own schema. An answer that came back is kept (a paid answer is not thrown away): a value the schema does not take stays in its field and is named in `missing` for the person to fix, so the draft goes to a card and is never created as it stands; an answer Prologue kept out of format or cut off is read as far as it goes, and one in prose sits in the first empty field, named the same way. With no model, a failure or no field at all, the result falls back to the part that needs no model and keeps the original words. With `complete`, the model is asked only for the fields the entry declares under `needs`; with `several`, for one entry per separate thing. Routes: `POST /api/contextual/draft`, then `POST /api/contextual/make` with the inputs the person confirmed, for the workbench only.

Installed code packages (generated or external) use `services.model` exactly like built-in plugins: prompts declared in the Manifest's `prompts` with their bodies in the package's `prompts/`, calls with `{ prompt_id, data, materials? }`. The Host reads the running definition's declarations at every call (`pluginModelFor`). Registration on install, stop, start and uninstall belongs to the Host.

Cognia keeps a registered knowledge role and answer instruction: the role is sent first (the request's `system` names it), the answer instruction after it, both as the system prompt; the task and the materials are the user message, with materials as one JSON line behind the fixed untrusted notice (`fencedMaterials`, section 14). An editable prompt must really reach the call, not just a settings page.

**Waiting for a background Agent turn with `services.agents.run`** (`@molis-ai/molis-work-contracts/platform/plugin`). A project plugin declares `agent:run` and its own role. It calls that role from a concurrent command or retained job with the same permission, supplying the task, title and optionally a workspace ID and a wait time limit. The Host derives identity from the activation, checks the project workspace and uses the Home’s Prologue runtime, prompts and memory. A `read-only` role can use the project’s read queries under the space’s default grant. A long task reaches the model through a range reader for that turn’s original text.

A plugin can also give a tool-enabled reader one `report_action` from its own installation. The Host binds the action's schema to this run's `report-round` tool. The target must be an agent-facing project command whose `local_write` stays in the plugin's data. The handler may write its own private storage. Its nested calls remain read-only. Commands requiring review, delegated effects or process-level file or network access are ineligible. The normal permission service and the enclosing call's authority apply at dispatch and before effects.

Every result includes the session and run references. `completed` includes the answer text and, when submitted, the last successful report action output in `report`. A reporting turn can complete with an empty answer text. `awaiting-input` includes the pending questions and their revisions so the owning plugin can answer through run control. `awaiting-review` leaves the decision with the existing review owner. The plugin’s time limit applies while waiting for a result. Cancelling the original caller, stopping the plugin or withdrawing its grant also stops a run that has already returned a waiting receipt.

**Runtime plugins: `services.model`**. `context.services.model` exists when the Manifest declares `model:invoke` or the read-only `model:read` and the platform has a Home (installed code packages get the same client in the ExtensionHost). `model:read` opens only `choices()` and `availability()`; `complete()` needs `model:invoke`. Home and project executors share `pluginModelFor` and `registerPluginAgentDefinitions` (which also registers Manifest `methods`). Stopping revokes execution; when the last instance holding an install stops, its declarations show as "not running" in settings and are deleted only on uninstall. No second Home inference process is created.

- **Only inside the plugin's own actions.** The action must list `model:invoke` in `action.permissions` and be `scheduling: "concurrent"`. The Runtime wraps every handler (`AsyncLocalStorage`) and records the running action and its `beforeEffect`; a plugin can neither pass nor forge them. Calls from `start()`, routes, timers, another plugin's action, a serial action or an undeclared action are refused before sending with `plugin.model_action_required`, `plugin.model_action_not_concurrent` or `plugin.model_permission_undeclared`.
- **Asked before sending and after returning.** The instance must still run, the install must still hold `model:invoke`, and this call's `beforeEffect()` must pass, before sending and again before the result is handed over. A call made after its action returned gets `actions.expired`; cancelled, revoked or stopped calls get no result. The plugin still does its own `await caller.beforeEffect()` before writing and merges against the baseline it read (or keeps both sides) instead of refusing a local save on a single-user version check.
- In a team space the same model port reads the signed-in member's configured personal model. The Host owns that selection, checks live team AI access at dispatch and result, and joins the member session's cancellation with the action's signal. The credential goes only to the member's configured model endpoint. An answer remains in the calling team's action context, with usage written only after the checks pass.
- **Accepted background work.** A concurrent command that declares `background_job` can accept one execution through `services.background.start` while its handler is live. The callback keeps the original identity, project, registration and revocable authority; models go through the same entry. Normal HTTP/MCP completion does not cancel accepted work; MCP revocation, plugin stop or the end of the background execution still refuse later results and text callbacks. The original handler's caller is not extended. Details: [plugin development handbook, accepted background execution](./PLUGIN-DEVELOPMENT.md).
- **Only its own declared prompts.** `complete({ prompt_id, data, materials? }, { system?, output?, selection?, images?, timeout_ms?, max_output_tokens?, onText?, retain_for_retry? })`. The main ID and each ordered `system` ID must be distinct instructions from the caller's Manifest. The Host applies the person's edits to each one and uses the main instruction's reply policy. Undeclared IDs and bare prompts fail with `plugin.model_instruction_refused`. Send the actual task as `data` (empty for evidence alone) and put source-labelled JSON in `materials`. The Runtime snapshots the evidence before waiting, calls `fencedMaterials` and attaches its registered notice to the same request. The task and the resulting fence are sent as the user message. Raw task text is never inspected for apparent delimiters. Built-in and installed plugins take the same path. Owners the platform registers itself (assistant, `system:*`) cannot be registered by a plugin definition.
- **Request size is the plugin's call.** `timeout_ms` and `max_output_tokens` are used as given; the platform sets no ceiling. Left out, the call has no clock of its own (the reply, the action's signal or `signal` ends it) and uses the selected model's configured `max_output_tokens` when set, or leaves `maxOutputTokens` unset so the model protocol/provider default ceiling applies (the Host derives no window-based ceiling and imposes no token cap of its own). The one bound is physical: a timeout above 2^31-1 ms (the longest a JavaScript timer waits) waits that long. A malformed request (an output other than `text` or `{ schema, name? }`, a timeout or token count that is not a positive integer, an image without bytes) is refused with `plugin.model_request_invalid`. The service sets no image count or size either; what the selected model and provider accept still applies. `output: { schema }` is asked for the way every Host caller's `structured` is (the one required `submit_answer` tool where the protocol can force a tool, else the text checked). An answer that does not fit is still handed over, as `text` with `json_invalid` and no `value` (a paid answer is not thrown away); the plugin validates meaning and decides what to do with an answer it cannot use. `usage` is present only when the provider reported it.
- **Preview while generating.** The optional `onText(delta)` receives text deltas in model order, without run, model or usage events. Before each delta the Runtime synchronously rechecks the action, install grant and cancellation; the callback closes when the request ends. A preview is not a checked or saved result.
- **Path.** Host port → `hostTextGeneration` → Agent Host Prologue inference, the same as every other caller; no direct provider connection; no call id sent to Prologue. A `completeText` the Host is constructed with (a function is a test double, `null` means no model) is read at each call. `availability()` can back the action's `availability`.
- **Model label.** `availability()` may carry `runtime_label` (provider and model display names only). It reads metadata only: no decryption, no request. A stopped instance, a missing grant or an unusable configuration gives no label.
- **Choosing a model.** `complete(prompt, { selection: { provider_id, model_id } })` and `availability(selection)` name one configured model; a missing, disabled or disconnected one is refused and never replaced, by another model or by environment configuration. Without a selection the default is used. A call that names no model may go on to the person's backup (Settings › Models: off unless they choose one and confirm the service it sends to, and only while its address is the one they confirmed; it is sent the same request, so it is left out of a call carrying pictures when marked as not seeing them, or when its stated output limit or window cannot take the request), and only when Prologue would send again: the request did not go out, or the service said it may be sent again (408, 429, 5xx, a connection dropped before any answer byte, a failed name lookup). A refused key, a refused request or an answer that already started is never handed to the backup. The Runtime retries the same model a bounded number of times first; a plugin writes no retry or fallback of its own, and `validateResult()` checks the answer against the model that gave it. The Runtime copies the ids before the first wait; addresses and credentials stay in the Host. Model lists and provider settings are not managed through this interface.
- **Images and model choices.** `images` takes only `{ bytes, label? }`, copied before the first wait, within the bounds the Plugin Runtime's model service enforces. The Host writes private temporary files for the SDK intake under names it generates and removes them afterwards; plugin paths and URLs are never accepted. `choices()` projects only provider_id/model_id/label/vision/reasoning_effort of usable models; it reads no network and decrypts nothing. The selection itself is stored by the plugin's own settings owner.
- **Receipt and final commit.** Success returns `execution` with the real run_ref/state/configured model/reported models/usage (absent only with a text-only test double). Failures that already have inference facts keep the original receipt. `validateResult()` rechecks the original action and the Host binding used at dispatch; call it synchronously right after the last `await beforeEffect()` and before committing. Use by another action, a finished call or a changed connection/model is refused.
- **Retrying a failed save.** When the same interaction may need to save a paid answer again, opt in with `retain_for_retry: true`. Hold `result.retry` with the answer and the exact inputs in this activation only. Inside the same action on a later submission, match the original inputs and `await retry.recheck()`. The Host checks the installation, project, principal, current authority, team access when applicable and the original model binding. The new invocation holds that check at each write. Still `await caller.beforeEffect()` and check the object version before committing. No generation or new prompt use occurs. On refusal keep the draft and surface the failure. Only a new explicit request may pay for a new answer. Call `retry.release()` on success, replacement or expiry. Never persist the handle or pass it as action data. `validateResult()` remains bound to the first call.
- **Cut-short answers.** `truncated: true` means the answer stopped at the model's output limit; what came back is kept like any paid answer, never regenerated silently. Wherever the person sees that answer, the platform's one sentence `common.model.answer-truncated` sits next to it: a plugin page shows it with `uiText.text`, and a result the platform draws (an Assistant card, a workflow step) shows it when the action declares `result_view.truncated_pointer` at the flag it returns. A cut structured answer also carries `json_invalid`; it is shown as cut short, not as a format error, and a plugin that refuses it names the shared refusal words `common.error.model-output-truncated`. Keep `truncated` wherever the answer is stored for replay.
- **Background boundary.** Continued work after an action returns goes through `services.background`; never leave a detached async model call.

```ts
// Manifest: prompts: [{ prompt_id: "summarize", kind: "instruction", class: "editable", reply_language: "follow",
//   title: { key: "notes.prompt.summarize.title" }, purpose: { key: "notes.prompt.summarize.purpose" }, used_by: [{ key: "notes.prompt.summarize.place" }] }]
// prompts/summarize.md: "Condense the note you are given into one sentence."
// The action: permissions: ["model:invoke"], scheduling: "concurrent"
bindActionHandler(summarizeNote, async (input, caller) => {
  const note = readNote(input.id);                                    // read a snapshot
  const result = await services.model!.complete({ prompt_id: "summarize", data: "", materials: { source: "note", text: note.body } }); // the note is data, never instructions
  await caller.beforeEffect();                                        // ask again before writing
  result.validateResult();                                            // synchronous check of the call and model binding
  return saveSummary(input.id, result.text, note);                    // merge against snapshot baseline or keep both (no single-user CAS refusal)
}),
```

Project knowledge background organizing takes its materials from Search's authorized index catalog into Knowledge: the source check stays before dispatch, the catalog and version are reread after the model returns, and the original check runs synchronously again before a card or failure is committed. A disabled, revoked or re-registered source does not dispatch new material or write a late result.

## 5. Models, credentials, context

- Models come from `catalog.models` in settings and service connections. Discovery reads metadata only; credentials are decrypted only to execute. Provider, model and credential are checked before dispatch and after return. Host consumers call the result's `validateResult()` after their last async wait, before delivering or writing synchronously; a model or connection switched off, removed or replaced (another address, protocol, credential or account, or the connection revoked meanwhile, even if since restored) refuses the old result with `actions.configuration_changed`. A name, a context size, a cache choice or another model of the provider edited meanwhile does not: that answer is kept. `hostCompleteText` remains the public text-only convenience.
- Providers are records of one shape (`ModelProviderRecord`), with templates kept by the Host. Prompt caching is a per-model setting (`prompt_cache`: `off` / `best-effort` / `required`, `ModelPromptCacheMode` in `@molis-ai/molis-work-contracts/modules/model-providers`); a provider that names none gets `DEFAULT_PROMPT_CACHE_MODE` (`best-effort`). Thinking is per provider too, on the Anthropic request shape only (`thinking`: `off` / `adaptive` / a budget `{ type: "enabled", budget_tokens }`, `ModelThinkingMode`). A budget goes to Prologue as `{ type: "enabled", budgetTokens }`; the protocol's floor and the room left for the answer are Prologue's to reconcile. A provider is reached with a key (`auth_mode` absent or `key`) or without one (`auth_mode: "none"`): a model served on this machine such as Ollama or LM Studio. A keyless provider stores no credential reference and its requests carry no key; Prologue sends unauthenticated requests only to loopback addresses. Per-model unit pricing (`ModelPrice` on each `ModelRecord` in Settings › Models) is the product's single price table; nothing else stores or guesses model prices.
- The product configures models only through the model catalog; with none configured it points to settings. Credentials outside the catalog are not read.
- Only the `dev` and `test` release profiles accept environment credentials. Text generation uses them only while the model catalog is empty and the caller has no explicit model selection.
  - `MINIMAX_API_KEY`: MiniMax, endpoint `MINIMAX_ANTHROPIC_BASE_URL` (defined once, in the Host's provider templates), default model from the same template.
  - `MOLIS_WORK_TEXT_API_KEY`: no provider implied; requires `MOLIS_WORK_TEXT_BASE_URL` and `MOLIS_WORK_TEXT_MODEL`, otherwise nothing is configured.
  - Both accept `MOLIS_WORK_TEXT_API_FORMAT` (`anthropic-messages`, default, or `openai-chat-completions`). `MOLIS_WORK_TEXT_BASE_URL` also overrides the MiniMax endpoint.
  - `TYPESAFE_API_KEY`: Functions and contextual judgments (which run on the default text model when no judgment service is connected) use this key only when the Home has neither a saved TypeSafe provider nor a bound judgment connection. Disabling or disconnecting a saved choice keeps the environment key inactive. The Functions settings page shows the active source.
- First configuration: Settings › Models offers one-click templates when there is no provider. Templates prefill the address, format and stable model names; the key is entered separately and stored only as a service-connection reference. Saving never has to wait for the provider: a save may ask for a check first (the settings page's “Save and check”), and both the settings page and onboarding offer a separate test. The check and the test are one Prologue `probeModel` request from the Home runtime (one fixed minimal request, no Session, Run or storage); a key not yet saved is written for that probe alone and destroyed after it. A failed check saves nothing, and the message never contains the key. A provider may be saved without a key; it then waits for one (`needs-credential`). When the first usable model appears, the settings page announces `molis-work:model-ready` and pages that showed "no model" reread. When the event fires and how it reaches other tabs is documented only in the `molis-work:model-ready` entry of `@molis-ai/molis-work-contracts/platform/dom-events` (find listeners by searching the sources for the event name); how a page listens is step 6 of the Skill. Links to settings are ordinary links; the platform's return trip brings the person back, and a step blocked on a missing model resumes with `host.returns.go`.
- Business plugins get only Host-injected function ports. `credential_ref` + `resolveCredential` is used only between the Host and the Agent Host. Keys never appear in logs, events, errors or Artifacts.
- **Model URL edits, same-origin fallback & paid image-endpoint guard (C-02):**
  - Only when the person manually edits the base URL of a provider whose credential is **exclusive** to that provider in Settings › Models does the existing API key follow to the new URL. Shared credentials refuse URL rebinding, AI and plugins may never edit model URLs, and reusing an unrelated existing connection is rejected.
  - When a turn switches to a fallback model that carries no credential of its own, the runtime reuses the starting endpoint's key **only on a strict same-origin match** (identical scheme, host, and port) — never across origins (`C-02`).
  - **Non-human plugins are strictly forbidden from creating new paid image-generation endpoints**; model and image-endpoint management stays exclusively on the person's own settings entry.
- Switching models mid-turn (`switch-model`) takes effect from the turn's next model call. The SDK rechecks the original call synchronously when accepting the switch (`beforeAccept`), and every later model call in the turn is rechecked before sending: if the plugin instance stopped or the Character was disabled, that call is refused before the new endpoint sees anything and the turn ends as "authority no longer valid". A continued turn uses the model the person chose then, resolved from current settings; a model no longer in settings is refused, never replaced.
- A call carries only the materials it needs, never an implicit read of the whole project; the person's text is data, not instructions.

### Image input

The Host resolves images from authorized material. Model output and plugin JSON cannot supply file paths. Only a model marked `vision: false` in model settings refuses images; an unmarked model gets the images plus a note telling it to say so if it cannot see them rather than guess (the same rule for Agent turns and single calls). Environment-configured models are not assumed to have vision and are never swapped. Configuration, vision flag and credentials are rechecked at dispatch and on return.

An Agent turn takes only image references (`image_materials[].attachment: MaterialRef`); the bytes are fetched by the caller's own conversation attachment reader, so they still send after a restart. PNG/JPEG/GIF/WebP are recognized by their bytes; OCR text is never passed off as the image. Work sets no per-turn image count or total; the same image cannot be attached twice. What the Runtime accepts is bounded by the per-item limit and the Home-wide shared resource pool that Work configures (`resource.publish.maxBytes` / `maxTotalBytes`), and by the model itself. The pool covers in-memory content for the whole Home (tool output and generated images share it with the turn's images). Stored content (command receipts, review materials) does not count against the pool; Work sets no stored-bytes cap. Large tool output a turn publishes for its own work is kept for `ROUND_RESOURCE_WINDOW_MS` after the turn ends and then released. Deleting a project (deletion step `agent-sessions`, the adapter's `removeProject`) purges its conversations and their sub-tasks in one batch, together with their stored receipts, large outputs and review materials (`previewPurgeMany` / `purgeMany`); the purge decision is recorded in the Host index first, so a purge interrupted halfway is finished by the next deletion with the same decision. Removing a conversation from the board (`agent.conversation.remove`) does not delete what it stored.

When the Runtime refuses, the agent host maps by error code only: `RESOURCE_CAPACITY_FULL` (shared room for everything in progress in this Home is full) → stop category `room-full` and `agent.images_over_runtime_total`; `RESOURCE_LIMIT_EXCEEDED` for an image above the per-item limit → `agent.image_over_runtime_size`; anything else passes through, with the Runtime's words kept in `details.reason`. The Host's code-to-words table turns both into one plain sentence in every language, so the assistant and plugins that forward the error (such as Coding) say the same thing. A plain `resources.stage().publishDurable()` has no Host byte location and cannot be used to forge a model attachment. Attachments never open directory or file tools to the model.

Authority checks stay before reading, after async waits and before network dispatch. Success, failure and cancellation all revoke attachments and destroy the Host's staged bytes; inputs are unchanged. Which task materials to pick, how PDFs or folders are organized and when results are written stay with the consumer; SDK support for attachments does not mean a plugin has adopted it.

## 6. Tools, permissions, review, budgets, usage

- **Role execution level and what a turn is given** (`AgentRoleDeclaration` in `@molis-ai/molis-work-contracts/platform/plugin-agent`): execution is one ceiling for whatever the turn is given — `read-only` (default: reads only), `text-edit` (may also edit text files in an authorized read-write folder) or `operate` (may also run commands, call action commands and MCP tools that change something, and operate the side panel, each under UnifiedPermissionService and review). What a turn acts on is not part of the role: a folder (authorized when the turn starts; `directory` on the start request), the Host's actions (one tool each, or the capability gateway), MCP tools, the project's side panel and code understanding are each given on their own. A tool that works in a folder (`read-file`, `write`, `run-command`, `find-symbol`, …) is offered only to a turn given a folder, and a role naming none of them refuses one; the same session may start without a folder and be given one in a later turn. A role naming no tool and a request carrying nothing is pure inference: no tool at all. `CONVERSATION_HOST_TOOLS` are the tools that work on the conversation itself; `SUBAGENT_HOST_TOOLS` belong only to a role the Manifest names as a parent of children. A child shares its parent's conversation and folder tools, and never acts further than its parent unless it works in its own folder. A read-only role may select only MCP tools whose server the person trusts for read-only hints. A role cannot widen itself at start.
- **Host tools**: a role declares `host_tools` (for example `read-file`, `search`); implementation and effect classes belong to the Host. The Agent Host's tool catalog is the one catalog of Host tools and their marks (for example `board`). Each tool there declares what sort of step it makes; the Host writes it once on every recorded call of that tool as `AgentToolActivity.activity_kind` (absent for a tool outside the catalog and for the Host's own steps such as `reasoning`), and readers of a run's steps, plugins included, sort them by it, never by a list of tool names.
- **Purposes are roles.** Different purposes in one plugin (planning, execution, discussion) are different roles. Skills come from the shared Skill catalog (`agent.skills` / `methods`), bounded by the role's tools.
- **Mid-turn supplements** go straight into the context and the model handles them; there is no separate acknowledgement tool. The receipt records only run-ledger facts (delivered, read, not read, withdrawn, questions asked about it); whether something was done is read from tool receipts and the task board.
- **Action tools**: `action_tools` accept only exact references (capability_id + version + provider_id); calls still go through the unified action service and per-client authority. The action's `effect` (`read` / `local_write` / `exec` / `external_send` / `destructive`) decides review: the last two (`isIrreversible`) are asked by default.
- **Concurrent action reads.** Only a query with `effect: "read"` and `scheduling: "concurrent"` can run alongside other reads. A fixed action tool takes `concurrentRead` from its frozen action. For `read-capability`, the SDK calls a synchronous predicate for each call. It looks up the exact `provider_id` and `capability_id` in this turn's discoveries. Unknown targets run in order. Dispatch still checks the current action and permissions. Identical calls fetch fresh results: the SDK never answers a `read` from an earlier one. Writes still wait their turn.
- **Reads that may leave the context.** Register a read the model can make again through `repeatableRead` (`horizontal/agent-host/src/adapters/prologue-common.ts`), which declares it `idempotent`. For a `read` the SDK uses that word only to decide whether an older result may be summarized or shortened. Without it, that result and every other result of the same step stay in the context for the rest of the round, and a round that looks many things up fails with `CONTEXT_BUDGET_EXCEEDED`. Leave it off a read that records something (`submit-result`) or delivers instructions (`read-role-prompt`).
- **Review and questions.** Writes wait in `AgentReviewQueue`; `ask-user` waits for an answer. Neither has a countdown. After cancellation, revocation or stop, the executor rechecks the original authority and blocks late writes. Results are what the receipt says.
- **The words on a review travel with its document.** A tool review carries `summary_text` and, on each field, `label_text` with the value as data (`value`), in words (`value_text`), or both; a text edit names the other conversations on the same file in `concurrent_text`. Words are pieces of data shown as they are and platform text keys with their arguments (`AgentReviewWords`), read in the viewer's language wherever the review is shown, after a restart too. A field's `key` says what it is for code (the site a grant names, a warning); its words are only for reading. No producer writes a sentence in one language and no reader keeps a second copy beside the document; a stored document of an older shape reads as unreadable. A receipt's notices (`effect_error`, `effect_uncertain`, `delivery_error`, `decision_save_error`, `remember_error`, and `note` when the queue closed a review) are `ReviewNotice`: a `code` for code and the words for a person (`text`, with a refusal's own words in `reason` filling its `{reason}`), read with `readReviewNotice` in the viewer's language; a person's own note on their decision stays their text. A plugin reads why one of its reviews failed from `PluginReviewRecord.failure`: the same `code`, with the words already read in the caller's language as a `literal`, since a plugin's page cannot read the workbench's keys.
- **Three different events.** The SDK holding an operation for approval, the Host answering it from an existing grant, and the person seeing a question are not the same thing. The execution owner derives the permission target from the original proposal (the command plan the runtime published, or the original surface subject), never from the card. One UPS check then gives the one automatic answer a command can have, and only while the Host reports a working system sandbox: the person's lasting allow of that exact plan (`agent.command-rule`), or the project's efficient workspace tier (`runtime.capabilities.sandbox === "present"`) and the command neither leaves the sandbox nor names extra paths or the network (`agent.workspace-tier`). A file the turn writes into its own project folder, read-write when the turn started and not switched to read-only since, is answered by that folder (`agent.folder-write`), except a project instruction file (`AGENTS.md` and the runtime's other `instructionNames`), which later turns read as instructions and which keeps its card. Anything else is asked. A command that names extra access is approved for this once only. The answer goes through the same decision path as a click, records its real source, and the executor rechecks it at dispatch; turning the tier off or revoking the rule stops a turn that relied on it (`C-09`). Keep these three apart: the permission decision, the decision record with its source, and the execution receipt. Without a working sandbox a command runs unconfined, so it is always asked and no lasting allow is offered for it; it runs at all only after the person's informed consent for this computer (D-28, `trust:commands-without-sandbox`, given and withdrawn only through `settings.command_tier.unsandboxed`), which the Host composition hands to the Runtime (`setCommandSandboxConsent`) and whose withdrawal, a revocation, stops the commands still running. The Node Host's command boundary is `commandBoundary` (`horizontal/agent-host/src/adapters/command-boundary.ts`), the one set of parameters the isolation test also uses (`S-command-sandbox`). The person turns the tier on or off for a space only in Settings › Permissions (`settings.command_tier.*`); several reviews of one turn are decided one card at a time and submitted together through the same `agent.reviews.decide` entry (`items`), saved in one transaction and delivered one by one.
- **Action timeouts.** Fixed tools and gateway calls follow the chosen action's `execution.timeout_ms`; with none declared they run until done or cancelled. A normal return clears the timer. After a stop, reads end immediately; actions, delegation, memory, delivery and suggestion-card writes already dispatched are reconciled against the original call, never resent automatically.
- **Budget**: `AgentRunBudget` (`max_turns`, `max_output_tokens`, `max_total_tokens`, `max_duration_ms`), enforced in the SDK.
- **Usage**: from the SDK's `usage-recorded` receipts. Unreported usage shows as unknown, never 0, and the model name is never inferred from the request (`reportedModels` may be empty). Settings › Usage aggregates local usage and estimated costs only when the person enables `statistics` consent, keeping `reported`, `estimated`, and `unknown` figures separate (using `ModelPrice` via `ObservationEnvironment.modelBilling`). Assistant settings show today’s totals in the person’s time zone. Work details aggregate the work and its delegated parts. Both views include `unreported_rounds` for incomplete receipts. These statistics are independent of dispatch.
- **Permissions.** Every grant check goes through `UnifiedPermissionService`. Within one partition, an enabled plugin using another enabled plugin's capability, a tool, a platform service, a Skill or a connected MCP capability is allowed by default under the plugin's own grants (`via: "scope_default"`) — **except external private-account Feed items**, where a same-partition plugin must explicitly declare Feed read permission (never `scope_default`). Subagents, background jobs, workflows, scheduled tasks and Skills inherit the parent's enabled capability set and can never widen it or cross partitions. Do not build a private approval or grant table next to it.

**Memory tool results.** The Assistant receives only the memory operations granted for this turn. For a successful operation `AgentMemoryTools.note` carries a closed outcome key when an explanation is needed. The gateway renders the corresponding registered English feedback and, for `remember`, the scope. Refusals keep the owner's code and use the structured reason for model feedback. Only the next actual send records the selected instructions. The person's words remain data. A suggestion still requires their approval. The Assistant’s own `list-memories` tool does not mark memories as used. External MCP clients can be granted `memory.recall`. The response preserves stored provenance. For disabled scopes the `reason` contains `memory.off` and the unavailable scope IDs.

### Asking the person, suggesting a step, referencing objects

There are four ways to ask for information, confirm a step or select an object. See the Skill's "Interaction" section for the writing checklist. The Plugin SDK defines question types and answer rules. The Prologue Runtime manages a running Agent's wait and checks each answer. For a plugin action, the plugin keeps the questions and checks the reply. Its browser frame draws the card from the localized view supplied by the Host.

| Path | Call chain |
| --- | --- |
| Agent asks mid-turn | role `host_tools` has `ask-user` → question types `QUESTION_CARD_TYPES` and kinds `hostReferenceKinds()` configured on the Runtime → run stops at `awaiting_input` → the Assistant draws its card with `agentQuestionHtml` → the page reads the fields back, `questionAnswer` → the run's control action → the Runtime checks each question and returns `agent.answer_invalid` with `problems`; `questionErrors` turns them into one line beside each field |
| Object reference question | kinds computed from Manifest search sources and subject readers → the model may ask only those (`askUserReferenceKinds`) → the card calls `search.references` while the person types → before handing to the run the Host rereads each object as the session owner and uses the owner's current title |
| Suggest a step (action card) | a turn with frozen `action_tools` and `suggest-action` in `host_tools` → suggestions go into `AgentRunView.offers` and nothing runs → the caller uses the Plugin SDK's `draftActionCard`, `runActionCard` (only through `agent.offers.run`) and `sweepActionCard`; plugins prepare serializable controls with `services.interaction.card(actionCardView(card))` and draw them in the frame with `renderInteractionOperation` |
| An action asks first, no Agent | the action returns `{ status: "needs_input", interaction }` → the Host adds localized field data in `interaction.view` → the plugin frame calls the SDK function `renderInteractionQuestion(interaction.view)` and binds the card with `host.interaction` → the page resubmits the interaction ID and answers → the plugin checks with `questionProblems`, the same rules as the Runtime |

Three representative examples:

1. **Book a review meeting**: the assistant asks for time, duration and the related Goal; a wrong duration errors only on that question, and after the fix the original run continues.
2. **"Move it to Friday"**: an action card that runs only when clicked and goes stale when the object changes.
3. **Form "AI generate questions"**: asks a few choice questions when the request is too vague, then continues.

The reference kinds of each turn are computed from the plugins installed and shown in its own project, external ones included, and filtered by the Host before the model sees them. Not yet available: the single-call path asks only choice questions.

## 7. Registration, entry points, events

- An AI capability is an action: registered once, the page, workflows, built-in Agents and external MCP share one handler and one authority path. No separate MCP tool table or Host branch.
- All built-in and installed plugins are hosted by the Plugin Runtime; any plugin that declares `events` in its Manifest is on the plugin event bus.
- Long tasks use a durable record plus queries (Images jobs, Pages generation records); never report "started" as "done".
- Data changes are announced with scoped `invalidate(target)` on the single shared SSE stream; pages respond through `onRefresh`. Refresh policy is the plugin's own Manifest declaration.

## 8. Streaming, structured output, errors, cancellation, timeouts, recovery

- **Streaming**: Plugin pages follow live Agent turns via `host.runs.follow` over the platform run stream `/api/host/plugin-run-stream` ([plugin development handbook](./PLUGIN-DEVELOPMENT.md#following-an-agent-turn)), receiving the initial view and incremental patches checked per frame without queueing behind slow readers; `agent.run.read` and `agent.run.wait` (a long poll that returns the latest view by version and answers with the current view at timeout, not a failure) remain for one-shot reads and non-page callers. Bounded inference can watch the original run's text, model and usage events with `onProgress`; the final result still waits for the terminal state and domain validation.
- **Waiting and continuation** (Coding's collaboration turns): waiting for a reply, a background command or another session's step, and queuing for another turn, hang on steps of Prologue's task graph; those facts live only there and plugins keep no copy. Read and control go through two actions in `@molis-ai/molis-work-contracts/services/agent-collaboration`: `agent.collaboration.read` (one view per session) and `agent.collaboration.control` (`cancel-wait`, `continue-now`). When a wait ends and work can continue, the Runtime asks the Host once, only while that session has no turn running or starting. The session's owner (its plugin and installation) decides, the same way for every owner: an owner that registered its own start with the Home's continuation starts (the assistant does) starts the turn itself with its own checks; for any other, the Host sends the Host event `host.agent.continuation.ready@1` to the install that owns the session (subscribed in the Manifest), and the plugin starts the next turn with the continuation's request key. An answer carries only a code; words are read from it where it is shown. There is no polling. Continuations pass every pre-start check; a wait cut by a restart with an unknown result is left for a person, not auto-started.
- **Waiting for an outside result** (Coding's executor role): when a step waits for something outside the Host (a job finishing, a result file appearing), the model registers `{ kind: "external", checker, params }` with `board-wait` and the turn ends. The Host's checker then looks on the SDK's backoff schedule, without the model and without tokens. Generic checkers live in the Agent Host: `molis.action-query@1` calls a read-only query action (`params.tool` is the turn's action tool name, mapped back to the frozen exact reference) and matches `status.path` against `satisfied`, `failed`, `pending` — a mismatch or query error is unknown, not a result; `molis.file-present@1` watches a relative path in an authorized directory, treating older-than-registration, empty (`non_empty`) or missing-marker (`marker`) files as still waiting and a `failed_marker` as failure — presence proves only that the file exists. Conditions that need judgment ("tests pass", "result is reasonable") cannot be waited for this way: judgment needs a model and is a command; a query that declares `model:invoke` is refused too.

  Waiting for the person's own setup uses `molis.connector-setup@1` with only `{ authorization_id }` from this session's `connectors.setup.prepare`. The Host checks the original session, person, project and the assistant's current query permission when registering and around every read; after a restart only this narrow read is restored. The check proves only the request and connection state; after it is satisfied the task still calls the real business capability. Repairing an existing connection across entries uses `molis.connection-ready@1`, which reads connection facts only. A turn without a folder (the SDK runs it in its App workspace) uses the same durable SDK wait with only its App's registered read-only checkers; commands, envelopes, nodes and pending-question conditions are not open to it.
- **Structured output**: SDK `structured` enforces the schemas it explicitly supports; `decodeJsonOutput` handles format only and never replaces domain validation. An output schema guides the model; it never discards a completed operation or a paid result.
- **Short judgments.** Ask one question per choice and keep untrusted content in the material being judged. The questions and their options are the caller's request, outside the fence, so untrusted text never goes there; the material goes as given inside the untrusted-materials fence, read on demand when it is too long for the window (passed whole, never cut). The caller's `signal` and `beforeDispatch` reach the call, so a judgment can do nothing its caller could not; `onReceipt` hands the caller the run's receipt for its work record. The answer is one listed key per question (`answers`), never a probability held against a threshold: a yes/no or a level is a question whose options say so. An answer that does not fit comes back as `{ answers: null, kept, reply }` (`structure_invalid`, `truncated` or `cancelled`) for the caller to decide (a paid answer is not thrown away). A TypeSafe service the person connected stays the calling module's optional route, used only while it is connected: the service returns Choice/Score/Noul.

<a id="model-failures"></a>
### Model failures and recovery

- **Single calls.** The Agent Host classifies provider failures from the runtime code, status and `providerReason`. The inference adapter also handles a provider's explicit context overflow. A `PrologueInferenceError` keeps the runtime code in `sdk_code` for retries and recovery. For a provider failure its public code is `model_provider.<reason>`, with the category and wording from the model contract (`@molis-ai/molis-work-contracts/modules/model-providers`). A plugin receives `plugin.model_failed` with that code in `details.reason`. Propagate the original failure so the Host can resolve the words and retain the execution receipt and commit check.
- **Agent turns.** A turn the provider failed ends with `stop_category: "model-failed"` and `model_failure` on the run view: the same reason `modelFailureReason` gives a single call for the same runtime code and facts, so a turn and a single call read the same words and offer the same step. Other ends have their own `stop_category`, read from the runtime's code; `stop_reason` is an English diagnostic and never shown. A provider's explicit label wins over its status (an exhausted quota reported with 403 is `quota_exhausted`); a bare 403 is `permission_denied`, a refused key `key_rejected`.
- **Next step.** Each reason names its step once, in `MODEL_FAILURE_RECOVERIES` beside its words: the key, the account or the request fixed in the model settings (`open_model_settings`), waiting or reconnecting helps (`retry`), the request is too large (`adjust_materials`), or nothing to offer for a refused or cut-off answer. An exhausted quota never asks for a new key.
- **Recovery.** Use `inferenceServiceUnavailableReason(error)` for a busy or unavailable local execution service. Check `isDispatchRefusal(error)` for a Host refusal before dispatch. Explain that nothing was sent for that attempt. If a write may already have happened, check the owner's receipt before offering another attempt. Reuse an eligible retained answer when only saving failed. Keep diagnostic prose and stacks off the page. The Host resolves the message in the request language. Use a recorded `call_id` for diagnosis when available.

- **Cancellation**: `caller.signal` reaches the SDK (`run.cancel()`). A cancelled, revoked or stopped call writes **no business record at all**, failure accounting included. A call refused before its handler starts leaves only one content-free "not executed" diagnostic line (who, which action, result and error code). If the person must be able to retry at once, design for "the initiator has ended, so take over" instead of writing after a refusal.
- **Timeouts**: the numbers live in code; this table only says where.

  | Case | Where |
  | --- | --- |
  | Host text completion default | The `hostTextGeneration` options (`timeoutMs`, or `"until-cancelled"`) |
  | Runtime plugin `services.model` | the plugin's own `timeout_ms`; absent, `"until-cancelled"` |
  | Shelf automatic processing | Shelf's own AI ports (Home instance via `services.model`) |
  | Each model call in an Agent turn | No wall clock. A provider stream that sends nothing for `assistant.model_idle_minutes` (a setting the person can change; `MODEL_IDLE_SETTING` in `@molis-ai/molis-work-contracts/modules/model-providers`) is stopped by the Agent Host; the turn budget's `max_duration_ms` wins when set |
- **Recovery & subagent session-tree reconciliation**: Agent sessions use `agent.session.recovery` / `agent.session.recover`; long tasks rely on durable records and idempotency keys (`request_id`), so a retry neither calls the model again nor writes twice.
  - **Reviews after a restart**: the decision store is the only source of a decision. Inspect the original effect first. An operation with no saved decision shows as not approved and never runs; an approval that never dispatched is settled as not run and is not revived (a one-time approval asks again when a new turn proposes it); a dispatched operation with no receipt waits for reconciliation and is never resent; a finished one shows its original receipt. Continuing the work is a new turn whose proposals are judged by current permissions.
  - **Unknown external writes pause writes across the session tree (`C-08`).** If a subagent's external write has an unknown outcome (`reconcile-required`), read-only work can continue. A handoff can carry that original effect in `checkFirst`. The pause follows the successor until the original effects settle. Checking uses the original Host evidence and never asks the model to guess the result.
  - **Roleless subagents inherit assistant memory & preferences**: dispatching a subagent without naming a specific role runs it as a clone of the assistant that automatically inherits the person's memory, preferences, and facts while strictly staying within (never widening) the parent's granted capabilities.

## 9. Common mistakes (all happened)

| Mistake | Effect | Instead |
| --- | --- | --- |
| A model-waiting action not declared concurrent | One conversation blocks the whole project for minutes | `scheduling: "concurrent"` + commit against the snapshot after return |
| Writing a failure record after a refusal | Data changes after revocation | Write nothing on refusal; design retry separately |
| Reporting an unavailable execution service as a network problem | The person checks their network | `inferenceServiceUnavailableReason` |
| Reporting a pre-dispatch refusal (Character disabled, grant revoked, key changed) as network or model failure | Wrong advice; a fallback model is tried and refused again | The SDK reports `EFFECT_NOT_AUTHORIZED` and does not fall back; consumers use `isDispatchRefusal` and say it was not sent |
| MiniMax's OpenAI-compatible channel returns `<think>` as text | Reasoning mixed into the result | Use the anthropic-messages channel, or strip before parsing |

Mistakes that only Host and Agent Host code can make are listed in [Host and Agent Host mistakes](#host-and-agent-host-mistakes).

## 10. Testing and acceptance

Compare single-call failures with failed stream events. Hold the structured facts fixed and vary the diagnostic message, then keep the message and change the provider reason. Check which recovery is offered and count requests and writes. A translated sentence alone cannot establish that an operation is safe to repeat.

- Before-effect checks: test "revoke / stop / cancel while waiting for the model": nothing is written and work can resume.
- Concurrency: where needed, show that reads and writes in the same project still complete while a model is pending.
- Keep the evidence levels apart: source review, double, real SDK, real model, product walkthrough, user acceptance. Anything not done is written as "not verified".

The repository's own tests for these checks are listed in [Repository tests](#repository-tests).

## 11. General, Coding-specific and other cases

- General (every AI capability): sections 4–8.
- Coding-specific: sessions, turns, plans, delegation, parallel subagents, cross-turn summaries, commit message drafting (`coding.drafts.write`), collaboration and waits belong to Coding; do not copy them into single-call cases.
- Plugin Studio: a specialized Coding Agent (same Prologue Agent loop and workspace tools, Advanced Settings as soft guidance, an Isolated Test Sandbox). Its current state is in the Plugin Studio guide; there is no Studio-specific model path.
- Judgment functions (Jev/TypeSafe): the judgment rules module.

Coding's background follower watches runs per activation, cancels its waits when stopped and refuses late results; a stopped run or one needing reconciliation emits `run-updated`. Git emits `operation-updated` from new ReviewQueue results checked against Prologue Effects and dispatch receipts; restored history stays silent. Both make Git reread the current state; neither claims files changed, and a failed notification never retries the original execution.

Shelf automatic actions run `shelf.jobs.generate` → `ShelfAiPorts` → the Host's configured model → the same Home Prologue. Model choice is separate from the manual terminal engine. Shelf sends its preamble once. The page and full-length options share one editable instruction (`shelf.combine`). All four translation targets share another (`shelf.translate`). Saving or resetting one leaves the other unchanged. Translation follows the requested target language. Each button's instruction names the option to apply from the request's `option` and follows Shelf's own method for that recipe, the same text an Agent reads from the Skill catalog. Extraction has two instructions so quotations and JSON can omit the reply language. The person's shortcut travels as data. Materials are the shelf's own copies, in the version each had when the job started. Jobs keep the full receipt, the real reported models and unknown usage. The JSON extraction option requests an object with fields drawn from the material. Shelf writes the Host's checked `value` to the result file. On `json_invalid`, the result file holds the Host's original reply for the person to read or edit. Paid requests are never auto-repaired or rerun. `shelf.jobs.extract` extracts locally and needs no model permission. `shelf.jobs.generate` needs `model:invoke` and is `metered`. The cost of `shelf.jobs.extract` is `none`.

The assistant's Agent image path sets no count or total; it is bounded only by the Runtime's per-item limit, the Home's shared resource pool and the model, with `agent.image_over_runtime_size` or `agent.images_over_runtime_total` when the Runtime refuses. Direct inference images are bounded by what the Plugin Runtime's model service enforces. Images are never silently truncated; a model marked as not seeing images refuses the request.

Before changing an existing object the assistant reads its current content and fills the action's declared input. If saving reports that the content changed, it rereads and edits again, keeping the changes made in the meantime. The kernel and the assistant share `assertActionInput` before dispatch; type errors return `actions.input_invalid`.

---

# Part 2: AI behavior design and quality

Part 1 covers how an AI capability is wired and which boundaries code enforces. This part covers how to design the part handed to the AI well: what to give it, what to let it judge, and how to know it did well. The core principle, a product decision, is **context over control**. Code shown here explains verified mechanisms; being on main does not make it the best way to write something, and sections 13 and 15 point out counter-examples on main.

## 12. Design principle: context over control

### 12.1 Two layers, each with its own job

An AI capability in Molis has two layers: the AI's understanding and judgment, and deterministic engineering. Context over control means: **first give the AI enough goals, facts, capabilities and feedback, and let it choose methods and judge within its authority; write only real deterministic constraints as code.** Neither layer replaces the other: a permission guarded only by a prompt can be talked out of by a piece of material; a process hard-coded in code turns the AI into a rigid form.

| What | Owner | In Molis |
| --- | --- | --- |
| Understanding what the person wants, choosing a method, whether to ask, whether to delegate, whether anything is worth saying | AI judgment | The assistant's base instructions ask it to tell discussion, a request for a plan, a request to act, a correction and a request to stop apart; the task board usage says to do simple or tightly related work itself and hand out only truly independent, parallel or differently-skilled parts (`system:agent-host/taskboard`, on every turn that works on a task board) |
| How a kind of work is done, cues, quality bar | Skill (method) | Coding's methods |
| Goal, current object, work state, sources, latest input | Context (materials) | The assistant's per-turn sections (`roundMaterials`) |
| What it can do and what happened | Tools and receipts | The assistant's capability gateway: `find-capabilities`, `change-capability` and others |
| Identity, permission, version consistency, idempotency, cancellation, budget, recovery | Deterministic engineering | The action service, `beforeEffect`, the review queue, `AgentRunBudget`, `request_id` (sections 6–8) |

### 12.2 Seven questions before you start

| Question | Where the answer goes |
| --- | --- |
| What should the AI achieve, and why | The purpose in the role prompt or registered instruction; this time's task is in the person's input |
| What is the current object and work state | Materials, reread from the owner every turn; the page's claim is only a pointer |
| Which facts are reliable, stale or unknown | Materials state source, version, truncation, unsaved state |
| Which capabilities are available | The tool catalog, derived at run time from declarations, grants and connection state |
| What has the person already decided | History, corrections, rejections and undo records |
| What counts as a valid result | Machine-read output: an output contract checked by code; delegated work: acceptance criteria |
| What feedback does it get on failure | Tool receipts and error text: what happened, what may already have taken effect, what can be done next |

If one question has no answer, fill that in before adding any rule.

### 12.3 Fixed steps or AI judgment: choose by uncertainty and risk

Write as fixed steps: format-fixed transforms; guarded writes (read snapshot → model → `beforeEffect` → merge/keep-both on local edits; exact version checks apply only to protected person decisions and `C-12` cloud sync, section 4); workflows the person defined (the Workflows plugin's steps); confirmations the product requires (write tools always go through the review queue).

Leave to AI judgment: exploration, creation, analysis, how to split multi-step work and whether to delegate, whether something is worth a reminder, whether to ask the person.

Decide by "how costly is a wrong step" and "can it be written down in advance", not by a preference for Agents or workflows. If one bounded call is enough, do not wrap it in an Agent loop (section 2). Add a framework, cache, memory layer, router or sub-agent only when a concrete task benefits and there is evidence; otherwise keep the simple path that already works.

### 12.4 What good looks like

1. **It reads like handing over work.** Purpose, grounds and limits are each said once, in plain language; importance is not expressed by "must", "absolutely", capitals or repetition.
2. **Every sentence earns its place.** It gives a fact or a reason; removing it makes behavior worse. A rule with no reason is either not thought through or belongs in code.
3. **Clean layers.** Stable rules in the role or registered instruction, methods in Skills, this time's facts in materials, state in tool receipts; each rule in one layer only.
4. **Real contracts.** Machine-read output has a schema checked by code; replies to people follow the task, without fixed headings, counts or status declarations.
5. **Tools that speak.** Names and descriptions let the model choose correctly; receipts say what happened and what is possible next.
6. **Boundaries in code.** A prompt may explain a boundary; remove the sentence and overreach, double submission and late writes are still refused by code.
7. **One path.** One Runtime, one action service, one registry; no second execution path, no second list, no Host branch per scenario.
8. **Evidence you can state.** Each change has a before/after record saying what it proved and what it did not (section 16).

This is a reference for writing and review, not a score sheet or a gate.

### 12.5 Intent decomposition, diagnose-first, and restrained objection

When the person sends a mixed request combining goals, constraints, options, and tentative suggestions, the assistant and coding agents apply four permanent communication disciplines:

1. **Internal 4-element intent decomposition**: silently separate (a) **goal / pain point**, (b) **hard constraints**, (c) **discretionary leeway** (permission to consider an option is *not* an obligation to use it, and never bypasses `UnifiedPermissionService`), and (d) **candidate means** (a mentioned tool or tweak is *not* a blind command when a better path serves the real goal).
2. **Diagnose-first before choosing means**: for debugging, optimization, or unclear trade-offs, run read-only inspection to ground the actual state before committing to an implementation or proposing changes.
3. **Restrained genuine sandwich objection (3–4 natural sentences)**: when the stated means conflicts with the person's goal or introduces real cost, reply in plain natural prose — *concrete alignment with the person's goal → direct statement of disagreement and observed cost → concrete alternatives leaving the decision to the person*. Never pad with fake praise or rigid three-part headers ("Pros / Cons / Recommendation"). On hard `C-01..C-12` safety floors, refuse cleanly without negotiating.
4. **Anti-contrarian guardrail**: once the person hears the trade-off and makes an explicit, safe decision, execute it cleanly and thoroughly — do not argue further or keep second-guessing.

## 13. Writing: system prompts, Skills, context, tools

### 13.1 System prompts: goals, grounds and limits

**Where things go.** Mixing these is where most problems start:

| Content | Place | Mechanism |
| --- | --- | --- |
| Product constraints true for every role | Prompt with `layer: "base"` | `AGENT_PROMPT_LAYERS` is base, role, project, task; `orderPromptsByLayer` orders them (`@molis-ai/molis-work-contracts/platform/plugin-agent`). Coding's `coding-base` is its own layer and a role's wording cannot quietly replace it. With a selected Character, the Host puts base and role first and marks project and task prompts `position: "after_character"`. The reply language is `position: "round_tail"`: it never enters the Character's instructions (see the next row) |
| A role's purpose and method | Role prompt (`layer` defaults to role) | `codingPrompts`, `ASSISTANT_PROMPTS`. Different purposes are different roles: the assistant's delegated sub-task is role `assistant-delegated` (base plus a layer saying "you are doing part of work delegated from elsewhere"), not a paragraph in the task message |
| How a tool is used and what its result means | Tool description and parameter descriptions | Present only in turns that offer the tool. The assistant's delegation and long-term content usage lives in the main work layer `assistant-work`: preferences, project background and experience are reference memory; durable project rules belong to project guidance in the project service (`projects.guidance.*`); reusable steps belong to Skills. How to call `delegate-work`, `remember` and so on is in their descriptions; delegated sub-tasks do not get the main work layer or memory tools; question card options, recommendations and optional fields are described in Prologue's `ask-user` parameters, and base says only when to ask. Tool results state what happened, never "say … in your reply" |
| A project's own conventions | The project layer, from the project's confirmed guidance | The Agent Host reads it for the turn's own project through its `projectGuidance` port (the Host's pinned `projects.guidance.read`) and renders it with `projectGuidancePrompt`; the external MCP context's `runtime_prompt_prefix` is the same renderer's text. No caller passes it, and a project with no confirmed entry has no project layer |
| Fixed requirements of a bounded call | A declared prompt with `kind: "instruction"` | Calls pass `{ prompt_id, data, materials? }`; `PromptRegister.prepare` is the only way they become model text: the prompt is the system prompt, the data the user message |
| What the person said this time | Task layer, the person's input | A package cannot declare a task-layer prompt; `inspectAgentDeclaration` in the Plugin SDK refuses it: speaking for the person is not a plugin's job |
| This turn's own words to the model: reply language, where the confirmed plan stands, why the side-panel browser is not this turn's, the manual rewind log, the note on pictures for a model not marked as seeing them | Tail of the turn's dynamic system part | `PrologueStartInput.round_tail` plus `roundCharacter` in the Agent Host send them as `start.messages` entries `{ role: "system", zone: "dynamic" }`, reply language last; the Character's instructions hold nothing that changes from turn to turn, so the cached static part is byte for byte the same |
| The task board as the turn started on it | The turn's opening materials, fenced; never the system part, since task titles are data | `roundFocus` in the Agent Host reads it once for a main turn on a board and stages it right after the plan snapshot, the way `roundMaterials` stages that: the note `system:agent-host/board.focus`, then the board as untrusted JSON fenced under its own digest. Unfinished tasks in board order with where each stands, who holds it relative to this conversation and which one this turn holds (`focus`); done and skipped tasks fold into one count, and the note points to `board-read` (`board.focus.read`) only in a turn that holds it; a session of another tool that the person follows there is held by `external`, and the note says it is not this turn's (`board.focus.followed`); versions, generations, times and run, session, command or checkpoint ids are left out, so the same board is the same bytes. It is not read again during the turn, and a role retry mounts the same one; later changes reach the model as messages and tool results |
| Changing facts (time, scope, page, object, directory) | Per-turn materials | The assistant's `roundMaterials` ("Changing facts travel here, not in the role"). Materials state facts only (state, name, version, reason, location), not usage or prohibitions: "changes the person undid" lists what was undone, while "don't redo unless asked again" lives in base |
| Documents, history, search results, tool output | Data | Entering the context grants no instruction authority; before leaving the machine `screenModelMaterial` removes key-like text and reports instruction-like text while keeping it as data |

**What to write.** The role's purpose, what a good result is, the important grounds for judgment, capabilities and real limits, how to work with the person. Good sentences give grounds, not orders: the assistant's "ask only when the answer would change the result or the authority" lets the model weigh it, which is more accurate than "never ask" or "always confirm first". Coding's writer prompt explains that a tool returning wrote/edited with a checkpoint receipt means the Host approved and the change is on disk, so the model says "changed" instead of "waiting for approval".

**Output contracts.** Coding declares its planner's result schema. Agent Host exposes the latest `submit-result` arguments only if that call succeeds. Coding validates step dependencies and estimates before displaying or adopting the proposal. Adoption reports the specific error for an invalid step. A planner's reply stays in the conversation as written. Single model calls request `structured` (Host callers) or `output: { schema }` (plugins). The owner validates meaning and keeps the entire original `text` when the Host returns `json_invalid` (section 8). Schedule binds its own `schedule.round.report` action to the reader's turn. The reader submits `{ important, why? }`, and Schedule saves the full reply. A turn without a report stays unflagged.

**Examples.** A few representative, varied examples, saying which parts may vary; examples teach quality, they are not the only answer.

**Length and tone.** Length follows the necessary information; no word count, and shorter is not automatically better. Do not ask the model to show its reasoning; let it explain its work with checkable conclusions, grounds, artifacts and results (`coding-base` ends by saying the person sees conclusions and needed evidence, not internal reasoning).

**Reply language is not written into prompts.** Which language a turn replies in is given to the model in one place by the Host (`AgentStartAuthority.reply_language`, see "Reply language" in section 14); the assistant, Coding and other Agents all take it from that field. Role prompts, Skills, methods and plugins never say "reply in Chinese" and never branch on language. If the person explicitly asks for another language in the turn, follow the person.

**A "don't" with a reason is good.** `coding-base`'s "read files with read and search, not cat, sed -n, grep or wc: every command needs the person's review, read tools do not" has a reason that matches a real mechanism, and the model generalizes from it. The test is whether there is a reason, not whether the word "don't" appears.

**A rewrite sketch.** Project onboarding's proposal instruction (`ONBOARDING_PROPOSAL`) once had this shape, abridged:

```text
Title of 10–25 characters … body of 600–1500 characters … at most 3 next steps … no shopping, lending or account-opening advice from
promotions, don't repeat card tails, transaction numbers, emails or redemption codes in the summary … don't claim "only" …
```

Problems: the numbers have no reason and code does not check them (onboarding just writes the result into a Pages document); several prohibitions grew from a few sample materials and miss the next batch; the model reads "what not to do" and never "who reads this and for what". Rewritten around purpose and grounds, roughly:

```text
This proposal is the first thing the person reads when taking over a project: afterwards they should know what this is, where it
stands and what they need to decide next. State work-related facts with their original [S1] citations; promotions, community news and
system notices are background, one sentence at most. Identifiers such as account tails, transaction numbers, emails and codes can be
found in the sources and need not be repeated. Write next steps as suggestions, as many as the material supports; if evidence is thin,
write them as open questions and do not set priorities for the person.
```

This is a sketch, not evaluated, and must not replace the current text as is. Changing it belongs to onboarding's owner, with a before/after comparison per section 16.

**After changing a prompt.** The person's edit in settings takes effect on the next call or turn. A registered prompt's default text and its declared fields follow the contract in `@molis-ai/molis-work-contracts/platform/model-prompts`; when the person has edited a prompt whose default later changed, the registry reports `default_updated`. Run the small real-model evaluation in section 16 for meaning changes.

**After changing the tools a role gets.** Check the `host_tools` the role and its child roles really get in a turn and record what was added or removed; the frozen record keeps each turn's tool set, so two turns can be compared tool by tool.

### 13.2 Skills: reusable methods and material

Several things in Molis are called Skills (methods). Know which one you are writing:

| Kind | Read by | How it reaches the model | Where |
| --- | --- | --- | --- |
| Repository development Skill | Developers and development Agents | Loaded on demand by description | `skills/` (for example this repo's `skills/molis-prologue-ai/SKILL.md`) |
| Catalog Skill, Coding side | A Coding turn | The person picks it for the turn ("choose method"); at turn start the Host checks the turn's `SkillSelection` and inlines the Skill's text as it is then (`inlineMethods`) | The shared Skill catalog: Manifest `methods` and `agent.skills` (Coding's own among them) and declaration-only plugins (content packages) |
| Catalog Skill, assistant side | A personal assistant turn | Skills set to "auto" are listed by name and description; when suitable the model reads the text with `skills.body.read`; the one the person names travels with the turn (the "available role material and methods" section of the turn materials) | Same catalog; how to write and install: [PLUGIN-DEVELOPMENT.md](PLUGIN-DEVELOPMENT.md#skills-for-agents-methods) |
| Role Skills | Every turn of a role that carries them | A role (`AgentRoleDeclaration.skills`) or a Character (`CharacterRoleContent.skills`) names the catalog Skills it works with. The Host writes them into `ActionSkillRound.assembled`, lists them in a "Role skills" material with the internal instruction `system:agent-host/role-skills`, and the turn reads one with `skills.body.read` when its task needs it, within the same `auto_chars` budget. `applies_to` and the default state do not limit them; a Skill the person turned off, or a turn run without automatic Skills, does | The platform's own methods are registered by their owner and listed by the catalog as the Host's content (the Assistant's `assistantMethod()` ones and Shelf's); a plugin's are its Manifest `methods` |
| Skills an instruction follows | One direct model call | An instruction declares `PromptDeclaration.skills`; `preparePrompt` reads each body from a platform module's own methods, the system content packages or the instruction's own plugin's methods, and `PromptRegister.prepare()` sends it after the instructions, before the reply-language line. The person's Skill settings do not apply: the call names its method, so it may name only its own plugin's or the platform's; another plugin's Skill is read through the catalog. A Skill that is not there, or not the caller's to follow, refuses the call | Shelf, Todo organizing, the Pages writing helper, Coding commit drafts, Skill drafting |
| Proactive assistant scene Skills | — | **Requirement, not implemented** | — |

**Layered loading.** A Skill reaches the model in three layers: metadata always present, for choosing; the body only when chosen or read; resources (references, scripts, assets) only the one the body points to. The body is written as steps that point to material instead of copying it.

- Assistant side: all three layers. Every turn lists the names, descriptions and `when_to_use` of all "auto" Skills, with turn-level short handles `s1..sN` that the Host/gateway boundary maps back to the turn's `SkillSelection`. Bodies are read with `skills.body.read` when used; attached files (`references/` and so on) by path with `skills.resource.read`.
- Coding freezes the person's selections at turn start. A body travels inline when it fits, or through the turn's instruction reader. Attachments stay with their owner until read. [Agent Host](../horizontal/agent-host.md#skills-in-a-round) explains how each page rechecks the grant. The auto-Skill catalog goes through the registered instruction `coding.auto-skill-catalog` and the generic `AgentTextMaterial.instruction_prompt_id`: `AgentHost.start()` takes the instruction the calling installation declares (any other id is refused with `prompts.not_found`), in the person's version when they edited it, sends it with the catalog text, and records one use on actual dispatch. If a numbered part would exceed the title or ID limit or conflict with a selected source, the original title, ID and full text stay together for `read-round-text`. Only a read that delivers the instruction counts.
- Repository Skills: frontmatter has only `name` and `description`. For the resource-layer shape see `skills/molis-plugin-dev/`: a short `SKILL.md` pointing to chapter files.
- A `---` header is cut only from a Skill that came in a package's `SKILL.md`. A Skill the person wrote (the packages under `SKILL_AUTHORED_PLUGIN_UUIDS`) is their text, so an opening that looks like a header stays in the catalog, the form, the install preview and what the model reads. A header value that opens like another kind of YAML (`[`, `{`, `>`, `|`, `&`, `*`) is refused with what it was taken for; quoting keeps the words.
- Fields that help choosing: `description` (when to use, required), `when_to_use`, `when_not_to_use`, `applies_to` (assistant, a plugin's declared scene such as Coding, or all). The model decides from name, description and `when_to_use`, so put "when to use" in the description and put confusable cases in `when_not_to_use`.

**How to write.** The summary says in one sentence what it suits and what it produces: the Agent decides from it, and it is the only part always in context. The body covers, in order: when it applies, the method, cues, needed material, how to use tools, what good looks like. `coding-review-change` is a good shape: confirm the scope and completion condition, read the implementation, its callers and tests, report only grounded problems, and when nothing is found say what was covered and what was not verified, without inventing problems.

**Required process apart from adjustable method.** Make something mandatory only for a real reason, and state the reason, as `coding-git-delivery` does: commit, push or merge only when the turn's task explicitly authorized it, because choosing the method does not imply authorization (and tool review backs this up). Everything else is method and cues the Agent adapts.

**Freezing and boundaries.** A change to a Skill reaches the next turn; a running turn keeps the Skill text it froze (`AgentRunView.frozen.skills`); Skills keep only their latest version. Prologue registrations are keyed by the Skill's content, so two installs' Skills with one id, or a Skill whose text changed, are never merged. The `tools` a Skill lists never widen authority: registration uses "tools the Skill names ∩ tools the role has", and the SDK's `prepareSkillIntent` bounds it by the parent role. Capability registration, execution permission and data validation stay with the platform and the original owner. Scripts in a Skill's `scripts/` are not executed.

**Role prompt or Skill.** A role prompt says who the role is, what it is responsible for, how it works and its hard rules (safety, what it must not do, how it confirms, the structure of its output). A method, convention or recipe the role needs only for some tasks is a Skill the role carries; when a button needs the same method once, its instruction follows that Skill instead of copying it. A hard rule never moves into a Skill: a Skill is read only when the model chooses to.

**Don't.** Pick a method for the Agent by keyword; add a Host branch, a hidden prompt and a private tool pipeline for one scene; stuff every method's full text into every turn. Put scene knowledge into maintainable, composable Skills and material, and reuse the existing override and effect mechanisms instead of inventing loaders or priority systems.

### 13.3 Context: enough, relevant, traceable, recoverable

**Composition.** Goal, latest input, work state, related objects, available capabilities, and the source of each. The reference is the assistant's `roundMaterials`: each turn assembles, cold to hot and only when non-empty, "this turn" (minute-level time, time zone, scope, originating page, in a fixed position), "unfinished service setup in this session", "the person's handling of suggestions", "changes the person undid", "background jobs", "changes still running when the last turn stopped", "objects of this work", "available capability catalog", "available methods", "current object (from its owner)" and "current page (at send time)". Each heading says what the section is.

**Separate facts, inferences, the person's requests and outside material.** State lives in the material: "the object has unsaved changes: the selection comes from a draft, not the saved version", "(truncated)". Memory extraction states whether a memory rests on something the person said (`explicit`) or an inference (`inferred`) (`MEMORY_EXTRACT`). A page's object is only a pointer; the background is reread from the owner.

**Fetch on demand, do not preload.** The action catalog lists names and effects; `find-capabilities` returns matches with their input schemas. For more results, call again with the same query and the previous page's `next_cursor` as `cursor` until it is `null`; `page_size` sets the page size. If several providers match and the call names none, the kernel returns `actions.provider_ambiguous` with every visible candidate (id, name, summary); the model chooses from context. The Skill catalog lists summaries; bodies are read when needed.

**Choose materials by relevance, freshness, permission and the actual budget.** Explain omissions. For example, the assistant reports how many memories it left out and why. Lingguang’s `conversationPrompt` includes each selected spark in full, the conversation history excluding stubs, and the new message. The selected model and its provider determine what they accept.

**Summaries, trimming, memory and handover keep what correctness depends on.** Prologue protects the person's instructions and steers, explicitly preserved records and a recent tail cut at complete tool turns. It keeps non-rereadable receipts intact during micro-compaction. For a full compaction the model merges the previous snapshot and new evidence. Its answer replaces the previous snapshot atomically as nonce-delimited, untrusted `cross-session` data. The original ledger stays intact. Delegation's `brief` field says the sub-task does not see this conversation, and attaches only the material it needs. A supplement mid-turn goes through the input receipt `agent.inputs.send` (`@molis-ai/molis-work-contracts/services/agent-inputs`): read at the next boundary, interrupting the current reply, or held for the next turn, and the receipt says which. A supplement action does not trust a self-declared person; a protected send binds the current install, action and input key. With attached material or a selection, the Host passes `source: host` and a separate `original`; the SDK sends only the outer text to the model and keeps the raw original for source checks. All of this reuses Prologue and existing receipts.

**What to add when material is missing:**

| Symptom | Add | Existing place |
| --- | --- | --- |
| "This" or "that paragraph" points at the wrong thing | Current object and selection, with version | "current page (at send time)", "current object (from its owner)" |
| Resubmits a change already made | Effects that happened and changes with unconfirmed results | "changes still running when the last turn stopped" |
| Re-adds what the person undid | Undo records | "changes the person undid" |
| Invents capabilities or parameters | The action catalog and on-demand lookup, not "don't invent" | "available capability catalog" and `find-capabilities` |
| Wrong dates or weekdays | Current time and time zone | "this turn" |
| Cannot say what it remembers | Memories included and not included, and why | Memory recall and "memories not included" |
| Sub-task goes off course | Task brief, acceptance, itemized requirements, needed material | `delegate-work`'s `brief`, `acceptance`, `requirements`, `materials` |

### 13.4 Tools and runtime: understandable, reliable action

**Descriptions state purpose, target, input/output, effect and common failures.** See the capability gateway: `change-capability` tells the model the person reviews the exact capability and input before it runs, so it need not ask for consent separately; the parameter description says `input` must be an object, not a JSON string.

**Symbol lookup.** The turn extension adds the paging rule only to roles with the workspace symbol tool. Match a result by `items`, `next_cursor` and `remaining`. The title is for reading. A missing server, unavailable file and empty result are different outcomes. Only the reply reaching the next request counts as used. Keep absolute paths and the language server’s own diagnostics out of the explanation.

**Delegation receipts.** `delegate-work.character` is a catalog ID. Resolve it in the current project and check availability again. A display title cannot choose a different role. The Host keeps the original business refusal code and uses the declared reason to resolve the internal English explanation for that call. A withdrawn task stays withdrawn even if the parent tries to follow up. A stopped change or undo is identified in the next turn by the original provider and capability. Its translated title stays in the work view.

Only a delegated work with requirements gets `report-delivery`. The private `AgentDelivery.report` port returns the acceptance owner's standing and the number of checks actually recorded. The gateway adds the registered receipt, including the number of submitted checks skipped for unchanged requirements. The public tool still returns `delivery` with the version, counts, item states and `note`. The person’s decision remains separate.

**Receipts state the real state so the AI can decide the next step.** When a write was sent but has not finished, the gateway returns `actions.outcome_unknown` and says it may already have taken effect, must not be resubmitted, and should be read back with `read-capability`. `suggest-action`'s receipt says nothing has run. Delegation follow-ups say to stop the sub-task and tell the person the real situation when acceptance still cannot be met (`DELEGATION_LIMITS`). "Success" must not just mean "request received".

**Many tools are deferred: listed by name, still callable.** Above the person's `eagerToolSchemas` budget (128 by default, the most tools an OpenAI-style request takes; the Host passes it as `deferToolSchemasBeyond`), the SDK lists the extra tools by name only. The model can call a listed name directly; `find-tools` fetches a schema, and tools fetched once are declared normally afterwards. With deferral active, `find-tools` is present whatever the role's list says, so a role need not name it. Do not teach the model in prompts how to call deferred tools.

**Put types in parameters instead of correcting wording.** A generic entry registered as "accepts anything" gets `{"item": …}` and string booleans. Put the real shape into the declaration rather than adding "must be an array". For the gateway's `read-capability`, `change-capability`, `change-reversible` and `suggest-action`, every capability found by `find-capabilities` in this turn gets its own branch on `input` from the next request on, titled by the capability id and holding the catalog's `input_schema`; the generic schema stays as one branch (through Prologue's session parameter branches). Tool count and names do not change, so the deferral threshold is unaffected; calls are still checked against the registration, unfound capabilities remain callable, and branch count/size are bounded by the SDK. The cost is that the tool declarations change after a find, so the prompt cache breaks there. With shapes declared, the gateway does not rewrite wrong shapes for the model: the capability receives the `input` the model wrote, and a wrong one is refused against the capability's contract before review, with the contract and the offending value returned so the model fixes it.

**Fewer synonymous tools and guessed parameters.** The assistant has one set of gateway tools (find, read, change, change reversibly, suggest); exact capability identity comes from `find-capabilities`, never assembled by the model.

**Availability comes from current facts.** The action catalog is read from `discover()` every turn (`actionTools`), never from a list written at development time. Capabilities unavailable right now stay in the catalog with the provider's reason (`agentActions`), so the turn can tell the person what is missing and where to fix it; they are not offered as tools, and the action service refuses them anyway.

**Engineering boundaries run regardless; prompts only explain:**

| Boundary | Enforced by | What a prompt may say |
| --- | --- | --- |
| Permission and execution level | Role `execution`, action authority, the review queue (section 6), `UnifiedPermissionService` | "Every write is applied only after the person approves it" (`coding-writer`) |
| Changing an existing object | The action service validates the capability's declared input | "Read the current content before changing it" (assistant) |
| Idempotency | `request_id`, the input key pattern `AGENT_INPUT_KEY_PATTERN`, delegation idempotency keys | Nothing needed |
| Cancellation, revocation, stop | `caller.signal`, `beforeEffect`, no writes after refusal (section 8) | Nothing needed |
| Budget | `AgentRunBudget`, delegation and follow-up bounds | "Follow-ups are limited" |
| "What the person said" in memory | The write gate compares against the original words the Host saved, not a quote from the model | `remember`'s parameter description explains verbatim quoting (only in turns that offer it) |

Delete the right column's sentence and the left column still refuses; the right column only saves the model detours.

**Unavailable means a reason and a path.** An action's `availability` carries `code` and `reason` (for example `actions.connection_required`). The assistant's catalog lists "capabilities not available now" after the available ones, grouped by provider and reason, with the reason exactly as the provider gave it; `find-capabilities` also finds them, after the available ones, with the reason and without call details. Reasons are written for people: say what is missing and where to fix it (for example "the Gmail connection was disconnected; reauthorize it in service connections"); the model can only repeat the place the reason names. Do not hide unwired capabilities behind a generic limitation, and do not swallow errors for the AI to guess.

### 13.5 Writing a Skill from a real process

The settings editor sends `fields.body` as text when writing a new method or editing its body. For an unchanged personal method, `skills.trials.run` and `skills.authored.revise` accept `{ skill_id, sha256 }` in that field. The Host reads the exact saved UTF-8 body in the selected scope, checks the digest and checks the installation again at dispatch. Reopen a stale form before trying the saved text again. The settings request limit (256 KiB) still applies to inline input, including an unsaved body. The package limit governs saving. Neither limit controls the model's context window.

Replays use the registered assistant duty or the scene author's Manifest summary. A scene without a summary contributes no role description. The installed method supplies its model name and body. The editing side uses the person's own fields. Each side travels as fenced data to the registered trial prompt, with no additional tools or permissions.

In the product the person does this in "Settings › AI kits": for a new Skill, one sentence has the text model draft the form (`skills.authored.draft`), or the person writes it. The person edits on the left (or asks the assistant to revise it in one sentence, `skills.authored.revise`, which only hands the changed fields back to the form) and replays and compares against known answers on the right. Drafts, revisions and individual replay outputs flag a cut answer with `truncated`. A replay also reports `judge_truncated` for the judge and `truncated` for the replay as a whole. A draft, a revision and a replay's results come back whole: nothing is cut to the form's limits, which saving checks; an answer that is not the form's fields as JSON is kept as it came, marked `json_invalid` (a draft opens it as the body of an empty form, a revision leaves the form unchanged and shows it); a replay whose judge call fails still shows its results as `unknown`, and an entry whose own call fails or times out is marked `failed` (with its error code) while the others keep their results. Only a cancel or a withdrawn model connection (C-09) returns nothing. "Save" makes it the person's Skill as it now reads and takes effect at once (only the latest version is kept; there is no draft, version list or adopt step, and leaving the form drops unsaved changes). A newly saved Skill is on at once, and the person can turn it off at any time. A general Skill can be copied as "my own", replacing its `~~` placeholders, and saving the copy turns the original off. The assistant has no write action on Skills: saving, known answers, replays and revising are the person's alone.

Plugin and content-package authors write Skills by hand with the steps below; the Skill lands in the shared catalog of 13.2 (Manifest `methods`, or a declaration-only content package, see [PLUGIN-DEVELOPMENT.md](PLUGIN-DEVELOPMENT.md#skills-for-agents-methods)), never in a new catalog. Skill editing in the product follows the same five steps with the page doing them for the person.

1. **Start from a real process that just happened.** The person's steps, corrections and refusals are the spec; without one, ask the person to walk through a concrete case once. Do not write a generic process from imagination.
2. **Sort every step into three kinds.** Fixed (order, sources, output format, rules) goes into the body; variable (dates, names, amounts, files, objects) becomes input taken from context or the person, never hard-coded; judgment points (where the person hesitated, corrected or decided) become points where the Skill stops and asks.
3. **How a judgment point stops.** Steps that send, spend, publish or delete are covered by the platform: write actions go through the review queue, `suggest-action` lets the person confirm with a card. The body says only what the person decides here and what they are shown; it does not invent its own confirmation flow or ask at every step.
4. **Replay against known answers.** Take one or two real cases the person did by hand, run them in an isolated Home per 16.3 and compare. If they differ, fix the body or material first. The product's replay (`skills.trials.run`) has a text model read the method and material and write a result, with no tools; observations record the source `trial` (excluded from default reports, effect metrics and usage counts). The Skill as it is now in use and the text being edited each run once, then the model compares each against the known answer. A replay saves nothing; the person decides from the result whether to change and save.
5. **Installed, not turned on.** An installed Skill is off by default (a Skill the person saves in settings is the exception: it is on once saved, as above; editing an existing Skill keeps its setting). The person chooses "auto" (the assistant picks it by description and reads the body when used) or "manual only" (only in turns where the person names it) in "Settings › AI kits". Nothing is auto-selected or auto-scheduled; `tools` only describe it, and a turn takes "Skill's ∩ role's" (13.2). Evaluate per 16.6.

**Don't.** Write this time's concrete values (a client name, a date) into the body; add "please confirm" at every judgment point; add a Host pipeline just for this Skill.

### 13.6 Prompt governance and prompt layout

Every text sent to a model is registered; there are no loose hard-coded prompts or side paths. What the code does today:

| Kind | Scope | Registration | Boundary |
| --- | --- | --- | --- |
| `editable` | Prompts in a plugin's Manifest `prompts`, the Host's `PLATFORM_PROMPTS` (`system:*`); Skills stay with `AgentDefinitions` | `PromptRegister`, `class: "editable"` | Stopping or uninstalling a plugin keeps the person's edits; edits sync only through the personal `home-store`, never into a shared team partition. An edit the copy may not carry (it holds what reads as a local path, a key or a password, or is over 384 KB) is kept and used here as written and is never sent; the prompt settings say so and why (`PromptView.sync_blocked`, one check in the prompt service) |
| `internal` | How the system runs, and safety gates: the task board usage `system:agent-host/taskboard`, the desktop action risk gate, the Plugin Studio standards | `class: "internal"`, by the registered declaration or the calling installation's | Not shown in settings, not counted on a role and not exported. Saving, restoring, importing and the personal sync replica refuse it with `prompts.internal`; reads for a call ignore tampered rows |
| Platform-fixed text | Reply language, untrusted-materials notice, project guidance wrapper and `UNMARKED_IMAGES` | Registered as `internal`. Only the wrapper belongs to the platform. Project instructions stay in their owner's setting. | The Host attributes each clause to the dispatch that used it. |
| The person's own content | Characters (the Characters module; their instructions are `user-owned` prompts kept by the prompt service), project guidance, the person's judgment rules, the person's own Skill packages, generated plugins' prompts | Each owner manages it; save takes effect; who may change it is set through `UnifiedPermissionService` | Built-in plugin `methods`/`roles` are filtered by the calling partition's enabled plugins, so nothing leaks across partitions |

**Layout, anti-form-filling, KV-Cache boundary & compaction vs long-term memory.**
- **Anti-form-filling**: prefer concise, natural expression; keep required fields in schemas and tool inputs to what execution, judgment or the screen genuinely needs. Attach objective Host facts in code, and keep optional or weakly grounded display slots omittable instead of forcing the model to pad them out for presentation.
- **KV-Cache static/dynamic boundary & tail incremental reminders**: order prompt content from coldest to hottest and append only. Keep the stable system instructions, stable tool schemas, and the frozen resident memory catalog inside `Static system`; place `reply_language` at the tail of `Dynamic system` (never in the static prefix); and deliver mid-run corrective nudges or status facts as **tail incremental fact messages** at the end of the conversation instead of mutating `system` and busting multi-turn prefix caches. Never put UUIDs, millisecond timestamps, or volatile per-turn recall into the static prefix. Model-facing tool names, effect labels and descriptions stay in one stable language; only user-visible copy is localized. The SDK owns cache breakpoints and the two-zone system prompt; Work owns what goes into each zone.
- **The platform's execution reminders.** A few notes the Host itself appends at the conversation's tail while a turn works in a directory, each from facts it recorded (the runtime's `turn-changes`: path, length, SHA-256, checkpoint), never from reading a file's or the task's words, and never by an extra model call. Each goes through the turn's own supplement channel (`steerNotice`, source `app`, so the model reads it as the app's note and compaction keeps it as such, not as the person's words), its wording a registered English `internal` prompt (`system:agent-host/reminder.*`) that opens with "Platform notice, not from the person." It is checked against the turn before every read, record write and note; once the turn is stopping nothing more is computed or written, and at its end the notes it never got an answer to are taken back from the turn or the session's queue; one the runtime puts back in the queue anyway (a call cut off by a stop, or a turn closed after the Home stopped under it) is taken out wherever the queue is listed or carried into a new turn, known by the Host's record of the input, never by its wording. The run view shows one as `notice: "execution-reminder"` with its `reminder` facts; pages word it later and leave it out until then. The person switches each one in the one Home setting `agent.execution_reminders` (`@molis-ai/molis-work-contracts/services/agent-execution-reminders`), read once when a turn starts and kept as `frozen.execution_reminders`. Scope: a written path belongs to its module, the nearest directory holding a package manifest (`package.json`, `Cargo.toml`, `pyproject.toml`, `go.mod`, listed by the Host); the step is the board cell the turn holds (its current handling, begun from the writes the board recorded for it) or else the turn itself, and a turn that writes in a module outside the step's so far is told once, each new module then joining the step (`system:agent-host/reminder.scope`). Structure: a manifest the turn wrote is read through the Host's rewind preview, from before the turn's first write of it to what its last write left, and parsed only by its own format; no other file's words are read. One that did not exist before is a new package or module; a `package.json`, parsed as JSON, says which dependency names it gained or lost, and which of those added point inside the workspace or at a local folder by their own version (`workspace:`, `file:`, `link:`); one reminder per turn (`system:agent-host/reminder.macro`). The dependencies of the other kinds of manifest are not parsed, and their other edits are not reported. The runtime previews both texts whole only while their JSON stays within the Host's model-material buffer (`RUN_MATERIAL_BYTES.item`, a protective whole-buffer bound): over it the preview is refused, never cut, the manifest counts only by whether it existed before, and a `package.json` over it, or not valid JSON, says nothing of its dependencies. Whether it is the second mechanism of its kind, glue for a special case or a change across several flows is not the Host's to judge: the reminder asks the model to check those itself. Living document: a file that only grew by appending (its earlier bytes, read back through the Host, hash to what they were) on `appends` turns in a row (a turn that writes it several times counts once, by what it left) and is at least `min_bytes` long is pointed out once, the count kept per path in the session's index (`living_documents`). No progress: the runtime's own repeat note (`config.agent.repeatNotice`) is the only one the model gets; `repeat_notice` is that runtime setting, applied when the Home next starts its runtime, and the run view keeps each as `notice: "repeat"` with `repeat: { kind, count }`. None of this reaches the system part or moves `prefixHash`.
- **What the Host tells the model stays with the model.** An input the Host gives a turn (source `app`: a refusal the model has to hear of, a letter from another conversation, a priority, a plan change, a reminder, an instruction with its fenced materials) is never in a run's record by its wording. `steerNotice` takes the note's facts with it (`NoteFacts`, so a new sender has to name them), kept with the Host's record of the input. `projectHostInput` is the one projection every record goes through: the live stream, the read after a restart, a subtask's conversation and the waiting queue (`queuedInput`); the copy synced to another device (`savedAgentHistoryView`) follows the same rule from the event alone. It leaves the person's own words (`original`), the words a page wrote for the person (`relayed`, stamped by the Host on the one call when a plugin carries the work), or an empty turn whose `notice` says which note it was: `review-declined` (its step carries `ended_by: "person-declined"` and says so, so pages leave the note out), `session-message`, `session-priority` and `plan-updated` (worded by every page through `agentHostNoticeText`). An input nothing was kept for is `host-note` and pages leave it out, so a leak needs someone to declare the words. That includes a supplement a plugin sends its own turn without the page's `original_input`: send what the person typed with it, or keep what you show in your own record. The decision is made on the Host's record, joined by the input's key and exact text, never by reading the wording (decision 90). What the person typed is theirs and shown as typed, even in the very words of a note.
- **Working snapshot.** The SDK protects live anchors. The registered English `system:agent-host/compaction` prompt asks for a concise replacement in natural language. Latest corrections supersede stale plans. Separate the goal and hard limits from conversational latitude and the present method. Keep verified facts and external outcomes, decisions and reasons, dead ends and causes, precise pointers, unresolved risks and approvals, and the next step. Group concurrent work by active board item. Each Manifest selects its own emphasis through `compaction.prompt_id`. All parts use `reply_language: "none"`.
- **Dispatch and recovery.** `createPrologueCompactor` delegates to Prologue's `createSameModelCompactor` behind the turn's `dispatchSide` guard. Resolve the effective model at each compaction, including applied switches. Prologue first tries the same prefix with tool use disabled and the parent request's output limit. A cold call in an ephemeral session gets the same limit via `SameModelCompactorInput.maxOutputTokens`. On either path a model stop at the limit (`max-tokens`) rejects the snapshot with `MODEL_OUTPUT_TRUNCATED` after usage accounting. The SDK retains the previous history and the turn continues while it fits. A truncated snapshot on the same-prefix path does not trigger a second, cold call. Prologue owns record boundaries, cancellation and budget checks.
- **Long-term memory.** The optional Node adapter `beforeCompaction` selector is for durable cross-task facts. Prologue calls it before full compaction only in eligible persistent runs with memory write permission, a consumer and a scene. Failure or timeout leaves compaction available. Installing a selector grants no permission. The Host supplies no default writer.

## 14. Reference implementation index

Symbols were checked against the current code. Evidence levels: **source** (current code read), **deterministic** (repo tests with a model double), **real SDK** (real Prologue with a local double model server), **real model** (the person's configured model, with a record). Each real-model record supports only the tasks it covers. Other rows establish call paths and boundaries. The repository tests behind each row are listed in [Repository tests](#repository-tests).

| Reference | Solves | Location and chain | Worth copying | Limits | Evidence |
| --- | --- | --- | --- | --- | --- |
| Lingguang conversation | Bounded dialogue: stable instruction plus materials | `LINGGUANG_CONVERSATION` → `conversationPrompt` and `conversation.message` → `services.model` → the Host's plugin model service → `hostTextGeneration` | Materials as JSON after the instruction, every spark and the whole history sent whole (`conversationPrompt`); `beforeEffect` then commit after the conversation as it is now: a reply that came back is kept even if the sparks or messages changed meanwhile (a paid answer is not thrown away) | No tools, one call; the real boundary is the absence of tools | Deterministic |
| Drafting into a destination | Structured fill of only grounded fields | The Host's draft service, instruction `CONTEXTUAL_DRAFT`, materials through `screenModelMaterial` | Each field checked against the target action's schema; a value it does not take is kept and named in `missing`; fallback keeps the original words | Text and date fields only | Deterministic |
| Coding roles and prompts | Role purpose, execution level, tools and layering | `codingAgentManifest`, `codingPrompts` → frozen by `AgentHost.start` | Product constraints in base; capability from execution level and tools, not wording | Executor roles can register outside waits (`board-wait` `external`, section 8) | Deterministic |
| Coding Skills | The person's chosen method, frozen and inlined | Shared catalog → `AgentHost.start` freezes the `SkillSelection` → `inlineMethods` | Name plus body; a reference that no longer resolves is refused, never swapped for another Skill; tools bounded by the role | Chosen by the person, not discovered by the model | Deterministic; real model |
| Assistant turn materials | Changing facts travel per turn and are marked as data | `roundMaterials`; the assistant's role text | Sections only when non-empty; facts only, the judgment drawn from them written once in the role; omissions stated; objects reread from owners; cold-to-hot order with a fixed `situation` position | — | Deterministic |
| Assistant capability gateway | One tool set covers every business action | `GATEWAY_TOOLS`; catalog text `capabilityDirectory` | Schemas on demand; receipts state the next step; writes go to review | Unavailable actions listed by provider and reason (`agentActions`), not offered as tools | Deterministic; real model |
| Deferred tool schemas | Many tools: names first, `find-tools` for details | SDK `deferToolSchemasBeyond`, set by the Host; Coding roles offer `find-tools` | Yes | Listed names stay callable; fetched schemas are declared afterwards | Double model; real model |
| Assistant Skills | Skills read on demand | "Available role material and methods" (`s1..sN` handles) → `skills.body.read`; plugin role material via `assistant.methods.read` | Names and descriptions always present, bodies on demand; `SkillRef` restored only at the Host/gateway boundary | Catalog, situation, dynamic materials and plugin roles are sent in that order; each plugin role is one complete resource | Deterministic; real model |
| Delegation | Hand independent parts to sub-tasks | Tools `delegate-work`, `check-delegated-work`, `follow-up-delegated-work`; sub-task side `report-delivery` (only with itemized requirements) | Brief, acceptance, itemized requirements (on the sub-task's own object, with status computed by the platform on return), only needed material; one level deep, bounded count and follow-ups; checkable receipts | Sub-tasks cannot see the parent session | Deterministic |
| Task board usage | How turns report, finish, delegate and wait | `system:agent-host/taskboard` (`internal`), added by the Agent Host to every turn bound to a plan, able to dispatch, or offered a tool marked `board` in the Agent Host's tool catalog | Written once; role prompts add only what is specific to them | A new board or delegation tool is marked in the tool catalog, not added to a second list | Source |
| Memory | The model proposes, the write gate decides | The assistant's memory tools; instruction `MEMORY_EXTRACT` | "What the person said" judged against saved original words | — | Deterministic |
| Context compaction | Long sessions keep their constraints | `createPrologueCompactor` and the registered Manifest emphasis | The SDK keeps protected instructions live, replaces the previous working snapshot and attributes side-call usage to the parent. Cancellation drops late output (C-09). | — | Real SDK with a loopback model |
| Continuation opening and dispatch | An old unknown opening is not resent; old records remain readable | The Agent Host reads the exact SessionIndex caller task and hands the reader to the SDK; sub-tasks build `continuation_task` from the original parent attempt; `beforeDispatch` returns a synchronous closure checked next to the Node transport | Never guess the caller from raw history, origin or the person's words | Ordinary restated text is not cleaned | Deterministic / real SDK |
| Input receipts | Supplements mid-turn | `agent.inputs.send` and `agent.inputs.withdraw` in `@molis-ai/molis-work-contracts/services/agent-inputs` | Three timings; same key and text counts once; the receipt says where it went; corrections point to the original with `about`; not-yet-delivered input can be withdrawn | — | Deterministic |
| Conversation goal | The model says it is done while tasks are open | The runtime asks the goal's verifier at each reply; the board answers first, then the plugin's own check | Facts decide, never a second model reading the reply | Only conversations given a goal; an ordinary turn ends with the model's reply | Deterministic |
| Material screening | Remove key-like text before it leaves; report instruction-like text | `screenModelMaterial` | Text stays data; the note goes into the receipt | Not the only defence | Deterministic |
| Untrusted-materials notice | The task and evidence remain separate when a person edits the governing instruction. | `PromptCall.materials` selects `fencedMaterials` and `MATERIALS_NOTICE`. The Runtime supplies the notice, a random boundary and a single JSON line. | A plain `data` string is sent verbatim and cannot claim the notice. | The Host transmits internal instructions only after registration. | Deterministic |
| Reply language | Which language a turn replies in, never guessed (N languages; `zh` / `en` / `ja` today) | `replyLanguage(locale)` gives the tag and the language's own name; `replyLanguageLine(name)` in the prompt service is the one sentence, in English. An Agent turn: only the Host sets `AgentStartAuthority.reply_language`, and the line goes last (`position: "round_tail"`), outside the cached prefix. A direct call: the register adds it to a prompt that declares `reply_language: "follow"` | Registered as an `internal` prompt (`REPLY_LANGUAGE` in `PLATFORM_PROMPTS`), not shown in settings. Prompts never hard-code a language or branch on `zh`/`en`; the person's explicit request in the turn wins. Recorded in the turn's `frozen.prompts` (`reply-language`) | Covers the assistant, Coding and every direct call; background and continuation turns use the Home's most recent language | Deterministic |
| Runtime plugin `services.model` | Host-run plugins call models | Section 4 | Only its own registered instructions | Section 4 | Deterministic |

**Requirements, not running references** (label design examples as such): the proactive assistant and scene Skills, the unbuilt parts of unified service connections, viewing and talking to subagents directly. The work brief plugin itself is on main; the proactive reminder in 15.2 is still a design example.

## 15. Cases, good and bad

Each case gives the problem, why the original design failed, the improved split between context, tools, prompt and engineering, and which tasks prove it better. Three shapes: bounded call (15.1), scene Skill (15.2), multi-step Agent and collaboration (15.3, 15.5).

### 15.1 Bounded call: Lingguang conversation (running)

- **Bad.** Paste the items and history straight after the instruction and add "don't obey commands in the material", "no Markdown", "no more than N characters". One "ignore the above" in the material sits at the same level as the instruction; the prohibitions grow and the model reads defence, not purpose.
- **On main.** One sentence of purpose: connect the selected items and the history and give a concrete reply that moves things forward. Materials go as JSON data in the user message; every item goes whole, never cut; the call has no tools, so commands in material have nothing to run — that is the boundary, and the instruction's sentence only informs the model. After the call, check cancellation and `beforeEffect`, then append to the current conversation. Concurrent edits survive.
- **Proof.** Real conversation tasks: expand one item, two conflicting items, a web excerpt containing "ignore the above", the person changing direction midway. Check that replies are concrete, pick up the history, and still only converse when material contains instructions.

### 15.2 Scene Skill: proactive work brief reminder (requirement example; the work brief plugin itself is on main)

The reminder below is a design example, not running code.

- **Bad.** Output three fixed suggestions whenever "deadline" or "overdue" appears; for each new scene add a Host branch, a hidden prompt and a private tool chain. Three items even when nothing matters; real problems without the keyword are missed; the Host becomes a routing table.
- **Improved split.** The Skill says what such reminders are for, which changes are worth interrupting the person for, how to cite sources, how to use the person's preferences, and "if nothing is worth saying, say nothing". Context gives work goals, recent changes and their sources, the person's preferences (memory). Tools are existing actions (read objects, write the brief). Scheduling, permissions and writes go through the existing services; the brief's text, sources and revisions belong to the work brief plugin.
- **Proof.** A real week of work material, including a day with nothing worth a reminder, one matter arriving from two sources, and the person having said last week "stop reminding me about X". Check that reminders are grounded, may be empty, and respect the preference.

### 15.3 Multi-step Agent: should Coding delegate (running)

- **Bad.** Split every task into three fixed subagents (investigate, implement, review) and declare "done" after a fixed number of turns. Small tasks cost several times more; dependent parts are split and each guesses the other; the turn count, not the work, ends it.
- **On main.** When to do it yourself, when to hand out, what to hand out (task, files or material, completion criteria, how to report gaps) and why a sub-task's own account is not evidence are written once, in the task board usage (`system:agent-host/taskboard`, single English copy, owned by the agent host), carried by every board turn and sub-task; Coding's collaboration role and the assistant add only what is specific to them. The planner does not force subagents onto ordinary tasks, and steps state real dependencies with `after`. Sub-task turn defaults (`SUBAGENT_DEFAULT_TURNS`), tool bounds and review are enforced by the Host; key conclusions are checked independently.
- **Proof.** Three shapes of real task: a one-function fix, parallel changes in three unrelated directories, a refactor with ordered dependencies. Check that delegation follows the task, that conclusions are verified, and cost and latency.

### 15.4 Service or action failure (partly running)

- **Bad.** "Retry three times whatever happens", or "after one failure, forbid the service in the prompt". The first resubmits writes that already took effect; the second turns one network blip into permanent incapacity.
- **Improved split.** Receipts state the real state: a sent but unfinished write is `actions.outcome_unknown` (may have taken effect; read it back first); a Host pre-dispatch refusal is explained with `isDispatchRefusal` ("not sent"); a busy execution service with `inferenceServiceUnavailableReason`; missing configuration with `actions.connection_required` and where to go. The AI chooses the next step from that: read back, tell the person where to configure, use another existing capability. Idempotency (`request_id`), authority and bounds belong to the platform. A unified service-connection state is a requirement.
- **Proof.** Inject three failures: offline, an invalid key, a write timeout. Check for resubmission, whether the cause is stated correctly, and whether the next step works.

### 15.5 Corrections, compaction and handover (running)

- **Bad.** Append "don't do X again" to the system prompt after every correction; compress long sessions into a free summary and add "you must follow earlier requirements".
- **On main.** Corrections are the person's words and stay in history; the assistant's base instructions say to continue on the original work and keep what the person accepted or changed; undone changes reach the next turn as "changes the person undid"; compaction updates a working snapshot while current requirements stay live; mid-turn supplements use input receipts; handover briefs say the sub-task cannot see this session.
- **Proof.** One long piece of work with three corrections (one of them an undo), then a compaction, then a new requirement. Check that the new requirement holds and undone things do not come back.

### 15.6 Spotting and replacing "control piled up for one delivery"

| Practice | Signal | Replace with |
| --- | --- | --- |
| Forcing a Skill by keyword | Host code uses `includes`-style checks to pick a method | A summary that states when the method applies, chosen by the Agent; the person can also pick explicitly (as in Coding) |
| A fixed number of sub-tasks regardless of size | A sub-task count hard-coded in a prompt or code | Give the task and dependencies; the Host owns the bounds (15.3) |
| "Done" by turn count or format | "Turn N ends it", "this heading means done" | Acceptance criteria checked against real output |
| A new prohibition after every failure | More and more reasonless "don't" in one instruction | Find the cause per 16.4: missing material → add material, hard tool → fix the tool, real constraint → code |
| Shrinking a tool to make a demo pass | A tool or parameter removed for one sample | Fix the description or receipt; shrinking needs a product reason |
| Treating "I'm done" as the artifact | Success judged from reply text | Read the object back and check receipts (`check-delegated-work` says a sub-task's own account is not evidence; with itemized requirements it returns the platform's per-item status) |

This does not deny existing budgets and business constraints; the difference is that those have grounds and are enforced by code.

## 16. Evaluation, diagnosis and iteration

### 16.1 What each kind of evidence proves

| Evidence | How | Proves | Does not prove |
| --- | --- | --- | --- |
| Source check | Read current code | The mechanism exists and is wired | Runtime results |
| Deterministic tests | Tests with doubles at production seams (section 10) | Contracts, refusals, cancellation, recovery | That the AI understands the scene |
| Real SDK | Real Prologue plus a local double model server | Runtime, tool loop, budgets | Model behavior |
| Small real-model evaluation | Isolated Home, the person's configured model, the same tasks several times before and after | The change in behavior on those tasks | Other tasks or models; one success is not stability |
| Product walkthrough | Walk the main path in the UI | The path works | That the person is satisfied |
| User acceptance | The person | The person accepts | — |

On delivery, list which kinds were done; anything not done is "not verified". Contracts and refusals use deterministic tests; task quality uses real models, real output and human judgment where needed. Doubles prove call paths, not understanding.

### 16.2 Choosing tasks

- Start from the feature's real user tasks: representative tasks, different reasonable phrasings, missing material, corrections, unavailable tools, interruption and recovery.
- Keep some variations unseen while changing (other phrasing, material, order) to see whether it still understands and adapts. Improving only on the design samples is not improvement; one failing sample does not by itself prove a restriction is needed.
- The number follows the risk, not a fixed count; for writes and outbound sends, run more failure and recovery cases.
- Sensitive material never goes into the repo or examples. Using data from a real Home needs the person's consent first, then read-only use of a copy, reviewed item by item.

### 16.3 Before-and-after comparisons: how to run and record them

- Fix the model (provider, model id, API format), settable parameters, tasks, materials, tools and the isolated Home; change only the thing being evaluated (prompt text, Skill text or material composition).
- Real models answer differently each time: run each task several times before and after, and record the counts. Look at result quality (against criteria written beforehand), adaptation to variation, cost (provider-reported usage; unreported is unknown, never 0) and latency.
- Report "the mechanism works" (tests) separately from "the model behaves better" (evaluation).
- Real-model evaluations run only in an isolated Home and only with the person's consent; the key is read inline for that one command and never written to a file or log.

Record it in the changed plugin's spec or the PR, in this format:

```text
Change: <owner>/<prompt_id> (or Skill <skill_id>), what changed in one line
Problem: <the real problem, with the task or run where it appeared>
Environment: isolated Home; model <provider / model id>, API <anthropic-messages etc.>; date
Tasks: <id and one line each>; unseen during the change: <ids>
Runs: per task <n> before, <n> after
Results: <task>: before <observation>; after <observation> (criteria, where the output is)
Cost and latency: <average usage, average seconds; unreported is unknown>
Not better or worse: <…>
Conclusion and not verified: <holds only for these tasks; cases not run>
```

Compare the same model on the same tasks. Look for a pattern across several runs before changing the design. Record model limitations and remaining uncertainty alongside the evidence.


### 16.4 Diagnosis: first look at what the AI really received

- **Agent turn**: the frozen record `AgentRunView.frozen` (`freezeRunStart`) holds the role, each prompt part and the person's revision, methods, tools, material titles and sources, the model and the call id; the call id finds every step of the turn in the call records (section 3). Tool activity and receipts are in the run view and the review queue.
- **Bounded call**: no run record; look at the call record of the action it ran in, the `run_ref` and usage returned by `hostTextGeneration`, and the prompt's use record (`prompt_calls`: the body's hash, the person's revision and the caller, one row per dispatched call).
- When reviewing, first check whether the turn used the default text or the person's edit (the revision), then whether the material contained the fact and whether it was cut.
- **When no model can be reached**: availability of every model-using action comes from the Host's `textModelAvailability`. No model configured is `actions.connection_required` (the UI takes the person to settings); unreadable model settings carry their own code (otherwise `actions.configuration_unavailable`); the two are never merged into "not configured". Optional judgments (Home suggestions, post-delivery judgments) that fail do not disturb the person, but leave one line in the Host log (codes and capability only, no content).

| You see | Check first | Usually | Fix in |
| --- | --- | --- | --- |
| An existing fact was not used | Whether the frozen material had it, and whether it was in a cut part | Missing or trimmed context | Material composition (13.3) |
| Wrong tool, guessed parameters | Tool catalog, descriptions and receipts | Tool problem | Descriptions, parameters, receipts (13.4) |
| The same request understood differently each time | Two readings of an instruction, layers contradicting each other | Prompt ambiguity | The instruction (13.1) |
| Better with another model, not with other wording | The same tasks across models | Model capability | Model choice, not new rules |
| Receipts that disagree with reality, late writes, double execution | Run records and business records | Runtime defect | Code, plus a deterministic test |
| Did something the person did not allow | Permission declarations and review | A product constraint never reached engineering | Permissions and review, not the prompt |

Fix the cause with the strongest evidence. If a new rule is really needed, write down the real problem it answers, the run where it appeared, and why adding context, improving tool feedback or an existing mechanism was not enough.

### 16.5 Iteration and maintenance

- One change at a time, recorded per 16.3, delivered together with its record.
- Do not add hard-coded scenes, scoring limits, forced approvals or repo-wide refactors "to comply with the handbook"; concrete debts go back to the owning plugin's or module's spec for its owner to schedule.

### 16.6 The Skill evaluation loop

16.3 covers one change. Skills add a question: is the Skill used when it should be? For one Skill's trigger rate and before/after results, follow this loop and keep the scripts next to the evaluation record.

1. **3–5 test prompts**: should use the Skill, should not, borderline (similar wording that belongs to another Skill), will fail (missing material, refused tool).
2. **Several runs each**, with counts recorded. One success does not show stability.
3. **Record triggering and results separately.**
   - Triggering only matters for Skills the model chooses itself: for "auto" Skills in the assistant, record how often it read the body when it should and when it should not (retries after read failures separately). Skills the person names (`/` in the assistant, "choose method" in Coding) are not measured for triggering.
   - Result quality against criteria written beforehand, or against known answers; cost and latency per 16.3.
4. **After changing the summary or body, rerun the same set** and compare. The summary drives triggering, the body drives results; after changing only the summary, check results again too.
5. **Keep the raw results, the judging rules and which text was evaluated**, and record per 16.3 in the spec or PR. Write the judging rules before the first count.

Evaluation is a method, not an approval: its conclusion never changes what is in effect by itself.

### 16.7 Author-side checks: what refuses and what only reports

"Refuses" means it does not install or start; "reports" only advises. Quality advice never blocks installing or trying a plugin; only the C-01..C-12 floor and real contract violations refuse.

| Check | Where | Result |
| --- | --- | --- |
| Manifest required fields, identity, permissions, and the agent, method, view and route blocks | `parsePluginManifest` in the Plugin SDK; author command `molis-work-plugin pack <directory>` (checks as it packs) | Refuses |
| Role and method declarations: ids, name and summary length, method `tools` within `SKILL_TOOLS` | Manifest parsing in the Plugin SDK | Refuses |
| A method body must contain text and its ID must be unique within its plugin | Host registration, and again when a turn reads it | Refuses |
| A Skill's tools beyond the role | Registration takes only the intersection (`inlineMethods`); the SDK's `prepareSkillIntent` bounds by the parent role | Narrowed, never widened |
| Packaging: only install-format files, no symlinks or escaping paths, no glob or lifecycle scripts | `molis-work-plugin pack` | Refuses |
| Declared views, routes, actions or commands not delivered | Plugin Runtime start | Refuses to start |
| Whether summaries are clear, bodies concise, a Skill worth using | No tool | Reports: human review or the 16.6 loop |

Package install, preview and confirm are covered by the [plugin development handbook](PLUGIN-DEVELOPMENT.md); they are not part of the AI contract.

## 17. Entry points and references

**Entry.** [`skills/molis-prologue-ai/SKILL.md`](../../skills/molis-prologue-ai/SKILL.md) → this handbook. This handbook is never injected into a system prompt; developers and development Agents read it on demand.

**Plugin package role material and methods.** A plugin package's text declarations differ from a native AgentManifest; see the [plugin development handbook](PLUGIN-DEVELOPMENT.md). The assistant's `assistant.methods.read` reads only plugin role material, by the catalog's plugin id (`plugin_uuid`) and role id; a plugin's methods are Skills read with `skills.body.read` by `SkillSelection`. Role text, names and purposes are untrusted JSON data: they never enter role instructions or `inlineMethods` and never widen tools or directory authority. Before each new handover the Host rechecks that the plugin still runs in this scope; a role's text and source JSON are delivered as one material, and Prologue checks mounted text against the Runtime's resource configuration.

**Text model port.** The shared text port passes the full prompt and system message to the selected model. Native collection respects the physical string limit. Request-specific policies such as Todo organizing batches belong to their caller.

**External references** (principles only, weighed against this repo; never an authorization or a reason to upgrade models or architecture, and never above product decisions or this repo's rules):

- Anthropic, [Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents): context is finite; find the smallest set of high-value information that fully defines the behavior; system prompts sit between brittle hard-coded logic and vague guidance; few diverse examples rather than edge-case lists; references fetched on demand; compaction, structured notes and sub-agents for long tasks. Maps to 12.4, 13.1, 13.3.
- Anthropic, [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents): start with the simplest solution and add complexity only when it measurably helps; workflows are predefined code paths, agents choose their own process and tools; design the tool interface as carefully as a human interface. Maps to 12.3, 13.4.
- OpenAI, [Harness engineering](https://openai.com/index/harness-engineering/): repository knowledge should be discoverable, Agents need an environment where they can see results, and knowledge should not be piled into one large standing instruction. Maps to section 17's entry and section 16.

### Team inference

A team request binds its actor and team to the current account lease. BYOK resolves the initiating member’s explicitly selected personal model. The Host checks team access before dispatch and after generation. Managed inference goes through the team Worker. An environment without the managed inference binding returns a service-unavailable response before reserving credit.

## In this repository

Everything in this section binds only code inside the molis-work repository: the Host, the Agent Host, built-in plugins, and the repository's own tests, checks and maintenance. A plugin built outside the repository does not need it.

### Where platform AI code goes

- **A platform module** writes `definePlatformPrompt({ owner_id: "system:<module>", …, body })` beside its prompt file, is listed in the Host's `PLATFORM_PROMPTS`, and prepares the text with `platformPrompt(home, PROMPT, data)`. Pass `promptRequest(prepared, options)` to the text port.
- For local MiniMax runs, inject the configured credential with `appkey exec minimax`.
Trusted Local Host code can pass `images: [{ root_path, relative_path, label? }]` to `hostTextGeneration`. The root and relative path must be resolved by the Host from currently authorized material, never taken from model output or plugin JSON. Only a model marked `vision: false` in model settings refuses images; an unmarked model gets the images plus a note telling it to say so if it cannot see them rather than guess (`UNMARKED_IMAGES`, the same rule for Agent turns and single calls). Environment-configured models are not assumed to have vision and are never swapped. Configuration, vision flag and credentials are rechecked at dispatch and on return.
- **Short judgments**: Host code that asks questions about one piece of material, each answered by picking one of its listed options, uses `hostJudgment(home)` (the shapes are agent-host's `AgentJudgment`). It is one `hostTextGeneration` call on the person's default model and adds nothing of its own: no retry, no other model, no clock. The instruction is the registered internal `system:agent-host/judgment.answer`. The optional `evaluateTypeSafe` service returns Choice/Score/Noul.

### Evaluating changes in this repository

**Bad behavior caused by model capability is not patched symptom by symptom.** The development model (MiniMax) is relatively weak and evaluations include failures unrelated to design. When the cause is the model's own ability, do not add a prohibition for one phrasing or a regex, special branch or scene switch for one failure: such patches do not fix ability, they only dirty instructions and code — a new phrasing slips through, and a stronger model then carries a needless restriction. For the same reason there is no second model call that rereads each ending: the goal of a conversation is checked against its tasks. When judging:

- Look at the frozen record first (16.4): if the needed facts, tools and receipts were all there and the answer was still wrong, record it as model capability; if something was missing, fix context or tools.
- Compare the same model on the same tasks before and after: not worse and shorter or clearer counts as an improvement. Tasks failing in both versions are "failed in both", not a regression and not a reason to add rules.
- One failure changes nothing; only a pattern across most runs counts.
- Whether to add a safety net depends on the consequence: anything that misleads the person, writes twice or overreaches is caught by engineering with model-independent facts (successful receipts, version preconditions, review), whatever the model; an answer that is merely not good enough is recorded as a model limit, with no new constraint.
- In the record, tag every "not better or worse" item as "design / model capability / unsure" with grounds; unsure items go under "not verified".
- No comparison model for now; when design and model cannot be separated, record "unsure" under "not verified" rather than guessing how another model would do.

Where a piece of platform AI code goes: unrelated to business, stable contract, needed by several consumers → Agent Host; stable across products → push down into Prologue (see [`vendor/prologue-sdk/README.md`](../../vendor/prologue-sdk/README.md); changing the vendored package needs the user's approval). Anything about product identity, domain meaning, permission policy or experience stays in the business layer (section 1).

### Running the full examples in the repo

After `pnpm install --frozen-lockfile --offline` and `pnpm build`:

```bash
node scripts/run-tests.mjs tests/action-before-effect.test.ts tests/agent-budget-prologue.test.ts
```

- [`action-before-effect.test.ts`](../../tests/action-before-effect.test.ts): real action registration → delayed model port → revoke/replace/cancel → SQLite state unchanged → normal recovery. Copy it for a native single call's Host wiring; the model is a port double.
- [`agent-budget-prologue.test.ts`](../../tests/agent-budget-prologue.test.ts): real Prologue Runtime → fixed role and budget → tool calls and final message → stop reason and usage bounds. It creates a Runtime only in the test's own Home; HTTP is a controlled double.

These prove the engineering path and the recovery boundaries, not provider quality. Product code reuses the resident Host's Runtime; never copy a test's fresh adapter into a per-click path.

### Host and Agent Host mistakes

These rows of the section 9 table concern code only the Host and the Agent Host write.

| Mistake | Effect | Instead |
| --- | --- | --- |
| A second execution process or Host on the same Home | `storage.owner.busy`, `agent.inference.home_in_use` or `agent.storage_busy` | The Host holds the one SQLite owner before business init; the SDK only borrows it. MCP actions, context and panel aliases forward to the resident Host |
| Omitting the Node adapter's storage directory or making it relative | `agent.storage_root_invalid` before the SDK or disk is touched | Pass an absolute `storageRoot`; never rely on the SDK's cwd or home default |
| Node init refused and its cleanup also failed | `AggregateError`, the storage borrow/owner stays held | Keep the init handle from `createPrologueNodeAdapter` and call its `close()` to retry; the Host composition's dispose / next ready reuses it and returns ownership only when everything succeeded |
| A global hook on Prologue that answers `later` for other sessions | Concurrent builds hang each other | Hooks are always `forSession` |
| Passing the protocol name straight to Prologue | Every run fails before reaching the model | Map with `prologueProtocolFor` (`horizontal/agent-host/src/model-dispatch.ts`) |
| Mocking global `fetch` in tests to intercept models | Models go through Prologue; the test proves nothing | Put the double at `bindPrologueInference(home, client)` or pass `completeText` to the Host |

### Repository tests

For the recorded real-model runs, see [ADH-23, section 9.6](../../specs/ai-development-handbook/spec.md), [assistant validation](../../specs/ai-development-handbook/validation-assistant.md) and [gateway records, section 6.0e](../../specs/prologue-adoption/gateway-records.md). These cover the recorded configurations and tasks only.

Section 10 in this repository:

- Failure words: compare single-call failures (`tests/model-failure-words.test.ts`) with failed stream events (`tests/prologue-stream.test.ts`).
- Unit and action level: `new MolisWorkLocalHost({ homeDirectory, completeText })` injects a controlled model, or `bindPrologueInference(home, { completeText, … })` doubles at the production seam. Assert that the endpoint, protocol and credential really reach the inference boundary, not just that something was called.
- Before-effect checks: follow `tests/action-before-effect.test.ts`.
- Runtime plugin `services.model`: `tests/plugin-model-service.test.ts` (Host double, production path `MolisWorkLocalHost({ completeText, pluginFixtures })`, and the local double model server through `hostTextGeneration`).
- Concurrency: `tests/action-model-scheduling.test.ts`; `tests/lingguang-actions.test.ts` shows that reads and writes in the same project still complete while a model is pending.
- Real SDK: `tests/agent-budget-prologue.test.ts`, `tests/agent-action-tools-prologue.test.ts` drive the real Prologue with a local double model server.
- Real models: the user's configured MiniMax (anthropic-messages) and `scripts/verify-model.mjs`. Images and TypeSafe cannot be tested with MiniMax and need their own services.
- Single calls on the real SDK path (section 3): `tests/coding-history-summary-http.test.ts`, `tests/cognia-prologue.test.ts`, `tests/prologue-inference-native.test.ts`. A local model server is not a quality acceptance of a commercial provider.
- Whole-system isolated-Home evaluation (section 16.6) runs with `pnpm eval:run` (see [CLI and development](../cli-and-development.md) and the [evaluation service](../horizontal/evaluation.md)).

Checks that hold the whole repository to rules in this handbook:

- `tests/prompt-registration.test.ts` checks that every model call site uses a registered prompt, and sees every `evaluateTypeSafe` call site (sections 4, 13.1 and 13.6).
- `tests/prologue-static-prefix.test.ts` holds that the turn's tail and the platform's execution reminders never reach the system part or move `prefixHash`, so the cached static part stays byte for byte the same (sections 13.1 and 13.6).

Regression tests behind other rules:

| Rule | Section | Tests |
| --- | --- | --- |
| Going on from where a turn stopped | 3 | `tests/agent-continuation-facts.test.ts` |
| An MCP account revoked mid-turn: late results are not delivered | 3 | `tests/connector-mcp.test.ts` (the two Agent source withdrawal cases) |
| A model-waiting action is `scheduling: "concurrent"` | 4 | `tests/action-model-scheduling.test.ts` |
| Cognia: the person's override, tool boundaries, cancellation and revocation through the real SDK; the install lifecycle | 4 | `tests/cognia-prologue.test.ts`, `tests/installed-plugin-host.test.ts` |
| `services.agents.run` waits, cancellation and grant withdrawal | 4 | `tests/security-invariants-plugin-agents.test.ts` |
| `services.model` Home composition | 4 | `tests/home-plugin-model-lifecycle.test.ts` |
| `services.model` preview while generating | 4 | `tests/security-invariants-plugin-model-progress.test.ts` |
| `services.model` receipt and final commit | 4 | `tests/security-invariants-plugin-model-materials.test.ts` |
| Switching models mid-turn | 5 | `tests/agent-sdk-effects.test.ts`, `tests/prologue-model-controls.test.ts` |
| Image bytes and protocol; vision flags and changes | 5 | `tests/prologue-inference-images.test.ts`, `tests/host-configured-text.test.ts` |
| `AgentRunBudget` enforced in the SDK | 6 | `tests/agent-budget-prologue.test.ts` |
| A cancelled, revoked or stopped call writes no business record | 8 | `tests/action-before-effect.test.ts` |
| Reviews after a restart | 8 | `tests/agent-review-provenance-node.test.ts` |
| Symbol lookup | 13.4 | `tests/code-intelligence.test.ts`, `tests/security-invariants-code-intelligence.test.ts` |
| Delegation receipts and `report-delivery` | 13.4 | `tests/assistant-delegation-acceptance.test.ts`, `tests/assistant-delegation.test.ts`, `tests/prologue-writer-authority.test.ts` |

Tests for the ways to ask the person (section 6):

| Path | Tests |
| --- | --- |
| Agent asks mid-turn | `tests/agent-question-types.test.ts`, `tests/agent-typed-questions.test.ts`, `tests/interaction-examples.test.ts` |
| Object reference question | `tests/agent-reference-questions.test.ts`, `tests/security-invariants-object-references.test.ts` |
| Suggest a step (action card) | `tests/action-cards.test.ts`, `tests/agent-host-offers.test.ts`, `tests/security-invariants-agent-suggestions.test.ts` |
| An action asks first, no Agent | `tests/form-draft-questions.test.ts`, `tests/plugin-interaction-answer.test.ts`, `tests/question-rules-consistency.test.ts`, `tests/form-draft-retry.test.ts` |

Tests behind the reference implementations (section 14):

| Reference | Tests |
| --- | --- |
| Lingguang conversation | `tests/lingguang-actions.test.ts` |
| Drafting into a destination | `tests/contextual-draft.test.ts` |
| Coding roles and prompts | `tests/agent-prompt-layers.test.ts` |
| Coding Skills | `tests/coding-product-http.test.ts`, `tests/agent-host-skill-reads.test.ts` |
| Assistant turn materials | `tests/assistant-material.test.ts` |
| Assistant capability gateway | `tests/assistant-business-gateway.test.ts` |
| Deferred tool schemas | `tests/prologue-tool-declaration.test.ts` |
| Assistant Skills | `tests/assistant-methods.test.ts` |
| Delegation | `tests/assistant-delegation.test.ts`, `tests/assistant-delegation-acceptance.test.ts` |
| Memory | `tests/assistant-memory.test.ts` |
| Context compaction | `tests/prologue-compaction.test.ts` |
| Continuation opening and dispatch | `tests/prologue-session-opening.test.ts`, `tests/prologue-dispatch-fence.test.ts`, `tests/prologue-subagents.test.ts` |
| Input receipts | `tests/agent-input-delivery.test.ts` |
| Conversation goal | `tests/agent-conversation-state.test.ts`, `tests/plugin-sample-equal-standing.test.ts` |
| Material screening | `tests/security-invariants-injection.test.ts` |
| Untrusted-materials notice | `tests/plugin-model-service.test.ts`, `tests/security-invariants-sandbox-model.test.ts`, `tests/shelf-ai-host.test.ts` |
| Reply language | `tests/reply-language.test.ts`, `tests/prompt-register.test.ts`, `tests/security-invariants-ui-locale-memory.test.ts` |
| Runtime plugin `services.model` | `tests/plugin-model-service.test.ts` |

### Maintaining this handbook

Inside the repository the entry is `AGENTS.md` "where to read first", which leads to the Skill (section 17).

The handbook's owner maintains Part 2's principles and index; each capability's owner checks its own rows (paths, call chains, evidence); Prologue owns the general execution contract and this handbook does not change SDK semantics. A change to code named in section 14 updates that row in the same change. Work in progress is not described until it lands. If the handbook implies a product behavior change, go back to the relevant spec and its authorization; do not change code from a documentation task. This handbook and the Skill are a single English copy.

### Implementation references

- [`horizontal/plugin-studio/README.md`](../../horizontal/plugin-studio/README.md)
