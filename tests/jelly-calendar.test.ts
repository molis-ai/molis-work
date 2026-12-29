import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { changeJellySeries, encodeJellyRow, JELLY_DATABASE, jellyAddDays, jellyDate, jellyDue, jellyOccurrences, jellyRowColumns, rollJellySeriesOverview, validateJellyEntry, validateJellySeries, type JellyItem, type JellySeries } from "@molis-ai/molis-work-plugin-jelly";

const at = "2026-09-01T08:00:00.000Z", zone = "Asia/Shanghai";
const categories = new Set(["uncategorized", "work"]);
const item = (patch: Partial<JellyItem> = {}): JellyItem => ({ id: "a", title: "写周报", kind: "event", category_id: "uncategorized", notes: "", start_date: "2026-09-21", end_date: "2026-09-21",
  start_time: 540, end_time: 600, time_zone: zone, reminder_minutes: null, completed_at: null, revision: 1, created_at: at, updated_at: at, ...patch });
// Monday and Wednesday from 2026-09-21 (a Monday), no end.
const weekly = (...weekdays: number[]) => ({ unit: "week" as const, every: 1, weekdays });
const series = (patch: Partial<JellySeries> = {}): JellySeries => ({ ...item({ id: "s", title: "站会", start_time: 570, end_time: 585 }), rule: weekly(1, 3), exceptions: {}, completions: {}, ...patch });
const days = (list: { start_date: string }[]) => list.map(entry => entry.start_date);

test("civil dates keep leap days and weekdays whatever the clock's time zone", () => {
  assert.equal(jellyAddDays("2028-02-28", 1), "2028-02-29");
  assert.equal(jellyAddDays("2026-03-08", 1), "2026-03-09");
  assert.throws(() => jellyDate("2026-02-30"), { code: "jelly.invalid" });
});

test("an entry needs a title, a known category, paired times in order and a real time zone", () => {
  validateJellyEntry(item(), categories);
  validateJellyEntry(item({ start_time: null, end_time: null, end_date: "2026-09-23" }), categories);
  validateJellyEntry(item({ end_date: "2026-09-22", start_time: 1320, end_time: 60 }), categories);
  for (const bad of [item({ title: "  " }), item({ category_id: "gone" }), item({ end_time: null }), item({ end_time: 500 }), item({ end_date: "2026-09-20" }), item({ time_zone: "Mars/Base" }), item({ id: "a@b" })])
    assert.throws(() => validateJellyEntry(bad, categories), { code: "jelly.invalid" });
});

test("weekly occurrences cover a range, include a multi-day one that started before it, and sort multi-day first, then by start time", () => {
  const long = item({ id: "trip", start_date: "2026-09-19", end_date: "2026-09-22", start_time: null, end_time: null });
  const list = jellyOccurrences([item(), long], [series()], "2026-09-21", "2026-09-30");
  assert.deepEqual(list.map(entry => entry.id), ["trip", "a", "s@2026-09-21", "s@2026-09-23", "s@2026-09-28", "s@2026-09-30"]);
  assert.equal(list[2]!.series_id, "s"); assert.equal(list[2]!.original_date, "2026-09-21");
  assert.throws(() => jellyOccurrences([], [], "2026-01-01", "2027-03-01"), { code: "jelly.invalid" });
});

test("only this one: an edit or a delete is kept for its date, and completion marks just that date", () => {
  const moved = changeJellySeries(series(), "2026-09-23", "onlyThis", { start_date: "2026-09-24", end_date: "2026-09-24", title: "改期站会" }, at, "x").series!;
  const done = changeJellySeries(moved, "2026-09-28", "onlyThis", { completed: true }, at, "x").series!;
  const skipped = changeJellySeries(done, "2026-09-30", "onlyThis", null, at, "x").series!;
  validateJellySeries(skipped, categories);
  const list = jellyOccurrences([], [skipped], "2026-09-21", "2026-10-04");
  assert.deepEqual(days(list), ["2026-09-21", "2026-09-24", "2026-09-28"]);
  assert.equal(list[1]!.title, "改期站会"); assert.equal(list[2]!.completed_at, at); assert.equal(skipped.revision, 4);
  assert.throws(() => changeJellySeries(series(), "2026-09-22", "onlyThis", null, at, "x"), { code: "jelly.invalid" }, "a Tuesday is no occurrence");
  assert.throws(() => changeJellySeries(series(), "2026-09-23", "onlyThis", { rule: weekly(2) }, at, "x"), { code: "jelly.invalid" });
  assert.throws(() => changeJellySeries(series(), "2026-09-23", "all", { completed: true }, at, "x"), { code: "jelly.invalid" });
});

test("this and following ends the series the day before and starts a new one, carrying later exceptions and completions over", () => {
  let value = changeJellySeries(series(), "2026-10-05", "onlyThis", { completed: true }, at, "x").series!;
  value = changeJellySeries(value, "2026-09-21", "onlyThis", { completed: true }, at, "x").series!;
  const { series: before, created } = changeJellySeries(value, "2026-09-30", "thisAndFuture", { start_date: "2026-10-01", end_date: "2026-10-01" }, at, "n");
  assert.equal(before!.rule.until, "2026-09-29"); assert.deepEqual(Object.keys(before!.completions), ["2026-09-21"]);
  assert.equal(created!.id, "n"); assert.equal(created!.start_date, "2026-10-01"); assert.deepEqual(created!.rule, weekly(2, 4));
  assert.deepEqual(Object.keys(created!.completions), ["2026-10-06"]);
  validateJellySeries(before!, categories); validateJellySeries(created!, categories);
  // From the first occurrence on, nothing is left before it: the old series goes.
  assert.equal(changeJellySeries(series(), "2026-09-21", "thisAndFuture", { title: "新站会" }, at, "n").series, null);
});

test("the whole series moves with its first date, keeps its length, and deleting it leaves nothing", () => {
  const { series: moved } = changeJellySeries(series({ exceptions: { "2026-09-28": { deleted: true } } }), "2026-09-23", "all", { start_date: "2026-09-24", end_date: "2026-09-24" }, at, "x");
  // A deleted date moves with the series, so it stays deleted.
  assert.equal(moved!.start_date, "2026-09-22"); assert.deepEqual(moved!.rule, weekly(2, 4)); assert.deepEqual(moved!.exceptions, { "2026-09-29": { deleted: true } });
  assert.deepEqual(changeJellySeries(series(), "2026-09-23", "all", null, at, "x"), { series: null, created: null });
  assert.throws(() => validateJellySeries(series({ rule: weekly() }), categories), { code: "jelly.invalid" });
  assert.throws(() => validateJellySeries(series({ rule: { ...weekly(1, 3), until: "2026-09-20" } }), categories), { code: "jelly.invalid" });
  assert.throws(() => validateJellySeries(series({ completions: { "2026-09-22": at } }), categories), { code: "jelly.invalid" });
});

test("the page's own series edits: unchanged weekdays are no rule change, and a move counts from where the occurrence is now", () => {
  // Two ticked Mondays and a deleted Wednesday survive a rename of the whole series that sends the same weekdays back.
  let value = series({ completions: { "2026-09-21": at, "2026-09-28": at }, exceptions: { "2026-09-30": { deleted: true } } });
  const renamed = changeJellySeries(value, "2026-09-23", "all", { title: "新站会", start_date: "2026-09-23", end_date: "2026-09-23", rule: weekly(3, 1) }, at, "x").series!;
  assert.deepEqual(renamed.completions, value.completions); assert.deepEqual(renamed.exceptions, value.exceptions); assert.equal(renamed.start_date, "2026-09-21");
  assert.deepEqual(days(jellyOccurrences([], [renamed], "2026-09-21", "2026-10-04")), ["2026-09-21", "2026-09-23", "2026-09-28"]);
  // This and following, moved a day later with the same weekdays: the new series turns to Tuesday and Thursday and keeps the edited occurrence.
  const { created } = changeJellySeries(series(), "2026-09-23", "thisAndFuture", { start_date: "2026-09-24", end_date: "2026-09-24", rule: weekly(1, 3) }, at, "n");
  assert.deepEqual(created!.rule, weekly(2, 4));
  assert.deepEqual(days(jellyOccurrences([], [created!], "2026-09-21", "2026-10-02")), ["2026-09-24", "2026-09-29", "2026-10-01"]);
  // Renaming an occurrence that was moved on its own does not move the series; its own date stays and the new title is the series'.
  value = changeJellySeries(series(), "2026-09-23", "onlyThis", { start_date: "2026-09-24", end_date: "2026-09-24", title: "改期" }, at, "x").series!;
  const all = changeJellySeries(value, "2026-09-23", "all", { title: "站会二", start_date: "2026-09-24", end_date: "2026-09-24", rule: weekly(1, 3) }, at, "x").series!;
  assert.equal(all.start_date, "2026-09-21"); assert.deepEqual(all.rule, weekly(1, 3));
  assert.deepEqual(jellyOccurrences([], [all], "2026-09-21", "2026-09-27").map(entry => [entry.start_date, entry.title]), [["2026-09-21", "站会二"], ["2026-09-24", "站会二"]]);
  const split = changeJellySeries(value, "2026-09-23", "thisAndFuture", { title: "站会三", start_date: "2026-09-24", end_date: "2026-09-24", rule: weekly(1, 3) }, at, "n").created!;
  assert.deepEqual(jellyOccurrences([], [split], "2026-09-21", "2026-09-30").map(entry => [entry.start_date, entry.title]), [["2026-09-24", "站会三"], ["2026-09-28", "站会三"], ["2026-09-30", "站会三"]]);
  validateJellySeries(renamed, categories); validateJellySeries(created!, categories); validateJellySeries(all, categories); validateJellySeries(split, categories);
});

test("an Assistant's series edits: an earlier end drops what is after it, an end date alone changes the length, a start alone moves the end", () => {
  const value = series({ completions: { "2026-09-21": at, "2026-10-05": at }, exceptions: { "2026-10-07": { deleted: true } } });
  const shorter = changeJellySeries(value, "2026-09-21", "all", { rule: { ...weekly(1, 3), until: "2026-09-30" } }, at, "x").series!;
  assert.equal(shorter.rule.until, "2026-09-30"); assert.deepEqual(shorter.completions, { "2026-09-21": at }); assert.deepEqual(shorter.exceptions, {});
  const longer = changeJellySeries(series(), "2026-09-23", "all", { end_date: "2026-09-24" }, at, "x").series!;
  assert.deepEqual([longer.start_date, longer.end_date], ["2026-09-21", "2026-09-22"]);
  const moved = changeJellySeries(series({ end_date: "2026-09-22" }), "2026-09-23", "onlyThis", { start_date: "2026-09-25" }, at, "x").series!;
  assert.deepEqual(moved.exceptions["2026-09-23"]?.patch, { start_date: "2026-09-25", end_date: "2026-09-26" });
  // One occurrence stretched to three days on its own, then set back to one day for all: the series stays one day long.
  const stretched = changeJellySeries(series(), "2026-09-23", "onlyThis", { end_date: "2026-09-25" }, at, "x").series!;
  const back = changeJellySeries(stretched, "2026-09-23", "all", { start_date: "2026-09-23", end_date: "2026-09-23" }, at, "x").series!;
  assert.deepEqual([back.start_date, back.end_date, back.exceptions["2026-09-23"]?.patch], ["2026-09-21", "2026-09-21", { start_date: "2026-09-23", end_date: "2026-09-23" }]);
  validateJellySeries(shorter, categories); validateJellySeries(longer, categories); validateJellySeries(moved, categories); validateJellySeries(back, categories);
});

test("series edits reject end_date before start_date and drop empty exception patches", () => {
  assert.throws(() => changeJellySeries(series(), "2026-09-23", "all", { start_date: "2026-09-25", end_date: "2026-09-23" }, at, "x"), { code: "jelly.invalid" });
  assert.throws(() => changeJellySeries(series(), "2026-09-23", "thisAndFuture", { start_date: "2026-09-25", end_date: "2026-09-23" }, at, "n"), { code: "jelly.invalid" });
  const withTitleException = changeJellySeries(series(), "2026-09-23", "onlyThis", { title: "单次改名" }, at, "x").series!;
  assert.deepEqual(withTitleException.exceptions["2026-09-23"], { patch: { title: "单次改名" } });
  const unified = changeJellySeries(withTitleException, "2026-09-23", "all", { title: "统一改名" }, at, "x").series!;
  assert.deepEqual(unified.exceptions, {}, "stripped empty exception patch is omitted instead of keeping { patch: {} }");
  validateJellySeries(unified, categories);
});

test("a series in any unit is moved, split and ended by the platform's rule, and what was kept for single dates goes along", () => {
  // The last day of every month, one done and one deleted, moved to the 28th from the edited one on.
  const monthEnd = series({ start_date: "2026-08-31", end_date: "2026-08-31", rule: { unit: "month", every: 1, day: { on: "last" }, count: 6 },
    completions: { "2026-08-31": at, "2026-10-31": at }, exceptions: { "2026-11-30": { deleted: true } } });
  const { series: before, created } = changeJellySeries(monthEnd, "2026-09-30", "thisAndFuture", { start_date: "2026-09-28" }, at, "n");
  assert.deepEqual([before!.rule.until, Object.keys(before!.completions)], ["2026-09-29", ["2026-08-31"]]);
  assert.deepEqual(created!.rule, { unit: "month", every: 1, day: { on: "date", date: 28 }, count: 5 }, "one of the six was before it");
  assert.deepEqual([created!.start_date, created!.completions, created!.exceptions], ["2026-09-28", { "2026-10-28": at }, { "2026-11-28": { deleted: true } }]);
  assert.deepEqual(jellyOccurrences([], [created!], "2026-09-01", "2027-06-01").map(entry => entry.start_date), ["2026-09-28", "2026-10-28", "2026-12-28", "2027-01-28"]);
  // The first Monday of a quarter moved to the Tuesday after: the first Tuesday, in every quarter.
  const quarterly = series({ start_date: "2027-01-04", end_date: "2027-01-04", rule: { unit: "quarter", every: 1, month: 1, day: { on: "weekday", nth: 1, weekday: 1 } } });
  const tuesday = changeJellySeries(quarterly, "2027-04-05", "all", { start_date: "2027-04-06" }, at, "x").series!;
  assert.deepEqual([tuesday.start_date, tuesday.rule.day], ["2027-01-05", { on: "weekday", nth: 1, weekday: 2 }]);
  // Every other week on Monday and Friday, the Friday moved on to Monday: the edited one is still there.
  const fortnight = series({ start_date: "2026-09-21", end_date: "2026-09-21", rule: { unit: "week", every: 2, weekdays: [1, 5] } });
  const shifted = changeJellySeries(fortnight, "2026-10-09", "all", { start_date: "2026-10-12" }, at, "x").series!;
  assert.ok(jellyOccurrences([], [shifted], "2026-10-12", "2026-10-12").length === 1);
});

// 125-3a: a reminder is taken down once its row has no time, so the night a repeating entry's window moves on must not take one the person has not seen.
test("a repeating entry's reminder stands for two days after its date, not once it is done; a date nobody was there for gets no row afterwards", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(JELLY_DATABASE.schema);
  const rows = { get: (sql: string, values: never[] = []) => db.prepare(sql).get(...values), all: (sql: string, values: never[] = []) => db.prepare(sql).all(...values), run: (sql: string, values: never[] = []) => db.prepare(sql).run(...values) } as never;
  const pills = series({ title: "吃药", rule: { unit: "day", every: 1 }, start_date: "2026-12-01", end_date: "2026-12-01", start_time: 1260, end_time: 1275, time_zone: "UTC", reminder_minutes: 0 }), columns = jellyRowColumns("series");
  validateJellySeries(pills, categories);
  const save = (row: JellySeries) => { db.prepare(`INSERT OR REPLACE INTO jelly_series (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`).run(...encodeJellyRow("series", row)); };
  const roll = (day: string) => { rollJellySeriesOverview(rows, Date.parse(`${day}T00:00:10Z`)); return db.prepare("SELECT remind_at FROM molis_overview_rows WHERE remind_at < ? ORDER BY remind_at").all(`${day}T00:00:00`).map(row => String(row.remind_at).slice(0, 10)); };
  save(pills);
  assert.deepEqual(roll("2026-12-10"), []);
  assert.deepEqual(roll("2026-12-11"), ["2026-12-10"]);
  assert.deepEqual(roll("2026-12-12"), ["2026-12-10", "2026-12-11"]);
  assert.deepEqual(roll("2026-12-13"), ["2026-12-11", "2026-12-12"]);
  save({ ...pills, completions: { "2026-12-12": "2026-12-12T22:00:00.000Z" } });
  assert.deepEqual(roll("2026-12-13"), ["2026-12-11"]);
});

// 125-5: the reminder comes ahead of the entry, so what it says is when the entry begins, not when it rang.
test("a reminder says when the entry begins: the clock time on its own day, the date too from a day ahead, and a whole day by its date", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(JELLY_DATABASE.schema);
  const rows = { get: (sql: string, values: never[] = []) => db.prepare(sql).get(...values) } as never, here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const said = (id: string, starts: Date, ahead: number, all_day = 0) => {
    const due = new Date(starts.getTime() - ahead * 60_000).toISOString();
    db.prepare("INSERT INTO molis_overview_rows (kind, row_id, title, updated_at, starts_at, ends_at, all_day, time_zone, remind_at) VALUES ('event', ?, '志愿者说明会', ?, ?, ?, ?, ?, ?)")
      .run(id, at, starts.toISOString(), starts.toISOString(), all_day, all_day ? "Asia/Tokyo" : null, due);
    const { reminder } = jellyDue(rows, `event:${id}`, due);
    assert.deepEqual([reminder!.title, reminder!.open], ["志愿者说明会", { surface: "180d8725-84a4-4575-b313-1b2bc156db5b", id }]);
    return reminder!.body;
  };
  const morning = new Date(2026, 11, 17, 10, 30), at_ = morning.toISOString();
  assert.deepEqual(said("soon", morning, 10), { key: "jelly.reminder.starts", args: [{ name: "at", kind: "date", at: at_, style: "time", time_zone: here }] });
  assert.deepEqual(said("ahead", morning, 1440), { key: "jelly.reminder.starts", args: [{ name: "at", kind: "date", at: at_, style: "month-day-time", time_zone: here }] });
  const tokyo = new Date("2026-12-17T15:00:00.000Z");
  assert.deepEqual(said("day", tokyo, 0, 1), { key: "jelly.reminder.all-day", args: [{ name: "date", kind: "date", at: tokyo.toISOString(), style: "month-day", time_zone: "Asia/Tokyo" }] }, "18 December there, whatever this computer's date is");
});

test("moving a series keeps the last occurrence, its note and its completion in a short month", () => {
  for (const [year, last] of [["2027", "28"], ["2028", "29"]] as const) {
    const start = `${year}-01-31`, moved = `${year}-01-30`, feb = `${year}-02-${last}`;
    const value = series({ start_date: start, end_date: start, rule: { unit: "month", every: 1, day: { on: "date", date: 31 }, missing: "last", until: feb },
      exceptions: { [feb]: { patch: { notes: "凭证" } } }, completions: { [feb]: at } });
    for (const scope of ["all", "thisAndFuture"] as const) {
      const result = changeJellySeries(value, start, scope, { start_date: moved, rule: value.rule }, at, "n");
      const next = (scope === "all" ? result.series : result.created)!;
      assert.equal(next.rule.until, feb);
      const list = jellyOccurrences([], [next], moved, `${year}-03-31`);
      assert.deepEqual(days(list), [moved, feb]);
      assert.deepEqual([list[1]!.notes, list[1]!.completed_at], ["凭证", at]);
    }
    const shortened = changeJellySeries(value, start, "all", { start_date: moved, rule: { ...value.rule, until: `${year}-02-20` } }, at, "n").series!;
    assert.equal(shortened.rule.until, `${year}-02-20`);
    assert.deepEqual(days(jellyOccurrences([], [shortened], moved, feb)), [moved]);
    const between = { ...value, rule: { ...value.rule, until: `${year}-03-15` } };
    assert.equal(changeJellySeries(between, start, "all", { start_date: moved }, at, "n").series!.rule.until, `${year}-03-14`);
  }
});
