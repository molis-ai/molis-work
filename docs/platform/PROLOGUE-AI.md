# Prologue AI handbook

Status: final English rewrite for batch 113 (decision 70 slimming, decision 74 single English copy), checked against main after the `113-7` Prologue package swap. Paths and symbols below are real code unless a line says "planned" or "requirement". The step-by-step checklist is the Skill [`skills/molis-prologue-ai/SKILL.md`](../../skills/molis-prologue-ai/SKILL.md); this handbook explains the architecture, the call chains and the reasons. How to write a plugin in general is [`skills/molis-plugin-dev/`](../../skills/molis-plugin-dev/SKILL.md).

Scope, as the user set it (do not widen it): "AI capabilities all use Prologue" means **every model call goes through the one Prologue Runtime of the Home**. It does not mean models run locally, and it does not mean Prologue manages every process. Host-local OCR (`molis-material`) and external CLI runtimes are out of scope.

**This is the only handbook for AI capabilities in Molis Work. It has two parts.**

| Part | Covers | Read it when |
| --- | --- | --- |
| Part 1, integration contract (sections 1–11) | Which path a call takes, who owns what, permissions, cancellation, budgets, errors, recovery, test seams | You touch a model call, an Agent round, model settings or `horizontal/agent-host` |
| Part 2, AI behaviour design and quality (sections 12–17) | Context over control: what the system prompt, Skills, context, tools and runtime each own, how to write them well, the verified reference implementations, cases, and how to evaluate on real tasks | You write or change a prompt, role, method (Skill), model material or tool description, or the AI does worse than expected |

Order for a new AI capability: section 12 (decide what the AI is trusted to judge) → section 2 (pick the usage) → section 13 (write the prompt, Skill, context and tools) → section 4 (wire it) → section 16 (prove it works). Part 1 is a contract: follow it. Part 2 is judgment and method: use what fits the case. Neither part adds an approval step or a gate.

## 1. Who owns what

| Layer | Owns | Does not own |
| --- | --- | --- |
| Business plugins and modules (Pages, Lingguang, Coding, …) | The user's intent, the prompt text, which materials go in, how the result is written back, what is kept on failure | Choosing a model, holding keys, calling a provider directly, building a Runtime |
| Local Host (`apps/local-host`) | `services.model` for plugins; `hostTextGeneration` and `resolvePrologueInference` for its own callers. Resolves the model, credentials, caller identity and project; records action authority and the call | Business prompts, plugin data |
| Agent Host (`horizontal/agent-host`) | The only package that depends on `@prologue/sdk`: bounded inference, Agent rounds, role freezing, directory authority, the review queue, budgets, MCP, the task board, sub-agents, checkpoints, background commands | Business meaning, the approval decision itself |
| Prologue SDK (`vendor/prologue-sdk/*.tgz`, source in `molis-ai/molis-prologue`) | Protocol adapters, streaming events, usage receipts, cancellation, timeouts, session/run persistence, the tool loop | Product identity, permission policy, UI |

Where a piece of AI code goes: unrelated to business, stable contract, needed by several consumers → Agent Host; stable across products → push down into Prologue (see [`vendor/prologue-sdk/README.md`](../../vendor/prologue-sdk/README.md); changing the vendored package needs the user's approval). Anything about product identity, domain meaning, permission policy or experience stays in the business layer.

## 2. Three usages: pick the right one

| Case | Use | Examples |
| --- | --- | --- |
| One bounded text, structured, image or judgment call, no tools | Plugins: `context.services.model` (section 4). Host code: `hostTextGeneration` (`apps/local-host/src/host-complete-text.ts`) for text, structure, progress and the execution receipt. Images and TypeSafe judgments: `generateImages` and `evaluateTypeSafe` on `resolvePrologueInference(home)` | Lingguang conversation, the Pages writing helper, Form/Dataset AI drafting, Images, judgment functions |
| Multi-step work with tools, a workspace and review | Declare roles in the Manifest `agent` block. From a plugin's own background action: `services.agents.run`. From pages, workflows or MCP: the Host capabilities `agent.session.create`, `agent.run.start`, `agent.run.wait`, `agent.run.control`. Host callers in-process: `AgentHost.start` | Coding (`agent.run.*`), the personal assistant (`apps/local-host/src/assistant/assistant-agent.ts`), Schedule wake-ups (`plugins/native/schedule/src/runtime-wakeups.ts` via `services.agents.run`). Characters come from `modules/characters` by stable reference; the Agent Host fixes their current content when a round starts |
| A new Agent that needs its own orchestration boundary | A new adapter in `horizontal/agent-host/src/adapters/`, on the same Home Runtime | None today |

Do not push a single call into an Agent loop for uniformity. Do not depend on `@prologue/sdk` from a plugin or from the Host: only `horizontal/agent-host` declares it (`scripts/workspace-packages.mjs`); everything else goes through its public entry.

Every built-in and installed plugin is hosted by the Plugin Runtime and gets the same `services` (there are no build-time plugins and no per-plugin Host binding files). `apps/local-host/src/typesafe-prologue.ts` is the TypeSafe inference adapter of the judgment service, not a text model binding.

Text model entries can return Prologue's terminal run, model and usage receipt through `onReceipt`. Drafting, revision, replay and plugin model actions share the Host's accounting function and write the real usage receipt into the existing work record; delivering the text still rechecks the original call's authority. See [observation: adding a new fact](../horizontal/observation.md).

## 3. Call chains

### Bounded inference (Pages writing helper as the example)

```text
page → plugin HTTP route (forwards only)
  → action pages.ai (plugins/native/pages/src/actions.ts; declares model:invoke and scheduling: "concurrent")
  → Plugin Runtime services.model (wired in plugins/native/pages/src/plugin.ts); no model configured → actions.connection_required
  → hostTextGeneration (apps/local-host/src/host-complete-text.ts): fixes this call's provider, model and credential snapshot,
    rechecks before dispatch, returns the original execution receipt and result check
  → resolvePrologueInference(home) (apps/local-host/src/prologue-inference-host.ts): the Home's single inference binding,
    assembled by apps/local-host/src/system-agent-service.ts
  → createPrologueInference (horizontal/agent-host/src/adapters/prologue-inference.ts): temporary session, SDK collectRun,
    cancellation and timeout
  → Prologue Runtime → provider
  ← the handler runs beforeEffect() (C-09 cancellation/revocation gate), then hands the candidate text back to the page (local saves merge or keep both rather than refusing on single-user CAS)
```

### Coding drafts and Cognia single calls

The plugin-only Host action `agent.draft-text` runs through `apps/local-host/src/agent-host-composition.ts`, `apps/local-host/src/model-draft.ts` and `hostTextGeneration` to the current Home's inference service. A draft uses a single tool-free call. The unified permission service checks `model:invoke` with effect `local_write`. An enabled plugin in the same space passes by default, and a person can turn that permission off (batch 113 P 0a). The plugin calls `services.actions.invoke` with its original `signal` and `beforeEffect`.

Coding's commit message and continuation summary prompts live in `plugins/native/coding/src/prompts.ts`. Coding's Manifest declares them in `prompts`, with the bodies in `plugins/native/coding/prompts/`, and each call names one by `prompt_id`. Both draft and `services.model` use the declaration bound to the calling activation by the Host. Another installation or a newer package running in another project cannot supply the default. The person's edit applies across installations. A missing identity or a prompt absent from the caller's declaration or the register stops the call before dispatch. Materials travel separately.

A plugin can also call `agent.draft-text` from a background job outside an action handler. Omitting `output` or passing `"text"` returns `{ text, truncated, usage }`. A cut answer sets `truncated: true` for both plain and structured drafts. Coding flags it beside the commit draft, original title reply or history summary. Pass `output: { schema, name? }` to have the answer asked for and checked against that JSON Schema the way every Host caller's `structured` is (decision Q7). The call copies the schema before its first wait. A matching answer adds its decoded `value`, including JSON `null`. A schema mismatch or extra prose returns `text` and `usage` with `json_invalid: true` (decision 70).

Cognia owns its material selection, prompts, Markdown and citation checks in `plugins/native/cognia/src/ai.ts`. `plugins/native/cognia/src/plugin.ts` reads availability and the actual provider/model label from `services.model`, which calls the same Host/Prologue service. The evidence role and answer instruction are registered by the plugin. After the model returns, the review draft is stored only after the Runtime database transaction rechecks the original call's authority. Discovery reads metadata only; credentials are decrypted only to execute.

The first authority wait and the model call share one lifetime from the Plugin SDK's `createExecutionLifetime` (`@molis-ai/molis-work-plugin-sdk`). A fixed model that is unavailable is refused. For `services.model.complete`, `output: { schema }` is asked for and checked by protocol (decision Q7). The plugin owns domain checks and decides whether its budget permits a corrective call. A corrective call goes through the original dispatch authority again.

`hostTextGeneration` and `hostCompleteText` share configuration and credential checks. Omitting `maxOutputTokens` or passing `"model-window"` uses `windowOutputCeiling(context_tokens)` for the selected model: half its window, and never more than 60,000, since a model with a larger window still refuses a longer reply. An explicit positive integer supplies the caller’s own budget. Onboarding keeps `kept` on the answer and records `truncated` with each batch note. The summary warns if any note used or the final proposal was cut. `hostTextGeneration` returns `value`, `run_ref`, `state: completed`, the configured model, the reported models and typed usage; `structured` appears only when the answer fits the requested schema. The Agent Host asks for a `structured: { schema, name? }` answer by what the protocol declares (decision Q7): native structured output where the protocol has it (OpenAI-compatible `json_schema`); else exactly one `submit_answer` tool with `toolChoice: "required"`, whose arguments Prologue checks against the schema (`value` is then those arguments as JSON text); else, or when a provider ignores the required tool, the text checked against the schema. An answer is never dug out of prose around it. An answer that came back but is not all it was asked to be is still returned, marked `kept`: `"structure_invalid"` (no `structured`; `value` is the submitted arguments as JSON text, or the model's text) or `"truncated"` (the text outgrew what the requested output tokens, or one string, can hold, and the run was stopped there). The caller decides what to do with it; a paid answer is not thrown away (decision 70). Options include `system`, `structured: { schema, name? }`, `onProgress`, `timeoutMs` (a number, or `"until-cancelled"` with a `signal`), `maxOutputTokens` and `images`. Progress is display-only and does not mean the result passed domain validation. A failed `PrologueInferenceError.execution` can carry the original run and the usage already spent; cancellation and revocation keep their own error meaning and must not lead to a business failure record.

Cancellation covers Runtime preparation, the async authority checks, the model call and the recheck after the result; the signal is checked again after every wait. The clock covers only the wait for an answer: once the model has answered, its clock running out discards nothing, while a cancellation or a revocation still does (C-09). A clock that runs out first is `actions.timeout`, not a model failure. A caller's revocation keeps its meaning and is never rewritten as a provider failure.

Prologue's `local` check enforces its supported JSON Schema keywords, including explicit types, nullability, `anyOf`, `required`, `enum`, object properties, array items, length and numeric bounds. Additional keywords are preserved for native providers. A caller requesting `native` needs a provider that supports it. OpenAI-compatible strict output requires a closed schema for every object. The business owner decides whether to pay for a corrective call.

Executable examples: `tests/coding-commit-draft.test.ts`, `tests/cognia-prologue.test.ts`, `tests/prologue-inference-native.test.ts`, all on the real SDK path. A local model server is not a quality acceptance of a commercial provider.

### Agent rounds (Coding as the example)

```text
Coding page → plugins/native/coding/src/routes.ts
  → agent.run.start → AgentHost.start (horizontal/agent-host/src/index.ts)
      freeze the role (the caller's activated Manifest and the prompt bodies in its definition; no caller, no role)
      → check directory authority → check the original session's owner (project/plugin/install/actor)
      → read this round's Character by stable id → assemble Host tools and action tools (exact references)
  → Prologue adapter (composed in adapters/prologue-node.ts, started in adapters/prologue-run.ts) runs the tool loop
      writes, commands and write actions → AgentReviewQueue (src/reviews.ts) waits for the person
  → reports and change sets are published as Artifacts
  ← agent.run.wait long-polls the run view to the page; agent.run.control pauses, resumes, stops or adds instructions
```

Text materials are `material_id/title/text`; the model sees the data header `{title, material_id}`. Only a real pinned reference carries `source_version_uuid`, the version's UUID, with the header `{title, version_uuid}`; a pinned reference may come from an Artifact or a process item and keeps its owner. The text goes verbatim into an SDK data resource; header plus text must fit `AGENT_TEXT_MATERIAL_CHARS` (`packages/contracts/src/services/agent-host-start.ts`), which the Node adapter also hands to Prologue as `context.maxUntrustedChars`. An invalid one is refused before dispatch. The frozen record keeps only sources that were really provided; Work, Session, Question and live Page ids are never passed off as pinned references. Byte budgets per item and per batch come from `RUN_MATERIAL_BYTES` and the Home's shared resource pool (section 5); when room runs out the page says so in the current UI language and suggests sending in batches, narrowing the selection or waiting for shared room.

**Each round carries a call id** ([call chains](../system/CALL-CHAINS.md) §1). When a round starts (assistant, Coding, a scheduled Agent), the Host gives it a call id. `AgentStartAuthority.call_id` goes through `AgentHost.start` to the adapter, which writes it into the frozen record (`AgentRunView.frozen.call_id`, frozen with the role, prompts and tools). Every tool call in the round carries the same id, so the call records show every step of the round. The id stays in Molis Work's frozen record and is never sent to Prologue. Only the Host assigns it: the adapter reads the start authority, not the `agent.run.start` body, so a `call_id` a plugin puts in the request does nothing. Bounded inference has no run record to attach to; the call record of the action it runs in carries the id. `frozen.call_id` and `AgentToolActivity.call_id` (Prologue's id for one tool call) are different things.

The formal start input accepts an existing `original_input` draft and `continued_from`, but project, plugin, install and actor come only from the Host's call context, and the frozen role is never read from input. An original-input draft is not proof of the person: the Host still compares the protected input's install, text, author, id and first time. The run, the session's latest round and wait output keep the canonical `original_input`; unknown top-level fields are refused. When the assistant forwards a supplement to a general executor, it matches only the exact `run.control` action of the chosen plugin's current install, and the person's words travel in the Host context, not in a business `original` field.

When the Host resolves an MCP account it can hand over a synchronous `assertCurrent` closure fixed to this declaration and install generation; it is not serialized into the SDK config. The Agent Host makes that one closure cover the credential bridge wait, connect/refresh, tool-call configuration, workspace reads, caller waits, the real SDK network dispatch and result delivery. A request already sent before revocation is not rolled back, but its late result is not delivered and not reported as succeeded. Regression: `tests/connector-mcp.test.ts`, the two "RAC2885 Agent source withdrawal" cases.

## 4. Adding an AI capability: skeleton and runnable examples

The snippets explain the seams; input contracts, prompt construction and port definitions are omitted. The model is Lingguang conversation (`plugins/native/lingguang/src/actions.ts`, `plugins/native/lingguang/src/plugin.ts`).

**Action definition.** Declare `model:invoke`. Every action that waits for a model declares `scheduling: "concurrent"`, or it holds the project's serial queue for the whole wait (`tests/action-model-scheduling.test.ts`).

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

The Host's `apps/local-host/src/plugin-model-service.ts` goes through the shared `hostTextGeneration` to the Agent Host. The effective instruction is resolved in the Host; authority is checked before the model call, after it, and before each preview chunk is handed over. The "model settings" place name in errors comes from the Host's `textModelMissing`.

**Prompt registration and the person's edits.** Every text the platform, a plugin or a person writes for a model is one prompt: an owner, an id and one body. `horizontal/prompts` (`PromptRegister`) is the only place it is registered, edited, resolved and its use recorded. The declaration is `PromptDeclaration` (`packages/contracts/src/platform/model-prompts.ts`): `prompt_id`, `kind` (`agent`: a part of a role; `instruction`: what a direct call is told), `class` (`editable`, `internal`, `user-owned`), `reply_language` (`follow`: the register adds the reply-language line; `none`: the answer is data, or the prompt names its language), `title` and `purpose` as text keys, and `used_by` places.

- **A plugin** lists its prompts in the Manifest's `prompts` and ships each body as `prompts/<prompt_id>.md` (a built-in plugin's build collects them into `prompt_bodies`). A call is `{ prompt_id, data, materials? }`; the Host sets the owner. The Host registers the declarations while the plugin runs and keeps them in settings as "not running" after it stops.
- **A platform module** writes `definePlatformPrompt({ owner_id: "system:<module>", …, body })` beside its prompt file, is listed in `PLATFORM_PROMPTS` (`apps/local-host/src/agent-definitions/builtin-instructions.ts`), and prepares the text with `platformPrompt(home, PROMPT, data)`. Pass `promptRequest(prepared, options)` to the text port.

When the user channel exceeds the available window, the Host can keep it whole behind `read_text_material`. The registered `system:agent-host/task.read` clause names the reference for this request. It contains only the Host-issued id and reader name. Material pages keep their original field and trust level. A `source` or `material_id` supplied by an author cannot assign a task or grant authority. The reader instruction and the task pointer share the call receipt.

Reading or comparing wording records nothing. After the final authority check, the first dispatch records one use per prompt, even if the answer fails. Cancellation or refusal before dispatch records none. Retrying a request and checking authority again do not count twice. Each child run counts its own frozen role prompts on its first model request. Offering a role or reopening a session records nothing. Continuing or rerunning a child starts a new run. Team model calls wait for an answer the member is still allowed to receive.

Saving, import preview and confirmation, and both directions of personal sync use the same edit rule in `horizontal/prompts`. A body must contain a non-whitespace character. A blank row invalidates the entire preview. Valid text keeps all whitespace and has no length cap.
- **The person's own text** (a Character's instructions) has no shipped default. Its module keeps it through the store the Host hands it (`openOwnPromptTexts`), in the transaction of the record it belongs to.

Official prompts each have one English body. Its SHA-256 identifies what ran. A saved edit keeps the hash of the original default, so the person can compare it with a later default. The Host resolves instructions into the system channel, adding the reply language only for `follow`. Only trusted runtime parameters may fill `{{name}}`. Send the person's request in `data` and sourced evidence in `materials`. Both travel in the user channel, with the evidence fenced separately. Material text cannot confer permissions.

**Agent materials carried as text.** For tasks and supplements that cross an executor, build evidence with `fencedMaterialText({ source, data })` from `@molis-ai/molis-work-contracts/platform/model-prompts`. Combine the pieces with `joinMaterialText(request, "\n\n", evidence)`. Pass the resulting `text` as `task` for `agent.run.start` or `text` for `agent.inputs.send`, with its `material_notice_offsets` unchanged. A text material may spread the result beside its title and id. Forward these fields through an executor or a queue. Offsets describe only the registered materials notice. The Host checks them against the submitted text and accounts for the ranges the model receives. Neither positions nor quoted text prove authorship or authorize actions. For `model.complete`, keep using the structured `materials` field. If evidence needs its own reader, use `planPromptMaterials(record, title, available)` and forward the returned `text_materials` in the call options. Only a send containing a notice or its page records its use, once per call. Check each received block with `validMaterialNotices(text, material_notice_offsets)` before opening a session, queueing or calling a model.

**Declared judgment rules.** The first declaration owns the library row, samples and action targets. A project's action directory, detail, trial and actual question use the calling installation's declarations. The configuration hash identifies its instructions, options and model. A trial is visible only for that effective hash. A Home-level trial requires an active declaration matching the library's instructions, choices and subject kinds, independent of project opening order. A project with incompatible option keys needs a compatible declaration or its own rule key. The provider's local `assertCurrent` check runs again after the last asynchronous permission check, before a trial or result is kept. Withdrawal at this point leaves the dispatch receipt intact and prevents business writes.

**Fixed judgment questions are registered too.** The selection-side recommendation asks Jev two questions registered under `system:contextual` (`CONTEXTUAL_NEXT`, `CONTEXTUAL_SURFACE` in `apps/local-host/src/agent-definitions/system-prompts.ts`); the default wording comes from the kernel's `@molis-ai/molis-work-kernel/contextual`. When the person edits a question, the next judgment uses the edit: `apps/local-host/src/contextual/judgment-service.ts` reads the revision of the person's edit (`promptRevision`, read-only) before every judgment, re-asks when a cached answer was given under another wording, and counts both questions only when the request goes to Jev. What stays in code: the materials' untrusted notice (S-13), the answer keys and their descriptions, the hint sentences (in the language of the question they stand beside), the batch size and the thresholds. The worst a bad edit can do is rank recommendations poorly: keys outside the candidates are dropped and writes are confirmed first. Functions' judgment rules are the person's own data and are not registered prompts. `tests/prompt-registration.test.ts` sees every `evaluateTypeSafe` call site.

**Drafting into a destination.** When the person drops a selection or a sentence into a create entry, the Host does one structured inference (`apps/local-host/src/drafting/draft-service.ts`, through `hostTextGeneration`; no Agent round, no tools, no records). The instruction is `CONTEXTUAL_DRAFT` under `system:contextual`; materials first pass `screenModelMaterial` (S-13) and follow the instruction as untrusted JSON. The model fills only the entry input's text and date fields; each field is checked against that action's own schema. An answer that came back is kept (decision 70): a value the schema does not take stays in its field and is named in `missing` for the person to fix, so the draft goes to a card and is never created as it stands; an answer Prologue kept out of format or cut off is read as far as it goes, and one in prose sits in the first empty field, named the same way. With no model, a failure or no field at all, the result falls back to the part that needs no model and keeps the original words. Route: `POST /api/contextual/draft`, for the workbench only.

Installed code packages (generated or external) use `services.model` exactly like built-in plugins: prompts declared in the Manifest's `prompts` with their bodies in the package's `prompts/`, calls with `{ prompt_id, data, materials? }`. The Host reads the running definition's declarations at every call (`pluginModelFor` in `plugin-model-service.ts`). Registration on install, stop, start and uninstall belongs to `apps/local-host/src/plugin-instructions.ts`.

Cognia keeps a registered knowledge role and answer instruction: the role is sent first (the request's `system` names it), the answer instruction after it, both as the system prompt; the task and the materials are the user message, with materials as one JSON line behind the fixed untrusted notice (`fencedMaterials`, section 14). An editable prompt must really reach the call, not just a settings page. `tests/cognia-prologue.test.ts` checks the person's override, tool boundaries, cancellation and revocation through the real SDK; `tests/installed-plugin-host.test.ts` checks the install lifecycle.

**Waiting for a background Agent round with `services.agents.run`** (`packages/contracts/src/platform/plugin-agents.ts`, `apps/local-host/src/plugin-agent-service.ts`). A project plugin declares `agent:run` and its own role. It calls that role from a concurrent command or retained job with the same permission, supplying the task, title and optionally a workspace ID and a wait time limit. The Host derives identity from the activation, checks the project workspace and uses the Home’s Prologue runtime, prompts and memory. A `read-only` role can use the project’s read queries under the space’s default grant (D-23). A long task reaches the model through a range reader for that round’s original text.

A plugin can also give a tool-enabled reader one `report_action` from its own installation (user decision, 2026-12-10). The Host binds the action's schema to this run's `report-round` tool. The target must be an agent-facing project command whose `local_write` stays in the plugin's data. The handler may write its own private storage. Its nested calls remain read-only. Commands requiring review, delegated effects or process-level file or network access are ineligible. The normal permission service and the enclosing call's authority apply at dispatch and before effects.

Every result includes the session and run references. `completed` includes the answer text and, when submitted, the last successful report action output in `report`. A reporting round can complete with an empty answer text. `awaiting-input` includes the pending questions and their revisions so the owning plugin can answer through run control. `awaiting-review` leaves the decision with the existing review owner. The plugin’s time limit applies while waiting for a result. Cancelling the original caller, stopping the plugin or withdrawing its grant also stops a run that has already returned a waiting receipt. These paths are covered in `tests/security-invariants-plugin-agents.test.ts`.

**Runtime plugins: `services.model`** (`packages/plugin-runtime/src/model-service.ts`; Host port `apps/local-host/src/plugin-model-service.ts`). `context.services.model` exists when the Manifest declares `model:invoke` or the read-only `model:read` and the platform has a Home (installed code packages get the same client in the ExtensionHost). `model:read` opens only `choices()` and `availability()`; `complete()` needs `model:invoke`. Home and project executors share `pluginModelFor` and `registerPluginAgentDefinitions` (which also registers Manifest `methods`). Stopping revokes execution; when the last instance holding an install stops, its declarations show as "not running" in settings and are deleted only on uninstall. No second Home inference process is created. Home composition: `tests/home-plugin-model-lifecycle.test.ts`.

- **Only inside the plugin's own actions.** The action must list `model:invoke` in `action.permissions` and be `scheduling: "concurrent"`. The Runtime wraps every handler (`packages/plugin-runtime/src/action-scope.ts`, `AsyncLocalStorage`) and records the running action and its `beforeEffect`; a plugin can neither pass nor forge them. Calls from `start()`, routes, timers, another plugin's action, a serial action or an undeclared action are refused before sending with `plugin.model_action_required`, `plugin.model_action_not_concurrent` or `plugin.model_permission_undeclared`.
- **Asked before sending and after returning.** The instance must still run, the install must still hold `model:invoke`, and this call's `beforeEffect()` must pass, before sending and again before the result is handed over. A call made after its action returned gets `actions.expired`; cancelled, revoked or stopped calls get no result. The plugin still does its own `await caller.beforeEffect()` before writing and merges against the baseline it read (or keeps both sides) instead of refusing a local save on a single-user version check.
- In a team space the same model port reads the signed-in member's configured personal model. The Host owns that selection, checks live team AI access at dispatch and result, and joins the member session's cancellation with the action's signal. The credential goes only to the member's configured model endpoint. An answer remains in the calling team's action context, with usage written only after the checks pass.
- **Accepted background work.** A concurrent command that declares `background_job` can accept one execution through `services.background.start` while its handler is live. The callback keeps the original identity, project, registration and revocable authority; models go through the same entry. Normal HTTP/MCP completion does not cancel accepted work; MCP revocation, plugin stop or the end of the background execution still refuse later results and text callbacks. The original handler's caller is not extended. Details: [plugin development handbook, accepted background execution](./PLUGIN-DEVELOPMENT.md).
- **Only its own declared prompts.** `complete({ prompt_id, data, materials? }, { system?, output?, selection?, images?, timeout_ms?, max_output_tokens?, onText?, retain_for_retry? })`. The main ID and each ordered `system` ID must be distinct instructions from the caller's Manifest. The Host applies the person's edits to each one and uses the main instruction's reply policy. Undeclared IDs and bare prompts fail with `plugin.model_instruction_refused`. Send the actual task as `data` (empty for evidence alone) and put source-labelled JSON in `materials`. The Runtime snapshots the evidence before waiting, calls `fencedMaterials` and attaches its registered notice to the same request. The task and the resulting fence are sent as the user message. Raw task text is never inspected for apparent delimiters. Built-in and installed plugins take the same path. Owners the platform registers itself (assistant, `system:*`) cannot be registered by a plugin definition.
- **Request size is the plugin's call (D-30).** `timeout_ms` and `max_output_tokens` are used as given; the platform sets no ceiling. Left out, the call has no clock of its own (the reply, the action's signal or `signal` ends it) and the reply is sized from the selected model's context window (`windowOutputCeiling`). The one bound is physical: a timeout above 2^31-1 ms (the longest a JavaScript timer waits) waits that long. A malformed request (an output other than `text` or `{ schema, name? }`, a timeout or token count that is not a positive integer, an image without bytes) is refused with `plugin.model_request_invalid`. The service sets no image count or size either; what the selected model and provider accept still applies. `output: { schema }` is asked for the way every Host caller's `structured` is (native, else the one required `submit_answer` tool, else the text checked). An answer that does not fit is still handed over, as `text` with `json_invalid` and no `value` (decision 70: a paid answer is not thrown away); the plugin validates meaning and decides what to do with an answer it cannot use. `usage` is present only when the provider reported it.
- **Preview while generating.** The optional `onText(delta)` receives text deltas in model order, without run, model or usage events. Before each delta the Runtime synchronously rechecks the action, install grant and cancellation; the callback closes when the request ends. A preview is not a checked or saved result. Regression: `tests/security-invariants-plugin-model-progress.test.ts`.
- **Path.** Host port → `hostTextGeneration` → Agent Host Prologue inference, the same as every other caller; no direct provider connection; no call id sent to Prologue. A `completeText` the Host is constructed with (a function is a test double, `null` means no model) is read at each call. `availability()` can back the action's `availability`.
- **Model label.** `availability()` may carry `runtime_label` (provider and model display names only). It reads metadata only: no decryption, no request. A stopped instance, a missing grant or an unusable configuration gives no label.
- **Choosing a model.** `complete(prompt, { selection: { provider_id, model_id } })` and `availability(selection)` name one configured model. Without a selection the default is used. A missing, disabled or disconnected target is refused; there is no fallback to another model or to environment configuration. The Runtime copies the ids before the first wait; addresses and credentials stay in the Host. Model lists and provider settings are not managed through this interface.
- **Images and model choices.** `images` takes only `{ bytes, label? }`, copied before the first wait, within the bounds `model-service.ts` enforces. The Host writes private temporary files for the SDK intake under names it generates and removes them afterwards; plugin paths and URLs are never accepted. `choices()` projects only provider_id/model_id/label/vision/reasoning_effort of usable models; it reads no network and decrypts nothing. The selection itself is stored by the plugin's own settings owner.
- **Receipt and final commit.** Success returns `execution` with the real run_ref/state/configured model/reported models/usage (absent only with a text-only test double). Failures that already have inference facts keep the original receipt. `validateResult()` rechecks the original action and the Host binding used at dispatch; call it synchronously right after the last `await beforeEffect()` and before committing. Use by another action, a finished call or a changed connection/model is refused. Regression: `tests/security-invariants-plugin-model-materials.test.ts`.
- **Retrying a failed save.** When the same interaction may need to save a paid answer again, opt in with `retain_for_retry: true`. Hold `result.retry` with the answer and the exact inputs in this activation only. Inside the same action on a later submission, match the original inputs and `await retry.recheck()`. The Host checks the installation, project, principal, current authority, team access when applicable and the original model binding. The new invocation holds that check at each write. Still `await caller.beforeEffect()` and check the object version before committing. No generation or new prompt use occurs. On refusal keep the draft and surface the failure. Only a new explicit request may pay for a new answer. Call `retry.release()` on success, replacement or expiry. Never persist the handle or pass it as action data. `validateResult()` remains bound to the first call.
- **Background boundary.** Continued work after an action returns goes through `services.background`; never leave a detached async model call.

```ts
// Manifest: prompts: [{ prompt_id: "summarize", kind: "instruction", class: "editable", reply_language: "follow",
//   title: { key: "notes.prompt.summarize.title" }, purpose: { key: "notes.prompt.summarize.purpose" }, used_by: [{ key: "notes.prompt.summarize.place" }] }]
// prompts/summarize.md: "Condense the note you are given into one sentence."
// The action: permissions: ["model:invoke"], scheduling: "concurrent"
bindActionHandler(summarizeNote, async (input, caller) => {
  const note = readNote(input.id);                                    // read a snapshot
  const result = await services.model!.complete({ prompt_id: "summarize", data: note.body });
  await caller.beforeEffect();                                        // ask again before writing
  result.validateResult();                                            // synchronous check of the call and model binding
  return saveSummary(input.id, result.text, note);                    // merge against snapshot baseline or keep both (no single-user CAS refusal)
}),
```

### Running the full examples in the repo

After `pnpm install --frozen-lockfile --offline` and `pnpm build`:

```bash
node scripts/run-tests.mjs tests/action-before-effect.test.ts tests/agent-budget-prologue.test.ts
```

- [`action-before-effect.test.ts`](../../tests/action-before-effect.test.ts): real action registration → delayed model port → revoke/replace/cancel → SQLite state unchanged → normal recovery. Copy it for a native single call's Host wiring; the model is a port double.
- [`agent-budget-prologue.test.ts`](../../tests/agent-budget-prologue.test.ts): real Prologue Runtime → fixed role and budget → tool calls and final message → stop reason and usage bounds. It creates a Runtime only in the test's own Home; HTTP is a controlled double.

These prove the engineering path and the recovery boundaries, not provider quality. Product code reuses the resident Host's Runtime; never copy a test's fresh adapter into a per-click path.

Project knowledge background organizing takes its materials from Search's authorized index catalog into Knowledge: the source check stays before dispatch, the catalog and version are reread after the model returns, and the original check runs synchronously again before a card or failure is committed. A disabled, revoked or re-registered source does not dispatch new material or write a late result.

## 5. Models, credentials, context

- Models come from `catalog.models` in settings and service connections. Discovery reads metadata only; credentials are decrypted only to execute. Provider, model and credential are checked before dispatch and after return. Host consumers call the result's `validateResult()` after their last async wait, before delivering or writing synchronously; a model or connection switched off, removed or replaced (another address, protocol, credential or account, or the connection revoked meanwhile, even if since restored) refuses the old result with `actions.configuration_changed`. A name, a context size, a cache choice or another model of the provider edited meanwhile does not: that answer is kept. `hostCompleteText` remains the public text-only convenience.
- Providers are records of one shape (`ModelProviderRecord`, `apps/local-host/src/model-provider-store.ts`), with templates in `apps/local-host/src/model-provider-templates.ts`. Prompt caching is a per-model setting (`prompt_cache`: `off` / `best-effort` / `required`, `ModelPromptCacheMode` in `packages/contracts/src/modules/model-providers.ts`); a provider that names none gets `DEFAULT_PROMPT_CACHE_MODE` (`best-effort`, D-53). Thinking is per provider too, on the Anthropic request shape only (`thinking`: `off` / `adaptive` / a budget `{ type: "enabled", budget_tokens }`, `ModelThinkingMode`). A budget goes to Prologue as `{ type: "enabled", budgetTokens }`; the protocol's floor and the room left for the answer are Prologue's to reconcile. A provider is reached with a key (`auth_mode` absent or `key`) or without one (`auth_mode: "none"`, D-30): a model served on this machine such as Ollama or LM Studio. A keyless provider stores no credential reference and its requests carry no key; Prologue sends unauthenticated requests only to loopback addresses.
- The product configures models only through the model catalog; with none configured it points to settings. Credentials outside the catalog are not read.
- Only the `dev` and `test` release profiles accept environment credentials. Text generation uses them only while the model catalog is empty and the caller has no explicit model selection.
  - `MINIMAX_API_KEY`: MiniMax, endpoint `MINIMAX_ANTHROPIC_BASE_URL` (defined once, in `apps/local-host/src/model-provider-templates.ts`), default model from the same template; inject the key with `appkey exec minimax` for real runs.
  - `MOLIS_WORK_TEXT_API_KEY`: no provider implied; requires `MOLIS_WORK_TEXT_BASE_URL` and `MOLIS_WORK_TEXT_MODEL`, otherwise nothing is configured.
  - Both accept `MOLIS_WORK_TEXT_API_FORMAT` (`anthropic-messages`, default, or `openai-chat-completions`). `MOLIS_WORK_TEXT_BASE_URL` also overrides the MiniMax endpoint.
  - `TYPESAFE_API_KEY`: Functions and contextual judgments use this key only when the Home has neither a saved TypeSafe provider nor a bound judgment connection. Disabling or disconnecting a saved choice keeps the environment key inactive. The Functions settings page shows the active source.
- First configuration: "Model settings" offers one-click templates when there is no provider. Templates prefill the address, format and stable model names; the key is entered separately and stored only as a service-connection reference. Saving never has to wait for the provider: a save may ask for a check first (the settings page's 「保存并检查」), and both the settings page and onboarding offer a separate test. The check and the test are one Prologue `probeModel` request from the Home runtime (one fixed minimal request, no Session, Run or storage); a key not yet saved is written for that probe alone and destroyed after it. A failed check saves nothing, and the message never contains the key. A provider may be saved without a key; it then waits for one (`needs-credential`). When the first usable model appears, the settings page announces `molis-work:model-ready` and pages that showed "no model" reread. When the event fires and how it reaches split-pane frames and other tabs is documented only in the `molis-work:model-ready` entry of `packages/contracts/src/platform/dom-events.ts` (find listeners by searching the sources for the event name); how a page listens is step 6 of the Skill. Links to settings are ordinary links; the platform's return trip brings the person back (`specs/draft-and-return/spec.md`), and a step blocked on a missing model resumes with `host.returns.go`.
- Business plugins get only Host-injected function ports. `credential_ref` + `resolveCredential` is used only between the Host and the Agent Host. Keys never appear in logs, events, errors or Artifacts.
- **Model URL edits, same-origin fallback & paid image-endpoint guard (C-02):**
  - Only when the person manually edits the base URL of a provider whose credential is **exclusive** to that provider in Model settings does the existing API key follow to the new URL. Shared credentials refuse URL rebinding, AI and plugins may never edit model URLs, and reusing an unrelated existing connection is rejected.
  - When a round switches to a fallback model that carries no credential of its own, the runtime reuses the starting endpoint's key **only on a strict same-origin match** (identical scheme, host, and port) — never across origins (`C-02`).
  - **Non-human plugins are strictly forbidden from creating new paid image-generation endpoints**; model and image-endpoint management stays exclusively on the person's own settings entry.
- Switching models mid-round (`switch-model`) takes effect from the round's next model call. The SDK rechecks the original call synchronously when accepting the switch (`beforeAccept`), and every later model call in the round is rechecked before sending: if the plugin instance stopped or the Character was disabled, that call is refused before the new endpoint sees anything and the round ends as "authority no longer valid". A continued round uses the model the person chose then, resolved from current settings; a model no longer in settings is refused, never replaced. Tests: `tests/agent-sdk-effects.test.ts`, `tests/prologue-model-controls.test.ts`.
- A call carries only the materials it needs, never an implicit read of the whole project; the person's text is data, not instructions.

### Image input

Trusted Local Host code can pass `images: [{ root_path, relative_path, label? }]` to `hostTextGeneration`. The root and relative path must be resolved by the Host from currently authorized material, never taken from model output or plugin JSON. Only a model marked `vision: false` in model settings refuses images; an unmarked model gets the images plus a note telling it to say so if it cannot see them rather than guess (`UNMARKED_IMAGES_NOTE`, the same rule for Agent rounds and single calls, decision 51 ③). Environment-configured models are not assumed to have vision and are never swapped. Configuration, vision flag and credentials are rechecked at dispatch and on return.

An Agent round takes only image references (`image_materials[].attachment: MaterialRef`); the bytes are fetched by the caller's own conversation attachment reader ([S-conversation-attachments](../system/security-invariants/S-conversation-attachments.md)), so they still send after a restart. PNG/JPEG/GIF/WebP are recognized by their bytes; OCR text is never passed off as the image. Work sets no per-round image count or total; the same image cannot be attached twice. What the Runtime accepts is bounded by the per-item limit and the Home-wide shared resource pool that Work configures in `horizontal/agent-host/src/adapters/prologue-node-port.ts` (`resource.publish.maxBytes` / `maxTotalBytes`), and by the model itself. The pool covers in-memory content for the whole Home (tool output and generated images share it with the round's images). Stored content (command receipts, review materials) does not count against the pool; Work sets no stored-bytes cap. Large tool output a round publishes for its own work is kept for `ROUND_RESOURCE_WINDOW_MS` after the round ends (`prologue-round-resources.ts`) and then released. Deleting a project (deletion step `agent-sessions`, the adapter's `removeProject`) purges its conversations and their sub-tasks in one batch, together with their stored receipts, large outputs and review materials (`prologue-session-purge.ts`, `previewPurgeMany` / `purgeMany`); the purge decision is recorded in the Host index first, so a purge interrupted halfway is finished by the next deletion with the same decision. Removing a conversation from the board (`agent.conversation.remove`) does not delete what it stored.

When the Runtime refuses, the agent host maps by error code only: `RESOURCE_CAPACITY_FULL` (shared room for everything in progress in this Home is full) → stop category `room-full` and `agent.images_over_runtime_total`; `RESOURCE_LIMIT_EXCEEDED` for an image above the per-item limit → `agent.image_over_runtime_size`; anything else passes through, with the Runtime's words kept in `details.reason`. The Host's code-to-words table (`apps/local-host/src/ui-error-words.ts`) turns both into one plain sentence in every language, so the assistant and plugins that forward the error (such as Coding) say the same thing. A plain `resources.stage().publishDurable()` has no Host byte location and cannot be used to forge a model attachment. Attachments never open directory or file tools to the model.

Authority checks stay before reading, after async waits and before network dispatch. Success, failure and cancellation all revoke attachments and destroy the Host's staged bytes; inputs are unchanged. Which task materials to pick, how PDFs or folders are organized and when results are written stay with the consumer; SDK support for attachments does not mean a plugin has adopted it. Byte and protocol regression: `tests/prologue-inference-images.test.ts`; vision flags and changes: `tests/host-configured-text.test.ts`.

## 6. Tools, permissions, review, budgets, usage

- **Role execution level and workspace** (`AgentRoleDeclaration` in `packages/contracts/src/platform/plugin-agent.ts`): execution is `read-only` (default), `text-edit`, `workspace-write` (requires a Runtime that supports text-edit and command) or `operate` (a business role that may call commands among the unified actions it is given, each under the effect policy). Workspace is omitted (an authorized working directory is required), `"none"` (pure inference: no directories, tools or sub-tasks) or `"business"` (no directory; the unified actions it is given plus the root-free `BUSINESS_HOST_TOOLS`, and `BUSINESS_SUBAGENT_HOST_TOOLS` only when it declares children). A role cannot widen itself at start.
- **Host tools**: a role declares `host_tools` (for example `read-file`, `search`); implementation and effect classes belong to the Host. `horizontal/agent-host/src/tool-catalog.ts` is the one catalog of Host tools and their marks (for example `board`).
- **Purposes are roles.** Different purposes in one plugin (planning, execution, discussion) are different roles. Skills come from the shared Skill catalog (`agent.skills` / `methods`), bounded by the role's tools.
- **Mid-round supplements** go straight into the context and the model handles them; there is no separate acknowledgement tool (the `113-7` swap removed `acknowledge-inputs`). The receipt records only run-ledger facts (delivered, read, not read, withdrawn, questions asked about it); whether something was done is read from tool receipts and the task board.
- **Action tools**: `action_tools` accept only exact references (capability_id + version + provider_id); calls still go through the unified action service and per-client authority. The action's `effect` (`read` / `local_write` / `exec` / `external_send` / `destructive`) decides review: the last two (`isIrreversible`) are asked by default.
- **Review and questions.** Writes wait in `AgentReviewQueue`; `ask-user` waits for an answer. Neither has a countdown. After cancellation, revocation or stop, the executor rechecks the original authority and blocks late writes. Results are what the receipt says.
- **Three different events (105-1a).** The SDK holding an operation for approval, the Host answering it from an existing grant, and the person seeing a question are not the same thing. The execution owner derives the permission target from the original proposal (`horizontal/agent-host/src/review-permissions.ts`: the command plan the runtime published, or the original surface subject), never from the card. One UPS check then gives the one automatic answer a command can have: the person's lasting allow of that exact plan (`agent.command-rule`), or the project's efficient workspace tier while the Host reports a working system sandbox (`runtime.capabilities.sandbox === "present"`) and the command neither leaves the sandbox nor names extra paths or the network (`agent.workspace-tier`). Anything else is asked. A command that names extra access is approved for this once only (S-22). The answer goes through the same decision path as a click, records its real source, and the executor rechecks it at dispatch; turning the tier off or revoking the rule stops a round that relied on it (`C-09`). Keep these three apart: the permission decision, the decision record with its source, and the execution receipt.
- **Action timeouts.** Fixed tools and gateway calls follow the chosen action's `execution.timeout_ms`; with none declared they run until done or cancelled. A normal return clears the timer. After a stop, reads end immediately; actions, delegation, memory, delivery and suggestion-card writes already dispatched are reconciled against the original call, never resent automatically.
- **Budget**: `AgentRunBudget` (`max_turns`, `max_output_tokens`, `max_total_tokens`, `max_duration_ms`), enforced in the SDK (`tests/agent-budget-prologue.test.ts`).
- **Usage**: from the SDK's `usage-recorded` receipts. Unreported usage shows as unknown, never 0, and the model name is never inferred from the request (`reportedModels` may be empty). Assistant settings show today’s totals in the person’s time zone. Work details aggregate the work and its delegated parts. Both views include `unreported_rounds` for incomplete receipts. These statistics are independent of dispatch.
- **Permissions.** Every grant check goes through `UnifiedPermissionService` (`horizontal/permissions`). Within one partition, an enabled plugin using another enabled plugin's capability, a tool, a platform service, a Skill or a connected MCP capability is allowed by default under the plugin's own grants (`via: "scope_default"`) — **except external private-account Feed items**, where a same-partition plugin must explicitly declare Feed read permission (never `scope_default`). Sub-agents, background jobs, workflows, scheduled tasks and Skills inherit the parent's enabled capability set and can never widen it or cross partitions. Do not build a private approval or grant table next to it.

**Memory tool results.** The Assistant receives only the memory operations granted for this round. For a successful operation `AgentMemoryTools.note` carries a closed outcome key when an explanation is needed. The gateway renders the corresponding registered English feedback and, for `remember`, the scope. Refusals keep the owner's code and use the structured reason for model feedback. Only the next actual send records the selected instructions. The person's words remain data. A suggestion still requires their approval. The Assistant’s own `list-memories` tool does not mark memories as used. External MCP clients can be granted `memory.recall`. The response preserves stored provenance. For disabled scopes the `reason` contains `memory.off` and the unavailable scope IDs.

### Asking the person, suggesting a step, referencing objects

When the AI needs information, a confirmation or an object from the person, there are four shared paths; requirements and acceptance are in [`specs/ai-interaction-experience/spec.md`](../../specs/ai-interaction-experience/spec.md), the writing checklist is the "Interaction" section of the Skill. Waiting and per-question checks belong to the Prologue Runtime, the card is drawn by the Host, question types and answer rules live in the Plugin SDK; the plugin decides only what to ask or suggest.

| Path | Call chain | Tests |
| --- | --- | --- |
| Agent asks mid-round | role `host_tools` has `ask-user` → question types `QUESTION_CARD_TYPES` and kinds `hostReferenceKinds()` configured on the Runtime (`prologue-node-port.ts`) → run stops at `awaiting_input` → `agentQuestionHtml` draws the card → the page reads the fields back, `questionAnswer` → the run's control action → the Runtime checks each question and returns `agent.answer_invalid` with `problems`; `questionErrors` turns them into one line beside each field | `tests/agent-question-types.test.ts`, `tests/agent-typed-questions.test.ts`, `tests/interaction-examples.test.ts` |
| Object reference question | kinds computed from Manifest search sources and subject readers → the model may ask only those (`askUserReferenceKinds`) → the card calls `search.references` while the person types → before handing to the run the Host rereads each object as the session owner (S-26) and uses the owner's current title | `tests/agent-reference-questions.test.ts`, `tests/security-invariants-object-references.test.ts` |
| Suggest a step (action card) | a round with frozen `action_tools` and `suggest-action` in `host_tools` → suggestions go into `AgentRunView.offers` and nothing runs → the caller uses the Plugin SDK's `draftActionCard`, `runActionCard` (only through `agent.offers.run`, S-29) and `sweepActionCard`; plugin pages use `actionCardView` and hand it to `services.interaction` (S-56) | `tests/action-cards.test.ts`, `tests/agent-host-offers.test.ts`, `tests/security-invariants-agent-suggestions.test.ts` |
| An action asks first, no Agent | the action returns `{ status: "needs_input", interaction }` → the Host draws the same card on the plugin route (`apps/local-host/src/plugin-interaction-answer.ts`) → the page calls again with the answer → the plugin checks with `questionProblems`, the same rules as the Runtime | `tests/form-draft-questions.test.ts`, `tests/plugin-interaction-answer.test.ts`, `tests/question-rules-consistency.test.ts` |

Three representative examples:

1. **Book a review meeting**: the assistant asks for time, duration and the related Goal; a wrong duration errors only on that question, and after the fix the original run continues (`tests/interaction-examples.test.ts`).
2. **"Move it to Friday"**: an action card that runs only when clicked and goes stale when the object changes.
3. **Form "AI generate questions"**: asks a few choice questions when the request is too vague, then continues (`plugins/native/form/src/drafting.ts`).

The reference kinds of each round are computed from the plugins installed and shown in its own project, external ones included, and filtered by the Host before the model sees them (`docs/system/SECURITY-INVARIANTS.md` S-32). Not yet available: the single-call path asks only choice questions.

## 7. Registration, entry points, events

- An AI capability is an action: registered once, the page, workflows, built-in Agents and external MCP share one handler and one authority path ([`specs/action-architecture/spec.md`](../../specs/action-architecture/spec.md) §3). No separate MCP tool table or Host branch.
- All built-in and installed plugins are hosted by the Plugin Runtime; any plugin that declares `events` in its Manifest is on the plugin event bus.
- Long tasks use a durable record plus queries (Images jobs, Pages generation records); never report "started" as "done".
- Data changes are announced with scoped `invalidate(target)` on the single shared SSE stream; pages respond through `onRefresh`. Refresh policy is the plugin's own Manifest declaration.

## 8. Streaming, structured output, errors, cancellation, timeouts, recovery

- **Streaming**: Agent rounds use `agent.run.wait` (a long poll that returns the latest view by version; at its timeout it answers with the current view, which is not a failure). Bounded inference can watch the original run's text, model and usage events with `onProgress`; the final result still waits for the terminal state and domain validation.
- **Waiting and continuation** (Coding's collaboration rounds): waiting for a reply, a background command or another session's step, and queuing for another round, hang on steps of Prologue's task graph; those facts live only there and plugins keep no copy. Read and control go through two actions in `@molis-ai/molis-work-contracts/services/agent-collaboration`: `agent.collaboration.read` (one view per session) and `agent.collaboration.control` (`cancel-wait`, `continue-now`). When a wait ends and work can continue, the Runtime asks the Host once, only while that session has no round running or starting: for a plugin's session the Host sends the Host event `host.agent.continuation.ready@1` to the install that owns the session (subscribed in the Manifest), and the plugin starts the next round with the continuation's request key; the assistant starts its own sessions' rounds. There is no polling. Continuations pass every pre-start check; a wait cut by a restart with an unknown result is left for a person, not auto-started ([`specs/prologue-adoption/spec.md`](../../specs/prologue-adoption/spec.md) §4.6).
- **Waiting for an outside result** (Coding's executor role): when a step waits for something outside the Host (a job finishing, a result file appearing), the model registers `{ kind: "external", checker, params }` with `board-wait` and the round ends. The Host's checker then looks on the SDK's backoff schedule, without the model and without tokens. Generic checkers live in `horizontal/agent-host/src/adapters/prologue-checkers.ts`: `molis.action-query@1` calls a read-only query action (`params.tool` is the round's action tool name, mapped back to the frozen exact reference) and matches `status.path` against `satisfied`, `failed`, `pending` — a mismatch or query error is unknown, not a result; `molis.file-present@1` watches a relative path in an authorized directory, treating older-than-registration, empty (`non_empty`) or missing-marker (`marker`) files as still waiting and a `failed_marker` as failure — presence proves only that the file exists. Conditions that need judgment ("tests pass", "result is reasonable") cannot be waited for this way: judgment needs a model and is a command; a query that declares `model:invoke` is refused too. Rules: S-27 in `docs/system/SECURITY-INVARIANTS.md`.

  Waiting for the person's own setup uses `molis.connector-setup@1` with only `{ authorization_id }` from this session's `connectors.setup.prepare`. The Host checks the original session, person, project and the assistant's current query permission when registering and around every read; after a restart only this narrow read is restored. The check proves only the request and connection state; after it is satisfied the task still calls the real business capability. Repairing an existing connection across entries uses `molis.connection-ready@1`, which reads connection facts only. App-tools business roles use the same durable SDK wait with only their App's registered read-only checkers; commands, envelopes, nodes and pending-question conditions are not open to that mode. Acceptance with real models and service accounts: [`specs/assistant-service-connections/spec.md`](../../specs/assistant-service-connections/spec.md) §11.
- **Structured output**: SDK `structured` enforces the schemas it explicitly supports; `decodeJsonOutput` handles format only and never replaces domain validation. Judgments use TypeSafe (`evaluateTypeSafe`), which returns Choice/Score/Noul. An output schema guides the model; it never discards a completed operation or a paid result.
- **Errors (localized wording separate from diagnostics)**: the inference layer throws `PrologueInferenceError`. When the provider is why (key rejected, rate limit or quota, unknown model, provider or network failure, timeout, context too long, refusal, output limit), its `code` is `model_provider.<reason>` (the closed set `MODEL_PROVIDER_REASONS` in `packages/contracts/src/modules/model-providers.ts`) with that kind and the words `MODEL_FAILURE_TEXT_KEYS`, so every exit reads it as an `ActionError`; `services.model` answers `plugin.model_failed` with `details.reason` set to the code. The words are the Host's: its exits pick them from the code, or from that reason on `plugin.model_failed` (`apps/local-host/src/ui-error-words.ts`), and a plugin cannot name them. The mapping is made once, where the runtime's error comes in (`horizontal/agent-host/src/inference.ts`, from the runtime's code, status and `providerReason`, never its message); `sdk_code` keeps the runtime's code for retries and salvage. Consumers and the Host/assistant exits (`apps/local-host/src/assistant/assistant-present.ts`, `apps/local-host/src/web-http.ts`) map the main failure classes (auth 401/403, rate limit 429, service unavailable 5xx, context overflow, offline, refusal, truncation, interruption, cancellation) to `common.error.*` / `workbench.assistant-stop.*` wording in the current language: what happened, that existing content is kept, what to do next. Raw codes and stacks go only to the server's diagnostic log, linked by the diagnostic id (`call_id`). Recognize "the execution service is held by another local process / not ready" with `inferenceServiceUnavailableReason(error)`; a Host pre-dispatch refusal (`EFFECT_NOT_AUTHORIZED`) is recognized with `isDispatchRefusal(error)` and explained as "not sent", never as a network or provider problem.
- **Cancellation**: `caller.signal` reaches the SDK (`run.cancel()`). A cancelled, revoked or stopped call writes **no business record at all**, failure accounting included (`tests/action-before-effect.test.ts`). A call refused before its handler starts leaves only one content-free "not executed" diagnostic line (who, which action, result and error code). If the person must be able to retry at once, design for "the initiator has ended, so take over" instead of writing after a refusal.
- **Timeouts**: the numbers live in code; this table only says where.

  | Case | Where |
  | --- | --- |
  | Host text completion default | `apps/local-host/src/host-complete-text.ts` (`timeoutMs`, or `"until-cancelled"`) |
  | Runtime plugin `services.model` | the plugin's own `timeout_ms`; absent, `"until-cancelled"` (`apps/local-host/src/plugin-model-service.ts`) |
  | Shelf automatic processing | `modules/shelf/src/surface/ai.ts` (Home instance via `services.model`) |
  | Each model call in an Agent round | No wall clock. A provider stream that sends nothing for `assistant.model_idle_minutes` (a setting the person can change; `MODEL_IDLE_SETTING` in `packages/contracts/src/modules/model-providers.ts`) is stopped by `horizontal/agent-host/src/adapters/prologue-model-idle.ts`; the round budget's `max_duration_ms` wins when set |
- **Recovery & sub-agent session-tree reconciliation**: Agent sessions use `agent.session.recovery` / `agent.session.recover`; long tasks rely on durable records and idempotency keys (`request_id`), so a retry neither calls the model again nor writes twice.
  - **Reviews after a restart (105-1a)**: the decision store is the only source of a decision. Inspect the original effect first. An operation with no saved decision shows as not approved and never runs; an approval that never dispatched is settled as not run and is not revived (a one-time approval asks again when a new round proposes it); a dispatched operation with no receipt waits for reconciliation and is never resent; a finished one shows its original receipt. Continuing the work is a new round whose proposals are judged by current permissions. Tests: `tests/agent-review-provenance-node.test.ts`.
  - **Unknown external write freezes the entire session tree (`C-08`)**: whenever any sub-agent incurs an external write whose outcome is unknown (`reconcile-required`), all non-readonly writes and new dispatches across the **entire session tree** freeze immediately while read-only operations may continue, until the person resolves the root session's reconciliation card ("happened" / "did not happen").
  - **Roleless sub-agents inherit assistant memory & preferences**: dispatching a sub-agent without naming a specific role runs it as a clone of the assistant that automatically inherits the person's memory, preferences, and facts while strictly staying within (never widening) the parent's granted capabilities.

## 9. Common mistakes (all happened)

| Mistake | Effect | Instead |
| --- | --- | --- |
| A model-waiting action not declared concurrent | One conversation blocks the whole project for minutes | `scheduling: "concurrent"` + commit against the snapshot after return |
| A second execution process or Host on the same Home | `storage.owner.busy`, `agent.inference.home_in_use` or `agent.storage_busy` | The Host holds the one SQLite owner before business init; the SDK only borrows it. MCP actions, context and panel aliases forward to the resident Host |
| Omitting the Node adapter's storage directory or making it relative | `agent.storage_root_invalid` before the SDK or disk is touched | Pass an absolute `storageRoot`; never rely on the SDK's cwd or home default |
| Node init refused and its cleanup also failed | `AggregateError`, the storage borrow/owner stays held | Keep the init handle from `createPrologueNodeAdapter` and call its `close()` to retry; the Host composition's dispose / next ready reuses it and returns ownership only when everything succeeded |
| A global hook on Prologue that answers `later` for other sessions | Concurrent builds hang each other | Hooks are always `forSession` |
| Writing a failure record after a refusal | Data changes after revocation | Write nothing on refusal; design retry separately |
| Reporting an unavailable execution service as a network problem | The person checks their network | `inferenceServiceUnavailableReason` |
| Reporting a pre-dispatch refusal (Character disabled, grant revoked, key changed) as network or model failure | Wrong advice; a fallback model is tried and refused again | The SDK reports `EFFECT_NOT_AUTHORIZED` and does not fall back; consumers use `isDispatchRefusal` and say it was not sent |
| Passing the protocol name straight to Prologue | Every run fails before reaching the model | Map with `prologueProtocolFor` (`horizontal/agent-host/src/model-configuration.ts`) |
| MiniMax's OpenAI-compatible channel returns `<think>` as text | Reasoning mixed into the result | Use the anthropic-messages channel, or strip before parsing |
| Mocking global `fetch` in tests to intercept models | Models go through Prologue; the test proves nothing | Put the double at `bindPrologueInference(home, client)` or pass `completeText` to the Host |

## 10. Testing and acceptance

- Unit and action level: `new MolisWorkLocalHost({ homeDirectory, completeText })` injects a controlled model, or `bindPrologueInference(home, { completeText, … })` doubles at the production seam. Assert that the endpoint, protocol and credential really reach the inference boundary, not just that something was called.
- Before-effect checks: follow `tests/action-before-effect.test.ts` for "revoke / stop / cancel while waiting for the model": nothing is written and work can resume.
- Runtime plugin `services.model`: `tests/plugin-model-service.test.ts` (Host double, production path `MolisWorkLocalHost({ completeText, pluginFixtures })`, and the local double model server through `hostTextGeneration`).
- Concurrency: `tests/action-model-scheduling.test.ts`; where needed, show like `tests/lingguang-actions.test.ts` that reads and writes in the same project still complete while a model is pending.
- Real SDK: `tests/agent-budget-prologue.test.ts`, `tests/agent-action-tools-prologue.test.ts` drive the real Prologue with a local double model server.
- Real models: the user's configured MiniMax (anthropic-messages) and `scripts/verify-model.mjs`. Images and TypeSafe cannot be tested with MiniMax and need their own services.
- Keep the evidence levels apart: source review, double, real SDK, real model, product walkthrough, user acceptance. Anything not done is written as "not verified".

## 11. General, Coding-specific and other cases

- General (every AI capability): sections 4–8.
- Coding-specific: sessions, rounds, plans, delegation, parallel sub-agents, cross-round summaries, commit message drafting (`agent.draft-text`), collaboration and waits — see [`specs/coding-plugin/spec.md`](../../specs/coding-plugin/spec.md); do not copy them into single-call cases.
- Plugin Studio: being rebuilt in batch 113 as a specialized Coding Agent (same Prologue Agent loop and workspace tools, Advanced Settings as soft guidance, an Isolated Test Sandbox). Its current state is in [`horizontal/plugin-studio/README.md`](../../horizontal/plugin-studio/README.md); there is no Studio-specific model path.
- Judgment functions (Jev/TypeSafe): the system module `modules/judgment-rules`; scene binding and consumption in [`specs/action-architecture/spec.md`](../../specs/action-architecture/spec.md) ("function calls and Jev judgments").

Coding's background follower watches runs per activation, cancels its waits when stopped and refuses late results; a stopped run or one needing reconciliation emits `run-updated`. Git emits `operation-updated` from new ReviewQueue results checked against Prologue Effects and dispatch receipts; restored history stays silent. Both make Git reread the current state; neither claims files changed, and a failed notification never retries the original execution.

Shelf automatic actions run `shelf.jobs.generate` → `ShelfAiPorts` → the Host's configured model → the same Home Prologue. Model choice is separate from the manual terminal engine. Shelf registers its shared preamble and recipe instructions in `modules/shelf/src/surface/prompts.ts`. Each button's instruction names the option to apply from the request's `option` and follows Shelf's own method for that recipe (`modules/shelf/methods/`), the same text an Agent reads from the Skill catalog. Extraction has two instructions so quotations and JSON can omit the reply language. The person's shortcut travels as data. Materials are frozen copies. Jobs keep the full receipt, the real reported models and unknown usage. The JSON extraction option requests an object with fields drawn from the material. Shelf writes the Host's checked `value` to the result file. On `json_invalid`, the result file holds the Host's original reply for the person to read or edit. Paid requests are never auto-repaired or rerun. `shelf.jobs.extract` extracts locally and needs no model permission. `shelf.jobs.generate` needs `model:invoke` and is `metered`. The cost of `shelf.jobs.extract` is `none`.

The assistant's Agent image path sets no count or total (the user's decision of 2026-12-03); it is bounded only by the Runtime's per-item limit, the Home's shared resource pool and the model, with `agent.image_over_runtime_size` or `agent.images_over_runtime_total` when the Runtime refuses. Direct inference images are bounded by what `model-service.ts` enforces. Images are never silently truncated; a model marked as not seeing images refuses the request.

Before changing an existing object the assistant reads its current content and fills the action's declared input. If saving reports that the content changed, it rereads and edits again, keeping the changes made in the meantime. The kernel and the assistant share `assertActionInput` before dispatch; type errors return `actions.input_invalid`.

---

# Part 2: AI behaviour design and quality

Part 1 covers how an AI capability is wired and which boundaries code enforces. This part covers how to design the part handed to the AI well: what to give it, what to let it judge, and how to know it did well. The core principle, set by the user, is **context over control**. Code shown here explains verified mechanisms; being on main does not make it the best way to write something, and sections 13 and 15 point out counter-examples on main.

## 12. Design principle: context over control

### 12.1 Two layers, each with its own job

An AI capability in Molis has two layers: the AI's understanding and judgment, and deterministic engineering. Context over control means: **first give the AI enough goals, facts, capabilities and feedback, and let it choose methods and judge within its authority; write only real deterministic constraints as code.** Neither layer replaces the other: a permission guarded only by a prompt can be talked out of by a piece of material; a process hard-coded in code turns the AI into a rigid form.

| What | Owner | In Molis |
| --- | --- | --- |
| Understanding what the person wants, choosing a method, whether to ask, whether to delegate, whether anything is worth saying | AI judgment | The assistant's base instructions ask it to tell discussion, a request for a plan, a request to act, a correction and a request to stop apart (`apps/local-host/src/assistant/assistant-agent.ts`); the task board usage says to do simple or tightly related work itself and hand out only truly independent, parallel or differently-skilled parts (`horizontal/agent-host/prompts/taskboard.md`, on every round that works on a task board) |
| How a kind of work is done, cues, quality bar | Skill (method) | Coding's methods (`plugins/native/coding/src/skills.ts`) |
| Goal, current object, work state, sources, latest input | Context (materials) | The assistant's per-round sections (`roundMaterials` in `apps/local-host/src/assistant/assistant-round-materials.ts`) |
| What it can do and what happened | Tools and receipts | The assistant's capability gateway: `find-capabilities`, `change-capability` and others (`horizontal/agent-host/src/adapters/prologue-action-gateway.ts`) |
| Identity, permission, version consistency, idempotency, cancellation, budget, recovery | Deterministic engineering | The action service, `beforeEffect`, the review queue, `AgentRunBudget`, `request_id` (sections 6–8) |

### 12.2 Seven questions before you start

| Question | Where the answer goes |
| --- | --- |
| What should the AI achieve, and why | The purpose in the role prompt or registered instruction; this time's task is in the person's input |
| What is the current object and work state | Materials, reread from the owner every round; the page's claim is only a pointer |
| Which facts are reliable, stale or unknown | Materials state source, version, truncation, unsaved state |
| Which capabilities are available | The tool catalog, derived at run time from declarations, grants and connection state |
| What has the person already decided | History, corrections, rejections and undo records |
| What counts as a valid result | Machine-read output: an output contract checked by code; delegated work: acceptance criteria |
| What feedback does it get on failure | Tool receipts and error text: what happened, what may already have taken effect, what can be done next |

If one question has no answer, fill that in before adding any rule.

### 12.3 Fixed steps or AI judgment: choose by uncertainty and risk

Write as fixed steps: format-fixed transforms (context compaction lets the model choose source coordinates and the Host copies them verbatim, 13.3); guarded writes (read snapshot → model → `beforeEffect` → merge/keep-both on local edits; exact version checks apply only to protected person decisions and `C-12` cloud sync, section 4); workflows the person defined (the Workflows plugin's steps); confirmations the product requires (write tools always go through the review queue).

Leave to AI judgment: exploration, creation, analysis, how to split multi-step work and whether to delegate, whether something is worth a reminder, whether to ask the person.

Decide by "how costly is a wrong step" and "can it be written down in advance", not by a preference for Agents or workflows. If one bounded call is enough, do not wrap it in an Agent loop (section 2). Add a framework, cache, memory layer, router or sub-agent only when a concrete task benefits and there is evidence; otherwise keep the simple path that already works.

### 12.4 What good looks like

1. **It reads like handing over work.** Purpose, grounds and limits are each said once, in plain language; importance is not expressed by "must", "absolutely", capitals or repetition.
2. **Every sentence earns its place.** It gives a fact or a reason; removing it makes behaviour worse. A rule with no reason is either not thought through or belongs in code.
3. **Clean layers.** Stable rules in the role or registered instruction, methods in Skills, this time's facts in materials, state in tool receipts; each rule in one layer only.
4. **Real contracts.** Machine-read output has a schema checked by code; replies to people follow the task, without fixed headings, counts or status declarations.
5. **Tools that speak.** Names and descriptions let the model choose correctly; receipts say what happened and what is possible next.
6. **Boundaries in code.** A prompt may explain a boundary; remove the sentence and overreach, double submission and late writes are still refused by code.
7. **One path.** One Runtime, one action service, one registry; no second execution path, no second list, no Host branch per scenario.
8. **Evidence you can state.** Each change has a before/after record saying what it proved and what it did not (section 16).

This is a reference for writing and review, not a score sheet or a gate.

### 12.5 Intent decomposition, diagnose-first, and restrained objection (Decision 83)

When the person sends a mixed request combining goals, constraints, options, and tentative suggestions, the assistant and coding agents apply four permanent communication disciplines:

1. **Internal 4-element intent decomposition**: silently separate (a) **goal / pain point**, (b) **hard constraints**, (c) **discretionary leeway** (permission to consider an option is *not* an obligation to use it, and never bypasses `UnifiedPermissionService`), and (d) **candidate means** (a mentioned tool or tweak is *not* a blind command when a better path serves the real goal).
2. **Diagnose-first before choosing means**: for debugging, optimization, or unclear trade-offs, run read-only inspection to ground the actual state before committing to an implementation or proposing changes.
3. **Restrained genuine sandwich objection (3–4 natural sentences)**: when the stated means conflicts with the person's goal or introduces real cost, reply in plain natural prose — *concrete alignment with the user's goal → direct statement of disagreement and observed cost → concrete alternatives leaving the decision to the user*. Never pad with fake praise or rigid three-part headers ("Pros / Cons / Recommendation"). On hard `C-01..C-12` safety floors, refuse cleanly without negotiating.
4. **Anti-contrarian guardrail**: once the person hears the trade-off and makes an explicit, safe decision, execute it cleanly and thoroughly — do not argue further or keep second-guessing.

## 13. Writing: system prompts, Skills, context, tools

### 13.1 System prompts: goals, grounds and limits

**Where things go.** Mixing these is where most problems start:

| Content | Place | Mechanism |
| --- | --- | --- |
| Product constraints true for every role | Prompt with `layer: "base"` | `AGENT_PROMPT_LAYERS` is base, role, project, task; `orderPromptsByLayer` orders them (`packages/contracts/src/platform/plugin-agent.ts`). Coding's `coding-base` is its own layer and a role's wording cannot quietly replace it. With a selected Character, the Host puts base and role first and marks project and task prompts `position: "after_character"`. The reply language is `position: "round_tail"`: it never enters the Character's instructions (see the next row) |
| A role's purpose and method | Role prompt (`layer` defaults to role) | `codingPrompts`, `ASSISTANT_PROMPTS`. Different purposes are different roles: the assistant's delegated sub-task is role `assistant-delegated` (base plus a layer saying "you are doing part of work delegated from elsewhere"), not a paragraph in the task message |
| How a tool is used and what its result means | Tool description and parameter descriptions | Present only in rounds that offer the tool (`prologue-action-gateway.ts`). The assistant's delegation and long-term content usage lives in the main work layer `assistant-work`: preferences, project background and experience are reference memory; durable project rules belong to project guidance in `modules/projects` (`projects.guidance.*`); reusable steps belong to Skills. How to call `delegate-work`, `remember` and so on is in their descriptions; delegated sub-tasks do not get the main work layer or memory tools; question card options, recommendations and optional fields are described in Prologue's `ask-user` parameters, and base says only when to ask. Tool results state what happened, never "say … in your reply" |
| Fixed requirements of a bounded call | A declared prompt with `kind: "instruction"` | Calls pass `{ prompt_id, data, materials? }`; `PromptRegister.prepare` (`horizontal/prompts`) is the only way they become model text: the prompt is the system prompt, the data the user message |
| What the person said this time | Task layer, the person's input | A package cannot declare a task-layer prompt; `inspectAgentDeclaration` (`packages/plugin-sdk/src/agent-declarations.ts`) refuses it: speaking for the person is not a plugin's job |
| This round's own words to the model: reply language, where the confirmed plan stands, why the side-panel browser is not this round's, the manual rewind log, the note on pictures for a model not marked as seeing them | Tail of the round's dynamic system part | `PrologueStartInput.round_tail` plus `roundCharacter` in `horizontal/agent-host/src/adapters/prologue-run.ts` send them as `start.messages` entries `{ role: "system", zone: "dynamic" }`, reply language last; the Character's instructions hold nothing that changes from round to round, so the cached static part is byte for byte the same (decision 92 ⑤, `tests/prologue-static-prefix.test.ts`) |
| Changing facts (time, scope, page, object, directory) | Per-round materials | The assistant's `roundMaterials` ("Changing facts travel here, not in the role"). Materials state facts only (state, name, version, reason, location), not usage or prohibitions: "changes the person undid" lists what was undone, while "don't redo unless asked again" lives in base |
| Documents, history, search results, tool output | Data | Entering the context grants no instruction authority; before leaving the machine `screenModelMaterial` removes key-like text and reports instruction-like text while keeping it as data (S-13, `horizontal/agent-host/src/adapters/prologue-screening.ts`) |

**What to write.** The role's purpose, what a good result is, the important grounds for judgment, capabilities and real limits, how to work with the person. Good sentences give grounds, not orders: the assistant's "ask only when the answer would change the result or the authority" lets the model weigh it, which is more accurate than "never ask" or "always confirm first". Coding's writer prompt explains that a tool returning wrote/edited with a checkpoint receipt means the Host approved and the change is on disk, so the model says "changed" instead of "waiting for approval".

**Output contracts.** Coding declares its planner's result schema. Agent Host exposes the latest `submit-result` arguments only if that call succeeds. Coding validates step dependencies and estimates before displaying or adopting the proposal. Adoption reports the specific error for an invalid step. A planner's reply stays in the conversation as written. Single model calls request `structured` (Host callers) or `output: { schema }` (plugins). The owner validates meaning and keeps the entire original `text` when the Host returns `json_invalid` (section 8). Schedule binds its own `schedule.round.report` action to the reader's round. The reader submits `{ important, why? }`, and Schedule saves the full reply. A round without a report stays unflagged.

**Examples.** A few representative, varied examples, saying which parts may vary; examples teach quality, they are not the only answer.

**Length and tone.** Length follows the necessary information; no word count, and shorter is not automatically better. Do not ask the model to show its reasoning; let it explain its work with checkable conclusions, grounds, artifacts and results (`coding-base` ends by saying the person sees conclusions and needed evidence, not internal reasoning).

**Reply language is not written into prompts.** Which language a round replies in is given to the model in one place by the Host (`AgentStartAuthority.reply_language`, see "Reply language" in section 14); the assistant, Coding and other Agents all take it from that field. Role prompts, Skills, methods and plugins never say "reply in Chinese" and never branch on language. If the person explicitly asks for another language in the round, follow the person.

**A "don't" with a reason is good.** `coding-base`'s "read files with read and search, not cat, sed -n, grep or wc: every command needs the person's review, read tools do not" has a reason that matches a real mechanism, and the model generalizes from it. The test is whether there is a reason, not whether the word "don't" appears.

**A rewrite sketch.** Project onboarding's proposal instruction (`ONBOARDING_PROPOSAL` in `apps/local-host/src/agent-definitions/system-prompts.ts`) once had this shape, abridged:

```text
Title of 10–25 characters … body of 600–1500 characters … at most 3 next steps … no shopping, lending or account-opening advice from
promotions, don't repeat card tails, transaction numbers, emails or redemption codes in the summary … don't claim "only" …
```

Problems: the numbers have no reason and code does not check them (`apps/local-host/src/context-onboarding-service.ts` just writes the result into a Pages document); several prohibitions grew from a few sample materials and miss the next batch; the model reads "what not to do" and never "who reads this and for what". Rewritten around purpose and grounds, roughly:

```text
This proposal is the first thing the person reads when taking over a project: afterwards they should know what this is, where it
stands and what they need to decide next. State work-related facts with their original [S1] citations; promotions, community news and
system notices are background, one sentence at most. Identifiers such as account tails, transaction numbers, emails and codes can be
found in the sources and need not be repeated. Write next steps as suggestions, as many as the material supports; if evidence is thin,
write them as open questions and do not set priorities for the person.
```

This is a sketch, not evaluated, and must not replace the current text as is. Changing it belongs to onboarding's owner, with a before/after comparison per section 16.

**After changing a prompt.** The person's edit in settings takes effect on the next call or round. A registered prompt's default text and its declared fields follow the contract in `packages/contracts/src/platform/model-prompts.ts`; when the person has edited a prompt whose default later changed, the registry reports `default_updated`. Run the small real-model evaluation in section 16 for meaning changes. `tests/prompt-registration.test.ts` checks that every model call site uses a registered prompt.

**After changing the tools a role gets.** Check the `host_tools` the role and its child roles really get in a round and record what was added or removed; the frozen record keeps each round's tool set, so two rounds can be compared tool by tool.

### 13.2 Skills: reusable methods and material

Several things in Molis are called Skills (methods). Know which one you are writing:

| Kind | Read by | How it reaches the model | Where |
| --- | --- | --- | --- |
| Repository development Skill | Developers and development Agents | Loaded on demand by description | `skills/` (for example this repo's `skills/molis-prologue-ai/SKILL.md`) |
| Catalog Skill, Coding side | A Coding round | The person picks it for the round ("choose method"); at round start the Host checks the round's `SkillSelection` and inlines the Skill's text as it is then (`inlineMethods` in `horizontal/agent-host/src/adapters/prologue-methods.ts`) | The shared Skill catalog (`apps/local-host/src/agent-definitions/skill-catalog.ts`): Manifest `methods` and `agent.skills` (Coding's own in `plugins/native/coding/src/skills.ts`) and declaration-only plugins (content packs) |
| Catalog Skill, assistant side | A personal assistant round | Skills set to "auto" are listed by name and description; when suitable the model reads the text with `skills.body.read`; the one the person names travels with the round (the "available role material and methods" section of `assistant-round-materials.ts`) | Same catalog; how to write and install: [PLUGIN-DEVELOPMENT.md](PLUGIN-DEVELOPMENT.md#给-agent-用的技能methods) |
| Role Skills | Every round of a role that carries them | A role (`AgentRoleDeclaration.skills`) or a Character (`CharacterRoleContent.skills`) names the catalog Skills it works with. The Host writes them into `ActionSkillRound.assembled`, lists them in a "Role skills" material with the internal instruction `system:agent-host/role-skills`, and the round reads one with `skills.body.read` when its task needs it, within the same `auto_chars` budget. `applies_to` and the default state do not limit them; a Skill the person turned off, or a round run without automatic Skills, does (`role-skills.ts`, `skill-catalog.ts`) | The platform's own methods are registered by their owner and listed by the catalog as the Host's content (`apps/local-host/src/agent-definitions/host-methods.ts`: the Assistant's `assistantMethod()` ones in `apps/local-host/methods/`, Shelf's in `modules/shelf/methods/`); a plugin's are its Manifest `methods` |
| Skills an instruction follows | One direct model call | An instruction declares `PromptDeclaration.skills`; `preparePrompt` reads each body from a platform module's own methods (`host-methods.ts`), the system packs or the instruction's own plugin's methods, and `PromptRegister.prepare()` sends it after the instructions, before the reply-language line. The person's Skill settings do not apply: the call names its method, so it may name only its own plugin's or the platform's; another plugin's Skill is read through the catalog. A Skill that is not there, or not the caller's to follow, refuses the call | Shelf, Todo organizing, the Pages writing helper, Coding commit drafts, Skill drafting |
| Proactive assistant scene Skills | — | **Requirement, not implemented** | [`specs/proactive-assistant/spec.md`](../../specs/proactive-assistant/spec.md) |

**Layered loading.** A Skill reaches the model in three layers: metadata always present, for choosing; the body only when chosen or read; resources (references, scripts, assets) only the one the body points to. The body is written as steps that point to material instead of copying it.

- Assistant side: all three layers. Every round lists the names, descriptions and `when_to_use` of all "auto" Skills, with round-level short handles `s1..sN` that the Host/gateway boundary maps back to the round's `SkillSelection` (S-skill-catalog). Bodies are read with `skills.body.read` when used; attached files (`references/` and so on) by path with `skills.resource.read`.
- Coding freezes the person's selections at round start. A body travels inline when it fits, or through the round's instruction reader. Attachments stay with their owner until read. [Agent Host](../horizontal/agent-host.md#skills-in-a-round) explains how each page rechecks the grant. The auto-Skill catalog goes through the registered instruction `coding.auto-skill-catalog` (`plugins/native/coding/src/prompts.ts`) and the generic `AgentTextMaterial.instruction_prompt_id`: `AgentHost.start()` takes the instruction the calling installation declares (any other id is refused with `prompts.not_found`), in the person's version when they edited it, sends it with the catalog text, and records one use on actual dispatch. If a numbered part would exceed the title or ID limit or conflict with a selected source, the original title, ID and full text stay together for `read-round-text`. Only a read that delivers the instruction counts.
- Repository Skills: frontmatter has only `name` and `description`. For the resource-layer shape see `skills/molis-plugin-dev/`: a short `SKILL.md` pointing to chapter files.
- A `---` header is cut only from a Skill that came in a package's `SKILL.md`. A Skill the person wrote (the packages under `SKILL_AUTHORED_PLUGIN_UUIDS`) is their text, so an opening that looks like a header stays in the catalog, the form, the install preview and what the model reads (decision 91). A header value that opens like another kind of YAML (`[`, `{`, `>`, `|`, `&`, `*`) is refused with what it was taken for; quoting keeps the words.
- Fields that help choosing: `description` (when to use, required), `when_to_use`, `when_not_to_use`, `applies_to` (assistant, a plugin's declared scene such as Coding, or all). The model decides from name, description and `when_to_use`, so put "when to use" in the description and put confusable cases in `when_not_to_use`.

**How to write.** The summary says in one sentence what it suits and what it produces: the Agent decides from it, and it is the only part always in context. The body covers, in order: when it applies, the method, cues, needed material, how to use tools, what good looks like. `coding-review-change` is a good shape: confirm the scope and completion condition, read the implementation, its callers and tests, report only grounded problems, and when nothing is found say what was covered and what was not verified, without inventing problems.

**Required process apart from adjustable method.** Make something mandatory only for a real reason, and state the reason, as `coding-git-delivery` does: commit, push or merge only when the round's task explicitly authorized it, because choosing the method does not imply authorization (and tool review backs this up). Everything else is method and cues the Agent adapts.

**Freezing and boundaries.** A change to a Skill reaches the next round; a running round keeps the Skill text it froze (`AgentRunView.frozen.skills`); Skills keep only their latest version. Prologue registrations are keyed by the Skill's content, so two installs' Skills with one id, or a Skill whose text changed, are never merged. The `tools` a Skill lists never widen authority: registration uses "tools the Skill names ∩ tools the role has", and the SDK's `prepareSkillIntent` bounds it by the parent role. Capability registration, execution permission and data validation stay with the platform and the original owner. Scripts in a Skill's `scripts/` are not executed.

**Role prompt or Skill.** A role prompt says who the role is, what it is responsible for, how it works and its hard rules (safety, what it must not do, how it confirms, the structure of its output). A method, convention or recipe the role needs only for some tasks is a Skill the role carries; when a button needs the same method once, its instruction follows that Skill instead of copying it. A hard rule never moves into a Skill: a Skill is read only when the model chooses to.

**Don't.** Pick a method for the Agent by keyword; add a Host branch, a hidden prompt and a private tool pipeline for one scene; stuff every method's full text into every round. Put scene knowledge into maintainable, composable Skills and material, and reuse the existing override and effect mechanisms instead of inventing loaders or priority systems.

### 13.3 Context: enough, relevant, traceable, recoverable

**Composition.** Goal, latest input, work state, related objects, available capabilities, and the source of each. The reference is the assistant's `roundMaterials`: each round assembles, cold to hot and only when non-empty, "this round" (minute-level time, time zone, scope, originating page, in a fixed position), "unfinished service setup in this session", "the person's handling of suggestions", "changes the person undid", "background jobs", "changes still running when the last round stopped", "objects of this work", "available capability catalog", "available methods", "current object (from its owner)" and "current page (at send time)". Each heading says what the section is.

**Separate facts, inferences, the person's requests and outside material.** State lives in the material: "the object has unsaved changes: the selection comes from a draft, not the saved version", "(truncated)". Memory extraction states whether a memory rests on something the person said (`explicit`) or an inference (`inferred`) (`MEMORY_EXTRACT`). A page's object is only a pointer; the background is reread from the owner.

**Fetch on demand, do not preload.** The capability catalog lists names and effects; `find-capabilities` returns matches with their input schemas. For more results, call again with the same query and the previous page's `next_cursor` as `cursor` until it is `null`; `page_size` sets the page size. If several providers match and the call names none, the kernel returns `actions.provider_ambiguous` with every visible candidate (id, name, summary); the model chooses from context. The method catalog lists summaries; bodies are read when needed.

**Choose materials by relevance, freshness, permission and the actual budget.** Explain omissions. For example, the assistant reports how many memories it left out and why. Lingguang’s `conversationPrompt` in `plugins/native/lingguang/src/actions.ts` includes each selected spark in full, the conversation history excluding stubs, and the new message. The selected model and its provider determine what they accept.

**Summaries, trimming, memory and handover keep what correctness depends on.** Context compaction (`horizontal/agent-host/src/adapters/prologue-compaction.ts`) lets the model choose source coordinates and the Host copies them verbatim, so requirements, numbers and paths do not drift; the current requirements (`instructions`) are given with it so a new requirement still holds after compaction. Delegation's `brief` field says the sub-task does not see this conversation, and attaches only the material it needs. A supplement mid-round goes through the input receipt `agent.inputs.send` (`packages/contracts/src/services/agent-inputs.ts`): read at the next boundary, interrupting the current reply, or held for the next round, and the receipt says which. A supplement action does not trust a self-declared person; a protected send binds the current install, action and input key. With attached material or a selection, the Host passes `source: host` and a separate `original`; the SDK sends only the outer text to the model and keeps the raw original for source checks. All of this reuses Prologue and existing receipts.

**What to add when material is missing:**

| Symptom | Add | Existing place |
| --- | --- | --- |
| "This" or "that paragraph" points at the wrong thing | Current object and selection, with version | "current page (at send time)", "current object (from its owner)" |
| Resubmits a change already made | Effects that happened and changes with unconfirmed results | "changes still running when the last round stopped" |
| Re-adds what the person undid | Undo records | "changes the person undid" |
| Invents capabilities or parameters | The capability catalog and on-demand lookup, not "don't invent" | "available capability catalog" and `find-capabilities` |
| Wrong dates or weekdays | Current time and time zone | "this round" |
| Cannot say what it remembers | Memories included and not included, and why | Memory recall and "memories not included" |
| Sub-task goes off course | Task brief, acceptance, itemized requirements, needed material | `delegate-work`'s `brief`, `acceptance`, `requirements`, `materials` |

### 13.4 Tools and runtime: understandable, reliable action

**Descriptions state purpose, target, input/output, effect and common failures.** See the capability gateway (`prologue-action-gateway.ts`): `change-capability` tells the model the person reviews the exact capability and input before it runs, so it need not ask for consent separately; the parameter description says `input` must be an object, not a JSON string.

**Symbol lookup.** The round extension adds the paging rule only to roles with the workspace symbol tool. Match a result by `items`, `next_cursor` and `remaining`. The title is for reading. A missing server, unavailable file and empty result are different outcomes. Only the reply reaching the next request counts as used. Keep absolute paths and the language server’s own diagnostics out of the explanation. See `tests/code-intelligence.test.ts` and `tests/security-invariants-code-intelligence.test.ts`.

**Delegation receipts.** `delegate-work.character` is a catalog ID. Resolve it in the current project and check availability again. A display title cannot choose a different role. The Host keeps the original business refusal code and uses the declared reason to resolve the internal English explanation for that call. A withdrawn task stays withdrawn even if the parent tries to follow up. A stopped change or undo is identified in the next round by the original provider and capability. Its translated title stays in the work view.

Only a delegated work with requirements gets `report-delivery`. The private `AgentDelivery.report` port returns the acceptance owner's standing and the number of checks actually recorded. The gateway adds the registered receipt, including the number of submitted checks skipped for unchanged requirements. The public tool still returns `delivery` with the version, counts, item states and `note`. The person’s decision remains separate. See `tests/assistant-delegation-acceptance.test.ts`, `tests/assistant-delegation.test.ts` and `tests/prologue-writer-authority.test.ts`.

**Receipts state the real state so the AI can decide the next step.** When a write was sent but has not finished, the gateway returns `actions.outcome_unknown` and says it may already have taken effect, must not be resubmitted, and should be read back with `read-capability`. `suggest-action`'s receipt says nothing has run. Delegation follow-ups say to stop the sub-task and tell the person the real situation when acceptance still cannot be met (`DELEGATION_LIMITS` in `apps/local-host/src/assistant/assistant-delegation.ts`). "Success" must not just mean "request received".

**Many tools are deferred: listed by name, still callable.** Above the person's `eagerToolSchemas` budget (128 by default, the most tools an OpenAI-style request takes; `prologue-node-port.ts` passes it as `deferToolSchemasBeyond`), the SDK lists the extra tools by name only. The model can call a listed name directly; `find-tools` fetches a schema, and tools fetched once are declared normally afterwards. With deferral active, `find-tools` is present whatever the role's list says, so a role need not name it. Do not teach the model in prompts how to call deferred tools. Evaluation history: [`specs/prologue-adoption/spec.md`](../../specs/prologue-adoption/spec.md) §6.0e and [`specs/ai-development-handbook/spec.md`](../../specs/ai-development-handbook/spec.md) §9.5 BL-145.

**Put types in parameters instead of correcting wording.** A generic entry registered as "accepts anything" gets `{"item": …}` and string booleans. Put the real shape into the declaration rather than adding "must be an array". For the gateway's `read-capability`, `change-capability`, `change-reversible` and `suggest-action`, every capability found by `find-capabilities` in this round gets its own branch on `input` from the next request on, titled by the capability id and holding the catalog's `input_schema`; the generic schema stays as one branch (`prologue-gateway-declared.ts`, through Prologue's session parameter branches). Tool count and names do not change, so the deferral threshold is unaffected; calls are still checked against the registration, unfound capabilities remain callable, and branch count/size are bounded by the SDK. The cost is that the tool declarations change after a find, so the prompt cache breaks there ([`specs/prologue-adoption/spec.md`](../../specs/prologue-adoption/spec.md) §6.0f). With shapes declared, the gateway no longer rewrites wrong shapes for the model: the capability receives the `input` the model wrote, and a wrong one is refused against the capability's contract before review, with the contract and the offending value returned so the model fixes it (§6.0g).

**Fewer synonymous tools and guessed parameters.** The assistant has one set of gateway tools (find, read, change, change reversibly, suggest); exact capability identity comes from `find-capabilities`, never assembled by the model.

**Availability comes from current facts.** The capability catalog is read from `discover()` every round (`actionTools` in `apps/local-host/src/assistant/assistant-service.ts`), never from a list written at development time. Capabilities unavailable right now stay in the catalog with the provider's reason (`agentActions` in `apps/local-host/src/assistant/assistant-directory.ts`), so the round can tell the person what is missing and where to fix it; they are not offered as tools, and the action service refuses them anyway.

**Engineering boundaries run regardless; prompts only explain:**

| Boundary | Enforced by | What a prompt may say |
| --- | --- | --- |
| Permission and execution level | Role `execution`, action authority, the review queue (section 6), `UnifiedPermissionService` | "Every write is applied only after the person approves it" (`coding-writer`) |
| Changing an existing object | The action service validates the capability's declared input | "Read the current content before changing it" (assistant) |
| Idempotency | `request_id`, the input key pattern `AGENT_INPUT_KEY_PATTERN`, delegation idempotency keys | Nothing needed |
| Cancellation, revocation, stop | `caller.signal`, `beforeEffect`, no writes after refusal (section 8) | Nothing needed |
| Budget | `AgentRunBudget`, delegation and follow-up bounds | "Follow-ups are limited" |
| "What the person said" in memory | The write gate compares against the original words the Host saved, not a quote from the model (`apps/local-host/src/assistant/assistant-memory-tools.ts`) | `remember`'s parameter description explains verbatim quoting (only in rounds that offer it) |

Delete the right column's sentence and the left column still refuses; the right column only saves the model detours.

**Unavailable means a reason and a path.** An action's `availability` carries `code` and `reason` (for example `actions.connection_required`). The assistant's catalog lists "capabilities not available now" after the available ones, grouped by provider and reason, with the reason exactly as the provider gave it; `find-capabilities` also finds them, after the available ones, with the reason and without call details. Reasons are written for people: say what is missing and where to fix it (for example "the Gmail connection was disconnected; reauthorize it in service connections"); the model can only repeat the place the reason names. Do not hide unwired capabilities behind a generic limitation, and do not swallow errors for the AI to guess.

### 13.5 Writing a Skill from a real process

The settings editor sends `fields.body` as text when writing a new method or editing its body. For an unchanged personal method, `skills.trials.run` and `skills.authored.revise` accept `{ skill_id, sha256 }` in that field. The Host reads the exact saved UTF-8 body in the selected scope, checks the digest and checks the installation again at dispatch. Reopen a stale form before trying the saved text again. The settings request limit (256 KiB) still applies to inline input, including an unsaved body. The package limit governs saving. Neither limit controls the model's context window.

Replays use the registered assistant duty or the scene author's Manifest summary. A scene without a summary contributes no role description. The installed method supplies its model name and body. The editing side uses the person's own fields. Each side travels as fenced data to the registered trial prompt, with no additional tools or permissions.

In the product the person does this in "Settings › Capability packs": for a new Skill, one sentence has the text model draft the form (`skills.authored.draft`), or the person writes it. The person edits on the left (or asks the assistant to revise it in one sentence, `skills.authored.revise`, which only hands the changed fields back to the form) and replays and compares against known answers on the right. Drafts, revisions and individual replay outputs flag a cut answer with `truncated`. A replay also reports `judge_truncated` for the judge and `truncated` for the replay as a whole. A draft, a revision and a replay's results come back whole (decision 70, D-34): nothing is cut to the form's limits, which saving checks; an answer that is not the form's fields as JSON is kept as it came, marked `json_invalid` (a draft opens it as the body of an empty form, a revision leaves the form unchanged and shows it); a replay whose judge call fails still shows its results as `unknown`, and an entry whose own call fails or times out is marked `failed` (with its error code) while the others keep their results. Only a cancel or a withdrawn model connection (C-09) returns nothing. "Save" makes it the person's Skill as it now reads and takes effect at once (decision 70: only the latest version is kept; there is no draft, version list or adopt step, and leaving the form drops unsaved changes). A newly saved Skill is on at once, and the person can turn it off at any time (user decision 2026-12-05, "turn on when saved"). A general Skill can be copied as "my own", replacing its `~~` placeholders, and saving the copy turns the original off. The assistant has no write action on Skills: saving, known answers, replays and revising are the person's alone ([S-skill-authoring](../system/security-invariants/S-skill-authoring.md)).

Plugin and content-pack authors write Skills by hand with the steps below; the Skill lands in the shared catalog of 13.2 (Manifest `methods`, or a declaration-only content pack, see [PLUGIN-DEVELOPMENT.md](PLUGIN-DEVELOPMENT.md#给-agent-用的技能methods)), never in a new catalog. Skill editing in the product follows the same five steps with the page doing them for the person.

1. **Start from a real process that just happened.** The person's steps, corrections and refusals are the spec; without one, ask the person to walk through a concrete case once. Do not write a generic process from imagination.
2. **Sort every step into three kinds.** Fixed (order, sources, output format, rules) goes into the body; variable (dates, names, amounts, files, objects) becomes input taken from context or the person, never hard-coded; judgment points (where the person hesitated, corrected or decided) become points where the Skill stops and asks.
3. **How a judgment point stops.** Steps that send, spend, publish or delete are covered by the platform: write actions go through the review queue, `suggest-action` lets the person confirm with a card. The body says only what the person decides here and what they are shown; it does not invent its own confirmation flow or ask at every step.
4. **Replay against known answers.** Take one or two real cases the person did by hand, run them in an isolated Home per 16.3 and compare. If they differ, fix the body or material first. The product's replay (`skills.trials.run`) has a text model read the method and material and write a result, with no tools; observations record the source `trial` (excluded from default reports, effect metrics and usage counts). The Skill as it is now in use and the text being edited each run once, then the model compares each against the known answer. A replay saves nothing; the person decides from the result whether to change and save.
5. **Installed, not turned on.** An installed Skill is off by default (a Skill the person saves in settings is the exception: it is on once saved, as above; editing an existing Skill keeps its setting). The person chooses "auto" (the assistant picks it by description and reads the body when used) or "manual only" (only in rounds where the person names it) in "Settings › Capability packs". Nothing is auto-selected or auto-scheduled; `tools` only describe it, and a round takes "Skill's ∩ role's" (13.2). Evaluate per 16.6.

**Don't.** Write this time's concrete values (a client name, a date) into the body; add "please confirm" at every judgment point; add a Host pipeline just for this Skill.

### 13.6 Prompt governance and prompt layout

Every text sent to a model is registered; there are no loose hard-coded prompts or side paths ([decision 67](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-67), revised by [decision 74](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-74)). What the code does today:

| Kind | Scope | Registration | Boundary |
| --- | --- | --- | --- |
| `editable` | Prompts in a plugin's Manifest `prompts`, the Host's `PLATFORM_PROMPTS` (`system:*`); Skills stay with `AgentDefinitions` | `PromptRegister`, `class: "editable"` | `tests/prompt-registration.test.ts` checks each model call site; stopping or uninstalling a plugin keeps the person's edits; edits sync only through the personal `home-store`, never into a shared team partition. An edit the copy may not carry (it holds what reads as a local path, a key or a password, or is over 384 KB) is kept and used here as written and is never sent; the prompt settings say so and why (`PromptView.sync_blocked`, one check in `horizontal/prompts/src/portable.ts`) |
| `internal` | How the system runs, and safety gates: the task board usage `system:agent-host/taskboard`, the desktop action risk gate, the Plugin Studio standards | `class: "internal"`, by the registered declaration or the calling installation's | Not shown in settings, not counted on a role and not exported. Saving, restoring, importing (`prompt-overrides.ts`) and the personal sync replica refuse it with `prompts.internal`; reads for a call ignore tampered rows ([S-protected-prompt-override](../system/security-invariants/S-protected-prompt-override.md)) |
| Platform-fixed text | Reply language, untrusted-materials notice, project guidance wrapper and `UNMARKED_IMAGES` | Registered as `internal`. Only the wrapper belongs to the platform. Project instructions stay in their owner's setting. | The Host attributes each clause to the dispatch that used it. |
| The person's own content | Characters (`modules/characters`; their instructions are `user-owned` prompts kept by `horizontal/prompts`), project guidance, the person's judgment rules (`modules/judgment-rules`), the person's own Skill packs, generated plugins' prompts | Each owner manages it; save takes effect; who may change it is set through `UnifiedPermissionService` | Built-in plugin `methods`/`roles` are filtered by the calling partition's enabled plugins, so nothing leaks across partitions |

**Layout, anti-form-filling, KV-Cache boundary & compaction vs long-term memory (Decisions 79 & 81).**
- **Anti-form-filling**: prefer concise, natural expression; never force the model to fill fixed JSON fields or preference slots when the input provides no grounded evidence for them.
- **KV-Cache static/dynamic boundary & L3 tail incremental reminders**: order prompt content from coldest to hottest and append only. Keep the stable system instructions, stable tool schemas, and the frozen resident memory catalog inside `Static system`; place `reply_language` at the tail of `Dynamic system` (never in the static prefix); and deliver mid-run corrective nudges or status facts as **L3 tail incremental fact messages** at the end of the conversation instead of mutating `system` and busting multi-turn prefix caches. Never put UUIDs, millisecond timestamps, or volatile per-round recall into the static prefix. Model-facing tool names, effect labels and descriptions stay in one stable language; only user-visible copy is localized. The SDK owns cache breakpoints and the two-zone system prompt; Work owns what goes into each zone.
- **Short-term compaction vs long-term memory**: short-term working-memory compaction exists solely to answer *"how to continue this task next"* — combining `T0` code-preserved invariants (exact refs, files, approvals, open blockers) with a `T1` concise natural-language working snapshot. Long-term memory (`horizontal/memory`) stores only durable cross-task patterns, preferences, and verified user facts, and filters out one-off tactical means from a single run.

## 14. Reference implementation index

Paths and symbols were checked against main for this rewrite. Evidence levels: **source** (current code read), **deterministic** (repo tests with a model double), **real SDK** (real Prologue with a local double model server), **real model** (the user's configured model, with a record). Only three rows cite real-model records, each proving only the tasks it records; the rest prove call paths and boundaries, not that the AI understood the scene.

| Reference | Solves | Location and chain | Worth copying | Limits | Evidence |
| --- | --- | --- | --- | --- | --- |
| Lingguang conversation | Bounded dialogue: stable instruction plus materials | `LINGGUANG_CONVERSATION` in `plugins/native/lingguang/src/prompts.ts` → `conversationPrompt` and `conversation.message` in `actions.ts` → `plugin.ts` (`services.model`) → `plugin-model-service.ts` → `hostTextGeneration` | Materials as JSON after the instruction, every spark and the whole history sent whole (`conversationPrompt` in `actions.ts`); `beforeEffect` then commit after the conversation as it is now: a reply that came back is kept even if the sparks or messages changed meanwhile (decision 70) | No tools, one call; the real boundary is the absence of tools | Deterministic: `tests/lingguang-actions.test.ts` |
| Drafting into a destination | Structured fill of only grounded fields | `apps/local-host/src/drafting/draft-service.ts`, instruction `CONTEXTUAL_DRAFT`, materials through `screenModelMaterial` | Each field checked against the target action's schema; a value it does not take is kept and named in `missing`; fallback keeps the original words | Text and date fields only | Deterministic: `tests/contextual-draft.test.ts` |
| Coding roles and prompts | Role purpose, execution level, tools and layering | `codingAgentManifest`, `codingPrompts` in `plugins/native/coding/src/roles.ts` → frozen by `AgentHost.start` | Product constraints in base; capability from execution level and tools, not wording | Executor roles can register outside waits (`board-wait` `external`, section 8) | Deterministic: `tests/agent-prompt-layers.test.ts` |
| Coding Skills | The person's chosen method, frozen and inlined | Shared catalog → `AgentHost.start` freezes the `SkillSelection` → `inlineMethods` | Name plus body; a reference that no longer resolves is refused, never swapped for another Skill; tools bounded by the role | Chosen by the person, not discovered by the model | Deterministic: `tests/coding-product-http.test.ts`, `tests/agent-host-skill-reads.test.ts`; real model: [`specs/ai-development-handbook/spec.md`](../../specs/ai-development-handbook/spec.md) §9.6 ADH-23 |
| Assistant round materials | Changing facts travel per round and are marked as data | `roundMaterials` in `apps/local-host/src/assistant/assistant-round-materials.ts`; role text in `assistant-agent.ts` | Sections only when non-empty; facts only, the judgment drawn from them written once in the role; omissions stated; objects reread from owners; cold-to-hot order with a fixed `situation` position | — | Deterministic: `tests/assistant-material.test.ts` |
| Assistant capability gateway | One tool set covers every business action | `GATEWAY_TOOLS` in `prologue-action-gateway.ts`; catalog text `capabilityDirectory` in `assistant-directory.ts` | Schemas on demand; receipts state the next step; writes go to review | Unavailable actions listed by provider and reason (`agentActions`), not offered as tools | Deterministic: `tests/assistant-business-gateway.test.ts`; real model: [`specs/ai-development-handbook/spec.md`](../../specs/ai-development-handbook/spec.md) §9.5 A2 |
| Deferred tool schemas | Many tools: names first, `find-tools` for details | SDK `deferToolSchemasBeyond` set in `prologue-node-port.ts`; Coding roles offer `find-tools` | Yes | Listed names stay callable; fetched schemas are declared afterwards | Double model: `tests/prologue-tool-declaration.test.ts`; real model: [`specs/prologue-adoption/spec.md`](../../specs/prologue-adoption/spec.md) §6.0e, BL-145 in the handbook spec §9.5 |
| Assistant Skills | Skills read on demand | "Available role material and methods" (`assistant-round-materials.ts`, `s1..sN` handles) → `skills.body.read`; plugin role material via `assistant.methods.read` (`apps/local-host/src/assistant/assistant-rule-actions.ts`) | Names and descriptions always present, bodies on demand; `SkillRef` restored only at the Host/gateway boundary | Catalog, situation, dynamic materials and plugin roles are sent in that order; each plugin role is one complete resource | Deterministic: `tests/assistant-methods.test.ts`; real model: ADH-23 |
| Delegation | Hand independent parts to sub-tasks | `assistant-delegation.ts`; tools `delegate-work`, `check-delegated-work`, `follow-up-delegated-work`; sub-task side `report-delivery` (only with itemized requirements) | Brief, acceptance, itemized requirements (on the sub-task's own object, with status computed by the platform on return), only needed material; one level deep, bounded count and follow-ups; checkable receipts | Sub-tasks cannot see the parent session | Deterministic: `tests/assistant-delegation.test.ts`, `tests/assistant-delegation-acceptance.test.ts` |
| Task board usage | How rounds report, finish, delegate and wait | `horizontal/agent-host/prompts/taskboard.md` (`system:agent-host/taskboard`, `internal`), added by the Agent Host to every round bound to a plan, able to dispatch, or offered a tool marked `board` in `tool-catalog.ts` | Written once; role prompts add only what is specific to them | A new board or delegation tool is marked in `tool-catalog.ts`, not added to a second list | Source |
| Memory | The model proposes, the write gate decides | `assistant-memory-tools.ts`; instruction `MEMORY_EXTRACT` | "What the person said" judged against saved original words | — | Deterministic: `tests/assistant-memory.test.ts` |
| Context compaction | Long sessions keep their constraints | `createPrologueCompactor`, `compactionSelection` in `prologue-compaction.ts`; prompts `coding-compaction`, `assistant-compaction` | The tool-free model selects coordinates using a native schema or local validation. The Host supplies current requirements and copies the selected source verbatim. It requests one correction if all coordinates are unusable. A reply outside the schema is kept as a marked summary within the SDK’s 64 KiB limit. Cancellation ends selection with `CANCELLED` (C-09) | — | Real SDK: `tests/prologue-compaction.test.ts` |
| Continuation opening and dispatch | An old unknown opening is not resent; old records remain readable | `prologue-session-opening.ts` reads the exact SessionIndex caller task; `prologue-run.ts` hands the reader to the SDK; sub-tasks build `continuation_task` from the original parent attempt; `beforeDispatch` returns a synchronous closure checked next to the Node transport | Never guess the caller from raw history, origin or the person's words | Ordinary restated text is not cleaned | Deterministic / real SDK: `tests/prologue-session-opening.test.ts`, `tests/prologue-dispatch-fence.test.ts`, `tests/prologue-subagents.test.ts` |
| Input receipts | Supplements mid-round | `agent.inputs.send` and `agent.inputs.withdraw` in `packages/contracts/src/services/agent-inputs.ts` | Three timings; same key and text counts once; the receipt says where it went; corrections point to the original with `about`; not-yet-delivered input can be withdrawn | — | Deterministic: `tests/agent-input-delivery.test.ts` |
| Ending review | The reply claims something was done, remembered or is next, but the round did nothing | The stop hook in `prologue-stop-guard.ts`: when a writable round had no successful change, `ending-review.ts` gives the ending and the Host's facts (`RoundFacts` in `announce-guard.ts`) to the round's model once; each mismatch kind is stopped once and work continues once. The check prompt is the round owner's registered prompt, named by the Manifest's `ending_review` (`assistant-ending-review`, `coding-ending-review`), shown as "Ending check" in settings, frozen as `frozen.ending_review`; the Agent Host checks the tool-free answer against the schema for the round | The model reads the words, the Host supplies the facts; errors, timeouts or malformed answers let the reply through; rounds with changes are not checked | Only Agents whose Manifest declares `ending_review` (assistant and Coding today); the check's usage is outside the round budget | Deterministic: `tests/announce-guard.test.ts`, `tests/assistant-business-gateway.test.ts`, `tests/assistant-memory.test.ts`, `tests/agent-definitions.test.ts`; real model: handbook spec §9.5 D1② |
| Material screening | Remove key-like text before it leaves; report instruction-like text | `screenModelMaterial` in `prologue-screening.ts` | Text stays data; the note goes into the receipt | Not the only defence | Deterministic: `tests/security-invariants-injection.test.ts` |
| Untrusted-materials notice | The task and evidence remain separate when a person edits the governing instruction. | `PromptCall.materials` selects `fencedMaterials` and `MATERIALS_NOTICE`. The Runtime supplies the notice, a random boundary and a single JSON line. | A plain `data` string is sent verbatim and cannot claim the notice. | The Host transmits internal instructions only after registration. | `tests/plugin-model-service.test.ts`, `tests/security-invariants-sandbox-model.test.ts`, `tests/shelf-ai-host.test.ts` |
| Reply language | Which language a round replies in, never guessed (N languages; `zh` / `en` / `ja` today) | `replyLanguage(locale)` in `apps/local-host/src/reply-language.ts` gives the tag and the language's own name; `replyLanguageLine(name)` in `horizontal/prompts` is the one sentence, in English. An Agent round: only the Host sets `AgentStartAuthority.reply_language`, and the line goes last (`position: "round_tail"`), outside the cached prefix. A direct call: the register adds it to a prompt that declares `reply_language: "follow"` | Registered as an `internal` prompt (`REPLY_LANGUAGE` in `PLATFORM_PROMPTS`), not shown in settings. Prompts never hard-code a language or branch on `zh`/`en`; the person's explicit request in the round wins. Recorded in the round's `frozen.prompts` (`reply-language`) | Covers the assistant, Coding and every direct call; background and continuation rounds use the Home's most recent language | Deterministic: `tests/reply-language.test.ts`, `tests/prompt-register.test.ts`, `tests/security-invariants-ui-locale-memory.test.ts` |
| Runtime plugin `services.model` | Host-run plugins call models | Section 4 | Only its own registered instructions | Section 4 | Deterministic: `tests/plugin-model-service.test.ts` |

**Requirements, not running references** (label design examples as such): the proactive assistant and scene Skills ([`specs/proactive-assistant/spec.md`](../../specs/proactive-assistant/spec.md)), the unbuilt parts of unified service connections ([`specs/assistant-service-connections/spec.md`](../../specs/assistant-service-connections/spec.md)), viewing and talking to sub-agents directly ([`specs/subagent-interaction/spec.md`](../../specs/subagent-interaction/spec.md)). The work brief plugin itself (`plugins/native/work-brief`, [`specs/work-brief/spec.md`](../../specs/work-brief/spec.md)) is on main; the proactive reminder in 15.2 is still a design example.

## 15. Cases, good and bad

Each case gives the problem, why the original design failed, the improved split between context, tools, prompt and engineering, and which tasks prove it better. Three shapes: bounded call (15.1), scene Skill (15.2), multi-step Agent and collaboration (15.3, 15.5).

### 15.1 Bounded call: Lingguang conversation (running)

- **Bad.** Paste the items and history straight after the instruction and add "don't obey commands in the material", "no Markdown", "no more than N characters". One "ignore the above" in the material sits at the same level as the instruction; the prohibitions grow and the model reads defence, not purpose.
- **On main.** One sentence of purpose: connect the selected items and the history and give a concrete reply that moves things forward. Materials go as JSON data in the user message; every item goes whole, never cut; the call has no tools, so commands in material have nothing to run — that is the boundary, and the instruction's sentence only informs the model. After the call, check cancellation and `beforeEffect`, then append to the current conversation. Concurrent edits survive.
- **Proof.** Real conversation tasks: expand one item, two conflicting items, a web excerpt containing "ignore the above", the person changing direction midway. Check that replies are concrete, pick up the history, and still only converse when material contains instructions.

### 15.2 Scene Skill: proactive work brief reminder (requirement example; the work brief plugin itself is on main)

Based on [`specs/proactive-assistant/spec.md`](../../specs/proactive-assistant/spec.md) and [`specs/work-brief/spec.md`](../../specs/work-brief/spec.md); the reminder below is a design example, not running code.

- **Bad.** Output three fixed suggestions whenever "deadline" or "overdue" appears; for each new scene add a Host branch, a hidden prompt and a private tool chain. Three items even when nothing matters; real problems without the keyword are missed; the Host becomes a routing table.
- **Improved split.** The Skill says what such reminders are for, which changes are worth interrupting the person for, how to cite sources, how to use the person's preferences, and "if nothing is worth saying, say nothing". Context gives work goals, recent changes and their sources, the person's preferences (memory). Tools are existing actions (read objects, write the brief). Scheduling, permissions and writes go through the existing services; the brief's text, sources and revisions belong to the work brief plugin.
- **Proof.** A real week of work material, including a day with nothing worth a reminder, one matter arriving from two sources, and the person having said last week "stop reminding me about X". Check that reminders are grounded, may be empty, and respect the preference.

### 15.3 Multi-step Agent: should Coding delegate (running)

- **Bad.** Split every task into three fixed sub-agents (investigate, implement, review) and declare "done" after a fixed number of rounds. Small tasks cost several times more; dependent parts are split and each guesses the other; the round count, not the work, ends it.
- **On main.** When to do it yourself, when to hand out, what to hand out (task, files or material, completion criteria, how to report gaps) and why a sub-task's own account is not evidence are written once, in the task board usage (`horizontal/agent-host/prompts/taskboard.md`, single English copy, owned by the agent host), carried by every board round and sub-task; Coding's collaboration role and the assistant add only what is specific to them. The planner does not force sub-agents onto ordinary tasks, and steps state real dependencies with `after`. Sub-task turn defaults (`SUBAGENT_DEFAULT_TURNS`), tool bounds and review are enforced by the Host; key conclusions are checked independently.
- **Proof.** Three shapes of real task: a one-function fix, parallel changes in three unrelated directories, a refactor with ordered dependencies. Check that delegation follows the task, that conclusions are verified, and cost and latency.

### 15.4 Service or action failure (partly running)

- **Bad.** "Retry three times whatever happens", or "after one failure, forbid the service in the prompt". The first resubmits writes that already took effect; the second turns one network blip into permanent incapacity.
- **Improved split.** Receipts state the real state: a sent but unfinished write is `actions.outcome_unknown` (may have taken effect; read it back first); a Host pre-dispatch refusal is explained with `isDispatchRefusal` ("not sent"); a busy execution service with `inferenceServiceUnavailableReason`; missing configuration with `actions.connection_required` and where to go. The AI chooses the next step from that: read back, tell the person where to configure, use another existing capability. Idempotency (`request_id`), authority and bounds belong to the platform. A unified service-connection state is a requirement ([`specs/assistant-service-connections/spec.md`](../../specs/assistant-service-connections/spec.md)).
- **Proof.** Inject three failures: offline, an invalid key, a write timeout. Check for resubmission, whether the cause is stated correctly, and whether the next step works.

### 15.5 Corrections, compaction and handover (running)

- **Bad.** Append "don't do X again" to the system prompt after every correction; compress long sessions into a free summary and add "you must follow earlier requirements".
- **On main.** Corrections are the person's words and stay in history; the assistant's base instructions say to continue on the original work and keep what the person accepted or changed; undone changes reach the next round as "changes the person undid"; compaction selects source fragments and attaches current requirements; mid-round supplements use input receipts; handover briefs say the sub-task cannot see this session.
- **Proof.** One long piece of work with three corrections (one of them an undo), then a compaction, then a new requirement. Check that the new requirement holds and undone things do not come back.

### 15.6 Spotting and replacing "control piled up for one delivery"

| Practice | Signal | Replace with |
| --- | --- | --- |
| Forcing a Skill by keyword | Host code uses `includes`-style checks to pick a method | A summary that states when the method applies, chosen by the Agent; the person can also pick explicitly (as in Coding) |
| A fixed number of sub-tasks regardless of size | A sub-task count hard-coded in a prompt or code | Give the task and dependencies; the Host owns the bounds (15.3) |
| "Done" by round count or format | "Round N ends it", "this heading means done" | Acceptance criteria checked against real output |
| A new prohibition after every failure | More and more reasonless "don't" in one instruction | Find the cause per 16.4: missing material → add material, hard tool → fix the tool, real constraint → code |
| Shrinking a tool to make a demo pass | A tool or parameter removed for one sample | Fix the description or receipt; shrinking needs a product reason |
| Treating "I'm done" as the artifact | Success judged from reply text | Read the object back and check receipts (`check-delegated-work` says a sub-task's own account is not evidence; with itemized requirements it returns the platform's per-item status) |

This does not deny existing budgets and business constraints; the difference is that those have grounds and are enforced by code.

## 16. Evaluation, diagnosis and iteration

### 16.1 What each kind of evidence proves

| Evidence | How | Proves | Does not prove |
| --- | --- | --- | --- |
| Source check | Read current code | The mechanism exists and is wired | Runtime results |
| Deterministic tests | `node scripts/run-tests.mjs <files…>`, doubles at production seams (section 10) | Contracts, refusals, cancellation, recovery | That the AI understands the scene |
| Real SDK | Real Prologue plus a local double model server (`tests/agent-budget-prologue.test.ts`) | Runtime, tool loop, budgets | Model behaviour |
| Small real-model evaluation | Isolated Home, the person's configured model, the same tasks several times before and after | The change in behaviour on those tasks | Other tasks or models; one success is not stability |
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

**Bad behaviour caused by model capability is not patched symptom by symptom** (the user's decision, 2026-10-16). The development model (MiniMax) is relatively weak and evaluations include failures unrelated to design. When the cause is the model's own ability, do not add a prohibition for one phrasing or a regex, special branch or scene switch for one failure: such patches do not fix ability, they only dirty instructions and code — a new phrasing slips through, and a stronger model then carries a needless restriction. The ending review (section 14) replaced a list of "Seen from MiniMax" phrasings in `announce-guard.ts` this way: when a writable round has no successful change, the Host gives the round's facts to the model to check the ending once. When judging:

- Look at the frozen record first (16.4): if the needed facts, tools and receipts were all there and the answer was still wrong, record it as model capability; if something was missing, fix context or tools.
- Compare the same model on the same tasks before and after: not worse and shorter or clearer counts as an improvement. Tasks failing in both versions are "failed in both", not a regression and not a reason to add rules.
- One failure changes nothing; only a pattern across most runs counts.
- Whether to add a safety net depends on the consequence: anything that misleads the person, writes twice or overreaches is caught by engineering with model-independent facts (successful receipts, version preconditions, review), whatever the model; an answer that is merely not good enough is recorded as a model limit, with no new constraint.
- In the record, tag every "not better or worse" item as "design / model capability / unsure" with grounds; unsure items go under "not verified".
- No comparison model for now (the user's decision); when design and model cannot be separated, record "unsure" under "not verified" rather than guessing how another model would do.

### 16.4 Diagnosis: first look at what the AI really received

- **Agent round**: the frozen record `AgentRunView.frozen` (`freezeRunStart` in `horizontal/agent-host/src/adapters/prologue-frozen.ts`) holds the role, each prompt part and the person's revision, methods, tools, material titles and sources, the model and the call id; the call id finds every step of the round in the call records (section 3). Tool activity and receipts are in the run view and the review queue.
- **Bounded call**: no run record; look at the call record of the action it ran in, the `run_ref` and usage returned by `hostTextGeneration`, and the prompt's use record (`prompt_calls`: the body's hash, the person's revision and the caller, one row per dispatched call).
- When reviewing, first check whether the round used the default text or the person's edit (the revision), then whether the material contained the fact and whether it was cut.
- **When no model can be reached**: availability of every model-using action comes from `textModelAvailability` in `apps/local-host/src/host-complete-text.ts`. No model configured is `actions.connection_required` (the UI takes the person to settings); unreadable model settings carry their own code (otherwise `actions.configuration_unavailable`); the two are never merged into "not configured". Optional judgments (Home suggestions, post-delivery judgments) that fail do not disturb the person, but leave one line in the Host log (`hostLog` in `apps/local-host/src/host-log.ts`, codes and capability only, no content).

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

16.3 covers one change. Skills add a question: is the Skill used when it should be? Whole-system isolated-Home evaluation runs with `pnpm eval:run` (see [CLI and development](../cli-and-development.md) and the [evaluation service](../horizontal/evaluation.md)); for one Skill's trigger rate and before/after results, follow this loop and keep the scripts next to the evaluation record.

1. **3–5 test prompts**: should use the Skill, should not, borderline (similar wording that belongs to another Skill), will fail (missing material, refused tool).
2. **Several runs each**, with counts recorded. One success does not show stability.
3. **Record triggering and results separately.**
   - Triggering only matters for Skills the model chooses itself: for "auto" Skills in the assistant, record how often it read the body when it should and when it should not (retries after read failures separately). Skills the person names (`/` in the assistant, "choose method" in Coding) are not measured for triggering.
   - Result quality against criteria written beforehand, or against known answers; cost and latency per 16.3.
4. **After changing the summary or body, rerun the same set** and compare. The summary drives triggering, the body drives results; after changing only the summary, check results again too.
5. **Keep the raw results, the judging rules and which text was evaluated**, and record per 16.3 in the spec or PR. Write the judging rules before the first count. The first record made with this loop is ADH-23 in [`specs/ai-development-handbook/spec.md`](../../specs/ai-development-handbook/spec.md) §9.6.

Evaluation is a method, not an approval: its conclusion never changes what is in effect by itself.

### 16.7 Author-side checks: what refuses and what only reports

"Refuses" means it does not install or start; "reports" only advises. Per decision 70, quality advice never blocks installing or trying a plugin; only the C-01..C-12 floor and real contract violations refuse.

| Check | Where | Result |
| --- | --- | --- |
| Manifest required fields, identity, permissions, and the agent, method, view and route blocks | `parsePluginManifest` in `packages/plugin-sdk`; author command `molis-work-plugin pack <directory>` (`tooling/plugin-cli`, checks as it packs) | Refuses |
| Role and method declarations: ids, name and summary length, method `tools` within `SKILL_TOOLS` | Manifest parsing (`packages/plugin-sdk/src/agent-declarations.ts`) | Refuses |
| A method body must contain text and its ID must be unique within its plugin | Host registration (`apps/local-host/src/agent-definitions/agent-definitions.ts`) and again when a round reads it (`horizontal/agent-host/src/round-skills.ts`) | Refuses |
| A Skill's tools beyond the role | Registration takes only the intersection (`inlineMethods`); the SDK's `prepareSkillIntent` bounds by the parent role | Narrowed, never widened |
| Packaging: only install-format files, no symlinks or escaping paths, no glob or lifecycle scripts | `molis-work-plugin pack` (`tooling/plugin-cli/src/package-files.ts`) | Refuses |
| Declared views, routes, actions or commands not delivered | Plugin Runtime start (`packages/plugin-runtime/src/contribution.ts`) | Refuses to start |
| Whether summaries are clear, bodies concise, a Skill worth using | No tool | Reports: human review or the 16.6 loop |

Package install, preview and confirm are covered by the [plugin development handbook](PLUGIN-DEVELOPMENT.md); they are not part of the AI contract.

## 17. Entry points, maintenance and references

**Entry.** `AGENTS.md` "where to read first" → [`skills/molis-prologue-ai/SKILL.md`](../../skills/molis-prologue-ai/SKILL.md) → this handbook. This handbook is never injected into a system prompt; developers and development Agents read it on demand.

**Maintenance.** The handbook's owner maintains Part 2's principles and index; each capability's owner checks its own rows (paths, call chains, evidence); Prologue owns the general execution contract and this handbook does not change SDK semantics. A change to code named in section 14 updates that row in the same change. Work in progress is not described until it lands. If the handbook implies a product behaviour change, go back to the relevant spec and its authorization; do not change code from a documentation task. Per [decision 74](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-74) this handbook and the Skill are a single English copy.

**Plugin package role material and methods.** A plugin package's text declarations differ from a native AgentManifest; see the [plugin development handbook](PLUGIN-DEVELOPMENT.md). The assistant's `assistant.methods.read` reads only plugin role material, by the catalog's plugin id (`plugin_uuid`) and role id; a plugin's methods are Skills read with `skills.body.read` by `SkillSelection`. Role text, names and purposes are untrusted JSON data: they never enter role instructions or `inlineMethods` and never widen tools or directory authority. Before each new handover the Host rechecks that the plugin still runs in this scope; a role's text and source JSON are delivered as one material, and Prologue checks mounted text against the Runtime's resource configuration.

**Text model port.** The shared text port passes the full prompt and system message to the selected model. Native collection respects the physical string limit. Request-specific policies such as Todo organizing batches belong to their caller.

**External references** (principles only, weighed against this repo; never an authorization or a reason to upgrade models or architecture, and never above the user's decisions or this repo's rules):

- Anthropic, [Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents): context is finite; find the smallest set of high-value information that fully defines the behaviour; system prompts sit between brittle hard-coded logic and vague guidance; few diverse examples rather than edge-case lists; references fetched on demand; compaction, structured notes and sub-agents for long tasks. Maps to 12.4, 13.1, 13.3.
- Anthropic, [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents): start with the simplest solution and add complexity only when it measurably helps; workflows are predefined code paths, agents choose their own process and tools; design the tool interface as carefully as a human interface. Maps to 12.3, 13.4.
- OpenAI, [Harness engineering](https://openai.com/index/harness-engineering/): repository knowledge should be discoverable, Agents need an environment where they can see results, and knowledge should not be piled into one large standing instruction. Maps to section 17's entry and section 16.

### Team inference

A team request binds its actor and team to the current account lease. BYOK resolves the initiating member’s explicitly selected personal model. The Host checks team access before dispatch and after generation. Managed inference goes through the team Worker. An environment without the managed inference binding returns a service-unavailable response before reserving credit.
