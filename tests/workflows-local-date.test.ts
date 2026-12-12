import assert from "node:assert/strict";
import test from "node:test";
import { applyFunctionRule, directHandoffLink, mapActionInput } from "@molis-ai/molis-work-plugin-workflows";

for (const { zone, instant, expected } of [
  { zone: "America/Los_Angeles", instant: "2026-08-30T20:00:00-07:00", expected: "2026-08-30" },
  { zone: "Asia/Shanghai", instant: "2026-08-31T07:00:00+08:00", expected: "2026-08-31" },
]) {
  test(`workflow action inputs and handoff templates use the local day in ${zone}`, t => {
    const previousZone = process.env.TZ;
    process.env.TZ = zone;
    t.after(() => {
      if (previousZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousZone;
    });

    const now = new Date(instant);
    const payload = { title: "Meeting", body: "Notes" };
    const actionInput = mapActionInput({
      ref: { capability_id: "fixture.schedule", provider_id: "fixture" },
      title: "Schedule",
      mapping: { scheduled_for: { from: "date" } },
    }, payload, now);
    const handoff = applyFunctionRule({ ...directHandoffLink(), title_template: "{date} {title}" }, payload, now);

    assert.deepEqual({ actionInput, title: handoff.title }, {
      actionInput: { scheduled_for: expected },
      title: `${expected} Meeting`,
    });
  });
}
