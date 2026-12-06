import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { JellyRestoreRows } from "./contract.js";

export const JELLY_ITEM_SUBJECT_KIND = "jelly_item";
export const JELLY_NOTE_SUBJECT_KIND = "jelly_note";
export const JELLY_CATEGORY_SUBJECT_KIND = "jelly_category";
export const calendarTopics = ["self", "overview", "search"] as const satisfies readonly InvalidateTopic[];
export const noteTopics = ["self", "search"] as const satisfies readonly InvalidateTopic[];
export type JellyRefreshUi = Pick<PluginUiClient, "invalidate">;

/** A category deletion or an undo can change several kinds, or skip every row. Publish the committed subset. */
export function invalidateRows(ui: JellyRefreshUi, rows: JellyRestoreRows): void {
  const subjects: ActionSubject[] = [];
  for (const item of rows.items ?? []) subjects.push({ kind: JELLY_ITEM_SUBJECT_KIND, id: item.id });
  for (const series of rows.series ?? []) subjects.push({ kind: JELLY_ITEM_SUBJECT_KIND, id: series.id });
  const topics = subjects.length ? calendarTopics : rows.notes?.length ? noteTopics : ["self"] as const;
  for (const note of rows.notes ?? []) subjects.push({ kind: JELLY_NOTE_SUBJECT_KIND, id: note.id });
  for (const category of rows.categories ?? []) subjects.push({ kind: JELLY_CATEGORY_SUBJECT_KIND, id: category.id });
  if (subjects.length) ui.invalidate({ topics, subjects });
}
