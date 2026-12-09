# Model Calls, Prompt Registration & Agent Roles

## 1. Choose the Right Execution Shape

1. **One bounded model call** → Plugin uses `services.model`; Host code uses `hostTextGeneration`. Never wrap a single completion inside an Agent loop for uniformity.
2. **Multi-step work with tools** → Declare an Agent role in Manifest `agent.roles[]`.
3. **New orchestration boundary** → Add a clean adapter inside `horizontal/agent-host`.

## 2. Action Definition & Handler Contract

- Declare permission `model:invoke` (or read-only `model:read` for `choices()` / `availability()`), `scheduling: "concurrent"`, and a truthful `effect` (`read`, `local_write`, `exec`, `external_send`, or `destructive` — never inferred from the name). Declare `action.execution` facts (`timeout_ms`, `cost`) only when real; Work imposes no default business timeout.
- **Handler lifecycle (`C-09` vs. local saves)**:
  1. Read input snapshot → pass `caller.signal` into the model call.
  2. After the model returns, call `await caller.beforeEffect()` right before committing to enforce **`C-09` cancellation and revocation stop-writes**.
  3. **Distinguish `beforeEffect()` from single-user CAS**: Never reject ordinary local single-user saves with `409` CAS or discard a paid model answer — merge concurrent edits or retain both versions cleanly ([`molis-plugin-dev/continuity.md`](../molis-plugin-dev/continuity.md)); reserve strict revision/fingerprint checks for multi-device sync (`C-12`) and protected human decisions.
  4. For nested actions or scenes, retain outer checks with `retainActionAuthority(caller, originReference, caller.beforeEffect)`.
  5. Empty answers, timeouts, and errors never masquerade as success; always preserve the person's input.

## 3. Wiring Model Inference

Every plugin (built-in, Studio-authored, or installed) accesses models through Plugin Runtime `services` — never holding keys or importing `@prologue/sdk`. Missing model configuration returns `actions.connection_required`.

- **`services.model`**:
  - Callable only inside the plugin's own concurrent action declaring `model:invoke` (refused elsewhere with `plugin.model_*`; calling after the action returned fails with `actions.expired`).
  - Signature: `context.services.model.complete(instructed(ownInstruction, data), { selection?, system?, output?, images?, timeout_ms?, max_output_tokens?, onText? })`.
  - Host invokes `beforeEffect()` before dispatch and after return; plugin still calls `await caller.beforeEffect()` and synchronously calls `result.validateResult()` right before committing.
  - **No platform ceilings on `timeout_ms` or `max_output_tokens`**: Pass what the task needs, or omit to wait without a synthetic clock and size output from the selected model's context window (only malformed values fail with `plugin.model_request_invalid`).
  - **Structured output**: Pass `output: { schema, name? }` to have the Host request that structure (Prologue `local` check) and return the decoded answer as `value`; plugins never write their own fence-stripping or brace-scanning parsers.
  - **Preserve paid results**: With `output: "json"` or `{ schema }`, an answer that is not JSON (or does not fit the schema) still returns as `text` with `json_invalid: true` — keep it (as a draft or raw text) rather than discarding paid output.
- **Model selection**: `selection: { provider_id, model_id }` targets a configured model (`availability(selection)` probes the same target; omitted uses default). Unusable selections fail cleanly — never silently substitute another provider or environment model. Addresses and keys never reach plugin code.
- **Host code (`hostTextGeneration`)**: Use when Host code needs execution receipts, structured output, progress, or usage (never assemble providers/credentials manually or poll runs).
  - `structured` accepts `local` or `native` with supported schemas (unknown keywords fail rather than silently dropping). With `native`, OpenAI-compatible endpoints receive `strict: true`, so that call site explicitly closes its own object schema while platform schemas stay open.
  - Decode plain JSON via Agent Host's `decodePrologueJsonOutput` (never copy private JSON/fence parsers). Answers failing structure or hitting output-token limits return as text with `kept: "structure_invalid" | "truncated"` and no `structured`; only cancellation or revocation drops a returned answer (`C-09`).
  - `onProgress` displays progress only and never authorizes writes. Usage distinguishes reported / estimated / unknown (`unknown` is never `0`; unreported models never copy the requested model). No automatic format-repair loops by default; any retry goes through budget and authority again.
- **Coding short drafts (`agent.draft-text`)**: Commit messages and continuation summaries register in `CODING_INSTRUCTIONS` and pass only the `prompt` ID + separate `material` via `services.actions.invoke("agent.draft-text", ...)` (`plugin` audience only under `UnifiedPermissionService` `scope_default`; humans, Agents, workflows, and MCP cannot call it directly) → `apps/local-host/src/model-draft.ts`. Model discovery reads `configuredModelChoices` metadata without decrypting keys.

## 4. Registering Prompts & TypeSafe Judgments

- **Plugin instructions**: Declare in `src/prompts.ts` with `defineInstructionPrompt({ owner_id, prompt_id, title, purpose, used_by, body })` (export as `<PLUGIN>_INSTRUCTIONS`, attach to `PluginDefinition.instructions`; `used_by` is `PromptPlaceText[]` of locale key `{ key, args?, fallback? }` or `{ literal }`). Pass `instructed(instruction, data)` — never bare strings. Instructions state requirements only; user material and parameters travel as `data`. Host resolves effective text via `resolveModelPrompt(home, prompt, pluginId)` (applying user overrides and recording usage); a call may use only its own plugin's instructions.
- **TypeSafe judgment prompts**: Plugin-owned questions declare via `defineInstructionPrompt` in `<PLUGIN>_INSTRUCTIONS`. Host-owned questions (`CONTEXTUAL_NEXT`, `CONTEXTUAL_SURFACE`, etc.) live in `apps/local-host/src/agent-definitions/system-prompts.ts`, register in `BUILTIN_INSTRUCTIONS` (`builtin-instructions.ts`), and add any new `system:<module>` display name to `SYSTEM_INSTRUCTION_SOURCES`. Read with `registeredInstructionBody` and compare cached wording via read-only `registeredInstructionRevision`. Unregistered `evaluateTypeSafe` sites fail `tests/prompt-registration.test.ts`. User-created judgment rules (Functions) are user data, not registered prompts.
- **Installed & Studio plugins**: Resolve prompts from the active build (installed bundle or Studio sandbox build) before applying Home overrides; registrations are per installation while overrides are shared per Home/owner/prompt, so uninstalling one copy never deletes another's registration.

## 5. Model Settings, Credential Binding & Image-Gen Boundary

- **Human URL edit on exclusive model configs (`C-02`)**: Only when the person manually edits the Base URL of a model config whose API key is **exclusive** to that config does the bound key migrate to the new URL. If the key is shared across multiple configs, refuse the edit; AI and plugins can never modify model URLs; switching to another existing connection counts as a connection change and refuses key reuse.
- **Same-origin fallback key rule (`C-02`)**: When runtime falls back to an alternate model without its own key, reuse the starting endpoint's key **strictly if scheme + host + port are identical (same origin)**; cross-origin fallbacks never carry the starting key.
- **Image-generation endpoint boundary**: Non-human plugins are strictly **forbidden from creating new paid image-generation endpoints** (`C-02` / billing boundary). Plugins consume existing user-configured image services through `image_generation` / `services.imageGeneration`.

## 6. Agent Roles, Characters & `services.agents.run`

- **Manifest `agent` block**: Each `agent.roles[]` entry declares `role_id`, `name`, `execution` (`read-only` default | `text-edit` | `workspace-write`), `workspace`, per-role `prompts` (so read-only roles never get writer prompts), and `host_tools`. Supply English prompt bodies in `PluginDefinition.agent_prompts` (or `prompts/<prompt_id>.md`), private Agent skills in `agent_skills`, and shared skills in top-level `methods`. Host registers them via `registerPluginAgentDefinitions` while running; Prologue hooks are always `forSession`.
- **Roles are versionless**: Role or tool-set updates take effect on the next round with nothing to bump. Each round's frozen record (`AgentRunView.frozen`) stores `role_id`, `execution`, and `host_tools` for inspection. When changing shared constants such as `BUSINESS_HOST_TOOLS`, list added/removed tools in the PR.
- **Characters**: Pass a personal or project Character's stable ID to the Host. Host resolves its current instructions and tools at round start, keeps them for that round, and rechecks ownership/membership before effects. Base and role instructions precede the Character; project, task, and `reply_language` prompts carry `position: "after_character"`.
- **Material notes**: When a `text_materials` entry needs an editable tracked note (e.g., `coding.auto-skill-catalog`), set `AgentTextMaterial.instruction_prompt_id` so `AgentHost.start()` resolves it from the plugin namespace instead of hardcoding prose.
- **Supplements**: Mid-round messages enter run context directly for the model to act on (no acknowledgement tool); verify completion from real tool receipts and state.
- **`BUSINESS_HOST_TOOLS` & task board**: Includes `board-open`, `board-plan`, `board-revise`, and `board-wait` (governed solely by `taskboard.md` and limited to the App's registered read-only checkers).
- **Running an Agent from a plugin (`services.agents.run`)**: Declare `agent.roles` and `agent:run`; action must be `scheduling: "concurrent"` (or a retained job); pass role, task, title, optional workspace ID, and optional time limit within contract bounds. Returns final assistant text plus session/run references. Cancelling the action, stopping the plugin, revoking the grant, hitting the time limit, or waiting for user input/review (`awaiting-input`, `awaiting-review`) cancels the nested run cleanly.

## 7. Error Translation

Explain unavailable inference services with `inferenceServiceUnavailableReason`; recognize Host pre-dispatch refusals via `isDispatchRefusal` ("not sent", not a network error); translate provider HTTP failures into calm actionable copy without leaking SDK internals. Throw structured `ActionError(code, kind, details)` so Host exits localize to `common.error.*`.
