# Authoring, Packaging & Isolated Testing

Layers: the CLI, packaging and input-schema rules here are Contract (what `molis-work plugin dev`, `pack`, install and the Host do or refuse). Testing and TypeScript advice is Guidance.

## Start with the installed CLI

Use Node 24.15.x and the full product's `molis-work` command. An installed Home provides it in `bin`. If you only have the product's npm archive, run `npm install "/absolute/path/to/molis-work.tgz"` in a separate directory and add that directory's `node_modules/.bin` to your `PATH`. You can also use `npx --no-install molis-work` from the npm installation directory. The SDK and contracts do not include the CLI.

In a new directory on macOS or Linux, set `archive` to the trusted full product archive matching the CLI. `create` generates the project without installing dependencies. Extract the two public packages directly from the archive. Run `dev` only on trusted source because it executes the local entry in the CLI process with access to the file system.

```bash
archive="/absolute/path/to/molis-work.tgz"
molis-work plugin create notes --name "Notes" --source local-results
tar -xzf "$archive" -C notes --strip-components=1 \
  package/node_modules/@molis-ai/molis-work-contracts \
  package/node_modules/@molis-ai/molis-work-plugin-sdk
molis-work plugin dev notes
molis-work plugin pack notes notes.json
```

- `--source local-results` adds a local service and polling source. `dev` tries the first source without an account. Without a source it reports startup and an empty poll. `pages` lists each registered `{ contribution_id, surface }`. The command does not execute the browser module.
- For a [service action and a page](integrations.md#service-actions), start with an empty directory. If a script generates `manifest.json` or language files, run it before `dev` or `pack`. Neither command runs it for you.
- `dev` imports the Manifest's local entry directly. `pack` bundles `index.mjs` and optional `client.mjs` separately for the worker and browser, including the public code they import. If an entry is missing, `pack` looks for `src/index.ts` or `src/client.ts` respectively. The package excludes `node_modules`. Choose a new output path for each run.
- To try the sample, point `MOLIS_WORK_HOME` at an isolated Home with its resident Host running. Review the permissions before running `molis-work plugin install notes.json personal`. The command confirms installation of this sample. Open the workbench to [exercise the view](ui.md#exercise-the-result). Omitting the target also selects `personal`. A Manifest with `runtime: { scope: "home" }` activates the plugin across projects by default and requires the extension process. Use `pack` and install for that scope.
- Packages with `entrypoints: []` declare methods with shipped bodies or a blueprint and run no code. Only these may declare a blueprint.
- **No versions, no schema lock on replacement**: Packages have no `version` and no cryptographic signature. Keep the same `plugin_uuid` when updating in place: identical bytes reuse the install; changed bytes ask the person to confirm replacement once. Same-UUID replacement does **not** lock the `databases.partition` schema: plugins add incremental columns and tables on open, while breaking upgrades may still ship as a new plugin with a new UUID (`supersedes`).
- **Three-state install source**: Install cards display strictly **Created by you**, **Built into Molis Work**, or **Installed from package** (package publisher labels stay secondary text, never a trust badge).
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
bindActionHandler(updateItem, input => stores.write(store => ({ item: store.update(input) })));
```

The list below is guidance, except where it says what the platform checks.

- **Read-only actions are queries (contract).** Read-only actions (`effect: "read"`) must declare `operation: "query"` (`kind: "query"` or `"navigation"`); declaring `operation: "command"` with `effect: "read"` is rejected at manifest validation and registration.
- **Keep the input minimal.** Put in the schema only what the action needs to run. Never ask the model to fill form-like metadata that nothing reads (reasons, confidence, categories, progress notes, status labels). Facts the Host can observe (which files changed, commands run, exit codes, the source message) are attached by the Host, not reported by the model. Write the action `description` and the parameter descriptions in English, for the model, and keep them stable across UI languages; people read the localized `title_text` and `description_text`. Individual input schema properties can also declare localized field labels via `title_text` (resolved from the declaring plugin's own dictionary, with common service field keys shared in `COMMON_ACTION_FIELD_KEYS`).
- Do not write a second type for the same input, neither `input as X` in the handler nor an interface beside the store. A record the store owns is a different fact and keeps its own type. (To check store/handler coupling beyond lint, rename a schema field and confirm TypeScript flags every consumer.)
- Keep the literals: `as const` on every shared fragment, `maxItems` on a tuple, `nullableSchema` for a value that may be null, no conditional spread among the properties. A fragment without `as const` reads as `unknown`, or turns an `enum` into any string.
- Do not repeat a check the schema makes. Keep what it cannot say: a blank string that has length, two fields that depend on each other, anything that needs the database.
- With many actions, let a small helper carry the shared parts: `define<Output>()(name, …, input, output)`.
- An external plugin written in TypeScript keeps its schemas in the `.ts` source and writes `manifest.json` from the plugin definition when it builds. A schema imported from a JSON file has lost its literals, so nothing can be read from it. A plugin written in JavaScript may read its definitions from `manifest.json`; the same check runs before its handlers.

<!-- end-public-skill -->

## In this repository

- **Isolated unit testing (preferred)**: Use `createIsolatedPluginHarness` from `@molis-ai/molis-work-test-kit` (`<5 ms` startup, zero unrelated built-in plugins, stub sibling actions explicitly) instead of booting a full `MolisWorkLocalHost`, unless you are testing full-host HTTP or sync wiring.
- Built-in services script the network response in `tests/builtin-integration-providers.test.ts`.
- Built-in plugins put every action's title and description key pair in `manifest-action-text.ts` and wrap `actions: localizeManifestActions(ACTIONS, ACTION_TEXT)` in `manifest.ts`. Official plugins keep `locales/{zh,en,ja}.json` in lockstep. Verify CSS tokens with `tests/plugin-css-tokens.test.mjs` (`pnpm boundary:test:built`) and copy with `scripts/audit-ui-copy.mjs`.
- `plugins/native/risk/src/actions.ts` is an example of a shared-parts helper.
