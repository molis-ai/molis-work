import assert from "node:assert/strict";
import test from "node:test";
import { OVERVIEW_REFRESH_ENTRY_KEY } from "@molis-ai/molis-work-contracts/platform/plugin";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createJellyPlugin } from "../plugins/native/jelly/src/plugin.js";
import { weekdaysInOrder, weekStart } from "../plugins/native/jelly/src/browser/util.js";

test("Jelly refuses to start without its database", async () => {
  await assert.rejects(async () => createJellyPlugin().start!({} as never),
    { code: "actions.unredeemed", text_key: "common.error.unavailable" });
});

function inZone(t: test.TestContext, zone: string): void {
  const was = process.env.TZ;
  process.env.TZ = zone;
  t.after(() => { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; });
}

/** Start Jelly with one open-ended series stored; returns the days its "is a series still running" check was asked about, and the roll it armed. */
async function startJelly(t: test.TestContext, nowIso: string) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(nowIso) });
  const askedDays: unknown[] = [], armed: { entry_key: string; due_at: string }[] = [];
  const database = {
    get: (_sql: string, parameters: unknown[] = []) => { askedDays.push(...parameters); return { found: 1 }; },
    all: () => [],
    transaction: async (check: () => unknown, run: (transaction: unknown) => unknown) => { await check(); return run({ all: () => [], get: () => undefined, run: () => undefined }); },
  };
  const due = { list: () => ({ items: [], next_cursor: null }), register: (entry: { entry_key: string; due_at: string }) => { armed.push(entry); }, cancel: () => undefined };
  const fixedVersions = {
    get: () => null,
    list: () => [],
    fix: async () => { throw new Error("unexpected fix"); },
    open: () => { throw new Error("unexpected open"); },
    readJson: async () => { throw new Error("unexpected readJson"); },
    matchesJson: () => false,
  };
  const context = { services: { database, due, fixedVersions, ui: { invalidate: () => undefined } }, requireGrant: () => undefined };
  await createJellyPlugin().start!(context as never);
  return { askedDays, armed };
}

for (const scene of [
  // 20:30 on Sep 1 in Los Angeles is already Sep 2 in UTC.
  { zone: "America/Los_Angeles", now: "2026-09-02T03:30:00.000Z", today: "2026-09-01", nextMidnight: "2026-09-02T07:00:00.000Z" },
  // 07:30 on Sep 2 in Shanghai is still Sep 1 in UTC.
  { zone: "Asia/Shanghai", now: "2026-09-01T23:30:00.000Z", today: "2026-09-02", nextMidnight: "2026-09-02T16:00:00.000Z" },
]) {
  test(`${scene.zone}: Jelly's "today" is the computer's date, and the series window rolls at its next midnight`, async t => {
    inZone(t, scene.zone);
    assert.notEqual(scene.now.slice(0, 10), scene.today, "the scene is one where the UTC date differs");
    const { askedDays, armed } = await startJelly(t, scene.now);
    assert.ok(askedDays.length > 0);
    for (const day of askedDays) assert.equal(day, scene.today);
    assert.deepEqual(armed, [{ entry_key: OVERVIEW_REFRESH_ENTRY_KEY, due_at: scene.nextMidnight }]);
  });
}

test("the calendar week starts on the UI language's first day: Sunday for en-US and ja, Monday for zh-CN", t => {
  inZone(t, "America/Los_Angeles");
  // 2026-09-30 is a Wednesday.
  for (const [locale, start, first] of [["en-US", "2026-09-27", 7], ["ja", "2026-09-27", 7], ["zh-CN", "2026-09-28", 1]] as const) {
    const restore = installTextForTest({ locale, packs: [] });
    try {
      assert.equal(weekStart("2026-09-30"), start, locale);
      assert.equal(weekStart(start), start, `${locale}: the first day is its own week's start`);
      const order = weekdaysInOrder();
      assert.equal(order[0], first, locale);
      assert.deepEqual([...order].sort(), [1, 2, 3, 4, 5, 6, 7], `${locale}: every weekday once`);
    } finally {
      restore();
    }
  }
});
