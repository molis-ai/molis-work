/** Conversations of a plugin's own that nobody's round handed out (agent-host `dispatch/plugin-scene.ts`): how the next round of one starts, and what is told of it. */
import { recoverPluginSubagents } from "../apps/local-host/dist/plugin-subagent-recovery.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ActionError, type WorkExecutorNews } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentConversationActions } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { agentHostCapabilities, type AgentRunRef, type AgentRunView, type AgentSessionListed, type AgentStartExecution } from "@molis-ai/molis-work-contracts/services/agent-host";
import { HELPER_ROLE_ID } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { createAgentConversationSource } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
import { runStateText, installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { registerAgentHostCapabilities, standing, stopThere } from "@molis-ai/molis-work-service-agent-host";
import { handOut, OWNER, step, world, type Body, type Reply } from "./fixtures/dispatch-world.js";
import { boardReport, finishSteps } from "./fixtures/board-report.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { MAKER } from "./fixtures/work-taker.js";
import { workOfRounds } from "../horizontal/agent-host/dist/dispatch/parts.js";
import { pickedSince } from "../horizontal/agent-host/dist/rounds/going-on.js";
import { askInQueue } from "../horizontal/agent-host/dist/person-asks.js";
import { takenUpAnswer } from "../horizontal/agent-host/dist/adapters/prologue-questions.js";
import { conversationText } from "../horizontal/agent-host/dist/material-instructions.js";
import { shippedPagePack } from "./fixtures/page-text-packs.js";

/** What there is to tell of a round was looked at again and was nothing: what stood there before is taken back. */
async function looked(w: Awaited<ReturnType<typeof world>>, id: string, run: AgentRunRef): Promise<void> {
  w.told.set(id, { what: "asks" } as WorkExecutorNews);
  w.dispatches.began({ ref: run, frozen: (await w.adapter.read(run)).frozen });
  await until(() => !w.told.has(id));
}
const said = (body: Body) => JSON.stringify(body.messages), DONE = "Each figure has a source.";

test("a conversation of the plugin's own starts as the role that was said for its next round, then as the last one was, and is told what counts as done but for the person's own words", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [], part: [] }), by = await w.authority(), told: string[] = [];
  w.script.parent.push(...Array.from({ length: 5 }, () => (body: Body) => { told.push(said(body)); return "Done."; }));
  const of = await w.dispatches.open({ title: "Figures", role_id: "talker", done_when: DONE }, by), run = async (task: string, more: object = {}, authority = by) => {
    const ref = await w.dispatches.startOwn(of, { task, ...more }, authority);
    await w.ended(ref);
    return (await w.adapter.read(ref)).frozen;
  };
  assert.deepEqual(await w.dispatches.standing(of), { state: "idle", role_id: "talker" });
  assert.equal((await run("First.")).role_id, "talker", "as it was opened, though another role is the plugin's first");
  assert.equal((await run("Second.")).role_id, "talker");
  await w.dispatches.startsAs(of, "editor");
  assert.equal((await w.dispatches.standing(of)).role_id, "editor");
  assert.equal((await run("Third.")).role_id, "editor");
  assert.equal((await run("Fourth.")).role_id, "editor", "what was said is said by the round that started so from then on");
  assert.deepEqual(told.map(one => one.includes("What counts as done")), [true, true, true, true]);
  const mine = { input_id: "mine", text: "Fifth, my own.", written_by: "person" as const, occurred_at: "2026-12-24T00:00:00.000Z" };
  await run(mine.text, { original_input: mine }, { ...by, original_input: { ...mine, install_id: OWNER.install_id } });
  assert.ok(told[4]!.search(/Nothing is given under this name now/u) > told[4]!.lastIndexOf("What counts as done"), "the person's own words are another piece of work: it holds no more");
  // What the platform holds for this plugin alone: another's conversation, and one it handed to a role, are not its own.
  await assert.rejects(w.dispatches.own("nowhere"), { code: "agent.session_unknown" });
});

test("a stop ends the round it was pressed on and what that waits for, and not one that began since", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => "Done."], part: [] }), by = await w.authority(), control = { beforeEffect: async () => {}, assertCurrent: () => {} }, going = Promise.withResolvers<string>();
  t.after(() => going.resolve("Too late."));
  const of = await w.dispatches.open({ title: "Figures", role_id: "talker" }, by), first = await w.dispatches.startOwn(of, { task: "First." }, by);
  await w.ended(first);
  assert.equal(await w.dispatches.stopOwn(of, first.run_id, control), false, "it ended, and waits for nothing");
  w.script.parent.push(() => going.promise);
  const second = await w.dispatches.startOwn(of, { task: "Second." }, by);
  assert.deepEqual([await w.dispatches.stopOwn(of, first.run_id, control), (await w.adapter.read(second)).ended_at], [false, null]);
  assert.equal(await w.dispatches.stopOwn(of, second.run_id, control), true);
  assert.equal((await w.ended(second)).phase, "stopped");
});

test("a stop ends the reply alone: the helper it has in the background goes on, and what it finds is taken up here", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>(), writing = Promise.withResolvers<void>(), control = { beforeEffect: async () => {}, assertCurrent: () => {} };
  t.after(() => { held.resolve(); writing.resolve(); });
  const w = await world(t, { parent: [() => step, () => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES", idempotencyKey: "figures", background: true } } }), async () => { await writing.promise; return "Too late."; }, () => "The figures are right."],
    part: [async () => { await held.promise; return "Sources listed."; }] }), by = await w.authority();
  const of = await w.dispatches.open({ title: "Figures", role_id: "editor" }, by), ref = await w.dispatches.startOwn(of, { task: "WRITE_THE_REPORT" }, by), helper = async () => (await w.adapter.subagents!.list(ref))[0]?.state;
  await until(async () => w.seen.parent.length === 3 && w.seen.part.length === 1);
  assert.equal(await w.dispatches.stopOwn(of, ref.run_id, control), true);
  assert.equal((await w.ended(ref)).phase, "stopped");
  assert.equal(await helper(), "running");
  held.resolve();
  await until(async () => await helper() === "completed");
});

/** The round has handed the figures to a role and is at a model call that has not answered; the role asks, so the wait for it is over and is that round's to take up at its next call. */
async function takesUpQuestion(t: TestContext, next: Array<(body: Body) => Reply> = []) {
  const words = Promise.withResolvers<Awaited<Reply>>();
  t.after(() => words.resolve("Too late."));
  const w = await world(t, { parent: [() => step, () => handOut(), () => words.promise, ...next], part: [() => ({ name: "ask-user", input: { purpose: "information", why: "Which month?" } }), () => "March is right."] });
  const { ref: run } = await w.start("WRITE_THE_REPORT"), of = await w.dispatches.own(run.session_id), collaboration = w.adapter.collaboration!, control = { beforeEffect: async () => {}, assertCurrent: () => {} };
  const stands = async () => (await collaboration.read(OWNER.project_id, run.session_id))[0], givenUp = () => collaboration.boards!.handouts.session(run.session_id)?.rounds.at(-1)?.given_up;
  await until(async () => w.seen.parent.length === 3 && (await stands())?.continuation?.state === "claimed");
  /** Nothing of it was given up, and the round still has it to take up. */
  const asBefore = async () => assert.deepEqual([givenUp(), (await stands())?.continuation?.state, (await w.adapter.read(run)).ended_at], [undefined, "claimed", null]);
  /** It is stopped, and waits anew for what the part brings, not for its question: the person answers that, and the one round that ever follows is told what the part found. */
  const stoppedForGood = async () => {
    assert.equal((await w.ended(run)).phase, "stopped");
    await until(async () => { const now = await stands(); return now?.wait?.state === "waiting" && now.continuation?.state === "armed"; });
    const subtasks = w.subtasks(), [part] = await subtasks.list(run), [question] = (await subtasks.conversation!(run, part!.subagent_id)).questions!;
    await subtasks.command!(run, part!.subagent_id, { kind: "answer", child_run: part!.child_run!, request_id: "says", pending_id: question!.pending_id, pending_revision: question!.pending_revision!, text: "March" }, { actor_id: OWNER.actor_id, original_text: "March", execution: {} });
    await until(async () => (await w.rounds())[1]?.ended_at);
    assert.match(said(w.seen.parent[3]!), /March is right/u);
    assert.deepEqual([(await w.rounds()).length, w.answers.length, w.failures], [2, 1, []]);
  };
  return { w, run, of, words, control, stands, givenUp, asBefore, stoppedForGood };
}

for (const late of [false, true])
  test(`a stop pressed while the round has yet to take up what its part asks ends that round, and none begins by itself for the question${late ? ", also where that round is over before the stop is answered" : ""}`, { timeout: 60_000 }, async t => {
    const { w, run, of, control, stands, givenUp, stoppedForGood } = await takesUpQuestion(t), stop = w.adapter.control.bind(w.adapter);
    // The round has let go of it by then, and the step waits anew.
    if (late) w.adapter.control = async (...given) => { await stop(...given); await w.ended(run); await until(async () => (await stands())?.continuation?.state === "armed"); };
    assert.equal(await w.dispatches.stopOwn(of, run.run_id, control), true);
    assert.ok(givenUp());
    await stoppedForGood();
  });

for (const asks of ["the role", "the helper"] as const)
  test(`a round handed its work to a role and a helper, and is stopped while it has yet to take up what ${asks} asks: the other goes on, and the one round that follows is told what that brings`, { timeout: 60_000 }, async t => {
    const words = Promise.withResolvers<string>(), out = Promise.withResolvers<void>(), other = Promise.withResolvers<void>(), of_role = (body: Body) => said(body).includes("of March");
    t.after(() => { words.resolve("Too late."); out.resolve(); other.resolve(); });
    const w = await world(t, { parent: [() => step, () => handOut("personal:checker", "CHECK_THE_FIGURES of March."), () => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES of May.", idempotencyKey: "May", background: true } } }), () => { out.resolve(); return words.promise; }],
      part: Array.from({ length: 4 }, () => async (body: Body) => {
        if (of_role(body) === (asks === "the role")) { await out.promise; return { name: "ask-user", input: { purpose: "information", why: "Which year?" } }; }
        await other.promise;
        return "It is right.";
      }) });
    const { ref: run } = await w.start("WRITE_THE_REPORT"), stands = async () => (await w.adapter.collaboration!.read(OWNER.project_id, run.session_id))[0];
    await until(async () => w.seen.parent.length === 4 && w.seen.part.length === 2 && (await stands())?.continuation?.state === "claimed");
    assert.equal(await w.dispatches.stopOwn(await w.dispatches.own(run.session_id), run.run_id, { beforeEffect: async () => {}, assertCurrent: () => {} }), true);
    assert.equal((await w.ended(run)).phase, "stopped");
    await until(async () => (await stands())?.continuation?.state === "armed");
    assert.deepEqual([(await w.rounds()).length, w.answers], [1, []]);
    other.resolve();
    await until(async () => (await w.rounds())[1]?.ended_at);
    assert.match(said(w.seen.parent[4]!), /It is right/u);
    assert.deepEqual([(await w.rounds()).length, w.answers.length, w.failures], [2, 1, []]);
  });

test("the app is killed right after a stop was taken, before the round has let go of what its part asks: open again, none begins by itself for the question", { timeout: 60_000 }, async t => {
  const { w, run, of, control, stands } = await takesUpQuestion(t);
  assert.equal(await w.dispatches.stopOwn(of, run.run_id, control), true);
  w.killedNow();
  assert.ok(await w.kill());
  await until(async () => !["claimed", "eligible"].includes((await stands())?.continuation?.state ?? ""));
  assert.deepEqual([(await w.rounds()).map(round => round.ref.run_id), w.answers, w.failures], [[run.run_id], [], []]);
});

test("what another plugin does is stopped by its own stop while its round has yet to take up what a part there asks: it is told once, and none begins by itself for the question", { timeout: 60_000 }, async t => {
  const { w, run, of, control, stands } = await takesUpQuestion(t), asked: string[] = [];
  const takers = { control: async (_space: string, _taken: unknown, run_id: string) => { asked.push(run_id); assert.equal(await w.dispatches.stopOwn(of, run_id, control), true); } };
  assert.equal(await stopThere(w.adapter, { takers, actor_id: OWNER.actor_id }, { space: OWNER.project_id, session_id: run.session_id, taken: { plugin_id: OWNER.plugin_id, session_id: run.session_id } }, control, "all"), "round");
  assert.deepEqual([asked, (await w.adapter.read(run)).phase], [[run.run_id], "stopped"]);
  await until(async () => !["claimed", "eligible"].includes((await stands())?.continuation?.state ?? ""));
  // The next round is the person's: none was asked for before it.
  const { ref } = await w.start("WRITE_THE_REPORT");
  assert.deepEqual([(await w.rounds()).map(round => round.ref.run_id), w.answers, w.failures], [[run.run_id, ref.run_id], [], []]);
});

test("a stop that fails while the round has yet to take up what its part asks gives nothing up: the round keeps its step, is told the question and can be stopped later", { timeout: 60_000 }, async t => {
  const later = Promise.withResolvers<string>();
  t.after(() => later.resolve("Too late."));
  const { w, run, of, words, control, asBefore } = await takesUpQuestion(t, [body => ({ name: "board-read", input: { board: boardReport(said(body), "", "", "").input.board } }), body => boardReport(said(body), "figures", "blocked", "The month is missing."), () => later.promise]);
  const stop = w.adapter.control.bind(w.adapter);
  w.adapter.control = async () => { throw new Error("not written"); };
  await assert.rejects(w.dispatches.stopOwn(of, run.run_id, control), /not written/u);
  w.adapter.control = stop;
  await asBefore();
  words.resolve({ name: "read-file", input: { path: "none.txt" } });
  await until(() => w.seen.parent.length === 6);
  assert.match(said(w.seen.parent[3]!), /the wait on your step is over/u);
  assert.match(JSON.stringify(w.seen.parent[5]!.messages.at(-1)), /figures is blocked/u, "what it writes on its step is taken");
  assert.equal(await w.dispatches.stopOwn(of, run.run_id, control), true);
  assert.equal((await w.ended(run)).phase, "stopped");
  assert.deepEqual([(await w.rounds()).length, w.answers, w.failures], [1, [], []]);
});

test("the person cannot give up what the round at work is about to take up, nor can another round's stop: that is refused, and nothing says they gave anything up", { timeout: 60_000 }, async t => {
  const { w, stands, asBefore } = await takesUpQuestion(t), { wait_id } = (await stands())!.wait!;
  let stopped = 0;
  for (const stopping of [undefined, { run_id: "another", stop: async () => { stopped++; } }]) {
    await assert.rejects(w.adapter.collaboration!.control(OWNER.project_id, { kind: "cancel-wait", wait_id }, OWNER.actor_id, undefined, stopping), { code: "agent.collaboration_conflict", text_key: "workbench.prologue.error.wait-ended" });
    await asBefore();
  }
  assert.equal(stopped, 0);
});

test("whoever may start no round has one do no more, and can still stop it", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => ({ name: "ask-user", input: { purpose: "person", why: "Which month counts?" } })], part: [] }), by = await w.authority(), lacks = () => { throw new ActionError("actions.plugin_permission", "Taken back", { text_key: "common.error.forbidden" }); };
  const of = await w.dispatches.open({ title: "Figures", role_id: "talker" }, by), { run_id } = await w.dispatches.startOwn(of, { task: "Check." }, by), run = { session_id: of.id, run_id };
  const question = await until(async () => (await w.adapter.read(run)).awaiting_input[0]), call = { control: { beforeEffect: async () => {}, assertCurrent: () => {} }, authority: { ...by, assertBeforeStart: lacks }, words: {} };
  for (const control of [{ kind: "answer", pending_id: question.pending_id, pending_revision: question.pending_revision!, text: "March" }, { kind: "steer", text: "Only the table.", key: "k1" }, { kind: "resume" }] as const)
    await assert.rejects(w.dispatches.controlOwn(of, { run_id, ...control }, call), { code: "actions.plugin_permission" }, control.kind);
  assert.deepEqual([(await w.adapter.read(run)).phase, w.seen.parent.length], ["awaiting-input", 1], "nothing reached it");
  await assert.rejects(w.dispatches.controlOwn(of, { run_id: "another", kind: "resume" }, call), { code: "agent.run_unknown" });
  await w.dispatches.controlOwn(of, { run_id, kind: "stop" }, call);
  assert.equal((await w.ended(run)).phase, "stopped");
  await assert.rejects(w.dispatches.controlOwn(of, { run_id, kind: "stop" }, call), { text_key: "workbench.agent-host.error.round-ended" });
});

test("what whoever handed the work over tells itself holds for what goes on from it, and not for a round the person has go on there themselves", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => "Done.", () => "Done again."], part: [] }), by = await w.authority(), of = await w.dispatches.open({ title: "Figures", role_id: "talker" }, by);
  const first = await w.dispatches.startOwn(of, { task: "Check." }, { ...by, caller_tells: ["asks", "end"] });
  await w.ended(first);
  await until(async () => (await w.dispatches.newsForCaller(of.id))?.what === "done");
  // "Go on" on the plugin's page: from the last round, in the person's name.
  const { ref: next } = await w.host.start("prologue", { ...OWNER, session: { runtime_id: "prologue", session_id: of.id }, role_id: "talker", task: "Go on.", continued_from: first }, by);
  await w.ended(next);
  await until(async () => w.told.get(of.id)?.key === `round-done:${next.run_id}`);
  assert.equal(await w.dispatches.newsForCaller(of.id), null);
  assert.deepEqual(w.failures, []);
});

test("a question left open over a restart is taken up by the next round once it is answered, told and tied as before", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => ({ name: "ask-user", input: { purpose: "person", why: "Which month counts?" } })], part: [] }), by = await w.authority();
  const of = await w.dispatches.open({ title: "Figures", role_id: "talker", done_when: DONE }, by), first = await w.dispatches.startOwn(of, { task: "Check." }, { ...by, caller_tells: ["end"] });
  await until(async () => (await w.adapter.read(first)).awaiting_input[0]);
  await until(async () => w.told.get(of.id)?.what === "asks");
  assert.equal((await w.dispatches.newsForCaller(of.id)), null, "whoever handed it over left the question to the platform");
  await w.restart();
  const { awaiting_input: [question] } = await w.adapter.read(first);
  assert.deepEqual([question?.parked, (await w.dispatches.standing(of)).state], [true, "waiting-person"]);
  w.script.parent.push(body => { assert.match(said(body), /March/u); assert.match(said(body), /What counts as done/u); return "March is right."; });
  await w.adapter.control(first, { kind: "answer", pending_id: question!.pending_id, pending_revision: question!.pending_revision!, text: "March" });
  const next = await w.dispatches.takeUp(of, first.run_id, question!.pending_id, await w.authority());
  await w.ended(next);
  const { frozen } = await w.adapter.read(next);
  assert.deepEqual([frozen.role_id, frozen.caller_tells], ["talker", ["end"]]);
  await until(async () => !w.told.has(of.id));
  assert.equal((await w.dispatches.newsForCaller(of.id))?.what, "done", "how it ends is theirs to tell");
  assert.deepEqual(w.failures, []);
});

test("S-partition-wake-scope whose work a round is stays with the one that takes up the answer to its question, over a restart too; what the person asks for there is theirs, and the round's plugin reads none of it", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => ({ name: "ask-user", input: { purpose: "person", why: "Which month counts?" } })], part: [] }), by = await w.authority();
  const of = await w.dispatches.open({ title: "Figures", role_id: "talker" }, by), first = await w.dispatches.startOwn(of, { task: "Check." }, { ...by, pieces_of_work: FOR });
  await until(async () => (await w.adapter.read(first)).awaiting_input[0]);
  await w.restart();
  const { awaiting_input: [question] } = await w.adapter.read(first);
  await w.adapter.control(first, { kind: "answer", pending_id: question!.pending_id, pending_revision: question!.pending_revision!, text: "March" });
  const next = await w.dispatches.takeUp(of, first.run_id, question!.pending_id, await w.authority());
  await w.ended(next);
  const mine = { input_id: "mine", text: "Now the title.", written_by: "person" as const, occurred_at: "2026-12-24T00:00:00.000Z" };
  const own = await w.dispatches.startOwn(of, { task: mine.text, original_input: mine }, { ...by, original_input: { ...mine, install_id: OWNER.install_id } });
  await w.ended(own);
  assert.deepEqual(w.adapter.collaboration!.boards!.handouts.session(of.id)!.rounds.map(round => [round.run_id, round.pieces_of_work]), [[first.run_id, FOR], [next.run_id, FOR], [own.run_id, undefined]]);
  for (const run of [first, next]) assert.doesNotMatch(JSON.stringify(await w.adapter.read(run)), /run-7/u);
  assert.doesNotMatch(JSON.stringify(await w.adapter.readSession({ runtime_id: "prologue", session_id: of.id })), /run-7/u);
});

/** A round at work for `run-7` hands a part to a role. What the part's rounds are for, by the order they came in. */
const FOR = [{ plugin_uuid: "flows", work: "run-7" }];
async function handedPart(t: TestContext, part: Array<(body: Body) => Reply>) {
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out."], part });
  w.holds({ pieces_of_work: FOR });
  const { ref: from } = await w.start("WRITE_THE_REPORT");
  w.holds({});
  await w.ended(from);
  const id = (await w.parts())[0]!.part_id, shown = async () => (await w.subtasks().list(from)).find(one => one.subagent_id === id)!;
  const command = async (input: object, original_text?: string) => w.subtasks().command!(from, id, { child_run: (await shown()).child_run!, ...input } as never, { actor_id: OWNER.actor_id, ...(original_text ? { original_text } : {}), execution: {} });
  return { w, id, shown, from, inTheirWords: (text: string) => command({ kind: "continue", request_id: "go-on", text }, text), command,
    works: () => w.adapter.collaboration!.boards!.handouts.session(id)!.rounds.map(round => round.pieces_of_work), over: (count: number) => until(async () => { const all = await w.rounds(id); return all.length === count && all.at(-1)!.ended_at; }) };
}
/** Has a helper look for `what`, and goes on once that is back. */
const byItself = (what: string) => async (body: Body) => !body.tools!.some(tool => tool.name === "delegate-work") ? "Sources listed." : said(body).includes("Sources listed.") ? "It is right."
  : said(body).includes(`CHECK_THE_FIGURES of ${what}`) ? "The helper is looking." : { name: "delegate-work", input: { subagent: { instruction: `CHECK_THE_FIGURES of ${what}`, idempotencyKey: what, background: true } } };

test("S-partition-wake-scope a part goes on by itself for the work it was handed out for", { timeout: 60_000 }, async t => {
  const { over, works, w } = await handedPart(t, Array.from({ length: 5 }, () => byItself("March")));
  await over(2);
  assert.deepEqual([works(), w.failures], [[FOR, FOR], []]);
});

test("S-partition-wake-scope once the person goes on with a part in their own words it is theirs, also as it goes on by itself, or takes up their answer after a restart", { timeout: 90_000 }, async t => {
  const alone = await handedPart(t, [() => "First done.", ...Array.from({ length: 5 }, () => byItself("April"))]);
  await until(async () => (await alone.shown()).state === "completed");
  await alone.inTheirWords("Just April.");
  await alone.over(3);
  assert.deepEqual([alone.works(), alone.w.failures], [[FOR, undefined, undefined], []]);
  const asked = await handedPart(t, [() => "First done.", () => ({ name: "ask-user", input: { purpose: "person", why: "Which month counts?" } }), () => "March it is."]), { w, id } = asked;
  await until(async () => (await asked.shown()).state === "completed");
  await asked.inTheirWords("Just one month.");
  await until(async () => (await w.rounds(id))[1]?.awaiting_input.length);
  await w.restart();
  await w.parts();
  await asked.shown();
  const { questions: [question] } = await w.subtasks().conversation!(asked.from, id);
  await asked.command({ kind: "answer", request_id: "answer", pending_id: question!.pending_id, pending_revision: question!.pending_revision!, text: "March" });
  await asked.over(3);
  assert.deepEqual([asked.works(), w.failures], [[FOR, undefined, undefined], []]);
});

test("S-partition-wake-scope what goes on once a workflow's part and one the person had called back are both there is still done for the workflow's work", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>(), broken = Promise.withResolvers<void>(), failed = Promise.withResolvers<void>(), of = (month: string) => handOut(undefined, `CHECK_THE_FIGURES of ${month}.`);
  let march = "", deeper = false;
  t.after(() => { held.resolve(); broken.resolve(); failed.resolve(); });
  // March fails while the person's round is on, which takes the step up and calls it back beside May.
  const w = await world(t, { parent: [() => step, () => of("March"), () => of("May"), () => "Handed out.", async () => { broken.resolve(); await failed.promise; return { name: "board-open", input: { node: "figures" } }; },
    () => { deeper = true; return { name: "follow-up-delegated-work", input: { work_id: march, text: "DEEPER please" } }; }, () => "Called back.", ...Array.from({ length: 8 }, () => (body: Body) => finishSteps(body.messages as never) as Reply ?? "Ready.")],
  part: Array.from({ length: 6 }, () => async (body: Body) => { if (!deeper && said(body).includes("of March")) { await broken.promise; throw new Error("model gone"); } await held.promise; return "It is right."; }) });
  w.holds({ pieces_of_work: FOR });
  const { ref: first } = await w.start("WRITE_THE_REPORT");
  w.holds({});
  await w.ended(first);
  march = (await w.parts())[0]!.part_id;
  const { ref: theirs } = await w.start("WRITE_THE_REPORT and look deeper into March.");
  await until(async () => (await w.rounds(march))[0]?.ended_at);
  failed.resolve();
  await w.ended(theirs);
  const wait = await until(async () => { const wait = (await w.adapter.collaboration!.read(OWNER.project_id, w.session.session_id))[0]?.wait; return wait?.for_rounds.length === 2 ? wait : undefined; });
  assert.equal(wait.run_id, theirs.run_id, "of the rounds it is for, the latest is the person's");
  held.resolve();
  await until(async () => (await w.rounds())[2]?.ended_at);
  assert.deepEqual([w.adapter.collaboration!.boards!.handouts.session(w.session.session_id)!.rounds.slice(0, 3).map(round => round.pieces_of_work), w.failures], [[FOR, undefined, FOR], []]);
});

test("S-partition-wake-scope a helper works for what its round is for, until the person goes on with it in their own words", { timeout: 60_000 }, async t => {
  const calls: unknown[] = [], text = "CHECK_THE_FIGURES of March only.";
  const w = await world(t, { parent: [() => step, () => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES", idempotencyKey: "figures", background: true } } })], part: [() => "Sources listed.", () => "March listed."] });
  const actions: Awaited<ReturnType<typeof w.authority>>["actions"] = async (_runtime, round) => { if (round?.session && round.session.session_id !== w.session.session_id) calls.push(round.pieces_of_work); return { discover: async () => [], invoke: async () => { throw new Error("nothing here"); } }; };
  w.holds({ pieces_of_work: FOR, actions });
  const { ref: from } = await w.start("WRITE_THE_REPORT");
  w.holds({ actions });
  await w.ended(from);
  const helper = await until(async () => (await w.subtasks().list(from)).find(one => one.state === "completed"));
  assert.deepEqual([calls.length > 0, calls.splice(0).filter(one => JSON.stringify(one) !== JSON.stringify(FOR))], [true, []]);
  const ask = await page(w, undefined, { original_input: { input_id: "mine", text, written_by: "person", occurred_at: "2026-12-24T00:00:00.000Z", install_id: OWNER.install_id } });
  await ask(agentHostCapabilities.commandSubagent, [w.session, from, helper.subagent_id, { kind: "continue", child_run: helper.child_run!, request_id: "mine", text }]);
  assert.deepEqual([calls.length > 0, calls.filter(one => JSON.stringify(one) !== "[]")], [true, []]);
});

test("S-partition-wake-scope a helper that failed and the person has do it again is theirs", { timeout: 60_000 }, async t => {
  const calls: unknown[] = [];
  let again = false;
  const w = await world(t, { parent: [() => step, () => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES", idempotencyKey: "figures", background: true } } })], part: Array.from({ length: 8 }, () => () => { if (!again) throw new Error("model gone"); return "Sources listed."; }) });
  const actions: Awaited<ReturnType<typeof w.authority>>["actions"] = async (_runtime, round) => { if (round?.session && round.session.session_id !== w.session.session_id) calls.push(round.pieces_of_work); return { discover: async () => [], invoke: async () => { throw new Error("nothing here"); } }; };
  w.holds({ pieces_of_work: FOR, actions });
  const { ref: from } = await w.start("WRITE_THE_REPORT");
  w.holds({ actions });
  await w.ended(from);
  const helper = await until(async () => (await w.subtasks().list(from)).find(one => one.state === "failed"));
  assert.deepEqual([calls.length > 0, calls.splice(0).filter(one => JSON.stringify(one) !== JSON.stringify(FOR))], [true, []]);
  again = true;
  const ask = await page(w), { state } = await ask(agentHostCapabilities.commandSubagent, [w.session, from, helper.subagent_id, { kind: "retry", child_run: helper.child_run!, source: "user-requested", request_id: "again" }]) as { state: string };
  assert.equal(state, "applied");
  await until(async () => (await w.subtasks().list(from)).find(one => one.state === "completed"));
  assert.deepEqual([calls.length > 0, calls.filter(one => JSON.stringify(one) !== "[]")], [true, []]);
});

for (const [whose, one, two] of [["the person's own round had", undefined, FOR], ["a workflow's round had", FOR, undefined]] as const) test(`S-partition-wake-scope a helper that ${whose} work, called back by a round of another's, works for what that one is for`, { timeout: 60_000 }, async t => {
  const calls: unknown[] = [];
  let id = "";
  const w = await world(t, { parent: [() => step, () => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES", idempotencyKey: "figures", background: true } } }), () => "Looking.",
    ...Array.from({ length: 8 }, () => (body: Body) => !said(body).includes("SECOND_ASK") ? "Seen." : said(body).includes("DEEPER") ? "Called back." : { name: "follow-up-delegated-work", input: { work_id: id, text: "DEEPER please" } })], part: Array.from({ length: 4 }, () => () => "Sources listed.") });
  const actions: Awaited<ReturnType<typeof w.authority>>["actions"] = async (_runtime, round) => { if (round?.session && round.session.session_id !== w.session.session_id) calls.push(round.pieces_of_work); return { discover: async () => [], invoke: async () => { throw new Error("nothing here"); } }; };
  const start = async (task: string, pieces_of_work?: typeof FOR) => { w.holds({ actions, ...(pieces_of_work ? { pieces_of_work } : {}) }); const { ref } = await w.start(task); w.holds({ actions }); return ref; };
  const from = await start("WRITE_THE_REPORT", one);
  id = (await until(async () => (await w.subtasks().list(from)).find(helper => helper.state === "completed"))).subagent_id;
  await w.ended(from);
  assert.deepEqual([calls.length > 0, calls.splice(0).filter(call => JSON.stringify(call) !== JSON.stringify(one ?? []))], [true, []], "at first");
  await w.ended(await start("WRITE_THE_REPORT SECOND_ASK", two));
  await until(async () => calls.length);
  assert.deepEqual(calls.filter(call => JSON.stringify(call) !== JSON.stringify(two ?? [])), [], "called back");
});

test("of a conversation the platform answers for, a question, a wait held for the person and an end are told once each: by whoever handed the work over what they said they would, else by the platform", { timeout: 60_000 }, async t => {
  const ask = { name: "ask-user", input: { purpose: "person", why: "Which month counts?" } }, w = await world(t, { parent: [], part: [] }), by = await w.authority();
  const cases = [["a round the person began there", undefined, ["asks", "done"], null], ["work whose caller tells all", ["asks", "end"], [], "done"], ["work whose caller tells how it ends", ["end"], ["asks"], "done"], ["work whose caller tells nothing", [], ["asks", "done"], null]] as const;
  for (const [what, caller_tells, here, left] of cases) {
    w.script.parent.push(() => ask, () => "Done.");
    const of = await w.dispatches.open({ title: what, role_id: "talker" }, by), before = w.toldEver.length;
    const run = await w.dispatches.startOwn(of, { task: "Check." }, { ...by, ...(caller_tells ? { caller_tells } : {}) }), question = await until(async () => (await w.adapter.read(run)).awaiting_input[0]);
    if ((here as readonly string[]).includes("asks")) await until(async () => w.told.get(of.id)?.what === "asks");
    assert.equal((await w.dispatches.newsForCaller(of.id))?.what, caller_tells?.includes("asks" as never) ? "asks" : undefined, what);
    await w.adapter.control(run, { kind: "answer", pending_id: question!.pending_id, pending_revision: question!.pending_revision!, text: "March" });
    await w.ended(run);
    if ((here as readonly string[]).includes("done")) await until(async () => w.told.get(of.id)?.what === "done");
    else await until(async () => !w.told.has(of.id));
    assert.equal((await w.dispatches.newsForCaller(of.id))?.what ?? null, left, what);
    assert.deepEqual([...new Set(w.toldEver.slice(before).map(([, news]) => news))], here, what);
  }
  // Put away or deleted, a conversation still asking asks no more, though nothing is left to read of it.
  w.told.set("gone", { what: "asks" } as WorkExecutorNews);
  w.dispatches.over("gone");
  await until(() => !w.told.has("gone"));
  // One call of the plugin's owns its round: what comes of it is that call's answer.
  w.script.parent.push(() => "Done.");
  const once = await w.dispatches.open({ title: "One call", role_id: "talker" }, by), before = w.toldEver.length;
  const call = await w.dispatches.startOwn(once, { task: "Check." }, { ...by, one_call: true });
  await w.ended(call);
  assert.deepEqual([w.toldEver.slice(before), w.failures], [[], []]);
});

test("the end of a round is taken back after it was told, however long that took and whatever becomes of it, and the round that takes it back runs", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [], part: [] }), by = await w.authority(), order: string[] = [], held = Promise.withResolvers<void>();
  // Whatever is read of a conversation to tell of it takes its time here, as the name a sleeping plugin has given it does.
  const of = await w.dispatches.open({ title: "Talk", role_id: "talker" }, by), read = w.adapter.readSession.bind(w.adapter);
  w.passing.by = () => { order.push(`passed after ${w.toldEver.length}`); throw new Error("database is locked"); };
  await w.ended(await w.dispatches.startOwn(of, { task: "Check." }, by));
  await until(() => w.told.get(of.id)?.what === "done");
  assert.deepEqual([order, w.failures.length], [["passed after 0"], 1], "what could not be written is a failure on record, and the round ran");

  const reached = Promise.withResolvers<void>();
  let slow = true;
  w.adapter.readSession = async session => { const view = await read(session); if (slow) { slow = false; reached.resolve(); await held.promise; } return view; };
  w.dispatches.held(of.id);
  await reached.promise;
  const second = await w.dispatches.startOwn(of, { task: "Again." }, by);
  await w.ended(second);
  assert.equal(order.length, 1, "nothing is taken back while the round before is still being told of");
  held.resolve();
  await until(() => order.length === 2);
  await until(() => w.told.get(of.id)?.key === `round-done:${second.run_id}`);
});

for (const [who, caller_tells, told] of [["the person began there", undefined, "here"], ["was handed over by one that tells what it asks", ["asks", "end"], "caller"], ["was handed over by one that tells only how it ends", ["end"], "here"]] as const) test(`a wait that goes on only by the person's word, of a round that ${who}, is told once by the right one`, { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => ({ name: "board-open", input: { id: "wait", title: "Wait", onFailure: "block-for-human" } }), () => ({ name: "delegate-work", input: { subagent: { instruction: "Find the sources.", idempotencyKey: "sources", background: true } } }), ...Array.from({ length: 6 }, () => () => "Waiting for the sources.")], part: [] });
  const by = await w.authority(), of = await w.dispatches.open({ title: "Figures", role_id: "editor" }, by), collaboration = w.adapter.collaboration!, read = collaboration.read.bind(collaboration);
  let held = false;
  // How the runtime says that a wait goes on by nobody but the person: it was refused for good.
  t.mock.method(collaboration, "read", async (...given: Parameters<typeof read>) => (await read(...given)).map(view => !held ? view : { ...view, wait: { wait_id: "w1", session_id: of.id, run_id: run.run_id, by: "agent", state: "settled" }, waits: undefined, continuation: { state: "eligible", auto: true, reason: { code: "agent.auto_round_cap" } } } as never));
  const run = await w.dispatches.startOwn(of, { task: "Check." }, { ...by, ...(caller_tells ? { caller_tells } : {}) });
  await w.ended(run);
  held = true;
  if (told === "here") w.dispatches.held(of.id); else await looked(w, of.id, run);
  await until(async () => (await w.dispatches.standing(of)).state === "waiting-person");
  assert.equal((await w.dispatches.newsForCaller(of.id))?.what, told === "caller" ? "held" : undefined);
  if (told === "here") await until(async () => w.told.get(of.id)?.what === "held");
  else assert.ok(!w.toldEver.some(([, what]) => what === "held"));
});

test("a role the plugin has no longer is refused for the next round, and never swapped for another that might do more", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => "Done."], part: [] }), by = await w.authority(), of = await w.dispatches.open({ title: "Figures", role_id: "talker" }, by);
  await w.ended(await w.dispatches.startOwn(of, { task: "First." }, by));
  const without = { ...by, manifest: { ...by.manifest, roles: by.manifest.roles.filter(({ role_id }) => role_id !== "talker") } }, gone = { text_key: "workbench.agent-host.error.role-unavailable" };
  await assert.rejects(w.dispatches.startOwn(of, { task: "Second." }, without), gone);
  await assert.rejects(w.host.start("prologue", { ...OWNER, session: { runtime_id: "prologue", session_id: of.id }, task: "Second." }, without), gone, "nor where the plugin starts it itself");
  assert.equal((await w.rounds(of.id)).length, 1);
  await w.dispatches.startsAs(of, "editor");
  assert.equal((await w.adapter.read(await w.dispatches.startOwn(of, { task: "Second." }, without))).frozen.role_id, "editor", "until another is chosen");
});

/** What a page of the plugin's asks the platform for goes through the registered actions, as that plugin. `may`: whether the person lets it start rounds. */
async function page(w: Awaited<ReturnType<typeof world>>, may = () => true, more: Partial<Awaited<ReturnType<typeof w.authority>>> = {}) {
  const handlers = new Map<string, (project: unknown, input: unknown, invocation: unknown) => Promise<unknown>>(), given = await w.authority();
  registerAgentHostCapabilities({ register: (definition, handler) => { handlers.set(definition.capability_id, handler as never); return () => {}; } }, { agentHost: () => w.host, projectId: () => OWNER.project_id,
    authority: async () => ({ ...given, startedBy: "person", ...more, assertMayStart: () => { if (!may()) throw new ActionError("actions.plugin_permission", "Taken back", { text_key: "common.error.forbidden" }); } }) } as never);
  return (action: { capability_id: string }, input: unknown) => handlers.get(action.capability_id)!({}, input, { plugin: { ...OWNER, assertActive() {} }, consumer: "plugin", beforeEffect: async () => {}, assertAuthorityCurrent() {} });
}

/** A conversation as such a page shows it (`createAgentConversationSource`). */
function pageOf(ask: Awaited<ReturnType<typeof page>>, session: string, details?: (round: AgentRunView) => []) {
  const drafts = new Map<string, string>(), signal = new AbortController().signal;
  const source = createAgentConversationSource({ labels: {} as never, text: key => key, host: { onRefresh: () => () => {}, runs: { follow: () => () => {} }, invokeAction: ({ capability_id }, input) => ask({ capability_id }, input) as never },
    ...(details ? { details: (_session: string, round: AgentRunView) => details(round) } : {}),
    drafts: { read: async (key: string) => drafts.get(key) ?? null, write: async () => {}, compareAndSwap: async (key: string, _expected: string | null, value: string | null) => { if (value === null) drafts.delete(key); else drafts.set(key, value); return true; } } as never });
  return { source, view: async () => { const read = await source.read(session, signal); assert.ok(read.state === "available"); return read.view; } };
}

for (const [how, role, folder] of [["as the round that asked was started", "editor", true], ["as the role chosen since, with no folder where that role works in none", "bystander", false]] as const) test(`an answer kept over a restart is taken up by the platform, ${how}`, { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => ({ name: "ask-user", input: { purpose: "person", why: "Which month counts?" } })], part: [] }), by = await w.authority(), directory = { canonical_path: w.home, realpath_verified: true as const };
  const manifest = { ...by.manifest, roles: [...by.manifest.roles, { role_id: "bystander", name: "Bystander", prompts: ["editor"], host_tools: ["ask-user"] }] };
  w.holds({ manifest });
  const of = await w.dispatches.open({ title: "Figures", role_id: "editor" }, by), session = { runtime_id: "prologue", session_id: of.id };
  const { ref: first } = await w.host.start("prologue", { ...OWNER, session, role_id: "editor", task: "Check.", budget: { max_turns: 7 }, auto_skills: false, directory, action_gateway: true }, { ...by, caller_tells: ["end"] });
  await until(async () => (await w.adapter.read(first)).awaiting_input[0]);
  await w.restart();
  const { awaiting_input: [question] } = await w.adapter.read(first), ask = await page(w), pending_id = question!.pending_id;
  await assert.rejects(ask(agentHostCapabilities.controlRun, [session, first, { kind: "take-up", pending_id }]), { code: "agent.handout_changed" }, "nothing was answered yet");
  await ask(agentHostCapabilities.controlRun, [session, first, { kind: "answer", pending_id, pending_revision: question!.pending_revision!, text: "March" }]);
  assert.deepEqual((await w.adapter.readSession(session)).queued_inputs!.map(({ key, text, source }) => [key, text, source]), [[`answer.${pending_id}`, "March", "person"]], "while it waits it reads as it was given");
  if (role !== "editor") await w.dispatches.startsAs(of, role);
  const lacks = await page(w, () => false);
  await assert.rejects(lacks(agentHostCapabilities.controlRun, [session, first, { kind: "take-up", pending_id }]), { code: "actions.plugin_permission" });
  // The role of the person's they picked since goes with it, whole: what to do with it is the start's, as for any.
  const picked = { character: { kind: "personal" as const, character_id: "c" }, character_skill_ids: ["s"] }, start = w.host.start.bind(w.host), asked: object[] = [];
  const { handouts } = w.adapter.collaboration!.boards!, since = { character: null, character_skill_ids: [] };
  await handouts.pick(of.id, picked);
  t.mock.method(w.host, "start", async (runtime: string, { character, character_skill_ids, ...request }: Parameters<typeof start>[1], by: Parameters<typeof start>[2]) => { asked.push({ character, character_skill_ids }); await handouts.pick(of.id, since); return start(runtime, request, by); });
  await ask(agentHostCapabilities.controlRun, [session, first, { kind: "take-up", pending_id }]);
  assert.deepEqual(asked, [picked]);
  const { frozen, ref: { run_id: taken } } = (await w.rounds(of.id)).at(-1)!;
  assert.deepEqual((await pickedSince(w.adapter, of.id, taken)).chosen, since, "what they picked as it began is for the one after it");
  assert.equal(frozen.continued_from?.run_id, first.run_id, "whose round it is goes by the one that asked");
  assert.deepEqual([(await w.rounds(of.id)).length, frozen.role_id, frozen.directory?.canonical_path, frozen.budget, frozen.auto_skills, frozen.action_gateway, frozen.caller_tells], [2, role, folder ? w.home : undefined, { max_turns: 7 }, false, true, ["end"]]);
});

test("a round that goes on from two is for a piece of work one of them was for, also where the other was only set off by it", () => {
  const led = { ...FOR[0]!, led: true as const }, rounds = [{ run_id: "led", pieces_of_work: [led] }, { run_id: "own", pieces_of_work: FOR }], handouts = { session: () => ({ rounds }) } as never;
  assert.deepEqual([["led", "own"], ["own", "led"], ["led"]].map(runs => workOfRounds(handouts, "one", runs)), [FOR, FOR, [led]]);
});

test("the person has a conversation go on from one wait while the platform goes on from another: they hear at once that it is busy, and can press again", { timeout: 60_000 }, async t => {
  const [one, two] = [Promise.withResolvers<string>(), Promise.withResolvers<string>()], w = await world(t, { parent: [() => one.promise, () => two.promise], part: [] }), by = await w.authority();
  const open = (title: string) => w.dispatches.open({ title, role_id: "editor" }, by), [of, first, second] = [await open("Figures"), await open("Labels"), await open("Tables")], collaboration = w.adapter.collaboration!, waits: string[] = [];
  const working = await w.dispatches.startOwn(first, { task: "Change them." }, by);
  await w.dispatches.startOwn(second, { task: "Change those." }, by);
  for (const { id } of [first, second]) waits.push((await w.adapter.projectBoard!.queue(OWNER.project_id, { session: { runtime_id: "prologue", session_id: of.id }, directory: w.home, task: "Change them too.", after: id }, OWNER.actor_id)).wait_id!);
  const asked = Promise.withResolvers<void>(), begins = Promise.withResolvers<void>(), started: string[] = [];
  t.after(collaboration.serveStarts!(async () => { asked.resolve(); await begins.promise; return { later: { code: "not-yet" } }; }));
  t.after(() => { begins.resolve(); two.resolve("Done."); });
  const press = (wait_id: string) => collaboration.control(OWNER.project_id, { kind: "continue-now", wait_id }, OWNER.actor_id, async () => { started.push(wait_id); return undefined; });
  one.resolve("Done.");
  await w.ended(working); await asked.promise;
  await press(waits[0]!);
  assert.deepEqual(started, [], "that very one is being gone on from");
  await assert.rejects(press(waits[1]!), { code: "agent.session_busy" });
  begins.resolve();
  await until(async () => { try { await press(waits[1]!); return true; } catch { return false; } });
  assert.deepEqual(started, [waits[1]]);
});

test("an answer kept over a restart is taken up while the platform has another round begin there, and does not wait for it", { timeout: 60_000 }, async t => {
  const beside = Promise.withResolvers<string>();
  const w = await world(t, { parent: [() => ({ name: "ask-user", input: { purpose: "person", why: "Which month counts?" } }), () => beside.promise, () => "March it is.", () => "Done."], part: [] }), by = await w.authority();
  const [of, other] = [await w.dispatches.open({ title: "Figures", role_id: "editor" }, by), await w.dispatches.open({ title: "Labels", role_id: "editor" }, by)], session = { runtime_id: "prologue", session_id: of.id };
  const first = await w.dispatches.startOwn(of, { task: "Check." }, by);
  await until(async () => (await w.adapter.read(first)).awaiting_input[0]);
  await w.restart();
  const { awaiting_input: [question] } = await w.adapter.read(first), ask = await page(w), pending_id = question!.pending_id;
  // Behind the other conversation the person has queued one more: the platform is asked for it, and the plugin has not begun it yet.
  const working = await w.dispatches.startOwn(other, { task: "Change them." }, await w.authority()), asked = Promise.withResolvers<void>(), begins = Promise.withResolvers<void>();
  await w.adapter.projectBoard!.queue(OWNER.project_id, { session, directory: w.home, task: "Change them too.", after: other.id }, OWNER.actor_id);
  t.after(w.adapter.collaboration!.serveStarts!(async () => { asked.resolve(); await begins.promise; return { later: { code: "not-yet" } }; }));
  t.after(() => begins.resolve());
  beside.resolve("Done.");
  await w.ended(working);
  await ask(agentHostCapabilities.controlRun, [session, first, { kind: "answer", pending_id, pending_revision: question!.pending_revision!, text: "March" }]);
  await asked.promise;
  const late = setTimeout(() => begins.resolve(), 10_000); let held = true; void begins.promise.then(() => { held = false; });
  await ask(agentHostCapabilities.controlRun, [session, first, { kind: "take-up", pending_id }]);
  clearTimeout(late);
  assert.ok(held, "it was taken up first");
  assert.equal((await w.rounds(of.id)).at(-1)!.frozen.continued_from?.run_id, first.run_id);
});

for (const [who, role, purpose] of [["a role", undefined, "information"], ["another plugin", MAKER, "person"]] as const) test(`S-agent-handover what ${who} asks for a part, and nobody above answers, waits in the conversation the person knows, and is answered there and only by them`, { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => step, () => handOut(role), () => "Handed out.", ...(purpose === "information" ? [() => "I do not know that either."] : []), ...Array.from({ length: 5 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready.")],
    part: [() => ({ name: "ask-user", input: { purpose, why: "Which month counts?" } }), body => { assert.match(said(body), /March, the 3rd/u); return "March it is."; }] }, { taker: true });
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));
  await w.start("WRITE_THE_REPORT");
  if (role) { const { review_id, reference } = await until(() => w.queue.list(OWNER.project_id, "pending")[0]); await w.queue.respond({ review_id, version: reference.version, decision: "approve", actor_id: OWNER.actor_id }); }
  const { part_id } = await until(async () => (await w.parts())[0]);
  await until(async () => w.told.get(part_id)?.what === "asks" && (await w.rounds()).at(-1)!.ended_at);
  const ask = await page(w), session = w.session.session_id, asked: Array<{ pending_id: string; pending_revision?: number; prompt: string }> = [];
  const listed = async () => ((await ask(agentHostCapabilities.listSessions, ["prologue"])) as { sessions: AgentSessionListed[] }).sessions.find(one => one.session_id === session)!.state;
  const { source, view } = pageOf(ask, session, round => { asked.splice(0, asked.length, ...round.awaiting_input); return []; });
  const { status, running } = await view();
  assert.deepEqual([asked.map(one => one.prompt), status, running, await listed()], [["Which month counts?"], { state: "answer", label: runStateText("awaiting-input") }, false, "waiting-person"]);
  const [question] = asked, answer = { id: "answer", label: "answer", ref: JSON.stringify({ pending_id: question!.pending_id, pending_revision: question!.pending_revision, text: "March, the 3rd" }) }, { signal } = new AbortController();
  // Another plugin's AI takes it as the person's, so a call nobody pressed brings it none.
  if (role) {
    const nobody = await page(w, undefined, { startedBy: "job" }), job = pageOf((...call) => nobody(...call).catch(error => { throw Object.assign(error as Error, { status: 409 }); }), session, () => []);
    assert.equal((await job.source.act(await job.view(), answer, "a0", signal)).state, "not-applied");
    assert.equal((await w.rounds(part_id)).at(-1)!.phase, "awaiting-input");
  }
  assert.deepEqual(await source.act(await view(), answer, "a1", signal), { state: "applied" });
  assert.deepEqual(await source.check(session, "a1", signal), { state: "applied" }, "an answer that was lost on the way is found");
  await until(async () => (await w.rounds()).at(-1)!.ended_at && (await w.rounds(part_id)).at(-1)!.phase === "completed" && (await view()).status.state === "round-ended");
  assert.deepEqual([asked, w.failures, await listed()], [[], [], "ended"]);
});

test("a conversation one of whose parts asks for the person's approval is listed as waiting for them, and as waiting once that is over", { timeout: 60_000 }, async t => {
  const going = Promise.withResolvers<string>(), life = new AbortController();
  t.after(() => { life.abort(); going.resolve("Too late."); });
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out."], part: [() => going.promise] }), { ref } = await w.start("WRITE_THE_REPORT");
  await w.ended(ref);
  const run = (await until(async () => (await w.rounds((await w.parts())[0]!.part_id))[0])).ref, ask = await page(w);
  const listed = async () => ((await ask(agentHostCapabilities.listSessions, ["prologue"])) as { sessions: AgentSessionListed[] }).sessions.find(one => one.session_id === ref.session_id)!.state;
  assert.equal(await listed(), "waiting");
  const answered = askInQueue(w.queue, { owner: OWNER, by: { run }, signal: life.signal, assertCurrent() {} }, { about: "write", target: "The table", document: { kind: "tool-operation", tool: "write", title: "Write the table", fields: [] } as never });
  await until(() => w.queue.list(OWNER.project_id, "pending").length);
  assert.equal(await listed(), "waiting-person");
  life.abort();
  await answered;
  assert.equal(await listed(), "waiting");
});

test("an answer to several questions stands as one line for each that was answered, and one that says nothing is no message", () => {
  const taken = (answer: object) => takenUpAnswer({ key: "answer.q", steerId: "answer.q", text: `This answers the question.\nAs data:\n${JSON.stringify({ why: "Which?", answer })}` });
  const picked = (...values: Array<string | undefined>) => ({ kind: "questionnaire", picked: values.map((value, at) => ({ id: `q${at}`, ...(value === undefined ? {} : { value }) })) });
  assert.equal(taken(picked(undefined, "March", undefined, " as  written ")), "March\n as  written ", "what was left out leaves no line");
  assert.deepEqual([taken(picked(undefined, undefined)), taken({ kind: "text", value: "\n" }), taken({ kind: "text", value: "" })], [null, null, null]);
  assert.equal(takenUpAnswer({ key: "send.q", steerId: "answer.q", text: "{}" }), undefined);
});

test("a conversation told to a model going on with it says each of the person's words once, and nothing where a round goes on by itself", async () => {
  const words = { ref: { session_id: "s", input_id: "i", run_id: "r1" }, text: "Check March.", written_by: "person", occurred_at: "2026-12-24T00:00:00.000Z" };
  const rounds = [{ ref: { session_id: "s", run_id: "r1" }, frozen: {}, original_input: words, activity: [], turns: [{ kind: "user", text: "Assembled: check March.", sequence: 0 }, { kind: "assistant", text: "Waiting.", sequence: 1 }] },
    { ref: { session_id: "s", run_id: "r2" }, frozen: { continued_from: { session_id: "s", run_id: "r1" } }, original_input: words, activity: [], turns: [{ kind: "user", text: "{\"source\":\"wait\"}", sequence: 0 }, { kind: "assistant", text: "March is right.", sequence: 1 }] }];
  const text = await conversationText({ readSession: async () => ({ runs: rounds.map(({ ref }) => ref) }), read: async ({ run_id }: AgentRunRef) => rounds.find(({ ref }) => ref.run_id === run_id) } as never, { runtime_id: "prologue", session_id: "s" });
  assert.deepEqual(text.split("\n").filter(Boolean).map(line => (JSON.parse(line) as { text: string }).text), ["Check March.", "Waiting.", "March is right."]);
});

test("an answer that the next round took up stands on the plugin's page as the person gave it, and the runtime's words for it nowhere", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => ({ name: "ask-user", input: { purpose: "person", why: "Which month counts?" } }), body => { assert.match(said(body), /previous run/u, "what the model is told"); return "March it is."; }], part: [] }), by = await w.authority();
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));
  const of = await w.dispatches.open({ title: "Figures", role_id: "editor" }, by), first = await w.dispatches.startOwn(of, { task: "Check." }, by);
  await until(async () => (await w.adapter.read(first)).awaiting_input[0]);
  await w.restart();
  const { awaiting_input: [question] } = await w.adapter.read(first), { source, view } = pageOf(await page(w), of.id), { signal } = new AbortController();
  const answer = { id: "answer", label: "answer", ref: JSON.stringify({ pending_id: question!.pending_id, pending_revision: question!.pending_revision, text: "March, the 3rd" }) };
  assert.deepEqual(await source.act(await view(), answer, "a1", signal), { state: "applied" });
  await until(async () => { const rounds = await w.rounds(of.id); return rounds.length === 2 && rounds[1]!.ended_at; });
  const shown = (await view()).messages.map(({ role, content }) => [role, "text" in content ? content.text : "html" in content ? content.html : ""]);
  assert.deepEqual(shown.filter(([role]) => role !== "notice"), [["user", "March, the 3rd"], ["assistant", "<p>March it is.</p>"]]);
  assert.ok(!JSON.stringify(shown).includes("previous run") && !JSON.stringify(shown).includes(question!.pending_id));
});

test("what has the plugin's AI work is asked for where it starts, whoever asks, and a stop is not", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed over."], part: [() => new Promise<string>(() => {})] }), lacks = { code: "actions.plugin_permission" };
  const run = (await w.start("WRITE_THE_REPORT")).ref, session = { runtime_id: "prologue", session_id: run.session_id }, part = await until(async () => (await w.parts())[0]);
  await until(async () => (await w.rounds(part.part_id)).length === 1 && (await w.rounds()).at(-1)!.ended_at);
  const ask = await page(w, () => false), [child] = await ask(agentHostCapabilities.listSubagents, [session, run]) as Array<{ child_run: AgentRunRef }>;
  await assert.rejects(ask(agentHostCapabilities.startRun, ["prologue", { session, role_id: "editor", task: "More." }]), lacks);
  await assert.rejects(ask(agentConversationActions.ask, { session, question: "How far is it?" }), lacks, "nor is a model asked beside it");
  // The person picks a role for the conversation, and none for what it handed to one.
  const byItself = await page(w, undefined, { startedBy: "job" }), of = (session_id: string) => ({ session: { ...session, session_id }, character: null });
  await assert.rejects(byItself(agentConversationActions.setCharacter, of(session.session_id)), { kind: "forbidden" });
  await ask(agentConversationActions.setCharacter, of(session.session_id));
  // Nor does a plugin take back by itself what its AI changed (S-agent-undo).
  await assert.rejects(byItself(agentConversationActions.undo, { session, run, undo_id: "u1" }), { kind: "forbidden" });
  // Nor does it have its work looked over by itself, or leave as it is what another AI found in it (115-8).
  await assert.rejects(byItself(agentConversationActions.lookOver, { session, run }), { kind: "forbidden" });
  await assert.rejects(byItself(agentConversationActions.settleFinding, { session, run, finding: "f1", waived: true }), { kind: "forbidden" });
  const elsewhere = { session, run: { ...run, run_id: "another" } };
  for (const action of [agentConversationActions.lookOver, agentConversationActions.stopLook, agentConversationActions.settleFinding]) await assert.rejects(ask(action, { ...elsewhere, finding: "f1", waived: true }), { code: "agent.run_unknown" });
  await assert.rejects(ask(agentConversationActions.setCharacter, of(part.part_id)), { kind: "forbidden" });
  assert.deepEqual(await ask(agentHostCapabilities.commandSubagent, [session, run, part.part_id, { kind: "stop", request_id: "s1", child_run: child!.child_run }]), { state: "applied", run: child!.child_run });
  await until(async () => (await w.rounds(part.part_id)).at(-1)!.ended_at);
  await assert.rejects(ask(agentHostCapabilities.commandSubagent, [session, run, part.part_id, { kind: "retry", request_id: "r1", child_run: child!.child_run }]), lacks);
  assert.equal((await w.rounds(part.part_id)).length, 1);
});

test("one call of the plugin's is no conversation of its list, and one put away takes no other role", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => "Done.", () => "Done."], part: [] }), by = await w.authority();
  const [call, talk] = [await w.dispatches.open({ title: "One call", role_id: "talker" }, by), await w.dispatches.open({ title: "Talk", role_id: "talker" }, by)];
  await w.ended(await w.dispatches.startOwn(call, { task: "Check." }, { ...by, one_call: true }));
  await w.ended(await w.dispatches.startOwn(talk, { task: "Check." }, by));
  const listed = async () => (await w.adapter.sessionsOf!(OWNER)).sessions.map(one => one.session_id).filter(id => [call.id, talk.id].includes(id));
  assert.deepEqual(await listed(), [talk.id]);
  await w.adapter.sessionLifecycle!.archive({ runtime_id: "prologue", session_id: talk.id });
  assert.deepEqual(await listed(), [talk.id], "it is there, put away");
  const away = { code: "agent.handout_state", text_key: "workbench.agent-host.error.conversation-archived" };
  await assert.rejects(w.dispatches.startOwn(talk, { task: "Again." }, by), away);
  await assert.rejects(w.dispatches.startsAs(talk, "editor"), away);
});

test("a round the Host was closed on is told as cut off once it is open again, and one that has to be looked at first is told too", { timeout: 60_000 }, async t => {
  const going = Promise.withResolvers<string>(), w = await world(t, { parent: [() => going.promise], part: [] }), by = await w.authority();
  t.after(() => going.resolve("Too late."));
  const of = await w.dispatches.open({ title: "Figures", role_id: "talker" }, by), run = await w.dispatches.startOwn(of, { task: "Check." }, by);
  await until(() => w.seen.parent.length === 1);
  await w.restart();
  await until(() => w.told.get(of.id)?.what === "unfinished");
  assert.equal(w.told.get(of.id)!.key, `round-done:${run.run_id}`);
  w.told.clear();
  const read = w.adapter.readSession.bind(w.adapter);
  t.mock.method(w.adapter, "readSession", async (...given: Parameters<typeof read>) => { const view = await read(...given); return view.latest_run ? { ...view, latest_run: { ...view.latest_run, phase: "reconcile-required" } } : view; });
  w.dispatches.held(of.id);
  await until(() => w.told.get(of.id)?.what === "unfinished");
  assert.equal(w.told.get(of.id)!.key, `look-first:${run.run_id}`, "which is not its end: that is told of its own");
  assert.deepEqual(w.failures, []);
});

test("as the plugin is here again its conversations are looked at beside its rounds, and one that cannot be read keeps no other from it", { timeout: 60_000 }, async t => {
  const going = Promise.withResolvers<string>(), w = await world(t, { parent: [() => going.promise, () => going.promise], part: [] }), by = await w.authority();
  t.after(() => going.resolve("Too late."));
  const both = [await w.dispatches.open({ title: "Figures", role_id: "talker" }, by), await w.dispatches.open({ title: "Layout", role_id: "talker" }, by)];
  for (const of of both) await w.dispatches.startOwn(of, { task: "Check." }, by);
  await until(() => w.seen.parent.length === 2);
  w.stopPlugin();
  for (const { id } of both) await until(async () => (await w.rounds(id))[0]!.ended_at);
  const read = w.adapter.readSession.bind(w.adapter), list = w.adapter.sessionsOf!.bind(w.adapter), listed = Promise.withResolvers<void>();
  // Whichever is looked at first cannot be read.
  let looks = false, broken: string | undefined;
  t.mock.method(w.adapter as { sessionsOf: typeof list }, "sessionsOf", async (...given: Parameters<typeof list>) => { await listed.promise; looks = true; return list(...given); });
  t.mock.method(w.adapter, "readSession", async (...given: Parameters<typeof read>) => { const { session_id: id } = given[0]; if (looks && both.some(of => of.id === id) && id === (broken ??= id)) throw new Error("Cannot be read"); return read(...given); });
  await w.startPlugin();
  const next = await w.dispatches.open({ title: "Next", role_id: "talker" }, by);
  w.script.parent.push(() => "Done.");
  await w.ended(await w.dispatches.startOwn(next, { task: "Say hello." }, await w.authority()));
  assert.ok(both.every(({ id }) => !w.told.has(id)), "a round waits for no look at the others");
  listed.resolve();
  const other = await until(() => both.find(({ id }) => w.told.get(id)?.what === "unfinished"));
  assert.notEqual(other.id, broken);
  assert.deepEqual([w.since.get(other.id), w.since.get(next.id)], [(await w.rounds(other.id))[0]!.ended_at, undefined], "since when it is so is said of what nobody told as it happened");
  assert.match(String(w.failures[0]), /Cannot be read/u);
});

test("where a conversation stands is said of all of it: what waits after its last round, and what has to be checked first", () => {
  const held = { held: true }, own = { held: false };
  assert.deepEqual([standing(null, false, undefined), standing("running", false, undefined), standing("awaiting-review", false, undefined), standing("completed", false, own), standing("completed", false, held), standing("completed", false, undefined), standing("completed", true, undefined), standing("awaiting-input", true, undefined)],
    ["idle", "running", "waiting-person", "waiting", "waiting-person", "ended", "needs-check", "waiting-person"]);
});

test("S-partition-wake-scope a helper that waited for its turn and starts only after a restart works for what the round that sent it was for", async () => {
  const asked = Promise.withResolvers<unknown>(), tools = ["dispatch-subagent"], owner = { project_id: "board", plugin_id: "desk", install_id: "one", actor_id: "person" }, parent_run = { session_id: "above", run_id: "second" };
  const waits = { parent_run, child_run: { session_id: "helper", run_id: "its-first" }, reservation: "kept", subagent_id: "sub-1", accepted_at: 1 };
  const adapter = { subagents: { queuedParents: async () => new Set(["above"]), queueCandidates: () => [waits], assertCurrent() {}, admission: async () => "kept",
    // Its calls are bound as it is started.
    resumeQueued: async (_run: unknown, _id: unknown, _child: unknown, { execution }: { execution: AgentStartExecution }) => { await execution.subagentGateway!({ role_id: HELPER_ROLE_ID, name: "Helper", execution: "operate", prompts: [], host_tools: [] }, { runtime_id: "prologue", session_id: "helper" }); } },
    readSession: async () => ({ session: { runtime_id: "prologue", session_id: "above" }, owner, runs: [parent_run] }), read: async () => ({ ref: parent_run, frozen: { role_id: "editor", execution: "operate", host_tools: tools } }),
    collaboration: { boards: { handouts: { session: () => ({ rounds: [{ run_id: "first" }, { run_id: "second", pieces_of_work: FOR }] }) } } } };
  let turn = false;
  const places = { closed: false, reserved: () => turn, waiting: () => false, wait(_key: string, { grant }: { grant(): void }) { turn = true; grant(); }, forget() {}, detach() {} };
  recoverPluginSubagents({ ...owner, assertActive() {} } as never, { adapter: () => adapter, workLifetimes: () => undefined, dispatches: () => ({ onward: (_round: unknown, start: () => unknown) => start() }) } as never, Promise.resolve(), (() => ({ dispatchSlots: () => places })) as never,
    async () => ({ manifest: { roles: [{ role_id: "editor", name: "Editor", execution: "operate", prompts: ["editor"], host_tools: tools }] }, childSlot: async () => ({ reservation: "kept", enter: async () => () => {} }),
      actions: async (_runtime: unknown, round?: { pieces_of_work?: unknown }) => { asked.resolve(round?.pieces_of_work); return { discover: async () => [], invoke: async () => { throw new Error("nothing here"); } }; } }) as never);
  assert.deepEqual(await asked.promise, FOR);
});

test("115-7: a step a part did is told and judged by the part's own conversation, what it left in the background among it", { timeout: 60_000 }, async t => {
  const fails = { name: "run-command", input: { executable: "false", argv: [] } }, beside = { name: "start-command", input: { executable: "false", argv: [] } }, writes = { name: "write", input: { path: "a.txt", text: "1" } };
  // What it saw fail is its own doing only once it has changed something.
  for (const [calls, own] of [[[fails], false], [[beside], false], [[writes, fails], true]] as const) {
    const w = await world(t, { parent: [() => step, () => handOut()], part: [...calls.map(call => () => call), () => "Checked."] }, { also: ["run-command", "start-command", "write"] });
    await w.ended((await w.start("WRITE_THE_REPORT")).ref);
    const read = async () => { const { tasks } = await w.adapter.conversationBoard!.read(w.session), all = await Promise.all(tasks.map(({ id }) => w.adapter.conversationBoard!.step(w.session, id))); return all.flatMap(({ commands }) => commands.map(({ command, end, unpassed }) => [command, end, unpassed ?? false])); };
    await until(async () => {
      for (const { review_id, reference } of w.host.reviews.list(OWNER.project_id, "pending")) await w.host.reviews.respond({ review_id, version: reference.version, decision: "approve", actor_id: OWNER.actor_id }).catch(() => undefined);
      return (await read()).some(([, end]) => end !== undefined) || undefined;
    });
    assert.deepEqual(await read(), [["false", 1, own]], calls.map(call => call.name).join());
  }
});
