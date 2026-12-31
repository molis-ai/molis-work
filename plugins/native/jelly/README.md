# Jelly

Publishing keeps notes and single or recurring events. Saving as a copy keeps the recurrence rule and the exception dates, files the copy under Uncategorized and does not enable personal reminders.

Jelly is a calendar and notes. Wherever it is enabled, in the personal space or in a project, it has its own set of data there (per partition since batch 108). It does only two things:

- **Calendar** shows events and tasks by month, week or a two-week list. Entries can repeat every N days, weeks, months, quarters or years and can be filed under a category. In the list, select several entries to mark them done, move or delete them, then undo the batch together. Deleting repeating entries offers a choice between the selected dates and all occurrences from the first selected date of each series onward.
- **Notes**: plain text or Markdown, which may be attached to a day or not.

Batch 112 (decided 2026-11-25) cut Jelly down to these two things. The following were removed and do not come back:

- Private AI breakdown: to have the AI plan events, the personal assistant does it by calling the public actions below.
- Jelly's own model picker and preferences file.
- The progress page.
- Block-level rich text and links.
- Whole-database JSON import and export, preview tokens and whole-database history snapshots.

Collecting ideas and reading files and web pages all live in Lingguang (`specs/archive/post-merge-review/spec.md` PMR-22). The data of each partition is stored in `<partition root>/libraries/<plugin_uuid>.db` (`databases.partition` is `JELLY_DATABASE`). It neither reads nor overwrites the data of the original Jelly App.

Data contract: `@molis-ai/molis-work-plugin-jelly/contract` (`src/contract.ts`). Plugin protocol: `@molis-ai/molis-work-contracts/platform/plugin`.

## Storage

Each partition has one database (`database.jelly_database` version 1, Clean v1, with no compatibility branch for old structures). It holds four business tables, a local creation ledger and the platform’s overview table. Every business row carries its own `revision`.

| Table | Content |
| --- | --- |
| `jelly_categories` | Categories: name, color, order. "Uncategorized" can only change its color. |
| `jelly_items` | Single events or items: start and end dates, optional start and end minutes, time zone, remark, completion time. |
| `jelly_series` | Recurring series: the repeat rule (`RecurrenceRule` of the platform), the start date, and the exceptions of each day (changed or deleted) and completion records. The dates come from the SDK's calendar arithmetic (`packages/plugin-sdk/src/recurrence.ts`). |
| `jelly_notes` | Notes: title, body (plain text or Markdown), optional date. |

- Each write changes only the rows it needs to change, in one transaction, on their content at that moment. The same statement is still written conditionally on the `revision` just read, so that two writes at the same moment do not overwrite each other.
- Changing an event and writing a note do not lock each other's tables.
- Sync works row by row (`src/store.ts`), and the key is `["jelly", kind, id]`.
- The overview (`src/store.ts`) generates `event` rows from the unfinished single events and from the recurring events inside the rolling window, with the reminders that are set. A reminder comes ahead of its event, so what it says is when the event begins (`jellyDue`). Event writes and sync receipt both update these rows in the same transaction. Jelly declares in the Manifest that recurring events expand 90 days ahead, and it keeps extending by the time zone of each series. Single events have no cap on count. The calendar page reads from the event source table, so it can page beyond the overview window.

## Actions

The Manifest combines calendar and note actions with search, handoff and workbench actions. Inputs are derived from the schema (`InferActionInput`).

- **Calendar and note actions** (`src/actions.ts`) have names starting with `jelly.`.
  - `calendar.list` reads the events in a range by page and attaches the categories on the first page. `item.get` reads one event. In the notes read group, `note.days` lists the days that have notes by page, `note.list` lists note summaries by page and can filter by date and text, and `note.get` reads the body.
  - Events: `item.create`, `item.update`, `item.delete`, `item.repeat`, `series.create`, `series.update`, `series.delete`, `series.stop`, `series.resume`, `entries.change` (mark done, reopen or reschedule), and `entries.delete`. Each batch is one transaction. Workflows can mark entries done, reopen them or reschedule them. They cannot delete entries, categories or notes.
  - Categories: `category.save`, `category.delete`
  - Notes: `note.save`, `note.delete`, `note.create` (words the person wrote or selected, kept as given on a day; it returns a single-use token) and `note.discard` (takes back a new note that is unchanged). The two are for the person only: a passage selected on another page, or a sentence written to be filed, can be kept this way and undone.
  - Undo: `restore` (deletion or batch edit), `revert` (creation or edit), `item.discard` (new entry with a single-use token)
- **Search and selection** use `jelly.search.entries`, `jelly.item.subject.read`, `jelly.note.subject.read`, and `jelly.fragment.offers`. The last one prepares a selected passage for today’s notes without a model.
- **Workbench** uses `jelly.presentation.values`, `jelly.events` and `jelly.work-item.create` (`src/presentation.ts`). The calendar reads the surrounding local dates and filters by timestamp so entries near midnight are included across time zones. Repeating entries contribute their next occurrence. Work item creation derives the entry ID from a digest of the full request ID to keep retries idempotent.
- **Content station**: `jelly.content.*` (`src/actions.ts`) receives plain-text or Markdown notes handed over from elsewhere, for example Lingguang's "Make a Jelly note". `jelly.content.discard` takes back an unchanged received note.
- **8 publication actions**: `jelly.note.{pin,preview,compare,continue}` and `jelly.item.{pin,preview,compare,continue}` (from `jellyPublications` in `src/store.ts`).

`calendar.list`, `note.days` and `note.list` accept `cursor` and `page_size`. The first request may omit both, and a page has 100 rows by default. The caller keeps the original filters, passes the returned `next_cursor` to the next request, takes the content of the page from `items`, and stops when `next_cursor` is `null`. The calendar and the month dots read through the whole current date range. The note list has a "Show more notes" button, and the calendar side panel takes only the most recently edited note of the selected date. The search index keeps the `limit`, `entries` and `collection_revision` of the public search contract, and the workflow content station returns the selectable notes by page under the public contract.

## Refresh

Jelly's calendar, notes and edit panel are drawn by `client.mjs`, which the isolated frame loads on demand. The page, the search source and the event overview re-read the local data when switched back to visible. The page receives notifications through `host.onRefresh`. An event change updates the current calendar and Jelly's search and overview. A note change updates the visible note list, the body being read or the notes on the calendar, and notifies search. A body being edited keeps merging its save with the version it read when it was opened.

Deleting a category, splitting a series and undoing notify by the objects actually changed this time. When a workflow retry hands over the same note, or when all rows are skipped on undo, the page stays as it was. After midnight advances the recurring-event window, the overview is notified only when its entries changed.

Write rules:

- Delete actions return the deleted rows, and undo puts them back with `jelly.restore`. Deleting a category moves its events to "Uncategorized". Reusing the deleted category’s ID prevents undo from attaching the old events to its replacement. For these events, and for a series from which only some dates were deleted, undo must match, item by item, the rows the delete left behind. Rows changed or deleted elsewhere afterwards are listed in `skipped`, and the rest are put back as usual. The page's Undo button is in the Host's `host.showToast` (when the page is in a frame, the frame passes the press back for it).
- The page changes between single and recurring entries in one write. `item.repeat` keeps the original ID, applies the edited fields to the latest row and carries completion to the first occurrence. Omit `time_zone` to keep the latest zone or pass `null` to follow the device clock. `series.stop` keeps the chosen occurrence separately. Reuse the request ID on retry to read the current result without making another entry. Only `series.resume` can use the original stop receipt. It restores the original series and consumes the unchanged single entry together, or leaves both untouched.
- A change to a recurring series has three scopes: only this one (`onlyThis`), this and later ones (`thisAndFuture`: the old series ends on the previous day and a new series starts), and all (`all`).
  - Moving a date is measured from where this occurrence is now (a separately moved one counts too). Daily and weekly dates shift by the same number of days. Monthly, quarterly and yearly dates follow their new calendar rule. When the original end date is an occurrence, it moves with that occurrence, so a short month can keep the same last day. A new end date entered explicitly takes precedence. The rule counts as changed only when it differs from the original.
  - Days that were changed separately and completion records move along, and only those that no longer fall on the series are removed.
- Note `note.save` and category `category.save` merge on save (roadmap item 75). Changing an existing one carries the `read_revision` that was read and the text at that time (`read_title`, `read_body`, `read_name`). If it was also changed elsewhere after the read, the body is merged by line (SDK `mergeLines`): a paragraph changed on one side only takes that side; for a paragraph changed on both sides, the person's own is kept and the other side's lines are placed right after it and recorded in `body_marks` (each write keeps only those still in the body, `liveMarks`). When the title or category name was changed differently on both sides, the person's own is kept and the other side's goes to `other_title` / `other_name`, which are cleared the next time the person changes it. Without `read_body`, the lines common to both sides are the base, so a line deleted elsewhere may come back. Without `read_revision` it is a deliberate whole replacement: it writes as given and does not merge. The page's save always carries `read_revision`. When `read_revision` is carried but the item was already deleted, it fails with `jelly.not_found` (it does not re-create what was deleted elsewhere), and the page keeps the draft and asks the person to load the latest.
- Changes to events and recurring events write only the changed fields (the page sends only what was changed this time). Deletes carry no version either, and land on the content of the row at that moment (simultaneous changes from several devices go through the sync conflict exit, C-12). A delete and a category move can be undone with `jelly.restore`.
- Undoing a new event is `jelly.item.discard` (decision 88 / ruling 28 D1, C-08): `jelly.item.create` writes into the `jelly_creations` ledger and returns a one-time `creation_token`. A note created by `jelly.note.create` has a separate token even when it shares an ID with an event. Deleting a row locally or through sync clears only that kind of token. The undo must carry that credential, deletes in one step and destroys the credential only if the event has not been changed since it was created. When it was changed, or the credential is invalid or used, nothing is deleted and the reason is stated.

## Development requirements

The `event_window_days` of recurring events and the expansion of occurrences share one declaration in this plugin. Unfinished single events are written into the overview independently within the business transaction.

- Owns: the calendar and notes of each partition and their summary rows in the overview table; receiving handed-over notes as a content station.
- Does not own: the data of the original Jelly App, project Goal facts, model calls, a second runtime.
- Public entry: `@molis-ai/molis-work-plugin-jelly` (`src/index.ts`, exported through `dist`; do not import deeply into `src/`).
- Depends on: only `@molis-ai/molis-work-contracts` and `@molis-ai/molis-work-plugin-sdk`. It does not import another plugin's implementation (section 1 of the [package boundaries rule](../../../docs/system/PACKAGE-BOUNDARIES.md)).
- Invariants:
  - Startup needs the partition database and `context.services.fixedVersions`. It does not need `context.services.model`. The Manifest requests no `model:*` permission, and has no HTTP route and no settings entry.
  - Saving a note or a category is not refused by the version read; it merges as described in the previous item. Field-wise changes to events and every kind of delete are not refused by the version read either. Only when the conditional write fails inside the same transaction (another process just wrote, C-12) does it fail with `jelly.conflict`. The undo `jelly.restore` touches only rows that were not changed otherwise, and `jelly.item.discard` must also carry the one-time `creation_token` of that very create (`jelly_creations`).
  - Failures all use `jelly.<reason>` from `jellyErrors`, and only four kinds exist: `invalid`, `conflict`, `not_found`, `corrupt`.
  - It runs per partition (the `registration` factory in `src/registration.ts` with `create`, `package_name` and `factory_export`; the page entry is the `workbench` export of the same file): each partition that enables Jelly has one instance and one database, which never read each other. The actions are all project-scoped, and the partition comes from the call context.
  - Writes go through calendar and note commands, `jelly.work-item.create`, `jelly.content.receive`, publication handlers or row-by-row sync. Each one completes in one transaction, and the overview rows of an event go in the same transaction.
- The page (`src/browser/`) has two tabs:
  - "Calendar" shows the selected day’s entries, a quick task field and the most recently edited note for that date alongside the month or week, or below on narrow screens. The list has its own selection bar.
  - "Notes": a list plus an editor. A note with text opens in reading mode first.
  - The page calls the actions above only through `host.invokeAction` and does not request directly.
  - When opened by id (`molis-work:select-item`): if the object is no longer there, the page says so (`[data-jelly-notice]`) and sends `molis-work:item-unreadable`. When the person has no permission to read it, it says so in the platform's words and does not say "gone". A `quiet` reopen makes no sound.
- UI text uses `jelly.*` keys. `locales/{zh,en,ja}.json` are complete in all three languages and are declared in the Manifest's `ui.locales`.
- Build before running: `pnpm --filter @molis-ai/molis-work-plugin-jelly run build`. After changing shared dependencies, run `pnpm build` at the repository root first.
- Run after a change: `node scripts/run-tests.mjs tests/jelly-calendar.test.ts tests/jelly-actions.test.ts tests/jelly-mcp.test.ts tests/jelly-replication.test.ts tests/plugin-client-bundles.test.ts tests/lingguang-material.test.ts tests/shelf-jelly-cognia-images-error-model.test.ts tests/security-invariants-plugin-installations.test.ts`
- Related handbooks: [skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

Project reclaim check: the events and notes in a project live in that project's partition database and are deleted with the project; those in the personal space are not affected. Each partition's sync adapter attributes its pending and conflicted rows to its own partition (`hasProjectChanges(projectId)` returns `true` for that partition and `false` for unrelated partitions).

The workflow station reads notes in update order with the note ID as tie breaker. Its cursor remains usable after the previous page’s last note is deleted.
