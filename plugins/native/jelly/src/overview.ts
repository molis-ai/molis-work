import { createHash } from "node:crypto";
import { jellyAddDays, jellyOccurrences } from "./calendar.js";
import { OVERVIEW_REFRESH_ENTRY_KEY, OVERVIEW_TABLE, type OverviewEventRow, type PluginDueClient, type PluginDueOutcome } from "@molis-ai/molis-work-contracts/platform/plugin";
import { instantIn, localDate, overviewRows, type OverviewRowsWriter } from "@molis-ai/molis-work-plugin-sdk";
import { JELLY_PROJECT_PLUGIN_ID, type JellyItem, type JellySeries } from "./contract.js";

export const JELLY_OVERVIEW = { kinds: ["event"], rolling_window: true, event_window_days: 90, refresh: { revalidate_on_visible: true } } as const;

/** Shorten only keys whose native id and delivery prefix together exceed the platform limit. User ids cannot contain @. */
function overviewId(id: string): string {
  return id.length <= 175 ? id : "@" + createHash("sha256").update(id).digest("hex");
}
const seriesPrefix = (id: string) => overviewId(id) + "@";

export function jellyOverviewRow(item: JellyItem, rowId = overviewId(item.id)): OverviewEventRow | null {
  if (item.completed_at !== null) return null;
  const starts_at = instant(item.start_date, item.start_time ?? 0, item.time_zone);
  const ends_at = instant(item.end_date, item.end_time ?? 1439, item.time_zone);
  // A nonexistent wall time during a clock change has no instant to put on the reminder calendar.
  if (!starts_at || !ends_at) return null;
  return { row_id: rowId, title: item.title.trim() || item.id, updated_at: item.updated_at,
    starts_at, ends_at,
    all_day: item.start_time === null, time_zone: item.time_zone || null, remind_at: item.reminder_minutes == null ? null : new Date(Date.parse(starts_at) - item.reminder_minutes * 60_000).toISOString() };
}

/** A day and a minute of it in the entry's zone, as an instant, or null if the clock skips it. */
function instant(date: string, minute: number, zone: string): string | null {
  const time = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
  return instantIn(date, time, zone || undefined);
}

/** Writes (or removes) the overview row of `item` in the transaction `db` belongs to. */
export function writeJellyOverview(db: OverviewRowsWriter, item: JellyItem, id = overviewId(item.id)): void {
  const rows = overviewRows(db), row = jellyOverviewRow(item, id);
  if (row === null) {
    rows.remove("event", id);
    return;
  }
  rows.upsert("event", row);
}

export function removeJellyOverview(db: OverviewRowsWriter, id: string): void {
  overviewRows(db).remove("event", overviewId(id));
}

/** Only recurring series need to advance their projection with civil time. */
export function jellyWindowNeeded(database: Pick<OverviewRowsWriter, "get">, today: string): boolean {
  return Boolean(database.get(`SELECT 1 FROM jelly_series
    WHERE until IS NULL OR julianday(until) + julianday(end_date) - julianday(start_date) >= julianday(?)
       OR EXISTS (SELECT 1 FROM json_each(exceptions) AS moved
         WHERE json_extract(moved.value, '$.patch.start_date') >= ? OR json_extract(moved.value, '$.patch.end_date') >= ?)
    LIMIT 1`, [today, today, today]));
}

export function jellyWindowPending(due: PluginDueClient): boolean {
  let cursor: string | null = null;
  do {
    const page = due.list({ cursor });
    if (page.items.some(entry => entry.entry_key === OVERVIEW_REFRESH_ENTRY_KEY)) return true;
    cursor = page.next_cursor;
  } while (cursor !== null);
  return false;
}
/** Re-arm on committed calendar writes, including a first series received while the partition sleeps. Keep overdue work until its delivery. */
export function armJellyWindow(database: Pick<OverviewRowsWriter, "get">, due: PluginDueClient | undefined, advancing = false, nowMs = Date.now()): void {
  if (!due) return;
  const now = new Date(nowMs), today = localDate(now);
  const pending = jellyWindowPending(due);
  if (!jellyWindowNeeded(database, today)) {
    if (pending) due.cancel(OVERVIEW_REFRESH_ENTRY_KEY);
    return;
  }
  if (pending && !advancing) return;
  // The next local midnight, when "today" next changes.
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  due.register({ entry_key: OVERVIEW_REFRESH_ENTRY_KEY, due_at: next.toISOString() });
}

export function removeJellySeriesOverview(db: OverviewRowsWriter, id: string): void {
  overviewRows(db).removePrefix("event", seriesPrefix(id));
}

/** Expand in civil dates; the calendar owner already handles deleted, moved, completed and multi-day occurrences. */
export function writeJellySeriesOverview(db: OverviewRowsWriter, series: JellySeries, nowMs = Date.now()): void {
  const start = localDate(new Date(nowMs), series.time_zone);
  const prefix = seriesPrefix(series.id);
  // User 12-06 §5.3 ("错过的定时任务不补"): project from today forward only; missed reminders during shutdown are not caught up.
  const occurrences = jellyOccurrences([], [series], start, jellyAddDays(start, JELLY_OVERVIEW.event_window_days - 1))
    .filter(item => item.end_date >= start || Boolean(db.get(`SELECT 1 AS found FROM ${OVERVIEW_TABLE} WHERE kind = 'event' AND row_id = ?`, [prefix + item.original_date])));
  removeJellySeriesOverview(db, series.id);
  for (const item of occurrences) writeJellyOverview(db, item, prefix + item.original_date);
}

export function jellyDue(db: OverviewRowsWriter, key: string, dueAt: string): PluginDueOutcome {
  if (!key.startsWith("event:")) return { reminder: null };
  const id = key.slice(6);
  const row = db.get(`SELECT title, remind_at FROM ${OVERVIEW_TABLE} WHERE kind = 'event' AND row_id = ?`, [id]) as { title: string; remind_at: string | null } | undefined;
  if (typeof row?.title !== "string" || Date.parse(String(row.remind_at)) !== Date.parse(dueAt)) return { reminder: null };
  return { reminder: { title: row.title, ...(id.startsWith("@") ? {} : { open: { surface: JELLY_PROJECT_PLUGIN_ID, id } }) } };
}
