# Building a plugin view

Layer: Contract. This chapter covers the frame, the mount protocol and the host API that a plugin view uses. Design rules (layout, feedback, recovery and how to verify a view) are guidance; they live in the design guide (Skill `design-system`) and the interface design Skill (Skill `interface-design`), and this chapter points to them instead of restating them. The steps below work with the installed SDK alone.

## Choose the interaction

Start with one real record and the task it supports, then choose the layout for that activity as the Composition section of the design guide (Skill `design-system`) describes. The stored fields do not prescribe the screen.

Take every control, list, table, notice and chart from the [component board](parts.md), and related behaviors from `@molis-ai/molis-work-plugin-sdk/ui`. For example, `renderListDetailStage` provides a list and detail layout in `focus` or `split` mode. The caller owns opening, selection, back and scroll restoration. Set `view` to the current side even in `split` mode, since only one side fits in a narrow pane. Declare `ui.style_features: ["list-stage"]` to load the rules for the stage and `renderSelectionBar`. A detail bar with a back button is a separate helper. For actual settings, `renderSettingRow` supports inline controls and disclosure. A domain-specific canvas can own its own layout. These choices are optional.

Use `renderButton` for single-line actions. Keep the shared height across sizes, including entry actions and buttons inserted after mount. Let the toolbar wrap when space runs out. Check the painted edges and the full hit area separately with a mouse and touch at the same width.

For a multi-select listbox, bind `bindListboxSelection` from `/ui` once with `host.scope.signal`, a stable key for each option and a single `Set<string>` for the page. Call the returned function after changing or filtering the rows. Use `onChange` to update the selection bar and `open` to save edits before showing another record. The frame handles ordinary arrow keys. Keep tree grids and editors in charge of their own keys.

A refresh can arrive while the person holds a row down. The browser sends no click for a row that is replaced, or that moves from under the pointer. Create `afterPress(target => list.contains(target), host.scope.signal)` from `/browser` once, and pass it one draw function that reads the current state. It draws at once, or after the press. Code that needs the new rows goes through it as well. A page that reads first and decides afterwards what to draw awaits `pressOver(...)` between the two instead.

After rows move, `await waitForMotion(list)` from `/browser` lets the current animations finish or stop before a redraw. The page chooses where focus goes and how to undo the action. Use the write result to decide what succeeded.

In an editor that saves by itself, never freeze the page during a write. `createPageWork` from `/page-work` queues writes and openings, leaves a model's answer running beside them, lets a later choice supersede one still being read and shows the wait on the pressed button alone. `followSave` from the same entry keeps the save line: silent at rest, and a failure is retried in place.

## Mount the page

List the contribution ID in `ui.contributions` and reference it from `ui.views`. Return each `UiPageContribution` once in the `views` array from `start`. Its only field is `descriptor`. The host supplies `plugin_id`. This path needs no `ui:register` grant. Valid `ui.views[].slot` values (`UI_VIEW_SLOTS`) are `"navigator"` (directory column), `"stage"` (main tabbed work area), `"settings"` (global settings directory), `"island"` (personal island above the project card), `"side"` (a tab in the side panel beside the work) and `"home"` ([a block on the person's home](elements.md#home-views)). For the main page use `kind: "primary-page"` and a `workbench` surface targeting `workbench.main`. The surface format `"declarative-html"` describes the mount. Keep page markup and event handlers in the browser module.

The frame calls the default export of `client.mjs` with a `UiPluginClientHost`. Keep `host.root` in place. On the first `stage` view, or the first `navigator` if there is no `stage`, `stage_data.action` can name a single-version `query` with effect `read` and audience `user`. For example, if it returns a person's saved title as `{ title }`, the first paint can be this small.

```js
export default function mount(host) {
  const heading = document.createElement("h1")
  heading.textContent = host.view.initial.data.title
  host.root.replaceChildren(heading)
}
```

On the main surface, reuse the first result, or initialize a list/work area on `host.root` with `mountPluginStage` from `@molis-ai/molis-work-plugin-sdk/ui`. Declare `stage_data.context` (`["creatable_kinds", "artifacts"]`) when the page needs creatable types or linked artifacts from `host.view.initial.context` and refresh results. The workbench reads its directory separately through the declared directory query. Refresh with `host.view.readData({ signal })`. Add `input: { cursor }` for a later page if `stage_data.read_input` lists `cursor`. Declare route parameters in `stage_data.input`. For an object, declare `stage_data.object_action` and pass `object: { id, surface }`. Each read returns `UiPageData`. Check `host.scope.assertCurrent(signal)` and the current selection before applying results (see `examples/plugin-sample/client.mjs` and [examples.md](examples.md) for pagination, errors and focus recovery).

A side view uses `host.invokeAction` for its own authorized reads, as in the notes checklist. When a call gets no answer, your own read-only queries say the service cannot be reached and offer the `retry` step you give `molisWorkRequest.show`; anything else says its outcome is unknown. Pass `{ readOnly: true }` as the third argument when you call another provider’s action that only reads. Settings receive their own initial data. Keep the frame's installation, project and permissions under host control.

Studio’s sandbox preview mounts the page on the same frame host as an installed copy, with the draft’s sandbox as its only data. Language files, `host.view`, `host.mount`, `host.scope`, `host.invokeAction`, `host.onRefresh`, `host.drafts` and `host.showToast` behave as installed. The preview opens the stage. Through the draft’s backend actions you can exercise the installed plugins it works with on empty sandbox databases. Allowed model calls use the person’s real model and can cost them money. Make only the calls a check needs. Going to an entry of a plugin that runs beside yours names the entry that would open. The page has no direct access to the rest of the shell, connections, files, clipboard or external links. Check those, settings, side and home views, and grants on an installed copy in an isolated Home.

## Settings pages

Declare a `settings` view and a `settings-page` contribution with a surface targeting `workbench.settings`. The browser loads the same module as for other views, including for a plugin with no main view. Branch on `host.mount?.target_slot_id === "workbench.settings"` and draw into `host.root`. Read the current project from `host.view.initial.settings?.project`. The host calls `settings_data.action` with `{}` and supplies its result as `host.view.initial.data`. Use the same read-only query rules as for `stage_data.action`. Use the page scope for listeners. Check a direct link, a click in Settings, reopening, and disabling while open.

Use `settings_overview` for rows that can be shown without running plugin code. Give titles, row names and hints as text references. Before project selection or while disabled, the SDK can draw the overview without a page grant or plugin code. The active page may reuse `renderSettingsOverview(settings)`. Request `settings_runtimes: true` only if the page needs the runtime list.

For ordinary fields without a custom page, declare `settings_entries`. The workbench mounts the editor in an isolated frame and submits changes against the selected installation, layer and revision. This editor runs without plugin scripts, plugin styles or a page grant.

## Making something from words

Declare `intake` on your create command and the workbench offers it for selected text, on your own page and in "Jot it down". Before you finish, check that:

- `describe` says what belongs here and what does not, and `examples` holds one to three sentences. Both are for the model.
- `prepare` works out the input without a model wherever it can. Use `passageDraft(input)` to keep a passage as it is.
- `needs` lists what to have ready first: an input `field`, a `title`, and `blank` for what leaving out an optional one means. Required fields come from the input schema. Point `title_text` and `blank_text` at your own keys in every language.
- `multiple: true` is set only if each item stands alone. Every item is created by its own call.
- `accepts` lists `{ kind: "file", hint, hint_text, prepare }` beside the text when a dropped file makes sense. The query `prepare` names answers for `fragment.file`, or throws a reason the person can read, and the action has an `undo`. Add `name_only: true` on a file intake entry when the plugin only needs the file or folder name: no bytes are read (supporting any file size and folders via `inode/directory`), while `C-03` sensitive paths stay blocked.
- `undo` is declared on the action when it really restores the state before. Without one, none is offered.
- Your page has a button with `data-context-new="<intake_id>"` beside its own "New". It works with the directory closed. Clear words you passed in `data-context-text` when the button receives `molis:context-made`.
- Declare `ui.record_row` / `ui.search_row` for cross-pane drag and `M`-key placement (or dispatch `SURFACE_PUT_EVENT`); add `accepts: [{ kind: "object" }]` on `attach` for dragged objects and `ComposerOptions.excerpts` for dragged text excerpts.

To take words into an existing object, declare `attach`. Add `find: true` if they can go at the end of one the person looks up by name.

## Opening a dialog

A start form names its action's `intake.start.open.view_id` and `panel`. Declare that panel as a `workbench.overlay` surface on the same contribution as the view. Handle `molis-work:select-item` on the mounted root and read `event.detail.panel`. Open the dialog in the existing main frame and focus its first field. The panel has no separate mount. Escape closes it and returns focus. Only a confirmed submit calls the action.

Use `await host.view.openTask({ id })` to open another record of this view in the task float. The strings identify the record and confer no authority. In the separately authorized frame, read `host.view.task.input` on mount and use `host.scope.own(host.view.task.subscribe(show))` for subsequent opens. Call `host.view.task.close()` to return. Keep a stable `id` on the opening control for focus restoration.

## Optional directory

Keep the main view usable with the directory closed. Use `renderSelectionBar` for batch actions and `renderDirectoryRow` for a list inside your own page where they fit. Layout modes are renderer options. A plugin can place its own controls where the task calls for them.

The workbench has one directory on its left. It lists only the plugins whose pages are in front and draws every plugin's rows the same way, so a plugin never renders it. Declare a read-only query with `defineDirectoryListAction` and answer it with `bindDirectoryListHandler`: sections of rows in your own order, each row with the object's ID and title. Mark a row `state: "waiting"` or `"running"` only when you know it. Use `opens: "collection"` for a row that opens a collection. Declare nothing when there is nothing useful to list.

Use `renderDirectoryPage` from `@molis-ai/molis-work-plugin-sdk/ui` for a full list that gives way to one open record. For the group name and remaining count to open this list with the current search and filters, set `tools.page` to the list view ID and apply `detail.directory` on `molis-work:select-item`. The page owns its full results and paging.

For a complete set of titled rows, `bindTitleDirectoryHandler` handles search and optional state choices before paging. Pass the same capability ID to `host.bindDirectoryPage?.({ capability_id, title })` in the page client and use `renderPageHead({ title, directory: true })` or `renderDirectoryButton()`. Bind once per page. Set `nativeList: true` when the unfiltered group should open the existing full list. With a search term or filter, the frame shows matching rows in batches. Keep a store's own search if it knows more than the title.

To add controls to your directory group, return `{ sections, tools }` from the same read handler. Use any of `tools.search`, `tools.filters` and `tools.add`. The first choice in each filter is the default. Apply `input.search` and `input.filters` before limiting, and keep the controls available with zero results. Set `partial: true` on the result if some sources could not be read. The directory keeps readable rows and offers retry without reporting a total. Add opens your own view or intake. A page can keep its own navigation or adapt it with `html[data-directory-beside]`.

For a collection, pass the main surface ID and `intent: "open"` to `host.openView`. To open an independent item owned by this plugin, call `host.openItem(host.pluginId, item.id, item.title)`. The plugin ID and the surface ID serve different purposes. Let the host choose the pane. Set optional `kind` on each publishable `DirectoryListRow` (matching `push.kinds`) so the personal-space directory offers the pick-for-publish control alongside navigation; an artifact can stay private, and publishing authority still requires `artifacts.produces`, `push.kinds`, and grants. For JSON objects, [definePublishedKind](elements.md#example-a-note-with-an-editable-copy) supplies both declarations and the actions.

## Object presentation

Use this only when another surface needs to show a plugin-owned object.

1. In `presentation.objects`, use an existing subject or search kind. Declare field keys and roles once, with text references for labels. Map a status field to ring and attention states when relevant; an object in progress ("In progress", "Processing", "Collecting") uses `running`, which spins for as long as it is in progress, on the page and in every form alike (`doing`, the still one, stays with the platform's own surfaces). When the plugin's own word for a state differs from the ring family's ("Accepted" rather than "Paused"), give it as `label`, a key of the plugin's own words, so every form and the text form read as the plugin's page does. Choose fields for supported `chip`, `row`, `card` and `peek` forms. A “form” here is a representation of an object, independent of any input fields.
2. Supply the values reader with `definePresentationValuesAction` and `bindPresentationValuesHandler` from the SDK. Return only permitted fields for requested objects. Keep unavailable data out of the response and include `read_at` for stale values. Reference registered actions, preparing inputs via `input_from` and limiting visibility via `when` as needed. A rendered control carries no authority to execute.
3. A receiving contribution declares `slots[].accepts_forms` in order from simple to rich. Check `validatePresentationDeclaration` and `presentationFormFields` from the SDK's `/presentation` export. Inspect the fallback when a requested representation is unavailable. Check the actual host slot and action path, including loss of access. In developer mode, compare against `/__ui/catalog?section=presentation-forms`.
4. The list behind the input's status circle shows the `card` form of an event's object under its row, without its title, state and 「Open」, which the row already says. Put in `card` what the person needs to judge or act there: progress, a picture, the reason, one or two actions. Nothing extra needs to be registered for the circle itself: the row comes from the event or background task and the card comes from `presentation.objects`.
5. If the object should be able to be one of the person's matters, declare its `item` actions in `presentation.objects[].item` (`defineItemCreateAction`, `defineItemCompleteAction`, `defineItemRelatedAction`, `defineItemNextAction`, plus optional `defineItemBelongingAction`) so the workbench can list, read and open it as a matter. Being put into a matter needs no declaration.

## Figures, charts and pictures on other pages

Declare `presentation.blocks` when people would want one of your figures, a chart or your pictures outside your own page. Say only what you give. The platform lists the looks it can take, the person picks one, and the platform draws it. When none of its looks can show what you mean, [draw a home view yourself](elements.md#home-views).

| `gives` | What the read returns | Looks |
| --- | --- | --- |
| `value` | A number or `null`, with optional unit, `max` and `previous`. For exact digits use `{ decimal: "0.0001" }` with an optional unit only | figure; progress when there is a `max` |
| `series` | Named `points`, each a number or `null`. Optional day (`at`), `total`, unit, `reference` | list; columns when no point is negative; a line when every point has a day; a total when you give the `total`, and shares too when the points have no days, none is missing and they do not exceed it |
| `media` | `items`, each a `path` under your own GET routes and an `alt` | a wall, or one picture |

```js
const daily = definePresentationBlockAction("com.example.notes.presentation.daily", "series", "Notes made each day", ["storage:private"]);
// Manifest: the action goes in `actions`, and
// "presentation": { "objects": [], "blocks": [{ "id": "daily", "title": { "key": "notes.presentation.daily" }, "gives": "series", "capability_id": "com.example.notes.presentation.daily" }] }
bindActionHandler(daily, () => ({ as_of: new Date().toISOString(), points: [{ name: { literal: "2026-12-27" }, at: "2026-12-27", value: 3 }] }));
```

- The read is free: a page asks for it each time it opens. Install refuses one that calls a model, sends anything out, charges or writes.
- Give `null` for what you do not have. It is shown as missing, never as 0. Give `total` only when the points are parts of it and do not overlap.
- `of: "<object kind>"` makes the block about one object the person picks (a table). The read then gets `subject`. Throw your `not_found` error when it is gone.
- When one block has variants (which column to count by), return `choices` and the `choice` you answered. The person picks, and the next read gets `choice`.
- Point `subject` at the object behind a point or picture. A picture, or the point’s line in the list look, then opens it on your page. Columns, lines and shares do not open anything.
- `look` names the one your block opens with. When an answer cannot take it, the block opens with the first look it can take.
- Keep the block `id`. Where a person put the block is kept by it.
- Check answers in your tests with `presentationBlockProblems` and `presentationBlockLooks` from `/presentation`. See the drawings at `/__ui/catalog?section=charts`. `examples/plugin-sample` declares one.

## Actions and Skills on composed surfaces

A surface composed for the person can offer your actions and Skills with no further declaration. An action qualifies when it is available, its `audiences` include both `user` and `agent`, it has no `input_type` (which marks an internal platform protocol action rather than a surface action), and in a project scope it is not personal-only (`space: "personal"`) or a system meta-authoring capability. A Skill qualifies while it is enabled and the person can name it.

A model chooses by `title`, `description`, `effect` and `subject_kinds`. Say what the action does and to which object. Leave `agent` out of an action that only your own page calls.

## Keep the frame contract

- The host provides `molis-work-plugin-base.css`, `mw-*` controls and theme variables in the lazy `srcdoc` frame. Opt into shared feature stylesheets via `ui.style_features` using any of the 23 `PLUGIN_FRAME_STYLE_FEATURES`: `artifact-embed`, `charts`, `command-and-review`, `companion-panels`, `composer`, `composition`, `context-toolbar`, `conversation-reading`, `detail-reading`, `document-dialogs`, `focus-sections`, `input-receipts`, `interaction`, `keep-edits`, `list-stage`, `notices`, `presentation-form`, `resting-state`, `settings-document`, `source-ladder`, `subtask-conversation`, `task-board`, `tree-document`. Import UI helpers from the SDK. Never import the internal design system or UI host packages. Size the view to its container, including narrow and side slots.
- Use the Manifest UUID for surface keys, side views, deep links, settings, board keys and plugin asset URLs. Scope CSS to the plugin’s own classes or data attributes. Render the view title or plugin name in the UI.
- Escape dynamic text and attributes with `escapeHtml` when composing HTML. Pass ordinary unescaped text to helpers that escape labels themselves. Supply only trusted markup to HTML slots. Keep state in the owning plugin and communicate through the host bridge.
- Refresh in place and protect the edit as the Interaction section of the design guide (Skill `design-system`) requires. Use the page draft store and `formDraft` for submit-only fields, or `saveOnDraftFlush` for an editor's pending save through `@molis-ai/molis-work-plugin-sdk/page-drafts`. Scope drafts to the right object and test reload, language changes and normal quit (a normal desktop quit dispatches `molis-work:draft-flush` with `detail.quitting = true` and waits for in-flight writes via `waitForWrites()`; pass `waitOnQuit: false` on relays or background reports that must not block quitting).
- Where the Interaction section of the design guide (Skill `design-system`) keeps a confirmation (irreversible or external effects), use `await host.confirm({ title, body, confirmLabel, cancelLabel, tone: "danger" })` for a destructive action; cancel means no write. For a reversible change with real undo use `host.showToast(message, { undo })` (`action.undo` is auto-wired only by host surfaces; a custom plugin view that removes a confirmation modal must pass its own `undo` callback to `host.showToast`). Use host UI for dialogs, never `window.confirm`, `alert` or `prompt`. For voice dictation on a custom text field, call `window.molisDictate(field)` (the host attaches the mic control and writes confirmed speech back into the field).
- Follow live Agent turn progress for your plugin's own sessions via `host.runs.follow` instead of polling `agent.run.wait` (subscribe with `host.scope.own`, and reconcile from the latest run snapshot on reconnect).
- For a long document or multi-turn reading outline (design guide: "Find a place in a long read"), mount the shared outline with `mountReadingIndex(scroll, options)` from `@molis-ai/molis-work-plugin-sdk/ui` (`mode: "headings"` with optional `pane`/`go`, or `mode: "turns"` with `go` and `preview`), call `update(items)` when content changes, and register `destroy` with `host.scope.own`.

## Objects and host controls in your page

To show an object from another surface in the current project, give it a connected element with room to display the view. Use the target's surface identifier and object ID. The host mounts the target directly, with its own access and lifetime. There is no nested workbench. Your page never receives the target's DOM, address or credentials. What the person chooses to show you there comes from `view.mark("part" | "drawing", signal)`, called from a press on your page: the part they point at, or a picture with their drawing.

```js
function showObject(host, place, { surface, itemId, title }, showError) {
  const view = host.view.embed(place, { surface, itemId, title })
  let active = true
  const close = host.scope.own(() => {
    active = false
    view.dispose()
  })
  view.ready.catch(error => {
    if (active && place.isConnected) showError(error)
  })
  return close
}
```

Show a failure that has a place with `molisWorkRequest.show(target, error, undefined, steps)`, and one that has none with the SDK's `createFailureToast(document.body, scope)`, which takes the same arguments after the target; never flatten it into `host.showToast`, which drops the diagnostic ID. The view writes the words, the diagnostic ID and the one next step the failure names (`recovery`). The model settings and service connections are links the platform draws; `retry`, `retry_save`, `check_result` and `adjust_materials` appear only when you pass a handler for them in `steps`, so give `check_result` a handler that reads your record again and `retry` one that sends the same request. For a read, pass `read_again` instead of `retry`: reading changes nothing, so its button appears also when the failure names no step, and you need no retry button of your own. The third argument is a fallback: a failed request brings its own sentence, so pass one only where the error may be the browser's own, such as a file it cannot read. What only your page knows (which item it was, what to look at before trying again) goes in front of the failure with `target.prepend(words, " ")`; as a fallback nobody would see it. Branch on `stepOf(error)` from `@molis-ai/molis-work-plugin-sdk/browser`, never on codes or words. Reuse the one-time key (`pluginRequest`’s fifth argument, or `key` on `molisWorkRequest`) only for a retry of the same operation. Check an unknown outcome before retrying. Give a new operation its own key even if the wording is identical. When a page that already shows something cannot read it again, leave it on screen and say the failure beside it with `retry`; clear it only when the SDK's `accessLost(error)` is true.

Call the returned `close()` before replacing the target or removing the slot. This also keeps a late failure from replacing the next view. If the current target cannot open, show the error in that slot and keep the surrounding page usable.

For a host control, keep using `host.packageInstall(place, { bundle }, { signal })`, `host.connectionNeed(place, target, { signal })`, `host.view.surfaceSlot(place, { slot_id, subjects })` for a declared slot, or `host.reviews.show(place, query, { signal })`. For unattended plugin work, leave an empty container and call `host.grantCard(place, { action, request_id })`. Leave the element empty. The host tracks its position, draws the controls and handles confirmation. No measurement loop or synthetic click is needed. Abort the request or dispose the slot when finished. A cancellation or an unknown outcome must never trigger an automatic resubmission.

When something your page started was cut off, show what became of it with `renderOutcomes` from the SDK `ui`. Give each operation the outcome its receipt states (`completed`, `failed`, `not-dispatched` or `unknown`). The part puts what is unknown first and supplies the shared words. Offer checking and closing in `actions`; never offer to run it again while an outcome is unknown.

To let the person send a letter from the page, give it a place and words: `const card = host.letter(place, { to, subject, text }, { signal, onEdit, onSending })`. The platform draws the card, the person edits and sends it there, and `card.sent` settles once the mail service took it. `card.update({ subject, text })` changes the words only until the person writes; whom it goes to is said once, at the start. So stop your own drafting on `onEdit` and keep the draft it hands you. From `onSending(true)` keep what the letter is about as it is: closing the card then does not call the letter back, and `card.sent` still settles. `onSending(false)` means it did not go out or nobody could say, and the card tells the person which. A letter that left keeps going when the page closes, and the card says so the next time it is opened for the same person; keep no such record of your own. The page never sends: an `external_send` action called from a page is still refused. Use it for a letter that is still being written; when your own command already holds what would go out and waits for the person, use `host.sendCard` (`trusted_send`) instead, as Todo's nudge panel demonstrates.

When a round your page shows ran in a project folder, `run.checks` on the run view says what the person's checks and hooks did there: say what did not pass and what was not looked at, by their recorded state and reason (`checkReasonText`), never by reading the output. When the repository's checks wait to be seen (`run.checks.unseen`), or a check held a step back, give the platform a place: `await host.checksCard(place, { session_id, run_id }, { signal })`. It answers `none`, `on` (read the round again), `off`, or `go-on` (ask the AI to go on). The card offers to go through the checks one by one only where a plugin in use in the project declares `settings_checks` on its settings view; without one the person can still turn on all or none. A sub-task's changes are asked about by the round that handed the work out. The page shows no command of a check and has no switch for one (S-42).

When a round your page shows waits for the page or the computer the person took (`run.surface_wait.for === "person"`), or ended without a look it meant to take and `run.no_browser` says that a switch of the person's kept the browser from it, give the platform a place where the round stands: `await host.surfaceCard(place, { session_id, run_id }, { signal })`. It answers `none`, `back` (the round goes on by itself) or `on` (nothing keeps the browser out any more: ask your AI to look). The platform reads which it is, draws the one line with its button and takes the press; the page never hands a page back or turns a switch on itself. Say in your own words what a wait is (`run.surface_wait`), also for `pause` and `turn`, where there is nothing to press.

When your page hosts a conversation, leave an empty place under its latest finished answer and call `host.memory.show(place, { session_id, scene, since })` (passing your Manifest's `memory_scene` and when the person's last turn began, excluding self-continued rounds; pass `null` when a new round starts or the conversation switches; the platform tells your pages to read again once it has learned from the round: call it again then). For the count line of memories used in an answer (`AgentRunView.memory_recalled`), give an empty place while open via `host.memory.show(place, { session_id, scene, memory_ids })` (up to 8 places; `null` on close). The platform renders and handles edits, forgetting, "always use" and "skip this conversation" outside your frame without telling the page what any memory says (`S-memory-spaces`).

To expose read-only items for cross-page picking or reading, declare `stage_data.frame_assets` / `frame_reading`, read authorized blocks via `host.frameAssets.readBlock`, and paint them with `renderFrameReading` from `@molis-ai/molis-work-plugin-sdk/rich-text` (never hand-render untrusted HTML). For citation hover/pinned previews, reuse `sourcePreviews` and `linkSource` from `@molis-ai/molis-work-plugin-sdk/ui`. For your own Markdown, call `renderRichText(value, options)` from the same `/rich-text` entry instead of writing a parser; before passing outside HTML or Markdown to a model, strip unseen markup with `visibleText(source)` from `@molis-ai/molis-work-plugin-sdk/visible-text`.

## Turn an item into something else

The platform turns one plugin's item into another's: it reads the source as the person, has the receiving plugin make the new thing, records where it came from and shows a card that opens it. Neither plugin names the other.

- **To take what others turn into yours**, declare one of three things. If you already have an entry for a passage (`intake` that takes text, with a `prepare`), that is enough: it is a place in every such list, and your `prepare` gets the source's title as a `heading` target, its text, and the source as `fragment.object`. Take text as a workflow delivers it with the `receive` action of a content station (`defineWorkflowContentActions`; the person chooses it by its `title`, so give `title_text`, or call it what your `create` is called). If you can only read a table, declare `receive: "table"`: nobody is offered your station for a message or a note, and a plugin that has a table hands you CSV by naming your station. A `url` that starts with `molis-source://` is the platform's mark for one record per source, not an address to show. Take the object itself, as a link, with the `create` part of an attach relation (`definePlacementRelationAction`, beside its `list` part, which names the other end in your dictionary through `noun_text`). Return the same target for the same `request_id`.
- **To offer it from your page**, raise the event from the person's press: `window.dispatchEvent(new CustomEvent("molis:placement-convert", { detail: { source: { kind, id }, except: ["feed"] } }))`. The person picks from what the project has. `except` leaves out your own station and whatever your page has its own button for. Add `station` or `attach_kind` to skip the choice.
- **Text written by others stays in the source.** The platform hands the source's text to `create` as `read.excerpt`, and a receiver may make them the new item's own words. An item that holds mail or web text calls the relation's `create` itself with only a title, then reports `molis:placement-result` with `verb: "converted"` (the pattern used by Feed's goal promotion).

## Show where something went

When something leaves one place for another, the workbench shows it going there. You write nothing for moves through the platform: placing or converting an object, `openBeside`, `openBehind`, `molis:side-open`, handing material to the Assistant, the Shelf, a matter. They fly from the card the person pressed once the platform confirms the change. Mark what counts as one card with `data-mw-transfer-source`; add `data-mw-transfer-title` when its first words are not its name.

Use `host.transfer` only for a move the platform does not make for you: your own write that puts an item in another plugin, a result bound to a plugin downstream, your own composer taking something in, a card crossing your board.

```js
const { item } = await host.invokeAction({ capability_id: "com.example.notes.notes.file" }, { id });
// Only after the write succeeded; never for a failure or a cancel.
host.transfer.send({ from: card, to: { kind: "plugin", plugin_id: item.plugin_id } });
// Something came in: from a place in the workbench to an element of this page.
host.transfer.pull({ from: { kind: "shelf" }, to: composer, snapshot: { title: item.title } });
// A precise place others may land on (`anchor_id: "inbox"`); release it with the element.
host.scope.own(host.transfer.registerAnchor("inbox", column));
```

It is a picture, never the record: it returns at once, never throws, and shows nothing with reduced motion, in a hidden page or with no such place on screen, so keep saying what happened in your own words. Do not draw flights inside your frame, open a private channel for them, or call it for navigation, paging or refreshes. The shell draws at most four at once, joins repeats into one with a count, and limits each frame to four a second.

## Side view lifecycle

After [declaring the side view](elements.md#side-views), let the host display it. For example, a button in your main view can call `host.messages.send({ type: "molis:side-open", tab: "plugin", view: host.pluginId + "/checklist" })`. Keep a regular tool's selection when the person changes the main view. Work within `host.root` and leave the outer document to the host.

The host tells the scope when the view is shown, hidden or disposed. A hidden view can stay mounted. Use `host.scope.own(unsubscribe)` for a listener needed until disposal. Put visible work in `whenVisible`. Hiding aborts its signal and runs the cleanup returned by the callback. Showing starts it again. Disposal also cancels the mount and releases its resources.

```js
host.scope.whenVisible(signal => {
  void load(signal)
  return host.onRefresh(event => load(event.signal))
})
```

Here `load` reads the list, calls `host.scope.assertCurrent(signal)` after each await and applies only the latest result. Ignore cancelled or superseded failures. Show an actual read error separately from an empty list. Mark handled rows with `data-dimmed`. Base styles keep actions readable without a `style_features` entry.

For a write that changes the list, set `invalidates: ["view:checklist"]` on its action, adding any other affected topics. Update the originating page from the write result. Other listening views reread on `host.onRefresh`. For a single object, skip an event whose `target?.subjects` excludes its kind and ID. With no subject restriction, reread the affected view. Keep edits and focus in place. Never replay a write on refresh or remount.

### Downloads and prints

Await `host.download(blob, filename)`, `host.downloadAll(files)` and `host.printDocument(html)`, and say “exported” only when they answer `true`. `false` means the person let the file go; show nothing. A rejection carries words to show. Take as long as making the file takes: when the press has run out, the host asks for one more on its own card. Do not click a hidden `<a download>`, open a blob address or ask for a second press yourself. The frame may not download, and nothing is saved.

### Reading a file the person picked

Read text files with `fileText(new Uint8Array(await file.arrayBuffer()))` from `@molis-ai/molis-work-plugin-sdk/file-text`. It reads UTF-8, UTF-16 with a byte-order mark and the GBK text Chinese Windows and Excel save. `null` means the bytes are not text in one of these: say so and change nothing. `file.text()` and `response.text()` guess and return gibberish, which can then be saved over the original. Before a write that replaces everything someone has, keep what was there and offer Undo.

### Position and selection

Read the current `host.placeKey` even when `host.mount` is null. Treat it as opaque. Two copies of an object have separate places. Moving the same tab to the right and back keeps its place, as does reloading that tab. Use a key such as `"pending:" + host.placeKey` for a filter. Keep project and object scope for drafts, adding the place when copies can differ. Store a handled flag by object ID. The place grants no access.

`host.search` is optional and carries public navigation parameters only. The workbench no longer supplies internal pane parameters. Listen for `molis-work:select-item` on `host.root` and read the supplied `detail.itemId`, `detail.view` and `detail.intent` when present. For a declared `record_kinds` handler, use `host.onOpenRecord((request, signal) => …)` and return true only after showing the requested record. After a read, check the signal, current place and latest request before changing the view. A late restore must leave a newer choice intact.

### Following the focused object

1. When selection changes in your main view, set `host.root.dataset.assistantContext = JSON.stringify({ object: { kind: "sample_note", id: note.id, title: note.title } })`. Delete the attribute when the selection clears.
2. In the bound side view, register `host.scope.own(host.messages.listen(handler))` before sending `host.messages.send({ type: "molis:side-ready" })`. Handle `molis:side-context`. Accept a newer `context_epoch`, clear the previous display and invalidate pending reads. A null context clears the selection. Check `context.plugin_id` against `host.pluginId` and check `context.object_ref.kind` before reading by `context.object_ref.id` through the authorized action.
3. Capture the object ID, epoch and a fresh request ID for each read. Check all three before applying a result or showing an error. Check the returned object as well. On A → B → A the first A is already stale. For `molis:side-context-command` send the epoch and `command.request_id`. Match `molis:side-context-result` by `request_id` and `object_id`, check the saved epoch against the current one and discard stale replies.

## Conversation task board

To show a conversation's progress, follow its board with `followConversationBoard(host.boards, session, paint)` and draw `foldTaskLines(conversationTaskLines(view, …))` with `renderTaskBoard`, all from the SDK's `/ui`. Keep loading, unreadable and offline apart, and never draw an unreadable board as an empty one. The board is the AI's own Prologue board: do not keep task state in the plugin, and do not add fields the model must fill in. Put stop, reply, retry and approval on the task's record or its original card, never on the board. To show which user words added a step, pass `source(task)` using `host.receipts.source(...)` and feed `stepsAddedOn(...)` into `host.receipts.line`. In developer mode, compare against `/__ui/catalog?chapter=workspace#task-board`.

## Exercise the result

Install the package in an isolated Home and walk the view through the Verification steps of the design guide (Skill `design-system`) and the interface design Skill (Skill `interface-design`): the primary task, long text, a narrow pane, both appearances, empty and failed states, and a failed save with its retry. For [copy](text-and-appearance.md), test the active locales.
