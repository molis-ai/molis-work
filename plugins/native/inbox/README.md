# Inbox attention entry

Shows the Attention references that need the person's involvement as an Inbox list and detail view, and offers mark as handled and ignore.

Package name: `@molis-ai/molis-work-plugin-inbox`. A workspace-internal package and one plugin of each project's Plugin Runtime (`createInboxPlugin()`, the factory declared as `registration` in `src/registration.ts`; the page entry is the `workbench` export of the same file). It is not wired by hand in the Host.

## A typical call

The project's Plugin Runtime registers the actions this plugin declares and the `inbox.next` judgment use. Entries are read and written through `services.attention`. Feed's facts (body, whether an entry can be reopened, name, adding to Inbox) and Pages' documents come from the action catalog under the caller's identity. HTTP routes pass an authenticated call to the same action client, and the list, status changes, document generation and explicit judgment share the registered handlers. Which rule `inbox.next` uses lives in Inbox's own project database table `inbox_judgment_slots` (the last save wins), not in the Functions database. Object context and the actions available on the home page also come from plugin queries. On the home page, mark as handled and ignore call the original status action without a revision number (on this machine the last operation wins) and write nothing to Attention separately. The UI keeps receiving the display projection of Attention entries and their related objects. The plugin does not read Feed or Goals tables directly and does not depend on the Functions plugin implementation.

## Where to read the code

The public entry is [src/index.ts](src/index.ts). Production calls use the package name; the links below help locate the implementation and are not deep-import examples.

| File | Purpose |
| --- | --- |
| [src/plugin.ts](src/plugin.ts) | `createInboxPlugin()`: connects platform services (Attention, project database, judgments, action catalog) to the action handlers |
| [src/ui.ts](src/ui.ts) | Page, original-text slot declarations and workbench styles |
| [src/browser/workbench.ts](src/browser/workbench.ts) | The list and detail in the isolated frame (what the page looks like when opened) |
| [src/browser/page.ts](src/browser/page.ts), [src/browser/handle.ts](src/browser/handle.ts) | Views and search, list box keyboard and multi-select, refresh patching, handling and undo |
| [src/projection.ts](src/projection.ts) | Attention records to the display model |
| [src/actions.ts](src/actions.ts) | Error codes, input schemas, pagination, capability contracts, Pages generation handlers, and HTTP route adapters |
| [src/content-actions.ts](src/content-actions.ts) | Workflow content, search, subject context, work events, and presentation handlers |
| [src/judgments.ts](src/judgments.ts) | The `inbox.next` judgment use, which rule it uses (`inbox_judgment_slots`), judging an entry from start to end, and the trigger other owners ask through |

The browser takes the result of `inbox.stage.read` from `host.view.initial` and draws the list and detail in the isolated frame. The workbench directory gets titles and `entry_key` from a read-only action and shares the title rules with the list. When the person picks a directory entry, the page opens the detail by the same key. A full refresh goes through `host.view.readData()`; a targeted refresh queries only the entries that changed. `createInboxRouteHandlers` in [src/actions.ts](src/actions.ts) turns the page's HTTP requests into this plugin's own actions; the routes are declared in the Manifest's `routes` and mount under `/api/plugins/<plugin_uuid>/`.

### Paging and refresh

`inbox.list`, `inbox.pages.results` and `inbox.judgment.recommendations` take `{ cursor?, page_size? }`, with a default page of 50. Take the returned `items` and pass `next_cursor` back unchanged in the next request until it is `null`. Items sort by the Attention owner UUID, then item ID, ascending. Documents and recommendations sort by update time and judgment time, newest first; items with the same timestamp continue by request ID and judgment ID, ascending. Documents support filtering by `entry_keys`, and HTTP `GET /pages` supports repeated `entry_key` query parameters.

The stage shows all items in handling-priority order, and the document history reads every page on its own. In the browser, the page shows or hides these rows by status (open, handled, ignored, all) and by search term. The number on each status button and the rows shown cover the same range (`page.ts`). The list supports keyboard selection and an explicit selection mode. Select all applies to the visible rows (`page.ts`). The workbench owns the directory and its open state. The reading column follows the workbench center where space permits. Previous, next and handling controls stay above the scrolling title, metadata and message preview. The row circle, Mark as handled and Ignore in More write immediately. The Host toast offers undo. For active messages with a readable source, the AI actions menu can draft a document or prepare a checklist of what remains to verify. In smaller panes, these choices move into More, followed by the to-do control at the narrowest width (`toolbar.ts`). A row that leaves the view it no longer belongs to is replaced by its neighbor, and the detail moves to the next open item in the same view (`handle.ts`). The workflow picker and the mainline use the platform's full candidate array and event window contracts. The directory, home page, search and mainline read local content when they become visible again. When Inbox receives a refresh notice that names an item, it rereads only the matching row, detail and document result. A whole-page refresh keeps the current view, search, reading position and document draft.

## Integration and boundaries

It does not depend on the Feed or Goals plugin implementations. The names and bodies of related objects come through Feed's public actions (`feed.briefs.read`, `feed.items.content`, `feed.items.admission`, `feed.items.admit`). Entries owned by a plugin stay out of the list while that plugin is removed from the project. If a listed message becomes unreadable, Inbox keeps the entry, identifies the missing original and checks with Feed before reopening it. The detail can show a distinct summary from the same authorized brief used for the title. It never stores that summary with the attention entry. A person can open the message directly or expand its original actions. The `inbox.origin` slot hands over only the reference to the related original. The workbench draws and handles that slot with the original owner’s values and actions. The plugin receives neither the slot’s values nor its results. Mark as handled and ignore change only the Attention status. They do not delete the original Feed Item, Goal or source.

"Make a todo" in the detail view is only a button that carries data (`data-context-intake="todo"`, with the item's id and title). By the object kinds the page declares, the workbench hands the item to the Todo creation entry "Save as a to-do" (the intake of `todo.items.create`). Todo drafts, creates and records the source itself. Inbox does not know Todo's input. When Todo is unavailable, clicking shows a refusal notice. Making a todo does not change the item's status, and handling the item does not complete that todo.

"Put in Inbox" (`inbox.capture`) keeps a passage or a sentence to look at later: the creation entry the workbench offers for words in hand and behind the button in the header. It runs the same path as a workflow handoff (`receive`), so Feed holds the item. It declares no undo, because dismissing the entry would leave that item behind; `inbox.intake.offers` prepares its input without a model.

"Judge the next step" asks the rule Inbox uses in the current project (`plugins/native/inbox/src/judgments.ts`). One action, `inbox.judgment.evaluate`, reads the entry's text, asks `services.judgments.judge`, checks that the rule is still the one in use, and records the answer. If the item or content changed during judgment, the recommendation is still saved (the basis is recorded as the content the model read). If the call is revoked or cancelled, or the rule was turned off or replaced meanwhile, nothing is written. A recommendation never completes or ignores an item by itself. Compatibility comes from the declared options, so judgments from other plugins can be used too. Turning judgment off keeps which rule it was. `inbox.judgment.read` returns the rules that fit and a summary of the one in use. `inbox.judgment.recommendations` checks the rule, provider and permission, and returns recommendations for open items; having no model takes none away. Deactivation or revocation withdraws the current recommendations and keeps the history. If the original text changed, the recommendation is still returned with `based_on_earlier_version`, and the page notes "Based on an earlier version". New records keep these bases in `provenance`; records without a basis are used only for reading history.

The stage read (`inbox.stage.read`) returns the same summary with the entries. It asks no model. Verification is in FULL17 of `tests/plugin-query-consumers.test.ts` and in `tests/inbox-automatic-judgments.test.ts`.

When Feed files an item in Inbox, it asks Inbox to judge the entry through Inbox's own public action, as the caller that brought the item in. With no rule in use nothing is asked; with no model the question waits in Feed's library until the next pull. A model provider failure is saved as `needs_review`. Material already in the inbox is not deleted for that reason and is not misreported as an inbox failure.

A workflow handoff passes the original caller through, so later judgment does not switch to a background identity. Without model permission, an authorized intake can still complete, but judgment does not start. Each handoff dispatches only the Inbox events it created itself and does not process the pending-judgment queue from other sources. An explicit judgment and nested handoffs keep the exact authorization of the action that started them; if the grant is revoked while waiting, the result is not saved. Material or items already saved are not made to look rolled back.

A batch update reads the selected bodies together and yields the event loop between judgments. Fixed local rules also do not pack the whole batch into the microtask queue, so other requests and cancellation can run. All selected items are still validated before judgment, and each write still checks the current permission and the rule in use. If cancelled midway, the records that already succeeded stay, later items are not written, and no separate background task or copy of the batch state is created.

Migration boundaries remain: the full system capability page, other business owners that create Attention directly, and the recovery of automatic events that had not yet run after an interruption are still waiting to be migrated. A pass on this path must not be taken as the whole plugin being complete.

Workspace dependencies: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`.

Document generation resolves Inbox material through the plugin's `actions.ts` (`createInboxPagesHandlers`) and then calls the registered Pages action. Inbox requests document generation and recovery through `required_roles` and chooses one provider for the request. Its `required_actions` pin the material reader to Feed. The catalog reflects the provider permissions, model configuration and storage status. Pages still stores the original request, the material snapshot and the document result. A failure can be resumed, and a successful retry keeps later manual edits. Generation does not complete an Inbox item automatically. Before the model call and before saving, generation checks only that the call's grant and the material source are still usable. If the material changed in the meantime, it is saved as usual, and the snapshot records the version that was read.

### Home page triage and document recovery

Home page triage and Inbox "Create a document" and "Create verification checklist" share one generation role. When the person has not changed the handling requirements, only `mode` is saved in the original draft and generation record, and `instructions` is empty. The prefill is shown in the current UI language. After an edit, `mode` is dropped at once, and even text written back identical to the prefill counts as the person's own words. Choosing a preset on a message starts with that message alone. The list's document action reopens the current session draft. Switching presets keeps edits and manually combined materials available through “Continue editing” in the dialog. If a reply arrives after the person switches drafts, its document appears in history without interrupting the new draft. After a generation fails, "Resume editing" brings back the original request id, material selection and handling requirements. Reloading keeps selected items even if they have since been handled or ignored. They show their current status so the person can reopen or remove them before starting a new request. A direct retry uses the original material snapshot. Switching languages or redisplaying a multiline title or instructions preserves the saved text and request ID. Changing the requirements, title or material starts a new request. The provider maintains the fixed writing rules, and the inbox does not treat button translations as instructions. Generating does not complete the original item automatically.

## Local development

The personal-sync `attention` collection is implemented by the public declaration of the Attention owner. It keeps item references, dispositions and the pinned history, and it does not copy Feed or Goal content or call judgment. A new collection needs the person's explicit tick. When a related object is temporarily unreadable, the original record and the existing unavailable notice stay, and nothing is fetched or run automatically.

Run the commands below at the **repository root**, with Node.js 24.15.x and pnpm 11.9.0. For the first setup, run `pnpm install --frozen-lockfile --offline` and `pnpm build`. After that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-plugin-inbox typecheck
pnpm --filter @molis-ai/molis-work-plugin-inbox build
```

Examples of existing behavior and regressions: [inbox-native-plugin.test.ts](../../../tests/inbox-native-plugin.test.ts), [inbox-plugin.test.ts](../../../tests/inbox-plugin.test.ts). For the page's views, search, keyboard and handling, see [inbox.e2e.test.ts](../../../tests/inbox.e2e.test.ts) (`node scripts/run-tests.mjs tests/inbox.e2e.test.ts`). After the build above, run:

```bash
node --import tsx --test tests/inbox-native-plugin.test.ts tests/inbox-plugin.test.ts tests/inbox-judgments.test.ts tests/inbox-judgment-slots.test.ts tests/inbox-automatic-judgments.test.ts
```

## Development requirements

- Owns: the list, detail and disposition (mark as handled, ignore) of items that need involvement.
- Does not own: Feed and Goal facts and Stores, and the implementations of other plugins.
- Public entry: `@molis-ai/molis-work-plugin-inbox` (`src/index.ts`, exported through `dist`; do not import deep into `src/`); contract `@molis-ai/molis-work-contracts/platform/plugin`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`. Synced content is handled through the Runtime's public partition services. Direction: depend only on contracts, the SDK and declared Module/Service/UI packages; do not import another plugin's implementation (section 1 of the [package boundary rules](../../../docs/system/PACKAGE-BOUNDARIES.md)).
- Invariants:
  - Do not read Feed or Goals tables directly, and do not depend on the implementations of the Feed, Goals or Functions plugins.
  - Every failure is an `ActionError`: the code is `inbox.<reason>` (`inboxErrors`, declared in this plugin's `src/actions.ts`); the status follows from the kind alone, and this plugin has no error class or status table.
  - A recommendation never completes or ignores an item by itself. Pausing a rule keeps the selection. Disabling the rule or revoking access hides its recommendations while preserving history. Editing the source retains the suggestion and marks it as based on an earlier version.
  - Judging (which recommendations still hold, which rule is used) lives in this package's `createInboxJudgments`; the Host has no Inbox judgment code.
  - A workflow handoff passes the original caller through; if the grant is revoked while waiting, the result is not saved.
  - Documents are stored by Pages, and generation does not complete an Inbox item automatically. When a related object is unreadable, the record and notice stay, and no body text is faked.
- Run after a change: `node scripts/run-tests.mjs tests/inbox-plugin.test.ts tests/inbox-judgments.test.ts tests/inbox-judgment-slots.test.ts tests/inbox-automatic-judgments.test.ts tests/inbox-prepared-pages.test.ts tests/inbox-native-plugin.test.ts tests/feed-inbox-judgments.test.ts tests/feed-inbox-schedule-error-model.test.ts tests/security-invariants-plugin-installations.test.ts`
- Related handbooks: [skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md), [specs/archive/feed-inbox-pages-loop/spec.md](../../../specs/archive/feed-inbox-pages-loop/spec.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Architecture and current implementation index](../../../docs/SSOT-MATRIX.md)
- [Inbox / Feed plugin split requirements](../../../specs/archive/inbox-feed-plugin-split/spec.md)


From the original records of this project's Inbox, the project home page takes the readable open items in their own order. It borrows only Feed's and Goals' public read permissions to show the original's title and source. After waiting, it checks the item's revision, status and related original. A recommendation is shown only when an original judgment record exists. Opening goes back to the actual Inbox entry, and handling still goes through the original contextual preparation, confirmation and status actions.

`inbox.events` stays for callers that still consume the item window, and keeps supplying items from the original attention records. After an item is completed or ignored it is withdrawn, and the body and the link to the target still go through the common object query.
