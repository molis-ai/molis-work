/** The Assistant waits for an event to be moved, and for an invitation, and goes on by itself (S-97, 120-4): the whole way through Google Calendar's real plugin; only Google's answers and the model's replies are written here. */
import assert from "node:assert/strict";
import test from "node:test";
import { keyOf, servicePluginOf, serviceWaits, waitsOn, watchFor } from "./fixtures/assistant-service-waits.js";
import { calendarThings } from "./fixtures/calendar-things.js";

test("S-97 120-4 an event is waited for until it is moved, whatever else is done to it; then an invitation is found among those that come", { timeout: 240_000 }, async t => {
  const began = Date.now(), at = (minutes: number) => new Date(began + minutes * 60_000).toISOString(), { world, answer } = calendarThings(at), judged: string[] = [], DAY = 24 * 60, now = () => (Date.now() - began) / 60_000;
  const theirs = { organizer: { email: "wang@venue.example" }, creator: { email: "wang@venue.example" }, attendees: [{ email: "linwan@corner.example", self: true, responseStatus: "needsAction" }] }, meets = (minutes: number) => ({ start: { dateTime: at(minutes) }, end: { dateTime: at(minutes + 60) } });
  let account = "";
  const c = await serviceWaits(t, servicePluginOf("google-calendar"), answer, [
    () => watchFor({ waits_for: "看场地改到别的时间", kind: "google_calendar_event", id: `${account}:venue` }), waitsOn("改期"), "等看场地改期。",
    watchFor({ waits_for: "签约的邀请", kind: "google_calendar_change" }), waitsOn("邀请"), "看场地改到了后天，再等签约的邀请。", "签约的邀请到了。",
  ], said => { judged.push(said); const words = said.includes("签约的邀请") ? "Calendar event: 签约" : "Calendar event: 看场地"; return { w1: said.includes(words) ? keyOf(said, words) ?? "none" : "none" }; });
  account = c.sign("google-calendar");
  world.put(-600, { id: "venue", summary: "看场地", ...meets(DAY), ...theirs });
  await c.say("看场地改期了告诉我，再等签约的邀请。");
  await c.stands(1, "waiting");
  // Somebody else answers, and its text is mended: nothing that is waited for.
  world.put(now(), { id: "venue", description: "带身份证", attendees: [...theirs.attendees, { email: "li@corner.example", responseStatus: "accepted" }] });
  await c.hear(); await c.quiet();
  assert.equal(judged.length, 0);
  world.put(now(), { id: "venue", ...meets(2 * DAY) });
  // Where it stands counts once Google says so twice.
  await c.hear(); await c.hear(); await c.quiet();
  await c.stands(2, "waiting");
  assert.equal(judged.length, 1);
  world.put(now(), { id: "lunch", summary: "午饭", ...meets(DAY), ...theirs }); world.put(now(), { id: "sign", summary: "签约", ...meets(5 * DAY), ...theirs });
  await c.hear(); await c.quiet();
  const { rounds } = await c.stands(3, "completed");
  assert.equal(rounds[2]!.turns.at(-1)!.text, "签约的邀请到了。");
  assert.deepEqual([judged.length, c.notices().filter(key => key.endsWith("cut-off"))], [2, []]);
});
