import { createHash } from "node:crypto";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { catalogFallback } from "../../fallback-text.js";
import { asList, asRecord, bearer, CatalogLiveError, nestedText, text, type CatalogAuthContext, type CatalogHttp, type CatalogThings } from "../../http.js";
import { get, item } from "../../catalog-entry.js";

/**
 * What of the primary calendar can be waited for (S-97): one event, which is asked about by its name alone, and whatever becomes of the calendar: an invitation, another time or
 * place, an event that is called off. Google says only that something was changed, also as a guest answers or a text is mended, so it is remembered when and where each that is
 * to come is, and what is there is held against that.
 */
export const CALENDAR_EVENT = "google_calendar_event", CALENDAR_CHANGE = "google_calendar_change";
export type CalendarRow = Record<string, unknown>;
const EVENTS = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const FIELDS = "id,status,summary,htmlLink,created,updated,start,end,location,recurrence,recurringEventId,originalStartTime,creator/self,organizer/self,attendees(self)";
const DAY_MS = 86_400_000;
/** Google may list a change a little later than it is dated. */
const LATE_MS = 2 * 60_000;
/** How far ahead changes are heard of. */
const AHEAD_MS = 60 * DAY_MS;
const PAGES_MOST = 20;
export const CALLED_OFF = "cancelled";
export const isEventId = (name: string): boolean => /^[a-zA-Z0-9_-]{1,1024}$/u.test(name);

const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("base64url").slice(0, 8);
/** The same moment is written in more than one way. */
const moment = (value: unknown): string | number => nestedText(asRecord(value), ["date"]) || Date.parse(nestedText(asRecord(value), ["dateTime"])) || "";
const timeOf = (value: unknown): number => { const at = moment(value); return typeof at === "number" ? at : Date.parse(at); };
const dated = (row: CalendarRow, field: "created" | "updated"): number => Date.parse(text(row[field]));
const place = (row: CalendarRow): string => digest(text(row.location));
/** When and where it is, as far as somebody waits for it, or that it was called off. */
export const standsAs = (row: CalendarRow): string => row.status === CALLED_OFF ? CALLED_OFF : digest([moment(row.start), moment(row.end), row.recurrence ?? null]) + place(row);
/** The person put it there, and nobody invited them. */
const isOwn = (row: CalendarRow): boolean => asRecord(row.organizer)?.self === true || asRecord(row.creator)?.self === true && !asList(row.attendees).some(guest => asRecord(guest)?.self === true);

/** It repeats until some day or so many times (RFC 5545), and not for good. */
const hasEnd = (row: CalendarRow): boolean => asList(row.recurrence).some(rule => /^RRULE:(?:.*;)?(?:UNTIL|COUNT)=/u.test(text(rule)));

/** One day of what repeats goes by the name of all of it and that day. */
const seriesOf = (id: string): string | undefined => /^(.+)_\d{8}(?:T\d{6}Z)?$/u.exec(id)?.[1];
/** Where it was changed "from this day on", Google keeps the rest under a name of its own. */
const baseOf = (series: string): string => series.replace(/_R\d{8}(?:T\d{6})?$/u, "");

/** One event as it is now; a day of what repeats that is no more there with what there is instead. Nothing where there never was one. `ask`: nothing where Google knows none. */
export async function eventNow(ask: (id: string) => Promise<CalendarRow | undefined>, id: string): Promise<{ readonly row: CalendarRow; readonly series?: CalendarRow } | undefined> {
  const row = await ask(id), of = text(row?.recurringEventId) || seriesOf(id);
  if (row && (row.status !== CALLED_OFF || !of)) return { row };
  const series = of ? await ask(of) : undefined;
  return row || series ? { row: row ?? { id, status: CALLED_OFF, recurringEventId: of }, ...(series ? { series } : {}) } : undefined;
}

interface Cursor {
  /** When it was last asked, by Google's clock, and how far ahead what was there is known. */
  readonly looked: string;
  readonly until: string;
  /** When and where each was, and when it is over. */
  readonly seen: Readonly<Record<string, readonly [string, number]>>;
}
const readCursor = (value: unknown): Cursor | undefined => isRecord(value) && [value.looked, value.until].every(at => typeof at === "string" && Number.isFinite(Date.parse(at))) && isRecord(value.seen) ? value as unknown as Cursor : undefined;

/** `any`: that there are some is all that is asked. */
async function list(ctx: CatalogAuthContext, http: CatalogHttp, now: Date, query: Readonly<Record<string, string>>, any = false): Promise<{ rows: CalendarRow[]; at: number }> {
  const rows: CalendarRow[] = [];
  for (let page = "", pages = 0, at: number | undefined; pages < PAGES_MOST; pages += 1) {
    const { json, headers } = await http.json(get(`${EVENTS}?${new URLSearchParams({ ...query, maxResults: "250", fields: `nextPageToken,items(${any ? "id" : FIELDS})`, ...(page ? { pageToken: page } : {}) })}`, bearer(ctx)));
    at ??= Date.parse(headers.get("date") ?? "") || now.getTime();
    rows.push(...asList(json).filter(isRecord));
    const next = text(asRecord(json)?.nextPageToken);
    if (!next || any && rows.length) return { rows, at };
    if (next === page) break;
    page = next;
  }
  throw new CatalogLiveError("provider", undefined, "Calendar pagination did not end");
}
/** Each event, and each day of what repeats, from a day before then: a whole day is over at another moment in each place. */
const toCome = (ctx: CatalogAuthContext, http: CatalogHttp, now: Date, from: number) => list(ctx, http, now, { singleEvents: "true", orderBy: "startTime", timeMin: new Date(from - DAY_MS).toISOString(), timeMax: new Date(now.getTime() + AHEAD_MS).toISOString() });
const asking = (ctx: CatalogAuthContext, http: CatalogHttp) => async (id: string): Promise<CalendarRow | undefined> => {
  try { return asRecord((await http.json(get(`${EVENTS}/${id}?fields=${encodeURIComponent(FIELDS)}`, bearer(ctx)))).json) ?? undefined; }
  catch (error) { if (error instanceof CatalogLiveError && (error.status === 404 || error.status === 410)) return undefined; throw error; }
};

const changedSince = (ctx: CatalogAuthContext, http: CatalogHttp, now: Date, from: number, any = false) => list(ctx, http, now, { updatedMin: new Date(from).toISOString(), showDeleted: "true" }, any);

interface News { readonly id: string; readonly row: CalendarRow; readonly made?: boolean }
/** That day is as all of what repeats is. */
const follows = (row: CalendarRow, series: CalendarRow): boolean => moment(row.start) === moment(row.originalStartTime) && timeOf(row.end) - timeOf(row.start) === timeOf(series.end) - timeOf(series.start) && place(row) === place(series);
/** What became of the calendar, held against what was there. */
async function against(before: Cursor, rows: readonly CalendarRow[], asking_for: (id: string) => Promise<CalendarRow | undefined>): Promise<News[]> {
  const answers = new Map<string, Promise<CalendarRow | undefined>>(), ask = (id: string) => { const before = answers.get(id) ?? asking_for(id); answers.set(id, before); return before; };
  const remembered = new Set(Object.keys(before.seen).map(seriesOf)), looked = Date.parse(before.looked), there = new Set(rows.map(row => text(row.id))), lately = (row: CalendarRow, field: "created" | "updated") => dated(row, field) >= looked - LATE_MS, is_new = (row: CalendarRow) => lately(row, "created");
  type Change = { readonly id: string; readonly stood: string; readonly row?: CalendarRow; readonly fresh?: true };
  const groups = new Map<string, { series?: string; changes: Change[] }>(), note = (series: string | undefined, change: Change) => {
    const name = series ? baseOf(series) : change.id, group = groups.get(name) ?? { changes: [] };
    // What is there now goes by its name of now.
    const by = change.row && series ? series : group.series ?? series;
    groups.set(name, { ...(by ? { series: by } : {}), changes: [...group.changes, change] });
  };
  for (const row of rows) {
    const id = text(row.id), was = before.seen[id]?.[0], stands = standsAs(row);
    if (was === stands) continue;
    // What comes into view as time goes by was there all along, unless it was just brought forward; and what was over was not remembered.
    if (was === undefined && (timeOf(row.start) >= Date.parse(before.until) && !is_new(row) && (!!text(row.recurringEventId) || !lately(row, "updated")) || timeOf(row.end) <= looked)) continue;
    note(text(row.recurringEventId) || undefined, { id, stood: stands, row, ...(was === undefined ? { fresh: true } : {}) });
  }
  for (const [id, [stood, over]] of Object.entries(before.seen)) if (over > looked && !there.has(id)) note(seriesOf(id), { id, stood });
  const news: News[] = [];
  for (const { series, changes } of groups.values()) {
    // The same day at the same place by another name is no other meeting.
    const renamed = new Set<Change>();
    for (const gone of changes.filter(({ row }) => !row)) { const again = changes.find(one => one.fresh && !renamed.has(one) && one.stood === gone.stood); if (again) renamed.add(gone).add(again); }
    const left = changes.filter(change => !renamed.has(change)), all_new = left.every(({ fresh }) => fresh);
    if (all_new && left.every(({ row }) => isOwn(row!) && is_new(row!))) continue;
    // All of what repeats is told of once: where it was called off, is new, or days of it are another because it is another. Else each day was changed by itself, however many they are.
    const told = new Set<string>(), anew = new Set<string>(), once = (id: string, row: CalendarRow, made = false) => { if (!told.has(id)) news.push({ id, row, made }); told.add(id); };
    for (const { id, row, fresh } of left) {
      const of = left.length > 1 ? row ? text(row.recurringEventId) : seriesOf(id) : undefined, all = of ? await ask(of) : undefined;
      if (all && (all.status === CALLED_OFF || row && (lately(all, "updated") || all_new && !remembered.has(of!)) && follows(row, all))) { once(of!, all, all_new && is_new(all)); if (all.status === CALLED_OFF || fresh) anew.add(of!); }
      else if (row) once(id, row, !!fresh && is_new(row));
    }
    // A day that is no more there went with all of it where that was called off, or where its days go by other names now. Where all of it has an end since, the first of those behind it says so.
    const gone = left.filter(({ id, row }) => !row && ![seriesOf(id), series].some(of => of && anew.has(of))).sort((a, b) => before.seen[a.id]![1] - before.seen[b.id]![1]);
    const of_gone = gone.length > 1 ? seriesOf(gone[0]!.id) : undefined, repeats = of_gone ? await ask(of_gone) : undefined;
    const ended = !!repeats && lately(repeats, "updated") && hasEnd(repeats) && rows.every(row => text(row.recurringEventId) !== of_gone || timeOf(row.end) < before.seen[gone[0]!.id]![1]);
    for (const { id } of ended ? gone.slice(0, 1) : gone) once(id, await ask(id) ?? { id, status: CALLED_OFF });
  }
  return news;
}

export const calendarThings: CatalogThings = {
  messages: [{ kind: CALENDAR_EVENT, icon: "calendar", target: true, states: ["planned", CALLED_OFF], state_words: { planned: { key: "google-calendar.state.planned" }, [CALLED_OFF]: { key: "google-calendar.state.called-off" } } }, { kind: CALENDAR_CHANGE, icon: "calendar", settings: { kind: CALENDAR_CHANGE } }],
  async read(ctx, http, { cursor, since, settings, now }) {
    const ask = asking(ctx, http), untitled = catalogFallback("catalog.fallback.untitled-event", undefined, ctx.locale);
    /** `known`: it was not so then, whatever date Google gives it. */
    const shown = (kind: string, id: string, row: CalendarRow | undefined, made = false, known = 0) => item({ externalId: `gcal-${id}`, title: text(row?.summary) || untitled, url: text(row?.htmlLink) || undefined, occurredAt: row && dated(row, "updated") > known ? text(row.updated) : new Date(known || now.getTime()).toISOString(),
      message: { kind, id, ...(row ? { revision: standsAs(row) } : { what: "gone" as const, revision: "gone" }), ...(row && kind === CALENDAR_EVENT ? { state: row.status === CALLED_OFF ? CALLED_OFF : "planned" } : {}), ...(made ? { what: "made" as const } : {}) } });
    if (settings.kind !== CALENDAR_CHANGE) {
      const name = String(settings.target ?? ""), stood = isRecord(cursor) ? cursor.stood : undefined;
      // No such name leads anywhere: Google is not asked.
      if (!isEventId(name)) throw new CatalogLiveError("configuration");
      const found = await eventNow(ask, name), stands = found ? standsAs(found.row) : "gone";
      return { cursor: { stood: stands }, items: stands === stood ? [] : [shown(CALENDAR_EVENT, name, found?.row)] };
    }
    const before = readCursor(cursor), from = before ? Date.parse(before.looked) : now.getTime();
    let there_now = now;
    const keep = ({ rows, at }: { rows: readonly CalendarRow[]; at: number }): Cursor => ({ looked: new Date(at).toISOString(), until: new Date(there_now.getTime() + AHEAD_MS).toISOString(),
      seen: Object.fromEntries(rows.flatMap(row => timeOf(row.end) > at ? [[text(row.id), [standsAs(row), timeOf(row.end)] as const]] : [])) });
    const tell = ({ id, row, made }: News) => shown(CALENDAR_CHANGE, id, row, made, before ? from : Date.parse(since));
    if (!before) {
      // What was touched since the wait began may be another by now, and was not seen before. Google dates it by its own clock.
      const all = await toCome(ctx, http, now, from), began = Date.parse(since) - (now.getTime() - all.at), { until, seen } = keep({ ...all, rows: all.rows.filter(row => !(dated(row, "updated") >= began)) });
      const off = (await changedSince(ctx, http, now, began)).rows.filter(row => row.status === CALLED_OFF && !(dated(row, "created") >= began)), ids = new Set(off.map(row => text(row.id)));
      return { cursor: keep(all), items: [...await against({ looked: new Date(began).toISOString(), until, seen }, all.rows, ask), ...off.flatMap(row => ids.has(text(row.recurringEventId)) ? [] : [{ id: text(row.id), row }])].map(tell) };
    }
    try {
      const { rows, at } = await changedSince(ctx, http, now, from - LATE_MS, true);
      there_now = new Date(at);
      if (!rows.length) return { cursor: { ...before, looked: there_now.toISOString() } satisfies Cursor, items: [] };
    } catch (error) {
      // Google does not say what changed since so long ago: what is there is looked at all the same.
      if (!(error instanceof CatalogLiveError) || error.status !== 410) throw error;
    }
    const all = await toCome(ctx, http, there_now, from);
    return { cursor: keep(all), items: (await against(before, all.rows, ask)).map(tell) };
  },
};
