import assert from "node:assert/strict";
import test from "node:test";
import { RECURRENCE_MAX_COUNT, recurrenceRuleSchema, addLocalDays, clockInstant, nextRecurrenceDates, nextRecurrenceTimes, recurrenceDates, recurrenceIncludes, recurrenceProblem, type RecurrenceRule } from "@molis-ai/molis-work-plugin-sdk";
import { recurrenceTimingText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { mountRecurrenceEditor, type RecurrenceDraft } from "@molis-ai/molis-work-plugin-sdk/recurrence-editor";
import { shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

const next = (rule: RecurrenceRule, start: string, from = start, limit = 3) => nextRecurrenceDates(rule, start, from, limit).map(item => item.date);
const lastDay = { on: "last" } as const;

// The dates the confirmed prototype shows (docs/design/whole-product/b-time-125.js, today is Thursday 2026-12-17).
test("a rule in each of the five units falls on the dates the confirmed editor shows", () => {
  const from = "2026-12-18";
  assert.deepEqual(next({ unit: "day", every: 1 }, from), ["2026-12-18", "2026-12-19", "2026-12-20"]);
  assert.deepEqual(next({ unit: "week", every: 2, weekdays: [5] }, from), ["2026-12-18", "2027-01-01", "2027-01-15"]);
  assert.deepEqual(next({ unit: "month", every: 1, day: lastDay }, from), ["2026-12-31", "2027-01-31", "2027-02-28"]);
  assert.deepEqual(next({ unit: "month", every: 1, day: { on: "weekday", nth: -1, weekday: 5 } }, from), ["2026-12-25", "2027-01-29", "2027-02-26"]);
  assert.deepEqual(next({ unit: "quarter", every: 1, month: 1, day: { on: "weekday", nth: 1, weekday: 1 } }, from), ["2027-01-04", "2027-04-05", "2027-07-05"]);
  assert.deepEqual(next({ unit: "year", every: 1, month: 2, day: lastDay }, from), ["2027-02-28", "2028-02-29", "2029-02-28"]);
});

test("a day the month lacks falls back to the last one, or leaves the month out, and says which happened", () => {
  const the31st = { unit: "month", every: 1, day: { on: "date", date: 31 } } as const;
  assert.deepEqual(nextRecurrenceDates(the31st, "2026-12-18", "2026-12-18", 3), [
    { date: "2026-12-31", moved: false, skipped: [] }, { date: "2027-01-31", moved: false, skipped: [] }, { date: "2027-02-28", moved: true, skipped: [] }]);
  assert.deepEqual(nextRecurrenceDates({ ...the31st, missing: "skip" }, "2026-12-18", "2026-12-18", 3), [
    { date: "2026-12-31", moved: false, skipped: [] }, { date: "2027-01-31", moved: false, skipped: [] }, { date: "2027-03-31", moved: false, skipped: ["2027-02"] }]);
  const leap = { unit: "year", every: 1, month: 2, day: { on: "date", date: 29 } } as const;
  assert.deepEqual(next(leap, "2026-12-18"), ["2027-02-28", "2028-02-29", "2029-02-28"]);
  assert.deepEqual(next({ ...leap, missing: "skip" }, "2026-12-18"), ["2028-02-29", "2032-02-29", "2036-02-29"]);
  assert.deepEqual(next({ unit: "month", every: 1, day: { on: "weekday", nth: 5, weekday: 1 }, missing: "skip" }, "2027-01-01"), ["2027-03-29", "2027-05-31", "2027-08-30"]);
});

test("a rule ends on its last date or after its count, counted from the start wherever the reading begins", () => {
  assert.deepEqual(next({ unit: "week", every: 1, weekdays: [1, 3], until: "2026-12-23" }, "2026-12-17", undefined, 9), ["2026-12-21", "2026-12-23"]);
  const five = { unit: "day", every: 3, count: 5 } as const;
  assert.deepEqual(next(five, "2026-12-17", undefined, 9), ["2026-12-17", "2026-12-20", "2026-12-23", "2026-12-26", "2026-12-29"]);
  assert.deepEqual(next(five, "2026-12-17", "2026-12-27", 9), ["2026-12-29"]);
  assert.equal(recurrenceIncludes(five, "2026-12-17", "2027-01-01"), false);
});

test("reading from any later day gives the same dates as reading from the start", () => {
  const rules: RecurrenceRule[] = [
    { unit: "day", every: 5 }, { unit: "week", every: 3, weekdays: [7, 2] }, { unit: "month", every: 5, day: { on: "date", date: 30 }, missing: "skip" },
    { unit: "quarter", every: 2, month: 3, day: { on: "weekday", nth: 2, weekday: 4 } }, { unit: "year", every: 3, month: 11, day: lastDay },
    { unit: "week", every: 1, weekdays: [4], count: 40 },
  ];
  for (const rule of rules) {
    const whole = recurrenceDates(rule, "2024-01-31", "2024-01-31", "2034-12-31");
    assert.ok(whole.length > 2);
    for (let from = "2024-01-01"; from < "2030-01-01"; from = addLocalDays(from, 97)) {
      assert.deepEqual(recurrenceDates(rule, "2024-01-31", from, "2034-12-31"), whole.filter(date => date >= from), JSON.stringify([rule, from]));
    }
  }
});

test("a rule that cannot be used says what is wrong with it, a day that never comes included", () => {
  const start = "2027-01-15";
  assert.equal(recurrenceProblem({ unit: "week", every: 1, weekdays: [1] }, start), null);
  assert.equal(recurrenceProblem({ unit: "week", every: 1 }, start), "weekdays");
  assert.equal(recurrenceProblem({ unit: "day", every: 0 }, start), "every");
  assert.equal(recurrenceProblem({ unit: "quarter", every: 1, month: 4, day: lastDay }, start), "month");
  assert.equal(recurrenceProblem({ unit: "month", every: 1 }, start), "day");
  assert.equal(recurrenceProblem({ unit: "day", every: 1, until: "2027-01-14" }, start), "until");
  assert.equal(recurrenceProblem({ unit: "year", every: 1, month: 2, day: { on: "date", date: 30 }, missing: "skip" }, start), "never");
  // Every fourth year from 2027 never meets a leap year.
  assert.equal(recurrenceProblem({ unit: "year", every: 4, month: 2, day: { on: "date", date: 29 }, missing: "skip" }, start), "never");
  assert.equal(recurrenceProblem({ unit: "day", every: 1 }, "2027-02-30"), "date");
});

test("a clock time keeps its hour across daylight saving, and one the clock skips or repeats still names one instant", () => {
  const zone = "America/New_York";
  const daily = (time: string, start: string) => nextRecurrenceTimes({ rule: { unit: "day", every: 1 }, start, time, time_zone: zone }, Date.parse(`${start}T00:00:00Z`), 3).map(item => item.at);
  assert.deepEqual(daily("09:00", "2027-03-13"), ["2027-03-13T14:00:00.000Z", "2027-03-14T13:00:00.000Z", "2027-03-15T13:00:00.000Z"]);
  assert.deepEqual(daily("02:30", "2027-03-13"), ["2027-03-13T07:30:00.000Z", "2027-03-14T07:30:00.000Z", "2027-03-15T06:30:00.000Z"], "02:30 does not exist on the 14th: it rings at 03:30");
  assert.equal(clockInstant("2027-11-07", "01:30", zone), "2027-11-07T05:30:00.000Z", "01:30 comes twice: the first one");
  assert.equal(clockInstant("2026-12-17", "09:00", "Asia/Shanghai"), "2026-12-17T01:00:00.000Z");
  assert.equal(clockInstant("2027-04-04", "02:15", "Australia/Lord_Howe"), "2027-04-03T15:45:00.000Z", "a half-hour change");
});

test("a time with no zone of its own follows this computer's, also after the computer moved", t => {
  const kept = process.env.TZ;
  t.after(() => { if (kept === undefined) delete process.env.TZ; else process.env.TZ = kept; });
  process.env.TZ = "Asia/Tokyo";
  assert.equal(clockInstant("2026-12-17", "09:00", null), "2026-12-17T00:00:00.000Z");
  process.env.TZ = "America/New_York";
  assert.equal(clockInstant("2026-12-17", "09:00", null), "2026-12-17T14:00:00.000Z");
});

test("the next time is strictly after the moment asked about, and there is none once the rule has ended", () => {
  const timing = { rule: { unit: "day", every: 1, count: 2 }, start: "2026-12-17", time: "09:00", time_zone: "Asia/Shanghai" } as const;
  const first = Date.parse("2026-12-17T01:00:00.000Z");
  assert.equal(nextRecurrenceTimes(timing, first - 1)[0]?.at, "2026-12-17T01:00:00.000Z");
  assert.equal(nextRecurrenceTimes(timing, first)[0]?.at, "2026-12-18T01:00:00.000Z");
  assert.deepEqual(nextRecurrenceTimes(timing, first + 86_400_000), []);
});

test("count is bounded in schema and recurrenceProblem, and counted day/week rules fast-forward in O(1) without skew", () => {
  assert.equal(recurrenceRuleSchema.properties.count.maximum, RECURRENCE_MAX_COUNT);
  assert.equal(recurrenceProblem({ unit: "day", every: 1, count: RECURRENCE_MAX_COUNT }, "2026-12-17"), null);
  assert.equal(recurrenceProblem({ unit: "day", every: 1, count: RECURRENCE_MAX_COUNT + 1 }, "2026-12-17"), "count");
  assert.equal(recurrenceProblem({ unit: "day", every: 1, count: 0 }, "2026-12-17"), "count");
  assert.equal(recurrenceProblem({ unit: "day", every: 1, count: 1.5 }, "2026-12-17"), "count");

  // Counted day and week rules read from any later day match a full scan from start across all start weekdays and subsets.
  for (let offset = 0; offset < 7; offset += 1) {
    const start = addLocalDays("2026-12-14", offset); // Monday .. Sunday
    const rules: RecurrenceRule[] = [
      { unit: "day", every: 1, count: 15 },
      { unit: "day", every: 3, count: 12 },
      { unit: "week", every: 1, weekdays: [1, 3], count: 10 },
      { unit: "week", every: 2, weekdays: [2, 5, 7], count: 11 },
      { unit: "week", every: 3, weekdays: [6, 7], count: 8 },
    ];
    for (const rule of rules) {
      const whole = recurrenceDates(rule, start, start, "2030-12-31");
      assert.equal(whole.length, rule.count, JSON.stringify([start, rule]));
      for (const delta of [-5, 0, 1, 4, 7, 13, 25, 60, 400]) {
        const from = addLocalDays(start, delta);
        assert.deepEqual(recurrenceDates(rule, start, from, "2030-12-31"), whole.filter(date => date >= from), JSON.stringify([start, rule, from]));
      }
    }
  }

  // Far-future lookups on counted day/week rules jump directly to the end without scanning millions of periods.
  assert.deepEqual(nextRecurrenceDates({ unit: "day", every: 1, count: RECURRENCE_MAX_COUNT }, "2000-01-01", "2027-05-15", 5).map(item => item.date),
    ["2027-05-15", "2027-05-16", "2027-05-17", "2027-05-18"]);
  assert.deepEqual(nextRecurrenceDates({ unit: "day", every: 1, count: RECURRENCE_MAX_COUNT }, "1970-01-01", "9000-01-01", 3), []);
  assert.deepEqual(nextRecurrenceDates({ unit: "week", every: 1, weekdays: [1, 3, 5], count: RECURRENCE_MAX_COUNT }, "1970-01-01", "9000-01-01", 3), []);
});

test("quarter month and both end limits describe the dates the scheduler actually uses", () => {
  const rule = { unit: "quarter", every: 1, month: 2, day: { on: "date", date: 12 }, count: 2, until: "2028-12-30" } as const;
  assert.deepEqual(next(rule, "2027-01-01"), ["2027-02-12", "2027-05-12"]);
  assert.deepEqual(next({ ...rule, until: "2027-02-12" }, "2027-01-01"), ["2027-02-12"]);
  for (const [language, locale, month, limit] of [["zh", "zh-CN", "第 2 个月", "2 次"], ["ja", "ja-JP", "2か月目", "2 回"], ["en", "en-US", "2nd month", "2 occurrences"]] as const) {
    const text = withPagePacks(locale, [shippedPagePack("workbench", language)], () => recurrenceTimingText({ rule }));
    assert.ok(text.includes(month) && text.includes(limit) && text.includes("2028"), text);
  }
});

function mountEditorMarkup(
  draft: RecurrenceDraft,
  edits: readonly [string, string][] = [],
  preview?: (rule: RecurrenceRule) => { readonly rule: RecurrenceRule; readonly start: string },
): { rows: string; next: string; value: RecurrenceDraft; usable: boolean } {
  const listeners = new Map<string, (event: unknown) => void>();
  const parts = new Map<string, { innerHTML: string; textContent: string }>();
  const part = (name: string) => {
    let slot = parts.get(name);
    if (!slot) parts.set(name, slot = { innerHTML: "", textContent: "" });
    return slot;
  };
  const root = {
    classList: { add() {} },
    innerHTML: "",
    contains: () => false,
    addEventListener(name: string, receive: (event: unknown) => void) { listeners.set(name, receive); },
    querySelector: (selector: string) => {
      const match = /^\[data-rec-(\w+)\]$/u.exec(selector);
      return match ? part(match[1]!) : null;
    },
  };
  const savedDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "document", { value: { activeElement: null }, configurable: true, writable: true });
  Object.defineProperty(globalThis, "window", { value: {}, configurable: true, writable: true });
  const controller = new AbortController();
  try {
    const editor = mountRecurrenceEditor(root as unknown as HTMLElement, { value: draft, signal: controller.signal, ...(preview ? { preview } : {}) });
    for (const [rec, value] of edits) listeners.get("change")!({ target: { dataset: { rec }, value } });
    return { rows: part("rows").innerHTML, next: part("next").innerHTML, value: editor.value(), usable: editor.usable() };
  } finally {
    controller.abort();
    if (savedDocument) Object.defineProperty(globalThis, "document", savedDocument);
    else Reflect.deleteProperty(globalThis, "document");
    if (savedWindow) Object.defineProperty(globalThis, "window", savedWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
}

test("opening a recurrence with two limits keeps whichever limit stops the series first", () => {
  const draft: RecurrenceDraft = {
    rule: { unit: "day", every: 1, count: 2, until: "2028-03-04" },
    start: "2028-03-01", time: "09:00", time_zone: "UTC",
  };
  const open = (value: RecurrenceDraft) => withPagePacks("en-US", [shippedPagePack("workbench", "en")], () => mountEditorMarkup(value).value);
  const bounded = open(draft);
  assert.deepEqual(next(bounded.rule, bounded.start), ["2028-03-01", "2028-03-02"]);
  assert.deepEqual(bounded, draft);
  const earlier = open({ ...draft, rule: { ...draft.rule, until: draft.start } });
  assert.deepEqual(next(earlier.rule, earlier.start), [draft.start]);
});

test("clearing an active recurrence field or typing an invalid count never saves the previous limit or a rounded one", () => {
  const draft: RecurrenceDraft = {
    rule: { unit: "day", every: 1, until: "2090-05-05", count: 3 }, start: "2090-05-01", time: "09:00", time_zone: "UTC",
  };
  for (const locale of ["zh", "en", "ja"] as const) withPagePacks(locale, [shippedPagePack("workbench", locale)], () => {
    for (const [field, input] of [["time", ""], ["until", ""], ["until", "2090-04-30"], ["count", ""], ["count", "0"], ["count", "2.5"], ["count", "10001"]] as const) {
      const edited = mountEditorMarkup(draft, [[field, input]]);
      assert.equal(edited.usable, false, field + " " + input);
      assert.ok(!edited.next.includes("<time "), "the last valid dates must not look like the new preview");
    }
    const fixed = mountEditorMarkup(draft, [["time", ""], ["count", ""], ["until", ""], ["time", "10:15"], ["count", "2"], ["until", "2090-05-03"]]);
    assert.equal(fixed.usable, true);
    assert.deepEqual(fixed.value, { ...draft, time: "10:15", rule: { ...draft.rule, count: 2, until: "2090-05-03" } });
    assert.deepEqual(next(fixed.value.rule, draft.start), ["2090-05-01", "2090-05-02"]);
    const byCount = mountEditorMarkup({ ...draft, time: null }, [["until", ""], ["end", "count"]]);
    assert.equal(byCount.usable, true);
    assert.deepEqual(byCount.value.rule, { unit: "day", every: 1, count: 3 });
    const until = mountEditorMarkup(draft, [["count", ""], ["end", "until"]]);
    assert.equal(until.usable, true);
    assert.deepEqual(until.value.rule, { unit: "day", every: 1, until: "2090-05-05" });
  });
});

test("recurrence editor orders weekday buttons and nth-weekday options by the active locale's first day of week", () => {
  const weekdayButtons = (html: string) => [...html.matchAll(/data-rec="weekdays" data-value="(\d)"/gu)].map(match => Number(match[1]));
  const nthWeekdayOptions = (html: string) => {
    const select = /data-rec="weekday"[^>]*>([\s\S]*?)<\/select>/u.exec(html)?.[1] ?? "";
    return [...select.matchAll(/<option value="(\d)"/gu)].map(match => Number(match[1]));
  };
  const weekDraft: RecurrenceDraft = { rule: { unit: "week", every: 1, weekdays: [1] }, start: "2026-12-14", time: "09:00", time_zone: "UTC" };
  const monthDraft: RecurrenceDraft = { rule: { unit: "month", every: 1, day: { on: "weekday", nth: 1, weekday: 1 } }, start: "2026-12-14", time: "09:00", time_zone: "UTC" };

  const enWeek = withPagePacks("en-US", [shippedPagePack("workbench", "en")], () => mountEditorMarkup(weekDraft));
  const enMonth = withPagePacks("en-US", [shippedPagePack("workbench", "en")], () => mountEditorMarkup(monthDraft));
  assert.deepEqual(weekdayButtons(enWeek.rows), [7, 1, 2, 3, 4, 5, 6], "en-US starts week on Sunday");
  assert.deepEqual(nthWeekdayOptions(enMonth.rows), [7, 1, 2, 3, 4, 5, 6], "en-US nth-weekday select starts on Sunday");

  const zhWeek = withPagePacks("zh-CN", [shippedPagePack("workbench", "zh")], () => mountEditorMarkup(weekDraft));
  const zhMonth = withPagePacks("zh-CN", [shippedPagePack("workbench", "zh")], () => mountEditorMarkup(monthDraft));
  assert.deepEqual(weekdayButtons(zhWeek.rows), [1, 2, 3, 4, 5, 6, 7], "zh-CN starts week on Monday");
  assert.deepEqual(nthWeekdayOptions(zhMonth.rows), [1, 2, 3, 4, 5, 6, 7], "zh-CN nth-weekday select starts on Monday");

  const countDraft: RecurrenceDraft = { rule: { unit: "day", every: 1, count: 5 }, start: "2026-12-14", time: "09:00", time_zone: "UTC" };
  const countMarkup = withPagePacks("en-US", [shippedPagePack("workbench", "en")], () => mountEditorMarkup(countDraft));
  assert.match(countMarkup.rows, new RegExp(`data-rec="count"[^>]*max="${RECURRENCE_MAX_COUNT}"`, "u"));
});

test("recurrence editor previews next occurrences using fields.zone rather than the host timezone", t => {
  const keptTz = process.env.TZ;
  t.after(() => { if (keptTz === undefined) delete process.env.TZ; else process.env.TZ = keptTz; });
  const nextDates = (html: string) => [...html.matchAll(/<time datetime="(\d{4}-\d{2}-\d{2})">/gu)].map(match => match[1]);

  // Host is Tokyo (2026-12-18 01:00 JST), while the rule runs in Los Angeles (2026-12-17 08:00 PST, before 09:00 PST).
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-17T16:00:00.000Z") });
  process.env.TZ = "Asia/Tokyo";
  const laPreview = withPagePacks("en-US", [shippedPagePack("workbench", "en")], () =>
    mountEditorMarkup({ rule: { unit: "day", every: 1 }, start: "2026-12-01", time: "09:00", time_zone: "America/Los_Angeles" }));
  assert.deepEqual(nextDates(laPreview.next), ["2026-12-17", "2026-12-18", "2026-12-19"]);

  // Reverse: host is Los Angeles (2026-12-17 20:00 PST), while Tokyo is already 2026-12-18 13:00 JST (past 09:00 JST).
  t.mock.timers.setTime(Date.parse("2026-12-18T04:00:00.000Z"));
  process.env.TZ = "America/Los_Angeles";
  const tokyoPreview = withPagePacks("en-US", [shippedPagePack("workbench", "en")], () =>
    mountEditorMarkup({ rule: { unit: "day", every: 1 }, start: "2026-12-01", time: "09:00", time_zone: "Asia/Tokyo" }));
  assert.deepEqual(nextDates(tokyoPreview.next), ["2026-12-19", "2026-12-20", "2026-12-21"]);
});

test("P1-21 recurrence editor evaluates usable() against preview target so moving start past old until stays usable", t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-07-01T00:00:00Z") });
  const nextDates = (html: string) => [...html.matchAll(/<time datetime="(\d{4}-\d{2}-\d{2})">/gu)].map(match => match[1]);
  // Moving an occurrence from 2027-07-04 to 2027-07-10 when old until was 2027-07-08: Jelly's preview shifts until by +6 days to 2027-07-14.
  const shifted = withPagePacks("en-US", [shippedPagePack("workbench", "en")], () =>
    mountEditorMarkup(
      { rule: { unit: "day", every: 1, until: "2027-07-08" }, start: "2027-07-10", time: "09:00", time_zone: "UTC" },
      [], rule => ({ start: "2027-07-10", rule: rule.until ? { ...rule, until: addLocalDays(rule.until, 6) } : rule }),
    ));
  assert.equal(shifted.usable, true, "previewed target has until >= start so confirm stays enabled");
  assert.deepEqual(nextDates(shifted.next), ["2027-07-10", "2027-07-11", "2027-07-12"]);

  // If even the previewed target has until < start, usable() is false.
  const stillBefore = withPagePacks("en-US", [shippedPagePack("workbench", "en")], () =>
    mountEditorMarkup(
      { rule: { unit: "day", every: 1, until: "2027-07-01" }, start: "2027-07-10", time: "09:00", time_zone: "UTC" },
      [], rule => ({ start: "2027-07-10", rule: rule.until ? { ...rule, until: addLocalDays(rule.until, 6) } : rule }),
    ));
  assert.equal(stillBefore.usable, false);

  // Malformed input shape (e.g. non-existent calendar date or every=0) stays unusable without calling preview.
  let previewCalled = false;
  const malformed = withPagePacks("en-US", [shippedPagePack("workbench", "en")], () =>
    mountEditorMarkup(
      { rule: { unit: "day", every: 0, until: "2027-02-30" }, start: "2027-07-10", time: "09:00", time_zone: "UTC" },
      [], rule => { previewCalled = true; return { start: "2027-07-10", rule }; },
    ));
  assert.equal(malformed.usable, false);
  assert.equal(previewCalled, false);
});
