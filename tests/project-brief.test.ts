import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import {
  composeProjectBrief,
  createBriefTime,
  createWorkbenchProjectBriefRenderer,
  currentBriefItem,
  type BriefEvent,
  type BriefProgressItem,
  type ProjectBriefInput,
} from "../apps/workbench/src/arrival/project-brief.js";
import { chinesePagePacks, withPagePacks } from "./fixtures/page-text-packs.js";

// The project brief: the line under the names of the project list (docs/design/whole-product, 项目入口), decided from what the public
// readers returned. It never fills a gap with a guess, so each test is a gap or a rule about one.

const NOW = "2026-10-01T10:00:00.000Z";
const hours = (n: number) => new Date(Date.parse(NOW) - n * 3_600_000).toISOString();

const goal = (id: string, status: BriefProgressItem["work_status"], hoursAgo: number, extra: Partial<BriefProgressItem> = {}): BriefProgressItem =>
  ({ item_id: id, title: `目标 ${id}`, work_status: status, next_hint: "", pending_decision_count: 0, updated_at: hours(hoursAgo), ...extra });
const event = (id: string, placement: BriefEvent["placement"], hoursAgo: number, extra: Partial<BriefEvent> = {}): BriefEvent =>
  ({ event_id: id, recent: placement == "occurred", title: `事项 ${id}`, summary: "", occurred_at: hours(hoursAgo), placement, needs_attention: false, open: null, source_title: "来源", ...extra });
const input = (extra: Partial<ProjectBriefInput> = {}): ProjectBriefInput =>
  ({ project_id: "p1", personal: false, opened_at: null, description: null, progress: [], events: [], now: NOW, ...extra });

const packs = chinesePagePacks();
const inChinese = <T>(draw: () => T): T => withPagePacks("zh", packs, draw);
const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
const renderer = createWorkbenchProjectBriefRenderer({ escapeHtml, dateTimeLocale: () => "zh-CN" });

test("the current goal is the open one touched last, and none when nothing is open", () => {
  assert.equal(currentBriefItem([goal("a", "open", 5), goal("b", "open", 1), goal("c", "completed", 0)])?.item_id, "b");
  assert.equal(currentBriefItem([goal("a", "completed", 1), goal("b", "cancelled", 2)]), null);
  assert.equal(currentBriefItem([]), null);
});

const composed = (extra: Partial<ProjectBriefInput> = {}) => composeProjectBrief(input(extra))!;
const line = (extra: Partial<ProjectBriefInput>) => composed(extra).line;
const drawn = (extra: Partial<ProjectBriefInput> = {}) => renderer.renderProjectBrief(composed(extra));

test("one sentence, from the nearest thing that was read: the item in play, what is ahead, all done, what just happened, what it is for", () => {
  const progress = [goal("done", "completed", 10), goal("old", "open", 30), goal("now", "open", 2, { next_hint: "先核对版本号" })];
  const events = [event("past", "occurred", 1), event("ahead", "today", 5), event("late", "active", 9)];
  assert.deepEqual(line({ progress, events, description: "一句话。" }), { kind: "current", title: "目标 now", detail: "先核对版本号" });
  assert.deepEqual(line({ progress: [goal("done", "completed", 10), goal("gone", "cancelled", 1)], events: [event("past", "occurred", 1)] }), { kind: "all-done", total: 1 }, "a cancelled item is not part of the count");
  assert.deepEqual(line({ progress: [goal("done", "completed", 10)], events }), { kind: "next", title: "事项 ahead" }, "what is ahead comes before what is over, newest first");
  const dated = (id: string, days: number) => event(id, "today", -24 * days, { scheduled_at: hours(-24 * days) });
  assert.deepEqual(line({ events: [dated("in ten days", 10), dated("tomorrow", 1), event("going", "active", 1)] }), { kind: "next", title: "事项 tomorrow" }, "of what has a day, the nearest");
  assert.deepEqual(line({ events: [event("past-2", "occurred", 3), event("past-1", "occurred", 1)], description: "一句话。" }), { kind: "recent", title: "事项 past-1", at: hours(1) });
  assert.deepEqual(line({ description: "一句话。" }), { kind: "description", text: "一句话。" });
  assert.deepEqual(line({}), { kind: "begin" });
});

test("what could not be read is not an empty project", () => {
  assert.equal(composeProjectBrief(input({ progress: null, events: null })), null);
  assert.equal(composeProjectBrief(input({ progress: [], events: null })), null, "progress with nothing in it does not stand in for the events nobody read");
  assert.deepEqual(line({ progress: null, events: null, description: "一句话。" }), { kind: "description", text: "一句话。" }, "what is known still says something true");
  assert.equal(composeProjectBrief(input({ progress: null })), null, "a project whose progress was not read is not one with nothing going on");
  assert.deepEqual([composed().partial, composed({ progress: null, description: "一句话。" }).partial, composed({ progress: [goal("a", "open", 1)], events: null }).partial], [false, true, true]);
  assert.equal(composed({ progress: null, description: "一句话。" }).summary.partial, true, "the page does not keep it in place of a whole one");
});

test("what waits on the person is listed by itself, newest first, three at most, and counted in full", () => {
  const events = [
    event("w1", "occurred", 9, { needs_attention: true }), event("w2", "today", 1, { needs_attention: true, summary: "明早九点前" }),
    event("w3", "active", 3, { needs_attention: true, summary: "", source_title: "待办" }), event("w4", "today", 12, { needs_attention: true }), event("quiet", "today", 2),
  ];
  const model = composed({ events, opened_at: hours(4) });
  assert.deepEqual(model.waits.map(wait => [wait.title, wait.caption]), [["事项 w2", "明早九点前"], ["事项 w3", "待办"], ["事项 w1", "来源"]], "a summary wins over the source's name");
  assert.deepEqual(model.summary, { project_id: "p1", waiting: 4, opened_at: hours(4), partial: false });
  assert.deepEqual(model.line, { kind: "next", title: "事项 quiet" }, "what waits is not said twice");
});

test("the count reads Home's events, and the decisions of open progress only when the events are unreadable", () => {
  const progress = [goal("a", "open", 1, { pending_decision_count: 2 }), goal("b", "open", 2, { pending_decision_count: 1 }), goal("c", "completed", 3, { pending_decision_count: 5 })];
  assert.equal(composed({ progress, events: [event("e", "today", 1, { needs_attention: true })] }).summary.waiting, 1);
  assert.equal(composed({ progress, events: null }).summary.waiting, 3, "decisions of open progress only");
});

test("time reads as people say it: just now, minutes, hours, yesterday, days, then a date", () => inChinese(() => {
  const time = createBriefTime({ dateTimeLocale: () => "zh-CN" }, "2026-10-01T10:00:00");
  const ago = (iso: string) => time.ago(iso);
  assert.equal(ago("2026-10-01T09:59:40"), "刚刚");
  assert.equal(ago("2026-10-01T09:30:00"), "30 分钟前");
  assert.equal(ago("2026-10-01T07:00:00"), "3 小时前");
  assert.equal(ago("2026-09-30T23:00:00"), "昨天");
  assert.equal(ago("2026-09-28T09:00:00"), "3 天前");
  assert.match(ago("2026-09-10T09:00:00"), /9月10日|9\/10/);
  assert.equal(time.ago(null), "");
  assert.equal(time.ago("not a date"), "");
  assert.equal(time.when("2026-10-01T08:05:00"), "今天 08:05");
  assert.equal(time.when("2026-09-30T22:14:00"), "昨天 22:14");
}));

test("the line says what is in play and what waits, leads to each, and escapes what a person typed", () => inChinese(() => {
  const progress = [goal("g1", "completed", 50), goal("g2", "open", 2, { title: "整理 <b>发布</b> 清单", next_hint: "先核对版本号" })];
  const events = [event("e1", "today", 1, { title: "周五前回复 <i>邮件</i>", needs_attention: true, summary: "等了两天", open: { surface: builtinPluginUuid("inbox"), id: "m 1", title: "邮件" } })];
  const html = drawn({ progress, events });
  assert.match(html, /<p class="credits-say"><span>正在进行「整理 &lt;b&gt;发布&lt;\/b&gt; 清单」：先核对版本号<\/span><\/p>/, "the item's own next hint, when nothing more is known");
  assert.match(html, /待你确认/, "what the mark means is read out");
  assert.match(html, /<strong>周五前回复 &lt;i&gt;邮件&lt;\/i&gt;<\/strong><small>等了两天<\/small>/);
  assert.doesNotMatch(html, /<b>发布<\/b>|<i>邮件<\/i>/);
  // BCC-09: the old brief link carries its plugin and item; opening it after that owner is removed is exercised by
  // tests/progress-absent-project.e2e.test.ts (no dialog, no Goal data, no page error).
  assert.match(html, new RegExp(String.raw`href="\/projects\/p1\/\?openPlugin=${builtinPluginUuid("inbox")}&amp;openItem=m\+1&amp;openTitle=%E9%82%AE%E4%BB%B6"`));
  // The recorded progress outranks the hint when the host read one.
  const detailed = drawn({ progress, current_id: "g2", current_detail: "已完成两项，剩发布说明。" });
  assert.match(detailed, /已完成两项，剩发布说明。/);
  assert.doesNotMatch(detailed, /先核对版本号|credits-waits/, "nothing waits, so nothing stands there");
  assert.match(drawn({ progress: [goal("a", "completed", 3), goal("b", "completed", 2)] }), /2 项都完成了/);
}));

test("with nothing to tell, the line says how to begin and claims nothing; the personal space says what it is for", () => inChinese(() => {
  assert.match(drawn(), /还没有近况。可在下方输入任务开始，或直接进入项目。/);
  const personal = drawn({ project_id: "personal", personal: true, progress: [goal("a", "open", 1)] });
  assert.match(personal, /不属于任何项目的资料与临时工作/);
  assert.doesNotMatch(personal, /目标 a/, "the personal space has no project's progress");
}));

test("a brief that could not be read says so once, with the way to read it again; while it is read, a reader is told", () => inChinese(() => {
  assert.match(renderer.renderProjectBriefError(), /未能读取项目近况，仍可直接打开项目。[\s\S]*data-act="retry-brief"[\s\S]*重试/);
  const part = drawn({ progress: [goal("a", "open", 1)], events: null });
  assert.match(part, /正在进行「目标 a」[\s\S]*data-aside><span>部分内容未能读取。<\/span>[\s\S]*data-act="retry-brief"/, "what was read is said, and that there may be more");
  assert.doesNotMatch(drawn(), /部分内容未能读取/);
  assert.match(renderer.renderProjectBriefLoading(), /aria-busy="true"/);
}));

test("The arrival brief keeps the recorded progress with its own open item", () => {
  const progress = [goal("new", "open", 1), goal("focused", "open", 9), goal("closed", "completed", 6)];
  const detail = "只有当前目标的说明";
  assert.deepEqual(line({ progress, current_id: "focused", current_detail: detail }), { kind: "current", title: "目标 focused", detail });
  for (const current_id of ["closed", "missing"]) assert.deepEqual(line({ progress, current_id, current_detail: detail }), { kind: "current", title: "目标 new", detail: null });
});
