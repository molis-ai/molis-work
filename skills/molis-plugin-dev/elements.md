# Manifest Opt-In Blocks & Refresh Sovereignty

Layer: Contract. This chapter describes Manifest fields, their shapes and what the Host does with them. The few craft recommendations in it (such as omitting unused blocks, or writing no goal loop of your own) are guidance the Host does not check.

Read exact field types in `PluginManifest` (`@molis-ai/molis-work-contracts/platform/plugin`) and `@molis-ai/molis-work-contracts/platform/refresh` rather than copying schemas from prose.

## Core Design Rules

- **Opt-In only**: Omit every block you do not use so an idle plugin causes zero wakeups and zero overhead. The optional blocks are the optional (`?`) fields of `PluginManifest` (for example `sync`, `agent`, `methods`, `file_handlers`, `state_machines`, `background`, `observation`, `dependencies`, `overview_projection`, `person_settings`, `local_tools`, `image_generation`, `vcs`, `attention`, `notifications`, `presentation`, `memory_scene`, `memory`, `push`, `market`); read each one's type there.
- **Security vs. evolution blocks**: Top-level Manifest and security blocks (`databases`, `owner_files`, `permissions`, `local_access`) are fail-closed on unknown keys (retired keys like `version`, `capabilities.consumes`, `signature` are refused; `artifacts.consumes` and `process_items.consumes` remain active for artifact/process-item type consumption and port inputs). Evolution blocks ignore unknown keys at runtime and emit non-blocking `manifestAdvisories` at pack time.
- **Needing another plugin**: name the action id in `requires: [{ capability_id, reason, optional? }]`; the plugin that offers it lists the id in `capabilities.provides`. Without `optional`, the plugin cannot be installed or started where nothing offers it. Name the plugin to install in `reason` (shown to the person on install and capability checks), and handle the action being unavailable later. Leave `capabilities` out when you promise nothing.
- **Refresh & targeted invalidation**. Set `actions[].action.invalidates` on writes and reconcile in place on `host.onRefresh`. A listening view receives its invalidations without a `refresh` policy. Optional view `refresh` fields add triggers (`revalidate_on_visible`, `revalidate_on_focus`, `interval_ms`, `triggers`) or name a refresh capability (`action`). Leave scheduling to the host.
- **Cursor pagination & streaming**: List queries accept `{ page_size, cursor }` and return `Page<T>` — `{ items, next_cursor: string | null, omitted? }` using `pageCursor(...)` bound to caller + filter. Never silently truncate results or enforce arbitrary small ceilings on batch/list inputs. Stream large binaries through a file handle: `services.fixedVersions.open`, `services.ownerFiles.open`, or the SDK’s `blobFromBytes` for bytes already in memory. `services.materials.extract({ file_name, blob })` takes any of them. Pass a platform handle on unread and unwrapped, and only within the call that opened it. Never keep a format list of your own: ask `services.materials.extractors({ path })` first, take the entries with `plugin_uuid: null` other than `documents` (that one is `readDocuments`), ask `imageTextAvailable()` too for `image`, and name the file you cannot read. Say so when `coverage` tells you only part was read.
- **Times (`services.due`)**: Register one time with `services.due.register({ entry_key, due_at })` (add `work: true` when the time carries out work rather than reminds the person, so that it waits while they have paused everything), or a repeating one with `services.due.repeat(entry_key, timing)`, where `timing` is a calendar rule or `{ every_minutes, from }`. Handle each in `PluginDefinition.onDue(entry, context)`, which is called once for each due entry. Never run a timer of your own, register the next time yourself, or work out dates: the platform moves a repeating entry on. Missed times are not backfilled; read them with `services.due.missed()`. Let the person set a rule with `mountRecurrenceEditor` (`@molis-ai/molis-work-plugin-sdk/recurrence-editor`), take it in actions with `recurrenceTimingSchema`, and say it with `recurrenceTimingText` (`/ui`). List what your plugin does by itself with one read, `defineSelfRunningAction`, so the person finds and stops it in the one page of the project.
- **Watching changes & list identity**: Subscribe with `services.due.watch` (set `watchable: true` in `search_source` and emit creates/edits/deletes via `result_subject`, with its `state` and `made`, `removes_subject`, or `ObjectChanges`); declare stable list ids with `withResultItems` (`result_items`).
- **Unattended work**: Declare `trusted_grant` on the enable command, obtain consent solely via `host.grantCard`, run via `services.unattended.run`, and declare `reads_project: true` for cross-plugin read-only queries (each unattended run checks revocation before writing and reports outcomes through receipts).
- **Telling the person (`notifications.channels`)**: declare each kind (`channel_id`, `name`/`name_text`, `description`/`description_text`, `recommended`: `strong`, `gentle`, `silent` or `off`) and the permission `notifications:write`. Then `services.notifications.send({ channel_id, key, title, body?, open?: { surface, id, title }, waits? })` from a concurrent action or job of your own, after the record is committed, and `settle({ id })` when the object it opened is over or deleted (any writing action can). Give `waits: true` only when the object goes on once the person has done something: it counts until you `settle` it. Never pass a level: the person chooses it for each kind. A `remind_at` in the overview needs no kind; the answer to a time of your own (`onDue`) names one.
- **Cards for the person's memory (`memory`)**: `categories[]`, each with `category_id`, `name`, `keeps` (what belongs there), `open_when` (when to read it) and its `cards[]` in the same words; `reads[]` names a category of another plugin or platform part your AI wants to read, with a `reason`. Write `keeps` and `open_when` in English for the model and give the person's language in `*_text`; say the subject, never a memory's content. A prompt that finds a name declares the card it goes by on itself (`prompts[].memory_cards`), and its call says what it names (`names: { kind, id }`).
- **Scene content (`adopts`)**: Declare the content types a scene may put in your plugin, each with your own `adopt`, `read` and optional `revert` actions and the platform's fixed envelope schemas. Add `offer` to let that content go along when the person saves a project as a setup of their own; it leaves behind picked objects, accounts and anything that starts by itself. Ordinary settings need only `settings_entries`.
- **UI views, view slots, custom icons & toolbars**:
  - `ui.views[].slot`: one of the six `UI_VIEW_SLOTS` — `"navigator"` (directory column entry), `"stage"` (main tabbed work area), `"settings"` (global settings directory), `"island"` (the personal island above the project card), `"side"` (a tab in the side panel beside the work), and `"home"` (a block the person may put on their home, see [below](#home-views)). A plugin declares the region a view belongs to and never positions itself.
  - `file_handlers`: declare matching `extensions`/`mime_types` with `preview_view`/`import_action`/`export_action`.
  - `ui.icon`: named platform icon or package-relative `.svg` (`C-03` root containment + `C-05` sanitizer, rendered via `<img>` data URI only).
  - `ui.views[].toolbar_actions`: workbench-rendered header buttons dispatched via `action_id` or `host.onToolbarAction`.
  - **Lazy frame mounting** (`C-10`). Each plugin view runs in its own isolated `srcdoc` frame. Declare the main view once. The host can split it, move its tab to the right or [embed a target object](ui.md#objects-and-host-controls-in-your-page) without another Manifest entry. The target keeps its own permissions and DOM.
- **Public web access (`materials:fetch`)**: Once the person consents to network reading, plugins may read any public web page without per-site allowlist prompts; `C-04` blocks private/intranet/metadata destinations unconditionally.
- **Partition database**: Declare `databases.partition` (`CREATE TABLE IF NOT EXISTS` only, WAL SQLite; same-UUID replacement does not lock schema, see [keeping data over a change](#keeping-data-over-a-change)). For an action with a `request_id`, do the work in `tx.requests.once({ operation, key, input }, make)` (or `madeOnce` from the SDK for something with an id): a repeated request gets what the first one made, another use of the id is refused, and you keep no table of requests. Never touch foreign tables or attempt cross-DB transactions.

### Keeping data over a change

A new version of a plugin opens the database the version before it filled. The platform creates the tables that are missing and leaves the ones that are there as they are, and the plugin's own statements are `SELECT`, `INSERT`, `UPDATE` and `DELETE`. Nobody adds a column, so a changed `CREATE TABLE` of a table that is there does nothing on the person's data and works only on an empty database.

- **One more thing to keep**: leave the table alone and put it in a table of its own, by the entry's id. What was kept before has no row there, so say what that means as you read.

  ```sql
  CREATE TABLE IF NOT EXISTS entry_payers (entry_id TEXT PRIMARY KEY, paid_by TEXT NOT NULL)
  -- SELECT e.*, COALESCE(p.paid_by, 'me') AS paid_by FROM entries e LEFT JOIN entry_payers p ON p.entry_id = e.id
  ```
- **A table that has to look different**: declare it under a new name beside the old one, say in the Manifest where the rows go (`databases.partition.moved`), and copy them in `start` with `moveRows` from the SDK, one call for each step.

  ```ts
  // manifest.json, databases.partition: entries (id, title, amount) stays declared; entries_2 (id, title, amount, currency) is new.
  // "moved": [{ "from": "entries", "key": "id", "to": "entries_2", "to_key": "id" }]
  const { failed } = await moveRows(services.database, manifest.databases.partition.moved[0], (row, tx) => {
    tx.run("INSERT INTO entries_2 (id, title, amount, currency) VALUES (?, ?, ?, NULL)", [row.id, row.title, row.amount]);
  });
  ```

  `key` and `to_key` are the columns that hold a row's id. By `moved` the platform counts for itself which rows arrived, so a step that is only in the code counts for nothing. Both have to tell the rows apart: the primary key by itself, or alone in a `UNIQUE` index. A table whose rows only several columns together tell apart cannot be moved: leave it as it is and put what is new in a table beside it, under the same columns. A Manifest is refused when a step names a table or column the schema does not declare, an id column that may repeat, two id columns of different types, the same table twice, or a table that a `sync` collection uses.

  Each old row is copied once, and that it was is recorded with it. Do not copy with an `INSERT … SELECT` of your own at every start: what the person deleted from the new table would come back from the old one the next time the plugin starts, which is after every ten idle minutes. A row that cannot be copied is left out alone, comes back in `failed` with its error and is tried again at the next start. The person does not see it meanwhile, so say on the page how many are missing. What the old row cannot tell is kept as not given (`NULL` here) and shown so: neither guess it nor drop the row.

  `copy` may be called more than once for the same row, so let it write only through `tx` and keep nothing between calls. Rows go to the database a batch at a time as long as a copy only writes. One that also reads, uses `changes` or opens a savepoint works too, but talks to the database for every row, and tens of thousands of rows then take minutes. What the copies look up in a table that is not moved, read once before `moveRows` and keep in a `Map`. What they look up in a table that is moved too, read through `tx` in the copy, or move that table first and look in the new one.

When you copy rows to a new table:

- **Keep every earlier step, in `moved` and in `start`.** A third version still declares `entries` and `entries_2` and moves `entries` to `entries_2`, then `entries_2` to `entries_3`. A project that never opened the second version has its rows only in the first table.
- **Leave the old table to `moveRows`.** The platform refuses every other statement of this version that goes there, a `count(*)` in `start` too, and the version then does not start or the action fails. Read only the new table, and copy every column you still show. Never leave the old one out of the declaration: the person can go back to the version before, which still uses it, and later have it emptied for good.
- **Keep each row's id and object kind**, so links, tasks and history still find it. `moveRows` counts a row as copied only when it is in the new table under its own id, so the id column keeps its type too.
- **Give entries random text ids from the first version on** (`crypto.randomUUID()`), never counting numbers. A number is given out again: an entry added after going back to the earlier version would take the number of one that was already copied, and never arrive.
- **Bring along the record of what you imported.** What tells you which rows of a table of the person's you already took (`import_id` and `row`) is data too. A version that keeps it under another name and leaves the old record behind takes every row again, and the person's figures double. Only the two columns together tell its rows apart, so it cannot be moved: leave it as it is and put what is new beside it. Keep the name of the action that tells how far an import came, too: by another one nobody knows what is in until the table is put in again.
- **Move what refers to it too.** A table with a foreign key to the old one goes to a new table that refers to the new one, after the rows it refers to. Otherwise an entry added in the new table cannot be referred to. A table that the old one refers to either moves as well, or the old one was declared `ON DELETE CASCADE` or `SET NULL`: the old rows go on referring to it, so without that none of them can be deleted there. Give no column of it the name of the old table, or a statement that names the column may be refused as one of the old table. Do not make a foreign key of the new table `DEFERRABLE INITIALLY DEFERRED`, and use no `ON CONFLICT ROLLBACK` in it: either lets one bad row stop the whole move.
- **Let what a copy puts beside its row refer to it** by a foreign key. A version that the platform takes back by itself gives up the rows it copied, and with them all that refers to them, and copies anew the next time. What nothing ties to its row stays, and the next copy puts it there twice, or does not get through where its id is taken. Give a new table no name that a column of another table has: a statement with that column in it would count as one that names the table.
- **Leave an index of a table that is there as it was declared**, also when a changed one is declared under a new name: under the same name the platform would leave the old one. When an old `UNIQUE` index is too strict for what is new, that is a reason for a new table.
- **Not for a table that a `sync` collection uses.** Sync follows the table it was declared with: with another one the database may not open, or changes not yet sent are taken for deletions. Keep that table, and put what is new in a table of its own.

In Plugin Studio, a build is compared with the installed version: a step, table, index or reference that breaks these rules comes back in the build's `warnings` and in `moved` of `plugin_builder.requirements.get`, and the work is not done while there is one. `plugin_builder.sandbox.test` then tries the build on copies of what the person keeps in the installed one, one for each space: `replaces` says by kind, place and declared name what did not come along, comes back after a restart or reads otherwise, and never what is in it.

## Side views

Add entries to `ui.views`. In this example `pageId` is the existing contribution ID listed in `ui.contributions`. Keep each `view_id` nonempty and unique across the plugin. Supply a nonempty `title` and its `title_text` in the plugin's dictionaries. Omitting `contribution_id` selects `<plugin_uuid>.<view_id>`, which must also be declared.

```ts
const views = [
  { view_id: "checklist", slot: "side", contribution_id: pageId, order: 70,
    title: "Note checklist", title_text: { key: "notes.checklist.title" } },
  { view_id: "detail", slot: "side", contribution_id: pageId, order: 71,
    title: "Current note", title_text: { key: "notes.detail.title" },
    context_binding: "focused-object", objects: ["sample_note"] },
]
```

Return the shared contribution once in the `views` array from `start`. Add a surface for each side view to its descriptor. Match the `surface_id` to the `view_id`, for example `{ surface_id: "checklist", target_slot_id: "workbench.side", format: "declarative-html" }`. In `client.mjs`, use `host.mount?.surface` to draw the matching controls in `host.root`. The workbench supplies the tabs.

| Field | Meaning and limits |
| --- | --- |
| `context_binding` | Omit it for a tool that keeps its own selection. Only a side view can specify `"focused-object"`, the sole allowed binding. It follows the focused object of this plugin. |
| `objects` | Optional on side views only. List 1–8 distinct nonblank kinds shown here, up to 80 characters each. Each needs a reader in this Manifest with the kind in `subject_kinds`, `input_type: "molis.subject-reference.v1"` and `output_type: "molis.subject-context.v1"`. This declares what a person can pick up here. It grants no access and does not enable following. |
| `opens_items` | Boolean. At most one view per plugin may set `true`, and it must be a side view. An item opened from elsewhere lands there first. Opens from the plugin's own frames, opens without an item and `openBeside` keep their usual destination. |
| `keys` | Optional shortcut such as `Mod+Shift+N`. The workbench keeps side shortcuts starting with `Mod+`, optional `Shift+` or `Alt+` modifiers and an alphanumeric key. It acts only on a unique available match. |
| `order` | Lower finite numbers come first. The default is 100. The workbench handles ordering and shortcut selection, so a successful Manifest check alone cannot confirm either behavior. |

Use `slot: "side"` for a tool with its own tab. A moved main tab keeps its original `host.placeKey`. See [position and selection](ui.md#position-and-selection) for restoring a view and [side view lifecycle](ui.md#side-view-lifecycle) for opening a tool and following an object.

## Home views

Declare a view with `slot: "home"` when the platform's looks for `presentation.blocks` cannot show what you mean: a map, a curve of your own, a small instrument. Otherwise declare a block, which costs no page and looks at home everywhere.

```json
{ "view_id": "glance", "slot": "home", "home_height": "short", "contribution_id": "<plugin_uuid>.workbench", "title": "Notes at a glance", "title_text": { "key": "notes.glance.title" } }
```

- Add a surface to that contribution: `{ surface_id: "glance", target_slot_id: "workbench.home", format: "declarative-html" }`. Draw it in the same page module when `host.mount.surface` is `"glance"`.
- The person adds it from “Customize home”, sets its width and can take it off again. `home_height` is `short`, `medium` (the default) or `tall`. The frame does not grow with its content.
- It runs in its own frame with your page's own grants, as a side view does. Read with `host.invokeAction` inside `host.scope.whenVisible`, and list the view in the `invalidates` of the actions that change what it shows.
- Open one of your items from it with `host.openItem`, as a side view does. Show what matters at a glance, and leave work that takes several steps to your own page.

The sample plugin (`examples/plugin-sample`) draws one (`mountGlance`).

## Your plugin and AI

You declare roles (with the permission `agent:run`), Skills, actions open to `agent`, a conversation and whether it takes work; the platform runs it all (choose among exposing actions to `agent`, declaring `methods` Skills, declaring `agent.roles`, calling `services.model.complete`, starting bounded `services.agents.start` work, or attaching `agent.conversation`). For bounded agent work, keep the id returned by `services.agents.start`. Use `read` to check progress and `stop` to end the task.

It works until something is really done when it has a goal. Pass the person's own words as `goal` to `services.agents.start`, or set it on a conversation you keep with `agentConversationActions.setGoal`. The platform checks the goal's tasks at every reply.

Add your own check only when your data can tell more than the tasks do:

```ts
const goalCheck = defineGoalCheckAction("notes.helper.check", ["storage:private"]);
// Manifest: actions: [goalCheck], agent: { roles, conversation: { done: { done_action: goalCheck.capability_id,
//   wants: "one note for each source, saved with `notes.create`" } } }
bindActionHandler(goalCheck, () => ({ status: notes().length ? "met" : "continue" }));
```

Files that must be written or commands that must pass need no action of yours: `done: { changed_files: { paths: ["report.md"] }, checks_passed: [{ command: "npm", args: ["test"] }] }`. `wants` ends the sentence "The goal still needs: " for the AI that would stop too early, so name what settles the check and who can bring it. `park` lets the turn end while the goal waits. `stalled` counts as a reply that changed nothing. Answer from what you keep, never from the model's wording. The same `agentConversationActions` set the pause before each step, continue in a fresh session, branch off after a turn (`forked_from` says where from) and answer a side question. Write no loop, ending check or step gate of your own: tune only the declared optional fields of `agent.conversation` (unknown fields are refused at pack time; see the helper example in [examples.md](examples.md)). Declare `agent:side-panel` (with `reason_text`) only when person-started rounds need the side-panel browser or computer.

## Work records

With work recording active, the Host records ordinary action calls at the gateway, and for a finished command each object it changed: it reads them from `result_subject` or `input_subject`, and for a command over several objects from the `subjects` you give `services.ui.invalidate` while it runs. Declare those and report nothing about them yourself. A successful call can mean a job was accepted. Only the owner knows when the job actually delivered. Add a record if a consumer needs that distinction and existing receipts cannot supply it.

Use the same public contract for bundled, Studio and installed plugins. Declare a plugin-owned fact in the Manifest's optional `observation.coverage`. The declaration describes coverage. Only reporting writes a fact. Use the Manifest's lowercase `plugin_uuid` as the prefix. The Host supplies the project, actor and installation.

For example, an external TypeScript plugin can use the following fragment. Supply your existing `PLUGIN_UUID`, include `observation` in the Manifest and run the reporting block inside the authorized command after a successful commit. Here `deliveryId` identifies one delivery across retries, and `revision` is the version the owner actually saved.

```ts
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";

const fact = `${PLUGIN_UUID}.delivery`;
const observation = { coverage: [{ fact, entries: ["plugin"], state: "complete" }] } as const;

// Inside the command, after the owner has confirmed this delivery
try {
  await context.services?.actions?.invoke(observationActions.report, {
    facts: [{
      fact, stage: "completed", outcome: "succeeded",
      work: { work_ref: deliveryId },
      subjects: [{ kind: "document", id: documentId, version: revision }],
    }],
  });
} catch {
  // A reporting failure leaves the committed result intact.
}
```

Use the installation's action client directly. Keep business writes and errors outside the reporting block. A failed attempt stays a failure. A later undo refers to the original delivery. Do not send a completion after cancellation or retry a business write when reporting fails. When your plugin only hands the work to another owner, set `work.confirmed_by: { owner, work_ref }` to that owner's delivery, so the two are not counted as two deliveries. The Host links a report made during an AI tool attempt to that attempt by itself; a `tool_call_id` or `parent_run_id` you put in `detail` is dropped. Keep draft text and credentials out of reports. Use `detail` for small codes or counts and `evidence` for an authorized version reference, snapshot input or missing reason.

When checking a new fact, use an isolated Home and a permitted reader. A plugin reads back only what it reported itself; to read the whole project's records, declare `work-records:read` with the reason. The person's own view shows the whole project. Compare `observation.records.query` with the saved revision. Check `observation.coverage.get` for gaps. For a retry, look for separate attempts and one effective delivery. A declaration or an accepted report alone cannot prove this; keep shared capture and counting rules aligned with the `system.observation` contract (`@molis-ai/molis-work-contracts/services/observation`).

## Publishing a fixed version to a project

Declare the artifact type in `artifacts.produces`. In `push.kinds`, list each object `kind` once and name three of your own actions by `capability_id`.

| Field | Action | Purpose |
| --- | --- | --- |
| `pin_action` | `defineArtifactPinAction` | Fix the current version (the sole command for saving a fixed version; sets `input_subject: { id: "subject_id" }` and returns `{ artifact: { version_uuid }, ordinal, recovered }`, where `ordinal` is the display number). Include the object `kind` in `subject_kinds`; never add a parallel `promote` action alongside it. |
| `preview_action` | `defineArtifactPreviewAction` | Open that version read-only. |
| `continue_action` | `defineArtifactContinueAction` | Start a new object from that version. |

Only `local_refs` is optional. Use entries such as `{ path: "/folder_id", on_push: "strip" }` for a field that only means something in the personal space: the platform leaves it out when the version is fixed, so fix JSON content. For a list of related objects, declare `{ path: "/links", on_push: "remap" }` and supply an array of `{ kind, id }` subjects. The personal version keeps the original ids privately. The published bytes contain only opaque lineage ids. Opening the publication returns `related` in the same order, with a project reference or `null` for each subject not published here. Opening a related reference goes through the same read check. Unknown fields are refused.

### Example: a note with an editable copy

Use the same Manifest and `start` code in a packaged plugin or a bundled one. The Host supplies the active partition and identifies the plugin by its `plugin_uuid`. For an object with a JSON snapshot, the SDK builds the existing artifact actions and their references together. Studio's isolated test sandbox gives a plugin only `services.ui`, `services.database`, `services.storage`, `services.retrieval` and `services.interaction`, so this code cannot fix or publish there. Try fixing with `molis-work plugin dev`, which runs in its own development Home, and publishing by packing and installing the plugin into an isolated Home; `examples/plugin-sample` shows a plugin that fixes with `services.fixedVersions.fix`.

```ts
import { definePublishedKind } from "@molis-ai/molis-work-plugin-sdk";

const note = definePublishedKind<{ title: string; body: string }>({
  kind: "notebook_note", artifact_type_id: "notebook.note",
  title: "Note", title_text: { key: "notebook.note.title" },
  read: ["notes:read"], write: ["notes:write"],
});

// Include these in your Manifest along with the partition database, permissions and locale keys.
const publishing = {
  actions: note.actions,
  artifacts: { produces: [note.produces], consumes: [] },
  push: { kinds: [note.push] },
};

// Inside start(context), return these bindings with your other actions.
const { fixedVersions, database } = context.services ?? {};
if (!fixedVersions || !database) throw new Error("Notes requires partition storage and fixed versions");
const bindings = note.bind(fixedVersions, {
  snapshot(id) {
    const { title, body } = notes.get(id);
    return { title, body };
  },
  preview: ({ body }) => ({ media_type: "text/plain", text: body }),
  async save({ title, body }, caller, copyId) {
    const saved = await database.transaction(tx => {
      tx.run("INSERT INTO notes (id, title, body) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING", [copyId, title, body]);
      return tx.get("SELECT title FROM notes WHERE id = ?", [copyId])!;
    });
    return { surface: context.plugin_id, id: copyId, title: String(saved.title) };
  },
});
```

Here `notes.get` reads the current partition and reports a missing note with the plugin’s own not-found error. Use a random primary key for each original. Declare `storage:private`, `artifact:write` and your read and write permissions. Localize the actions and permission reasons with your usual Manifest helpers.

Keep the snapshot independent of the original. Include only portable content, omit local bindings and credentials, and preserve the order of child records. The Host compares content, assigns an ordinal and version UUID, and authorizes reads in the target. The same save request supplies the same `copyId`. Use it as the new primary key or as the request key for your existing creation operation. A retry must leave subsequent edits intact. For binary assets or an existing artifact type, use the individual actions above with `fixedVersions.open(versionUuid)` or `fixedVersions.readJson(versionUuid, artifactTypeId)`. A blob handle cannot outlive the call.

For moves and copies, use `defineObjectExportAction` and `defineObjectPutAction` (`molis.placement.export.*` and `molis.placement.put.*`). Keep them out of `push`.

To read another plugin's version, declare its type in `artifacts.consumes` and `artifact:read`, then use `services.artifacts.read` for the record, `services.artifacts.content` for the body and `services.artifacts.listConsumable` to list what you may take.

## Opting into team collaboration

A plugin can declare `realtime: { rooms: true }` and open a room through `connectRealtimeRoom` in the SDK (`@molis-ai/molis-work-plugin-sdk/realtime-room`). The plugin defines its operation payloads, conflict handling and draft persistence. The Host supplies the tenant and participant identity. Close the handle with the view. Persist unsent edits locally if the editor must recover them after access is withdrawn.

Team actions use the same `services.model` port with the signed-in member's personal model. Forward the person's cancellation signal through the plugin request. Use the room's AI presence while work is active and clear it when cancellation starts, including when the provider takes longer to return.

Pending operations, receipts, person-authored input provenance, and read-only previews in team rooms follow the `connectRealtimeRoom` contract in `@molis-ai/molis-work-plugin-sdk/realtime-room` (every operation is attributed to the authenticated participant, never to forged input fields).

## Platform services and `system.*` actions

`PluginHostServices` (`@molis-ai/molis-work-contracts/platform/plugin`) is the complete set of Host services passed in `context.services` to `start(context)`. Studio's isolated test sandbox provides `storage`, `interaction`, `retrieval`, `actions`, `notifications` and `due`. It adds `ui` when `ui:register` is granted, `database` when the Manifest declares `databases.partition` and `model` when it declares `model:read` or `model:invoke`. Notices and due entries are only kept there: nobody is told and no time comes. Any other service is there once the plugin is installed. Installed services depend on the Manifest and granted permissions.

| Group | `PluginHostServices` fields |
| --- | --- |
| Storage, files & versions | `storage` (private KV, `storage:private`), `database` (partition WAL SQLite, `databases.partition`), `personSettings` (`person_settings`), `ownerFiles` (`owner_files`), `predecessor` (read-only previous UUID library/files when `supersedes` is granted), `fixedVersions` (pin/read own versions when `artifacts.produces` is declared), `artifacts` (read consumed versions with `artifacts.consumes` + `artifact:read`), `directory` (person-authorized directory, `directory:read`), `sync` (declared sync state) |
| Actions, events & ports | `actions` (bound `ActionClient` + `directory` delegation), `events` (published events), `inputs` (input ports), `outputs` (output ports), `processItems` (`process_items.produces`), `installations` (public scope metadata), `projects` (`projects:exist` existence check) |
| AI, models & judgments | `model` (`model:read` / `model:invoke` inside concurrent actions), `imageGeneration` (trusted image generation consumer), `agents` (`services.agents.start` / `read` / `stop`), `judgments` (`judgment_uses` + `judgments:*`), `interaction` (question/action/next-step cards, always present), `savedHistory` (read-only canonical session archive projection) |
| Materials, search & sources | `materials` (extractors, fetch, originals — `materials:read` / `materials:original` / `materials:fetch` / `materials:fetch_local`), `retrieval` (local full-text candidate ranking), `connections` (bound account requests, `connections:use`), `sourcePull` (`sources:pull_public_feed` / `sources:pull_query` / `evidence:read`), `evidence` (evidence ledger holds, `evidence:collect`) |
| Work, time & notifications | `due` (`services.due.register` / `repeat` / `watch` / `missed`, delivered to `onDue`), `background` (bounded continuation of an accepted action), `unattended` (commands with `trusted_grant`), `attention` (`attention:read` / `write`), `contextLedger` (`context-ledger:read` / `write`, joins partition DB transaction), `notifications` (`notifications.channels` + `notifications:write`) |
| Workspace & UI | `ui`, `terminal` (`terminal:run`, Host-managed runtime/program), `vcs` (`vcs` + `vcs:run`, read-only), `reviews` (`reviews.kinds`, person-reviewed operations), `localTools` (`local_tools` + `local-tools:read`) |

### Active `system.*` platform actions

Platform capabilities run under `system.*` providers in the Action directory (`@molis-ai/molis-work-contracts`). The table identifies providers. Call an action through `services.actions` or its SDK helper only when it accepts plugin calls and the Host permits it. User-only actions require the person to act.

| Provider | Key actions & SDK helpers |
| --- | --- |
| `system.context` | 12 per-turn context reads via `readPluginContext(services.actions, item)` (`context.<item>.read`): `message`, `conversation` (paged), `files` (paged), `materials` (paged), `skills`, `page`, `selection`, `object`, `work`, `role`, `workspace`, `plan`; plus `readPluginTurn(services.actions)` (`context.turn.read`, no switch) returning `{ model_id, reply_language, time_zone } \| null`. |
| `system.models` | `models.preferences.read`, `models.preferences.write` (Home/project model selection and routing preferences; plugins never hardcode model IDs). |
| `system.notifications` | `notifications.levels.set`, `notifications.quiet.{list,add,remove,save,take_away}`, `notifications.mark`, `notifications.later`, `notifications.banners.claim` (plugins emit and settle through `services.notifications`). |
| `system.acceptance` | `acceptance.requirements.set`, `acceptance.deliveries.record`, `acceptance.reports.submit`, `acceptance.evidence.{attach,withdraw}`, `acceptance.read`, `acceptance.review`, `acceptance.decide`. |
| `system.mainline` | `mainline.line.read`, `mainline.line.contains`, `attention.waiting.read`. |
| `system.knowledge` | `knowledge.{list,search,outline,read,grep,glob,locate}` (project reading) and `knowledge.{cards,card.edit,card.exclude,organize,receipts}`. |
| `system.search` | `search.{query,open,references,status,rebuild}`. |
| `system.sessions` | `sessions.{text.search,history.authorize,tool.search,scope.read,scope.set,project_ai_read.set,discovery.run,attribution.set,attribution.suggest,follow.read,follow.set}`, `sessions.control.{read,open,send,message.check,stop}`, `sessions.handoff.{read,prepare,begin,settle,retry,cancel}`. |
| `system.surfaces` | `surfaces.{compose,correct,candidates}`, `surfaces.blocks.{list,read}`, `surfaces.home-layout.{read,save,undo,reset,usages}`. |
| `system.artifacts` | `artifacts.{browse,read,export,import.file,import.external,import.sources,subject.embeds,links,plugin_inputs,plugin_inputs.bind,references.open}` (plugins fix/read versions via `services.fixedVersions` and `services.artifacts`). |
| `system.characters` | `characters.roles.{read,list,resolve,templates.adopt}`, `characters.content.read`, `characters.members.{add,save,section,state}`, `characters.defaults.set`, `characters.plugin_roles.state`, `characters.from_template`, `characters.from_template.revert`. |
| Other platform services | `system.skills` (`skills.catalog.*`), `system.connectors` (`connectors.*`), `system.placement`, `system.memory`, `system.observation` (`observation.records.*` / `observation.coverage.*`), `system.functions`, `system.kit`, `system.overview`, `system.state-machines`. |

**Kept from AI.** Declare `input_subject` and `result_items` (and name referenced objects by `id` / `<kind>_id` / `subject`) on actions open to `agent` or `mcp` so the Host filters items the person excluded from AI; when an action reads your own store and feeds a model directly, call `caller.kept_from_ai?.(subjects)` before each model call and omit the returned items.
