import { createHash, randomUUID } from "node:crypto";
import { ActionError, bindActionHandler, bindWorkflowContentHandlers, defineFragmentOffersAction, defineSearchEntriesAction, defineSubjectContextAction, defineWorkflowContentActions, FRAGMENT_ANY_OBJECT, searchRevisionOf, searchText, type ActionDefinition, type ActionHandlerBinding, type ActionMetadata, type ActionSchema, type FragmentActionOffer, type FragmentOffersInput, type SearchEntry } from "@molis-ai/molis-work-contracts/platform/actions";
import { pageSize, type Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { arraySchema as array, bindDirectoryListHandler, collectPagesSync, compareCodeUnits, createActionDefinition, onlyTakesBack, liveMarks, localDate, madeOnce, nextRecurrenceDates, mergeLine, mergeLines, nullableSchema as nullable, objectSchema as object, pageCaller, pageCursor, recurrenceRuleSchema as rule, subjectContextPage, workflowListCursor, type ActionShape, type InferActionInput, withResultItems, sha256CanonicalJson } from "@molis-ai/molis-work-plugin-sdk";
import { CATEGORY_COLORS, safeExternalHref, t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assertJellyDateRange, changeJellySeries, isJellyFailure, JELLY_UNCATEGORIZED_ID, jellyAddDays, jellyAssert, jellyDate, jellyDaysBetween, jellyErrors, jellyOccurs, occurrenceOf, pickOccurrence } from "./calendar.js";
import { JELLY_PLUGIN_ID, type JellyCategory, type JellyItem, type JellyNote, type JellyOccurrence, type JellyRestoreReceipt, type JellyRestoreRows, type JellySeries, type JellyUndoReceipt } from "./contract.js";
import { createJellyPresentationHandlers, jellyPresentationActions } from "./presentation.js";
import type { JellyRowKind, JellyRows, JellyStore, JellyStores } from "./store.js";
import { calendarTopics, excerpt, invalidateRows, JELLY_CATEGORY_SUBJECT_KIND, JELLY_ITEM_SUBJECT_KIND, JELLY_NOTE_SUBJECT_KIND, noteName, noteTopics, type JellyRefreshUi } from "./ui.js";

const text = { type: "string" } as const;
const pageRequest = { cursor: nullable(text), page_size: { type: "integer", minimum: 1 } } as const;
const pageFields = <T>(item: T) => ({ items: array(item), next_cursor: nullable(text) });
const id = { type: "string", minLength: 1, maxLength: 200 } as const;
const creationToken = { type: "string", minLength: 1, maxLength: 160, pattern: "\\S" } as const;
const boolean = { type: "boolean" } as const;
/** A row's revision: 1 when created, one more with every write. The uncategorized category is 0 until its colour is first changed. */
const revision = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER } as const;
const date = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } as const;
const minute = { ...nullable({ type: "integer", minimum: 0, maximum: 1439 }), description: "Minutes after midnight, 600 for 10:00." } as const;
const reminder = { ...nullable({ type: "integer", minimum: 0, maximum: 10_080 }), title: "Minutes ahead to remind", title_text: { key: "jelly.field.reminder" } } as const;
/** The rule as a field of an entry: what the person confirms names it as the form does. */
const repeats = { ...rule, title: "Repeats", title_text: { key: "jelly.field.repeat" } } as const;
const title = { type: "string", minLength: 1, pattern: "\\S" } as const;
const kind = { oneOf: [{ const: "task", title: "Task", title_text: { key: "jelly.kind.task" } }, { const: "event", title: "Event", title_text: { key: "jelly.kind.event" } }] } as const;
/** Null follows the clock of whichever computer shows it. */
const timeZone = nullable(text);
const scope = { enum: ["onlyThis", "thisAndFuture", "all"], description: "Use onlyThis for the occurrence on original_date, thisAndFuture for that occurrence and later ones, or all for the entire series." } as const;

const sharedScheduleFields = { kind, category_id: id, notes: text, start_date: date, end_date: date, start_time: minute, end_time: minute, reminder_minutes: reminder } as const;
const occurrenceFields = { title: text, ...sharedScheduleFields } as const;
const entryFields = { id, ...occurrenceFields, time_zone: timeZone, revision, created_at: text, updated_at: text } as const;
const categorySchema = object({ id, name: text, color: text, sort_index: revision, revision, other_name: nullable(text) });
/** Lines another writer put in that the person had not seen: the line they start on in the body (from 0), and what they are. */
const marks = array(object({ start: revision, text }));
const itemSchema = object({ ...entryFields, completed_at: nullable(text) });
const seriesSchema = object({ ...entryFields, rule,
  exceptions: { type: "object", additionalProperties: object({ deleted: { const: true }, patch: object(occurrenceFields, []) }, []) },
  completions: { type: "object", additionalProperties: text } });
// Only a calendar reference can carry @YYYY-MM-DD after a full-length stored ID.
const occurrenceId = { ...id, maxLength: id.maxLength + "@YYYY-MM-DD".length, pattern: `^[^@]{1,${id.maxLength}}(@\\d{4}-\\d{2}-\\d{2})?$` } as const;
const occurrenceSchema = object({ ...entryFields, id: occurrenceId, completed_at: nullable(text), series_id: nullable(id), original_date: nullable(date) });
const noteSchema = object({ id, title: text, body: text, day: nullable(date), revision, created_at: text, updated_at: text, other_title: nullable(text), body_marks: marks });
const noteSummary = object({ id, name: text, title: text, day: nullable(date), revision, updated_at: text, excerpt: text });
const rowGroups = { categories: array(categorySchema), items: array(itemSchema), series: array(seriesSchema), notes: array(noteSchema) };
const rowsSchema = object(rowGroups, []);
const digest = { type: "string", pattern: "^[0-9a-f]{64}$" } as const;
const restoreInput = object({ ...rowGroups, modified: array(object({ kind: { enum: ["item", "series"] }, id, digest })) }, []);
const undoReceipt = object({ ...rowGroups, after: array(object({ kind: { enum: ["category", "item", "series", "note"] }, id, digest: nullable(digest) })) }, ["after"]);

/** An entry's own id: `@` is left out, since an occurrence of a series is named `<series id>@<date>`. */
const entryId = { ...id, pattern: "^[^@]+$" } as const;
const occurrencePatch = { title, ...sharedScheduleFields } as const;
const entryInputFields = { id: entryId, ...occurrencePatch, time_zone: timeZone } as const;
const itemInput = object({ ...entryInputFields, completed: boolean }, ["title", "start_date"]);
const itemPatch = object({ ...occurrencePatch, time_zone: timeZone, completed: boolean }, []);
const seriesInput = object({ ...entryInputFields, rule: repeats }, ["title", "start_date", "rule"]);
const conversion = { request_id: id, id: entryId, patch: object(occurrencePatch, []) };
const resumeInput = object({ request_id: id, id: entryId, creation_token: creationToken, series: seriesSchema });
interface StopUndo { request_id: string; id: string; creation_token: string; series: JellySeries }
interface Stopped { id: string; before: string; after: string | null }
const seriesPatch = object({ ...occurrencePatch, rule: repeats, time_zone: timeZone, completed: boolean }, []);
export type JellySeriesPatch = InferActionInput<typeof seriesPatch>;
const entries = { type: "array", items: occurrenceId, minItems: 1, uniqueItems: true } as const;
const changeEntriesInput = object({ entries, change: { enum: ["complete", "reopen", "move"] }, start_date: date }, ["entries", "change"]);
const deleteEntriesInput = object({ entries, scope: { enum: ["onlyThis", "thisAndFuture"] } }, ["entries"]);
type ChangeEntriesInput = InferActionInput<typeof changeEntriesInput> | (InferActionInput<typeof deleteEntriesInput> & { change: "delete" });
const notesInput = object({ day: nullable(date), query: text, ...pageRequest }, []);
export type JellyNotesRequest = InferActionInput<typeof notesInput>;

/** Jelly's part in the system search: calendar entries (and repeating series) and notes. */
const searchKinds = [
  { kind: JELLY_ITEM_SUBJECT_KIND, title: "Calendar entry", title_text: { key: "jelly.intake.entry.title" }, surface: JELLY_PLUGIN_ID, watchable: true } as const,
  { kind: JELLY_NOTE_SUBJECT_KIND, title: "Note", title_text: { key: "jelly.note.artifact" }, surface: JELLY_PLUGIN_ID, glyph: "note", watchable: true } as const,
];
const itemReader = defineSubjectContextAction("jelly.item.subject.read", JELLY_ITEM_SUBJECT_KIND, "Jelly calendar entry", ["jelly:read"]);
const noteReader = defineSubjectContextAction("jelly.note.subject.read", JELLY_NOTE_SUBJECT_KIND, "Jelly note", ["jelly:read"]);
const searchEntries = defineSearchEntriesAction("jelly.search.entries", searchKinds, "Jelly calendar entries and notes", ["jelly:read"]);
export const jellySearchActions = {
  directoryList: defineDirectoryListAction("jelly.directory.list", ["jelly:read"]),
  entries: { ...searchEntries, action: { ...searchEntries.action, search_source: { kinds: searchKinds, refresh: { revalidate_on_visible: true } } } },
  item: { ...itemReader, action: { ...itemReader.action, execution: { cost: "none" as const } } },
  note: { ...noteReader, action: { ...noteReader.action, execution: { cost: "none" as const } } },
};

const itemText = (item: JellyItem | JellySeries) => [item.notes, item.start_date === item.end_date ? item.start_date : `${item.start_date} — ${item.end_date}`].filter(Boolean).join("\n");
// An untitled note is named by its whole first line, as written (decision 91); lists shorten it only in display.
export const jellyNoteTitle = (note: JellyNote) => note.title.trim() || note.body.trim().split("\n", 1)[0]!.trim() || (tryUiText("jelly.note.untitled") ?? "Note");
const openTarget = (rowId: string) => ({ surface: JELLY_PLUGIN_ID, id: rowId });

export function createJellySearchHandlers(withStore: <T>(run: (store: JellyStore) => T) => T): ActionHandlerBinding[] {
  const missing = (target: "item" | "note") =>
    jellyErrors.not_found(`Jelly ${target} not found`, { key: target === "item" ? "jelly.error.item-deleted" : "jelly.error.note-deleted" });
  return [
    bindDirectoryListHandler(jellySearchActions.directoryList, (_caller, input) => withStore(store => ({
      tools: { page: "notes", search: { key: "jelly.notes.search" },
        add: { label: { key: "jelly.intake.note.verb" }, target: "intake", id: "note" } },
      sections: [{ title_text: { key: "jelly.tab.notes" },
        rows: collectPagesSync(cursor => store.notesPage({ query: input.search, cursor })).map(note =>
          ({ id: note.id, title: noteName(note) || t.text("jelly.note.untitled"), kind: JELLY_NOTE_SUBJECT_KIND, view: "notes" })),
      }],
    }))),
    bindActionHandler(jellySearchActions.entries, (input, caller) => withStore(store => {
      const keys = store.searchKeys().map(row => {
        const subject = { kind: row.kind === "note" ? JELLY_NOTE_SUBJECT_KIND : JELLY_ITEM_SUBJECT_KIND, id: row.id };
        return { ...row, subject, key: subject.kind + "\u0000" + row.id };
      }).sort((a, b) => compareCodeUnits(a.key, b.key));
      // A series and a one-off share the same searchable kind (and the same open-by-id reader).
      if (keys.some((row, i) => row.key === keys[i - 1]?.key)) throw new ActionError("search.entry_duplicate", "Duplicate search entry identity", { text_key: "common.error.invalid" });
      const collection_revision = searchRevisionOf(keys.map(row => [row.key, row.revision, row.updated_at].join("\u0000")));
      const cursor = pageCursor(["text"], pageCaller(caller), ["search"]);
      const after = cursor.decode(input.cursor)?.[0];
      const start = after === undefined ? 0 : keys.findIndex(row => row.key > after);
      const page = start < 0 ? [] : keys.slice(start, start + input.limit);
      const entries = page.map(({ kind: rowKind, subject, id: rowId }): SearchEntry => {
        if (rowKind === "note") {
          const note = store.require(rowKind, rowId);
          return { subject, revision: String(note.revision), title: jellyNoteTitle(note), summary: "", updated_at: note.updated_at, content: "context", open: openTarget(rowId) };
        }
        const entry = store.require(rowKind, rowId);
        return { subject, revision: String(entry.revision), title: entry.title, summary: searchText(itemText(entry), 1000), updated_at: entry.updated_at, content: "summary", open: openTarget(rowId) };
      });
      return { entries, collection_revision, next_cursor: page.length && start + page.length < keys.length ? cursor.encode(page[page.length - 1]!.key) : null };
    })),
    bindActionHandler(jellySearchActions.item, (input, caller) => withStore(store => {
      const entry = store.get("item", input.subject_id) ?? store.get("series", input.subject_id);
      if (!entry) throw missing("item");
      return subjectContextPage({ subject: { kind: JELLY_ITEM_SUBJECT_KIND, id: entry.id }, revision: String(entry.revision), title: entry.title, content: itemText(entry), open: openTarget(entry.id) }, input, caller);
    })),
    bindActionHandler(jellySearchActions.note, (input, caller) => withStore(store => {
      const note = store.get("note", input.subject_id);
      if (!note) throw missing("note");
      return subjectContextPage({ subject: { kind: JELLY_NOTE_SUBJECT_KIND, id: note.id }, revision: String(note.revision), title: jellyNoteTitle(note), content: note.body, open: openTarget(note.id) }, input, caller);
    })),
  ];
}

/** The id of a note that came in by a delivery: named after the request. */
const RECEIVED_NOTE = /^note-[0-9a-f]{32}$/u;
/** Jelly as a place content can be handed to: it arrives as a note (灵光's 「转成 Jelly 笔记」, a workflow step). */
const station = defineWorkflowContentActions({ id: "jelly", title: "Jelly 随手记", title_text: { key: "jelly.content.caption" }, icon: "note", subject_kind: JELLY_NOTE_SUBJECT_KIND,
  read_permissions: ["jelly:read"], write_permissions: ["jelly:read", "jelly:write"] });
export const jellyContentActions = { ...station, receive: { ...station.receive, action: { ...station.receive.action, result_subject: { id: "subject.id" }, invalidates: [], undo: { capability_id: "jelly.content.discard", input: { id: "subject.id" } } } } };

export function createJellyContentHandlers(stores: JellyStores, ui: JellyRefreshUi): ActionHandlerBinding[] {
  return bindWorkflowContentHandlers(jellyContentActions, {
    list: (request, caller) => stores.read(store => {
      const caption = tryUiText("jelly.content.caption") ?? "Jelly 随手记";
      const size = pageSize(request.page_size, 100);
      const cursor = workflowListCursor(caller), after = cursor.decode(request.cursor);
      const rows = store.notes({ after: after ? { at: after[0], item_id: after[1] } : undefined, limit: size + 1 });
      const items = rows.slice(0, size).map(note => ({ item_id: note.id, title: jellyNoteTitle(note), caption, at: note.updated_at }));
      return { items, next_cursor: rows.length > size ? cursor.encode(items[items.length - 1]!.at, items[items.length - 1]!.item_id) : null };
    }),
    read: ({ item_id }) => stores.read(store => {
      const note = store.get("note", item_id);
      if (!note) throw jellyErrors.not_found("jelly.error.note-deleted", { key: "jelly.error.note-deleted" });
      return { title: jellyNoteTitle(note), body: note.body, source: "Jelly" };
    }),
    // One delivery is one note: a retried handoff finds the note it made the first time.
    receive: ({ title: noteTitle, body, url, source, request_id }) => stores.write(store => {
      const noteId = `note-${createHash("sha256").update(request_id).digest("hex").slice(0, 32)}`;
      const existing = store.get("note", noteId);
      if (existing) return { note: existing, created: false };
      const now = new Date().toISOString();
      // Only an address a person can open: the platform's own marks which object it came from, for a station that keeps one record per source.
      const sourceLine = safeExternalHref(url) ? (tryUiText("jelly.content.source-url", { value: url! }) ?? `Source: ${url}`) : "";
      const fromLine = source ? (tryUiText("jelly.content.from-source", { value: source }) ?? `From: ${source}`) : "";
      const bodyText = [body, sourceLine, fromLine].filter(part => part?.trim()).join("\n\n");
      const note = store.insert("note", { id: noteId, title: noteTitle, body: bodyText, day: null, revision: 1, created_at: now, updated_at: now, other_title: null, body_marks: [] });
      return { note, created: true };
    }).then(({ note, created }) => {
      const subject = { kind: JELLY_NOTE_SUBJECT_KIND, id: note.id };
      if (created) ui.invalidate({ topics: noteTopics, subjects: [subject] });
      return { subject, title: jellyNoteTitle(note) };
    }),
  });
}

export const JELLY_READ = ["jelly:read"];
/** A command returns what it changed, so write permission alone would disclose rows: every command needs read too. */
export const JELLY_WRITE = ["jelly:read", "jelly:write"];
type Extra = Partial<Pick<ActionMetadata, "result_subject" | "input_subject" | "removes_subject" | "undo" | "effect" | "invalidates" | "intake" | "audiences">>;
/** `define<Output>()("name", …)`: the input type comes from the schema. Curried because TypeScript cannot infer `S` while `Output` is written. */
const define = <O>() => <const S extends ActionSchema>(name: string, actionTitle: string, description: string, operation: ActionShape, subject: string, input: S, output: ActionSchema, extra: Extra = {}) =>
  createActionDefinition<InferActionInput<S>, O>(`jelly.${name}`, operation, { title: actionTitle, description, scope: "project", audiences: ["user", "workflow", "agent", "mcp"],
    permissions: operation === "query" ? JELLY_READ : JELLY_WRITE, subject_kinds: [subject], input_schema: input, output_schema: output, ...extra });
const restoreUndo = { capability_id: "jelly.restore", input: { rows: "restore" } } as const;
const revertUndo = { capability_id: "jelly.revert", input: { changes: "undo" } } as const;
const readRev = { read_revision: revision } as const;
const readSubject = { input_subject: { id: "id", expected_revision: "read_revision" } } as const;
// These commands return undo receipts. Workflows may edit entries
// but may not remove any (decisions 112 and 119). Undoing a creation has its own token.
const deletion = { audiences: ["user", "agent", "mcp"] } as const;

// The request still names the removed object. Its undo receipt is not a result to open.
const removed = { input_subject: { id: "id" }, removes_subject: true, result_subject: false } as const;
const changed = (key: "item" | "series" | "note" | "category") => ({ result_subject: { id: `${key}.id`, revision: `${key}.revision` } });
/** A modified row may be deleted and recreated at the same revision. Keep its precise after-image compact in the undo receipt. */
const rowDigest = (row: JellyRows[JellyRowKind]) => sha256CanonicalJson(row);
const undoGuard = (rowKind: "item" | "series", row: JellyItem | JellySeries) => ({ kind: rowKind, id: row.id, digest: rowDigest(row) });
const ROW_GROUPS = { category: "categories", item: "items", series: "series", note: "notes" } as const;
/** What a row says, apart from when and how often it was written: with a later change taken back, the one before it can be too. */
const contentDigest = (row: JellyRows[JellyRowKind]) => sha256CanonicalJson({ ...row, revision: 0, updated_at: "" });
interface Written { readonly kind: JellyRowKind; readonly before: JellyRows[JellyRowKind] | null; readonly after: JellyRows[JellyRowKind] | null }
const grouped = (rows: readonly { readonly kind: JellyRowKind; readonly row: JellyRows[JellyRowKind] | null }[]): JellyRestoreRows => {
  const groups: Partial<Record<(typeof ROW_GROUPS)[JellyRowKind], JellyRows[JellyRowKind][]>> = {};
  for (const { kind: rowKind, row } of rows) if (row) (groups[ROW_GROUPS[rowKind]] ??= []).push(row);
  return groups as JellyRestoreRows;
};
const undoOf = (...written: readonly Written[]): JellyUndoReceipt => ({ ...grouped(written.map(({ kind: rowKind, before }) => ({ kind: rowKind, row: before }))),
  after: written.map(({ kind: rowKind, before, after }) => ({ kind: rowKind, id: (before ?? after)!.id, digest: after && contentDigest(after) })) });

/** Words the person wrote or selected, kept as they are in today's notes; `jelly.fragment.offers` computes the whole input without a model. */
const JELLY_NOTE_INTAKE = { intake_id: "note", item_kind: JELLY_NOTE_SUBJECT_KIND, title: "随手记", title_text: { key: "jelly.intake.note.title" }, verb: "存为随手记", verb_text: { key: "jelly.intake.note.verb" }, material_field: "body",
  describe: "Keep words as they are in today's notes, beside the calendar. Use other destinations for a task to complete or an event with a time.",
  examples: ["Called the landlord, he will send someone on Monday.", "The blue sample looked better in daylight.", "Lunch with Sam, talked about the trip."], prepare: { capability_id: "jelly.fragment.offers" } } as const;
/** 「新建日程」 as a creation entry, so what it makes is known to be new. */
const JELLY_ENTRY_INTAKE = { intake_id: "entry", item_kind: JELLY_ITEM_SUBJECT_KIND, title: "日程", title_text: { key: "jelly.intake.entry.title" }, verb: "New", verb_text: { key: "common.intake.new" },
  describe: "Create a calendar entry", accepts: [], examples: [] } as const;

export const jellyActions = {
  // An occurrence is `series_id@original_date`. Changing "this and later ones" starts a new series, and moving the whole series moves its dates, so those get new ids.
  calendar: withResultItems(define<Page<JellyOccurrence> & { categories: JellyCategory[] }>()("calendar.list", "读取日历",
    "Page through one-off events and recurring occurrences from start to end, inclusive. Dates may be at most 400 days apart. The first page includes all categories. Occurrence IDs use series_id@original_date.", "query", JELLY_ITEM_SUBJECT_KIND,
    object({ start: date, end: date, ...pageRequest }, ["start", "end"]), object({ ...pageFields(occurrenceSchema), categories: array(categorySchema) })), { list: "items", id: "id", title: "title" }),
  item: define<{ item?: JellyItem; series?: JellySeries }>()("item.get", "读取一条日程",
    "Read an item or a recurring series with its rule by ID. An occurrence ID returns the series it belongs to.", "query", JELLY_ITEM_SUBJECT_KIND,
    object({ id: occurrenceId }), object({ item: itemSchema, series: seriesSchema }, [])),
  noteDays: define<Page<string>>()("note.days", "查看有随手记的日期",
    "Page through dates that have notes within the selected range.", "query", JELLY_NOTE_SUBJECT_KIND,
    object({ start: date, end: date, ...pageRequest }, ["start", "end"]), object(pageFields(date))),
  notes: withResultItems(define<Page<Pick<JellyNote, "id" | "title" | "day" | "revision" | "updated_at"> & { name: string; excerpt: string }>>()("note.list", "列出随手记",
    "List note previews by most recent edit. Filter by day, use day=null for undated notes or query for text. Read full notes with jelly.note.get.", "query", JELLY_NOTE_SUBJECT_KIND,
    notesInput, object(pageFields(noteSummary))), { list: "items", id: "id", title: "name" }),
  note: define<{ note: JellyNote }>()("note.get", "读取一篇随手记", "Read a note's complete plain text or Markdown and its revision by ID.", "query", JELLY_NOTE_SUBJECT_KIND,
    object({ id }), object({ note: noteSchema })),
  // A new entry can be taken back while unchanged using the one-time creation_token this call issues (Decision 88 / Ruling 28 D1, C-08).
  createItem: define<{ item: JellyItem; creation_token: string }>()("item.create", "新建日程", "Create a one-off event or task. Omit both times for an all-day item. A start_time alone makes it an hour long. The time zone defaults to the device's. Keep the single-use creation_token to undo creation while the item is unchanged.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ item: itemInput }), object({ item: itemSchema, creation_token: creationToken }),
    { ...changed("item"), intake: JELLY_ENTRY_INTAKE, invalidates: calendarTopics, undo: { capability_id: "jelly.item.discard", input: { id: "item.id", creation_token: "creation_token" } } }),
  discardItem: define<{ ok: true }>()("item.discard", "撤销新建日程", "Undo creation of an unchanged one-off item using its ID and the single-use creation_token from jelly.item.create. Changed items and requests with invalid or spent tokens are refused.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ id, creation_token: creationToken }), object({ ok: { const: true } }), { ...removed, invalidates: calendarTopics }),
  updateItem: define<{ item: JellyItem; undo: JellyUndoReceipt }>()("item.update", "修改日程", "Patch the current one-off item or mark it completed. Changing only start_date moves the entire date range. Give start_time and end_time together.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ id, patch: itemPatch }), object({ item: itemSchema, undo: undoReceipt }), { ...changed("item"), undo: revertUndo, invalidates: calendarTopics }),
  deleteItem: define<{ restore: JellyRestoreRows }>()("item.delete", "删除日程", "Delete one nonrecurring item. Keep the restore receipt for jelly.restore.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ id }), object({ restore: rowsSchema }), { ...removed, ...deletion, undo: restoreUndo, invalidates: calendarTopics }),
  repeatItem: define<{ series: JellySeries }>()("item.repeat", "设为重复日程", "Make a one-off entry repeat. Apply only the edited fields and reuse request_id on retry.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ ...conversion, rule: repeats, time_zone: timeZone }, ["request_id", "id", "patch", "rule"]), object({ series: seriesSchema }),
    { ...changed("series"), audiences: ["user"], invalidates: calendarTopics }),
  stopSeries: define<{ item: JellyItem; undo?: StopUndo }>()("series.stop", "停止重复", "Keep this occurrence as a single entry and end the series before it. Reuse request_id on retry.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ ...conversion, original_date: date }), object({ item: itemSchema, undo: resumeInput }, ["item"]),
    { result_subject: false, audiences: ["user"], invalidates: calendarTopics }),
  resumeSeries: define<{ series: JellySeries }>()("series.resume", "撤销停止重复", "Undo a stop using its original receipt only if both entries remain unchanged.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    resumeInput, object({ series: seriesSchema }), { result_subject: false, audiences: ["user"], invalidates: calendarTopics }),
  createSeries: define<{ series: JellySeries; undo: JellyUndoReceipt }>()("series.create", "新建重复日程", "Create a series that repeats by day, week, month, quarter or year from start_date on. Omit time_zone to follow the clock of the computer that shows it. The start and end dates give the length of each occurrence. A start_time alone makes it an hour long.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ series: seriesInput }), object({ series: seriesSchema, undo: undoReceipt }), { ...changed("series"), undo: revertUndo, invalidates: calendarTopics }),
  updateSeries: define<{ series: JellySeries; ended: JellySeries | null; undo: JellyUndoReceipt }>()("series.update", "修改重复日程",
    "Use original_date and scope to change one occurrence, this and following occurrences, or the whole series. A new rule or time zone applies to following occurrences or all, never to one. Give start_time and end_time together. When split, series is the new series and ended is the original through the preceding day. Mark completion only with onlyThis.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ id, original_date: date, scope, patch: seriesPatch }), object({ series: seriesSchema, ended: nullable(seriesSchema), undo: undoReceipt }), { ...changed("series"), undo: revertUndo, invalidates: [] }),
  deleteSeries: define<{ series: JellySeries | null; restore: JellyRestoreReceipt }>()("series.delete", "删除重复日程",
    "Delete one occurrence, this and following occurrences, or the entire series. Returns the remaining series or null if none remains. Keep the restore receipt for jelly.restore.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ id, original_date: date, scope }), object({ series: nullable(seriesSchema), restore: restoreInput }), { ...changed("series"), ...deletion, undo: restoreUndo, invalidates: calendarTopics }),
  changeEntries: define<{ changed: number; restore: JellyRestoreReceipt }>()("entries.change", "批量处理日程",
    "Complete, reopen or move several entries together, all or none. Name a one-off item by its ID and a recurring occurrence as series_id@original_date. move puts each entry on start_date and keeps its times and length. Keep the restore receipt for jelly.restore.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    changeEntriesInput,
    object({ changed: { type: "integer", minimum: 0 }, restore: restoreInput }), { effect: "local_write", result_subject: false, undo: restoreUndo, invalidates: calendarTopics }),
  deleteEntries: define<{ changed: number; restore: JellyRestoreReceipt }>()("entries.delete", "批量删除日程",
    "Delete selected entries together, all or none. Use an ID for a one-off entry or series_id@original_date for a recurring occurrence. For each series, delete only the selected occurrences (onlyThis, the default) or every occurrence from the first selected date onward (thisAndFuture). Keep the restore receipt for jelly.restore.",
    "local_write", JELLY_ITEM_SUBJECT_KIND, deleteEntriesInput, object({ changed: { type: "integer", minimum: 0 }, restore: restoreInput }),
    { ...deletion, result_subject: false, undo: restoreUndo, invalidates: calendarTopics }),
  saveCategory: define<{ category: JellyCategory; undo: JellyUndoReceipt }>()("category.save", "新建或修改分类",
    "Create a named category if the ID is missing or new. To update name, color (#RRGGBB) or order, supply read_revision and read_name from the read. Conflicting renames keep the submitted name and preserve the other in other_name until the next rename. Without read_revision, supplied fields replace existing values without merging. With it, a deleted category returns jelly.not_found. Only change the color of Uncategorized.", "local_write", JELLY_CATEGORY_SUBJECT_KIND,
    object({ id, name: title, color: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" }, sort_index: revision, ...readRev, read_name: text }, []), object({ category: categorySchema, undo: undoReceipt }), { ...changed("category"), ...readSubject, undo: revertUndo, invalidates: calendarTopics }),
  deleteCategory: define<{ restore: JellyRestoreReceipt }>()("category.delete", "删除分类",
    "Delete the category and move its events to Uncategorized. Keep the restore receipt for jelly.restore.", "local_write", JELLY_CATEGORY_SUBJECT_KIND,
    object({ id }), object({ restore: restoreInput }), { ...removed, ...deletion, undo: restoreUndo, invalidates: [] }),
  saveNote: define<{ note: JellyNote; undo: JellyUndoReceipt }>()("note.save", "保存随手记",
    "Create or edit plain text or Markdown, optionally attached to a day. For edits, pass read_revision, read_title and read_body as read. Concurrent edits merge by line. Conflicting lines follow the submitted lines and are marked in body_marks. A conflicting title is kept in other_title until the next title edit. Without read_body, deleted lines can reappear. Without read_revision, submitted text replaces existing text without merging. A missing ID creates a note unless read_revision was supplied, in which case a deleted note returns jelly.not_found.", "local_write", JELLY_NOTE_SUBJECT_KIND,
    object({ id, title: text, body: text, day: nullable(date), ...readRev, read_title: text, read_body: text }, []), object({ note: noteSchema, undo: undoReceipt }), { ...changed("note"), ...readSubject, undo: revertUndo, invalidates: noteTopics }),
  // 「记一句」 and a selected passage: a note of its own on today's page, taken back while it is as it was made.
  createNote: define<{ note: JellyNote; creation_token: string }>()("note.create", "新建随手记", "Save words the person wrote or selected as a new note on a day, exactly as given. Keep the single-use creation_token to undo it while the note is unchanged.", "local_write", JELLY_NOTE_SUBJECT_KIND,
    object({ body: title, day: date }), object({ note: noteSchema, creation_token: creationToken }),
    { ...changed("note"), audiences: ["user"], invalidates: noteTopics, intake: JELLY_NOTE_INTAKE, undo: { capability_id: "jelly.note.discard", input: { id: "note.id", creation_token: "creation_token" } } }),
  discardNote: define<{ ok: true }>()("note.discard", "撤销新建随手记", "Undo creation of an unchanged note using its ID and the single-use creation_token from jelly.note.create. Changed notes and requests with invalid or spent tokens are refused.", "local_write", JELLY_NOTE_SUBJECT_KIND,
    object({ id, creation_token: creationToken }), object({ ok: { const: true } }), { ...removed, audiences: ["user"], invalidates: noteTopics }),
  fragmentOffers: defineFragmentOffersAction("jelly.fragment.offers", [FRAGMENT_ANY_OBJECT], "将选中文字用作随手记正文", JELLY_READ, []),
  deleteNote: define<{ restore: JellyRestoreRows }>()("note.delete", "删除随手记", "Delete a note and keep its restore receipt for jelly.restore.", "local_write", JELLY_NOTE_SUBJECT_KIND,
    object({ id }), object({ restore: rowsSchema }), { ...removed, ...deletion, undo: restoreUndo, invalidates: noteTopics }),
  restore: define<{ rows: Required<JellyRestoreRows>; skipped: string[] }>()("restore", "撤销删除或批量修改",
    "Pass the restore receipt from a deletion or batch change unchanged. Restore only rows still absent or unchanged since that operation. Later changes are preserved and their IDs returned in skipped. Uncategorized remains untouched.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ rows: restoreInput }), object({ rows: rowsSchema, skipped: array(id) }), { effect: "local_write", result_subject: false, invalidates: [] }),
  revert: define<{ rows: JellyRestoreRows }>()("revert", "撤销改动",
    "Take back one creation or edit, given its undo receipt unchanged: all of it, or nothing when any of it changed since.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ changes: undoReceipt }), object({ rows: rowsSchema }), { result_subject: false, invalidates: [] }),
  // A handed-in note answers with its id alone (the content protocol), so only one that is still as it came in is taken back.
  discardReceived: onlyTakesBack(define<{ ok: true }>()("content.discard", "撤销接收的随手记", "Take back a note that jelly.content.receive made, while it is as it came in.", "local_write", JELLY_NOTE_SUBJECT_KIND,
    object({ id }), object({ ok: { const: true } }), { invalidates: noteTopics })),
};
export const JELLY_ACTIONS: readonly ActionDefinition[] = [...Object.values(jellyActions), ...Object.values(jellySearchActions), ...Object.values(jellyContentActions), ...Object.values(jellyPresentationActions)];
export const JELLY_ACTION_PERMISSIONS = [...new Set(JELLY_ACTIONS.flatMap(definition => definition.action.permissions))];

const homeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const newNote = (now: string, noteId: string = randomUUID()): JellyNote => ({ id: noteId, title: "", body: "", day: null, revision: 1, created_at: now, updated_at: now, other_title: null, body_marks: [] });

/** The complete `jelly.note.create` input for a passage; pure. The words stay as they were written (decision 91). */
export function prepareJellyFragmentOffers(input: FragmentOffersInput, now = new Date()): FragmentActionOffer[] {
  const body = input.fragment.targets.map(target => target.text).join("\n").trim();
  if (!body) return [];
  return [{ offer_id: "note", title: t.text("jelly.intake.note.verb"), action: { capability_id: "jelly.note.create" }, input: { body, day: localDate(now) },
    summary: t.text("jelly.offer.note-summary", { text: body }), editable: ["body"] }];
}
/** Moving only the start of an entry moves its end with it. */
const shiftEnd = (before: { start_date: string; end_date: string }, patch: { start_date?: string; end_date?: string }) =>
  patch.start_date === undefined || patch.end_date !== undefined ? {} : { end_date: jellyAddDays(before.end_date, jellyDaysBetween(before.start_date, patch.start_date)) };
/** How long an entry is that says only when it begins, as in the page's own form. */
const HOUR = 60;
/** An hour from 23:30 ends the next day, unless the last day is given too. */
const entryEnd = ({ start_date, end_date, start_time, end_time }: { start_date: string; end_date?: string; start_time?: number | null; end_time?: number | null }) => {
  const end = end_time ?? (start_time == null ? null : start_time + HOUR);
  if (end === null || end < 1440) return { end_date: end_date ?? start_date, end_time: end };
  return end_date === undefined ? { end_date: jellyAddDays(start_date, 1), end_time: end - 1440 } : { end_date, end_time: 1439 };
};
const newEntryBase = (input: { id?: string; title: string; kind?: "task" | "event"; category_id?: string; notes?: string; start_date: string; end_date?: string; start_time?: number | null; end_time?: number | null; reminder_minutes?: number | null; time_zone?: string | null }, now: string) => ({
  id: input.id ?? randomUUID(), title: input.title.trim(), kind: input.kind ?? "task", category_id: input.category_id ?? JELLY_UNCATEGORIZED_ID, notes: input.notes ?? "",
  start_date: input.start_date, start_time: input.start_time ?? null, ...entryEnd(input), reminder_minutes: input.reminder_minutes ?? null,
  time_zone: input.time_zone === undefined ? homeZone() : input.time_zone, revision: 1, created_at: now, updated_at: now,
});
const nameTaken = (store: JellyStore, id: string | undefined, name: string): boolean =>
  store.categories().some(category => category.id !== id && category.name.trim().toLocaleLowerCase() === name.trim().toLocaleLowerCase());
type WriteRunner = <T>(run: (store: JellyStore, now: string) => T) => Promise<T>;

const seriesCategories = (row: JellySeries): string[] => [
  row.category_id,
  ...Object.values(row.exceptions).flatMap(exception => exception.patch?.category_id ? [exception.patch.category_id] : []),
];

function applySeriesChange(store: JellyStore, input: { id: string; original_date: string; scope: "onlyThis" | "thisAndFuture" | "all" }, patch: JellySeriesPatch | null, now: string) {
  const before = store.require("series", input.id);
  const change = changeJellySeries(before, input.original_date, input.scope, patch, now, randomUUID());
  if (change.series) store.replace("series", change.series, before.revision); else store.delete("series", before.id, before.revision);
  return { before, change };
}

/** Several entries in one transaction: each row is written once, so one undo receipt puts every one of them back. */
function changeEntries(store: JellyStore, input: ChangeEntriesInput, now: string): { changed: number; restore: JellyRestoreReceipt } {
  const { change } = input, day = input.change === "move" ? input.start_date : undefined;
  jellyAssert(change !== "move" || day !== undefined, "jelly.error.move-day-missing");
  const items: JellyItem[] = [], series: JellySeries[] = [], modified: NonNullable<JellyRestoreReceipt["modified"]> = [];
  const occurrences = new Map<string, string[]>();
  let changed = 0;
  for (const entry of input.entries) {
    const at = entry.indexOf("@");
    if (at !== -1) {
      const seriesId = entry.slice(0, at), date = jellyDate(entry.slice(at + 1));
      const days = occurrences.get(seriesId);
      if (days) days.push(date); else occurrences.set(seriesId, [date]);
      continue;
    }
    const before = store.require("item", entry);
    if (change === "delete") store.delete("item", before.id, before.revision);
    else {
      const next = change === "move" ? { ...before, start_date: day!, end_date: jellyAddDays(before.end_date, jellyDaysBetween(before.start_date, day!)) }
        : { ...before, completed_at: change === "complete" ? before.completed_at ?? now : null };
      if (next.completed_at === before.completed_at && next.start_date === before.start_date) continue;
      modified.push(undoGuard("item", store.replace("item", { ...next, revision: before.revision + 1, updated_at: now }, before.revision)));
    }
    items.push(before);
    changed += 1;
  }
  for (const [seriesId, dates] of occurrences) {
    const before = store.require("series", seriesId);
    // A no-op or an earlier deletion must not mask a stale selection in this all-or-none command.
    for (const date of dates) jellyAssert(jellyOccurs(before, date), "jelly.error.occurrence-missing");
    let next: JellySeries | null = before, skipped = 0;
    // Deleting from the earliest on takes the later ones picked with it.
    const from = change === "delete" && input.scope === "thisAndFuture" ? dates.sort().slice(0, 1) : dates;
    const patch: JellySeriesPatch | null = change === "delete" ? null : change === "move" ? { start_date: day! } : { completed: change === "complete" };
    for (const date of from) {
      if (change !== "delete" && change !== "move" && (next!.completions[date] !== undefined) === (change === "complete")) { skipped += 1; continue; }
      next = changeJellySeries(next!, date, from === dates ? "onlyThis" : "thisAndFuture", patch, now, randomUUID()).series;
    }
    if (next === before) continue;
    if (next) modified.push(undoGuard("series", store.replace("series", { ...next, revision: before.revision + 1 }, before.revision)));
    else store.delete("series", before.id, before.revision);
    series.push(before);
    changed += dates.length - skipped;
  }
  return { changed, restore: { items, series, modified } };
}

function createReadHandlers(stores: JellyStores): ActionHandlerBinding[] {
  return [
    bindActionHandler(jellyActions.calendar, input => stores.read(store => ({
      ...store.calendarPage(input.start, input.end, input), categories: input.cursor == null ? store.categories() : [],
    }))),
    bindActionHandler(jellyActions.item, input => stores.read(store => {
      const [targetId, day] = input.id.split("@") as [string, string?];
      if (day) jellyDate(day);
      const entry = day ? undefined : store.get("item", targetId); if (entry) return { item: entry };
      const series = store.get("series", targetId); if (series) return { series };
      throw jellyErrors.not_found("jelly.error.item-missing", { key: "jelly.error.item-missing" });
    })),
    bindActionHandler(jellyActions.noteDays, input => {
      assertJellyDateRange(input.start, input.end);
      return stores.read(store => store.noteDays(input.start, input.end, input));
    }),
    bindActionHandler(jellyActions.notes, input => stores.read(store => {
      const page = store.notesPage(input);
      return { next_cursor: page.next_cursor, items: page.items.map(note => ({
        id: note.id, name: noteName(note), title: note.title, day: note.day, revision: note.revision, updated_at: note.updated_at, excerpt: excerpt(note.body),
      })) };
    })),
    bindActionHandler(jellyActions.note, input => stores.read(store => ({ note: store.require("note", input.id) }))),
  ];
}

function createCalendarWriteHandlers(ui: JellyRefreshUi, write: WriteRunner): ActionHandlerBinding[] {
  return [
    bindActionHandler(jellyActions.createItem, ({ item: input }) => write((store, now) => {
      const created = store.insert("item", { ...newEntryBase(input, now), completed_at: input.completed ? now : null });
      return { item: created, creation_token: store.keepCreation("item.create", created) };
    })),
    bindActionHandler(jellyActions.updateItem, (input) => write((store, now) => {
      const before = store.require("item", input.id);
      const { completed, time_zone = before.time_zone } = input.patch, fields = pickOccurrence(input.patch);
      const updated: JellyItem = { ...before, ...fields, ...shiftEnd(before, fields), title: fields.title ?? before.title.trim(), time_zone,
        completed_at: completed === undefined ? before.completed_at : completed ? before.completed_at ?? now : null, revision: before.revision + 1, updated_at: now };
      const item = store.replace("item", updated, before.revision);
      return { item, undo: undoOf({ kind: "item", before, after: item }) };
    })),
    bindActionHandler(jellyActions.discardItem, (input) => write(store => {
      store.discardCreated("item.create", input.id, input.creation_token);
      return { ok: true as const };
    })),
    bindActionHandler(jellyActions.createNote, ({ body, day }) => write((store, now) => {
      const note = store.insert("note", { ...newNote(now), body, day });
      return { note, creation_token: store.keepCreation("note.create", note) };
    })),
    bindActionHandler(jellyActions.discardNote, (input) => write(store => {
      store.discardCreated("note.create", input.id, input.creation_token);
      return { ok: true as const };
    })),
    bindActionHandler(jellyActions.fragmentOffers, input => ({ offers: prepareJellyFragmentOffers(input) })),
    bindActionHandler(jellyActions.deleteItem, (input) => write(store => {
      const before = store.require("item", input.id);
      store.delete("item", before.id, before.revision);
      return { restore: { items: [before] } };
    })),
    bindActionHandler(jellyActions.repeatItem, ({ request_id, ...input }) => write((store, now) => ({
      series: madeOnce(store.requests, { operation: "item.repeat", key: request_id, input }, () => {
        const { completed_at, ...before } = store.require("item", input.id);
        const fields = pickOccurrence(input.patch);
        const series: JellySeries = { ...before, ...fields, ...shiftEnd(before, fields), rule: input.rule,
          time_zone: input.time_zone === undefined ? before.time_zone : input.time_zone,
          revision: before.revision + 1, updated_at: now, exceptions: {}, completions: {} };
        store.validate("series", series, [before.category_id]);
        if (completed_at) {
          const [first] = nextRecurrenceDates(series.rule, series.start_date, series.start_date, 1);
          if (first) series.completions[first.date] = completed_at;
        }
        store.delete("item", before.id, before.revision);
        return store.insert("series", series, [before.category_id]);
      }, id => store.require("series", id)),
    }))),
    bindActionHandler(jellyActions.stopSeries, ({ request_id, ...input }) => write((store, now) => {
      let undo: StopUndo | undefined;
      const { value } = store.requests.once<Stopped>({ operation: "series.stop", key: request_id, input }, () => {
        const { before, change } = applySeriesChange(store, { ...input, scope: "thisAndFuture" }, null, now);
        const { series_id: _series, original_date: _date, ...current } = occurrenceOf(before, input.original_date);
        const fields = pickOccurrence(input.patch);
        const item = store.insert("item", { ...current, ...fields, ...shiftEnd(current, fields),
          id: randomUUID(), revision: 1, created_at: now, updated_at: now }, [current.category_id]);
        undo = { request_id, id: item.id, creation_token: store.keepCreation("series.stop", item), series: before };
        return { id: item.id, before: rowDigest(before), after: change.series ? rowDigest(change.series) : null };
      });
      return { item: store.require("item", value.id), ...(undo ? { undo } : {}) };
    })),
    bindActionHandler(jellyActions.resumeSeries, ({ request_id, id, series, creation_token }) => write(store => {
      const stop = store.requests.done<Stopped>("series.stop", request_id)?.value;
      jellyAssert(stop && stop.id === id && stop.before === rowDigest(series), "jelly.error.undo-token-invalid");
      const remaining = store.get("series", series.id);
      jellyAssert((remaining ? rowDigest(remaining) : null) === stop.after, "jelly.error.entry-changed-elsewhere", jellyErrors.conflict);
      // Both writes and the single-use token share this transaction, including any refusal on restore.
      store.discardCreated("series.stop", id, creation_token);
      const restored = { ...series, revision: (remaining ?? series).revision + 1 };
      return { series: remaining ? store.replace("series", restored, remaining.revision) : store.insert("series", restored, seriesCategories(series)) };
    })),
    bindActionHandler(jellyActions.createSeries, ({ series: input }) => write((store, now) => {
      const series = store.insert("series", { ...newEntryBase({ ...input, time_zone: input.time_zone ?? null }, now), rule: input.rule, exceptions: {}, completions: {} });
      return { series, undo: undoOf({ kind: "series", before: null, after: series }) };
    })),
    bindActionHandler(jellyActions.updateSeries, (input, caller) => write((store, now) => {
      const { before, change } = applySeriesChange(store, input, input.patch, now);
      if (change.created) store.insert("series", change.created, seriesCategories(before));
      const next = change.created ?? change.series;
      jellyAssert(next, "jelly.error.series-gone");
      return { series: next, ended: change.created ? change.series : null,
        undo: undoOf({ kind: "series", before, after: change.series }, ...(change.created ? [{ kind: "series" as const, before: null, after: change.created }] : [])) };
    }).then(result => {
      if (caller.signal?.aborted) return result;
      const subjects = [{ kind: JELLY_ITEM_SUBJECT_KIND, id: input.id }];
      if (result.series.id !== input.id) subjects.push({ kind: JELLY_ITEM_SUBJECT_KIND, id: result.series.id });
      // Splitting at the first remaining occurrence drops the old ID. The store already
      // reported that removal and the new ID, so a page refresh must not announce both as changed.
      const replaced = result.series.id !== input.id && !result.ended;
      ui.invalidate({ topics: calendarTopics, subjects, ...(replaced ? { objects: "same" } : {}) });
      return result;
    })),
    bindActionHandler(jellyActions.changeEntries, (input) => write((store, now) => changeEntries(store, input, now))),
    bindActionHandler(jellyActions.deleteEntries, (input) => write((store, now) => changeEntries(store, { ...input, change: "delete" }, now))),
    bindActionHandler(jellyActions.deleteSeries, (input) => write((store, now) => {
      const { before, change } = applySeriesChange(store, input, null, now);
      return { series: change.series, restore: { series: [before], ...(change.series ? { modified: [undoGuard("series", change.series)] } : {}) } };
    })),
  ];
}

function createCategoryNoteHandlers(ui: JellyRefreshUi, write: WriteRunner): ActionHandlerBinding[] {
  return [
    bindActionHandler(jellyActions.saveCategory, (input) => write(store => {
      const categories = store.categories(), before = input.id ? categories.find(category => category.id === input.id) : undefined;
      const name = input.name?.trim();
      jellyAssert(!name || !nameTaken(store, input.id, name), "jelly.error.category-name-taken");
      if (!before) {
        jellyAssert(name, "jelly.error.category-name-required"); jellyAssert(!input.read_revision, "jelly.error.category-missing", jellyErrors.not_found);
        const category = store.insert("category", { id: input.id ?? randomUUID(), name, color: input.color ?? CATEGORY_COLORS.green, sort_index: input.sort_index ?? categories.length, revision: 1, other_name: null });
        return { category, undo: undoOf({ kind: "category", before: null, after: category }) };
      }
      jellyAssert(before.id !== JELLY_UNCATEGORIZED_ID || name === undefined, "jelly.error.uncategorized-rename");
      const stale = input.read_revision !== undefined && input.read_revision !== before.revision;
      const named = name === undefined ? { text: before.name, other: before.other_name }
        : stale ? mergeLine({ base: input.read_name?.trim(), mine: name, theirs: before.name }) : { text: name, other: null };
      const category = store.replace("category", { ...before, name: named.text, other_name: named.other, color: input.color ?? before.color, sort_index: input.sort_index ?? before.sort_index, revision: before.revision + 1 }, before.revision);
      return { category, undo: undoOf({ kind: "category", before, after: category }) };
    })),
    bindActionHandler(jellyActions.deleteCategory, (input, caller) => write((store, now) => {
      jellyAssert(input.id !== JELLY_UNCATEGORIZED_ID, "jelly.error.uncategorized-delete");
      const before = store.require("category", input.id);
      const items = store.itemsInCategory(before.id);
      const series = store.seriesInCategory(before.id).filter(value =>
        value.category_id === before.id || Object.values(value.exceptions).some(exception => exception.patch?.category_id === before.id));
      const movedItems = items.map(entry => store.replace("item", { ...entry, category_id: JELLY_UNCATEGORIZED_ID, revision: entry.revision + 1, updated_at: now }, entry.revision));
      const movedSeries = series.map(value => store.replace("series", { ...value,
        category_id: value.category_id === before.id ? JELLY_UNCATEGORIZED_ID : value.category_id, revision: value.revision + 1, updated_at: now,
        exceptions: Object.fromEntries(Object.entries(value.exceptions).map(([day, exception]) => [day, exception.patch?.category_id === before.id ? { patch: { ...exception.patch, category_id: JELLY_UNCATEGORIZED_ID } } : exception])) }, value.revision));
      const modified = [...movedItems.map(row => undoGuard("item", row)), ...movedSeries.map(row => undoGuard("series", row))];
      store.delete("category", before.id, before.revision);
      return { restore: { categories: [before], items, series, modified } };
    }).then(result => {
      if (!caller.signal?.aborted) invalidateRows(ui, result.restore, "category-deleted");
      return result;
    })),
    bindActionHandler(jellyActions.saveNote, (input) => write((store, now) => {
      const before = input.id ? store.get("note", input.id) : null;
      if (!before) {
        jellyAssert(!input.read_revision, "jelly.error.note-gone-elsewhere", jellyErrors.not_found);
        const note = store.insert("note", { ...newNote(now, input.id), title: input.title ?? "", body: input.body ?? "", day: input.day ?? null });
        return { note, undo: undoOf({ kind: "note", before: null, after: note }) };
      }
      // A save on an older read merges what another writer changed since (roadmap item 75); `replace` only meets a changed row on concurrent processes (C-12).
      const stale = input.read_revision !== undefined && input.read_revision !== before.revision;
      const mergedTitle = input.title === undefined ? { text: before.title, other: before.other_title }
        : stale ? mergeLine({ base: input.read_title, mine: input.title, theirs: before.title }) : { text: input.title, other: null };
      const body = input.body === undefined ? { text: before.body, marks: [] }
        : stale ? mergeLines({ base: input.read_body, mine: input.body, theirs: before.body }) : { text: input.body, marks: [] };
      const note = store.replace("note", { ...before, title: mergedTitle.text, other_title: mergedTitle.other, body: body.text, body_marks: liveMarks(body.text, [...before.body_marks, ...body.marks]),
        day: input.day !== undefined ? input.day : before.day, revision: before.revision + 1, updated_at: now }, before.revision);
      return { note, undo: undoOf({ kind: "note", before, after: note }) };
    })),
    bindActionHandler(jellyActions.deleteNote, (input) => write(store => {
      const before = store.require("note", input.id);
      store.delete("note", before.id, before.revision);
      return { restore: { notes: [before] } };
    })),
    bindActionHandler(jellyActions.restore, ({ rows }, caller) => write(store => {
      // Each row goes back only if it is gone or still exactly as the removing command left it (one revision on); any other row stays as it is now and is named in `skipped`.
      const skipped: string[] = [];
      const missingCategories = new Set(rows.categories?.map(row => row.id));
      const guards = new Map(rows.modified?.map(guard => [guard.kind + "/" + guard.id, guard.digest]));
      const put = <K extends JellyRowKind>(rowKind: K, row: JellyRows[K], updated = false): JellyRows[K][] => {
        if (rowKind === "category" && (row.id === JELLY_UNCATEGORIZED_ID || ("name" in row && nameTaken(store, row.id, row.name)))) {
          skipped.push(row.id);
          return [];
        }
        // A recreated category can reuse an ID. It must not inherit the old category's entries.
        if (updated && "category_id" in row && (missingCategories.has(row.category_id) || ("exceptions" in row && Object.values(row.exceptions).some(
          change => change.patch?.category_id !== undefined && missingCategories.has(change.patch.category_id))))) {
          skipped.push(row.id);
          return [];
        }
        const nowRow = store.get(rowKind, row.id), guard = guards.get(rowKind + "/" + row.id);
        try {
          if (!guard && !updated && !nowRow) return [store.insert(rowKind, { ...row, revision: row.revision + 1 })];
          if (!guard || !nowRow || nowRow.revision !== row.revision + 1 || rowDigest(nowRow) !== guard) {
            skipped.push(row.id);
            return [];
          }
          return [store.replace(rowKind, { ...row, revision: nowRow.revision + 1 }, nowRow.revision)];
        } catch (error) {
          if (!isJellyFailure(error) || error.code === "jelly.corrupt") throw error;
          skipped.push(row.id);
          return [];
        }
      };
      const categories = (rows.categories ?? []).flatMap(row => put("category", row));
      for (const row of categories) missingCategories.delete(row.id);
      const reclassified = Boolean(rows.categories?.length);
      return { rows: { categories, items: (rows.items ?? []).flatMap(row => put("item", row, reclassified)),
        series: (rows.series ?? []).flatMap(row => put("series", row, reclassified)),
        notes: (rows.notes ?? []).flatMap(row => put("note", row)) }, skipped };
    }).then(result => {
      if (!caller.signal?.aborted) invalidateRows(ui, result.rows);
      return result;
    })),
    bindActionHandler(jellyActions.revert, ({ changes }, caller) => write(store => {
      // All of it is looked at before any of it is put back.
      const written = changes.after.map(({ kind: rowKind, id: rowId, digest: left }) => {
        const now = store.get(rowKind, rowId);
        jellyAssert((now && contentDigest(now)) === left, "jelly.error.entry-changed-elsewhere", jellyErrors.conflict);
        return { kind: rowKind, id: rowId, now, before: changes[ROW_GROUPS[rowKind]]?.find(row => row.id === rowId) ?? null };
      });
      for (const { kind: rowKind, id: rowId, now, before } of written) {
        if (before && now) {
          jellyAssert(rowKind !== "category" || !("name" in before) || !nameTaken(store, rowId, before.name), "jelly.error.category-name-taken", jellyErrors.conflict);
          store.replace(rowKind, { ...before, revision: now.revision + 1 }, now.revision);
        } else if (before) store.insert(rowKind, { ...before, revision: before.revision + 1 }, "rule" in before ? seriesCategories(before) : undefined);
        else if (now) {
          // Entries filed under a new category since would be left without one.
          jellyAssert(rowKind !== "category" || !store.itemsInCategory(rowId).length && !store.seriesInCategory(rowId).length, "jelly.error.entry-changed-elsewhere", jellyErrors.conflict);
          store.delete(rowKind, rowId, now.revision);
        }
      }
      return { rows: grouped(written.map(({ kind: rowKind, now, before }) => ({ kind: rowKind, row: before ?? now }))) };
    }).then(result => {
      if (!caller.signal?.aborted) invalidateRows(ui, result.rows);
      return result;
    })),
    bindActionHandler(jellyActions.discardReceived, input => write(store => {
      const note = store.require("note", input.id);
      jellyAssert(note.revision === 1 && RECEIVED_NOTE.test(note.id), "jelly.error.undo-edited", jellyErrors.conflict, { title: noteName(note) });
      store.delete("note", note.id, note.revision);
      return { ok: true as const };
    })),
  ];
}

export function createJellyActionHandlers(stores: JellyStores, ui: JellyRefreshUi): ActionHandlerBinding[] {
  const write: WriteRunner = run => stores.write(store => run(store, new Date().toISOString()));
  return [
    ...createReadHandlers(stores),
    ...createCalendarWriteHandlers(ui, write),
    ...createCategoryNoteHandlers(ui, write),
    ...createJellySearchHandlers(stores.read),
    ...createJellyContentHandlers(stores, ui),
    ...createJellyPresentationHandlers(stores, ({ id: entry, title: name, date: day }) => write((store, now) => {
      if (store.get("item", entry)) return { id: entry };
      const made = store.insert("item", { ...newEntryBase({ id: entry, title: name, kind: "event", start_date: day }, now), completed_at: null });
      return { id: made.id, creation_token: store.keepCreation("item.create", made) };
    })),
  ];
}
