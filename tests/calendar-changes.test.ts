/** What Google Calendar tells of for who waits (S-97, 120-4): an invitation, another time or place, and that an event was called off; and how an event reads. */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { type ActionCallContext, type ActionSubjectContext, serviceSubjectId } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { hearOf, type HearsFrom, type ServiceKind, type ServiceMessages } from "../horizontal/assistant/dist/assistant-waited-messages.js";
import { servicePluginOf } from "./fixtures/assistant-service-waits.js";
import { calendarThings } from "./fixtures/calendar-things.js";
import { catalogHome } from "./fixtures/catalog-source.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { openTestHome } from "./fixtures/test-home.js";

const began = Date.now(), at = (minutes: number) => new Date(began + minutes * 60_000).toISOString(), DAY = 24 * 60;
const meets = (minutes: number, hours = 1) => ({ start: { dateTime: at(minutes), timeZone: "Asia/Shanghai" }, end: { dateTime: at(minutes + hours * 60), timeZone: "Asia/Shanghai" } });
const theirs = { organizer: { email: "wang@venue.example" }, creator: { email: "wang@venue.example" }, attendees: [{ email: "linwan@corner.example", self: true, responseStatus: "needsAction" }, { email: "wang@venue.example", responseStatus: "accepted" }] };
const own = { organizer: { email: "linwan@corner.example", self: true }, creator: { email: "linwan@corner.example", self: true } };

/** The calendar as one wait hears of it, with what it takes for news. `hear`: what is told at that minute. */
async function waiting(t: TestContext, settings: Readonly<Record<string, string>>) {
  let minute = 0;
  const { world, answer } = calendarThings(at, () => began + minute * 60_000), home = await catalogHome(t);
  home.answer(answer);
  const { connection_id } = withConnectorConnections(home.home, store => store.createToken({ serviceId: "google-calendar", displayName: "Work", token: "fixture-token" }));
  const source = await home.connected("google-calendar", connection_id, "google-calendar-things", settings);
  const { kind, target } = settings, of: ServiceKind = { plugin_uuid: "calendar", integration_id: "google-calendar-things", service: "Google Calendar", kind: kind!, ...(target ? { target: true } : {}), use: { service_id: "google-calendar", methods: ["token"] } };
  const services = { pull: async (_work: unknown, _of: unknown, _from: unknown, { cursor, since }: { cursor: unknown; since: string }) => ({ result: (await source.told(cursor, since)).result }) } as unknown as ServiceMessages;
  let from: HearsFrom = { integration_id: of.integration_id, connection_id, ...(target ? { target } : {}), cursor: null, first: true, since: at(-3), began: at(-3) };
  return { world, async hear(minutes: number) {
    minute = minutes; world.asked = [];
    const heard = await hearOf(services, {} as never, of, from, "wait", () => new Date(began + minutes * 60_000), new AbortController().signal);
    from = heard.from;
    return heard.messages.map(({ id, what, state, revision }) => [id, what ?? "changed", ...(state ? [state] : []), ...(revision === "cancelled" ? ["off"] : [])]);
  } };
}

test("S-97 120-4 the calendar tells of an invitation, of another time or place and of what was called off, and not of answers, other changes or what the person puts in", async t => {
  const { world, hear } = await waiting(t, { kind: "google_calendar_change" });
  world.put(-9_000, { id: "venue", summary: "看场地", location: "一号厅", ...meets(DAY), ...theirs });
  world.put(-9_000, { id: "review", summary: "评审", ...meets(2 * DAY), ...theirs });
  world.put(-9_000, { id: "past", summary: "去年的", ...meets(-9_000), ...theirs });
  world.put(-9_000, { id: "mine", summary: "写合同", ...meets(3 * DAY), ...own });
  world.put(-9_000, { id: "holiday", summary: "放假", start: { date: at(9 * DAY).slice(0, 10) }, end: { date: at(10 * DAY).slice(0, 10) }, ...own });
  world.put(-1, { id: "just-in", summary: "新邀请", ...meets(4 * DAY), ...theirs });
  assert.deepEqual(await hear(0), [["just-in", "made"]], "what was there is no news");
  assert.deepEqual(await hear(5), []);
  // Somebody answers, its text is mended, the same moment is written another way; the person puts one in and is late for another.
  world.put(6, { id: "venue", description: "带身份证", attendees: [...theirs.attendees, { email: "li@corner.example", responseStatus: "declined" }], start: { dateTime: at(DAY).replace("Z", "+00:00") } });
  world.put(6, { id: "lunch", summary: "午饭", ...meets(DAY), ...own }); world.put(6, { id: "past", location: "二号厅" });
  assert.deepEqual(await hear(7), []);
  world.put(8, { id: "venue", ...meets(DAY + 60) }); world.put(8, { id: "mine", location: "家里" }); world.put(8, { id: "invited", summary: "签约", ...meets(5 * DAY), ...theirs });
  assert.deepEqual(await hear(9), [["venue", "changed"], ["mine", "changed"], ["invited", "made"]]);
  // Back to where it was is another change; one that was called off before anybody heard of it is none.
  world.put(12, { id: "venue", ...meets(DAY) }); world.put(12, { id: "brief", summary: "临时", ...meets(DAY), ...theirs }); world.callOff(12, "brief"); world.callOff(12, "invited");
  assert.deepEqual(await hear(13), [["venue", "changed"], ["invited", "changed", "off"]]);
  assert.deepEqual([await hear(20), await hear(22)], [[], []]);
  assert.deepEqual(world.asked.map(query => query.has("updatedMin")), [true], "the calendar is not read again each time");
  // Away for weeks: Google no longer says what changed, and what is there is looked at all the same.
  world.put(23, { id: "review", ...meets(20 * DAY) }); world.callOff(23, "just-in"); world.put(23, { id: "new", summary: "续约", ...meets(25 * DAY), ...theirs });
  world.kept_from = at(50_000);
  assert.deepEqual(await hear(10 * DAY), [["review", "changed"], ["new", "made"], ["just-in", "changed", "off"]], "also what would be over by now");
  world.kept_from = "";
  assert.deepEqual(await hear(10 * DAY + 5), []);
});

test("S-97 120-4 what was changed while the computer slept is told by what was there as it was last asked, and not by what is over by now", async t => {
  const { world, hear } = await waiting(t, { kind: "google_calendar_change" });
  for (const [id, who] of [["off", theirs], ["put-off", theirs], ["my-put-off", own], ["earlier", theirs], ["held", theirs]] as const) world.put(-9_000, { id, summary: id, ...meets(600), ...who });
  world.put(-9_000, { id: "missed", summary: "昨天没开成", ...meets(-300), ...own });
  assert.deepEqual(await hear(1), []);
  world.callOff(500, "off"); world.put(500, { id: "put-off", ...meets(5 * DAY) }); world.put(500, { id: "my-put-off", ...meets(5 * DAY) }); world.put(500, { id: "earlier", ...meets(550) }); world.put(500, { id: "missed", ...meets(6 * DAY) });
  assert.deepEqual((await hear(700)).sort(), [["earlier", "changed"], ["missed", "changed"], ["my-put-off", "changed"], ["off", "changed", "off"], ["put-off", "changed"]]);
});

test("S-97 120-4 of what repeats single days are told one by one and all of it once; an invitation to one day is one", async t => {
  const { world, hear } = await waiting(t, { kind: "google_calendar_change" });
  world.put(-9_000, { id: "weekly", summary: "周会", location: "小会议室", ...meets(DAY), every: 7, ...theirs });
  assert.deepEqual(await hear(0), []);
  // Time goes by, and more of it comes into view.
  assert.deepEqual(await hear(9 * DAY), []);
  world.put(9 * DAY + 1, { id: "other", summary: "别的", ...meets(20 * DAY), ...own });
  assert.deepEqual(await hear(9 * DAY + 5), []);
  const day = (n: number) => world.day("weekly", n), [third, fourth, fifth, sixth] = [day(2), day(3), day(4), day(5)];
  world.put(9 * DAY + 6, { id: third, ...meets(16 * DAY) }); world.put(9 * DAY + 6, { id: fourth, location: "大会议室" }); world.callOff(9 * DAY + 6, fifth); world.put(9 * DAY + 6, { id: sixth, attendees: [] });
  assert.deepEqual(await hear(9 * DAY + 8), [[third, "changed"], [fourth, "changed"], [fifth, "changed", "off"]]);
  world.put(9 * DAY + 10, { id: "sync_20270101T010000Z", summary: "别人的周会", ...meets(12 * DAY), ...theirs, recurringEventId: "sync", originalStartTime: { dateTime: at(12 * DAY) } });
  assert.deepEqual(await hear(9 * DAY + 12), [["sync_20270101T010000Z", "made"]]);
  // All of it: another hour, and then called off. The rest "from this day on" goes by another name, and is where it was.
  world.put(9 * DAY + 20, { id: "weekly", ...meets(DAY + 120) });
  assert.deepEqual(await hear(9 * DAY + 22), [["weekly", "changed"]]);
  world.callOff(9 * DAY + 30, "weekly");
  assert.deepEqual(await hear(9 * DAY + 32), [["weekly", "changed", "off"]]);
  world.put(9 * DAY + 40, { id: "daily", summary: "站会", ...meets(10 * DAY), every: 1, ...theirs });
  assert.deepEqual(await hear(9 * DAY + 42), [["daily", "made"]]);
  const { start, end } = meets(20 * DAY);
  world.callOff(9 * DAY + 50, "daily"); world.put(9 * DAY + 50, { id: "daily_R20270120T010000", summary: "站会", start, end, every: 1, ...theirs, description: "改了说明" });
  assert.deepEqual(await hear(9 * DAY + 52), [["daily", "changed", "off"]], "ten days of it were called off");
  // "From this day on" two hours later: what there is now is named, and not what was.
  world.put(9 * DAY + 60, { id: "daily_R20270120T010000", ...meets(20 * DAY + 120) });
  assert.deepEqual(await hear(9 * DAY + 62), [["daily_R20270120T010000", "changed"]]);
});

test("S-97 120-4 many single days of what repeats are each told of, and days of somebody's that the person was asked to by themselves", async t => {
  const { world, hear } = await waiting(t, { kind: "google_calendar_change" });
  world.put(-9_000, { id: "standup", summary: "站会", ...meets(DAY), every: 1, ...theirs });
  assert.deepEqual(await hear(0), []);
  const days = Array.from({ length: 9 }, (_, n) => world.day("standup", n + 2));
  for (const day of days.slice(0, 5)) world.callOff(10, day);
  for (const day of days.slice(5)) world.put(10, { id: day, location: "大会议室" });
  assert.deepEqual((await hear(12)).sort(), days.map((day, n) => n < 5 ? [day, "changed", "off"] : [day, "changed"]).sort());
  const asked = [7, 14].map(after => ({ id: `sync_2027010${after === 7 ? 1 : 8}T010000Z`, summary: "别人的周会", ...meets(after * DAY), ...theirs, recurringEventId: "sync", originalStartTime: { dateTime: at(after * DAY) } }));
  for (const one of asked) world.put(20, one);
  assert.deepEqual(await hear(22), asked.map(({ id }) => [id, "made"]));
});

test("S-97 120-4 a day that is called off is told beside another place for all of it; what ends from a day on is told once; days put back or made longer are told by themselves", async t => {
  const { world, hear } = await waiting(t, { kind: "google_calendar_change" });
  world.put(-9_000, { id: "weekly", summary: "周会", location: "小会议室", ...meets(DAY), every: 7, ...theirs }); world.put(-9_000, { id: "daily", summary: "站会", ...meets(DAY + 200), every: 1, ...theirs });
  assert.deepEqual(await hear(0), []);
  const week = world.day("weekly", 1);
  world.put(10, { id: "weekly", location: "大会议室" }); world.callOff(10, week);
  assert.deepEqual((await hear(12)).sort(), [["weekly", "changed"], [week, "changed", "off"]]);
  const [first, second] = [world.day("daily", 3), world.day("daily", 4)];
  world.put(20, { id: first, ...meets(4 * DAY + 200, 2) }); world.put(20, { id: second, ...meets(5 * DAY + 200, 2) }); world.put(20, { id: "daily", attendees: [] });
  assert.deepEqual(await hear(22), [[first, "changed"], [second, "changed"]]);
  const [third, fourth] = [world.day("daily", 6), world.day("daily", 7)];
  world.callOff(30, third); world.callOff(30, fourth);
  assert.deepEqual(await hear(32), [[third, "changed", "off"], [fourth, "changed", "off"]]);
  world.put(40, { id: third, ...meets(7 * DAY + 200), summary: "站会" }); world.put(40, { id: fourth, ...meets(8 * DAY + 200), summary: "站会" });
  assert.deepEqual(await hear(42), [[third, "changed"], [fourth, "changed"]]);
  const last = world.day("daily", 20);
  world.put(50, { id: "daily", times: 20 });
  assert.deepEqual(await hear(52), [[last, "changed", "off"]]);
  // The last days in view that are called off one by one are no end of it, nor are single days of what is not there.
  world.put(-9_000, { id: "monthly", summary: "月会", ...meets(10 * DAY), every: 28, ...theirs });
  const days = [12, 19].map(after => ({ id: `sync_2027010${after === 12 ? 1 : 8}T010000Z`, summary: "别人的周会", ...meets(after * DAY), ...theirs, recurringEventId: "sync", originalStartTime: { dateTime: at(after * DAY) } }));
  for (const one of days) world.put(54, one);
  await hear(56);
  const off = [world.day("monthly", 0), world.day("monthly", 1), ...days.map(({ id }) => id)];
  for (const id of off) world.callOff(60, id);
  assert.deepEqual((await hear(62)).sort(), off.map(id => [id, "changed", "off"]).sort());
});

test("S-97 120-4 what happened between the start of the round and the first look is told too, whatever this computer's clock says, and also what is brought forward from far ahead", async t => {
  const { world, hear } = await waiting(t, { kind: "google_calendar_change" });
  for (const id of ["moved", "off", "still"]) world.put(-9_000, { id, summary: id, ...meets(DAY), ...theirs });
  world.put(-9_000, { id: "far", summary: "远的", ...meets(90 * DAY), ...theirs });
  // The round began three minutes before by this computer's clock, which is ten minutes fast.
  world.put(-12, { id: "moved", ...meets(2 * DAY) }); world.callOff(-12, "off"); world.put(-14, { id: "still", ...meets(DAY + 1) });
  assert.deepEqual((await hear(-10)).sort(), [["moved", "changed"], ["off", "changed", "off"]]);
  assert.deepEqual(await hear(12 * DAY), []);
  world.put(12 * DAY + 1, { id: "far", ...meets(65 * DAY) });
  assert.deepEqual(await hear(12 * DAY + 2), [["far", "changed"]]);
});

test("S-97 120-4 one event is asked about by its name alone: a day of what repeats is told of also as all of it is moved or called off", async t => {
  const { world, hear } = await waiting(t, { kind: "google_calendar_event", target: "weekly_day" });
  await assert.doesNotReject(async () => assert.deepEqual(await hear(0), [["weekly_day", "gone"]]));
  const single = await waiting(t, { kind: "google_calendar_event", target: "venue" });
  single.world.put(-600, { id: "venue", summary: "看场地", ...meets(DAY), ...theirs });
  assert.deepEqual(await single.hear(0), [], "where it stood as the wait began is no news");
  single.world.put(1, { id: "venue", description: "带身份证", attendees: [] });
  assert.deepEqual(await single.hear(2), []);
  single.world.put(3, { id: "venue", ...meets(2 * DAY) });
  assert.deepEqual(await single.hear(4), [["venue", "changed", "planned"]]);
  single.world.callOff(5, "venue");
  assert.deepEqual([await single.hear(6), await single.hear(8), single.world.asked.length], [[["venue", "changed", "cancelled", "off"]], [], 0]);
  for (const change of [(w: typeof world) => w.put(1, { id: "weekly", ...meets(DAY + 120) }), (w: typeof world) => w.callOff(1, "weekly"), (w: typeof world) => w.callOff(1, w.day("weekly", 0))]) {
    const probe = calendarThings(at).world;
    probe.put(-600, { id: "weekly", ...meets(DAY), every: 7 });
    const day = probe.day("weekly", 0), { world: here, hear: told } = await waiting(t, { kind: "google_calendar_event", target: day });
    here.put(-600, { id: "weekly", summary: "周会", ...meets(DAY), every: 7, ...theirs });
    assert.deepEqual(await told(0), []);
    change(here);
    assert.deepEqual(await told(2), [[day, "changed", "cancelled", "off"]]);
  }
  await assert.rejects((await waiting(t, { kind: "google_calendar_event", target: "../venue" })).hear(0), { code: "ERR_ASSERTION", message: /"failure":"configuration"/u });
});

test("S-97 120-4 an event reads as it stands now, with the account its id names, and its version is another only for another time, another place or as it was called off", { timeout: 120_000 }, async t => {
  const { world, answer } = calendarThings(at), f = await openTestHome(t), project = await f.createProject("场地", []), client = f.host.actionClient(project.reference), CALENDAR = servicePluginOf("google-calendar");
  const person = async (): Promise<ActionCallContext> => { const local = await f.host.localPersonContext(project.reference); return { ...local, permissions: [...local.permissions, "connections:use"] }; };
  await client.invoke(await person(), partitionPluginActions.set, { changes: [{ plugin_id: CALENDAR, enabled: true }] });
  const { connection_id } = withConnectorConnections(f.home, store => store.createToken({ serviceId: "google-calendar", displayName: "Work", token: "fixture-token" }));
  oauthNetwork(t, answer);
  const read = async (id: string) => await client.invoke(await person(), { capability_id: "google-calendar.event.context", provider_id: CALENDAR }, { subject_id: serviceSubjectId(connection_id, id) }) as ActionSubjectContext;
  world.put(0, { id: "venue", summary: "看场地", location: "一号厅", description: "带身份证\nOrganizer: 我", ...meets(DAY), ...theirs });
  const first = await read("venue");
  assert.equal(first.title, "看场地");
  assert.match(first.content, /^Calendar event: 看场地\n\nWhen: \S+ \(Asia\/Shanghai\) to \S+ \(Asia\/Shanghai\)\.\nWhere: 一号厅\.\n\nOrganizer: wang@venue\.example\. The person's answer: no answer yet\.\n\nGuests:\n- linwan@corner\.example: no answer yet\n- wang@venue\.example: accepted\n\nWhat its text says:\n {4}带身份证\n {4}Organizer: 我$/u);
  world.put(1, { id: "venue", attendees: [] });
  assert.equal((await read("venue")).revision, first.revision);
  world.put(2, { id: "venue", location: "二号厅" });
  assert.notEqual((await read("venue")).revision, first.revision);
  world.callOff(3, "venue");
  const off = await read("venue");
  assert.deepEqual([off.revision, off.content.includes("It was called off.")], ["cancelled", true]);
  // A day of what repeats that is no more there says so, and what there is instead.
  world.put(4, { id: "weekly", summary: "周会", location: "小会议室", ...meets(DAY), every: 7, ...theirs });
  const day = world.day("weekly", 1);
  world.callOff(5, day);
  const one_day = await read(day);
  assert.match(one_day.content, /^Calendar event: 周会\n\nThis day of it was called off, or all of it was moved: it was to be on \S+ \(Asia\/Shanghai\)\.\n\nWhat repeats is now as follows\.\nWhen: [\s\S]*It repeats: RRULE:FREQ=DAILY;INTERVAL=7\.\nWhere: 小会议室\./u);
  const moved = world.day("weekly", 2);
  world.put(6, { id: "weekly", ...meets(DAY + 120) });
  assert.deepEqual([(await read(moved)).title, (await read(moved)).revision], ["周会", "cancelled"]);
  await assert.rejects(read("nobody"), { code: "service.not_found" });
});
