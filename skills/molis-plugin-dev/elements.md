# Manifest Opt-In Blocks & Refresh Sovereignty

Layer: Contract. This chapter describes Manifest fields, their shapes and what the Host does with them. The few craft recommendations in it (such as omitting unused blocks, or writing no goal loop of your own) are guidance the Host does not check.

Read exact field types in `PluginManifest` (`@molis-ai/molis-work-contracts/platform/plugin`) and `@molis-ai/molis-work-contracts/platform/refresh` rather than copying schemas from prose.

## Core Design Rules

- **Opt-In only**: Omit every block you do not use so an idle plugin causes zero wakeups and zero overhead. The optional blocks are the optional (`?`) fields of `PluginManifest` (for example `sync`, `agent`, `methods`, `file_handlers`, `state_machines`, `background`, `observation`, `dependencies`, `overview_projection`, `person_settings`, `local_tools`, `image_generation`, `vcs`, `attention`, `notifications`, `presentation`, `memory_scene`, `memory`, `push`, `market`); read each one's type there.
- **Security vs. evolution blocks**: Top-level Manifest and security blocks (`databases`, `owner_files`, `permissions`, `local_access`) are fail-closed on unknown keys (retired keys like `version`, `capabilities.consumes`, `signature` are refused; `artifacts.consumes` and `process_items.consumes` remain active for artifact/process-item type consumption and port inputs). Evolution blocks ignore unknown keys at runtime and emit non-blocking `manifestAdvisories` at pack time.
- **Needing another plugin**: name the action id in `requires: [{ capability_id, reason, optional? }]`; the plugin that offers it lists the id in `capabilities.provides`. Without `optional`, the plugin cannot be installed or started where nothing offers it. Name the plugin to install in `reason`, and handle the action being unavailable later. Leave `capabilities` out when you promise nothing. See the [example and what the person sees](../../docs/platform/PLUGIN-DEVELOPMENT.md#needing-another-plugins-capability-requires-capabilitiesprovides).
- **Refresh & targeted invalidation**. Set `actions[].action.invalidates` on writes and reconcile in place on `host.onRefresh`. A listening view receives its invalidations without a `refresh` policy. Optional view `refresh` fields add triggers (`revalidate_on_visible`, `revalidate_on_focus`, `interval_ms`, `triggers`) or name a refresh capability (`action`). Leave scheduling to the host.
- **Cursor pagination & streaming**: List queries accept `{ page_size, cursor }` and return `Page<T>` — `{ items, next_cursor: string | null, omitted? }` using `pageCursor(...)` bound to caller + filter. Never silently truncate results or enforce arbitrary small ceilings on batch/list inputs. Stream large binaries through a file handle: `services.fixedVersions.open`, `services.ownerFiles.open`, or the SDK’s `blobFromBytes` for bytes already in memory. `services.materials.extract({ file_name, blob })` takes any of them. Pass a platform handle on unread and unwrapped, and only within the call that opened it. Never keep a format list of your own: ask `services.materials.extractors({ path })` first, take the entries with `plugin_uuid: null` other than `documents` (that one is `readDocuments`), ask `imageTextAvailable()` too for `image`, and name the file you cannot read. Say so when `coverage` tells you only part was read.
- **Times (`services.due`)**: Register one time with `services.due.register({ entry_key, due_at })`, or a repeating one with `services.due.repeat(entry_key, timing)`, where `timing` is a calendar rule or `{ every_minutes, from }`. Handle each in `PluginDefinition.onDue(entry, context)`, which is called once for each due entry. Never run a timer of your own, register the next time yourself, or work out dates: the platform moves a repeating entry on. Missed times are not backfilled; read them with `services.due.missed()`. Let the person set a rule with `mountRecurrenceEditor` (`@molis-ai/molis-work-plugin-sdk/recurrence-editor`), take it in actions with `recurrenceTimingSchema`, and say it with `recurrenceTimingText` (`/ui`).
- **Watching changes & list identity**: Subscribe with `services.due.watch` (set `watchable: true` in `search_source` and emit creates/edits/deletes via `result_subject`, `removes_subject`, or `ObjectChanges`); declare stable list ids with `withResultItems` (`result_items`).
- **Unattended work**: Declare `trusted_grant` on the enable command, obtain consent solely via `host.grantCard`, run via `services.unattended.run`, and declare `reads_project: true` for cross-plugin read-only queries (see [continuous work and unattended runs](../../docs/platform/PLUGIN-DEVELOPMENT.md#continuous-work-object-context-version-preconditions-and-the-assistant)).
- **Telling the person (`notifications.channels`)**: declare each kind (`channel_id`, `name`/`name_text`, `description`/`description_text`, `recommended`: `strong`, `gentle`, `silent` or `off`) and the permission `notifications:write`. Then `services.notifications.send({ channel_id, key, title, body?, open?: { surface, id, title } })` from a concurrent action or job of your own, after the record is committed, and `settle({ id })` when the object it opened is over or deleted (any writing action can). Never pass a level: the person chooses it for each kind. A `remind_at` in the overview needs no kind; the answer to a time of your own (`onDue`) names one ([rules and example](../../docs/platform/PLUGIN-DEVELOPMENT.md#telling-the-person-something-notifications)).
- **Cards for the person's memory (`memory`)**: `categories[]`, each with `category_id`, `name`, `keeps` (what belongs there), `open_when` (when to read it) and its `cards[]` in the same words; `reads[]` names a category of another plugin or platform part your AI wants to read, with a `reason`. Write `keeps` and `open_when` in English for the model and give the person's language in `*_text`; say the subject, never a memory's content ([rules](../../docs/platform/PLUGIN-DEVELOPMENT.md#cards-for-the-persons-memory-memory)).
- **A timed action the person should see**: call Schedule's `schedules.add` with `at` or `repeat` and the `local_id` of your own action. It appears in Schedule, can be turned off there, and a failure is told.
- **Scene content (`adopts`)**: Declare the content types a scene may put in your plugin, each with your own `adopt`, `read` and optional `revert` actions and the platform's fixed envelope schemas. Add `offer` to let that content go along when the person saves a project as a setup of their own; it leaves behind picked objects, accounts and anything that starts by itself ([rules](../../docs/platform/PLUGIN-DEVELOPMENT.md#scene-content)). Ordinary settings need only `settings_entries`.
- **UI views, custom icons & toolbars**:
  - `file_handlers`: declare matching `extensions`/`mime_types` with `preview_view`/`import_action`/`export_action`.
  - `ui.icon`: named platform icon or package-relative `.svg` (`C-03` root containment + `C-05` sanitizer, rendered via `<img>` data URI only).
  - `ui.views[].toolbar_actions`: workbench-rendered header buttons dispatched via `action_id` or `host.onToolbarAction`.
  - **Lazy frame mounting** (`C-10`). Each plugin view runs in its own isolated `srcdoc` frame. Declare the main view once. The host can split it, move its tab to the right or [embed a target object](ui.md#objects-and-host-controls-in-your-page) without another Manifest entry. The target keeps its own permissions and DOM.
- **Public web access (`materials:fetch`)**: Once the person consents to network reading, plugins may read any public web page without per-site allowlist prompts; `C-04` blocks private/intranet/metadata destinations unconditionally.
- **Partition database**: Declare `databases.partition` (`CREATE TABLE IF NOT EXISTS` only, WAL SQLite; same-UUID replacement does not lock schema — add incremental tables/columns on open). Never touch foreign tables or attempt cross-DB transactions.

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

## Your plugin and AI

You declare roles, Skills, actions open to `agent`, a conversation and whether it takes work; the platform runs it all. Use a method for a defined conversation, an agent for ongoing tool use, or a direct model call for a bounded transformation. Check the available contracts before choosing. In this repository, [compare the six options](../../docs/platform/PLUGIN-DEVELOPMENT.md#your-plugin-and-ai). To have an AI do something, call `services.agents.start` and keep the id: `read` says how it goes, `stop` ends it, and it needs your call no longer once it has answered.

It works until something is really done when it has a goal. Pass the person's own words as `goal` to `services.agents.start`, or set it on a conversation you keep with `agentConversationActions.setGoal`. The platform checks the goal's tasks at every reply.

Add your own check only when your data can tell more than the tasks do:

```ts
const goalCheck = defineGoalCheckAction("notes.helper.check", ["storage:private"]);
// Manifest: actions: [goalCheck], agent: { roles, conversation: { done: { done_action: goalCheck.capability_id } } }
bindActionHandler(goalCheck, () => ({ status: notes().length ? "met" : "continue" }));
```

Files that must be written or commands that must pass need no action of yours: `done: { changed_files: { paths: ["report.md"] }, checks_passed: [{ command: "npm", args: ["test"] }] }`. `park` lets the turn end while the goal waits. `stalled` counts as a reply that changed nothing. Answer from what you keep, never from the model's wording. The same `agentConversationActions` set the pause before each step, continue in a fresh session, branch off after a turn (`forked_from` says where from) and answer a side question. Write no loop, ending check or step gate of your own: what your plugin may tune is `agent.conversation`, [one table of optional fields](../../docs/platform/PLUGIN-DEVELOPMENT.md#agent-conversation), and a field it does not have refuses the package. See [the AI handbook](../../docs/platform/PROLOGUE-AI.md#conversation-goal) and the helper of [the sample](../../examples/plugin-sample/README.md). Declare `agent:side-panel` (with `reason_text`) only when person-started rounds need the side-panel browser or computer.

## Work records

With work recording active, the Host records ordinary action calls at the gateway. A successful call can mean a job was accepted. Only the owner knows when the job actually delivered. Add a record if a consumer needs that distinction and existing receipts cannot supply it.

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

When checking a new fact, use an isolated Home and a permitted reader. Compare `observation.records.query` with the saved revision. Check `observation.coverage.get` for gaps. For a retry, look for separate attempts and one effective delivery. A declaration or an accepted report alone cannot prove this. See the [platform guide](../../docs/horizontal/observation.md#integration) for shared capture and counting rules.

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

Pending operations, receipts, person-authored input provenance, and read-only previews in team rooms follow the [realtime room contract](../../docs/platform/PLUGIN-DEVELOPMENT.md).
