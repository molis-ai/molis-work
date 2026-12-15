# Building a plugin view

In the repository, use the [shared design guide](../../docs/design/DESIGN.md) for visual and interaction decisions. The steps below work with the installed SDK alone.

## Choose the interaction

Start with one real record and the task it supports. A reader can open an article, a planner can move an item on a timeline, and a person changing one value can edit it in place. Use a table for comparing records or a form for related inputs that must be validated together. Avoid generating a field for every stored property.

Take related behaviors from `@molis-ai/molis-work-plugin-sdk/ui`. For example, `renderListDetailStage` provides a list and detail layout in `focus` or `split` mode. The caller owns opening, selection, back and scroll restoration. Set `view` to the current side even in `split` mode, since only one side fits in a narrow pane. Declare `ui.style_features: ["list-stage"]` to load the rules for the stage and `renderSelectionBar`. A detail bar with a back button is a separate helper. For actual settings, `renderSettingRow` supports inline controls and disclosure. A domain-specific canvas can own its own layout. These choices are optional.

## Optional directory

Keep the main view usable with the directory closed. Use `renderSelectionBar` for batch actions and `renderDirectoryRow` for navigation where they fit. Layout modes are renderer options. A plugin can place its own controls where the task calls for them.

Keep the `workbench` main surface. For a shortcut to a collection, add a surface targeting `workbench.directory` to the same UI contribution. Render a small projection of the same records. Use `host.mount?.surface` to bind each interactive surface within its own root. See the [mounting examples](../../docs/platform/PLUGIN-DEVELOPMENT.md#workbench-directory) for built-in and installed plugins.

For a collection, pass the main surface ID and `intent: "open"` to `host.openView`. To open an independent item owned by this plugin, call `host.openItem(host.pluginId, item.id, item.title)`. The plugin ID and the surface ID serve different purposes. Let the host choose the pane. The directory only provides navigation. An artifact can stay private. Publishing requires both the artifact type in `artifacts.produces` and a `push.kinds` entry. For JSON objects, [definePublishedKind](elements.md#example-a-note-with-an-editable-copy) supplies both declarations and the actions.

## Object presentation

Use this only when another surface needs to show a plugin-owned object.

1. In `presentation.objects`, use an existing subject or search kind. Declare field keys and roles once, with text references for labels. Map a status field to ring and attention states when relevant. Choose fields for supported `chip`, `row`, `card` and `peek` forms. A “form” here is a representation of an object, independent of any input fields.
2. Supply the values reader with `definePresentationValuesAction` and `bindPresentationValuesHandler` from the SDK. Return only permitted fields for requested objects. Keep unavailable data out of the response and include `read_at` for stale values. Reference registered actions, preparing inputs via `input_from` and limiting visibility via `when` as needed. A rendered control carries no authority to execute.
3. A receiving contribution declares `slots[].accepts_forms` in order from simple to rich. Check `validatePresentationDeclaration` and `presentationFormFields` from the SDK's `/presentation` export. Inspect the fallback when a requested representation is unavailable. Check the actual host slot and action path, including loss of access. In developer mode, compare against `/__ui/catalog?section=presentation-forms`.

## Keep the frame contract

- The host provides `molis-work-plugin-base.css`, `mw-*` controls and theme variables in the lazy `srcdoc` frame. Import UI helpers from the SDK. Never import the internal design system or UI host packages. Size the view to its container, including narrow and side slots.
- Escape dynamic text and attributes with `escapeHtml` when composing HTML. Pass ordinary unescaped text to helpers that escape labels themselves. Supply only trusted markup to HTML slots. Keep state in the owning plugin and communicate through the host bridge.
- Refresh in place. Preserve focus, selection, scroll, composition and drafts (avoid losing post-submit typing or prompting resend once a write is confirmed). Use the page draft store and `formDraft` for submit-only fields, or `saveOnDraftFlush` for an editor's pending save through `@molis-ai/molis-work-plugin-sdk/page-drafts`. Scope drafts to the right object and test reload and language changes.
- Keep required confirmation for irreversible or external effects. For a destructive action use `await host.confirm({ title, body, confirmLabel, cancelLabel, tone: "danger" })`. Cancel means no write. For a reversible change with real undo use `host.showToast(message, { undo })`. Use host UI for dialogs, never `window.confirm`, `alert` or `prompt`.

## Side view lifecycle

After [declaring the side view](elements.md#side-views), let the host display it. For example, a button in your main view can call `host.messages.send({ type: "molis:side-open", tab: "plugin", view: host.pluginId + "/checklist" })`. Keep a regular tool's selection when the person changes the main view. Do not read internal workbench parameters from `host.search` or access the outer page, including `parent`, `top` and `frameElement`.

The host tells the scope when the view is shown, hidden or disposed. A hidden view can stay mounted. Use `host.scope.own(unsubscribe)` for a listener needed until disposal. Put visible work in `whenVisible`. Hiding aborts its signal and runs the cleanup returned by the callback. Showing starts it again. Disposal also cancels the mount and releases its resources.

```js
host.scope.whenVisible(signal => {
  void load(signal)
  return host.onRefresh(event => load(event.signal))
})
```

Here `load` reads the list, calls `host.scope.assertCurrent(signal)` after each await and applies only the latest result. Ignore cancelled or superseded failures. Show an actual read error separately from an empty list. Mark handled rows with `data-dimmed`. Base styles keep actions readable without a `style_features` entry.

For a write that changes the list, set `invalidates: ["view:checklist"]` on its action, adding any other affected topics. Update the originating page from the write result. Other listening views reread on `host.onRefresh`. For a single object, skip an event whose `target?.subjects` excludes its kind and ID. With no subject restriction, reread the affected view. Keep edits and focus in place. Never replay a write on refresh or remount.

### Position and selection

Read `host.placeKey` even when `host.mount` is null. It is the main tab ID or `side:<plugin_uuid>/<view_id>` for a side view and survives reload in that position. Treat it as opaque. For example, store a per-view filter under `"pending:" + host.placeKey` in plugin local storage. Use the current place when restoring a selection or separating two drafts of the same object, keeping the draft's project and object scope. The key grants no permission, identifies no object and can outlive a mounted instance. Keep per-object state such as a handled flag keyed to the object.

### Following the focused object

1. When selection changes in your main view, set `host.root.dataset.assistantContext = JSON.stringify({ object: { kind: "sample_note", id: note.id, title: note.title } })`. Delete the attribute when the selection clears.
2. In the bound side view, register `host.scope.own(host.messages.listen(handler))` before sending `host.messages.send({ type: "molis:side-ready" })`. Handle `molis:side-context`. Accept a newer `context_epoch`, clear the previous display and invalidate pending reads. A null context clears the selection. Check `context.plugin_id` against `host.pluginId` and check `context.object_ref.kind` before reading by `context.object_ref.id` through the authorized action.
3. Capture the object ID, epoch and a fresh request ID for each read. Check all three before applying a result or showing an error. Check the returned object as well. On A → B → A the first A is already stale. For `molis:side-context-command` send the epoch and `command.request_id`. Match `molis:side-context-result` by `request_id` and `object_id`, check the saved epoch against the current one and discard stale replies.

## Conversation task board

To show a conversation's progress, follow its board with `followConversationBoard(host.boards, session, paint)` and draw `foldTaskLines(conversationTaskLines(view, …))` with `renderTaskBoard`, all from the SDK's `/ui`. Keep loading, unreadable and offline apart, and never draw an unreadable board as an empty one. The board is the AI's own Prologue board: do not keep task state in the plugin, and do not add fields the model must fill in. Put stop, reply, retry and approval on the task's record or its original card, never on the board. See `docs/platform/PLUGIN-DEVELOPMENT.md` ("Following a conversation's task board") and `/__ui/catalog?chapter=workspace#task-board`.

## Exercise the result

Try the primary task with keyboard and pointer. Check a long title, a narrow pane, light and dark appearance and a reachable last action. Distinguish first use, no matches and read failure with a relevant start, clear or retry action. Fail a save and retry. Check the retained input, visible result and absence of duplicate effects. For [copy](text-and-appearance.md), test the active locales. Report any simulated interactions separately.
