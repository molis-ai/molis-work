/**
 * What the person does about what a conversation waits for, where they read it (120-4): it waits no more, and again as it was; it goes on now; one of the things it looked at is the one; its time
 * ran out and it waits on. The whole way through the page's own requests; only the model's replies are written here.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import type { AssistantWaitView, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { automaticActions, type AutomaticReadResult, type AutomaticStopResult, MAINLINE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/mainline";
import { type Call, conversation, type Reply, until } from "./fixtures/assistant-conversation.js";
import { keyOf } from "./fixtures/assistant-service-waits.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";

const TODO = builtinPluginUuid("todo");
const watch = (waits_for: string): Call => ({ name: "change-reversible", input: { capability_id: "assistant.waits.watch", provider_id: "system.assistant.rules", input: { waits_for, kind: "todo_item" } } });
const waits = (reason: string, more: object = {}) => (said: string): Call => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.change-arrived", params: { change_id: [...said.matchAll(/change_id\\*":\s*\\*"([\w-]+)/gu)].at(-1)?.[1] ?? "none" } }], onFailure: "block", reason, ...more } });

async function world(t: Parameters<typeof conversation>[0], script: Reply[], judge: (said: string) => Record<string, string> = () => ({ w1: "none" })) {
  const c = await conversation(t, script, undefined, { plugins: [TODO], judge }), { f, project } = c;
  const shown = async (): Promise<AssistantWaitView[]> => (await c.read()).waits ?? [];
  const change = (wait_id: string, body: object) => f.web.post<AssistantWorkView>(`${c.at}/works/${c.id()}/waits/${wait_id}`, body);
  const add = async (title: string) => (await f.host.actionClient(project.reference).invoke(await f.host.localPersonContext(project.reference), { capability_id: "todo.items.create", provider_id: TODO }, { title }) as { item: { id: string } }).item.id;
  return { ...c, shown, change, add, quiet: () => runningPartitionPlatformServices(f.home)!.timer.fire(new Date(Date.now() + 120_000)) };
}

test("120-4 the person has it wait no more, and has it back as it was: what came meanwhile counts, and it is had back once", { timeout: 180_000 }, async t => {
  const c = await world(t, [watch("小王的报价，写明总价"), waits("小王的报价"), "报价到了我就更新预算表。", "报价到了。"], said => ({ w1: said.includes("三万") ? keyOf(said, "三万") ?? "none" : "none" }));
  await c.say("小王的报价到了，就更新预算表。");
  await c.stands(1, "waiting");
  const [wait] = await c.shown();
  assert.deepEqual([wait!.reason, wait!.stands, wait!.until, wait!.changes.map(({ looked, came }) => [looked, came])], ["小王的报价", "waiting", undefined, [[[], []]]]);
  const stopped = await c.change(wait!.wait_id, { change: "stop" });
  assert.deepEqual([stopped.waits ?? [], stopped.work.state], [[], "completed"]);
  await c.add("小王的报价：总价三万");
  await c.quiet();
  assert.equal((await c.read()).rounds.length, 1, "nobody waits for it");
  const again = await c.change(wait!.wait_id, { change: "again" });
  assert.deepEqual([again.waits!.map(({ reason, stands, since }) => [reason, stands, since]), again.work.state], [[["小王的报价", "waiting", wait!.since]], "waiting"]);
  await c.quiet();
  assert.equal((await c.stands(2, "completed")).rounds[1]!.turns.at(-1)!.text, "报价到了。");
  await assert.rejects(c.change(wait!.wait_id, { change: "again" }), { status: 404 }, "it was had back once");
  await assert.rejects(c.change(randomUUID(), { change: "stop" }), { status: 404 });
});

test("120-4 what it looked at is shown by name, and the person says that one of them is it", { timeout: 180_000 }, async t => {
  let told = "";
  const c = await world(t, [watch("小王的报价"), waits("小王的报价"), "等报价。", said => { told = said; return "就按这份来。"; }]);
  await c.say("小王的报价到了，就更新预算表。");
  await c.stands(1, "waiting");
  const id = await c.add("设备清单（扫描件）");
  await c.quiet();
  const wait = await until("what was looked at", async () => { const [one] = await c.shown(); return one?.changes[0]?.looked.length ? one : undefined; }), [change] = wait.changes, [one] = change!.looked;
  assert.deepEqual([one!.kind, one!.id, one!.title], ["todo_item", id, "设备清单（扫描件）"]);
  await assert.rejects(c.change(wait.wait_id, { change: "pick", picked: { change_id: change!.change_id, kind: "todo_item", id: "other", at: one!.at } }), { status: 404 });
  const taken = await c.change(wait.wait_id, { change: "pick", picked: { change_id: change!.change_id, kind: one!.kind, id: one!.id, at: one!.at } });
  assert.deepEqual(taken.waits!.map(({ stands, returns, changes: [change] }) => [stands, returns, change!.here?.title]), [["here", undefined, "设备清单（扫描件）"]], "it says so at once, and there is nothing to press twice");
  const done = await until("the round that goes on", async () => { const view = await c.read(); return view.rounds.length === 2 && view.rounds[1]!.phase === "completed" ? view : undefined; }, undefined, 90_000);
  assert.equal(done.rounds[1]!.turns.at(-1)!.text, "就按这份来。");
  assert.match(told, new RegExp(id, "u"));
  // The person is told what it goes on from, and that they said so; its name opens what its owner has now, and nothing else can be read that way.
  assert.deepEqual(done.rounds[1]!.arrived, [{ kind: "todo_item", id, title: "设备清单（扫描件）", at: one!.at, opens: "read", what: "came", picked: true }]);
  const original = (of: string) => c.f.web.get<{ title: string; open?: { surface: string } }>(`${c.at}/works/${c.id()}/waited?kind=todo_item&id=${encodeURIComponent(of)}`), other = await c.add("别的事");
  assert.equal((await original(id)).title, "设备清单（扫描件）");
  await assert.rejects(original(other), { status: 404 });
});

test("120-4 the person has it go on now: a round of theirs that is told it is not waited for any more", { timeout: 180_000 }, async t => {
  let told = "";
  const c = await world(t, [watch("小王的报价"), waits("小王的报价"), "等报价。", said => { told = said; return "先按上次的价填了。"; }]);
  await c.say("小王的报价到了，就更新预算表。");
  await c.stands(1, "waiting");
  const [wait] = await c.shown();
  const send = (more: object) => c.f.web.post(`${c.at}/send`, { work_id: c.id(), request_id: randomUUID(), written_by: "page", board_go_on: true, gives_up_wait: wait!.wait_id, text: "现在就办，不等「小王的报价」了。", ...more });
  await assert.rejects(send({ board_go_on: undefined }), { status: 400 }, "only as the person goes on");
  // A round that cannot begin loses them nothing: it waits on as it did.
  const start = c.agentHost.start.bind(c.agentHost), refused = t.mock.method(c.agentHost, "start", async (...of: Parameters<typeof start>) => { refused.mock.restore(); void of; throw new Error("no model"); });
  await assert.rejects(send({}));
  assert.deepEqual((await c.shown()).map(({ wait_id, stands, returns }) => [wait_id, stands, returns]), [[wait!.wait_id, "waiting", true]]);
  await send({});
  const view = await c.stands(2, "completed");
  assert.deepEqual([view.waits ?? [], view.rounds[1]!.turns.at(-1)!.text, await c.waits()], [[], "先按上次的价填了。", []]);
  assert.match(told, /no_longer[^}]*小王的报价[^}]*The user had it go on now/u, "the round is told that it is not waited for any more");
});

test("120-4 its time ran out: it stands so, and waits on for the same with no end once the person says so", { timeout: 240_000 }, async t => {
  const c = await world(t, [watch("小王的报价"), waits("小王的报价", { deadlineMinutes: 1 }), "等到一分钟后。", "报价到了。"], said => ({ w1: keyOf(said, "三万") ?? "none" }));
  await c.say("一分钟内报价到了，就更新预算表。");
  await c.stands(1, "waiting");
  assert.ok((await c.shown())[0]!.until);
  const over = await until("its end", async () => { const [one] = await c.shown(); return one?.stands === "expired" ? one : undefined; }, c.shown, 120_000);
  const on = await c.change(over.wait_id, { change: "again" });
  assert.deepEqual([on.waits!.map(({ stands, until }) => [stands, until]), on.work.state], [[["waiting", undefined]], "waiting"]);
  await c.add("小王的报价：总价三万");
  await c.quiet();
  assert.equal((await c.stands(2, "completed")).rounds[1]!.turns.at(-1)!.text, "报价到了。");
});

test("120-4 where a project's own doings are listed it is given up and had back too, and what others wait for is looked at as before", { timeout: 180_000 }, async t => {
  const c = await world(t, [watch("小王的报价"), waits("小王的报价"), "等报价。", watch("场地的答复，写明三万"), waits("场地的答复"), "等答复。", "答复到了。"], said => ({ w1: said.includes("三万元") ? keyOf(said, "三万元") ?? "none" : "none" }));
  await c.say("小王的报价到了，就更新预算表。");
  await c.stands(1, "waiting");
  const second = (await c.f.web.post<{ work: { work_id: string } }>(`${c.at}/send`, { text: "场地答复了告诉我。", request_id: randomUUID() })).work.work_id, other = () => c.f.web.get<AssistantWorkView>(`${c.at}/works/${second}`);
  await until("the second to wait", async () => (await other()).work.state === "waiting");
  const client = c.f.host.actionClient(c.project.reference), call = async <O>(action: { capability_id: string }, input: object) => await client.invoke(await c.f.host.localPersonContext(c.project.reference), { capability_id: action.capability_id, provider_id: MAINLINE_PROVIDER_ID }, input) as O;
  const row = async () => (await call<AutomaticReadResult>(automaticActions.read, {})).items.find(({ title }) => title === "小王的报价"), listed = await row();
  assert.deepEqual([listed?.state, listed?.since, listed?.so_far], ["on", (await c.shown())[0]!.since, undefined]);
  const { back } = await call<AutomaticStopResult>(automaticActions.stop, { source: listed!.source, id: listed!.id });
  assert.deepEqual([back?.capability_id, await row(), await c.shown()], ["assistant.waits.again", undefined, []]);
  await c.add("场地答复：三万元");
  await c.quiet();
  const went = await until("the other to go on", async () => { const view = await other(); return view.rounds.length === 2 && view.rounds[1]!.phase === "completed" ? view : undefined; }, undefined, 90_000);
  assert.equal(went.rounds[1]!.turns.at(-1)!.text, "答复到了。");
  await assert.rejects(call(automaticActions.resume, { source: listed!.source, back: { ...back!, capability_id: "assistant.waits.stop" } }), { code: "mainline.task_changed" }, "only what takes something back");
  await call(automaticActions.resume, { source: listed!.source, back: back! });
  assert.deepEqual((await c.shown()).map(({ reason, stands }) => [reason, stands]), [["小王的报价", "waiting"]]);
  // Put away it waits for nothing, and nothing has it wait.
  const [stands] = await c.shown();
  await c.change(stands!.wait_id, { change: "stop" });
  await c.f.web.post(`${c.at}/works/${c.id()}/archive`, { archived: true });
  await assert.rejects(c.change(stands!.wait_id, { change: "again" }), { status: 404 });
});

test("120-4 words no round has read hold it back, and on the person's word it goes on with both", { timeout: 180_000 }, async t => {
  const busy = Promise.withResolvers<void>();
  t.after(() => busy.resolve());
  let told = "";
  const c = await world(t, [watch("小王的报价，写明总价"), waits("小王的报价"), "等报价。", async () => { await busy.promise; return "很久以前……"; }, said => { told = said; return "填了，银幕先空着。"; }], said => ({ w1: keyOf(said, "三万") ?? "none" }));
  await c.say("小王的报价到了，就更新预算表。");
  await c.stands(1, "waiting");
  await c.say("先讲个长故事。");
  await until("the round to be at the model", () => c.seen.length === 4);
  await c.say("银幕先别定。");
  await c.stopReply();
  busy.resolve();
  await until("the words to be left unread", async () => (await c.read()).queued_inputs?.length === 1);
  await c.add("小王的报价：总价三万");
  await c.quiet();
  const [held] = await until("it to stop for the person", async () => { const all = await c.shown(); return all[0]?.stands === "unread" ? all : undefined; }, c.shown);
  assert.equal(held!.returns, undefined, "it is here: there is nothing to wait for again");
  await c.f.web.post(`${c.at}/send`, { work_id: c.id(), request_id: randomUUID(), written_by: "page", board_go_on: true, gives_up_wait: held!.wait_id, text: "现在就办，不用等：小王的报价" });
  const view = await c.stands(3, "completed");
  assert.deepEqual([view.rounds[2]!.turns.at(-1)!.text, view.rounds[2]!.arrived?.map(({ title }) => title), view.waits ?? [], await c.waits()], ["填了，银幕先空着。", ["小王的报价：总价三万"], [], []]);
  assert.match(told, /银幕先别定。/u);
});

test("S-continuation-start 120-4 a wait is ended and had back by the person's own press only, and one nothing can lay down again is not offered back", { timeout: 180_000 }, async t => {
  const file = (said: string): Call => { void said; return { name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path: "report.txt" } }], onFailure: "block", reason: "周报", onEarlyContinue: "keep" } }; };
  const c = await world(t, [watch("小王的报价"), waits("小王的报价"), "等报价。"]), d = await world(t, [file, "等周报。"]);
  await c.say("小王的报价到了，就更新预算表。");
  await c.stands(1, "waiting");
  const [wait] = await c.shown(), person = await c.f.host.localPersonContext(c.project.reference), client = c.f.host.actionClient(c.project.reference), input = { work_id: c.id(), wait_id: wait!.wait_id };
  const as = (caller: object, name: string) => client.invoke({ ...person, ...caller } as never, { capability_id: `assistant.waits.${name}`, provider_id: "system.assistant.rules" }, input);
  // A workflow by itself, and a plugin that hands in what an AI asked it for.
  const others = [{ audience: "workflow" }, { audience: "workflow", delegated_by: TODO, delegated_audience: "agent" }];
  for (const caller of others) await assert.rejects(as(caller, "stop"), { code: "actions.person_required" });
  assert.equal((await c.shown()).length, 1);
  await as({}, "stop");
  for (const caller of others) await assert.rejects(as(caller, "again"), { code: "actions.person_required" });
  await as({ audience: "workflow", delegated_by: TODO, delegated_audience: "user" }, "again");
  assert.equal((await c.shown()).length, 1);

  await d.say("周报写好了就告诉我。");
  await d.stands(1, "waiting");
  const [there] = await d.shown();
  assert.deepEqual([there!.reason, there!.returns], ["周报", undefined]);
  assert.deepEqual(await d.f.host.actionClient(d.project.reference).invoke(await d.f.host.localPersonContext(d.project.reference), { capability_id: "assistant.waits.stop", provider_id: "system.assistant.rules" }, { work_id: d.id(), wait_id: there!.wait_id }), { stopped: true });
  await assert.rejects(d.change(there!.wait_id, { change: "again" }), { status: 404 });
});
