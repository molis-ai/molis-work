import type { OAuthNetworkAnswer } from "./oauth-network.js";

type Times = { readonly date?: string; readonly dateTime?: string; readonly timeZone?: string };
export interface FakeEvent {
  readonly id: string; readonly summary?: string; readonly location?: string; readonly description?: string; readonly start?: Times; readonly end?: Times; readonly recurrence?: readonly string[];
  readonly recurringEventId?: string; readonly originalStartTime?: Times; readonly status?: "confirmed" | "cancelled"; readonly organizer?: object; readonly creator?: object; readonly attendees?: readonly object[];
}
/** The primary calendar as Google answers for it. `put`: an event is made or changed at that minute of the test's clock. */
export function calendarThings(at: (minutes: number) => string) {
  const events = new Map<string, FakeEvent & { created: string; updated: string }>();
  const world = {
    asked: [] as URLSearchParams[], /** Google says no more what changed before it. */ kept_from: "",
    put(minutes: number, event: FakeEvent) { const before = events.get(event.id); events.set(event.id, { status: "confirmed", ...before, ...event, created: before?.created ?? at(minutes), updated: at(minutes) }); },
    /** One that was deleted keeps little more than its name. */
    callOff(minutes: number, id: string) { const { created, recurringEventId, originalStartTime } = events.get(id)!; events.set(id, { id, status: "cancelled", created, updated: at(minutes), ...(recurringEventId ? { recurringEventId, originalStartTime } : {}) }); },
  };
  const answer: OAuthNetworkAnswer = url => {
    const { pathname, searchParams } = new URL(url), base = "/calendar/v3/calendars/primary";
    if (pathname === base) return Response.json({ id: "linwan@corner.example", summary: "linwan@corner.example" });
    if (pathname !== `${base}/events`) { const one = events.get(pathname.slice(`${base}/events/`.length)); return one ? Response.json(one) : Response.json({ error: { code: 404 } }, { status: 404 }); }
    world.asked.push(searchParams);
    const changed = searchParams.get("updatedMin"), to_come = searchParams.get("timeMin"), ends = (one: FakeEvent) => one.recurrence ? Infinity : Date.parse(one.end?.dateTime ?? one.end?.date ?? "");
    if (changed && Date.parse(changed) < Date.parse(world.kept_from)) return Response.json({ error: { code: 410, errors: [{ reason: "updatedMinTooLongAgo" }], message: "The requested minimum modification time lies too far in the past." } }, { status: 410 });
    const found = [...events.values()].filter(one => changed ? Date.parse(one.updated) >= Date.parse(changed) : one.status !== "cancelled" && ends(one) > Date.parse(to_come!)).sort((a, b) => Date.parse(a.updated) - Date.parse(b.updated));
    const start = Number(searchParams.get("pageToken") ?? 0), end = start + Math.min(Number(searchParams.get("maxResults")), 2);
    return Response.json({ items: found.slice(start, end), ...(end < found.length ? { nextPageToken: String(end) } : {}) });
  };
  return { world, answer };
}
