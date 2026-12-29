import assert from "node:assert/strict";
import test from "node:test";
import type { ElsewhereProject, ElsewhereReadResult, ProjectLineRow } from "@molis-ai/molis-work-contracts/services/project-line";
import type { WorkPath } from "@molis-ai/molis-work-contracts/services/work-line";
import { createAway } from "../apps/workbench/src/browser/matters/away.js";
import { buildPathView, readPath } from "../apps/workbench/src/browser/matters/model.js";
import { createRelationReader, markOf } from "../apps/workbench/src/browser/matters/relations.js";
import { projectLineNow } from "../apps/workbench/src/arrival/project-line.js";
import { dayWords } from "../apps/workbench/src/matters-words.js";
import { format } from "@molis-ai/molis-work-plugin-sdk/ui";
import { chinesePagePacks, pageTextForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

// The other projects' matters as the personal space's page holds them (122-3 ⑤, specs/work-mainline/contract-design.md §12): what is read when,
// what is said of a line that did not come, and one row for each matter that waits.

const row = (title: string, way: ProjectLineRow["way"], more: Partial<ProjectLineRow> = {}): ProjectLineRow => ({ title, subjects: [{ kind: "todo_item", id: title }], way, open: null, ...more });
const readAt = new Date(2020, 0, 2, 14, 35).toISOString();
const project = (id: string, more: Partial<ElsewhereProject> = {}): ElsewhereProject => ({ project_id: id, title: `项目${id}`, joined: true, live: true, line: { read_at: readAt, past: null, now: null, rows: [], waiting: 0, yours: 0 }, ...more });
const inChinese = <T>(run: () => T): T => withPagePacks("zh", chinesePagePacks(), run);
const empty: WorkPath = { done: [], now: [], ahead: [], idle: [] };

function eachLocale(check: (text: ReturnType<typeof pageTextForPacks>, when: string) => void) {
  for (const locale of ["zh", "en", "ja"]) {
    const packs = [shippedPagePack("workbench", locale)];
    withPagePacks(locale, packs, () => check(pageTextForPacks(locale, packs), format.date(readAt, "date") + " " + format.date(readAt, "time")));
  }
}

function expectNotes(away: ReturnType<typeof createAway>, ...keys: string[]) {
  eachLocale((text, when) => {
    const expected = keys.map(key => [text(key, { when })]);
    assert.deepEqual(away.groups().map(group => group.notes), expected);
    for (const [index, row] of away.scene("").says.entries()) assert.deepEqual(row.lines.slice(0, -1), expected[index]);
  });
}

/** The page's side of the read: each call waits until it is answered here. */
function page() {
  const calls: { body: { all?: boolean; fresh: boolean }; answer(projects: ElsewhereProject[]): Promise<void>; fail(): Promise<void> }[] = [], said: unknown[] = [], window = new EventTarget();
  let drawn = 0;
  Object.assign(globalThis, { window });
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  const call = (_path: string, body: unknown) => new Promise<never>((resolve, reject) => { calls.push({ body: body as { fresh: boolean },
    answer: projects => { resolve({ everything: false, projects } satisfies ElsewhereReadResult as never); return settle(); }, fail: () => { reject(new Error("no")); return settle(); } }); });
  const away = createAway({ call, projectId: "personal", toast: (error: unknown) => { said.push(error); } } as never, () => true, () => false, () => { drawn += 1; });
  return { away, calls, said, settle, drawn: () => drawn, allowed: () => { window.dispatchEvent(new Event("molis:authorization-changed")); return settle(); } };
}

test("what the settings take back is asked for again at once, not at the next minute", async () => {
  const { away, calls, allowed } = page(), first = globalThis.window;
  await allowed();
  assert.equal(calls.length, 0, "a page that was never looked at asks nothing");
  void away.now(); await calls[0]!.answer([project("甲")]);
  assert.deepEqual([away.ready(), calls.map(one => one.body.fresh)], [true, [false, true]]);
  const other = page();
  void other.away.now(); await other.calls[0]!.answer([project("甲"), project("乙", { line: null })]);
  await other.allowed();
  assert.deepEqual([other.away.ready(), other.calls.length], [false, 3], "also while one that was never kept is still being read");
  Object.assign(globalThis, { window: first });
  await allowed();
  await calls[2]!.answer([]);
  assert.deepEqual(away.read()!.projects, [], "gone, whatever the one before still says");
  await calls[1]!.answer([project("甲")]);
  assert.deepEqual(away.read()!.projects, []);
});

test("choosing waits for every project, also when the page's own reading comes between, and a second press is no second one", async () => {
  const { away, calls, said } = page(), opened = away.open();
  assert.deepEqual([await away.open(), calls.length], [false, 1]);
  void away.now();
  assert.deepEqual(calls.map(one => one.body.all), [true, true], "the one that comes between asks for them all too");
  await calls[0]!.answer([]); await calls[1]!.answer([project("甲", { joined: false })]);
  assert.deepEqual([await opened, away.read()!.projects.length], [true, 1]);
  const again = away.open(); await calls.at(-1)!.fail();
  assert.deepEqual([await again, said.length], [false, 1], "and what fails is said to whoever pressed");
});

test("until the joined projects are known nothing is settled; not being able to read them settles it too", async () => {
  const { away, calls, drawn } = page();
  void away.now(); assert.equal(away.ready(), false);
  await calls[0]!.fail();
  assert.deepEqual([away.ready(), drawn()], [true, 1]);
});

test("an open project that was never kept is waited for: what it has may go before everything here", async () => {
  const { away, calls } = page();
  void away.now(); await calls[0]!.answer([project("甲"), project("乙", { line: null })]);
  assert.equal(away.ready(), false);
  await calls[1]!.fail();
  assert.equal(away.ready(), true);
  expectNotes(away, "workbench.matters.away-stale", "workbench.matters.away-failed");
  const other = page();
  void other.away.now(); await other.calls[0]!.answer([project("甲"), project("乙", { live: false, line: null })]);
  assert.equal(other.away.ready(), true, "one that is asleep is not waited for");
});

test("an open project that does not answer is said not to have, not that it was never opened, and stays so until it answers", async () => {
  const { away, calls } = page();
  void away.now(); await calls[0]!.answer([project("甲", { line: null })]);
  expectNotes(away, "workbench.matters.away-reading");
  await calls[1]!.answer([project("甲", { line: null, unread: true })]);
  expectNotes(away, "workbench.matters.away-failed");
  void away.now(); await calls[2]!.answer([project("甲")]);
  expectNotes(away, "workbench.matters.away-stale");
  await calls[3]!.answer([project("甲")]);
  expectNotes(away, "workbench.matters.clear");
  void away.now(); await calls[4]!.answer([project("甲", { live: false, line: null })]);
  expectNotes(away, "workbench.matters.away-unread");
  await calls[5]!.answer([project("甲", { live: false })]);
  expectNotes(away, "workbench.matters.away-kept");
});

test("a partial project never claims to be clear, even without a first row", async () => {
  const { away, calls } = page();
  const partial = { ...project("甲").line!, partial: true as const };
  void away.open();
  const ready = [project("甲", { line: partial }), project("乙", { joined: false, line: partial }),
    project("丙", { joined: false, live: false }), project("丁", { joined: false })];
  await calls[0]!.answer(ready);
  await calls[1]!.answer(ready);
  eachLocale(text => {
    assert.deepEqual(away.groups()[0]?.notes, [text("workbench.project-line.part-not-read")]);
    const { says, names } = away.scene("");
    assert.deepEqual(says[1]?.lines.slice(0, -1), [text("workbench.project-line.part-not-read")]);
    assert.deepEqual(names.map(entry => entry.mark), [
      text("workbench.matters.away-is-joined"), text("workbench.matters.away-partial"),
      text("workbench.matters.away-last-read"), text("workbench.matters.away-none"),
    ]);
  });
});

test("every matter of theirs that waits for another one has its row, however many there are", async () => {
  const { away, calls } = page(), waits = (title: string) => row(title, { code: "after", first: "x" }, { other: `${title}的前一件` });
  void away.now(); await calls[0]!.answer([project("甲", { line: { ...project("甲").line!, rows: [waits("送印"), waits("寄出")] } }), project("乙", { line: { ...project("乙").line!, rows: [waits("开工")] } })]);
  const view = { mainline: { groups: [], orders: [], items: [], completed: [], first: null }, resolved: {}, sources: [], makes: [] };
  const { ahead } = inChinese(() => buildPathView({ view, path: away.into(empty), just: undefined, starting: "", askingDay: undefined, earlierOpen: false, open: "", settled: [], things: new Map(), pluginTitle: () => "", questions: () => [], linked: undefined, kin: () => "", away } as never));
  assert.deepEqual(ahead.map(one => [one.title, one.of]), [["送印", "项目甲"], ["寄出", "项目甲"], ["开工", "项目乙"]]);
});

test("S-mainline-own-line what was found with another project is read again once a minute while the page is before the person, or when they press, and nowhere else", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const window = { setTimeout: (run: () => void, wait: number) => setTimeout(run, wait) }, document = { hidden: false }, before = [globalThis.window, globalThis.document];
  Object.assign(globalThis, { window, document }); t.after(() => { Object.assign(globalThis, { window: before[0], document: before[1] }); });
  const asked: boolean[] = [], at = { shown: true, card: false, joined: "p", fails: false }, one = { relation_id: "r", a: { item_id: "a" }, b: { item_id: "b", project: { project_id: "p" } } };
  const call = async (_path: string, body: { across?: boolean }) => { asked.push(body.across === true); if (at.fails) throw new Error("no"); return { relations: [], since: "", missing: [], ...(body.across ? { across: { relations: [one], missing: [] } } : {}) } as never; };
  const reader = createRelationReader({ call, view: { read: () => ({ mainline: { groups: [{ items: [1, 2] }], orders: [] } }) } } as never, () => at.shown || at.card, () => {}, () => [], () => at.joined, () => at.shown);
  const settle = () => new Promise<void>(resolve => setImmediate(resolve)), told = () => reader.read().found!.relations.length, goes = async (what: () => unknown) => { asked.length = 0; what(); await settle(); await settle(); return [...asked]; };
  const changes = () => { reader.later(); t.mock.timers.tick(700); };
  assert.deepEqual([await goes(reader.now), told()], [[true], 1], "opened");
  for (let press = 0; press < 3; press += 1) assert.deepEqual([await goes(changes), told()], [[false], 1], "something changed: this space's own are read, the other project is not");
  assert.deepEqual(await goes(() => t.mock.timers.tick(60_000)), []); assert.deepEqual(await goes(() => t.mock.timers.tick(700)), [true], "a minute on");
  assert.deepEqual(await goes(reader.fresh), [true], "pressed for");
  assert.deepEqual(await goes(() => { at.joined = "p q"; changes(); }), [true], "which projects are joined was changed");
  // Its page is not there, and only a card of this space's own is: under the circle, or under a reply.
  Object.assign(at, { shown: false, card: true });
  await goes(() => t.mock.timers.tick(60_000));
  assert.deepEqual([await goes(changes), await goes(reader.now), told()], [[false], [false], 0]);
  Object.assign(at, { shown: true }); document.hidden = true;
  assert.deepEqual([await goes(reader.now), told()], [[false], 1], "nor behind another window; what was told stays there");
  document.hidden = false; at.fails = true;
  assert.deepEqual([await goes(reader.now), reader.read().failed], [[true], true]);
  at.fails = false;
  assert.deepEqual([await goes(changes), reader.read().failed, told()], [[false], true, 1], "what could not be read stays said, though this space's own can be");
  at.fails = true; at.joined = "q"; await goes(changes); at.fails = false;
  assert.deepEqual([await goes(changes), told()], [[false], 0], "of a project that was taken out nothing is left, also while the others cannot be read");
  at.joined = "p q";
  assert.deepEqual([await goes(reader.now), reader.read().failed, told()], [[true], false, 1], "read at last");
});

test("pure YYYY-MM-DD calendar dates do not shift back a day or append a time under negative UTC offsets", () => {
  const prevTz = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  try {
    // 2026-12-28T12:00:00Z is 2026-12-28 04:00 local in America/Los_Angeles, while new Date("2026-12-28") is 2026-12-27 16:00 local!
    const now = new Date("2026-12-28T12:00:00.000Z");
    const todayWords = inChinese(() => dayWords("2026-12-28", now));
    assert.equal(todayWords, "今天", "pure YYYY-MM-DD for today stays today with no 16:00 suffix");
    const yesterdayWords = inChinese(() => dayWords("2026-12-27", now));
    assert.equal(yesterdayWords, "2026年12月27日", "pure YYYY-MM-DD for yesterday does not shift to 26th or append 16:00");
    assert.equal(inChinese(() => dayWords("2026-12-27", now, true)), "12月27日", "compact pure YYYY-MM-DD stays on 27th with no time");

    const line = projectLineNow({
      read_at: "2026-12-28T09:00:00.000Z",
      waiting: 0,
      yours: 1,
      past: null,
      now: { title: "寄合同", subjects: [], reason: { code: "due", at: "2026-12-28" }, open: null },
      rows: [],
    }, now);
    assert.equal(line?.now?.reason.code, "due", "projectLineNow keeps today's YYYY-MM-DD as due, not overdue");

    const path = readPath(
      { mainline: { groups: [], orders: [], items: [], completed: [], first: null }, resolved: {}, subject_items: {}, task_items: {}, sources: [{ kind: "todo_item", complete: true }], makes: [] } as never,
      {
        state: "ready",
        events: [{ event_id: "e1", id: "e1", subject: { kind: "todo_item", id: "t1" }, title: "交表", summary: "", content: "", facts: [], category: "personal", placement: "active", occurred_at: "2026-12-28T09:00:00.000Z", scheduled_at: "2026-12-28", needs_attention: false, open: null, source: { capability_id: "todo.events", provider_id: "todo" }, origin: { surface: "todo", title: "待办", icon: "check" }, wing: "next", rank: 0, waiting: false, tasks: { running: 0, waiting: 0, refs: [] } }],
        tasks: [],
        putOffs: [],
      } as never,
      now,
    );
    assert.equal(path.now[0]?.reason.code, "due", "matters readPath keeps today's YYYY-MM-DD as due, not overdue");

    const todayLocal = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const yesterday = new Date(Date.now() - 86_400_000);
    const yesterdayLocal = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, "0")}-${String(yesterday.getDate()).padStart(2, "0")}`;
    const mark = inChinese(() => markOf({ who: "person", item_id: "m1", did: "changed", at: yesterdayLocal }));
    assert.doesNotMatch(mark, /16:00|17:00/u, `markOf omits time for pure calendar date (${todayLocal}/${yesterdayLocal})`);
  } finally {
    if (prevTz === undefined) delete process.env.TZ; else process.env.TZ = prevTz;
  }
});
