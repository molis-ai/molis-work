import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { definePublishedKind } from "@molis-ai/molis-work-plugin-sdk";
import { JELLY_UNCATEGORIZED_ID } from "./calendar.js";
import { JELLY_PLUGIN_ID, type JellyNote, type JellyItem, type JellySeries } from "./contract.js";
import { JELLY_ITEM_SUBJECT_KIND, JELLY_NOTE_SUBJECT_KIND } from "./refresh.js";
import type { JellyStores } from "./store.js";

function noteSnapshot({ title, body, day }: JellyNote) {
  return { title, body, day };
}

// Both the series itself and an override for a single day may carry private categories and reminders.
function calendarSnapshot(row: JellyItem | JellySeries) {
  const { title, kind, notes, start_date, end_date, start_time, end_time, time_zone } = row;
  const fields = { title, kind, notes, start_date, end_date, start_time, end_time, time_zone };
  if ("completed_at" in row) return { ...fields, completed_at: row.completed_at };
  const exceptions: JellySeries["exceptions"] = {};
  for (const [day, exception] of Object.entries(row.exceptions)) {
    if (exception.patch) {
      const { category_id: _, reminder_minutes: __, ...patch } = exception.patch;
      exceptions[day] = { patch };
    } else exceptions[day] = exception;
  }
  return { ...fields, weekdays: row.weekdays, until: row.until, exceptions, completions: row.completions };
}

const permissions = { read: ["jelly:read"], write: ["jelly:write"] };
const note = definePublishedKind<ReturnType<typeof noteSnapshot>>({
  ...permissions, kind: JELLY_NOTE_SUBJECT_KIND, artifact_type_id: "jelly.note", title: "随手记", title_text: { key: "jelly.note.artifact" },
});
const calendar = definePublishedKind<ReturnType<typeof calendarSnapshot>>({
  ...permissions, kind: JELLY_ITEM_SUBJECT_KIND, artifact_type_id: "jelly.item", title: "日程", title_text: { key: "jelly.item.artifact" },
});
export const jellyPublications = [note, calendar];

function created(id: string) {
  const now = new Date().toISOString();
  return { id, created_at: now, updated_at: now, revision: 1 };
}

export function publicationHandlers(fixed: PluginFixedVersionsClient, stores: JellyStores) {
  return [
    ...note.bind(fixed, {
      snapshot: id => stores.read(store => noteSnapshot(store.require("note", id))),
      preview: value => ({ media_type: "text/markdown", text: [value.title, value.day, value.body].filter(Boolean).join("\n\n") }),
      save: (value, caller, id) => stores.write(caller, store => {
        const row = store.get("note", id) ?? store.insert("note", { ...value, ...created(id), other_title: null, body_marks: [] });
        return { surface: JELLY_PLUGIN_ID, id, title: row.title };
      }),
    }),
    ...calendar.bind(fixed, {
      snapshot: id => stores.read(store => calendarSnapshot(store.get("item", id) ?? store.require("series", id))),
      preview: value => ({ media_type: "text/plain", text: [value.title, value.start_date, value.end_date, value.time_zone,
        value.start_time, value.end_time, value.notes, ...("weekdays" in value
          ? [value.weekdays.join(", "), value.until, ...Object.entries(value.exceptions).map(([day, change]) =>
              day + " " + (change.deleted ? "×" : Object.values(change.patch ?? {}).join(" "))),
            ...Object.keys(value.completions).sort().map(day => `✓ ${value.exceptions[day]?.patch?.start_date ?? day} · ${value.completions[day]}`)]
          : [value.completed_at]),
      ].filter(part => part != null).join("\n") }),
      save: (value, caller, id) => stores.write(caller, store => {
        const fields = { ...created(id), category_id: JELLY_UNCATEGORIZED_ID, reminder_minutes: null };
        const row = "weekdays" in value
          ? store.get("series", id) ?? store.insert("series", { ...value, ...fields })
          : store.get("item", id) ?? store.insert("item", { ...value, ...fields });
        return { surface: JELLY_PLUGIN_ID, id, title: row.title };
      }),
    }),
  ];
}
