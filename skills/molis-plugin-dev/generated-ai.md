# Generated Plugins: AI Through Prologue

This chapter is mounted by Studio's design and code Agents. It applies the [Prologue AI Skill](../molis-prologue-ai/SKILL.md) to plugins authored in Plugin Studio. The platform supplies the Runtime and the current round's language.

## Design

- State which materials the model reads, what it produces, where the result is shown or saved, and when the person confirms. Trigger AI from an explicit command button, never from an automatically refreshed query.
- Declare `model:invoke` in the Manifest and `scheduling: "concurrent"` on the calling action. Never add provider HTTP calls, credential forms, or hardcoded model names.
- Missing model, timeout, empty answer, invalid structure, and cancellation preserve the user's input and previous results. Show the status clearly with a retry action; never present placeholder text as success.
- Check the current catalog for multi-round tools, streaming conversation, or image support. `services.model.complete` promises one text completion; prompts cannot fabricate missing platform features.
- A generated plugin's action cannot ask follow-up questions mid-action and resume (`ask-user` and `suggest-action` belong to Agents, not actions). Put required subject, audience, quantity, or tone into the submitting form's fields and mark required inputs clearly. When required input is missing, throw a declared error code naming what is missing while keeping the draft intact. Put next steps such as "Generate another" on explicit buttons.

## Implementation

Declare model instructions with `defineInstructionPrompt` in `PluginDefinition.instructions`—never inline at the call site—and pass them to `services.model.complete` via `instructed(instruction, data)`. People can edit instructions in **Settings › Prompts**, and installed runs automatically use the person's override:

```ts
import { ActionError, defineInstructionPrompt, instructed } from '@molis-ai/molis-work-plugin-sdk';

export const summaryPrompt = defineInstructionPrompt({
  owner_id: '<this plugin uuid>', prompt_id: 'summary',
  used_by: [{ key: '<prefix>.prompt.summary.place', fallback: 'Note key points' }], // or [{ literal: 'Note key points' }] without a locale pack
  title: 'Extract key points', purpose: 'Turn a note into useful points for later review',
  body: 'Read the note. Extract its conclusions, decisions and tasks for later review. Keep the original terms and do not invent missing details. Return only the points, one per line.',
});

// Inside an action handler that declares model:invoke and scheduling: "concurrent":
const { text } = await services.model.complete(instructed(summaryPrompt, originalText));
const summary = text.trim();
if (!summary) throw new ActionError('<code this plugin declares>', 'No text was generated; try again');
await caller.beforeEffect();
```

- Explain whom the step serves, what good output looks like, and what to exclude. Do not copy the example for an unrelated task. Let the content decide length and count unless the UI imposes a real product constraint (such as a card fitting three lines); when a constraint exists, state why in the prompt and validate the returned result in code rather than trusting prompt compliance alone.
- Declare every instruction in `PluginDefinition.instructions`: unique `prompt_id` (lowercase letters, digits, hyphens), `title`, `purpose`, `used_by` (`PromptPlaceText[]`: locale-key refs `{ key, args?, fallback? }` or `{ literal }`), and `body`. Pass only declared instructions to `instructed`.
- When a usage label embeds a translated feature name, put the whole sentence in a locale key and pass the feature name via `{ name: "feature", kind: "ref", ref: { key: "<prefix>.feature.name" } }` with a readable outer `fallback`.
- Pass changing data (user input, stored records) as `instructed`'s data—never concatenate untrusted data into the instruction body. Fence files and pages with contracts' `fencedMaterials`.
- Installed runs read the installed plugin's declared default body plus the person's Home override. Live Studio sandbox trials run the current draft build's body directly so authors see their edits immediately. Never accept project, installation, or default prompt bodies from business input.

Validate returned text and structured values before saving, and always `await caller.beforeEffect()` right before writing. On parse failure, preserve the user's original input and never write a fake default success.

The call chain is `services.model.complete` → Local Host → this Home's Prologue Runtime → model. The Host owns identity, grants, credentials, and cancellation; timeout and reply length belong to the plugin (`timeout_ms`, `max_output_tokens`; omitted waits until answered or cancelled and derives reply length from the model window). Plugin code never contacts model providers directly.

`complete()` returns `{ text }` and an inference receipt; do not assume streaming frames or a run directory. When the plugin needs data back, pass `output: { schema, name? }` (a standard JSON Schema object): the Host asks the model for that structure, checks the answer against it, and returns the decoded answer as `value`. An answer that is not that JSON alone (a whole code fence is allowed) or does not fit comes back as `text` with `json_invalid: true`; keep it as a draft and never scan the text for braces or strip fences yourself. Host re-checks installation/action authority and cancellation before dispatch and before returning; plugin code still validates domain semantics before writing.

Reuse a persisted request identity on retry—generating a fresh timestamp or random idempotency key per attempt risks duplicate effects. Never claim retries prevent duplicate billing unless the platform capability declares idempotency.

## Verification

Automated checks and acceptance use model stand-ins to prove wiring, output shape, persistence, and error recovery—not model quality. Live Studio trials can call a configured model using the draft's own instructions. In the Isolated Test Sandbox, verify declared error codes and preserved drafts/previous results; after install, verify user prompt overrides, the main path, and recovery.

## Plugin Role Material and Methods

Any plugin (runtime signing and trust tiers are retired; all plugins share UUID identity) may declare zero-privilege role material and methods (see [authoring.md](authoring.md#package-methods)). The Host surfaces them as attributed, untrusted JSON data (`C-05`), never concatenated into system/role prompts or `inlineMethods`.
