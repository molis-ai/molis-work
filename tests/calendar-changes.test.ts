/** What Google Calendar tells of for who waits (S-97, 120-4): an invitation, another time or place, and that an event was called off; and how an event reads. */
import assert from "node:assert/strict";
import test from "node:test";
import { type ActionCallContext, type ActionSubjectContext, serviceSubjectId } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { servicePluginOf } from "./fixtures/assistant-service-waits.js";
import { calendarThings } from "./fixtures/calendar-things.js";
import { catalogHome } from "./fixtures/catalog-source.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { openTestHome } from "./fixtures/test-home.js";

const began = Date.now(), at = (minutes: number) => new Date(began + minutes * 60_000).toISOString(), DAY = 24 * 60;
const meets = (minutes: number, hours = 1) => ({ start: { dateTime: at(minutes), timeZone: "Asia/Shanghai" }, end: { dateTime: at(minutes + hours * 60), timeZone: "Asia/Shanghai" } });
const theirs = { organizer: { email: "wang@venue.example" }, creator: { email: "wang@venue.example" }, attendees: [{ email: "linwan@corner.example", self: true, responseStatus: "needsAction" }, { email: "wang@venue.example", responseStatus: "accepted" }] };
const own = { organizer: { email: "linwan@corner.example", self: true }, creator: { email: "linwan@corner.example", self: true } };

test("S-97 120-4 the calendar tells of an invitation, of another time or place and of what was called off, and not of answers, other changes or what the person puts in", async t => {
  const { world, answer } = calendarThings(at), home = await catalogHome(t);
  home.answer(answer);
  const { connection_id } = withConnectorConnections(home.home, store => store.createToken({ serviceId: "google-calendar", displayName: "Work", token: "fixture-token" }));
  const source = await home.connected("google-calendar", connection_id, "google-calendar-things");
  let cursor: unknown = null;
  const pull = async () => { world.asked = []; const pulled = await source.told(cursor, at(-3)); cursor = pulled.cursor; return pulled.messages.map(message => [message!.id, message!.what ?? "changed"]); };
  world.put(-9_000, { id: "venue", summary: "看场地", location: "一号厅", ...meets(DAY), ...theirs });
  world.put(-9_000, { id: "weekly", summary: "周会", location: "小会议室", ...meets(-6 * DAY), recurrence: ["RRULE:FREQ=WEEKLY"], ...theirs });
  world.put(-9_000, { id: "review", summary: "评审", ...meets(2 * DAY), ...theirs });
  world.put(-9_000, { id: "past", summary: "去年的", ...meets(-900), ...theirs });
  world.put(-9_000, { id: "mine", summary: "写合同", ...meets(3 * DAY), ...own });
  world.put(-1, { id: "just-in", summary: "新邀请", ...meets(4 * DAY), ...theirs });
  assert.deepEqual(await pull(), [["just-in", "made"]], "what was there is no news");
  assert.deepEqual(await pull(), []);
  // Somebody answers, its text is mended, the same moment is written another way; the person puts one in and is late for another.
  world.put(1, { id: "venue", description: "带身份证", attendees: [...theirs.attendees, { email: "li@corner.example", responseStatus: "declined" }], start: { dateTime: at(DAY).replace("Z", "+00:00") } });
  world.put(1, { id: "lunch", summary: "午饭", ...meets(DAY), ...own });
  world.put(1, { id: "past", location: "二号厅" });
  assert.deepEqual(await pull(), []);
  world.put(2, { id: "venue", ...meets(DAY + 60) }); world.put(2, { id: "mine", location: "家里" }); world.put(2, { id: "invited", summary: "签约", ...meets(5 * DAY), ...theirs });
  assert.deepEqual(await pull(), [["venue", "changed"], ["mine", "changed"], ["invited", "made"]]);
  // One day of what repeats: another time, another room, called off; one that is only answered is as it was.
  const day = (weeks: number) => ({ recurringEventId: "weekly", originalStartTime: { dateTime: at((weeks * 7 - 6) * DAY) }, summary: "周会", location: "小会议室", ...meets((weeks * 7 - 6) * DAY), ...theirs });
  world.put(3, { id: "weekly_1", ...day(1), ...meets(DAY + 90) }); world.put(3, { id: "weekly_2", ...day(2), location: "大会议室" }); world.put(3, { id: "weekly_3", ...day(3) }); world.put(3, { id: "weekly_4", ...day(4) }); world.callOff(3, "weekly_4");
  assert.deepEqual(await pull(), [["weekly_1", "changed"], ["weekly_2", "changed"], ["weekly_4", "changed"]]);
  // Back to where it was is another change; and an invitation that was called off before anybody heard of it is none.
  world.put(4, { id: "venue", ...meets(DAY) }); world.put(4, { id: "brief", summary: "临时", ...meets(DAY), ...theirs }); world.callOff(4, "brief"); world.callOff(4, "invited");
  assert.deepEqual(await pull(), [["venue", "changed"], ["invited", "changed"]]);
  world.callOff(5, "weekly"); world.callOff(5, "weekly_1");
  assert.deepEqual(await pull(), [["weekly", "changed"]], "all of it, and not day by day");
  assert.deepEqual(world.asked.filter(query => !query.has("pageToken")).map(query => [query.has("updatedMin"), query.has("timeMin")]), [[true, false]], "the calendar is not read again each time");
  // Away for weeks: Google no longer says what changed, so what is there is held against what was.
  world.put(6, { id: "review", ...meets(6 * DAY) }); world.callOff(6, "just-in"); world.put(6, { id: "new", summary: "续约", ...meets(7 * DAY), ...theirs });
  world.kept_from = at(50_000);
  assert.deepEqual(await pull(), [["review", "changed"], ["new", "made"], ["just-in", "changed"]]);
  world.kept_from = "";
  assert.deepEqual(await pull(), []);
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
  await assert.rejects(read("nobody"), { code: "service.not_found" });
});
