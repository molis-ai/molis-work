# Prompt registry

Every piece of text the platform writes for a model is registered, overridden, looked up and counted here: the platform's own, the ones plugins declare, and the ones the person writes. A prompt is identified by its owner (`owner_id`) and its id (`prompt_id`). It has one body (English for the platform and preinstalled plugins) and no version number; the sha-256 of the body says which copy was used.

Package name: `@molis-ai/molis-work-service-prompts`. It is an internal workspace package, assembled by the Host in `apps/local-host/src/agent-definitions`.

## A typical call

A plugin's action handler calls `services.model.complete({ prompt_id, data })`. The Host recognizes which install is calling and hands its running Manifest declaration to `PromptRegister.prepare`. An id that is not declared is refused at once. If the person has overridden the prompt, their copy is used; if not, the body shipped in the package is used. If the declaration has `reply_language: "follow"`, one reply-language sentence is added at the end. The resulting `system` goes to the model as the system prompt and `user` (which is `data`) goes as the user message, kept apart. When the call is really sent, one usage record is written (which body, which override of the person's, who called). A retry does not record again.

Drafts and the model service both get the declaration of the calling instance from the Host. Different installs of the same plugin, or old and new contents running at the same time, each use their own default body and share the person's override of that prompt. Save, import and two-way sync all use `isPromptEditBody` to refuse an empty or all-whitespace body; a valid body is saved exactly as given.

An Agent turn goes through `inForce`. A role is made of several `kind: "agent"` prompts in layers; each takes its currently effective body and freezes it into the record of that turn. A plain read, a cancel before dispatch, or a refused grant records no use. Once the call has been sent, one use is recorded even if the model then fails. A team model call records only after the answer returns and the member still has the right to receive it.

## Where to read the code

| File | Purpose |
| --- | --- |
| [src/register.ts](src/register.ts) | `PromptRegister`: registration, what the settings page reads, save and restore the default, getting the effective body, the two text paths of a direct call, usage |
| [src/project-guidance.ts](src/project-guidance.ts) | The project guidance shell `PROJECT_GUIDANCE` and the only render function `projectGuidancePrompt`: the project layer of every turn and the `runtime_prompt_prefix` for external MCP both use it; the entries themselves belong to the project |
| [src/text.ts](src/text.ts) | The body hash, `composePrompt` (joins several pieces whole), `fillPrompt` (fills values the program computed), and the one reply-language sentence |
| [src/own-texts.ts](src/own-texts.ts) | `openOwnPromptTexts`: bodies the person wrote (role instructions). The Host hands it to the Module that owns the record, and it reads and writes in the same transaction as the record |
| [src/schema.ts](src/schema.ts) | The tables in `home/home.db`: `prompt_edits`, `prompt_edit_history`, `prompt_calls`, `prompt_own_texts` |
| [src/replication.ts](src/replication.ts) | The person's overrides sync between their own devices |
| [src/portable.ts](src/portable.ts) | What the sync copy of an override looks like and whether it may leave this machine (anything with a path, anything that looks like a secret, or anything over 384 KB stays on this machine); the settings page and sync ask the same place |

The contracts are in `@molis-ai/molis-work-contracts/platform/model-prompts` (declaration, call and validation) and `@molis-ai/molis-work-contracts/services/prompts` (settings page view, override file and error codes).

## Local development

Run the commands below in the **repository root**, with Node.js 24+ and the pnpm the repository configures.

```bash
pnpm --filter @molis-ai/molis-work-service-prompts typecheck
pnpm --filter @molis-ai/molis-work-service-prompts build
```

## Development requirements

- Owns: registration, the person's overrides and history, getting the effective body, keeping the system prompt and the data apart, the reply-language sentence, usage, override sync, storing and reading the bodies the person wrote.
- Does not own: what a body says (each owner decides; the project guidance shell is the platform's own and lives in this package), which language a title and purpose are shown in (the Host passes in `PromptWords`), which model is called, sending and grants, Skill bodies (still registered in the Agent definition), the settings page UI.
- Public entry: `@molis-ai/molis-work-service-prompts` (`src/index.ts`, exported through `dist`).
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`, `@molis-ai/molis-work-sync-journal`. Direction: it does not depend on the Host, Modules or plugins ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Edit rights: `save`, `reset` and `bringIn` all need a `PromptEditor`. For every write the registry asks `mayEdit(key)` once; if the answer is no, it refuses with `prompts.edit_not_allowed` and writes nothing. The Host gets the answer from the Unified Permission Service (`asset:edit:prompt:<key>`, by default only the person). A sync write does not pass through here; it uses the person's grant for that sync.
- Invariants: (security invariant [S-protected-prompt-override](../../docs/system/security-invariants/S-protected-prompt-override.md))
  - An id that is not registered is always refused, never passed through as it is.
  - An `internal` prompt is not shown, not exported and not synced, and every override of it is refused; it also has no effect if the database was edited directly.
  - The person's words and materials go only into `data` and are never joined into the instructions; `fillPrompt` fills only values the program computed.
  - When a default body changes, the person's override keeps working, the settings page marks "Default updated", and the person decides.
- Run after a change: `node scripts/run-tests.mjs tests/prompt-register.test.ts tests/prompt-registration.test.ts tests/security-invariants-protected-prompts.test.ts tests/agent-definitions.test.ts tests/reply-language.test.ts`
- Related handbooks: [docs/platform/PROLOGUE-AI.md](../../docs/platform/PROLOGUE-AI.md) section 4 and section 13; for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).
