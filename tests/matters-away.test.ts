import assert from "node:assert/strict";
import test from "node:test";
import type { ElsewhereProject, ElsewhereReadResult, ProjectLineRow } from "@molis-ai/molis-work-contracts/services/project-line";
import type { WorkPath } from "@molis-ai/molis-work-contracts/services/work-line";
import type { WorkLineEvent } from "@molis-ai/molis-work-contracts/services/mainline";
import { createAway, turnsAt } from "../apps/workbench/src/browser/matters/away.js";
import { asSaid, buildPathView, readPath } from "../apps/workbench/src/browser/matters/model.js";
import type { Relation } from "@molis-ai/molis-work-contracts/services/relations";
import { createRelationReader, linkedNow, markOf, matterKin, sceneView } from "../apps/workbench/src/browser/matters/relations.js";
import { renderMenuPath, renderPath } from "../apps/workbench/src/matters-parts.js";
import { projectLineNow } from "../apps/workbench/src/arrival/project-line.js";
import { dayWithin, dayWords, sentences } from "../apps/workbench/src/matters-words.js";
import { chinesePagePacks, shippedPagePack, withPagePacks, pageTextForPacks } from "./fixtures/page-text-packs.js";
import { format } from "@molis-ai/molis-work-plugin-sdk/ui";
import { changedElsewhere, platformChangeReader } from "../apps/workbench/src/browser/shell-event-stream.js";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";

// The other projects' matters as the personal space's page holds them (122-3 ⑤, specs/work-mainline/contract-design.md §12): what is read when,
// what is said of a line that did not come, and one row for each matter that waits.

const row = (title: string, way: ProjectLineRow["way"], more: Partial<ProjectLineRow> = {}): ProjectLineRow => ({ title, subjects: [{ kind: "todo_item", id: title }], way, open: null, ...more });
const readAt = new Date(2020, 0, 2, 14, 35).toISOString();
const project = (id: string, more: Partial<ElsewhereProject> = {}): ElsewhereProject => ({ project_id: id, title: `项目${id}`, joined: true, live: true, line: { read_at: readAt, past: null, now: null, rows: [], waiting: 0, yours: 0 }, ...more });
const stepsIn = ({ line }: ElsewhereProject) => [...line?.now ? [line.now] : [], ...line?.rows ?? []];
const inChinese = <T>(run: () => T): T => withPagePacks("zh", chinesePagePacks(), run);
const empty: WorkPath = { done: [], now: [], ahead: [], idle: [], resting: [] };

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
  let hear: (project: string | null) => void = () => {};
  const away = createAway({ call, projectId: "personal", toast: (error: unknown) => { said.push(error); }, heardElsewhere: (run: typeof hear) => { hear = run; } } as never, () => true, () => false, () => { drawn += 1; });
  return { away, calls, said, settle, hear: (project: string | null) => hear(project), drawn: () => drawn, allowed: () => { window.dispatchEvent(new Event("molis:authorization-changed")); return settle(); } };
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

test("the other projects are read again once one of them changed: not in between, not for one that is not shown, and a busy one no more than once a minute", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-20T02:00:00.000Z") });
  const { away, calls, hear } = page(), kept = globalThis.document;
  Object.assign(globalThis, { document: { hidden: false } }); t.after(() => { Object.assign(globalThis, { document: kept }); });
  Object.assign(globalThis.window, { setTimeout: globalThis.setTimeout });
  /** Each look asks twice: what was kept, then what the open ones say now. */
  const looks = () => calls.filter(one => !one.body.fresh).length;
  away.watch(true); void away.now(); await calls[0]!.answer([project("甲")]); await calls[1]!.answer([project("甲")]);
  t.mock.timers.tick(10 * 60_000);
  assert.equal(looks(), 1, "nothing changed");
  hear("乙"); t.mock.timers.tick(60_000);
  assert.equal(looks(), 1, "not one that is shown here");
  hear("甲"); hear("甲"); t.mock.timers.tick(700);
  assert.equal(looks(), 2, "soon after the first change");
  await calls[2]!.answer([project("甲")]); await calls[3]!.answer([project("甲")]);
  for (let second = 0; second < 59; second += 1) { hear("甲"); t.mock.timers.tick(1_000); }
  assert.equal(looks(), 2);
  t.mock.timers.tick(1_000);
  assert.equal(looks(), 3, "what came meanwhile is read then");
  hear(null); away.watch(false); t.mock.timers.tick(120_000);
  assert.equal(looks(), 3, "a page out of view reads nothing");
  away.watch(true); hear(null); t.mock.timers.tick(700);
  assert.equal(looks(), 4, "what was missed is not known, so it is read");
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
  const view = { mainline: { groups: [], orders: [], items: [], completed: [], first: null }, resolved: {}, counts: { items: {}, groups: {} }, sources: [], makes: [] };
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
      { mainline: { groups: [], orders: [], items: [], completed: [], first: null }, resolved: {}, counts: { items: {}, groups: {} }, subject_items: {}, task_items: {}, sources: [{ kind: "todo_item", complete: true }], makes: [] } as never,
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

test("122-3 what is said of two matters is what happened to them: which of the two is done, and who has not changed it yet", () => {
  const at = "2026-12-20T02:00:00.000Z", sides = { a: { item_id: "a", title: "更新入场指引" }, b: { item_id: "b", title: "补充排队须知" } }, order = (more: object): Relation => ({ relation_id: "r", kind: "order", ...sides, reason: { code: "both_change", subject: { kind: "note", id: "n", title: "入场指引" } }, evidence: [], found_by: "platform", state: "linked", ...more }) as Relation;
  const inside = (relation: Relation, id: string) => inChinese(() => matterKin({ relations: [relation], since: at, missing: [] }, false, id)).replace(/<[^>]+>/gu, "|");
  assert.ok(inside(order({ first_done: true }), "a").includes("已完成，轮到「补充排队须知」"), "in the one that is done");
  assert.ok(inside(order({ first_done: true }), "b").includes("「更新入场指引」已完成"), "in the one whose turn it is");
  assert.ok(inside(order({}), "a").includes("「更新入场指引」标为完成后，提醒你处理「补充排队须知」。"));
  assert.ok(inside(order({ kind: "affected", state: "open", reason: { code: "basis_changed", subject: { kind: "note", id: "n", title: "报名表" } } }), "b").includes("引用的「报名表」已在「更新入场指引」中修改"));
  const says = (did: string) => { const relation = order({ evidence: [{ who: "conversation", item_id: "a", did: "changed", at }, { who: "conversation", item_id: "b", did, at }] }); return inChinese(() => sceneView({ relation, a: "a", b: "b" }, "a", id => id)).caption; };
  assert.deepEqual([says("changed"), says("wants")], ["两个事项都修改过同一项内容", "两个事项都要修改同一项内容"]);
  // Done as its own plugin says it, a matter is not on the line: what the page picks to draw has both of its rows.
  const view = (done: boolean) => ({ mainline: { groups: [{ items: [{ item_id: "a" }, { item_id: "b" }, { item_id: "c" }] }], items: [] }, resolved: {}, counts: { items: {}, groups: {}, done: done ? ["a"] : [] } }) as never, open = (relation_id: string, a: string, b: string) => order({ relation_id, kind: "contention", state: "open", a: { item_id: a, title: a }, b: { item_id: b, title: b } });
  // Records that are past their time were cleared; where the app stopped short, what came before that is still there.
  const gap = (code: "expired" | "lost") => inChinese(() => matterKin({ relations: [], since: at, missing: [{ code, from: at, to: "2026-12-21T02:00:00.000Z" }] }, false, "a"));
  assert.deepEqual([gap("expired").includes("已清除"), gap("lost").includes("已清除"), gap("lost").includes("有一段时间没有工作记录")], [true, false, true]);
  const found = { relations: [open("one", "a", "b"), open("two", "b", "c")], since: at, missing: [] };
  assert.deepEqual([false, true].map(done => linkedNow(found, view(done), "", undefined)?.relation.relation_id), ["one", "two"]);
});

test("122-3 in English a day inside a sentence is written small, and two sentences have a space between them", () => {
  const english = <T>(run: () => T): T => withPagePacks("en", [shippedPagePack("workbench", "en")], run), now = new Date(2026, 11, 20, 12), at = (day: number) => new Date(2026, 11, day, 9, 30).toISOString();
  assert.deepEqual(english(() => [dayWithin(at(20), now), dayWithin(at(19), now), dayWords(at(20), now)].map(one => one.split(" ")[0])), ["today", "yesterday", "Today"]);
  assert.equal(english(() => sentences(["One.", "Two.", "Three."])), "One. Two. Three.");
  assert.equal(inChinese(() => sentences(["一。", "二。"])), "一。二。");
});

test("122-4 a conversation the person just finished or put back moves at once, until the next full read", () => {
  const event = (id: string, left_open?: boolean) => ({ id, ...(left_open === undefined ? {} : { left_open }) }) as WorkLineEvent, line = (...events: WorkLineEvent[]) => ({ events, tasks: [], putOffs: [], state: "ready" as const });
  const said = new Map([["a", { open: false, after: 2 }], ["b", { open: true, after: 2 }], ["gone", { open: false, after: 2 }], ["runs", { open: false, after: 2 }]]), shown = (read: ReturnType<typeof line>, started = 1) => asSaid({ ...read, started }, said).events.map(one => [one.id, one.left_open]);
  assert.deepEqual(shown(line(event("a", true), event("b", false), event("runs"), event("c", true))), [["a", false], ["b", true], ["runs", undefined], ["c", true]]);
  assert.deepEqual([...said.keys()], ["a", "b"], "under way again, or no longer there, nothing is left to say");
  assert.deepEqual(shown(line(event("a", false), event("b", false))), [["a", false], ["b", true]]);
  // Left open again somewhere else since: what was pressed here says nothing over that.
  assert.deepEqual(shown(line(event("a", true), event("b", true)), 3), [["a", true], ["b", true]]);
});

test("122-4 a later full read wins even if a second window reversed the change before its first echo", () => {
  const said = new Map([["a", { open: true, after: 2 }]]);
  const shown = (started: number, left_open: boolean) => asSaid({ started, events: [{ id: "a", left_open } as WorkLineEvent], tasks: [], putOffs: [], state: "ready" }, said).events[0]!.left_open;
  assert.equal(shown(1, false), true, "an earlier read finished after the write");
  assert.equal(shown(3, false), false, "the intervening open state was never seen");
  assert.equal(shown(4, false), false);
  said.set("a", { open: false, after: 5 });
  assert.equal(shown(4, true), false, "undo before the earlier read returned");
  assert.equal(shown(6, true), true, "a later change wins in either direction");
});

test("122-4 what was left open is one of the paused rows, with a way on and a way to finish it; finished, it can be put back, and one in a matter has neither", () => {
  const over = (id: string, left_open: boolean) => ({ id, subject: { kind: "assistant_work", id }, title: id, summary: "14:20 已回复", occurred_at: "2026-12-20T02:00:00.000Z", left_open }) as WorkLineEvent;
  const view = { mainline: { groups: [], orders: [], items: [], completed: [], first: null }, resolved: {}, subject_items: { "assistant_work:inside": "A" }, task_items: {}, counts: { items: {}, groups: {} }, sources: [], makes: [] };
  const path: WorkPath = { ...empty, done: [over("ended", false), over("inside", false)], resting: [{ key: "k1", subject: { kind: "assistant_work", id: "speaker" }, title: "找嘉宾", event: over("speaker", true), asks: [] }] };
  const build = (path: WorkPath, more: object = {}) => inChinese(() => buildPathView({ view, path, just: undefined, starting: "", earlierOpen: false, open: "", settled: [], pluginTitle: () => "", questions: () => "", detail: () => "", linked: undefined, ...more } as never));
  const shown = build(path);
  assert.deepEqual([shown.resting, shown.earlier.map(one => [one.title, one.back])], [[{ key: "k1", title: "找嘉宾", note: "14:20 已回复", left: true as const }], [["inside", undefined], ["ended", true]]]);
  const page = inChinese(() => renderPath(shown)), menu = inChinese(() => renderMenuPath(shown, new Map(), false));
  assert.deepEqual([...page.matchAll(/data-mt-(carry|over|back-open)="([^"]+)"/gu)].map(one => one.slice(1)), [["back-open", "ended"], ["carry", "k1"], ["over", "k1"], ["carry", "k1"]]);
  assert.match(page, /aria-label="将「找嘉宾」标为完成"/u);
  assert.match(menu, /data-mt-carry="k1"/u);
  assert.doesNotMatch(page + menu, /data-mt-start/u, "it is no matter that could be started");
  assert.doesNotMatch(page, /data-mt-resting-more/u);
  // Months of them do not push what has not started off the page: the latest stand there, and the rest are one press away.
  const many: WorkPath = { ...path, resting: Array.from({ length: 8 }, (_, at) => ({ ...path.resting[0]!, key: `k${at}` })) }, few = build(many), all = build(many, { restingOpen: true });
  assert.deepEqual([few.resting.length, few.restingMore, all.resting.length, all.restingMore], [5, 3, 8, 0]);
  assert.match(inChinese(() => renderMenuPath(few, new Map(), false)), /data-mt-resting-more/u);
  assert.match(inChinese(() => renderPath(few)), /data-mt-resting-more[^>]*>[\s\S]*显示其余 3 段对话/u);
});

test("they are read once more when a time comes that changes what stands here, and after a read that failed until one succeeds; not on a beat", async t => {
  const start = Date.parse("2026-12-20T02:00:00.000Z");
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: start });
  const kept = globalThis.document;
  Object.assign(globalThis, { document: { hidden: false } }); t.after(() => { Object.assign(globalThis, { document: kept }); });
  const looks = ({ calls }: ReturnType<typeof page>) => calls.filter(one => !one.body.fresh).length, line = project("甲").line!;
  const at = new Date(start + 5 * 3_600_000).toISOString(), timed = project("甲", { line: { ...line, rows: [{ title: "发布会", subjects: [{ kind: "event", id: "e" }], way: { code: "dated", at } }] } as never });
  assert.equal(turnsAt(stepsIn(timed), start), Date.parse(at));
  assert.equal(turnsAt(stepsIn(timed), Date.parse(at)), new Date(start).setHours(24, 0, 0, 0), "then the day is over next");

  const due = page(); Object.assign(globalThis.window, { setTimeout: globalThis.setTimeout });
  due.away.watch(true); void due.away.now(); await due.calls[0]!.answer([timed]); await due.calls[1]!.answer([timed]);
  t.mock.timers.tick(5 * 3_600_000 - 1_000);
  assert.equal(looks(due), 1);
  t.mock.timers.tick(3_000);
  assert.equal(looks(due), 2);
  due.away.watch(false); t.mock.timers.tick(48 * 3_600_000);
  assert.equal(looks(due), 2, "a page out of view reads nothing");

  const silent = page(); Object.assign(globalThis.window, { setTimeout: globalThis.setTimeout });
  silent.away.watch(true); void silent.away.now(); await silent.calls[0]!.fail();
  silent.hear("甲"); t.mock.timers.tick(59_000);
  assert.equal(looks(silent), 1);
  t.mock.timers.tick(1_000);
  assert.equal(looks(silent), 2, "nothing was read yet, so nobody knows whose change it is");
  await silent.calls[1]!.answer([project("甲")]); await silent.calls[2]!.answer([project("甲", { unread: true })]);
  t.mock.timers.tick(60_000);
  assert.equal(looks(silent), 3, "one that is open did not answer");
  await silent.calls[3]!.answer([project("甲")]); await silent.calls[4]!.answer([project("甲")]);
  t.mock.timers.tick(10 * 60_000);
  assert.equal(looks(silent), 3);
});

test("which words are a change of another project: theirs by name, the Assistant's of any, and none that is this page's own or only an answer", () => {
  const told = (frame: object) => changedElsewhere({ seq: 1, ...frame } as ShellEventFrame, "own");
  assert.deepEqual([told({ kind: "attention", partition_id: "a" }), told({ kind: "attention", partition_id: null }), told({ kind: "attention", partition_id: "own" })], ["a", null, undefined]);
  const invalid = (more: object) => told({ kind: "invalidate", plugin_uuid: "p", topics: ["mainline"], partition_id: "a", ...more });
  assert.deepEqual([invalid({}), invalid({ topics: ["self"] }), invalid({ reader_partition_id: "own" }), invalid({ partition_id: null }), invalid({ partition_id: "own" })], ["a", undefined, undefined, undefined, undefined]);
  assert.deepEqual([told({ kind: "directory", partition_id: "a" }), told({ kind: "directory", partition_id: null }), told({ kind: "reset" }), told({ kind: "platform", topic: "sync", partition_id: null })], ["a", undefined, null, undefined]);
});

test("a page reads a platform topic again for its own project and for the Home, not for another project", () => {
  let read = 0;
  const own = platformChangeReader("sessions", () => { read += 1; }, undefined, "a"), frame = (topic: "sessions" | "sync", partition_id: string | null): ShellEventFrame => ({ seq: 1, kind: "platform", topic, partition_id });
  own.frame(frame("sessions", "b")); own.frame(frame("sync", "a"));
  assert.equal(read, 0);
  own.frame(frame("sessions", "a")); own.frame(frame("sessions", null)); own.frame({ seq: 2, kind: "reset" });
  assert.equal(read, 3);
  platformChangeReader("sessions", () => { read += 1; }).frame(frame("sessions", "b"));
  assert.equal(read, 4, "a reader that names no project hears them all");
});
