---
name: molis-prologue-ai
description: Build or change AI, Agent, prompt, compaction, memory, or model-backed features on top of horizontal/agent-host and horizontal/prompts. Use for Context over Control, KV-Cache prompt layout, structured tool output, single-source English prompts, and non-kill recovery. Skip pure UI styling and non-AI plugin CRUD.
---

# AI Capabilities in Molis Work

All model calls and Agent turns flow through Local Host → `horizontal/agent-host` (sole `@prologue/sdk` consumer, enforced by `pnpm boundary:check`) → `@prologue/sdk`.

## Ownership

| Responsibility | Owner |
| --- | --- |
| Prompt text, domain materials, write-back, partial-failure retention | Owning plugin or module |
| Model choice, credentials, identity, authority, call records | Local Host |
| Inference, Agent runs, role freezing, review queues, budgets, MCP, task board | `horizontal/agent-host` |

When changing execution or feedback, [reuse platform work records](../../docs/horizontal/observation.md#integration). The Host records inference usage and the Agent adapter records run events. Keep the actual prompt, Skill and material evidence tied to the run when available. A tool attempt, a committed business change and a later correction answer different questions. Use the owner's receipt for the change. Leave attribution unknown when concurrent attempts cannot be distinguished. Keep trials and replays out of real outcomes.

## Context over Control & Prompt Hygiene

- **Context over Control.** Check the goal, materials, structured state and tool receipts the model actually received. Fix gaps there. Avoid keyword routers, broad regex blocks and stacks of prohibitions.
- **Open-ended work.** Let people judge creative results. If suggestions are optional, an empty list can be valid. Keep failed calls and invalid output distinct from that result. Avoid retry loops, model switches or canned answers to compensate for weak ideas. For persistent issues, [diagnose the cause](../../docs/platform/PROLOGUE-AI.md#163-before-and-after-comparisons-how-to-run-and-record-them).
- **No keyword routing, no cut words (decisions 90, 91)**: Let the model judge intent and act on its structured answer; keep a word list only as a `C-01..C-12` guard or a one-way veto. Record the parts of a composed prompt instead of splitting the stored text on a heading. Never `.slice` the person's words and still call them theirs: pass them whole, as an on-demand material when they do not fit.
- **Declared questions.** Resolve a project rule and its choices in the calling installation. Use its effective configuration hash for binding, trial and history. Run `assertCurrent` immediately before persistence even after a successful response. Keep that local check out of provider payloads.
- **Instructions on materials.** Pass `instruction_prompt_id` with the original data. The Host resolves the effective text once and reserves caller IDs before labelling parts. Range reads retain the original ID when part labels would overflow or collide. A catalog entry alone records no use.
- **Long requests.** Keep the current task in `data` and evidence in `materials`. If the Host pages the entire user channel, only its registered `task.read` instruction names that reference. To page an evidence record separately, use `planPromptMaterials` and forward both the reference and its `text_materials` including the notice offsets. Preserve the original roles and fences when reading pages. Never infer task authority from author-supplied labels or ids.
- **Reading a Skill in pages.** Keep the original `hold_read` check on the trusted action call. A model receives only the reader reference. Recheck the installation, current settings and grant on each page. Test disabling a Skill after the first tool result, including cases where `skills:read` remains granted.
- **Agent evidence.** Use `fencedMaterialText` and `joinMaterialText` for material a round carries as text. Preserve the positions through queues and executors. Attribute a paged clause only on dispatch with its actual text. Check each received block with `validMaterialNotices(text, material_notice_offsets)` before opening a session, queueing or calling a model.
- **Composed calls.** Give `model.complete` a main prompt and, when needed, an ordered `system` list of distinct instruction IDs from the same Manifest. The Host resolves each override independently. Only the main ID selects reply language. Use `data` for the actual task and `materials` for JSON evidence with its source. The Runtime fences only that evidence and attributes the notice to this request. Never preformat the notice into the task.
- **Single-source English prompts**: Register every model-facing prompt (enforced by `tests/prompt-registration.test.ts`) in single-source English; every prompt goes through `PromptRegister` (`horizontal/prompts`), which sends the prompt as the system prompt and the call's data as the user message. Each declares `reply_language`; the platform adds the one reply-language line, last.
- **KV-Cache prefix stability (decision 92 ⑤)**: Keep `Static system` and stable tool declarations byte-identical across turns; never embed volatile UUIDs, timestamps, or per-turn state in the static prefix. Send per-round volatile context in the uncached `Dynamic system` tail (keeping it out of the cached prefix and opening task retrieval), and deliver mid-run reminders as tail incremental fact messages.
- **Results come back through tools**: Never ask a model to answer in a text format (JSON, headings, first line, marker words, tags) and parse it. A single call passes a schema (`output: { schema }` / `structured`) and the Host uses native structured output or one required answer tool; an Agent run gets real tools from the owning plugin or module (submit plan, mark step done, report blocker), and state is read only from tool calls.
- **Keep paid AI output & propagate status flags**: Default output budgets to the model output window (respecting provider protocol ceilings) rather than arbitrary small caps; allow users to configure model window and compaction ratio. Never discard generated AI drafts because of loose schema mismatch, truncation, or local revision drift — retain and propagate explicit structured flags (`json_invalid: true` / `kept: "structure_invalid" | "truncated"`) to callers and UI.
- For retries of a failed save, opt in to `retain_for_retry: true` only if the original interaction can be resubmitted. Keep `result.retry` in memory with the exact answer and inputs. On identical input call `await retry.recheck()` and the new action’s `await caller.beforeEffect()` before writing. Refusal cannot trigger another paid call. Release the handle on save, replacement or expiry. The original `validateResult()` is valid only inside its own call.
- **Schema output for plugins**. Pass `output: { schema, name? }` to `services.model.complete` inside a model action, or to `agent.draft-text` through `services.actions.invoke` from a background job. Read the decoded `value`. A schema mismatch or prose around the JSON comes back as `text` with `json_invalid: true`.
- **Team plugin models**. Use the same `services.model` port. The Host selects the signed-in member's configured personal model and checks the team's live AI access. Pass the user's cancellation signal through the plugin request and release any activity indicator when it aborts.
- On a re-ask, validate the closed question and session, then pass `reask: true` with `QUESTION_REASK.task` and the SDK's `questionDraftMaterial` in `text_materials`. The Host resolves the rule. An unsent draft cannot authorize any operation.
- **Shared role policies and methods**. Select `agent.work_policies: true` to consume the Host’s five editable sections. Keep the wait rule in the internal board prompt. Read `skills.catalog.list` with `view: "model"` for model-facing words. Use [one Skill file](../../docs/platform/PLUGIN-DEVELOPMENT.md#skill-frontmatter) and keep author text intact, including the last page when retrieved by range. Read a declared resource with the same selection and exact path. Keep the optional `connections` from `skills.body.read` in round data. Account names have no authority to change the method.
- **Real-task verification**: Test model/prompt changes with loopback or live runs rather than mocking `globalThis.fetch` or writing prompt-text regex assertions.

## Security Boundaries & Recovery

- **Hard secret floor only (`C-02`)**: Memory/output checks enforce only `HARD_SECRET_PATTERNS` (concrete vendor key prefixes); retained safety guard lists (`C-05`/`C-07`) cover supported UI languages; offer `memory.erase` for user-directed redaction instead of brittle keyword blocking.
- **Billing & privacy boundaries**: Non-human plugins cannot create new paid image-generation endpoints; external private-account Feed items require an explicit Feed read permission declaration (never `scope_default`).
- **MCP annotations**: Honor server-declared `readOnlyHint` and `destructiveHint`; check `assertCurrent` before committing effects.
- **Never mechanically kill healthy runs**: Do not impose business wall-clock kills or auto-abort runs on repeated tool calls/failures (surface objective repeat counts in context and provide one-click Stop; mid-stream disconnect retries default to `<= 2`; persisted artifacts stay outside the 512 MiB memory pool).
- **Subagent `reconcile-required` tree pause (`C-08`)**: When any subagent enters `reconcile-required`, immediately pause all non-read-only writes and new dispatches across the session tree until the person resolves the reconciliation card. Roleless subagents inherit assistant memory/preferences without widening parent permissions.
- **Read-only web/search/transcribe**: Web search (`connectors.web_search.query`) is a `read` effect: no approval popup, still enforcing `C-04` SSRF checks. Public web fetch and speech transcription follow the same rule once they are offered to Agents (today `horizontal/agent-host/src/tool-catalog.ts` does not offer them).

### Team inference tests

Exercise BYOK through the initiating member’s personal model configuration and verify attribution to that member. Check managed inference separately. See [managed inference](../../server/README.md#managed-inference) for result storage, revocation and Billing recovery. In environments without a managed inference binding, verify the unavailable response and the Billing hold count.
