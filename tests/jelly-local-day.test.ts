import assert from "node:assert/strict";
import test from "node:test";
import { OVERVIEW_REFRESH_ENTRY_KEY } from "@molis-ai/molis-work-contracts/platform/plugin";
import { installTextForTest, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createJellyPlugin } from "../plugins/native/jelly/src/plugin.js";
import type { JellyPage } from "../plugins/native/jelly/src/browser/events.js";
import type { JellyState } from "../plugins/native/jelly/src/browser/util.js";
import { shippedPagePack } from "./fixtures/page-text-packs.js";

(globalThis as Record<string, unknown>).t ??= uiText;
const { bindPageEvents } = await import("../plugins/native/jelly/src/browser/events.js");
const { blankNote, shortDate, weekStart } = await import("../plugins/native/jelly/src/browser/util.js");
const { period, renderNoteEditor } = await import("../plugins/native/jelly/src/browser/views.js");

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

test("P2-9② Jelly fromDay remembers the originating day on Back, restores it on note-back, and clears when switching to Calendar via top tab", async () => {
  const restore = installTextForTest({ locale: "en-US", packs: [shippedPagePack("workbench", "en"), shippedPagePack("jelly", "en")] });
  try {
    const state = {
      tab: "notes",
      mode: "month",
      anchor: "2026-09-25",
      selected: "2026-09-25",
      fromDay: { day: "2026-09-21", body: 12, main: 34, rail: 56 },
      note: { ...blankNote("2026-09-21"), open: true, body: "Daily reflection" },
      dayNote: blankNote("2026-09-25"),
      noteRead: false,
      notes: [],
      notesRead: true,
      notesCursor: null,
      noteQuery: "",
      items: [],
      categories: [],
      categoriesOpen: false,
      notice: null,
    } as unknown as JellyState;

    const html = renderNoteEditor(state);
    assert.ok(html.includes(shortDate("2026-09-21")), "Back label uses originating fromDay.day");
    assert.ok(!html.includes(shortDate("2026-09-25")), "Back label does not follow a changed state.selected");

    const listeners = new Map<string, (event: unknown) => void>();
    const scrolls = new Map<string, { scrollTop: number; focus(): void }>([
      [".jelly-body", { scrollTop: 0, focus() {} }],
      [".jelly-main", { scrollTop: 0, focus() {} }],
      [".jelly-rail", { scrollTop: 0, focus() {} }],
    ]);
    const view = {
      addEventListener: (type: string, fn: (event: unknown) => void) => { listeners.set(type, fn); },
      querySelector: (selector: string) => scrolls.get(selector) ?? null,
    };
    const pending: Promise<void>[] = [];
    bindPageEvents({
      view, state, composing: new Set(), onNoteCompositionEnd: () => {},
      run: (fn: () => Promise<void>) => { pending.push(fn()); },
      show: async (mutate: () => void) => { mutate(); },
      paint: () => {}, paintStatus: () => {}, saveNote: async () => {},
      loadDayNote: async () => {}, loadNotes: async () => {}, openNote: async () => {},
      openEntry: () => {}, closePanel: async () => {}, closeRepeat: () => {},
      toggleDone: async () => {}, saveCategory: async () => {}, deleteCategory: async () => {},
      readForm: () => ({}), draftFor: () => ({}),
    } as never);

    // 1) Expanding a day's note records originating fromDay.day & scroll positions.
    state.tab = "calendar";
    state.selected = "2026-09-21";
    state.dayNote = { ...blankNote("2026-09-21"), body: "Daily reflection" };
    delete state.fromDay;
    scrolls.get(".jelly-body")!.scrollTop = 12;
    scrolls.get(".jelly-main")!.scrollTop = 34;
    scrolls.get(".jelly-rail")!.scrollTop = 56;
    const expandBtn = { dataset: { jellyAct: "expand" }, closest: (sel: string) => sel === "[data-jelly-act]" ? expandBtn : null };
    listeners.get("click")!({ target: expandBtn });
    await Promise.all(pending.splice(0));
    assert.deepEqual(state.fromDay, { day: "2026-09-21", body: 12, main: 34, rail: 56 });
    assert.equal(state.tab, "notes");

    // 2) Clicking top Calendar tab clears stale fromDay and switches back to calendar.
    const calendarTab = { dataset: { jellyTab: "calendar" }, closest: (sel: string) => sel === "[data-jelly-tab]" ? calendarTab : null };
    listeners.get("click")!({ target: calendarTab });
    await Promise.all(pending.splice(0));
    assert.deepEqual([state.tab, state.fromDay], ["calendar", undefined]);

    // 3) Leaving a note via note-back restores originating fromDay.day & scroll positions and clears fromDay.
    state.tab = "notes";
    state.selected = "2026-09-25";
    state.fromDay = { day: "2026-09-21", body: 12, main: 34, rail: 56 };
    state.note = { ...blankNote("2026-09-21"), open: true, body: "Daily reflection" };
    scrolls.get(".jelly-body")!.scrollTop = 0;
    scrolls.get(".jelly-main")!.scrollTop = 0;
    scrolls.get(".jelly-rail")!.scrollTop = 0;
    const backBtn = { dataset: { jellyAct: "note-back" }, closest: (sel: string) => sel === "[data-jelly-act]" ? backBtn : null };
    listeners.get("click")!({ target: backBtn });
    await Promise.all(pending.splice(0));
    assert.deepEqual([state.tab, state.selected, state.fromDay], ["calendar", "2026-09-21", undefined]);
    assert.deepEqual([scrolls.get(".jelly-body")!.scrollTop, scrolls.get(".jelly-main")!.scrollTop, scrolls.get(".jelly-rail")!.scrollTop], [12, 34, 56]);
  } finally {
    restore();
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
