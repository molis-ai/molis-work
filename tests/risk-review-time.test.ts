import assert from "node:assert/strict";
import test from "node:test";
import { customAt, pickPreset, reviewPick } from "../plugins/native/risk/src/browser/calendar.js";

test("Risk review rejects a skipped local hour, preserves the selected occurrence of a repeated hour and schedules presets at 09:00", t => {
  const previous = process.env.TZ;
  process.env.TZ = "America/New_York";
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
  assert.equal(customAt("2027-03-14", "02:30"), null);
  assert.equal(customAt("2027-03-14", "03:30"), "2027-03-14T07:30:00.000Z");
  const repeated = "2027-11-07T06:30:00.000Z";
  assert.equal(customAt("2027-11-07", "01:30", repeated), repeated);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-03-11T23:31:00.000Z") });
  const pick = reviewPick(null);
  pick.time = "16:30";
  pickPreset(pick, 3);
  assert.deepEqual([pick.day, pick.time], ["2027-03-14", "09:00"]);
  assert.equal(customAt(pick.day, pick.time), "2027-03-14T13:00:00.000Z");
});
