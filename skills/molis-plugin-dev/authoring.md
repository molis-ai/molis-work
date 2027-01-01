# Authoring, Packaging & Isolated Testing

Layers: the CLI, packaging and input-schema rules here are Contract (what `molis-work plugin dev`, `pack`, install and the Host do or refuse). Testing and TypeScript advice is Guidance.

## Start with the installed CLI

Use Node 24.15.x and the full product's `molis-work` command. An installed Home provides it in `bin`. If you only have the product's npm archive, run `npm install "/absolute/path/to/molis-work.tgz"` in a separate directory and add that directory's `node_modules/.bin` to your `PATH`. You can also use `npx --no-install molis-work` from the npm installation directory. The SDK and contracts do not include the CLI.

In a new directory on macOS or Linux, set `archive` to the trusted full product archive matching the CLI. `create` generates the project without installing dependencies. Extract the two public packages directly from the archive. Run `dev` only on trusted source because it executes the local entry in the CLI process with access to the file system.

```bash
archive="/absolute/path/to/molis-work.tgz"
molis-work plugin create notes --name "Notes"
tar -xzf "$archive" -C notes --strip-components=1 \
  package/node_modules/@molis-ai/molis-work-contracts \
  package/node_modules/@molis-ai/molis-work-plugin-sdk
molis-work plugin dev notes
molis-work plugin pack notes notes.json
```

- `create` writes a page with a list of notes, one action that reads them and one that adds a note, one permission and three language files. Change it into your plugin. For anything else (times and notifications, an Agent, saved versions, a source, a database, settings) copy from [the full sample](examples.md) only what you need.
- `dev` tries the first declared source without an account. Without a source it reports startup and an empty poll. `pages` lists each registered `{ contribution_id, surface }`. The command does not execute the browser module.
- For a [service action and a page](integrations.md#service-actions), start with an empty directory. If a script generates `manifest.json` or language files, run it before `dev` or `pack`. Neither command runs it for you.
- `dev` imports the Manifest's local entry directly. `pack` bundles `index.mjs` and optional `client.mjs` separately for the worker and browser, including the public code they import. If an entry is missing, `pack` looks for `src/index.ts` or `src/client.ts` respectively. The page's own stylesheet is `client.css` beside the Manifest; it is packed as written and is not imported. The package excludes `node_modules`. Choose a new output path for each run.
- To try the sample, start an isolated Home with `./Start.sh --env dev` or `--env test`, sign in once in the browser and point `MOLIS_WORK_HOME` at it. Installing is refused while nobody is signed in. Review the permissions before running `molis-work plugin install notes.json personal`. The command confirms installation of this plugin. Open the workbench to [exercise the view](ui.md#exercise-the-result). Omitting the target also selects `personal`. A Manifest with `runtime: { scope: "home" }` activates the plugin across projects by default and requires the extension process. Use `pack` and install for that scope.
- Packages with `entrypoints: []` declare methods with shipped bodies or a blueprint and run no code. Only these may declare a blueprint.
- **No versions, no schema lock on replacement**: Packages have no `version` and no cryptographic signature. Keep the same `plugin_uuid` when updating in place: identical bytes reuse the install; changed bytes ask the person to confirm replacement once. Same-UUID replacement does **not** lock the `databases.partition` schema, but a table that is there stays as it is ([keeping data over a change](elements.md#keeping-data-over-a-change)), while breaking upgrades may still ship as a new plugin with a new UUID (`supersedes`).
- **Three-state install source**: Install cards display strictly **Created by you**, **Built into Molis Work**, or **Installed from package** (package publisher labels stay secondary text, never a trust badge).
- For service tests use an isolated Home and script the network response. Exercise the registered worker, the selected account and the returned data together.
- **Locale checks**: Attach each action's title and description keys with `localizeManifestActions(ACTIONS, ACTION_TEXT)` and keep every declared language file in lockstep ([text-and-appearance.md](text-and-appearance.md)).

## One Complete Plugin

A small plugin with data and a page: a reading list that adds a title and shows the newest first. Start from the parts yours needs and drop the rest: a plugin without a page of its own keeps the standard one, three lines of `client.ts` ([parts.md](parts.md#the-page-a-tool-has-by-itself)). Keep the `plugin_uuid` your draft already has. In Studio, use the four files below. Edit `manifest.json` directly and import it from `src/index.ts`.

`manifest.json`

```json
{
  "plugin_uuid": "3b0f5d0e-6c3a-4f0e-9a63-0c9d3d6f4a21",
  "name": "Reading list",
  "name_text": { "key": "reading.name" },
  "entrypoints": [{ "deployment": "local", "entrypoint": "./index.mjs" }],
  "permissions": [{ "permission": "storage:private", "reason": "Keep your list", "reason_text": { "key": "reading.keep" } }],
  "artifacts": { "produces": [], "consumes": [] },
  "databases": {
    "partition": {
      "version": 1,
      "schema": "CREATE TABLE IF NOT EXISTS books (id TEXT PRIMARY KEY, title TEXT NOT NULL, added_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS books_newest ON books (added_at DESC, id)",
      "read_permission": "storage:private",
      "write_permission": "storage:private"
    }
  },
  "actions": [
    {
      "capability_id": "reading.books.list",
      "operation": "query",
      "action": {
        "title": "Read the list", "title_text": { "key": "reading.list" },
        "description": "Read the books on the list, newest first, a page at a time.", "description_text": { "key": "reading.list-about" },
        "kind": "query", "effect": "read", "scope": "project", "permissions": ["storage:private"], "subject_kinds": [],
        "input_schema": { "type": "object", "properties": { "cursor": { "type": "string" } }, "required": [] },
        "output_schema": {
          "type": "object",
          "properties": {
            "books": { "type": "array", "items": { "type": "object", "properties": { "id": { "type": "string" }, "title": { "type": "string" } }, "required": ["id", "title"] } },
            "next_cursor": { "type": ["string", "null"] }
          },
          "required": ["books", "next_cursor"]
        }
      }
    },
    {
      "capability_id": "reading.books.add",
      "operation": "command",
      "action": {
        "title": "Add a book", "title_text": { "key": "reading.add" },
        "description": "Put one book on the list by its title.", "description_text": { "key": "reading.add-about" },
        "kind": "operation", "effect": "local_write", "scope": "project", "permissions": ["storage:private"], "subject_kinds": [],
        "invalidates": ["view:list"],
        "input_schema": { "type": "object", "properties": { "title": { "type": "string", "minLength": 1, "pattern": "\\S" } }, "required": ["title"] },
        "output_schema": { "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] }
      }
    }
  ],
  "ui": {
    "contributions": ["reading.page"],
    "locales": { "default": "en", "available": ["en"], "text_prefix": "reading" },
    "views": [{
      "view_id": "list", "slot": "stage", "contribution_id": "reading.page", "icon": "book",
      "title": "Reading list", "title_text": { "key": "reading.name" }, "stage_data": { "action": "reading.books.list" }
    }]
  }
}
```

`src/index.ts` runs in the extension process. Each action in the Manifest has one handler here. The platform has checked the input against its schema before `handle` runs. `database.all`, `database.get` and `database.transaction` are the plugin's own tables in the current space. Writes happen inside `transaction`.

```ts
import { defineAction, definePlugin, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import source from "../manifest.json";

const manifest = parsePluginManifest(source);
const [list, add] = source.actions;

type Book = { id: string; title: string; added_at: string };
const PAGE = 30;

export default definePlugin({
  manifest,
  async start(context) {
    const { database } = context.services!;
    return {
      views: [{
        descriptor: {
          contribution_id: "reading.page", kind: "primary-page", label: "Reading list", slots: [],
          surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }],
        },
      }],
      actions: [
        defineAction(list, (_caller, { cursor }) => {
          const after: unknown = cursor ? JSON.parse(cursor) : ["9999", ""];
          if (!Array.isArray(after) || after.length !== 2 || !after.every(part => typeof part === "string"))
            throw new Error("Invalid page cursor");
          const [time = "", key = ""] = after;
          const rows = database!.all(
            "SELECT id, title, added_at FROM books WHERE added_at < ? OR (added_at = ? AND id > ?) ORDER BY added_at DESC, id LIMIT ?",
            [time, time, key, PAGE + 1]) as unknown as Book[];
          const books = rows.slice(0, PAGE), last = books.at(-1);
          return { books: books.map(({ id, title }) => ({ id, title })), next_cursor: rows.length > PAGE && last ? JSON.stringify([last.added_at, last.id]) : null };
        }).handler,
        defineAction(add, async (_caller, { title }) => {
          const id = crypto.randomUUID();
          await database!.transaction(tx => tx.run("INSERT INTO books (id, title, added_at) VALUES (?, ?, ?)", [id, title, new Date().toISOString()]));
          return { id };
        }).handler,
      ],
    };
  },
});
```

`src/client.ts` draws the page in `host.root`. `host.view.initial.data` is what the `stage_data` action answered. `host.onRefresh` runs after an action that `invalidates` this view, whoever called it.

```ts
import { renderButton, renderEmpty, renderField, renderInput, renderObjectRow, renderPageHead, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { UiPluginClientHost } from "@molis-ai/molis-work-plugin-sdk";

type List = { books: { id: string; title: string }[]; next_cursor: string | null };

export default function mount(host: UiPluginClientHost<HTMLElement>) {
  const { root, scope, view } = host;
  // Every part is the workbench's own (parts.md); the page's styles only place them.
  root.innerHTML = `<style>
    .page { display: grid; gap: 16px; max-width: 640px; margin: 0 auto; padding: 24px 16px; }
    form { display: flex; flex-wrap: wrap; align-items: end; gap: 8px; }
    form > :first-child { flex: 1 1 200px; min-width: 0; }
  </style>
  ${renderPageHead({ title: t.text("reading.name") })}
  <main class="page"><form>${renderField({ label: t.text("reading.title"), control: renderInput({ name: "title", required: true }) })}${renderButton({ label: t.text("reading.add"), type: "submit" })}</form><p role="alert" hidden></p><div data-books></div></main>`;
  const find = <E extends HTMLElement>(selector: string) => root.querySelector<E>(selector)!;
  const form = find<HTMLFormElement>("form"), field = find<HTMLInputElement>("[name=title]"), add = find<HTMLButtonElement>("[type=submit]");
  const problem = find("[role=alert]"), list = find("[data-books]");

  const draw = ({ books }: List) => {
    list.innerHTML = books.length ? books.map(({ title }) => renderObjectRow({ name: title })).join("") : renderEmpty({ title: t.text("reading.empty"), body: "" });
  };
  let revision = 0;
  const read = async (initial?: List) => {
    const current = ++revision;
    const page = (cursor?: string) => view.readData({ signal: scope.signal, input: cursor ? { cursor } : {} })
      .then(result => result.data as List);
    let next = initial ?? await page();
    const books = [...next.books];
    while (next.next_cursor && current === revision && scope.alive) {
      next = await page(next.next_cursor);
      books.push(...next.books);
    }
    if (current === revision && scope.alive) draw({ books, next_cursor: null });
  };
  // The platform writes a failure in the reader's own words, with the next step where there is one.
  const tell = (error: unknown) => {
    if (!scope.alive) return;
    problem.hidden = false;
    molisWorkRequest.show(problem, error);
  };
  form.addEventListener("submit", async event => {
    event.preventDefault();
    add.disabled = true;
    problem.hidden = true;
    try {
      await host.invokeAction({ capability_id: "reading.books.add" }, { title: field.value });
      field.value = ""; // what the person typed stays until it is saved
      await read();
    } catch (error) { tell(error); } finally { add.disabled = false; field.focus(); }
  }, { signal: scope.signal });
  host.onRefresh(() => read().catch(tell));
  void read(view.initial.data as List).catch(tell);
}
```

`locales/en.json` holds every word a person reads. `owner` is the plugin's UUID and every key starts with `text_prefix`.

```json
{
  "format_version": 1,
  "owner": "3b0f5d0e-6c3a-4f0e-9a63-0c9d3d6f4a21",
  "locale": "en",
  "messages": {
    "reading.name": "Reading list",
    "reading.keep": "Keep your list",
    "reading.list": "Read the list",
    "reading.list-about": "The books on the list, newest first",
    "reading.add": "Add",
    "reading.add-about": "Put a book on the list",
    "reading.title": "Book title",
    "reading.empty": "Nothing here yet. Add the first book."
  }
}
```

**External TypeScript build.** Use `{ "private": true, "type": "module" }` in `package.json`. Keep the manifest object in `src/manifest.ts` as `export default { … } as const;`. In `src/index.ts` replace the JSON import with `import source from "./manifest.js";` so the SDK can infer both handler inputs. Generate `manifest.json` from that same object when building.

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
- **An action is open unless it says otherwise (contract).** A Manifest action without `audiences` is for the person and their Assistant alike. Whether the Assistant asks first follows from its `effect`, whether it can be undone (next item) and the person's own setting. Write `"audiences": ["user"]` only for what an AI must not do. For a workflow or an outside tool to call it, name everyone who may, such as `["user", "agent", "workflow"]`. Another plugin can ask for whatever is open to the Assistant, except what deletes or sends out, and goes through the person's permissions like any caller; `"plugin": false` keeps others away. An action with `requires_trusted_decision` stays the person's. What only the platform calls has to say `["user"]` itself: `thread_source`, and an `intake` of `code_root`, `documents` or `drafts`. `createActionDefinition` in TypeScript still names them.
- **Undoable writes and recoverable deletes (contract).** Under the three-answer AI permission model (always allow / ask every time / don't allow), a `local_write` command runs without asking only when it declares `undo` or `nothing_to_undo: true` (never set `nothing_to_undo` on a command that keeps, changes, sends or pays for anything). For a delete the person can recover for 30 days, declare `local_write` with `deletes: true`, an `undo` action and the deleted item's `title` in output (and omit it from lists, reads, search and sync meanwhile); outside MCP, workflows and plugins still treat it as a deletion.
- **Keep the input minimal.** Put in the schema only what the action needs to run. Never ask the model to fill form-like metadata that nothing reads (reasons, confidence, categories, progress notes, status labels). Facts the Host can observe (which files changed, commands run, exit codes, the source message) are attached by the Host, not reported by the model. Write the action `description` and the parameter descriptions in English, for the model, and keep them stable across UI languages; people read the localized `title_text` and `description_text`. Individual input schema properties can also declare localized field labels via `title_text` (resolved from the declaring plugin's own dictionary, with common service field keys shared in `COMMON_ACTION_FIELD_KEYS`).
- Do not write a second type for the same input, neither `input as X` in the handler nor an interface beside the store. A record the store owns is a different fact and keeps its own type. (To check store/handler coupling beyond lint, rename a schema field and confirm TypeScript flags every consumer.)
- Keep the literals: `as const` on every shared fragment, `maxItems` on a tuple, `nullableSchema` for a value that may be null, no conditional spread among the properties. A fragment without `as const` reads as `unknown`, or turns an `enum` into any string.
- Do not repeat a check the schema makes. Keep what it cannot say: a blank string that has length, two fields that depend on each other, anything that needs the database.
- With many actions, let a small helper carry the shared parts: `define<Output>()(name, …, input, output)`.
- An external plugin written in TypeScript keeps its schemas in the `.ts` source and writes `manifest.json` from the plugin definition when it builds. A schema imported from a JSON file has lost its literals, so nothing can be read from it. A plugin written in JavaScript may read its definitions from `manifest.json`; the same check runs before its handlers.

<!-- end-public-skill -->

## In this repository

- **Isolated unit testing (preferred)**: Use `createIsolatedPluginHarness` from `@molis-ai/molis-work-test-kit` (in memory, on the Host's own action service, zero unrelated built-in plugins, stub sibling actions explicitly) instead of booting a full `MolisWorkLocalHost`, unless you are testing full-host HTTP or sync wiring.
- Built-in services script the network response in `tests/builtin-integration-providers.test.ts`.
- Built-in plugins put every action's title and description key pair in `manifest-action-text.ts` and wrap `actions: localizeManifestActions(ACTIONS, ACTION_TEXT)` in `manifest.ts`. Official plugins keep `locales/{zh,en,ja}.json` in lockstep. Verify CSS tokens with `tests/plugin-css-tokens.test.mjs` (`pnpm boundary:test:built`) and copy with `scripts/audit-ui-copy.mjs`.
- `plugins/native/risk/src/actions.ts` is an example of a shared-parts helper.
