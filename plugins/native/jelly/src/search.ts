import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { noteName } from "./note-name.js";
import { bindDirectoryListHandler, compareCodeUnits, pageCaller, pageCursor, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, bindActionHandler, defineSearchEntriesAction, defineSubjectContextAction, searchRevisionOf, searchText, type ActionHandlerBinding, type SearchEntry } from "@molis-ai/molis-work-contracts/platform/actions";
import { JELLY_PLUGIN_ID, type JellyItem, type JellyNote, type JellySeries } from "./contract.js";
import type { JellyStore } from "./store.js";
import { jellyErrors } from "./error.js";
import { JELLY_ITEM_SUBJECT_KIND, JELLY_NOTE_SUBJECT_KIND } from "./refresh.js";
export { JELLY_ITEM_SUBJECT_KIND, JELLY_NOTE_SUBJECT_KIND } from "./refresh.js";

/** Jelly's part in the system search: calendar entries (and repeating series) and notes. */
const kinds = [
  { kind: JELLY_ITEM_SUBJECT_KIND, title: "Schedule", surface: JELLY_PLUGIN_ID },
  { kind: JELLY_NOTE_SUBJECT_KIND, title: "Note", surface: JELLY_PLUGIN_ID, glyph: "note" },
];
const itemReader = defineSubjectContextAction("jelly.item.subject.read", JELLY_ITEM_SUBJECT_KIND, "Jelly calendar entry", ["jelly:read"]);
const noteReader = defineSubjectContextAction("jelly.note.subject.read", JELLY_NOTE_SUBJECT_KIND, "Jelly note", ["jelly:read"]);
const searchEntries = defineSearchEntriesAction("jelly.search.entries", kinds, "Jelly calendar entries and notes", ["jelly:read"]);
export const jellySearchActions = {
  directoryList: defineDirectoryListAction("jelly.directory.list", ["jelly:read"]),
  entries: { ...searchEntries, action: { ...searchEntries.action, search_source: { kinds, refresh: { revalidate_on_visible: true } } } },
  item: { ...itemReader, action: { ...itemReader.action, execution: { cost: "none" as const } } },
  note: { ...noteReader, action: { ...noteReader.action, execution: { cost: "none" as const } } },
};

const itemText = (item: JellyItem | JellySeries) => [item.notes, item.start_date === item.end_date ? item.start_date : `${item.start_date} — ${item.end_date}`].filter(Boolean).join("\n");
// An untitled note is named by its whole first line, as written (decision 91); lists shorten it only in display.
const noteTitle = (note: JellyNote) => note.title.trim() || note.body.trim().split("\n", 1)[0]!.trim() || (tryUiText("jelly.note.untitled") ?? "Note");
const open = (id: string) => ({ surface: JELLY_PLUGIN_ID, id });

export function createJellySearchHandlers(withStore: <T>(run: (store: JellyStore) => T) => T): ActionHandlerBinding[] {
  const missing = (kind: "item" | "note") => {
    const key = kind === "item" ? "jelly.error.item-deleted" : "jelly.error.note-deleted";
    return jellyErrors.not_found(`Jelly ${kind} not found`, { key });
  };
  return [
    bindDirectoryListHandler(jellySearchActions.directoryList, () => withStore(store => [{
      title_text: { key: "jelly.tab.notes" },
      rows: store.notes().map(note => ({ id: note.id, title: noteName(note) || t.text("jelly.note.untitled"), kind: JELLY_NOTE_SUBJECT_KIND })),
    }])),
    bindActionHandler(jellySearchActions.entries, (input, caller) => withStore(store => {
      const keys = store.searchKeys().map(row => {
        const subject = { kind: row.kind === "note" ? JELLY_NOTE_SUBJECT_KIND : JELLY_ITEM_SUBJECT_KIND, id: row.id };
        return { ...row, subject, key: subject.kind + "\u0000" + row.id };
      }).sort((a, b) => compareCodeUnits(a.key, b.key));
      // A series and a one-off share the same searchable kind (and the same open-by-id reader).
      if (keys.some((row, i) => row.key === keys[i - 1]?.key)) throw new ActionError("search.entry_duplicate", "Duplicate search entry identity", { text_key: "common.error.invalid" });
      const collection_revision = searchRevisionOf(keys.map(row => [row.key, row.revision, row.updated_at].join("\u0000")));
      // The same position as the SDK's search pages: only this reader can continue it.
      const cursor = pageCursor(["text"], pageCaller(caller), ["search"]);
      const after = cursor.decode(input.cursor)?.[0];
      const start = after === undefined ? 0 : keys.findIndex(row => row.key > after);
      const page = start < 0 ? [] : keys.slice(start, start + input.limit);
      const entries = page.map(({ kind, subject, id }): SearchEntry => {
        if (kind === "note") {
          const note = store.require(kind, id);
          return { subject, revision: String(note.revision), title: noteTitle(note), summary: "", updated_at: note.updated_at, content: "context", open: open(id) };
        }
        const item = store.require(kind, id);
        return { subject, revision: String(item.revision), title: item.title, summary: searchText(itemText(item), 1000),
          updated_at: item.updated_at, content: "summary", open: open(id) };
      });
      return { entries, collection_revision, next_cursor: page.length && start + page.length < keys.length ? cursor.encode(page[page.length - 1]!.key) : null };
    })),
    bindActionHandler(jellySearchActions.item, (input, caller) => withStore(store => {
      const item = store.get("item", input.subject_id) ?? store.get("series", input.subject_id);
      if (!item) throw missing("item");
      return subjectContextPage({ subject: { kind: JELLY_ITEM_SUBJECT_KIND, id: item.id }, revision: String(item.revision), title: item.title, content: itemText(item), open: open(item.id) }, input, caller);
    })),
    bindActionHandler(jellySearchActions.note, (input, caller) => withStore(store => {
      const note = store.get("note", input.subject_id);
      if (!note) throw missing("note");
      return subjectContextPage({ subject: { kind: JELLY_NOTE_SUBJECT_KIND, id: note.id }, revision: String(note.revision), title: noteTitle(note), content: note.body, open: open(note.id) }, input, caller);
    })),
  ];
}
export { noteTitle as jellyNoteTitle };
