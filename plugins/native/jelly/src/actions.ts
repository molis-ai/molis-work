import { excerpt, noteName } from "./note-name.js";
import { createHash, randomUUID } from "node:crypto";
import { bindActionHandler, type ActionDefinition, type ActionHandlerBinding, type ActionMetadata, type ActionSchema, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { arraySchema as array, canonicalJsonText, createActionDefinition, liveMarks, mergeLine, mergeLines, nullableSchema as nullable, objectSchema as object, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import type { JellyCategory, JellyItem, JellyNote, JellyOccurrence, JellyRestoreReceipt, JellyRestoreRows, JellySeries } from "./contract.js";
import { assertJellyDateRange, changeJellySeries, JELLY_UNCATEGORIZED_ID, jellyAddDays, jellyDaysBetween, pickOccurrence } from "./calendar.js";
import { isJellyFailure, jellyAssert, jellyErrors } from "./error.js";
import { type JellyRowKind, type JellyRows, type JellyStore, type JellyStores } from "./store.js";
import * as s from "./action-schema.js";
import { createJellySearchHandlers, jellySearchActions } from "./search.js";
import { calendarTopics, invalidateRows, JELLY_CATEGORY_SUBJECT_KIND, JELLY_ITEM_SUBJECT_KIND, JELLY_NOTE_SUBJECT_KIND, noteTopics, type JellyRefreshUi } from "./refresh.js";
import { createJellyContentHandlers, jellyContentActions } from "./content-actions.js";

export const JELLY_READ = ["jelly:read"];
/** A command returns what it changed, so write permission alone would disclose rows: every command needs read too. */
export const JELLY_WRITE = ["jelly:read", "jelly:write"];
type Extra = Partial<Pick<ActionMetadata, "result_subject" | "input_subject" | "undo" | "effect" | "invalidates">>;
/** `define<Output>()("name", …)`: the input type comes from the schema. Curried because TypeScript cannot infer `S` while `Output` is written. */
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, subject: string, input: S, output: ActionSchema, extra: Extra = {}) =>
  createActionDefinition<InferActionInput<S>, O>(`jelly.${name}`, operation, { title, description, scope: "project", audiences: ["user", "workflow", "agent", "mcp"],
    permissions: operation === "query" ? JELLY_READ : JELLY_WRITE, subject_kinds: [subject], input_schema: input, output_schema: output, ...extra });
const restoreUndo = { capability_id: "jelly.restore", input: { rows: "restore" } } as const;
/** What a save read (roadmap item 75): informational, never a precondition. Without it the save is an intended whole replacement. */
const read = { read_revision: s.revision } as const;
/** Where a save names its target and the revision it read: what an evaluation checks the write against. */
const readSubject = { input_subject: { id: "id", expected_revision: "read_revision" } } as const;
const nameText = { type: "string", minLength: 1, pattern: "\\S" } as const;
const changed = (key: "item" | "series" | "note") => ({ result_subject: { id: `${key}.id`, revision: `${key}.revision` } });
/** A modified row may be deleted and recreated at the same revision. Keep its precise after-image compact in the undo receipt. */
const rowDigest = (row: JellyRows[JellyRowKind]) => createHash("sha256").update(canonicalJsonText(row, "null")).digest("hex");
const undoGuard = (kind: "item" | "series", row: JellyItem | JellySeries) => ({ kind, id: row.id, digest: rowDigest(row) });

export const jellyActions = {
  calendar: define<Page<JellyOccurrence> & { categories: JellyCategory[] }>()("calendar.list", "读取日历",
    "Page through one-off events and recurring occurrences from start to end, inclusive. Dates may be at most 400 days apart. The first page includes all categories. Occurrence IDs use series_id@original_date.", "query", JELLY_ITEM_SUBJECT_KIND,
    object({ start: s.date, end: s.date, ...s.pageRequest }, ["start", "end"]), object({ ...s.pageFields(s.occurrence), categories: array(s.category) })),
  item: define<{ item?: JellyItem; series?: JellySeries }>()("item.get", "读取一条日程",
    "Read an item or a recurring series with its rule by ID. An occurrence ID returns the series it belongs to.", "query", JELLY_ITEM_SUBJECT_KIND,
    object({ id: s.id }), object({ item: s.item, series: s.series }, [])),
  noteDays: define<Page<string>>()("note.days", "查看有随手记的日期",
    "Page through dates that have notes within the selected range.", "query", JELLY_NOTE_SUBJECT_KIND,
    object({ start: s.date, end: s.date, ...s.pageRequest }, ["start", "end"]), object(s.pageFields(s.date))),
  notes: define<Page<Pick<JellyNote, "id" | "title" | "day" | "revision" | "updated_at"> & { name: string; excerpt: string }>>()("note.list", "列出随手记",
    "List note previews by most recent edit. Filter by day, use day=null for undated notes or query for text. Read full notes with jelly.note.get.", "query", JELLY_NOTE_SUBJECT_KIND,
    s.notesInput, object(s.pageFields(s.noteSummary))),
  note: define<{ note: JellyNote }>()("note.get", "读取一篇随手记", "Read a note's complete plain text or Markdown and its revision by ID.", "query", JELLY_NOTE_SUBJECT_KIND,
    object({ id: s.id }), object({ note: s.note })),

  // A new entry can be taken back while unchanged using the one-time creation_token this call issues (Decision 88 / Ruling 28 D1, C-08).
  createItem: define<{ item: JellyItem; creation_token: string }>()("item.create", "新建日程", "Create a one-off event or task. Omit both times for an all-day item. The time zone defaults to the device's. Keep the single-use creation_token to undo creation while the item is unchanged.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ item: s.itemInput }), object({ item: s.item, creation_token: s.creationToken }),
    { ...changed("item"), invalidates: calendarTopics, undo: { capability_id: "jelly.item.discard", input: { id: "item.id", creation_token: "creation_token" } } }),
  // Taking a new entry back requires the one-time creation_token returned by jelly.item.create and deletes only while unchanged (Decision 88 / Ruling 28 D1, C-08).
  discardItem: define<{ ok: true }>()("item.discard", "撤销新建日程", "Undo creation of an unchanged one-off item using its ID and the single-use creation_token from jelly.item.create. Changed items and requests with invalid or spent tokens are refused.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ id: s.id, creation_token: s.creationToken }), object({ ok: { const: true } }), { effect: "local_write", invalidates: calendarTopics }),
  updateItem: define<{ item: JellyItem }>()("item.update", "修改日程", "Patch the current one-off item or mark it completed. Changing only start_date moves the entire date range.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ id: s.id, patch: s.itemPatch }), object({ item: s.item }), { ...changed("item"), invalidates: calendarTopics }),
  deleteItem: define<{ restore: JellyRestoreRows }>()("item.delete", "删除日程", "Delete one nonrecurring item. Keep the restore receipt for jelly.restore.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ id: s.id }), object({ restore: s.rows }), { effect: "local_write", undo: restoreUndo, invalidates: calendarTopics }),
  createSeries: define<{ series: JellySeries }>()("series.create", "新建每周重复日程", "Create a weekly series on the specified weekdays (1 is Monday, 7 is Sunday) with an optional end date.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ series: s.seriesInput }), object({ series: s.series }), { ...changed("series"), invalidates: calendarTopics }),
  updateSeries: define<{ series: JellySeries; ended: JellySeries | null }>()("series.update", "修改重复日程",
    "Use original_date and scope to change one occurrence, this and following occurrences, or the whole series. When split, series is the new series and ended is the original through the preceding day. Mark completion only with onlyThis.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ id: s.id, original_date: s.date, scope: s.scope, patch: s.seriesPatch }), object({ series: s.series, ended: nullable(s.series) }), { ...changed("series"), invalidates: [] }),
  deleteSeries: define<{ series: JellySeries | null; restore: JellyRestoreReceipt }>()("series.delete", "删除重复日程",
    "Delete one occurrence, this and following occurrences, or the entire series. Returns the remaining series or null if none remains. Keep the restore receipt for jelly.restore.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ id: s.id, original_date: s.date, scope: s.scope }), object({ series: nullable(s.series), restore: s.restoreInput }), { effect: "local_write", undo: restoreUndo, invalidates: calendarTopics }),
  saveCategory: define<{ category: JellyCategory }>()("category.save", "新建或修改分类",
    "Create a named category if the ID is missing or new. To update name, color (#RRGGBB) or order, supply read_revision and read_name from the read. Conflicting renames keep the submitted name and preserve the other in other_name until the next rename. Without read_revision, supplied fields replace existing values without merging. With it, a deleted category returns jelly.not_found. Only change the color of Uncategorized.", "local_write", JELLY_CATEGORY_SUBJECT_KIND,
    object({ id: s.id, name: nameText, color: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" }, sort_index: s.revision, ...read, read_name: { type: "string" } }, []), object({ category: s.category }), { ...readSubject, invalidates: calendarTopics }),
  deleteCategory: define<{ restore: JellyRestoreReceipt }>()("category.delete", "删除分类",
    "Delete the category and move its events to Uncategorized. Keep the restore receipt for jelly.restore.", "local_write", JELLY_CATEGORY_SUBJECT_KIND,
    object({ id: s.id }), object({ restore: s.restoreInput }), { effect: "local_write", undo: restoreUndo, invalidates: [] }),
  saveNote: define<{ note: JellyNote }>()("note.save", "写随手记",
    "Create or edit plain text or Markdown, optionally attached to a day. For edits, pass read_revision, read_title and read_body as read. Concurrent edits merge by line. Conflicting lines follow the submitted lines and are marked in body_marks. A conflicting title is kept in other_title until the next title edit. Without read_body, deleted lines can reappear. Without read_revision, submitted text replaces existing text without merging. A missing ID creates a note unless read_revision was supplied, in which case a deleted note returns jelly.not_found.", "local_write", JELLY_NOTE_SUBJECT_KIND,
    object({ id: s.id, title: s.text, body: s.text, day: nullable(s.date), ...read, read_title: s.text, read_body: s.text }, []), object({ note: s.note }), { ...changed("note"), ...readSubject, invalidates: noteTopics }),
  deleteNote: define<{ restore: JellyRestoreRows }>()("note.delete", "删除随手记", "Delete a note and keep its restore receipt for jelly.restore.", "local_write", JELLY_NOTE_SUBJECT_KIND,
    object({ id: s.id }), object({ restore: s.rows }), { effect: "local_write", undo: restoreUndo, invalidates: noteTopics }),
  restore: define<{ rows: Required<JellyRestoreRows>; skipped: string[] }>()("restore", "撤销删除",
    "Pass the deletion's restore receipt unchanged. Restore only rows still absent or unchanged since deletion or reassignment. Later changes are preserved and their IDs returned in skipped. Uncategorized remains untouched.", "local_write", JELLY_ITEM_SUBJECT_KIND,
    object({ rows: s.restoreInput }), object({ rows: s.rows, skipped: array(s.id) }), { effect: "local_write", invalidates: [] }),
};
export const JELLY_ACTIONS: readonly ActionDefinition[] = [...Object.values(jellyActions), ...Object.values(jellySearchActions), ...Object.values(jellyContentActions)];
export const JELLY_ACTION_PERMISSIONS = [...new Set(JELLY_ACTIONS.flatMap(definition => definition.action.permissions))];

const homeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** Moving only the start of an entry moves its end with it. */
function schedule(before: { start_date: string; end_date: string }, patch: { start_date?: string; end_date?: string }) {
  if (patch.start_date === undefined || patch.end_date !== undefined) return {};
  return { end_date: jellyAddDays(before.end_date, jellyDaysBetween(before.start_date, patch.start_date)) };
}

export function createJellyActionHandlers(stores: JellyStores, ui: JellyRefreshUi): ActionHandlerBinding[] {
  const write = <T>(caller: Parameters<JellyStores["write"]>[0], run: (store: JellyStore, now: string) => T) => {
    caller.signal?.throwIfAborted();
    return stores.write(caller, store => run(store, new Date().toISOString()));
  };
  return [
    bindActionHandler(jellyActions.calendar, input => stores.read(store => ({
      ...store.calendarPage(input.start, input.end, input), categories: input.cursor == null ? store.categories() : [],
    }))),
    bindActionHandler(jellyActions.item, input => stores.read(store => {
      const id = input.id.split("@")[0]!;
      const item = store.get("item", id); if (item) return { item };
      const series = store.get("series", id); if (series) return { series };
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

    bindActionHandler(jellyActions.createItem, ({ item: input }, caller) => write(caller, (store, now) => {
      const item = store.insert("item", {
        id: input.id ?? randomUUID(), title: input.title.trim(), kind: input.kind ?? "task", category_id: input.category_id ?? JELLY_UNCATEGORIZED_ID, notes: input.notes ?? "",
        start_date: input.start_date, end_date: input.end_date ?? input.start_date, start_time: input.start_time ?? null, end_time: input.end_time ?? null, reminder_minutes: input.reminder_minutes ?? null, time_zone: input.time_zone ?? homeZone(),
        completed_at: input.completed ? now : null, revision: 1, created_at: now, updated_at: now,
      });
      return { item, creation_token: store.keepItemCreation(item) };
    })),
    bindActionHandler(jellyActions.updateItem, (input, caller) => write(caller, (store, now) => {
      const before = store.require("item", input.id);
      const { completed, time_zone = before.time_zone } = input.patch, fields = pickOccurrence(input.patch);
      const item: JellyItem = { ...before, ...fields, ...schedule(before, fields), title: fields.title ?? before.title.trim(), time_zone,
        completed_at: completed === undefined ? before.completed_at : completed ? before.completed_at ?? now : null, revision: before.revision + 1, updated_at: now };
      return { item: store.replace("item", item, before.revision) };
    })),
    bindActionHandler(jellyActions.discardItem, (input, caller) => write(caller, store => {
      store.discardItem(input.id, input.creation_token);
      return { ok: true as const };
    })),
    bindActionHandler(jellyActions.deleteItem, (input, caller) => write(caller, store => {
      const before = store.require("item", input.id);
      store.delete("item", before.id, before.revision);
      return { restore: { items: [before] } };
    })),
    bindActionHandler(jellyActions.createSeries, ({ series: input }, caller) => write(caller, (store, now) => ({ series: store.insert("series", {
      id: input.id ?? randomUUID(), title: input.title.trim(), kind: input.kind ?? "task", category_id: input.category_id ?? JELLY_UNCATEGORIZED_ID, notes: input.notes ?? "",
      start_date: input.start_date, end_date: input.end_date ?? input.start_date, start_time: input.start_time ?? null, end_time: input.end_time ?? null, reminder_minutes: input.reminder_minutes ?? null, time_zone: input.time_zone ?? homeZone(),
      weekdays: [...input.weekdays], until: input.until ?? null, exceptions: {}, completions: {}, revision: 1, created_at: now, updated_at: now,
    }) }))),
    bindActionHandler(jellyActions.updateSeries, (input, caller) => write(caller, (store, now) => {
      const before = store.require("series", input.id);
      const change = changeJellySeries(before, input.original_date, input.scope, input.patch, now, randomUUID());
      if (change.series) store.replace("series", change.series, before.revision); else store.delete("series", before.id, before.revision);
      if (change.created) store.insert("series", change.created);
      const series = change.created ?? change.series;
      jellyAssert(series, "jelly.error.series-gone");
      return { series, ended: change.created ? change.series : null };
    }).then(result => {
      if (caller.signal?.aborted) return result;
      const subjects = [{ kind: JELLY_ITEM_SUBJECT_KIND, id: input.id }];
      if (result.series.id !== input.id) subjects.push({ kind: JELLY_ITEM_SUBJECT_KIND, id: result.series.id });
      ui.invalidate({ topics: calendarTopics, subjects });
      return result;
    })),
    bindActionHandler(jellyActions.deleteSeries, (input, caller) => write(caller, (store, now) => {
      const before = store.require("series", input.id);
      const change = changeJellySeries(before, input.original_date, input.scope, null, now, randomUUID());
      if (change.series) store.replace("series", change.series, before.revision); else store.delete("series", before.id, before.revision);
      return { series: change.series, restore: { series: [before], ...(change.series ? { modified: [undoGuard("series", change.series)] } : {}) } };
    })),
    bindActionHandler(jellyActions.saveCategory, (input, caller) => write(caller, store => {
      const categories = store.categories(), before = input.id ? categories.find(category => category.id === input.id) : undefined;
      const name = input.name?.trim();
      jellyAssert(!name || !categories.some(category => category.id !== input.id && category.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase()), "jelly.error.category-name-taken");
      if (!before) {
        jellyAssert(name, "jelly.error.category-name-required"); jellyAssert(!input.read_revision, "jelly.error.category-missing", jellyErrors.not_found);
        return { category: store.insert("category", { id: input.id ?? randomUUID(), name, color: input.color ?? "#6A8D73", sort_index: input.sort_index ?? categories.length, revision: 1, other_name: null }) };
      }
      jellyAssert(before.id !== JELLY_UNCATEGORIZED_ID || name === undefined, "jelly.error.uncategorized-rename");
      const stale = input.read_revision !== undefined && input.read_revision !== before.revision;
      const named = name === undefined ? { text: before.name, other: before.other_name }
        : stale ? mergeLine({ base: input.read_name?.trim(), mine: name, theirs: before.name }) : { text: name, other: null };
      return { category: store.replace("category", { ...before, name: named.text, other_name: named.other, color: input.color ?? before.color, sort_index: input.sort_index ?? before.sort_index, revision: before.revision + 1 }, before.revision) };
    })),
    bindActionHandler(jellyActions.deleteCategory, (input, caller) => write(caller, (store, now) => {
      jellyAssert(input.id !== JELLY_UNCATEGORIZED_ID, "jelly.error.uncategorized-delete");
      const before = store.require("category", input.id);
      const items = store.itemsInCategory(before.id);
      const series = store.seriesInCategory(before.id).filter(value =>
        value.category_id === before.id || Object.values(value.exceptions).some(exception => exception.patch?.category_id === before.id));
      const movedItems = items.map(item => store.replace("item", { ...item, category_id: JELLY_UNCATEGORIZED_ID,
        revision: item.revision + 1, updated_at: now }, item.revision));
      const movedSeries = series.map(value => store.replace("series", { ...value,
        category_id: value.category_id === before.id ? JELLY_UNCATEGORIZED_ID : value.category_id, revision: value.revision + 1, updated_at: now,
        exceptions: Object.fromEntries(Object.entries(value.exceptions).map(([day, exception]) => [day, exception.patch?.category_id === before.id ? { patch: { ...exception.patch, category_id: JELLY_UNCATEGORIZED_ID } } : exception])) }, value.revision));
      const modified = [...movedItems.map(row => undoGuard("item", row)), ...movedSeries.map(row => undoGuard("series", row))];
      store.delete("category", before.id, before.revision);
      return { restore: { categories: [before], items, series, modified } };
    }).then(result => {
      if (!caller.signal?.aborted) invalidateRows(ui, result.restore);
      return result;
    })),
    bindActionHandler(jellyActions.saveNote, (input, caller) => write(caller, (store, now) => {
      const before = input.id ? store.get("note", input.id) : null;
      if (!before) {
        jellyAssert(!input.read_revision, "jelly.error.note-gone-elsewhere", jellyErrors.not_found);
        return { note: store.insert("note", { id: input.id ?? randomUUID(), title: input.title ?? "", body: input.body ?? "", day: input.day ?? null, revision: 1, created_at: now, updated_at: now, other_title: null, body_marks: [] }) };
      }
      // A save on an older read merges what another writer changed since (roadmap item 75); the read and this write share one
      // transaction, so `replace` below only meets a changed row when another process wrote in between (C-12).
      const stale = input.read_revision !== undefined && input.read_revision !== before.revision;
      const title = input.title === undefined ? { text: before.title, other: before.other_title }
        : stale ? mergeLine({ base: input.read_title, mine: input.title, theirs: before.title }) : { text: input.title, other: null };
      const body = input.body === undefined ? { text: before.body, marks: [] }
        : stale ? mergeLines({ base: input.read_body, mine: input.body, theirs: before.body }) : { text: input.body, marks: [] };
      return { note: store.replace("note", { ...before, title: title.text, other_title: title.other, body: body.text, body_marks: liveMarks(body.text, [...before.body_marks, ...body.marks]),
        day: input.day !== undefined ? input.day : before.day, revision: before.revision + 1, updated_at: now }, before.revision) };
    })),
    bindActionHandler(jellyActions.deleteNote, (input, caller) => write(caller, store => {
      const before = store.require("note", input.id);
      store.delete("note", before.id, before.revision);
      return { restore: { notes: [before] } };
    })),
    bindActionHandler(jellyActions.restore, ({ rows }, caller) => write(caller, store => {
      // Each row goes back only if it is gone or still exactly as the removing command left it (one revision on); any other row stays as it
      // is now and is named in `skipped`, and the rest still go back. 「未分类」 is never removed, so it is never put back here.
      const skipped: string[] = [];
      const guards = new Map(rows.modified?.map(guard => [guard.kind + "/" + guard.id, guard.digest]));
      const put = <K extends JellyRowKind>(kind: K, row: JellyRows[K], updated = false): JellyRows[K][] => {
        if (kind === "category" && row.id === JELLY_UNCATEGORIZED_ID) {
          skipped.push(row.id);
          return [];
        }
        const now = store.get(kind, row.id);
        const guard = guards.get(kind + "/" + row.id);
        // A category named like another one made since stays out, as saving it would.
        const named = kind === "category" && "name" in row && store.categories().some(category => category.id !== row.id && category.name.trim().toLocaleLowerCase() === String(row.name).trim().toLocaleLowerCase());
        if (named) {
          skipped.push(row.id);
          return [];
        }
        try {
          if (!guard && !updated && !now) return [store.insert(kind, { ...row, revision: row.revision + 1 })];
          if (!guard || !now || now.revision !== row.revision + 1 || rowDigest(now) !== guard) {
            skipped.push(row.id);
            return [];
          }
          return [store.replace(kind, { ...row, revision: now.revision + 1 }, now.revision)];
        } catch (error) {
          // Checks run before any statement, so a refused row wrote nothing: a row changed since, or one whose category did not come back.
          if (!isJellyFailure(error) || error.code === "jelly.corrupt") throw error;
          skipped.push(row.id);
          return [];
        }
      };
      const categories = (rows.categories ?? []).flatMap(row => put("category", row));
      const reclassified = Boolean(rows.categories?.length);
      return { rows: { categories, items: (rows.items ?? []).flatMap(row => put("item", row, reclassified)),
        series: (rows.series ?? []).flatMap(row => put("series", row, reclassified)),
        notes: (rows.notes ?? []).flatMap(row => put("note", row)) }, skipped };
    }).then(result => {
      if (!caller.signal?.aborted) invalidateRows(ui, result.rows);
      return result;
    })),
    ...createJellySearchHandlers(stores.read),
    ...createJellyContentHandlers(stores, ui),
  ];
}
