import { toldNow } from "./fixtures/told-now.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { AssistantService, AssistantStore, LocalHost, assistantRoundActions, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { reply } from "./fixtures/fixture-replies.js";
import { roundParts, roundEvent, roundMaterial } from "./fixtures/round-parts.js";
import { handbackFixture as fixture } from "./fixtures/assistant-handback.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { persistedTestPermissions, withTestPermissions } from "./fixtures/test-permissions.js";

installHostUiText();

async function until<T>(read: () => T | Promise<T>, what = "state"): Promise<NonNullable<T>> {
  for (let i = 0; i < 600; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}

/** The Host attaches again (as after a restart), what may go on in this work is asked for once more, and whatever that starts has settled. */
async function attachedAgain(service: AssistantService, workId: string): Promise<void> {
  const continuations = service.continuations, startFor = continuations.startFor, asked: Array<Promise<unknown>> = [];
  continuations.startFor = request => { const answer = startFor.call(continuations, request); asked.push(answer); return answer; };
  try {
    assert.equal(await service.notices.attachSchedule(), true);
    await continuations.again(service.reads.workRecord(workId)!);
    await new Promise(resolve => setTimeout(resolve, 200));
    await Promise.all(asked);
    await service.subtaskReports.idle();
  } finally { continuations.startFor = startFor; }
}
// specs/prologue-adoption §4.6 (item 14), specs/work-line/contract-design.md §9 (PWA-156): each sub-task that finishes
// after its delegating work's round ended hands its result back once, and the work goes on by itself in one round the
// Host writes — with that result as material, started like any other round — while the others are still under way.
// PWA-133: each finished sub-task hands back once, to the work that sent it.
test("WLN-RETURN-02: each sub-task that finishes hands back once: the work goes on by itself in one Host-written round per result, without waiting for the rest", { timeout: 90_000 }, async t => {
  const { service, parentId, children, release, later, rounds, root } = await fixture(t, "once", ["开头", "结尾"]);
  assert.equal((await root()).state, "waiting", "the work's root waits for its parts");
  assert.equal((await root()).continuation?.state, "armed");
  // The first one back moves the work on at once; the other is still running and is not waited for.
  release("开头");
  await until(async () => { const view = await service.read(parentId); return view.rounds.length === 2 && view.work.state === "completed" ? view : undefined; }, "the first hand-back round");
  const first = rounds()[1]!;
  assert.equal(first.written_by, "host", "the Host wrote it, not the person");
  assert.match(first.text, /开头/);
  assert.deepEqual(roundEvent(later[0]!), { source: "handback", results: ["开头"], pending: 1 });
  assert.equal((await service.read(children[1]!.work_id)).work.state, "running", "the other sub-task was not touched");
  assert.match(roundParts(later[0]!).data, /handed-back/, "the result comes as the round's material");
  assert.match(later[0]!, /「开头」的草稿：三句话/);
  assert.doesNotMatch(later[0]!, /「结尾」的草稿/, "only what came back");
  // While that round ran, the work began to wait again, for the sub-task still under way only.
  await until(async () => (await root()).continuation?.state === "armed", "the work waits for the rest");
  const told = later.length;
  release("结尾");
  const done = await until(async () => { const view = await service.read(parentId); return view.rounds.length === 3 && view.work.state === "completed" ? view : undefined; }, "the second hand-back round");
  const handBack = rounds()[2]!;
  assert.equal(handBack.written_by, "host");
  assert.match(handBack.text, /结尾/);
  assert.deepEqual(roundEvent(later[told]!), { source: "handback", results: ["结尾"], pending: 0 });
  assert.match(later[told]!, /「结尾」的草稿：三句话/);
  assert.ok(!roundMaterial(later[told]!, "handed-back").results.some((item: { title: string }) => item.title === "开头"), "what was handed back before is not told again");
  assert.match(done.rounds[2]!.turns.map(turn => turn.text).join("\n"), /汇总好了/);
  // The round took the root's continuation up, under its request key: the Host starting again (as after a restart) starts
  // nothing, and the work's next round is not told again.
  const taken = await root();
  assert.equal(taken.continuation?.state, "started");
  await attachedAgain(service, parentId);
  assert.equal(rounds().length, 3, "no further hand-back round");
  await service.send({ work_id: parentId, text: "谢谢", request_id: "req-once-thanks" }, {});
  await until(async () => (await service.read(parentId)).work.state === "completed" && rounds().length === 4, "the person's round");
  // The role names the section too (what reaches a round is data); what counts is whether the data carries it.
  assert.doesNotMatch(roundParts(later.at(-1)!).data, /下面这些子任务结束了/, "what was handed back is not told again");
});

// A part's step can end before its reply can be read. The round that opens then is told to check it, which is no hand-over: only
// a receipt is. The next round still gets the result, once, whatever the clock says about when the step ended.
test("a sub-task's own steps sit under the part it was given: it reports them, and one it leaves unfinished does not keep its result from the work", { timeout: 90_000 }, async t => {
  const said: string[] = [];
  const at = (text: string) => { said.push(text); const [, board, version] = [...text.matchAll(/board ([\w-]+) at version (\d+)/gu)].at(-1)!; return { board, version: Number([...text.matchAll(/at version (\d+)/gu)].at(-1)?.[1] ?? version) }; };
  let part = "";
  const { service, adapter, parentId, release, nodes, later } = await fixture(t, "own-steps", ["开头"], { childCalls: [
    // It names the board it was told is its conversation's; its steps still go where it can report them.
    text => ({ name: "board-plan", input: { board: text.match(/Conversation board: ([\w-]+)/u)![1], nodes: [{ id: "outline", title: "列提纲" }, { id: "polish", title: "润色" }] } }),
    text => ({ name: "board-report", input: { ...at(text), node: "outline", state: "running", note: "开始" } }),
    text => ({ name: "board-report", input: { ...at(text), node: "outline", state: "succeeded", note: "提纲好了" } }),
    text => ({ name: "board-report", input: { ...at(text), node: part, state: "succeeded", note: "都好了" } }),
    text => { said.push(text); return { name: "board-open", input: { node: "polish" } }; },
    // It cannot go on with this one: it says so before its last words, and the step still ends with the part.
    text => ({ name: "board-report", input: { ...at(text), node: "polish", state: "running", note: "看了一遍" } }),
    text => ({ name: "board-report", input: { ...at(text), node: "polish", state: "blocked", note: "等你定语气" } }),
  ] });
  part = (await nodes()).find(node => node.parent === "work")!.node_id;
  release("开头");
  await until(async () => { const view = await service.read(parentId); return view.rounds.length === 2 && view.work.state === "completed" ? view : undefined; }, "the hand-back round");
  assert.match(later[0]!, /「开头」的草稿：三句话/, "the result reached the work");
  assert.match(said.at(-1)!, /ends with the work, not by a report/u, "the part is not the round's to end");
  assert.deepEqual((await nodes()).filter(node => node.node_id !== "work").map(node => [node.title, node.parent === "work" ? "work" : node.parent === part, node.state]),
    [["开头", "work", "succeeded"], ["列提纲", true, "succeeded"], ["润色", true, "cancelled"]]);
  const session_id = (await service.read(parentId)).work.session_id!;
  assert.deepEqual((await adapter.conversationBoard!.read({ session_id, runtime_id: "prologue" })).tasks.map(task => [task.title, task.state]), [["开头", "done"], ["列提纲", "done"], ["润色", "skipped"]]);
});

// 2A-2: between one part's return and the wait for the rest no wait is open for a moment, and the last request may fall into it.
test("what the person says while one part is back and another still out is read once, in that round", { timeout: 90_000 }, async t => {
  const looking = Promise.withResolvers<void>(), replying = Promise.withResolvers<void>(), said = Promise.withResolvers<void>();
  const { service, parentId, release, root, rounds } = await fixture(t, "said-between", ["开头", "结尾"], { laterReply: n => {
    if (n === 1) { looking.resolve(); return { call: { name: "check-delegated-work", input: { wait_seconds: 20 } } }; }
    if (n === 2) { replying.resolve(); return { held: said.promise }; }
    return undefined;
  } });
  let sent = 0;
  const say = (text: string) => service.send({ work_id: parentId, text, request_id: `req-said-between-${++sent}` }, {});
  const settled = (count: number) => until(async () => { const view = await service.read(parentId); return view.rounds.length === count && view.work.state === "completed" ? view : undefined; }, `round ${count}`);
  await say("等一段回来就告诉我"); await looking.promise;
  await say("先说的这句"); release("开头"); await replying.promise;
  await until(async () => (await root()).continuation?.state === "armed", "the work waits for the rest");
  await say("后说的这句"); said.resolve();
  const heard = (view: Awaited<ReturnType<typeof settled>>) => view.rounds.at(-1)!.turns.flatMap(turn => turn.steer ? [[turn.text, turn.steer.state]] : []);
  assert.deepEqual(heard(await settled(2)), [["先说的这句", "read"], ["后说的这句", "read"]]);
  await say("好");
  assert.deepEqual(heard(await settled(3)), [], "neither is said again");
  assert.equal(rounds().length, 3);
});

test("a result that could not be read when it came back reaches the next round, exactly once", { timeout: 90_000 }, async t => {
  const { service, store, adapter, parentId, children, release, later, rounds } = await fixture(t, "unread", ["开头"]);
  const told = () => adapter.collaboration!.boards!.handouts.told(store.get("web-user", parentId).session_id!);
  const readPart = service.reads.assistantPart;
  let unread = true;
  t.mock.method(service.reads, "assistantPart", async (...args: Parameters<typeof readPart>) => {
    if (unread && args[0].work_id === children[0]!.work_id) throw new Error("the reply is not readable yet");
    return readPart.apply(service.reads, args);
  });
  release("开头");
  await until(async () => rounds().length === 3 && (await service.read(parentId)).work.state === "completed", "the hand-back round and its one retry");
  for (const round of [0, 1]) {
    assert.equal(roundMaterial(later[round]!, "handed-back").results[0].state, "needs-check");
    assert.deepEqual(told()[round]!.delivered, [], "a placeholder is not a receipt");
  }
  await attachedAgain(service, parentId);
  assert.equal(rounds().length, 3, "a result still unreadable does not wake the work over and over");
  unread = false;
  await service.send({ work_id: parentId, text: "开头写好了吗", request_id: "req-unread-ask" }, {});
  await until(async () => rounds().length === 4 && (await service.read(parentId)).work.state === "completed", "the person's round");
  assert.match(later[2]!, /「开头」的草稿：三句话/, "the result is handed over once it can be read");
  assert.equal(told()[2]!.delivered.length, 1);
  await service.send({ work_id: parentId, text: "谢谢", request_id: "req-unread-thanks" }, {});
  await until(async () => rounds().length === 5 && (await service.read(parentId)).work.state === "completed", "the last round");
  assert.equal(roundParts(later[3]!).data.split("「开头」的草稿：三句话").length, roundParts(later[2]!).data.split("「开头」的草稿：三句话").length, "it stays where it was told, and is never told again");
});

// PA-08 (specs/prologue-adoption §5.3): both sub-tasks' results and the person's own round arrive together. Both results
// land in the same tick; the hand-back they set going is held at its start (the barrier) while the person's round goes in.
// The parent Session gains one Run, the continuation is taken up once, and the Host coming back starts nothing.
// PWA-128 PWA-133: the person's own round runs while sub-tasks are out; results arriving together are one round, each named.
test("PA-08: two sub-task results and the person's own round arriving together start one parent Run; the continuation is taken up once and the Host coming back starts nothing", { timeout: 90_000 }, async t => {
  const { service, open, hooks, adapter, store, parentId, release, later, rounds, root, nodes } = await fixture(t, "together", ["开头", "结尾"]);
  const parentSession = { session_id: store.get("web-user", parentId).session_id!, runtime_id: adapter.descriptor.runtime_id };
  const runs = async () => (await adapter.readSession(parentSession)).runs.length;
  assert.equal(await runs(), 1);
  const entered = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  // The parent's next start (the hand-back, once both are back) waits here until the person's round has gone in.
  hooks.beforeAuthority = async () => { hooks.beforeAuthority = undefined; entered.resolve(); await held.promise; };
  release("开头"); release("结尾");
  await entered.promise;
  // The first part to land sets the hand-back going (§6.0n: it does not wait for the rest); the other lands while that
  // start is held, so both are back before the person's round goes in.
  await until(async () => { const parts = (await nodes()).filter(node => node.parent === "work"); return parts.length === 2 && parts.every(node => ["succeeded", "failed", "cancelled"].includes(node.state)); }, "both parts back");
  assert.equal(rounds().length, 1, "the hand-back is held before it starts");
  await service.send({ work_id: parentId, text: "两段都交回了吧？我来接着核对", request_id: "req-together-person" }, {});
  await until(async () => (await service.read(parentId)).work.state === "completed" && rounds().length === 2, "the person's round");
  held.resolve();
  await until(() => !service.continuations.starting(parentId), "the person's round superseded the held hand-back");
  assert.equal(toldNow(store.notices).some(item => item.work_id === parentId && "key" in item.text && item.text.key === "workbench.assistant-notice.handoff-blocked"), false, "results already delivered to the person's round do not need a refusal notice");
  assert.equal(await runs(), 2, "the parent Session gained one Run: the person's");
  assert.equal(rounds().length, 2);
  assert.equal(rounds()[1]!.written_by, undefined, "the person's round, not one the Host wrote");
  assert.equal(later.length, 1, "one model request after the parent's own round");
  assert.match(roundParts(later[0]!).data, /handed-back/, "the person's round took up what came back");
  assert.match(later[0]!, /「开头」的草稿：三句话/);
  assert.match(later[0]!, /「结尾」的草稿：三句话/);
  assert.equal((await root()).continuation?.state, "started", "taken up by the person's round");
  // The Host comes back (a new service on the same store): nothing is started again.
  const reopened = open();
  await attachedAgain(reopened, parentId);
  assert.equal(await runs(), 2, "no Run after the Host comes back");
  assert.equal(rounds().length, 2);
  assert.equal(later.length, 1);
  // Taken up once: the person's next round is not told again.
  await reopened.send({ work_id: parentId, text: "谢谢", request_id: "req-together-thanks" }, {});
  await until(async () => (await reopened.read(parentId)).work.state === "completed" && rounds().length === 3, "the person's next round");
  assert.equal(roundParts(later.at(-1)!).data.split("handed-back").length, roundParts(later[0]!).data.split("handed-back").length, "what was handed back stays where it was told, and is not told again");
});

test("assistant close withdraws a hand-back already waiting for start authority without a refusal notice", async t => {
  const { service, store, hooks, parentId, release, later, rounds, root } = await fixture(t, "closing", ["开头"]);
  const requests = store.requests.forWork("web-user", parentId);
  const entered = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  hooks.beforeAuthority = async () => { entered.resolve(); await held.promise; };
  const dispatch = t.mock.method(service.dispatcher, "dispatch");
  release("开头");
  await entered.promise;
  const starting = dispatch.mock.calls.find(call => call.arguments[0].work_id === parentId)?.result;
  const notices = () => toldNow(store.notices).filter(notice => notice.work_id === parentId);
  const before = notices();
  service.close();
  service.continuations.close();
  const atClose = store.requests.forWork("web-user", parentId);
  held.resolve();
  assert.ok(starting);
  await assert.rejects(starting, { code: "assistant.cancelled" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rounds().length, 1);
  assert.equal(later.length, 0);
  assert.deepEqual(notices(), before);
  assert.deepEqual(atClose, requests, "the next Host need not wait for the old authority read");
  assert.deepEqual(store.requests.forWork("web-user", parentId), requests);
  assert.equal((await root()).continuation?.state, "eligible");
});

// A delegation the person closed does not come back by itself: the work they stopped, or a sub-task someone stopped,
// waits for their next round, which is told what happened.
test("APR-11: no automatic hand-back after stop; the next round with a renewed permission receives the sub-task results", { timeout: 90_000 }, async t => {
  const { service, adapter, parentId, children, release, later, rounds, root } = await fixture(t, "stopped", ["开头", "结尾"]);
  // The person stops the work: its wait ends before the sub-tasks still running stop with it, so their stop is not what
  // the work waited for, and nothing moves it on.
  await service.control(parentId, { kind: "stop" });
  assert.equal((await root()).continuation?.state, "cancelled", "the person's stop ends the work's wait");
  await until(async () => (await service.read(children[0]!.work_id)).work.state === "stopped" && (await service.read(children[1]!.work_id)).work.state === "stopped", "both sub-tasks stopped");
  release("开头"); release("结尾");
  await service.subtaskReports.idle();
  assert.equal(rounds().length, 1, "nothing starts after the person stopped it");
  assert.equal(later.length, 0);
  assert.equal((await root()).continuation?.state, "cancelled");
  const next = { work_id: parentId, text: "子任务做得怎么样？", request_id: "req-stopped-ask" };
  await assert.rejects(service.send(next, {}), { code: "agent.delegation_ended" });
  assert.equal(rounds().length, 1);
  const ended = (await adapter.delegations.list()).find(row => row.subject.kind === "work" && row.subject.work.id === parentId);
  assert.ok(ended && ended.lifecycle === "ended");
  // This fixture holds the owner port. The protected person grant is exercised by APR-11's Pages journey.
  const renewed = await adapter.delegations.reopen(ended.subject, { expected_version: ended.storage_version, mode: "confirm", scopes: [], expires_at: null },
    { async beforeEffect() {}, assertCurrent() {} });
  assert.notEqual(renewed.epoch, ended.epoch);
  await service.send(next, {});
  await until(async () => (await service.read(parentId)).work.state === "completed" && rounds().length === 2, "the person's round");
  assert.match(later[0]!, /handed-back/);
  const results = roundMaterial(later[0]!, "handed-back").results;
  for (const title of ["开头", "结尾"]) assert.equal(results.find((item: { title: string }) => item.title === title)?.state, "stopped");
});

// PWA-134: stopping a sub-task does not move or stop the work that sent it.
test("a stop just after a part came back, before the work goes on with it, stops the work", { timeout: 90_000 }, async t => {
  const { service, parentId, root, release, rounds } = await fixture(t, "stop-gathering", ["开头"]);
  release("开头");
  await until(async () => (await root()).continuation?.state === "eligible", "the result gathered and not asked about yet");
  assert.equal((await service.read(parentId)).work.state, "completed", "no round is under way");
  await service.control(parentId, { kind: "stop" });
  assert.equal((await root()).continuation?.state, "cancelled");
  assert.equal((await service.read(parentId)).work.state, "stopped");
  assert.equal(rounds().length, 1);
});

test("a sub-task someone stopped is not news enough to move its delegating work on", { timeout: 90_000 }, async t => {
  const { service, parentId, children, rounds, later, root } = await fixture(t, "child-stopped", ["开头"]);
  await service.control(children[0]!.work_id, { kind: "stop" });
  await until(async () => (await service.read(children[0]!.work_id)).work.state === "stopped", "sub-task stopped");
  await until(async () => (await root()).continuation?.state === "eligible", "the parent has heard about the stopped child");
  await service.subtaskReports.idle();
  assert.equal(rounds().length, 1);
  assert.equal(later.length, 0);
  assert.equal((await service.read(parentId)).work.state, "completed");
  // What it waited for is over; the continuation waits for the work's next round, which takes it up.
  assert.equal((await root()).continuation?.state, "eligible");
  await service.send({ work_id: parentId, text: "子任务停了，接着做吧", request_id: "req-child-stopped-ask" }, {});
  await until(async () => (await service.read(parentId)).work.state === "completed" && rounds().length === 2, "the person's round");
  assert.equal((await root()).continuation?.state, "started", "the person's round took it up");
  const { results } = roundMaterial(later[0]!, "handed-back");
  assert.equal(results.find((item: { title: string }) => item.title === "开头")?.state, "stopped");
});

// The hand-back round starts like any round: refused (the scope revoked, the Host away), it tells the person why and
// starts nothing; once the Host is back (a restart: a new service on the same store), it is taken up once.
test("a refused hand-back tells the person why; after a restart it is taken up once", { timeout: 90_000 }, async t => {
  let refusing: string | undefined;
  const { service, store, open, parentId, children, release, rounds, later, root } = await fixture(t, "refused", ["开头"], { refuse: () => refusing });
  refusing = "Project authorization revoked";
  release("开头");
  await until(async () => (await service.read(children[0]!.work_id)).work.state === "completed", "sub-task done");
  const notice = await until(() => toldNow(store.notices).find(item => item.work_id === parentId && "key" in item.text
    && item.text.key === "workbench.assistant-notice.handoff-blocked" && item.text.failure?.key === "common.error.forbidden"), "the notice");
  assert.equal(notice.channel_id, "stuck");
  assert.equal(rounds().length, 1, "nothing started");
  assert.equal((await root()).continuation?.state, "eligible", "a refused start leaves the continuation where it was");
  // The Host comes back.
  refusing = undefined;
  const restarted = open();
  assert.equal(await restarted.notices.attachSchedule(), true);
  await until(async () => (await restarted.read(parentId)).work.state === "completed" && rounds().length === 2, "the hand-back round after the restart");
  assert.match(later[0]!, /「开头」的草稿：三句话/);
  assert.equal((await root()).continuation?.state, "started");
  await attachedAgain(restarted, parentId);
  assert.equal(rounds().length, 2, "taken up once");
});

// A part's step end that could not be written is not swallowed: the diagnostics page shows it, and the step stays as
// the graph has it (its work still waits) until the Host's next start ends it (W2-18-HANDBACK-RESTART-01).
test("W2-18-HANDBACK-STEP-END-01: a part's step end that could not be written shows in the diagnostics", { timeout: 90_000 }, async t => {
  const { service, release, root, nodes, store, parentId } = await fixture(t, "unwritten", ["开头"]);
  const run = StatementSync.prototype.run, failures = async () => (await service.reads.diagnostics()).runtime?.ledger_failures ?? [];
  let failing = true;
  // The SDK keeps every record as a row of its own SQLite store (kind, id, envelope): from the part's answer on, no graph row lands.
  StatementSync.prototype.run = function (this: StatementSync, ...args: unknown[]) {
    if (failing && typeof args[0] === "string" && args[0].endsWith("~taskboards")) throw Object.assign(new Error("EIO: i/o error, write"), { code: "EIO" });
    return Reflect.apply(run, this, args) as ReturnType<StatementSync["run"]>;
  };
  t.after(() => { StatementSync.prototype.run = run; });
  release("开头");
  const shown = await until(async () => (await failures()).find(entry => entry.kind === "work-graph-step-end-failed"), "the unwritten step end in the diagnostics");
  failing = false;
  assert.match(String(shown.detail), /step ".+" of work graph .+: /);
  assert.equal((await nodes()).find(node => node.parent === "work")?.state, "running", "the graph keeps the step as it was written");
  assert.equal((await root()).continuation?.state, "armed", "the work still waits for the part");
  assert.equal(store.rounds(parentId).length, 1);
});

// The Host stopped between a part's round ending and its step's end being written (the fixture Host is killed at that write).
// After the restart the step ends as the round did, so what its work waited for is over, and the work goes on once.
for (const replaced of [false, true]) test(replaced
  ? "W2-18-HANDBACK-RESTART-01: a finished assignment cannot write or wake the parent under a replacement grant"
  : "W2-18-HANDBACK-RESTART-01: a part's round that ended just before the Host stopped ends its step after the restart; its work goes on once", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-handback-restart-")), database = join(home, "assistant.db");
  t.after(() => rm(home, { recursive: true, force: true }));
  const killed = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./fixtures/assistant-handback-host.ts", import.meta.url)), home, database], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
  let said: { parent?: string; survived?: boolean } = {}, stderr = "";
  killed.on("message", message => { said = { ...said, ...(message as object) }; });
  killed.stderr!.on("data", chunk => { stderr += String(chunk); });
  const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => killed.on("exit", (code, signal) => resolve({ code, signal })));
  assert.equal(exit.signal, "SIGKILL", `the Host was killed at the step's write: ${JSON.stringify({ exit, said })}\n${stderr.slice(-2000)}`);
  const later: string[] = [];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => { later.push(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)); return reply(undefined, "已核对子任务的结果，汇总好了。"); });
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const db = new DatabaseSync(database);
  const queue = new AgentReviewQueue({ permissions: persistedTestPermissions(db) }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "08cc60c4-83a1-4a7e-86f1-3f8418845fc1", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(db);
  const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work)), projectTitle: async () => "项目" }, "web-user");
  t.after(async () => { service.continuations.close(); await adapter.close(); await local.close(); db.close(); });
  const parent = store.get("web-user", said.parent!), graph = () => adapter.collaboration!.boards!.read(parent.taskboard_id!);
  // Until the work owner attaches, the runtime has no current grant for this other session.
  assert.equal((await graph()).find(node => node.parent === "work")?.ended_at, undefined);
  assert.equal(store.rounds(parent.work_id).length, 1);
  if (replaced) {
    const owner = adapter.delegations, control = { beforeEffect() {}, assertCurrent() {} };
    const original = (await owner.list()).find(row => row.subject.kind === "work" && row.subject.work.id === parent.work_id);
    assert.ok(original);
    const change = { mode: "confirm" as const, scopes: [], expires_at: null };
    const grant = await owner.grant(original.subject, { ...change, expected_version: original.storage_version }, control);
    const revoked = await owner.revoke(original.subject, { id: grant.selection_id!, expected_version: grant.storage_version }, control);
    await owner.grant(original.subject, { ...change, expected_version: revoked.storage_version }, control);
    const before = await graph();
    assert.equal(await service.notices.attachSchedule(), true);
    await attachedAgain(service, parent.work_id);
    assert.deepEqual(await graph(), before);
    assert.equal(store.rounds(parent.work_id).length, 1);
    assert.deepEqual(later, []);
    return;
  }
  assert.equal(await service.notices.attachSchedule(), true);
  const part = await until(async () => (await graph()).find(node => node.parent === "work" && node.state === "succeeded"), "the part's step ended after the restart");
  assert.ok(part.ended_at);
  await until(async () => (await service.read(parent.work_id)).work.state === "completed" && store.rounds(parent.work_id).length === 2, "the hand-back round after the restart");
  assert.equal(store.rounds(parent.work_id)[1]!.written_by, "host");
  assert.match(roundParts(later[0]!).data, /handed-back/);
  const returned = roundMaterial(later[0]!, "handed-back").results.find((item: { title: string }) => item.title === "开头");
  assert.equal(returned?.state, "completed");
  assert.equal(returned.delegate_reply, "「开头」的草稿：三句话。");
  assert.equal((await graph()).find(node => node.node_id === "work")?.continuation?.state, "started");
  await attachedAgain(service, parent.work_id);
  assert.equal(store.rounds(parent.work_id).length, 2, "taken up once");
});

// PWA-156 每步先问我: the round a hand-back brings starts by itself and looks at the result; the question comes before its next step.
test("PWA-156: with 每步先问我 on, the work takes up a part's result by itself and asks before its own next step", { timeout: 90_000 }, async t => {
  const report = (state: string) => (said: string) => ({ name: "board-report", input: { board: /Conversation board: ([\w-]+)/u.exec(said)![1]!, version: Number([...said.matchAll(/at version (\d+)/gu)].at(-1)?.[1] ?? 0), node: "join", state, note: "核对过" } });
  const { service, adapter, parentId, release, later, rounds } = await fixture(t, "ask-inside", ["开头"], { laterCalls: [
    () => ({ name: "board-plan", input: { nodes: [{ id: "join", title: "合成一篇" }] } }), report("running"), report("succeeded")] });
  await service.dispatcher.setAskEachStep(parentId, true);
  release("开头");
  const asking = await until(async () => { const view = await service.read(parentId); return view.reviews.length ? view : undefined; }, "the question before the next step");
  assert.equal(rounds().length, 2, "the hand-back round started without asking");
  assert.equal(rounds()[1]!.written_by, "host");
  assert.match(later[0]!, /「开头」的草稿：三句话/, "and has the result");
  assert.equal(asking.work.state, "waiting-review");
  const [review] = asking.reviews;
  assert.deepEqual([review!.kind, review!.summary, review!.fields[0]!.value], ["step-continuation", "合成一篇", "开头"], "the part is the step just finished: a round the Host started is not the person's word");
  await service.outcomes.decide(parentId, { review_id: review!.review_id, version: review!.version, decision: "approve" });
  const done = await until(async () => { const view = await service.read(parentId); return view.work.state === "completed" ? view : undefined; }, "the round's end");
  assert.equal(done.rounds.length, 2);
  const { tasks } = await adapter.conversationBoard!.read({ session_id: done.work.session_id!, runtime_id: "prologue" });
  assert.deepEqual(tasks.map(task => [task.title, task.state]), [["开头", "done"], ["合成一篇", "done"]]);
});

test("PWA-156: with 每步先问我 on, a part is handed out, or sent back for more, after another came back only once the person says so", { timeout: 90_000 }, async t => {
  const laterCalls: NonNullable<NonNullable<Parameters<typeof fixture>[3]>["laterCalls"]> = [
    () => ({ name: "delegate-work", input: { title: "结尾", brief: "接着起草「开头」后面的结尾。", acceptance: "一段话" } }), () => undefined,
    () => ({ name: "follow-up-delegated-work", input: { work_id: children[0]!.work_id, text: "再短一点" } })];
  const { service, parentId, children, release, rounds } = await fixture(t, "ask-hand-out", ["开头"], { laterCalls });
  await service.dispatcher.setAskEachStep(parentId, true);
  release("开头");
  const asked = (round: number) => until(async () => { const view = await service.read(parentId); return view.rounds.length === round && view.reviews.length ? view : undefined; }, `the question in round ${round}`);
  const parts = (view: Awaited<ReturnType<typeof service.read>>) => view.delegated!.map(work => [work.title, work.follow_ups]);
  const handOut = await asked(2), [first] = handOut.reviews;
  assert.deepEqual([first!.kind, first!.summary, first!.fields[0]!.value], ["step-continuation", "结尾", "开头"]);
  assert.deepEqual(parts(handOut), [["开头", 0]], "nothing is handed out while it asks");
  await service.outcomes.decide(parentId, { review_id: first!.review_id, version: first!.version, decision: "approve" });
  const more = await asked(3), [second] = more.reviews;
  assert.deepEqual(parts(more).sort(), [["开头", 0], ["结尾", 0]]);
  assert.deepEqual([second!.summary, second!.fields[0]!.value], ["开头", "结尾"], "a follow-up is named by the work it goes to");
  await service.outcomes.decide(parentId, { review_id: second!.review_id, version: second!.version, decision: "reject" });
  const done = await until(async () => { const view = await service.read(parentId); return view.work.state === "completed" ? view : undefined; }, "the round's end");
  assert.deepEqual(parts(done).sort(), [["开头", 0], ["结尾", 0]], "a no sends nothing");
  assert.equal(rounds().length, 3);
});

test("P1-5: a delegated part that leaves an AI-planned child step failed without abandoning it still succeeds and hands back to the parent", { timeout: 90_000 }, async t => {
  const at = (text: string) => {
    const [, board, version] = [...text.matchAll(/board ([\w-]+) at version (\d+)/gu)].at(-1)!;
    return { board, version: Number([...text.matchAll(/at version (\d+)/gu)].at(-1)?.[1] ?? version) };
  };
  let part = "";
  const { service, parentId, release, nodes, later } = await fixture(t, "failed-child-step", ["开头"], { childCalls: [
    text => ({ name: "board-plan", input: { board: /Conversation board: ([\w-]+)/u.exec(text)![1]!, nodes: [{ id: "probe", title: "探测步骤" }, { id: "draft", title: "起草正文" }] } }),
    text => ({ name: "board-report", input: { ...at(text), node: "probe", state: "running", note: "开始探测" } }),
    text => ({ name: "board-report", input: { ...at(text), node: "probe", state: "failed", note: "探测失败但未 abandon" } }),
    text => ({ name: "board-report", input: { ...at(text), node: "draft", state: "running", note: "开始起草" } }),
    text => ({ name: "board-report", input: { ...at(text), node: "draft", state: "succeeded", note: "起草完成" } }),
  ] });
  part = (await nodes()).find(node => node.parent === "work")!.node_id;
  release("开头");
  await until(async () => { const view = await service.read(parentId); return view.rounds.length === 2 && view.work.state === "completed" ? view : undefined; }, "the hand-back round");
  assert.match(later[0]!, /「开头」的草稿：三句话/, "the result reached the parent without deadlocking");
  const all = await nodes();
  assert.deepEqual(all.filter(node => node.node_id !== "work").map(node => [node.node_id, node.state]), [[part, "succeeded"], ["probe", "failed"], ["draft", "succeeded"]]);
  const failures = (await service.reads.diagnostics()).runtime?.ledger_failures ?? [];
  assert.equal(failures.some(entry => entry.kind === "work-graph-step-end-failed"), false, "no work-graph-step-end-failed diagnostic recorded");
});

test("P1-7: a delegated part sees its parent work board as Conversation board across board-plan, board-read, board-report, and board-revise", { timeout: 90_000 }, async t => {
  let announcedBoard = "", readResult = "", reviseResult = "";
  const versionOf = (text: string) => Number([...text.matchAll(/at version (\d+)/gu)].at(-1)?.[1] ?? 0);
  const { service, store, parentId, release, nodes, later } = await fixture(t, "part-board-prompt", ["开头"], { childCalls: [
    text => {
      announcedBoard = /Conversation board: ([\w-]+)/u.exec(text)![1]!;
      return { name: "board-plan", input: { board: announcedBoard, nodes: [{ id: "check", title: "预检" }, { id: "write", title: "撰写" }] } };
    },
    () => ({ name: "board-read", input: { board: announcedBoard } }),
    text => {
      readResult = text;
      return { name: "board-report", input: { board: announcedBoard, version: versionOf(text), node: "check", state: "running", note: "开始预检" } };
    },
    text => ({ name: "board-report", input: { board: announcedBoard, version: versionOf(text), node: "check", state: "failed", note: "无需预检" } }),
    text => ({ name: "board-revise", input: { board: announcedBoard, version: versionOf(text), node: "check", change: "abandon", note: "放过失败子步" } }),
    text => {
      reviseResult = text;
      return { name: "board-report", input: { board: announcedBoard, version: versionOf(text), node: "write", state: "running", note: "撰写中" } };
    },
    text => ({ name: "board-report", input: { board: announcedBoard, version: versionOf(text), node: "write", state: "succeeded", note: "写完了" } }),
  ] });
  const parentBoard = store.get("web-user", parentId).taskboard_id!;
  release("开头");
  await until(async () => { const view = await service.read(parentId); return view.rounds.length === 2 && view.work.state === "completed" ? view : undefined; }, "the hand-back round");
  assert.equal(announcedBoard, parentBoard, "Conversation board in the delegated part prompt equals the parent work's taskboard_id");
  assert.ok(readResult.includes("check") && readResult.includes("write"), "board-read saw the planned child steps on the parent board");
  assert.ok(reviseResult.includes("board at version"), "board-revise succeeded on the parent board");
  assert.match(later[0]!, /「开头」的草稿：三句话/);
  assert.deepEqual((await nodes()).filter(node => node.node_id !== "work").map(node => [node.title, node.state]), [["开头", "succeeded"], ["预检", "failed"], ["撰写", "succeeded"]]);
});
