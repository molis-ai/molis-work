# Authoring, Packaging & Isolated Testing

Layers: the CLI, packaging and input-schema rules here are Contract (what `molis-work plugin dev`, `pack`, install and the Host do or refuse). Testing and TypeScript advice is Guidance. Repository-only commands and conventions are under [In this repository](#in-this-repository).

- **External plugin workflow**: `molis-work plugin create` → `plugin dev` → `plugin pack` → `plugin install`. Authors install only `@molis-ai/molis-work-contracts` and `@molis-ai/molis-work-plugin-sdk`.
- In `plugin dev` output, `pages` lists each `{ contribution_id, surface }` returned by the running plugin. The command does not run the browser module. For a page, install the package in an isolated Home and [exercise the view](ui.md#exercise-the-result).
- `create <directory> --source local-results` adds a local service and polling source to the same action template. Packages with `entrypoints: []` declare methods with shipped bodies or a blueprint and run no code. Only these may declare a blueprint.
- **No versions, no schema lock on replacement**: Packages have no `version` and no cryptographic signature. Keep the same `plugin_uuid` when updating in place: identical bytes reuse the install; changed bytes ask the person to confirm replacement once. Same-UUID replacement does **not** lock the `databases.partition` schema: plugins add incremental columns and tables on open, while breaking upgrades may still ship as a new plugin with a new UUID (`supersedes`).
- **Three-state install source**: Install cards display strictly **Created by you**, **Built into Molis Work**, or **Installed from package** (package publisher labels stay secondary text, never a trust badge).
- **Isolated unit testing (preferred)**: Use `createIsolatedPluginHarness` from `@molis-ai/molis-work-test-kit` (`<5 ms` startup, zero unrelated built-in plugins, stub sibling actions explicitly) instead of booting a full `MolisWorkLocalHost`, unless you are testing full-host HTTP or sync wiring.
- For service tests use an isolated Home and script the network response. Exercise the registered worker, the selected account and the returned data together.
- **Locale checks**: Attach each action's title and description keys with `localizeManifestActions(ACTIONS, ACTION_TEXT)` and keep every declared language file in lockstep ([text-and-appearance.md](text-and-appearance.md)).

## One Schema per Action Input

What an action takes is written once, in its `input_schema`. The platform checks every call against it before the handler runs, and TypeScript reads its types from the same schema. Rename a field there and the build fails wherever the old name is still used.

```ts
// action-schema.ts: schemas whose type another file needs, such as the store
import { objectSchema, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";

const id = { type: "string", minLength: 1, maxLength: 100 } as const;
const title = { type: "string", minLength: 1, pattern: "\\S" } as const;
export const updateInput = objectSchema({ id, title, done: { type: "boolean" } }, ["id"]); // the second argument lists what is required; without it, every field
export type ItemUpdate = InferActionInput<typeof updateInput>;

// store.ts
update(input: ItemUpdate): Item { /* input.title is string | undefined */ }

// actions.ts
const updateItem = createActionDefinition<InferActionInput<typeof updateInput>, { item: Item }>("example.items.update", "local_write",
  { title: "Change an item", description: "…", audiences: ["user", "agent"], permissions: ["example:write"], subject_kinds: ["item"], input_schema: updateInput, output_schema });
bindActionHandler(updateItem, async (input, caller) => { await caller.beforeEffect(); return { item: store.update(input) }; });
```

The list below is guidance, except where it says what the platform checks.

- **Keep the input minimal.** Put in the schema only what the action needs to run. Never ask the model to fill form-like metadata that nothing reads (reasons, confidence, categories, progress notes, status labels). Facts the Host can observe (which files changed, commands run, exit codes, the source message) are attached by the Host, not reported by the model. Write the action `description` and the parameter descriptions in English, for the model, and keep them stable across UI languages; people read the localized `title_text` and `description_text`.
- Do not write a second type for the same input, neither `input as X` in the handler nor an interface beside the store. A record the store owns is a different fact and keeps its own type. (To check store/handler coupling beyond lint, rename a schema field and confirm TypeScript flags every consumer.)
- Keep the literals: `as const` on every shared fragment, `maxItems` on a tuple, `nullableSchema` for a value that may be null, no conditional spread among the properties. A fragment without `as const` reads as `unknown`, or turns an `enum` into any string.
- Do not repeat a check the schema makes. Keep what it cannot say: a blank string that has length, two fields that depend on each other, anything that needs the database.
- With many actions, let a small helper carry the shared parts: `define<Output>()(name, …, input, output)`.
- An external plugin written in TypeScript keeps its schemas in the `.ts` source and writes `manifest.json` from the plugin definition when it builds. A schema imported from a JSON file has lost its literals, so nothing can be read from it. A plugin written in JavaScript may read its definitions from `manifest.json`; the same check runs before its handlers.

## In this repository

- Built-in services script the network response in `tests/builtin-integration-providers.test.ts`.
- Built-in plugins put every action's title and description key pair in `manifest-action-text.ts` and wrap `actions: localizeManifestActions(ACTIONS, ACTION_TEXT)` in `manifest.ts`. Official plugins keep `locales/{zh,en,ja}.json` in lockstep. Verify CSS tokens with `tests/plugin-css-tokens.test.mjs` (`pnpm boundary:test:built`) and copy with `scripts/audit-ui-copy.mjs`.
- `plugins/native/risk/src/actions.ts` is an example of a shared-parts helper.
