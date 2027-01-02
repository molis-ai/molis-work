import assert from "node:assert/strict";
import test from "node:test";
import { OVERVIEW_REFRESH_ENTRY_KEY } from "@molis-ai/molis-work-contracts/platform/plugin";
import { installTextForTest, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createJellyPlugin } from "../plugins/native/jelly/src/plugin.js";
import type { JellyPage } from "../plugins/native/jelly/src/browser/events.js";
import type { JellyState } from "../plugins/native/jelly/src/browser/util.js";

(globalThis as Record<string, unknown>).t ??= uiText;
const { bindPageEvents } = await import("../plugins/native/jelly/src/browser/events.js");
const { weekStart } = await import("../plugins/native/jelly/src/browser/util.js");
const { period } = await import("../plugins/native/jelly/src/browser/views.js");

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
    transaction: async (run: (transaction: unknown) => unknown) => { return run({ all: () => [], get: () => undefined, run: () => undefined }); },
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
  for (const [locale, start] of [["en-US", "2026-09-27"], ["ja", "2026-09-27"], ["zh-CN", "2026-09-28"]] as const) {
    const restore = installTextForTest({ locale, packs: [] });
    try {
      assert.equal(weekStart("2026-09-30"), start, locale);
      assert.equal(weekStart(start), start, `${locale}: the first day is its own week's start`);
    } finally {
      restore();
    }
  }
});

test("JPRV-01 switching Jelly views follows the selected day across weeks, months and years", async t => {
  inZone(t, "America/Los_Angeles");
  for (const locale of ["en-US", "zh-CN", "ja"]) {
    const restore = installTextForTest({ locale, packs: [] });
    try {
      const state = { mode: "month", anchor: "2026-12-01", selected: "2026-12-01" } as JellyState;
      class Calendar extends EventTarget {
        querySelector() { return null; }
        target = "";
        dataset: Record<string, string> = {};
        closest(selector: string) { return selector === this.target ? this : null; }
      }
      const view = new Calendar();
      let pending: unknown;
      bindPageEvents({ state, view: view as unknown as HTMLElement, run: task => { pending = task(); },
        show: async change => { change(); } } as JellyPage);
      const click = async (target: string, dataset: Record<string, string>) => {
        view.target = target;
        view.dataset = dataset;
        view.dispatchEvent(new Event("click"));
        await pending;
      };
      for (const day of ["2026-12-27", "2027-01-01"]) {
        await click("[data-jelly-day]", { jellyDay: day });
        await click("[data-jelly-mode]", { jellyMode: "week" });
        assert.equal(state.selected, day);
        assert.ok(period(state).start <= day && day <= period(state).end, day + " missing from week");
        await click("[data-jelly-mode]", { jellyMode: "list" });
        assert.deepEqual(period(state), { start: day, end: day === "2026-12-27" ? "2027-01-09" : "2027-01-14" });
        await click("[data-jelly-mode]", { jellyMode: "month" });
        assert.equal(state.anchor.slice(0, 7), day.slice(0, 7));
      }
    } finally { restore(); }
  }
});
