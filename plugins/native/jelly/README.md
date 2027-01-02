# Jelly

Publishing keeps single or recurring events. Saving as a copy keeps the recurrence rule and the exception dates, files the copy under Uncategorized and does not enable personal reminders.

Jelly is a calendar for each personal space or project where it is enabled. Entries can repeat every N days, weeks, months, quarters or years and can be filed under a category. In the list, select several entries to mark them done, move or delete them, then undo the batch together. Deleting repeating entries offers a choice between the selected dates and all occurrences from the first selected date of each series onward.

Quick notes belong to Lingguang (decision 146 ⑧). A note has no date, and the calendar neither shows nor receives notes.

Batch 112 (decided 2026-11-25) cut Jelly down. The following were removed and do not come back:

- Private AI breakdown: to have the AI plan events, the personal assistant does it by calling the public actions below.
- Jelly's own model picker and preferences file.
- The progress page.
- Block-level rich text and links.
- Whole-database JSON import and export, preview tokens and whole-database history snapshots.

Collecting ideas and reading files and web pages all live in Lingguang (`specs/archive/post-merge-review/spec.md` PMR-22). The data of each partition is stored in `<partition root>/libraries/<plugin_uuid>.db` (`databases.partition` is `JELLY_DATABASE`). It neither reads nor overwrites the data of the original Jelly App.

Data contract: `@molis-ai/molis-work-plugin-jelly/contract` (`src/contract.ts`). Plugin protocol: `@molis-ai/molis-work-contracts/platform/plugin`.

## Storage

Each partition has one database (`database.jelly_database` version 1, Clean v1, with no compatibility branch for old structures). It holds three business tables, a local creation ledger and the platform’s overview table. Every business row carries its own `revision`.

| Table | Content |
| --- | --- |
| `jelly_categories` | Categories: name, color, order. "Uncategorized" can only change its color. |
| `jelly_items` | Single events or items: start and end dates, optional start and end minutes, time zone, remark, completion time. |
| `jelly_series` | Recurring series: the repeat rule (`RecurrenceRule` of the platform), the start date, and the exceptions of each day (changed or deleted) and completion records. The dates come from the SDK's calendar arithmetic (`packages/plugin-sdk/src/recurrence.ts`). |

- Each write changes only the rows it needs to change, in one transaction, on their content at that moment. The same statement is still written conditionally on the `revision` just read, so that two writes at the same moment do not overwrite each other.
- Sync works row by row (`src/store.ts`), and the key is `["jelly", kind, id]`.
- The overview (`src/store.ts`) generates `event` rows from the unfinished single events and from the recurring events inside the rolling window, with the reminders that are set. A reminder comes ahead of its event, so what it says is when the event begins (`jellyDue`). Event writes and sync receipt both update these rows in the same transaction. Jelly declares in the Manifest that recurring events expand 90 days ahead, and it keeps extending by the time zone of each series. Single events have no cap on count. The calendar page reads from the event source table, so it can page beyond the overview window.

## Actions

The Manifest combines calendar actions with search, publication and workbench actions. Inputs are derived from the schema (`InferActionInput`).

- **Calendar actions** (`src/actions.ts`) have names starting with `jelly.`.
  - Reads: `calendar.list` reads the events in a range by page and attaches the categories on the first page. `item.get` reads one event.
  - Events: `item.create`, `item.update`, `item.delete`, `item.repeat`, `series.create`, `series.update`, `series.delete`, `series.stop`, `series.resume`, `entries.change` (mark done, reopen or reschedule), and `entries.delete`. Each batch is one transaction. Workflows can mark entries done, reopen them or reschedule them. They cannot delete entries or categories.
  - Categories: `category.save`, `category.delete`
  - Undo: `restore` (deletion or batch edit), `revert` (creation or edit), `item.discard` (new entry with a single-use token)
- **2 search and reader actions**: `jelly.search.entries` and the object reader `jelly.item.subject.read`.
- **Workbench** uses `jelly.presentation.values`, `jelly.events` and `jelly.work-item.create` (`src/presentation.ts`). The calendar reads the surrounding local dates and filters by timestamp so entries near midnight are included across time zones. Repeating entries contribute their next occurrence. Work item creation derives the entry ID from a digest of the full request ID to keep retries idempotent.
- **4 publication actions**: `jelly.item.{pin,preview,compare,continue}` (from `jellyPublications` in `src/store.ts`).

`calendar.list` accepts `cursor` and `page_size`. The first request may omit both, and a page has 100 rows by default. The caller keeps the original filters, passes the returned `next_cursor` to the next request, takes the content of the page from `items`, and stops when `next_cursor` is `null`. The calendar reads through the whole current date range. The search index keeps the `limit`, `entries` and `collection_revision` of the public search contract.

## Refresh

Jelly's calendar and edit panel are drawn by `client.mjs`, which the isolated frame loads on demand. The page, the search source and the event overview re-read the local data when switched back to visible. The page receives notifications through `host.onRefresh`. An event change updates the current calendar and Jelly's search and overview.

Deleting a category, splitting a series and undoing notify by the objects actually changed this time. When all rows are skipped on undo, the page stays as it was. After midnight advances the recurring-event window, the overview is notified only when its entries changed.

Write rules:

- Delete actions return the deleted rows, and undo puts them back with `jelly.restore`. Deleting a category moves its events to "Uncategorized". Reusing the deleted category’s ID prevents undo from attaching the old events to its replacement. For these events, and for a series from which only some dates were deleted, undo must match, item by item, the rows the delete left behind. Rows changed or deleted elsewhere afterwards are listed in `skipped`, and the rest are put back as usual. The page's Undo button is in the Host's `host.showToast` (when the page is in a frame, the frame passes the press back for it).
- The page changes between single and recurring entries in one write. `item.repeat` keeps the original ID, applies the edited fields to the latest row and carries completion to the first occurrence. Omit `time_zone` to keep the latest zone or pass `null` to follow the device clock. `series.stop` keeps the chosen occurrence separately. Reuse the request ID on retry to read the current result without making another entry. Only `series.resume` can use the original stop receipt. It restores the original series and consumes the unchanged single entry together, or leaves both untouched.
- A change to a recurring series has three scopes: only this one (`onlyThis`), this and later ones (`thisAndFuture`: the old series ends on the previous day and a new series starts), and all (`all`).
  - Moving a date is measured from where this occurrence is now (a separately moved one counts too). Daily and weekly dates shift by the same number of days. Monthly, quarterly and yearly dates follow their new calendar rule. When the original end date is an occurrence, it moves with that occurrence, so a short month can keep the same last day. A new end date entered explicitly takes precedence. The rule counts as changed only when it differs from the original.
  - Days that were changed separately and completion records move along, and only those that no longer fall on the series are removed.
- Category `category.save` merges on save (roadmap item 75). Changing an existing one carries the `read_revision` that was read and the name at that time (`read_name`). When the name was changed differently on both sides, the person's own is kept and the other side's goes to `other_name`, which is cleared the next time the person changes it. Without `read_revision` the given fields replace what is there. A category deleted elsewhere is not created again by such a save: it answers `jelly.not_found`.
- Changes to events and recurring events write only the changed fields (the page sends only what was changed this time). Deletes carry no version either, and land on the content of the row at that moment (simultaneous changes from several devices go through the sync conflict exit, C-12). A delete and a category move can be undone with `jelly.restore`.
- Undoing a new event is `jelly.item.discard` (decision 88 / ruling 28 D1, C-08): `jelly.item.create` writes into the `jelly_creations` ledger and returns a one-time `creation_token`. Deleting an entry locally or through sync clears its token. The undo must carry that credential, deletes in one step and destroys the credential only if the event has not been changed since it was created. When it was changed, or the credential is invalid or used, nothing is deleted and the reason is stated.

## Development requirements

The `event_window_days` of recurring events and the expansion of occurrences share one declaration in this plugin. Unfinished single events are written into the overview independently within the business transaction.

- Owns: the calendar of each partition and its summary rows in the overview table.
- Does not own: notes and ideas (Lingguang), the data of the original Jelly App, project Goal facts, model calls, a second runtime.
- Public entry: `@molis-ai/molis-work-plugin-jelly` (`src/index.ts`, exported through `dist`; do not import deeply into `src/`).
- Depends on: only `@molis-ai/molis-work-contracts` and `@molis-ai/molis-work-plugin-sdk`. It does not import another plugin's implementation (section 1 of the [package boundaries rule](../../../docs/system/PACKAGE-BOUNDARIES.md)).
- Invariants:
  - Startup needs the partition database and `context.services.fixedVersions`. It does not need `context.services.model`. The Manifest requests no `model:*` permission, and has no HTTP route and no settings entry.
  - Saving a category is not refused by the version read; it merges as described in the previous item. Field-wise changes to events and every kind of delete are not refused by the version read either. Only when the conditional write fails inside the same transaction (another process just wrote, C-12) does it fail with `jelly.conflict`. The undo `jelly.restore` touches only rows that were not changed otherwise, and `jelly.item.discard` must also carry the one-time `creation_token` of that very create (`jelly_creations`).
  - Failures all use `jelly.<reason>` from `jellyErrors`, and only four kinds exist: `invalid`, `conflict`, `not_found`, `corrupt`.
  - It runs per partition (the `registration` factory in `src/registration.ts` with `create`, `package_name` and `factory_export`; the page entry is the `workbench` export of the same file): each partition that enables Jelly has one instance and one database, which never read each other. The actions are all project-scoped, and the partition comes from the call context.
  - Writes go through calendar commands, `jelly.work-item.create`, publication handlers or row-by-row sync. Each one completes in one transaction, and the overview rows of an event go in the same transaction.
- The page (`src/browser/`) is the calendar: three views, month, week and two-week list. On the right are the selected day's events and a one-line quick add. The bar holds the period, the search, "New" and the page menu; in a narrow pane what moves and changes the view goes on a line under them.
  - The page calls the actions above only through `host.invokeAction` and does not request directly.
  - When opened by id (`molis-work:select-item`): if the object is no longer there, the page says so (`[data-jelly-notice]`) and sends `molis-work:item-unreadable`. When the person has no permission to read it, it says so in the platform's words and does not say "gone". A `quiet` reopen makes no sound.
- UI text uses `jelly.*` keys. `locales/{zh,en,ja}.json` are complete in all three languages and are declared in the Manifest's `ui.locales`.
- Build before running: `pnpm --filter @molis-ai/molis-work-plugin-jelly run build`. After changing shared dependencies, run `pnpm build` at the repository root first.
- Run after a change: `node scripts/run-tests.mjs tests/jelly-calendar.test.ts tests/jelly-actions.test.ts tests/jelly-mcp.test.ts tests/jelly-replication.test.ts tests/plugin-client-bundles.test.ts tests/lingguang-material.test.ts tests/shelf-jelly-cognia-images-error-model.test.ts tests/security-invariants-plugin-installations.test.ts`
- Related handbooks: [skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

Project reclaim check: the events in a project live in that project's partition database and are deleted with the project; those in the personal space are not affected. Each partition's sync adapter attributes its pending and conflicted rows to its own partition (`hasProjectChanges(projectId)` returns `true` for that partition and `false` for unrelated partitions).
