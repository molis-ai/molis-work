/** 117-4: briefs written at the times the person set, each a brief of its own (`plugins/native/work-brief/src/issues.ts`). */
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { assistantScheduledActions } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import type { PresentationLede } from "@molis-ai/molis-work-contracts/platform/presentation";
import { workBriefActions, workBriefPresentationActions } from "@molis-ai/molis-work-plugin-work-brief";
import { issueActions, type RunLine } from "../plugins/native/work-brief/dist/issue-actions.js";
import { timeBefore } from "../plugins/native/work-brief/dist/rhythm.js";
import { briefIssueBench, fridays, MAIL, morning, PROJECT, SHOP, weekdays } from "./fixtures/brief-issue-bench.js";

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
  assert.match(input.text, /特别想看：报名先说$/u, "the person's words as they wrote them");
  assert.match(input.text, /最多三句话。\n这是第一期/u);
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
  assert.match(b.last().input.text, /订阅上次只读到/u);
  assert.match(b.last().input.text, /没有新变化，就直说没有/u, "one that follows another may have nothing to tell");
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
  assert.deepEqual([reads.filter(one => !one.held).map(one => one.permission), issues.items[0]!.issue.gaps, runs], [["sessions:history"], [{ permission: "sessions:history", since: morning(16) }], []]);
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
  const ends: [string, () => Promise<unknown>][] = [
    ["stopped", async () => b.call(issueActions.stop, { run_id: b.last().input.request_id })],
    ["turned off", async () => b.call(issueActions.setEnabled, { rhythm_id, enabled: false })],
    ["deleted", async () => b.call(issueActions.remove, { rhythm_id })],
  ];
  for (const [index, [what, end]] of ends.entries()) {
    await b.call(issueActions.save, { rhythm_id, repeat: weekdays(), length: "three", enabled: true });
    await b.at(morning([17, 18, 21][index]!));
    assert.equal(b.works.size, index + 1);
    await end();
    await assert.rejects(b.handIn(), code("work_brief.conflict"), what);
    assert.deepEqual([b.stopped.length, (await b.view()).issues.items.length, (await b.view()).runs.length], [index + 1, 0, 0], what);
  }
  await b.call(issueActions.save, { rhythm_id, repeat: weekdays(), length: "three", enabled: true });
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

test("a deleted rhythm comes back whole under its id and goes on from its last issue; a timing with no time left is refused", async t => {
  const b = await briefIssueBench(t), { rhythm_id } = await b.rhythm();
  await b.at(morning(17)); await b.handIn(); await b.ends();
  await b.call(issueActions.remove, { rhythm_id });
  await assert.rejects(b.call(issueActions.save, { rhythm_id, enabled: true }), code("work_brief.not_found"));
  await b.rhythm({ rhythm_id });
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
