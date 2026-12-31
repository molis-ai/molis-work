import { createHash } from "node:crypto";
import { bindActionHandler, defineItemCreateAction, defineWorkEventsAction, assertWorkEventWindow, WORK_ITEM_CREATE_OUTPUT_SCHEMA, type ActionHandlerBinding, type WorkEvent } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindPresentationValuesHandler, definePresentationValuesAction, type PresentationDeclaration } from "@molis-ai/molis-work-contracts/platform/presentation";
import { clockInstant, localDate } from "@molis-ai/molis-work-plugin-sdk";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assertJellyDateRange, JELLY_MAX_RANGE_DAYS, jellyAddDays, jellyDaysBetween } from "./calendar.js";
import { JELLY_PLUGIN_ID, type JellyItem, type JellyOccurrence, type JellySeries } from "./contract.js";
import type { JellyStore, JellyStores } from "./store.js";
import { calendarTopics, JELLY_ITEM_SUBJECT_KIND } from "./ui.js";

const READ = ["jelly:read"], WRITE = ["jelly:write"];
const values = definePresentationValuesAction("jelly.presentation.values", [JELLY_ITEM_SUBJECT_KIND], "日程显示字段", READ);
/** What is ahead in the calendar, for the line of matters and the home. */
export const jellyWorkEventsAction = defineWorkEventsAction("jelly.events", [JELLY_ITEM_SUBJECT_KIND], "日程", READ);
/** 「放进日历」: an all-day entry on the day the person names. Without a day there is nothing to put on a calendar. */
const itemCreate = (() => {
  const made = defineItemCreateAction("jelly.work-item.create", { kind: JELLY_ITEM_SUBJECT_KIND, title: "添加到日历", date: "required", permissions: WRITE,
    description: "Creates an all-day calendar entry with this title on the given day and binds it to a work item. Retrying the same request creates no second entry." });
  // Only the call that made the entry gets the token that takes it back; a retry answers with the entry as it is now.
  return { ...made, action: { ...made.action, result_subject: { id: "subject.id" }, invalidates: calendarTopics, output_schema: { ...WORK_ITEM_CREATE_OUTPUT_SCHEMA, properties: { ...WORK_ITEM_CREATE_OUTPUT_SCHEMA.properties, creation_token: { type: "string" } } },
    undo: { capability_id: "jelly.item.discard", input: { id: "subject.id", creation_token: "creation_token" } } } };
})();
export const jellyPresentationActions = { values, events: jellyWorkEventsAction, itemCreate };

const SHOWN = ["title", "status", "starts_at"] as const;
/** How a calendar entry shows outside the calendar, and that a work item can become one. */
export const jellyPresentation = {
  objects: [{
    kind: JELLY_ITEM_SUBJECT_KIND,
    fields: [{ key: "title", role: "title" }, { key: "status", role: "status" }, { key: "starts_at", role: "due_at" }],
    status: { field: "status", map: { open: { ring: "idle", label: { key: "jelly.status.open" } }, done: { ring: "done", label: { key: "jelly.status.done" } } } },
    forms: { chip: { fields: ["title"] }, row: { fields: SHOWN }, card: { fields: SHOWN } },
    text: { lines: SHOWN },
    item: { create: itemCreate.capability_id, date: "required" },
  }],
} as const satisfies PresentationDeclaration;

const clock = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
type Entry = Pick<JellyItem, "start_date" | "end_date" | "start_time" | "end_time" | "time_zone">;
const startsAt = (entry: Entry) => clockInstant(entry.start_date, clock(entry.start_time ?? 0), entry.time_zone);
const endsAt = (entry: Entry) => clockInstant(entry.end_date, clock(entry.end_time ?? entry.start_time ?? 1439), entry.time_zone);

/** Entries not over yet that start before the window ends, each once: a repeating one is there for its next date. */
export function jellyWorkEvents(store: JellyStore, window: { now: string; to: string }): WorkEvent[] {
  const now = new Date(window.now), from = localDate(now, "UTC"), to = localDate(new Date(window.to), "UTC"), found: JellyOccurrence[] = [];
  assertJellyDateRange(from, to);
  // The calendar indexes each entry by civil date in its own zone. Pad both UTC dates before filtering by instants.
  const last = jellyAddDays(to, 1);
  for (let start = jellyAddDays(from, -1);;) {
    const end = jellyDaysBetween(start, last) > JELLY_MAX_RANGE_DAYS ? jellyAddDays(start, JELLY_MAX_RANGE_DAYS) : last;
    for (let cursor: string | null = null;;) {
      const page = store.calendarPage(start, end, cursor === null ? {} : { cursor });
      found.push(...page.items);
      if (page.next_cursor === null) break;
      cursor = page.next_cursor;
    }
    if (end === last) break;
    start = jellyAddDays(end, 1);
  }
  const seen = new Set<string>();
  return found.filter(entry => entry.completed_at === null && Date.parse(endsAt(entry)) >= now.getTime() && Date.parse(startsAt(entry)) < Date.parse(window.to))
    .map(entry => ({ entry, at: startsAt(entry), id: entry.series_id ?? entry.id })).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .flatMap(({ entry, at, id }): WorkEvent[] => {
      if (seen.has(id)) return [];
      seen.add(id);
      const title = entry.title.trim() || t.text("jelly.item.untitled");
      // The line tracks the series. Its link opens the particular occurrence shown, even if a note has the same ID.
      const open = { kind: "item", surface: JELLY_PLUGIN_ID, id: entry.id, view: "calendar", title, label: t.text("jelly.work-event.open") } as const;
      return [{ event_id: "jelly:" + entry.id, subject: { kind: JELLY_ITEM_SUBJECT_KIND, id }, title,
        summary: entry.start_time === null ? t.text("jelly.work-event.all-day") : t.text("jelly.work-event.starts", { time: { kind: "date", at, style: "time" } }),
        content: entry.notes, facts: [], category: "personal", placement: "today", occurred_at: at, scheduled_at: at, needs_attention: false,
        open }];
    });
}

export function createJellyPresentationHandlers(stores: JellyStores, make: (input: { id: string; title: string; date: string }) => Promise<{ id: string; creation_token?: string }>): ActionHandlerBinding[] {
  const shown = (row: JellyItem | JellySeries) => ({ title: row.title, status: "completed_at" in row && row.completed_at !== null ? "done" : "open",
    starts_at: row.start_time === null ? row.start_date : `${row.start_date}T${clock(row.start_time)}` });
  return [
    bindPresentationValuesHandler(values, input => stores.read(store => ({ items: input.subjects.map(subject => {
      const row = subject.kind === JELLY_ITEM_SUBJECT_KIND ? store.get("item", subject.id) ?? store.get("series", subject.id) : null;
      return row ? { subject, revision: String(row.revision), state: "ok" as const, values: shown(row) } : { subject, revision: "0", state: "deleted" as const };
    }) }))),
    bindActionHandler(jellyWorkEventsAction, window => {
      assertWorkEventWindow(window);
      return stores.read(store => ({ source: { surface: JELLY_PLUGIN_ID, title: t.text("jelly.directory.name"), icon: "calendar" }, events: jellyWorkEvents(store, window) }));
    }),
    // A request ID may include @ or exceed a calendar ID's length. Keep it distinct from other requests and ordinary entries.
    bindActionHandler(itemCreate, async input => {
      const id = "work-" + createHash("sha256").update(input.request_id).digest("hex");
      const { id: entryId, ...token } = await make({ id, title: input.name, date: input.date! });
      return { subject: { kind: JELLY_ITEM_SUBJECT_KIND, id: entryId }, ...token };
    }),
  ];
}
