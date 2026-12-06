# Generated plugins: AI through Prologue

This chapter is mounted by Studio's design and code Agents. It applies the [Prologue AI Skill](../molis-prologue-ai/SKILL.md) to generated plugins. The platform supplies Runtime and the current round's language.

## Design

- State which materials the model reads, what it produces, where the result is shown or saved, and when the person confirms. Call AI from a clear command button, not an automatically refreshed query.
- Declare `model:invoke` in the Manifest and `scheduling: "concurrent"` on the calling action. Do not add provider HTTP, credential settings or hardcoded model names.
- Missing model, timeout, empty answer, invalid structure and cancellation preserve the input and previous results. Show the state and retry action. Do not present a placeholder as success.
- Check the current catalog for tools across rounds, streaming conversation or image support. `services.model.complete` promises one text completion; a prompt cannot create missing features.
- A generated plugin's action cannot ask questions and continue. It lacks Agent `ask-user` and `suggest-action`; its result goes to the part as returned, without conversion into a questionnaire. Put required object, audience, quantity or tone in the submitting part's fields. Mark required values. On missing data fail with a code the plugin declares, naming the missing value; keep the draft for another submission. Do not ask the model to return a question or a `needs_input` continuation. Put a next step such as “Generate another” on an explicit button.

## Implementation

Declare model instructions with `defineInstructionPrompt` in `PluginDefinition.instructions`, not at the call site, and pass them to `services.model.complete` with `instructed(instruction, data)`. People can edit the instruction in Prompt settings; installed calls use the person's edit if present.

```ts
import { ActionError, defineInstructionPrompt, instructed } from '@molis-ai/molis-work-plugin-sdk';

export const summaryPrompt = defineInstructionPrompt({
  owner_id: '<this plugin id>', prompt_id: 'summary', version: 1,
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

- Say whom the step serves, what good output looks like and what to exclude. Do not copy the example for an unrelated operation. Let the content determine length and count unless the product has a real limit (e.g. a card with room for three points). State that reason and verify the returned result in code; invalid output fails even if the prompt asked for compliance.
- Declare every instruction in `PluginDefinition.instructions`: a unique `prompt_id` of lowercase letters, digits and hyphens, plus `title`, `purpose`, `used_by` (`PromptPlaceText[]`: locale-key references `{ key, args?, fallback? }` resolved in the reader's language or `{ literal }` for plain text) and `body`. Pass only declared instructions to `instructed`.
- For a usage label that includes a translated feature name, put the whole phrase in a locale key. Supply the name as an argument such as `{ name: "feature", kind: "ref", ref: { key: "<prefix>.feature.name" } }`. Set the outer reference's `fallback` to a readable usage label for when the plugin's locale pack is unavailable.
- Pass changing data such as user input or saved records as `instructed`'s data; do not concatenate it into instructions. Fence the person's files and pages with the contracts' `fencedMaterials`.
- An installed call uses the ID and default body of that installation's release, then the person's Home override. A newer release in another project does not fill missing declarations. A live trial uses the current build's body, without applying installed defaults or edits, so an author can check the latest instructions. No project, installation or default body in business input can choose a release.

`originalText` is already validated action input; substitute an error code the plugin declares. Get a valid result and `await caller.beforeEffect()` before saving or returning it. Check structured values and their meaning. If parsing fails, keep the original for recovery and do not write a false default success.

The call path is `services.model.complete` → Local Host → this Home's Prologue Runtime → model. The Host owns identity, grants, credentials and cancellation; how long to wait and how long a reply may be are the plugin's (`timeout_ms`, `max_output_tokens`, D-30; left out, the call waits until it is answered or cancelled and the reply is sized from the model's window). Plugin code never reaches a model provider directly.

`complete()` returns `{ text }` and an inference receipt; do not assume streaming messages, structural validation or a run-record directory. Host checks current action/installation authority and cancellation before dispatch and before returning the result. Plugin code still validates its domain result before saving.

Reuse the saved request identity for retry. A fresh timestamp or random idempotency key per attempt can duplicate effects. Do not claim retries avoid duplicate charges if the platform capability does not declare idempotency.

## Verification

Model calls in automated checks and acceptance are stand-ins. They prove wiring, structure, saving and failures only. Live Studio trial can use a configured model with the build's own instructions. Distinguish it from stand-ins, which cannot validate model quality. In the Isolated Test Sandbox check declared errors and preserved input/previous results. After installation check the person's edits, the main path and recovery.

## Plugin role material and methods

Any plugin (Decision 70 removes runtime signing and trust tiers; all plugins are identified by `plugin_uuid`) may declare role material and methods with no execution rights (see [authoring.md](authoring.md)). Host presents them as attributed, untrusted JSON (`C-05`), never concatenated into system/role prompts or inlineMethods.
