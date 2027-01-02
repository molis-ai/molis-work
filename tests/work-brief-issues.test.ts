/** 117-4: briefs written at the times the person set, each a brief of its own (`plugins/native/work-brief/src/issues.ts`). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { ActionError, type SelfRunningCollection } from "@molis-ai/molis-work-contracts/platform/actions";
import { assistantScheduledActions } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import type { PresentationLede } from "@molis-ai/molis-work-contracts/platform/presentation";
import { WORK_BRIEF_PLUGIN_ID, workBriefActions, workBriefPresentationActions } from "@molis-ai/molis-work-plugin-work-brief";
import { workbench as workBriefWorkbench } from "@molis-ai/molis-work-plugin-work-brief/registration";
import { issueActions, type IssuesView, type RunLine } from "../plugins/native/work-brief/dist/issue-actions.js";
import { timeBefore } from "../plugins/native/work-brief/dist/rhythm.js";
import { briefIssueBench, fridays, MAIL, morning, PROJECT, SHOP, weekdays } from "./fixtures/brief-issue-bench.js";
import { pageTextScript } from "./fixtures/page-text.js";
import { settingsModule } from "./fixtures/workbench-browser-module.js";

const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;
const overview = workBriefPresentationActions.find(one => one.capability_id.endsWith(".overview"))!;

test("nothing is written until the person turns it on; from then one issue at each time, from where the last one ended", async t => {
  const b = await briefIssueBench(t);
  await b.at(morning(16));
  assert.equal(b.works.size, 0);
  const { rhythm_id, next_at, kind } = await b.rhythm({ focus: "  报名先说  " });
  assert.deepEqual([next_at, kind], [morning(17), "daily"]);
  await b.at(morning(17));
  const { input } = b.last();
  assert.equal(b.works.size, 1);
  assert.match(input.text, /重点关注：报名先说$/u, "the person's words as they wrote them");
  assert.match(input.text, /最多三句话。\n这是首期简报/u);
  assert.deepEqual([input.report, input.skills?.[0]?.skill_id], [{ action: issueActions.take.capability_id, input: { run_id: input.request_id } }, "work-report"]);
  await b.handIn();
  await b.ends();
  await b.at(morning(18));
  await b.handIn();
  await b.ends();
  const { issues, runs } = await b.view();
  assert.deepEqual(issues.items.map(({ issue }) => [issue.from, issue.to, issue.first ?? false]), [[morning(17), morning(18), false], [morning(16), morning(17), true]], "the first covers the last weekday");
  assert.deepEqual([runs, issues.items[0]!.issue.rhythm_id, b.failures], [[], rhythm_id, []]);
  await b.call(issueActions.setEnabled, { rhythm_id, enabled: false });
  await b.at(morning(21));
  assert.equal(b.works.size, 2, "off, no time comes and no model is asked");
});

test("a time is written once: the same wake again, a restart before the conversation is known and one after it make no second issue", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm();
  // The Host stops while it asks: nothing can be written down after that.
  b.world.open = async () => { b.world.authority = () => { throw new Error("The Host stopped"); }; throw new Error("The Host stopped"); };
  await b.at(morning(17));
  assert.deepEqual([b.works.size, (await b.view()).runs.map(run => [run.state, run.work_id])], [0, [["writing", null]]]);
  Object.assign(b.world, { open: async () => {}, authority: () => {} });
  const wake = () => b.call({ capability_id: "work-brief.times.wake" }, { entry_key: `rhythm:${rhythm_id}`, due_at: morning(17) }, { audience: "plugin", principal: { kind: "plugin", plugin_uuid: "1fcdcb0b-f1b8-4ae7-bed8-dc4925980bc8" } } as never);
  await wake(); await wake(); await b.start();
  assert.equal(b.works.size, 1);
  await b.handIn();
  await b.start();
  // The Host stopped after it was handed in and before it was over: read on the way up.
  Object.assign(b.last(), { state: "succeeded" });
  await b.start(); await wake();
  assert.deepEqual([b.works.size, (await b.view()).issues.items.length], [1, 1]);
});

test("off for three days: nothing is made up, the missed are listed and told once, and the next issue goes back to the last written one", async t => {
  const b = await briefIssueBench(t, "2026-12-14T02:00:00.000Z");
  await b.rhythm();
  await b.at(morning(15)); await b.handIn(); await b.ends();
  // The computer is off from Wednesday to Friday noon.
  await b.at("2026-12-18T04:00:00.000Z");
  assert.equal(b.works.size, 1);
  assert.deepEqual((await b.view()).missed.map(({ due_at }) => due_at), [16, 17, 18].map(morning));
  const missed = () => b.told.filter(one => one.key.startsWith("missed:"));
  assert.deepEqual(missed().map(({ channel_id, body }: { channel_id: string; body?: unknown }) => [channel_id, (body as { args: { number?: number }[] }).args.find(arg => arg.number !== undefined)?.number]), [["failed", 3]]);
  await b.start();
  assert.equal(missed().length, 1);
  await b.at(morning(21));
  await b.handIn(); await b.ends();
  const [issue] = (await b.view()).issues.items;
  assert.deepEqual([issue!.issue.from, issue!.issue.missed], [morning(15), 3]);
});

test("a source that cannot be read leaves its part empty, the issue is kept, and the next one goes back for it", async t => {
  const b = await briefIssueBench(t);
  b.world.sources.set(MAIL, { name: "订阅", read: () => ({ subjects: [{ kind: "thing", id: "m" }] }) });
  await b.rhythm();
  await b.at(morning(17)); await b.handIn(); await b.ends();
  b.world.sources.get(MAIL)!.read = () => { throw new ActionError("feed.unavailable", "Not signed in", { text_key: "common.error.unavailable" }); };
  await b.at(morning(18)); await b.handIn(); await b.ends();
  const [gap] = (await b.view()).issues.items;
  assert.deepEqual(gap!.issue.gaps, [{ source: MAIL, name: { literal: "订阅" }, since: morning(17) }], "what was last read of it is as old as the issue before");
  b.world.sources.get(MAIL)!.read = () => ({ subjects: [] });
  await b.at(morning(21));
  assert.match(b.last().input.text, /订阅上次只读取到/u);
  assert.match(b.last().input.text, /没有新变化，请直接说明没有变化/u, "one that follows another may have nothing to tell");
  await b.handIn({ claims: [{ text: "发电机周六到。", cites: [{ kind: "thing", id: "m" }], catch_up: true }] });
  await b.ends();
  const { version } = await b.get((await b.view()).issues.items[0]!.brief_id);
  assert.equal(version!.claims[0]!.catch_up, undefined, "it stands on the shop, which was not behind");
  assert.deepEqual((await b.view()).issues.items[0]!.issue.behind.map(({ source }) => source), [MAIL]);
});

test("a source whose every look-up failed in the round counts as not read, whatever its overview answers later", async t => {
  const b = await briefIssueBench(t);
  await b.rhythm();
  await b.at(morning(17)); await b.handIn();
  await b.ends("succeeded", { reads: [{ provider_id: "system.connectors", name: { literal: "已连接的账号" }, state: "failed" }, { provider_id: "system.shelf", name: { literal: "Shelf" }, state: "failed" }, { provider_id: SHOP, plugin_id: SHOP, name: { literal: "待办" }, state: "read" }] });
  // Shelf offers Work Brief nothing, so its refusal is no gap of the issue.
  assert.deepEqual((await b.view()).issues.items[0]!.issue.gaps, [{ source: "system.connectors", name: { literal: "已连接的账号" }, since: morning(16) }]);
});

test("a kind of the person's content they took back is named as not read; it is no failure", async t => {
  const b = await briefIssueBench(t);
  b.world.withheld.add("sessions:history");
  await b.rhythm();
  await b.at(morning(17)); await b.handIn(); await b.ends();
  const { reads, issues, runs } = await b.view();
  assert.deepEqual([reads.filter(one => !one.on).map(one => one.permission), issues.items[0]!.issue.gaps, runs], [["sessions:history"], [{ permission: "sessions:history", since: morning(16) }], []]);
});

test("nothing changed is one line; at most three next steps are taken", async t => {
  const b = await briefIssueBench(t);
  await b.rhythm();
  await b.at(morning(17)); await b.handIn({ changed: false, claims: [{ text: "和上一期一样，没有新的变化。" }] }); await b.ends();
  const [line] = (await b.view()).issues.items;
  assert.deepEqual([line!.issue.quiet, line!.opening], [true, null]);
  assert.equal((issueActions.take.action.input_schema as { properties: { next: { maxItems: number } } }).properties.next.maxItems, 3);
});

test("C-09 a late issue is not kept once it was stopped, its rhythm was turned off or deleted, or it was handed in before", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm();
  let deletedUndo: unknown;
  const ends: [string, () => Promise<unknown>][] = [
    ["stopped", async () => b.call(issueActions.stop, { run_id: b.last().input.request_id })],
    ["turned off", async () => b.call(issueActions.setEnabled, { rhythm_id, enabled: false })],
    ["deleted", async () => { deletedUndo = (await b.call<{ undo: unknown }>(issueActions.remove, { rhythm_id })).undo; }],
  ];
  for (const [index, [what, end]] of ends.entries()) {
    await b.call(issueActions.save, { rhythm_id, repeat: weekdays(), length: "three", enabled: true });
    await b.at(morning([17, 18, 21][index]!));
    assert.equal(b.works.size, index + 1);
    await end();
    await assert.rejects(b.handIn(), code("work_brief.conflict"), what);
    assert.deepEqual([b.stopped.length, (await b.view()).issues.items.length, (await b.view()).runs.length], [index + 1, 0, 0], what);
  }
  await b.call(issueActions.restore, { undo: deletedUndo });
  await b.at(morning(22)); await b.handIn();
  await assert.rejects(b.handIn(), code("work_brief.conflict"), "once");
  await b.ends();
  await assert.rejects(b.handIn(), code("work_brief.conflict"), "once it is written");
  assert.equal((await b.view()).issues.items.length, 1);
});

test("C-09 an issue that was handed in is not kept either when its rhythm is turned off before the round is over", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm();
  await b.at(morning(17)); await b.handIn();
  await b.call(issueActions.setEnabled, { rhythm_id, enabled: false });
  await b.ends();
  assert.deepEqual([(await b.view()).issues.items, (await b.view()).runs, b.failures], [[], [], []]);
});

test("C-09 what was handed in is not kept once something it read by was taken back before the round was over, and the page says so", async t => {
  const b = await briefIssueBench(t), problem = { owner: "workbench", key: "workbench.assistant.scheduled.taken-back" };
  await b.rhythm();
  await b.at(morning(17)); await b.handIn();
  await b.ends("failed", { taken_back: true, problem });
  const { issues, runs } = await b.view();
  assert.deepEqual([issues.items, runs.map(run => [run.state, run.problem?.text])], [[], [["failed", problem]]]);
});

test("changing a rhythm that is off leaves the issue being written for it alone; turning one off, or deleting it, lets go of it even when its conversation cannot be stopped", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm({ enabled: false });
  await b.call(issueActions.write, { rhythm_id });
  await b.call(issueActions.save, { rhythm_id, focus: "钱" });
  assert.deepEqual([(await b.view()).runs.length, b.stopped], [1, []]);
  await b.handIn(); await b.ends();
  assert.equal((await b.view()).issues.items.length, 1);
  b.world.refused.add(assistantScheduledActions.stop.capability_id);
  await b.call(issueActions.save, { rhythm_id, enabled: true });
  await b.call(issueActions.write, { rhythm_id }); await b.handIn();
  await b.call(issueActions.remove, { rhythm_id });
  await b.start(); await b.ends();
  assert.deepEqual([(await b.view()).runs, (await b.view()).issues.items.length], [[], 1]);
});

test("one that may not be asked after any more is over, and neither the next one nor the others wait for it", async t => {
  const b = await briefIssueBench(t);
  await b.rhythm(); await b.rhythm({ repeat: fridays(), length: "page" });
  await b.at(morning(17));
  b.world.refused.add(assistantScheduledActions.read.capability_id);
  await b.ends();
  assert.deepEqual([(await b.view()).runs.map(run => run.state), b.failures], [["failed"], []]);
  b.world.refused.clear();
  await b.at(morning(18)); await b.handIn(); await b.ends();
  assert.equal((await b.view()).issues.items.length, 1);
});

test("without the right to notify, issues are written and missed as before; only nobody is told", async t => {
  const b = await briefIssueBench(t);
  b.world.refused.add("work-brief.times.tell");
  await b.rhythm();
  b.set("2026-12-18T02:00:00.000Z"); await b.start();
  await b.at(morning(21)); await b.handIn(); await b.ends();
  assert.deepEqual([(await b.view()).issues.items.length, b.told, b.failures], [1, [], []]);
});

test("a Host that stopped as the conversation opened finds it again, and what came of it meanwhile", async t => {
  const b = await briefIssueBench(t);
  await b.rhythm();
  b.world.open = async () => { b.world.authority = () => { throw new ActionError("actions.host_closed", "Closed", { text_key: "common.error.unavailable" }); }; };
  await b.at(morning(17));
  assert.equal((await b.view()).runs[0]!.work_id, null);
  b.world.open = async () => {}; b.world.authority = () => {};
  await b.handIn(); Object.assign(b.last(), { state: "succeeded" });
  await b.start();
  assert.deepEqual([(await b.view()).issues.items.length, b.works.size], [1, 1]);
});

test("a conversation that is over before Work Brief waits for it is dealt with all the same: nobody tells of it again", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm();
  b.world.opened = work => { Object.assign(work, { state: "succeeded", reply: "门票卖了 206 张。" }); };
  await b.at(morning(17));
  const { issues, runs } = await b.view();
  assert.deepEqual([issues.items.map(line => line.issue.raw), runs], [[true], []]);
  b.world.opened = work => { Object.assign(work, { state: "failed" }); };
  await b.call(issueActions.write, { rhythm_id });
  assert.deepEqual((await b.view()).runs.map(({ state }) => state), ["failed"]);
  assert.deepEqual(b.due.entries({ partition_id: PROJECT }).items.filter(entry => entry.entry_key.startsWith("ended:")), [], "nothing is waited for any more");
});

test("stopped while its conversation is still being opened, nothing is left of it and that conversation is stopped as well", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm();
  b.world.open = async () => { b.world.open = async () => {}; const [run] = (await b.view()).runs; assert.deepEqual(await b.call(issueActions.stop, { run_id: run!.run_id }), { stopped: true }); };
  const { run } = await b.call<{ run: RunLine }>(issueActions.write, { rhythm_id });
  assert.deepEqual([run.work_id, (await b.view()).runs, b.stopped], [null, [], ["work-1"]]);
  await assert.rejects(b.handIn(), code("work_brief.conflict"));
  // Another one can be written right away.
  await b.call(issueActions.write, { rhythm_id });
  assert.equal((await b.view()).runs.length, 1);
});

test("only the round Work Brief had opened hands in: not the Assistant in another conversation, the person or another plugin", async t => {
  const b = await briefIssueBench(t);
  await b.rhythm();
  await b.at(morning(17));
  const draft = { run_id: b.last().input.request_id, changed: true, claims: [{ text: "x" }] };
  for (const caller of [{}, { audience: "agent", principal: { kind: "assistant" } }, { audience: "agent", principal: { kind: "plugin", plugin_uuid: SHOP } }]) await assert.rejects(b.call(issueActions.take, draft, caller as never), code("actions.forbidden"));
  assert.equal((await b.view()).issues.items.length, 0);
});

test("written and not handed in, the whole text is kept as one without sources; not written, the reason is kept and the last issue stays", async t => {
  const b = await briefIssueBench(t);
  await b.rhythm();
  await b.at(morning(17));
  await b.ends("succeeded", { reply: "  今天的情况：开门提前了。\n\n报名继续涨。 " });
  const [raw] = (await b.view()).issues.items, { version } = await b.get(raw!.brief_id);
  assert.deepEqual([raw!.issue.raw, version!.claims.map(({ text, no_basis }) => [text, no_basis])], [true, [["今天的情况：开门提前了。\n\n报名继续涨。", true]]]);
  await b.at(morning(18));
  await b.ends("failed", { problem: { owner: "workbench", key: "common.error.model-auth" } });
  const { runs, issues } = await b.view();
  assert.deepEqual([runs.map(({ state, problem }) => [state, problem?.text]), issues.items.length], [[["failed", { owner: "workbench", key: "common.error.model-auth" }]], 1]);
  assert.deepEqual(b.told, [], "how a conversation ended is told by the Assistant, under Work Brief's kinds");
  assert.deepEqual(b.last().input.tell, { done: "ready", failed: "failed", open: { id: b.last().input.request_id, title: b.last().input.title } });
});

test("with no model the issue says so and the person is told once; pressed for, whoever pressed hears it at once", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm();
  b.world.open = async () => { throw new ActionError("agent.model_not_configured", "No model", { text_key: "common.error.unavailable" }); };
  await b.at(morning(17));
  assert.deepEqual((await b.view()).runs.map(({ state, problem }) => [state, problem?.model]), [["failed", true]]);
  assert.deepEqual(b.told.map(({ channel_id }) => channel_id), ["failed"]);
  await b.start();
  assert.equal(b.told.length, 1);
  await assert.rejects(b.call(issueActions.write, { rhythm_id }), code("agent.model_not_configured"));
  assert.equal(b.told.length, 1);
  b.world.open = async () => {};
  await b.call(issueActions.write, { rhythm_id });
  await b.handIn(); await b.ends();
  assert.equal((await b.view()).issues.items.length, 1, "chosen, it can be written at once");
});

test("a daily and a weekly rhythm each follow their own last issue; one pressed for now covers a time that comes while it is written", async t => {
  const b = await briefIssueBench(t), daily = await b.rhythm(), weekly = await b.rhythm({ repeat: fridays(), length: "page" });
  assert.equal(weekly.kind, "weekly");
  await b.at(morning(17)); await b.handIn(); await b.ends();
  await b.at(morning(18)); await b.handIn(); await b.ends();
  await b.at("2026-12-18T09:00:00.000Z");
  assert.match(b.last().input.text, /一页/u);
  await b.handIn({ claims: [{ text: "这周卖了一半。" }, { text: "改成三场。", section: "定了什么" }] });
  await b.ends();
  const { latest } = await b.view();
  assert.deepEqual(latest.map(({ issue }) => [issue.rhythm_id, issue.from]), [[weekly.rhythm_id, "2026-12-11T09:00:00.000Z"], [daily.rhythm_id, morning(17)]]);
  b.set("2026-12-21T00:29:00.000Z");
  await b.call(issueActions.write, { rhythm_id: daily.rhythm_id });
  await assert.rejects(b.call(issueActions.write, { rhythm_id: daily.rhythm_id }), code("work_brief.conflict"));
  const under = b.works.size;
  await b.at(morning(21));
  assert.equal(b.works.size, under);
});

test("after thirty issues the home shows the newest alone and adds nothing up; the directory has one line for each rhythm", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm();
  for (let day = 0; day < 30; day++) { b.set(new Date(Date.parse(morning(17)) + day * 3_600_000).toISOString()); await b.call(issueActions.write, { rhythm_id }); await b.handIn(); await b.ends(); }
  const page = await b.call<{ items: { id: string }[]; summary: { key: string }; lede: PresentationLede }>(overview, {}), newest = (await b.view({ page_size: 1 })).issues.items[0]!.brief_id;
  // The newest is one line at the head of the page, so it is not among the objects under it; nothing asks for a first brief any more.
  assert.deepEqual([page.items, page.summary.key], [[], "work-brief.presentation.summary-latest"]);
  assert.deepEqual([page.lede.latest!.subject.id, page.lede.latest!.label, page.lede.latest!.text, page.lede.sentences, page.lede.invite], [newest, { key: "work-brief.kind.daily" }, "门票卖了 206 张。", [], undefined]);
  const { sections } = await b.call<{ sections: { rows: { id: string }[] }[] }>(workBriefActions.directoryList, { limit: 100 });
  assert.deepEqual(sections.flatMap(({ rows }) => rows.map(({ id }) => id)), [newest]);
  assert.equal((await b.call<{ items: unknown[] }>(workBriefActions.list, {})).items.length, 0);
  let cursor: string | null = null, seen = 0;
  do { const { issues } = await b.view({ page_size: 7, cursor }); seen += issues.items.length; cursor = issues.next_cursor; } while (cursor);
  assert.equal(seen, 30);
});

test("the person changes a sentence of an issue and the next one is written as usual; nobody drafts or refreshes an issue", async t => {
  const b = await briefIssueBench(t);
  await b.rhythm();
  await b.at(morning(17)); await b.handIn(); await b.ends();
  const [line] = (await b.view()).issues.items, { version } = await b.get(line!.brief_id), claim = version!.claims[0]!;
  await b.call(workBriefActions.edit, { brief_id: line!.brief_id, claim_id: claim.claim_id, text: "卖了 200 多张。" });
  await b.at(morning(18)); await b.handIn(); await b.ends();
  assert.equal((await b.view()).issues.items.length, 2);
  const kept = (await b.get(line!.brief_id)).version!.claims[0]!;
  assert.deepEqual([kept.text, kept.edited, kept.cites.length], ["卖了 200 多张。", true, 1]);
  await assert.rejects(b.call(workBriefActions.save, { brief_id: line!.brief_id, request_id: "again", draft: { claims: [{ text: "x" }] } }), code("work_brief.invalid"));
  await assert.rejects(b.call(workBriefActions.refresh, { brief_id: line!.brief_id }), code("work_brief.invalid"));
});

test("a deleted rhythm comes back whole through restore and goes on from its last issue; unknown rhythm_id and exhausted timings are refused", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm();
  await b.at(morning(17)); await b.handIn(); await b.ends();
  const { undo } = await b.call<{ undo: unknown }>(issueActions.remove, { rhythm_id });
  await assert.rejects(b.call(issueActions.save, { rhythm_id, enabled: true }), code("work_brief.not_found"));
  await assert.rejects(b.call(issueActions.save, { rhythm_id, repeat: weekdays(), length: "three" }), code("work_brief.not_found"));
  await assert.rejects(b.call(issueActions.save, { rhythm_id: "daily", repeat: weekdays(), length: "three" }), code("work_brief.not_found"));
  assert.deepEqual((await b.view()).rhythms, [], "unknown rhythm_id must never create a caller-chosen rhythm");
  await b.call(issueActions.restore, { undo });
  await b.at(morning(18)); await b.handIn(); await b.ends();
  assert.equal((await b.view()).issues.items[0]!.issue.from, morning(17));
  await assert.rejects(b.rhythm({ repeat: { ...weekdays(), rule: { unit: "day", every: 1, until: "2026-12-02" } } }), code("work_brief.invalid"));
  await assert.rejects(b.call(issueActions.save, { length: "page" }), code("work_brief.invalid"));
});

test("the first issue begins at the time the rule last came up, whatever its start, end or step", () => {
  const at = (iso: string) => Date.parse(iso), zone = "Asia/Shanghai";
  assert.equal(timeBefore(weekdays("08:30", "2026-12-21"), at(morning(21))), morning(18), "Monday goes back to Friday");
  assert.equal(timeBefore({ ...fridays(), start: "2026-12-18" }, at("2026-12-18T09:00:00.000Z")), "2026-12-11T09:00:00.000Z");
  assert.equal(timeBefore({ rule: { unit: "month", every: 1, day: { on: "date", date: 1 }, count: 3 }, start: "2027-01-01", time: "09:00", time_zone: zone }, at("2027-01-01T01:00:00.000Z")), "2026-12-01T01:00:00.000Z");
  assert.equal(timeBefore({ rule: { unit: "week", every: 2, weekdays: [1] }, start: "2026-12-21", time: "08:30", time_zone: zone }, at(morning(21))), morning(7));
});

test("S-agent-undo each change to a time briefs are written at is taken back, and refused once it changed since", async t => {
  const b = await briefIssueBench(t), restore = (undo: unknown) => b.call(issueActions.restore, { undo });
  const rhythms = async () => (await b.view()).rhythms.map(({ length, focus, enabled, next_at }) => ({ length, focus, enabled, next_at }));
  const made = await b.call<{ rhythm: { rhythm_id: string }; undo: unknown }>(issueActions.save, { repeat: weekdays(), length: "three", focus: "报名" }), { rhythm_id } = made.rhythm;
  const first = await rhythms();
  const changed = await b.call<{ undo: unknown }>(issueActions.save, { rhythm_id, length: "page", focus: "钱" });
  const off = await b.call<{ undo: unknown }>(issueActions.setEnabled, { rhythm_id, enabled: false });
  assert.equal((await b.call<{ undo?: unknown }>(issueActions.setEnabled, { rhythm_id, enabled: false })).undo, undefined, "nothing changed");
  await assert.rejects(restore(changed.undo), code("work_brief.conflict"));
  await restore(off.undo);
  await restore(changed.undo);
  assert.deepEqual(await rhythms(), first);
  const gone = await b.call<{ undo: unknown }>(issueActions.remove, { rhythm_id });
  assert.deepEqual(await rhythms(), []);
  await restore(gone.undo);
  assert.deepEqual(await rhythms(), first);
  await assert.rejects(restore(gone.undo), code("work_brief.conflict"));
  await restore(made.undo);
  assert.deepEqual(await rhythms(), []);
});

test("a source missed twice is made up for since the first time, and one the issue never looked up stays behind", async t => {
  const b = await briefIssueBench(t), mail = { name: "订阅", read: (): { subjects: { kind: string; id: string }[] } => ({ subjects: [] }) };
  const down = () => { throw new ActionError("feed.unavailable", "Not signed in", { text_key: "common.error.unavailable" }); }, gaps = async () => (await b.view()).issues.items[0]!.issue.gaps;
  const looked = [{ provider_id: MAIL, plugin_id: MAIL, name: { literal: "订阅" }, state: "read" as const }], since = (at: string) => [{ source: MAIL, name: { literal: "订阅" }, since: at }];
  b.world.sources.set(MAIL, mail);
  await b.rhythm();
  await b.at(morning(17)); await b.handIn(); await b.ends("succeeded", { reads: looked });
  mail.read = down;
  await b.at(morning(18)); await b.handIn(); await b.ends();
  await b.at(morning(21)); await b.handIn(); await b.ends("succeeded", { reads: [{ ...looked[0]!, state: "failed" }] });
  assert.deepEqual(await gaps(), since(morning(17)), "and not only since the last issue");
  mail.read = () => ({ subjects: [] });
  await b.at(morning(22));
  assert.match(b.last().input.text, /订阅上次只读取到/u);
  // It is there again, and the round did not look: nothing of those days was told.
  await b.handIn(); await b.ends();
  assert.deepEqual([await gaps(), (await b.view()).issues.items[0]!.issue.behind], [since(morning(17)), since(morning(17))]);
  await b.at(morning(23)); await b.handIn(); await b.ends("succeeded", { reads: looked });
  assert.deepEqual(await gaps(), []);
});

test("C-09 a kind of the person's own content they turn off is not read from then on: what is being written is let go, later ones say so, and only they turn it on again", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm(), set = (on: boolean) => b.call<{ reads: IssuesView["reads"] }>(issueActions.read_from, { permission: "feed:read", on });
  await b.rhythm({ repeat: fridays() });
  await b.at(morning(17));
  const { reads } = await set(false);
  assert.deepEqual(reads.filter(one => !one.on).map(one => one.permission), ["feed:read"]);
  assert.deepEqual([b.stopped, (await b.view()).runs], [["work-1"], []]);
  await assert.rejects(b.handIn(), code("work_brief.conflict"));
  await b.call(issueActions.write, { rhythm_id });
  assert.deepEqual(b.last().input.without, ["feed:read"], "the platform holds the round to it");
  assert.match(b.last().input.text, /本期不读取订阅和邮件，也不要提及/u);
  // A sentence names something of it all the same: Work Brief, which may read it, looks up not even its title.
  b.world.reads_by = ["feed:read"];
  await b.handIn(); await b.ends();
  const { version } = await b.get((await b.view()).issues.items[0]!.brief_id);
  assert.deepEqual(version!.claims[0]!.cites.map(({ title, gap }) => [title, gap]), [["", "unreadable"]]);
  assert.deepEqual((await b.view()).issues.items[0]!.issue.gaps, [{ permission: "feed:read", since: morning(16) }]);
  b.world.behind = ["x"];
  await assert.rejects(set(true), code("actions.forbidden"), "whoever else presses for them does not");
  b.world.behind = [];
  await set(true);
  await b.call(issueActions.write, { rhythm_id });
  assert.equal(b.last().input.without, undefined);
  assert.deepEqual([issueActions.read_from.action.audiences, (await b.view()).reads.every(one => one.on)], [["user"], true]);
});

test("U-01 what another plugin sets, changes, turns on or has written is written for it as well: it is named with the rhythm and for each of its issues", async t => {
  const b = await briefIssueBench(t), as = async <T>(plugin: string, run: () => Promise<T>) => { b.world.behind = [plugin]; try { return await run(); } finally { b.world.behind = []; } };
  const named = async (id: string) => (await b.view()).rhythms.find(one => one.rhythm_id === id)!.for?.map(one => one.plugin_id), asked = () => b.last().input.for_plugins;
  b.world.lacks = ["feed:read"];
  const mine = (await b.rhythm()).rhythm_id, theirs = (await as("x", () => b.rhythm({ focus: "What the mail says" }))).rhythm_id;
  assert.deepEqual([await named(mine), await named(theirs)], [undefined, ["x"]]);
  // By the time it comes nobody stands behind Work Brief but itself.
  await b.at(morning(17));
  // Both come at the same moment, in either order.
  const own = [...b.works.values()].find(work => !work.input.for_plugins)!, other = [...b.works.values()].find(work => work !== own)!;
  assert.deepEqual([b.works.size, other.input.for_plugins], [2, ["x"]]);
  await b.handIn(undefined, other); await b.ends("succeeded", {}, other);
  assert.deepEqual((await b.view()).issues.items[0]!.issue.gaps, [{ permission: "feed:read", since: morning(16) }], "and says what was not read for it");
  await b.handIn(undefined, own); await b.ends("succeeded", {}, own);
  await as("y", () => b.call(issueActions.write, { rhythm_id: mine }));
  assert.deepEqual([asked(), await named(mine)], [["y"], undefined], "one it had written, and no more than that one");
  await b.handIn(); await b.ends();
  await as("x", () => b.call(issueActions.setEnabled, { rhythm_id: mine, enabled: false }));
  assert.equal(await named(mine), undefined, "turning one off reads nothing");
  await as("x", () => b.call(issueActions.setEnabled, { rhythm_id: mine, enabled: true }));
  assert.deepEqual(await named(mine), ["x"]);
  await as("y", () => b.call(issueActions.save, { rhythm_id: mine, focus: "All of it" }));
  assert.deepEqual(await named(mine), ["x", "y"]);
});

test("U-01 taking a change back never has a brief written for fewer than before: one that comes back is still for whom it was, and for whoever brought it back", async t => {
  const b = await briefIssueBench(t), as = async <T>(plugin: string, run: () => Promise<T>) => { b.world.behind = [plugin]; try { return await run(); } finally { b.world.behind = []; } };
  const named = async (id: string) => (await b.view()).rhythms.find(one => one.rhythm_id === id)!.for?.map(one => one.plugin_id), restore = (undo: unknown) => b.call(issueActions.restore, { undo });
  const { rhythm_id } = await b.rhythm(), theirs = await as("x", () => b.call<{ undo: unknown }>(issueActions.save, { rhythm_id, focus: "What the mail says" }));
  await restore(theirs.undo);
  assert.deepEqual(await named(rhythm_id), ["x"], "it was read for them once it was theirs too");
  const gone = await b.call<{ undo: unknown }>(issueActions.remove, { rhythm_id });
  await as("y", () => restore(gone.undo));
  assert.deepEqual(await named(rhythm_id), ["x", "y"]);
});

test("C-09 something taken back while the sources are looked up ends the issue as well: asked again as it is written", async t => {
  const b = await briefIssueBench(t);
  b.world.sources.set(MAIL, { name: "订阅", read: () => ({ subjects: [] }) });
  await b.rhythm();
  await b.at(morning(17)); await b.handIn();
  // Judged as its sources are looked up, which comes after it was asked about first.
  b.world.sources.get(MAIL)!.read = () => { Object.assign(b.works.get("work-1")!, { taken_back: true, state: "failed", problem: { owner: "workbench", key: "workbench.assistant.scheduled.taken-back" } }); return { subjects: [] }; };
  await b.ends();
  const { issues, runs } = await b.view();
  assert.deepEqual([issues.items, runs.map(run => [run.state, run.problem?.text]), b.stopped], [[], [["failed", { owner: "workbench", key: "workbench.assistant.scheduled.taken-back" }]], ["work-1"]]);
});

test("started again while a conversation is still at it, its end is heard of though what waited for it was let go", async t => {
  const b = await briefIssueBench(t);
  await b.rhythm();
  await b.at(morning(17)); await b.handIn();
  // Turning a plugin off takes its entries out of the platform's registry.
  b.due.clearInstall("brief-install", "personal");
  await b.start();
  assert.equal((await b.view()).runs.length, 1);
  await b.ends();
  assert.deepEqual([(await b.view()).runs, (await b.view()).issues.items.length], [[], 1]);
});

test("an issue is called by what it is in the language it is read in; nothing of that is kept", async t => {
  const b = await briefIssueBench(t);
  await b.rhythm();
  await b.at(morning(17)); await b.handIn(); await b.ends();
  assert.match((await b.view()).issues.items[0]!.title, /^日报 · 2026年12月1[67]日$/u);
  assert.equal(b.owner.client.get("SELECT title FROM briefs WHERE scope = 'issue'")!.title, "");
  assert.doesNotMatch(JSON.stringify(b.owner.client.all("SELECT * FROM brief_runs")), /日报/u);
});

test("one another plugin had written is not where the person's next one goes on from: what it left out is told then", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm();
  await b.at(morning(17)); await b.handIn(); await b.ends();
  b.set("2026-12-17T06:00:00.000Z");
  b.world.behind = ["x"]; b.world.lacks = ["feed:read"];
  await b.call(issueActions.write, { rhythm_id });
  b.world.behind = [];
  await b.handIn(); await b.ends();
  await b.at(morning(18)); await b.handIn(); await b.ends();
  const { issues } = await b.view();
  assert.deepEqual(issues.items.map(({ issue }) => [issue.from, issue.for ?? []]), [[morning(17), []], [morning(17), ["x"]], [morning(16), []]]);
});

test("U-01 a change another plugin makes as it turns a rhythm off is one it made", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm();
  b.world.behind = ["x"];
  await b.call(issueActions.save, { rhythm_id, enabled: false, length: "page" });
  assert.deepEqual((await b.view()).rhythms[0]!.for?.map(one => one.plugin_id), ["x"]);
});

test("a source that is behind and left alone now stays behind without being called a failure", async t => {
  const b = await briefIssueBench(t), mail = { name: "订阅", read: (): { subjects: { kind: string; id: string }[] } => ({ subjects: [] }) };
  b.world.sources.set(MAIL, mail);
  await b.rhythm();
  await b.at(morning(17)); await b.handIn(); await b.ends("succeeded", { reads: [{ provider_id: MAIL, plugin_id: MAIL, name: { literal: "订阅" }, state: "read" }] });
  mail.read = () => { throw new ActionError("feed.unavailable", "Not signed in", { text_key: "common.error.unavailable" }); };
  await b.at(morning(18)); await b.handIn(); await b.ends();
  mail.read = () => { throw new ActionError("actions.forbidden", "Left alone", { text_key: "common.error.forbidden" }); };
  await b.at(morning(21)); await b.handIn(); await b.ends("succeeded", { reads: [{ provider_id: MAIL, plugin_id: MAIL, name: { literal: "订阅" }, state: "refused" }] });
  assert.deepEqual((await b.view()).issues.items[0]!.issue.gaps, [{ source: MAIL, name: { literal: "订阅" }, since: morning(17), left: true }]);
  mail.read = () => ({ subjects: [] });
  await b.at(morning(22));
  assert.match(b.last().input.text, /订阅上次只读取到/u);
});

test("a conversation that ends between being looked at and being waited for is not waited for in vain", async t => {
  const b = await briefIssueBench(t);
  await b.rhythm();
  await b.at(morning(17)); await b.handIn();
  // Turned off and on again, nothing waits for its end; it comes just after it was seen to be still at it.
  b.due.clearInstall("brief-install", "personal");
  b.world.answered = () => { b.world.answered = () => {}; Object.assign(b.last(), { state: "succeeded" }); };
  await b.start();
  assert.deepEqual([(await b.view()).runs, (await b.view()).issues.items.length], [[], 1]);
});

test("C-09 whoever pressed for one leaves before its conversation is there: it is never asked for again, says it was cut off, and the next time is written as usual", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm(), { leave, caller } = b.leaves();
  b.world.open = async () => { leave(); caller.signal!.throwIfAborted(); };
  await assert.rejects(b.call(issueActions.write, { rhythm_id }, caller), { code: "actions.cancelled" });
  b.world.open = async () => {};
  await b.at("2026-12-16T02:02:00.000Z");
  assert.deepEqual([(await b.view()).runs.map(run => [run.state, run.problem?.text]), b.works.size], [[["failed", { owner: WORK_BRIEF_PLUGIN_ID, key: "work-brief.problem.called-off" }]], 0]);
  await b.at(morning(17)); await b.handIn(); await b.ends();
  assert.equal((await b.view()).issues.items.length, 1);
});

test("whoever pressed for one leaves as its conversation opens: what that hands in is kept all the same", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm({ enabled: false }), { leave, caller } = b.leaves();
  b.world.opened = leave;
  await assert.rejects(b.call(issueActions.write, { rhythm_id }, caller), { code: "actions.cancelled" });
  b.world.opened = () => {};
  await b.handIn(); Object.assign(b.last(), { state: "succeeded" });
  await b.at("2026-12-16T02:02:00.000Z"); await b.at("2026-12-16T02:02:05.000Z");
  assert.deepEqual([(await b.view()).issues.items.length, (await b.view()).runs, b.works.size], [1, [], 1]);
});

test("an issue whose conversation the person paused says so, and the next time does not wait for it", async t => {
  const b = await briefIssueBench(t);
  await b.rhythm();
  await b.at(morning(17)); await b.ends("waiting");
  assert.deepEqual((await b.view()).runs.map(run => [run.state, run.waits]), [["writing", true]]);
  await b.at(morning(18)); await b.handIn(); await b.ends();
  const { runs, issues } = await b.view();
  assert.deepEqual([runs.map(({ state, problem }) => [state, problem && "key" in problem.text && problem.text.key]), issues.items.map(line => line.issue.first)], [[["failed", "work-brief.problem.paused"]], [true]], "the new one goes back to before the one that was paused");
  assert.deepEqual(b.stopped, ["work-1"], "gone on with later, it would say it was done");
});

test("what it read by taken back while its conversation stands still, or no Agent to be run any more: the next time goes on, or is said not to have", async t => {
  const says = async (b: Awaited<ReturnType<typeof briefIssueBench>>) => (await b.view()).runs.map(({ state, problem }) => [state, problem && "key" in problem.text && problem.text.key]);
  const b = await briefIssueBench(t), problem = { owner: "workbench", key: "workbench.assistant.scheduled.taken-back" };
  await b.rhythm();
  await b.at(morning(17)); await b.ends("waiting");
  // Nothing changed in the conversation itself, so nobody says so.
  Object.assign(b.last(), { state: "failed", taken_back: true, problem });
  await b.at(morning(18)); await b.handIn(); await b.ends();
  assert.deepEqual([await says(b), (await b.view()).issues.items.length, b.stopped], [[["failed", problem.key]], 1, ["work-1"]]);
  await b.at(morning(21)); await b.ends("waiting");
  b.world.refused.add(assistantScheduledActions.read.capability_id);
  b.world.open = () => Promise.reject(new ActionError("actions.forbidden", "Taken back", { text_key: "common.error.forbidden" }));
  await b.at(morning(22));
  assert.deepEqual([(await b.view()).runs.map(run => run.state), b.told.length], [["failed", "failed", "failed"], 1]);
});

test("while the person holds back all that runs by itself, what is being written is heard of as it ends, and the next one is said to come after that", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm();
  b.due.hold(PROJECT, "2026-12-18T00:00:00.000Z");
  assert.equal((await b.view()).rhythms[0]!.next_at, morning(18));
  await b.call(issueActions.write, { rhythm_id }); await b.handIn(); await b.ends();
  assert.deepEqual([(await b.view()).issues.items.length, (await b.view()).runs], [1, []]);
  // Held back over its last time, a rhythm has none to come.
  await b.call(issueActions.save, { rhythm_id, repeat: { ...weekdays(), rule: { ...weekdays().rule, until: "2026-12-31" } } });
  b.due.hold(PROJECT, "2027-01-04T00:00:00.000Z");
  assert.deepEqual((await b.view()).rhythms.map(one => [one.enabled, one.next_at]), [[true, null]]);
});

test("what was said of a time is over once its rhythm is deleted, or the next issue tells of it", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm();
  await b.at(morning(17)); await b.ends("failed");
  const [lost] = (await b.view()).runs;
  await b.at(morning(18)); await b.handIn(); await b.ends();
  assert.deepEqual(b.hushed.sort(), [lost!.run_id, rhythm_id].sort());
  b.hushed.length = 0;
  await b.call(issueActions.remove, { rhythm_id });
  assert.deepEqual(b.hushed, [rhythm_id, lost!.run_id]);
});

test("times that were missed after an issue began stay said: that one does not tell of them", async t => {
  const b = await briefIssueBench(t);
  await b.rhythm();
  await b.at(morning(17)); await b.handIn();
  Object.assign(b.last(), { state: "succeeded" });
  b.set("2026-12-22T04:00:00.000Z"); await b.start();
  assert.deepEqual([(await b.view()).issues.items.length, (await b.view()).missed.length, b.hushed], [1, 3, []]);
});

test("stopped before it was written down where it is written, its conversation is stopped as well", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm({ enabled: false }), { leave, caller } = b.leaves();
  b.world.opened = leave;
  await assert.rejects(b.call(issueActions.write, { rhythm_id }, caller), { code: "actions.cancelled" });
  const [run] = (await b.view()).runs;
  await b.call(issueActions.stop, { run_id: run!.run_id });
  assert.deepEqual([(await b.view()).runs, b.stopped], [[], ["work-1"]]);
});

test("handed in and then cut off by a stop of the Host, one that was pressed for is found again and kept", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm({ enabled: false });
  b.world.opened = work => { Object.assign(work, { state: "succeeded" }); b.world.authority = () => { throw new ActionError("actions.host_closed", "Closed", { text_key: "common.error.unavailable" }); }; };
  await assert.rejects(b.call(issueActions.write, { rhythm_id }), { code: "actions.host_closed" });
  b.world.opened = () => {}; b.world.authority = () => {};
  await b.handIn();
  await b.start();
  assert.deepEqual([(await b.view()).issues.items.length, b.works.size], [1, 1]);
});

test("P2-5② work-brief.rhythms.running marks expired rhythms state:'off' with no stop, while keeping active or currently-writing rhythms 'on'", async t => {
  const b = await briefIssueBench(t);
  const { rhythm_id } = await b.rhythm({ repeat: { ...weekdays(), rule: { unit: "day", every: 1, until: "2026-12-17" } } });
  const running = () => b.call<SelfRunningCollection>(issueActions.running, {});
  const before = (await running()).items;
  assert.deepEqual(before.map(item => [item.id, item.state, item.next_at, Boolean(item.stop)]), [[rhythm_id, "on", morning(17), true]]);

  // While its final run is writing (next_at is now null), it is still active ("on") with stop offered.
  await b.at(morning(17));
  const mid = (await running()).items;
  assert.deepEqual(mid.map(item => [item.id, item.state, item.next_at, item.last?.state, Boolean(item.stop)]), [[rhythm_id, "on", null, "running", true]]);

  // Once the final run finishes and no next_at remains, state becomes "off" and stop is omitted.
  await b.handIn();
  await b.ends();
  const expired = (await running()).items;
  assert.deepEqual(expired.map(item => [item.id, item.state, item.next_at, item.last?.state, "stop" in item]), [[rhythm_id, "off", null, "done", false]]);
});

test("P2-5③ work-brief.reads.save refuses turning on a private read when Work Brief does not hold the system permission", async t => {
  const b = await briefIssueBench(t);
  b.world.withheld.add("feed:read");
  await assert.rejects(
    b.call(issueActions.read_from, { permission: "feed:read", on: true }),
    error => error instanceof ActionError && error.code === "work_brief.conflict" && error.text_key === "work-brief.error.read-not-held",
  );
  // Turning off still works when withheld, and re-enabling stays refused until granted.
  await b.call(issueActions.read_from, { permission: "feed:read", on: false });
  await assert.rejects(b.call(issueActions.read_from, { permission: "feed:read", on: true }), code("work_brief.conflict"));
  // Once held in settings, readsOff was preserved (still off until explicitly turned on).
  b.world.withheld.delete("feed:read");
  assert.equal((await b.view()).reads.find(one => one.permission === "feed:read")?.on, false);
  await b.call(issueActions.read_from, { permission: "feed:read", on: true });
  assert.equal((await b.view()).reads.find(one => one.permission === "feed:read")?.on, true);
});

test("P2-5③④ issues browser client: effective readFrom toast, deleted-rhythm retry buttons hidden, and createImeGuard post-compositionend Enter guard", async t => {
  const makeView = (options: { hasRhythm: boolean; failed?: boolean; model?: boolean; raw?: boolean; feedOn?: boolean }): IssuesView => ({
    rhythms: options.hasRhythm ? [{
      rhythm_id: "rhythm-1", timing: weekdays(), length: "three", focus: "", enabled: true,
      created_at: morning(16), updated_at: morning(16), kind: "daily", next_at: morning(18),
    }] : [],
    reads: [{ permission: "feed:read", on: options.feedOn ?? false }],
    runs: options.failed ? [{
      run_id: "run-1", rhythm_id: "rhythm-1", kind: "daily", title: "日报", due_at: morning(17), asked: "due", state: "failed",
      work_id: options.model ? null : "work-1",
      problem: options.model
        ? { text: { owner: WORK_BRIEF_PLUGIN_ID, key: "work-brief.problem.no-model" }, model: true }
        : { text: { owner: WORK_BRIEF_PLUGIN_ID, key: "work-brief.problem.not-begun" } },
    }] : [],
    missed: [],
    latest: [],
    issues: {
      items: options.failed ? [] : [{
        brief_id: "issue-1", revision: 1, title: "日报 · 12月17日", written_at: morning(17), opening: "门票卖了 206 张。",
        issue: { rhythm_id: "rhythm-1", kind: "daily", length: "three", from: morning(16), to: morning(17), ...(options.raw ? { raw: true as const } : {}), gaps: [], behind: [] },
      }],
      next_cursor: null,
    },
  });

  let currentView = makeView({ hasRhythm: false, failed: true, model: false });
  const toasts: Array<{ message: string; options: Record<string, unknown> }> = [];
  let bodyHtml = "";
  const bodyNode = Object.assign(new EventTarget(), {
    scrollTop: 0, inert: false, contains: () => true,
    querySelector: () => null, querySelectorAll: () => [],
    getBoundingClientRect: () => ({ right: 800 }),
  });
  Object.defineProperty(bodyNode, "innerHTML", { get: () => bodyHtml, set: (v: string) => { bodyHtml = v; }, enumerable: true, configurable: true });
  const rootNode = Object.assign(new EventTarget(), {
    dataset: {}, querySelector: (sel: string) => sel === "[data-work-brief-body]" ? bodyNode : null, appendChild() {},
  });
  const stop = new AbortController(), cleanups: Array<() => void> = [];
  t.after(() => { stop.abort(); for (const fn of cleanups) fn(); });
  let readsSaveResult: { reads: IssuesView["reads"] } = { reads: [{ permission: "feed:read", on: false }] };
  const wbCtx = vm.createContext({
    window: Object.assign(new EventTarget(), { matchMedia: () => ({ matches: true }) }),
    matchMedia: () => ({ matches: true }),
    document: Object.assign(new EventTarget(), {
      documentElement: { lang: "zh" }, activeElement: null, visibilityState: "visible", hasFocus: () => false,
      createElement: () => ({ dataset: {}, style: {}, textContent: "", innerHTML: "", className: "", setAttribute() {}, remove() {}, addEventListener() {}, appendChild() {} }),
    }),
    HTMLElement: class FakeHtmlElement {}, CustomEvent, Event, CSS: { escape: (v: string) => v },
    performance, setTimeout, clearTimeout, requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0), console,
  });
  vm.runInContext(pageTextScript("zh", "work-brief"), wbCtx);
  const wbHost = {
    root: rootNode, projectTitle: () => "简报项目", projectId: () => PROJECT,
    mountPluginClient: () => ({
      signal: stop.signal,
      listen: (target: EventTarget, type: string, fn: EventListener) => { target.addEventListener(type, fn); return () => target.removeEventListener(type, fn); },
      own: (fn: () => void) => { cleanups.push(fn); },
    }),
    onRefresh: () => () => {},
    showToast: (message: string, options: Record<string, unknown> = {}) => { toasts.push({ message, options }); },
    invokeAction: async ({ capability_id }: { capability_id: string }) => {
      if (capability_id === "work-brief.issues.list") return currentView;
      if (capability_id === "work-brief.reads.save") return readsSaveResult;
      if (capability_id === "work-brief.briefs.get") {
        return {
          brief: { brief_id: "issue-1", project_id: PROJECT, scope: "issue", title: "日报", current_version: 1, revision: 1, created_at: morning(17), updated_at: morning(17), fixed: {}, issue: currentView.issues.items[0]!.issue },
          version: { brief_id: "issue-1", version: 1, produced_by: "assistant", created_at: morning(17), claims: [{ claim_id: "c1", text: "门票卖了 206 张。", cites: [], no_basis: true }], next: [], attention: [], sources: [], changes: [] },
          edits: [], work_id: "work-1",
        };
      }
      throw new Error(`unexpected ${capability_id}`);
    },
    readRefusal: () => "",
    view: { surfaceSlot: () => ({ ready: Promise.resolve(), dispose() {} }) },
    returns: { go: async () => null },
  };
  const url = workBriefWorkbench.clientFactory;
  assert.ok(url instanceof URL);
  const page = vm.runInContext(settingsModule(readFileSync(url, "utf8")), wbCtx);
  page.default(wbHost);

  const waitUntil = async (ready: () => boolean, label: string) => {
    for (let i = 0; i < 200; i++) { if (ready()) return; await new Promise<void>(r => setTimeout(r, 10)); }
    assert.fail(`timed out waiting for ${label}; html=${bodyHtml.slice(0, 400)}`);
  };

  // 1. Deleted rhythm on failed run: omits "write" retry button while keeping "conversation" button.
  await waitUntil(() => bodyHtml.includes('data-wb-key="run-1"'), "failed run rendered");
  assert.equal(bodyHtml.includes('data-wb-act="write"'), false, "deleted rhythm must not show retry write button");
  assert.equal(bodyHtml.includes('data-wb-act="conversation"'), true, "conversation link stays available");

  // 2. Deleted rhythm on no-model failed run: omits "model" button and empty .wi-row inside the failed article.
  currentView = makeView({ hasRhythm: false, failed: true, model: true });
  rootNode.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: null } }));
  await waitUntil(() => !bodyHtml.includes('data-wb-act="conversation"'), "no-model failed run rendered");
  const failedArticle = bodyHtml.match(/<article class="wi-issue" data-wb-key="run-1">[\s\S]*?<\/article>/u)?.[0] ?? "";
  assert.ok(failedArticle.length > 0, "failed run article rendered");
  assert.equal(failedArticle.includes('data-wb-act="model"'), false, "deleted rhythm must not show choose-model retry button");
  assert.equal(failedArticle.includes('<div class="wi-row">'), false, "empty wi-row omitted when no actions remain");

  // 3. Deleted rhythm on raw issue: omits "write" retry link; existing rhythm restores it.
  currentView = makeView({ hasRhythm: false, raw: true });
  rootNode.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: null } }));
  await waitUntil(() => bodyHtml.includes('class="wi-raw"'), "raw issue rendered without rhythm");
  assert.equal(bodyHtml.includes('data-wb-act="write"'), false, "deleted rhythm must not show raw write-again link");

  currentView = makeView({ hasRhythm: true, raw: true, feedOn: false });
  rootNode.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId: null } }));
  await waitUntil(() => bodyHtml.includes('data-wb-act="write"'), "existing rhythm restores raw write-again link");

  // 4. readFrom(..., true) when effective on stays false shows warning toast (never green success "toast-read-on" + undo).
  readsSaveResult = { reads: [{ permission: "feed:read", on: false }] };
  const readToggle = { dataset: { wiRead: "feed:read" }, checked: true };
  const changeEv = new Event("change");
  Object.defineProperty(changeEv, "target", { value: readToggle });
  bodyNode.dispatchEvent(changeEv);
  await waitUntil(() => toasts.length > 0, "warning toast emitted");
  assert.equal(toasts[0]!.options.tone, "warning", "effective off must show warning tone, never green success");
  assert.equal(toasts[0]!.options.undo, undefined, "effective off must not offer undo");

  // 5. createImeGuard protects WebKit post-compositionend Enter within 500ms tail window (even without isComposing/keyCode 229).
  let blurred = 0;
  const claimEl = { dataset: { wiClaim: "c1", wiBrief: "issue-1" }, textContent: "门票卖了 206 张。", blur: () => { blurred++; }, closest: (sel: string) => sel === "[data-wi-claim]" ? claimEl : null };
  const fire = (type: string, props: Record<string, unknown>) => {
    const ev = new Event(type, { cancelable: true });
    for (const [k, v] of Object.entries(props)) Object.defineProperty(ev, k, { value: v, configurable: true });
    bodyNode.dispatchEvent(ev);
    return ev;
  };
  fire("focusin", { target: claimEl });
  fire("compositionstart", { target: claimEl, timeStamp: 1000 });
  fire("compositionend", { target: claimEl, timeStamp: 1000 });
  const tailEnter = fire("keydown", { target: claimEl, key: "Enter", keyCode: 13, isComposing: false, timeStamp: 1100 });
  assert.equal(tailEnter.defaultPrevented, false, "WebKit tail Enter within 500ms after compositionend must be ignored");
  assert.equal(blurred, 0, "tail Enter must not blur/submit claim edit");
  const realEnter = fire("keydown", { target: claimEl, key: "Enter", keyCode: 13, isComposing: false, timeStamp: 1700 });
  assert.equal(realEnter.defaultPrevented, true, "Enter after 500ms IME tail commits edit");
  assert.equal(blurred, 1, "Enter after 500ms IME tail blurs claim element");
});
