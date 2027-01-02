import type { OAuthNetworkAnswer } from "./oauth-network.js";

type Times = { readonly date?: string; readonly dateTime?: string; readonly timeZone?: string };
export interface FakeEvent {
  readonly id: string; readonly summary?: string; readonly location?: string; readonly description?: string; readonly start?: Times; readonly end?: Times; /** It repeats after so many days. */ readonly every?: number; /** So many times and no more. */ readonly times?: number;
  readonly organizer?: object; readonly creator?: object; readonly attendees?: readonly object[];
}
type Kept = FakeEvent & { readonly status: string; readonly created: string; readonly updated: string; readonly recurringEventId?: string; readonly originalStartTime?: Times };
const DAY = 86_400_000, timeOf = (times: Times | undefined): number => Date.parse(times?.dateTime ?? times?.date ?? "");
const stamp = (at: number, whole_day: boolean) => whole_day ? new Date(at).toISOString().slice(0, 10).replaceAll("-", "") : new Date(at).toISOString().replace(/\.\d+Z$/u, "Z").replaceAll(/[-:]/gu, "");

/** The primary calendar as Google answers for it. `put`: an event is made or changed at that minute of the test's clock. */
export function calendarThings(at: (minutes: number) => string, clock: () => number = Date.now) {
  const events = new Map<string, Kept>();
  const days = (series: Kept, until: number): Kept[] => {
    const found: Kept[] = [], first = timeOf(series.start), { every: _every, times = Infinity, ...rest } = series, whole_day = !!series.start?.date;
    for (let n = 0; n < times && first + n * series.every! * DAY < until; n += 1) {
      const moved = (times: Times): Times => whole_day ? { date: new Date(timeOf(times) + n * series.every! * DAY).toISOString().slice(0, 10) } : { ...times, dateTime: new Date(timeOf(times) + n * series.every! * DAY).toISOString() };
      const id = `${series.id}_${stamp(first + n * series.every! * DAY, whole_day)}`;
      found.push(events.get(id) ?? { ...rest, id, recurringEventId: series.id, start: moved(series.start!), end: moved(series.end!), originalStartTime: moved(series.start!) });
    }
    return found;
  };
  const expanded = (until: number) => [...events.values()].flatMap(one => one.every ? one.status === "cancelled" ? [] : days(one, until) : one.recurringEventId && events.get(one.recurringEventId) ? [] : [one]);
  const find = (id: string) => events.get(id) ?? expanded(clock() + 400 * DAY).find(one => one.id === id);
  const world = {
    asked: [] as URLSearchParams[], /** Google says no more what changed before it. */ kept_from: "",
    /** The id of that day of what repeats, as it is now. */
    day: (series: string, n: number) => days(events.get(series)!, clock() + 400 * DAY)[n]!.id,
    put(minutes: number, event: FakeEvent & { readonly recurringEventId?: string; readonly originalStartTime?: Times }) { const before = find(event.id); events.set(event.id, { ...before, ...event, status: "confirmed", created: before?.created ?? at(minutes), updated: at(minutes) }); },
    /** One that was deleted keeps little more than its name. */
    callOff(minutes: number, id: string) { const { created, recurringEventId, originalStartTime, every } = find(id)!; events.set(id, { id, status: "cancelled", created, updated: at(minutes), ...(every ? { every } : {}), ...(recurringEventId ? { recurringEventId, originalStartTime } : {}) }); },
  };
  const said = ({ every, times, ...one }: Kept) => ({ ...one, ...(every ? { recurrence: [`RRULE:FREQ=DAILY;INTERVAL=${every}${times ? `;COUNT=${times}` : ""}`] } : {}) }), headers = () => ({ date: new Date(clock()).toUTCString() });
  const answer: OAuthNetworkAnswer = url => {
    const { pathname, searchParams } = new URL(url), base = "/calendar/v3/calendars/primary";
    if (pathname === base) return Response.json({ id: "linwan@corner.example", summary: "linwan@corner.example" });
    if (pathname !== `${base}/events`) { const one = find(pathname.slice(`${base}/events/`.length)); return one ? Response.json(said(one)) : Response.json({ error: { code: 404 } }, { status: 404 }); }
    world.asked.push(searchParams);
    const changed = searchParams.get("updatedMin"), from = Date.parse(searchParams.get("timeMin") ?? ""), until = Date.parse(searchParams.get("timeMax") ?? "");
    if (changed && Date.parse(changed) < Date.parse(world.kept_from)) return Response.json({ error: { code: 410, errors: [{ reason: "updatedMinTooLongAgo" }], message: "The requested minimum modification time lies too far in the past." } }, { status: 410 });
    const found = changed ? [...events.values()].filter(one => Date.parse(one.updated) >= Date.parse(changed)) : expanded(until).filter(one => one.status !== "cancelled" && timeOf(one.end) > from && timeOf(one.start) < until).sort((a, b) => timeOf(a.start) - timeOf(b.start));
    const start = Number(searchParams.get("pageToken") ?? 0), end = start + Math.min(Number(searchParams.get("maxResults")), 7);
    return Response.json({ items: found.slice(start, end).map(said), ...(end < found.length ? { nextPageToken: String(end) } : {}) }, { headers: headers() });
  };
  return { world, answer };
}
