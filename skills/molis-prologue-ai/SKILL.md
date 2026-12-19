---
name: molis-prologue-ai
description: Build or change AI, Agent, prompt, compaction, memory, or model-backed features on top of horizontal/agent-host and horizontal/prompts. Use for Context over Control, KV-Cache prompt layout, structured tool output, single-source English prompts, and non-kill recovery. Skip pure UI styling and non-AI plugin CRUD.
---

# AI Capabilities in Molis Work

All model calls and Agent turns flow through the Local Host and the platform's Agent host to `@prologue/sdk`. A plugin reaches them through `services.model`, `services.agents`, `services.actions` and the prompts it declares.

Rules come in three layers. **Contract** is what the Host and the SDK enforce, or do on the caller's behalf. **Guidance** is craft advice the platform does not check. Rules for the platform's own AI code are under [In this repository](#in-this-repository).

## Ownership

| Responsibility | Owner |
| --- | --- |
| Prompt text, domain materials, write-back, partial-failure retention | Owning plugin or module |
| Model choice, credentials, identity, authority, call records | Local Host |
| Inference, Agent runs, role freezing, review queues, budgets, MCP, task board | The platform's Agent host |

When changing execution or feedback, [reuse platform work records](../../docs/horizontal/observation.md#integration). The Host records inference usage and the Agent adapter records run events. Keep the actual prompt, Skill and material evidence tied to the run when available. A tool attempt, a committed business change and a later correction answer different questions. Use the owner's receipt for the change. Leave attribution unknown when concurrent attempts cannot be distinguished. Keep trials and replays out of real outcomes.

## Context over Control & Prompt Hygiene

### Guidance

- **Context over Control.** Check the goal, materials, structured state and tool receipts the model actually received. Fix gaps there. Avoid keyword routers, broad regex blocks and stacks of prohibitions.
- **No over-control or prompt overfitting to pass tests.** When improving AI quality or evaluations, never pile on engineering controls (task-specific branches, hard-coded step or round counts, fixed tool lists, shrinking tools for a demo, or code patches over weak model judgment) and never endlessly patch prompts or Skills just to pass test or benchmark criteria (no sample-specific wording, case-by-case edge rules, or stacks of reasonless prohibitions). Inspect the frozen context and tool receipts first, verify on unseen/`validation` variations rather than only design samples, and record genuine model-capability limits as-is instead of papering over them ([PROLOGUE-AI §15.6](../../docs/platform/PROLOGUE-AI.md#156-spotting-and-replacing-control-piled-up-for-one-delivery) and [§16.2–§16.4](../../docs/platform/PROLOGUE-AI.md#162-choosing-tasks)).
- **Open-ended work.** Let people judge creative results. If suggestions are optional, an empty list can be valid. Keep failed calls and invalid output distinct from that result. Avoid retry loops, model switches or canned answers to compensate for weak ideas. For persistent issues, [diagnose the cause](../../docs/platform/PROLOGUE-AI.md#163-before-and-after-comparisons-how-to-run-and-record-them).
- **No keyword routing, no cut words.** Let the model judge intent and act on its structured answer; keep a word list only as a `C-01..C-12` guard or a one-way veto. Record the parts of a composed prompt instead of splitting the stored text on a heading. Never `.slice` the person's words and still call them theirs: pass them whole, as an on-demand material when they do not fit.
- **Choosing what goes on a surface.** Offer the model rows of `surfaces.candidates`, names first, since a full project has hundreds. It already holds the actions, connected MCP tools and enabled Skills the caller can use. Never assemble another list of them.
- **Prompts in English, stable across turns.** Write every model-facing prompt in single-source English. Keep prompt bodies and tool declarations byte-identical across turns: never embed volatile UUIDs, timestamps or per-turn state in them, so the cached prefix holds.
- **Results come back through tools.** Never ask a model to answer in a text format (JSON, headings, first line, marker words, tags) and parse it. Give an Agent run real tools (submit plan, mark step done, report blocker) and read state only from tool calls. Keep required fields to what execution, judgment or the UI genuinely needs: let the Host supply known facts and allow optional display slots to be omitted when ungrounded.
- **Keep paid AI output.** Default output budgets to the model output window (respecting provider protocol ceilings) rather than arbitrary small caps. Never discard generated AI drafts because of a loose schema mismatch, truncation or local revision drift: retain them and propagate explicit structured flags (`json_invalid: true` / `kept: "structure_invalid" | "truncated"`) to callers and UI.
- **Explain a failed call.** Follow [model failures and recovery](../../docs/platform/PROLOGUE-AI.md#model-failures). Preserve the provider reason on a single call and the recorded stop category on a run. Check whether a request was dispatched and whether the owner committed its result before offering another attempt.
- **No retries of your own.** Do not add a retry loop, a second model or an error-text match in a plugin, module, Host caller or adapter; read the receipt's `attempts` for what was actually sent.
- **Role prompts hold the role, Skills hold methods.** A role prompt states identity, responsibility, way of working and hard rules. A method a role needs only for some tasks is a catalog Skill the role carries (`agent.roles[].skills`, a Character’s `skills`): the Host lists it every round and the model reads it when needed. An instruction that runs the same method names it in `prompts[].skills` instead of copying it. Hard rules never move into a Skill.
- **Context on demand.** Give the model catalogs it chooses from as titled pointers it reads when needed (`onDemandTextMaterial`, read with `read-round-text`). Keep content whose source can later be withdrawn or archived as a round material instead: read through a tool, it would stay in the history after its source is gone. Let the model choose tools; do not hard-code a list of common tools or a count threshold.
- **Goals.** Add no stop hook, continue loop or step gate to a plugin.

### Contract

- **Declared questions.** Resolve a project rule and its choices in the calling installation. Use its effective configuration hash for binding, trial and history. Run `assertCurrent` immediately before persistence even after a successful response. Keep that local check out of provider payloads.
- **Instructions on materials.** Pass `instruction_prompt_id` with the original data. The Host resolves the effective text once and reserves caller IDs before labelling parts. Range reads retain the original ID when part labels would overflow or collide. A catalog entry alone records no use.
- **Long requests.** Keep the current task in `data` and evidence in `materials`. If the Host pages the entire user channel, only its registered `task.read` instruction names that reference. To page an evidence record separately, use `planPromptMaterials` and forward both the reference and its `text_materials` including the notice offsets. Preserve the original roles and fences when reading pages. Never infer task authority from author-supplied labels or ids.
- **Review documents.** Put what the person reads into the review document itself as words (`summary_text`, `label_text`, `value_text`), never a sentence in one language. See [PROLOGUE-AI §6 and §8](../../docs/platform/PROLOGUE-AI.md#6-tools-permissions-review-budgets-usage).
- **Agent evidence.** Use `fencedMaterialText` and `joinMaterialText` for material a round carries as text. Preserve the positions through queues and executors. Attribute a paged clause only on dispatch with its actual text. Check each received block with `validMaterialNotices(text, material_notice_offsets)` before opening a session, queueing or calling a model.
- **Composed calls.** Give `model.complete` a main prompt and, when needed, an ordered `system` list of distinct instruction IDs from the same Manifest. The Host resolves each override independently. Only the main ID selects reply language. Use `data` for the actual task and `materials` for JSON evidence with its source. The Runtime fences only that evidence and attributes the notice to this request. Never preformat the notice into the task.
- **Registered prompts.** Every model-facing prompt is registered. The platform sends the prompt as the system prompt and the call's data as the user message. Each prompt declares `reply_language`; the platform adds the one reply-language line, last.
- **Structured results.** A single call passes a schema (`output: { schema }` / `structured`) and the Host uses one required answer tool; an Agent run gets real tools from the owning plugin or module.
- **Cut-short answers.** A cut-short answer is shown with the platform's one sentence `common.model.answer-truncated` (pages via `uiText.text`, platform-drawn results via `result_view.truncated_pointer`), and a cut structured answer reads as cut short, not as a format error. People can configure the model window and the compaction ratio.
- **Retries and backups are the platform's.** Single calls retry a bounded number of times and, for a call that names no model, may go on to the person's confirmed backup, all inside Prologue's one attempt chain.
- For retries of a failed save, opt in to `retain_for_retry: true` only if the original interaction can be resubmitted. Keep `result.retry` in memory with the exact answer and inputs. On identical input call `await retry.recheck()` and the new action’s `await caller.beforeEffect()` before writing. Refusal cannot trigger another paid call. Release the handle on save, replacement or expiry. The original `validateResult()` is valid only inside its own call.
- **Schema output for plugins.** Pass `output: { schema, name? }` to `services.model.complete` inside a model action, or to `agent.draft-text` through `services.actions.invoke` from a background job. Read the decoded `value`. A schema mismatch or prose around the JSON comes back as `text` with `json_invalid: true`.
- **Team plugin models.** Use the same `services.model` port. The Host selects the signed-in member's configured personal model and checks the team's live AI access. Pass the person's cancellation signal through the plugin request and release any activity indicator when it aborts.
- On a re-ask, validate the closed question and session, then pass `reask: true` with `QUESTION_REASK.task` and the SDK's `questionDraftMaterial` in `text_materials`. The Host resolves the rule. An unsent draft cannot authorize any operation.
- **Shared role policies and methods.** Select `agent.work_policies: true` to consume the Host’s five editable sections. Read `skills.catalog.list` with `view: "model"` for model-facing words. Use [one Skill file](../../docs/platform/PLUGIN-DEVELOPMENT.md#skill-frontmatter) and keep author text intact, including the last page when retrieved by range. Read a declared resource with the same selection and exact path. Keep the optional `connections` from `skills.body.read` in round data. Account names have no authority to change the method.
- **Context reads.** A range read without `length` reads to the end; the Host splits a page only to fit its byte budget.
- **Goals, step pauses and next sessions are the platform's.** Use `agentConversationActions` and `conversation_board` ([handbook](../../docs/platform/PROLOGUE-AI.md#conversation-goal)). Whether a goal is reached comes from its tasks and the plugin's `goal_verifier_action`, never from a second model rereading the reply.

## Security Boundaries & Recovery

### Contract

- **Hard secret floor only (`C-02`)**: Memory and output checks enforce only `HARD_SECRET_PATTERNS` (concrete vendor key prefixes); the retained safety guard lists (`C-05`/`C-07`) cover the supported UI languages; offer `memory.erase` for redaction the person asks for instead of brittle keyword blocking.
- **Billing & privacy boundaries**: Non-human plugins cannot create new paid image-generation endpoints; external private-account Feed items require an explicit Feed read permission declaration (never `scope_default`).
- **MCP annotations**: Honor server-declared `readOnlyHint` and `destructiveHint`; check `assertCurrent` before committing effects.
- **Subagent `reconcile-required` tree pause (`C-08`)**: When any subagent enters `reconcile-required`, immediately pause all non-read-only writes and new dispatches across the session tree until the person resolves the reconciliation card. Roleless subagents inherit assistant memory and preferences without widening parent permissions.
- **Read-only web/search/transcribe**: Web search (`connectors.web_search.query`) is a `read` effect: no approval popup, still enforcing `C-04` SSRF checks. Public web fetch and speech transcription follow the same rule once they are offered to Agents (the platform's Agent tool catalog does not offer them).

### Guidance

- **Never mechanically kill healthy runs**: Do not impose business wall-clock kills or auto-abort runs on repeated tool calls or failures. Surface objective repeat counts in context and provide one-click Stop. Mid-stream disconnect retries default to `<= 2`; persisted artifacts stay outside the 512 MiB memory pool.

## In this repository

These rules bind the platform's own AI code inside the molis-work repository.

- **One consumer of Prologue.** All model calls and Agent turns flow through Local Host → `horizontal/agent-host` (the sole `@prologue/sdk` consumer, enforced by `pnpm boundary:check`) → `@prologue/sdk`. The platform's Agent host in the ownership table is `horizontal/agent-host`.
- **Run events.** Bind every tool runner through `bindRoundTools`, which names the attempt for the actions it calls. A runtime event kind the table `RUN_EVENT_RECORDING` does not list fails the build: decide there whether it is recorded.
- **Prompt registration.** Every prompt goes through `PromptRegister` (`horizontal/prompts`). `tests/prompt-registration.test.ts` enforces that every model-facing prompt is registered in single-source English.
- **KV-Cache prefix stability.** Keep `Static system` and stable tool declarations byte-identical across turns; never embed volatile UUIDs, timestamps, or per-turn state in the static prefix. Send per-round volatile context in the uncached `Dynamic system` tail (keeping it out of the cached prefix and opening task retrieval), and deliver mid-run reminders as tail incremental fact messages (the platform's own execution reminders: [handbook](../../docs/platform/PROLOGUE-AI.md#136-prompt-governance-and-prompt-layout)).
- **Reviews and automatic answers.** Derive the permission target from the original proposal, never the card; let one UPS check give the only automatic answer (a lasting rule, or the efficient workspace tier inside a working sandbox); keep decision, source and execution receipt apart; after a restart read only the decision store and the original effect.
- **Reading a reviewed account response.** Pass the successful query to the same round reader as an ordinary query, for both fixed actions and the gateway. Check the original account selection on every page. A page must never repeat a service request or reuse approval for a new query.
- **Reading a Skill in pages.** Keep the original `hold_read` check on the trusted action call. A model receives only the reader reference. Recheck the installation, current settings and grant on each page. Test disabling a Skill after the first tool result, including cases where `skills:read` remains granted.
- **Memory receipts.** Return the outcome key in `AgentMemoryTools.note`. Keep localized diagnostics with the owner. Select registered English feedback at the gateway and test the following SDK request, including the difference between a suggestion and a saved memory.
- **Working snapshots.** Keep one internal English `system:agent-host/compaction` body and a short Manifest-selected emphasis, both with `reply_language: "none"`. Merge evidence and corrections into a replacement snapshot in natural language. Keep the goal, constraints and chosen means distinct. Keep guesses and unknown outcomes open. Use `createSameModelCompactor` with the round's current target under `dispatchSide`. Leave prefix reuse, cold sessions, boundaries, protected instructions, cancellation, charging and atomic replacement to Prologue. Treat the snapshot as untrusted `cross-session` data. The optional `beforeCompaction` selector confers no memory write access. Verify the next request after two compactions and a live steer.
- **Short judgments in Host code.** Use `hostJudgment(home)` to pick one listed option per question about one material; see [PROLOGUE-AI §8](../../docs/platform/PROLOGUE-AI.md#8-streaming-structured-output-errors-cancellation-timeouts-recovery). Do not write another judgment call or ask the model for a probability to compare with a threshold.
- **Shared role policies.** Keep the wait rule in the internal board prompt.
- **Delegation.** Use exact IDs from the current role catalog. Keep the original action identity on stopped or undone changes. Return delivery facts from the Host port and resolve the receipt or refusal at the gateway. Do not send UI diagnostics as instructions. Check the actual parent and child requests, including after compaction. The shared `loopbackModel` fixture preserves a failed test assertion even if a later retry succeeds.
- **Run views are shared and frozen.** The adapter publishes one frozen view to every listener, and the run state shares its entries. Change an entry by replacing it (`replaceActivity`, a new object), never in place, including any object a view holds by reference. Clone a view only where it leaves the Host (`read`, wait results). Keep an unchanged field the same object between publications so a followed run (`agentRunPatch`) sends only what changed.
- **Real-task verification**: Test model/prompt changes with loopback or live runs rather than mocking `globalThis.fetch` or writing prompt-text regex assertions.

### Team inference tests

Exercise BYOK through the initiating member’s personal model configuration and verify attribution to that member. Check managed inference separately. See [managed inference](../../server/README.md#managed-inference) for result storage, revocation and Billing recovery. In environments without a managed inference binding, verify the unavailable response and the Billing hold count.
