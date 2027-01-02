import { createHash } from "node:crypto";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { catalogFallback } from "../../fallback-text.js";
import { asList, asRecord, bearer, CatalogLiveError, nestedText, text, type CatalogAuthContext, type CatalogHttp, type CatalogThings } from "../../http.js";
import { get, item } from "../../catalog-entry.js";

/**
 * What of the primary calendar can be waited for (S-97): an invitation, another time or place, and that one was called off. Google says only that an event was changed, also as a
 * guest answers or its text is mended, so it is remembered when and where each that is yet to come is.
 */
export const CALENDAR_EVENT = "google_calendar_event";
type Row = Record<string, unknown>;
interface Cursor {
  /** Changed up to then, by Google's clock. */
  readonly from: string;
  /** When and where each is, and when it is over; none for one that repeats. */
  readonly seen: Readonly<Record<string, readonly [string, number?]>>;
}
/** Google may list a change a little later than it is dated. What is listed twice stands where it stood. */
const LATE_MS = 2 * 60_000;
const PAGES_MOST = 20;
const CALLED_OFF = "cancelled";
const EVENTS = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const FIELDS = "id,status,summary,htmlLink,created,updated,start,end,location,recurrence,recurringEventId,originalStartTime,creator/self,organizer/self,attendees(self)";

const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("base64url").slice(0, 8);
/** The same moment is written in more than one way. */
const moment = (value: unknown): string | number => nestedText(asRecord(value), ["date"]) || Date.parse(nestedText(asRecord(value), ["dateTime"])) || "";
const startsAt = (value: unknown): number => { const at = moment(value); return typeof at === "number" ? at : Date.parse(at); };
const place = (row: Row): string => digest(text(row.location));
/** Where it stands as far as somebody waits for it: another time, another place, or called off. */
export const standsAs = (row: Row): string => row.status === CALLED_OFF ? CALLED_OFF : digest([moment(row.start), moment(row.end), row.recurrence ?? null]) + place(row);
const isOwn = (row: Row): boolean => asRecord(row.organizer)?.self === true || asRecord(row.creator)?.self === true && !asList(row.attendees).some(guest => asRecord(guest)?.self === true);
/** When it is over. One that repeats goes on. */
const endOf = (row: Row): number | undefined => row.recurrence ? undefined : startsAt(row.end) || undefined;

async function list(ctx: CatalogAuthContext, http: CatalogHttp, query: Readonly<Record<string, string>>): Promise<Row[]> {
  const rows: Row[] = [];
  for (let page = "", pages = 0; pages < PAGES_MOST; pages += 1) {
    const { json } = await http.json(get(`${EVENTS}?${new URLSearchParams({ ...query, maxResults: "1000", fields: `nextPageToken,items(${FIELDS})`, ...(page ? { pageToken: page } : {}) })}`, bearer(ctx)));
    rows.push(...asList(json).flatMap(row => isRecord(row) && text(row.id) ? [row] : []));
    const next = text(asRecord(json)?.nextPageToken);
    if (!next) return rows;
    if (next === page) break;
    page = next;
  }
  throw new CatalogLiveError("provider", undefined, "Calendar pagination did not end");
}

const readCursor = (value: unknown): Cursor | undefined => isRecord(value) && typeof value.from === "string" && Number.isFinite(Date.parse(value.from)) && isRecord(value.seen) ? value as unknown as Cursor : undefined;

export const calendarThings: CatalogThings = {
  messages: [{ kind: CALENDAR_EVENT }],
  async read(ctx, http, { cursor, since, now }) {
    const before = readCursor(cursor), seen = new Map(Object.entries(before?.seen ?? {}).filter(([, [, end]]) => end === undefined || end > now.getTime())), told = new Map<string, { row: Row; made?: true }>();
    let from = before?.from ?? since;
    const toCome = () => list(ctx, http, { timeMin: now.toISOString() });
    const note = (row: Row, end = endOf(row)): void => { seen.set(text(row.id), end === undefined ? [standsAs(row)] : [standsAs(row), end]); };
    /** `gap`: it may have been there as the wait began, and what was done to it since is not known. */
    const became = (row: Row, gap: boolean, called_off: ReadonlySet<string>): void => {
      const id = text(row.id), was = seen.get(id)?.[0], series = text(row.recurringEventId), of_series = series ? seen.get(series)?.[0] : undefined, stands = standsAs(row);
      if (stands === was) return;
      if (stands === CALLED_OFF) {
        // One day of what repeats is called off by itself, or with all of it.
        if (was === undefined && (of_series === undefined || startsAt(row.originalStartTime) < now.getTime())) return;
        note(row, seen.get(id)?.[1]);
        if (!called_off.has(series)) told.set(id, { row });
        return;
      }
      if ((endOf(row) ?? Number.POSITIVE_INFINITY) < now.getTime()) return;
      note(row);
      if (was !== undefined) { told.set(id, { row }); return; }
      if (series) { if (moment(row.start) !== moment(row.originalStartTime) || of_series !== undefined && !of_series.endsWith(place(row))) told.set(id, { row }); return; }
      const made = !gap || Date.parse(text(row.created)) >= Date.parse(since);
      // What the person puts into their own calendar is no invitation.
      if (!made || !isOwn(row)) told.set(id, { row, ...(made ? { made: true } : {}) });
    };
    const takeIn = (rows: readonly Row[], gap: boolean): void => {
      const called_off = new Set(rows.flatMap(row => row.status === CALLED_OFF ? [text(row.id)] : []));
      for (const row of rows) {
        became(row, gap, called_off);
        const updated = text(row.updated);
        if (Date.parse(updated) > Date.parse(from)) from = updated;
      }
    };
    if (!before) for (const row of await toCome()) if (!(Date.parse(text(row.updated)) >= Date.parse(since))) note(row);
    try { takeIn(await list(ctx, http, { updatedMin: new Date(Date.parse(from) - LATE_MS).toISOString(), showDeleted: "true", orderBy: "updated" }), !before); }
    catch (error) {
      if (!before || !(error instanceof CatalogLiveError) || error.status !== 410) throw error;
      // Google no longer says what changed since then. What is there now is held against what was, and what is missing was called off.
      const rows = await toCome(), there = new Set(rows.map(row => text(row.id)));
      takeIn(rows, false);
      for (const [id, [stood]] of [...seen]) if (!there.has(id) && stood !== CALLED_OFF) became({ id, status: CALLED_OFF, updated: now.toISOString() }, false, new Set());
      if (Date.parse(from) < now.getTime() - LATE_MS) from = new Date(now.getTime() - LATE_MS).toISOString();
    }
    return {
      cursor: { from, seen: Object.fromEntries(seen) } satisfies Cursor,
      items: [...told].map(([id, { row, made }]) => item({ externalId: `gcal-${id}`, title: text(row.summary) || catalogFallback("catalog.fallback.untitled-event", undefined, ctx.locale), url: text(row.htmlLink) || undefined,
        occurredAt: text(row.updated) || now.toISOString(), message: { kind: CALENDAR_EVENT, id, revision: standsAs(row), ...(made ? { what: "made" } : {}) } })),
    };
  },
};
