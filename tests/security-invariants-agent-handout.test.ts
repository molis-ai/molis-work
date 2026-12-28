/**
 * A conversation of any plugin hands a part of its work to a role (115-2A 2A-3): the parent here is neither the Assistant nor Coding. It
 * declares nothing for it but the hand-out tools, and has no code of its own to go on with.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { internalPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentHost, DispatchSlots, partSteps } from "@molis-ai/molis-work-service-agent-host";
import { boardReport, finishSteps } from "./fixtures/board-report.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { handOut, OWNER, said, step, world, type Body, type Call } from "./fixtures/dispatch-world.js";

test("S-agent-handout a plugin's round hands a part to a role: a conversation of its own on the round's step, whose result starts the next round", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.",
    ...Array.from({ length: 6 }, () => (body: Body) => { assert.match(said(body), /Two figures have no source/u, "the round that goes on is told what came back"); return finishSteps(body.messages as never) ?? "The report is ready."; })],
    part: [() => "Two figures have no source."] });
  const first = await w.start("WRITE_THE_REPORT");
  assert.equal((await w.ended(first.ref)).phase, "completed");
  const rounds = await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at ? all : undefined; });
  assert.equal(rounds[1]!.phase, "completed", rounds[1]!.stop_reason);
  const [part] = await w.parts();
  assert.equal(part!.role, "personal:checker");
  const [run] = await w.rounds(part!.part_id);
  assert.equal(run!.frozen.character?.character_id, "checker");
  assert.equal(run!.frozen.directory?.canonical_path, first.frozen.directory?.canonical_path, "it works where the round that handed it out works");
  // What was handed out may use a helper and hands nothing to a role again.
  const tools = w.seen.part[0]!.tools!.map(tool => tool.name), hers = w.seen.parent[0]!.tools!.map(tool => tool.name);
  assert.doesNotMatch(JSON.stringify(w.seen.parent[0]!.tools!.find(tool => tool.name === "delegate-work")), /for_event|requirements/u, "what only the Assistant's parts take is not offered");
  assert.ok(hers.includes("check-delegated-work") && !tools.includes("check-delegated-work"));
  assert.deepEqual(tools.filter(name => !hers.includes(name)), [], "no tool the round that handed it out did not have");
  assert.match(JSON.stringify(w.seen.part[0]), /You check every figure against its source/u);
  const board = await w.adapter.conversationBoard!.read(w.session);
  assert.deepEqual(board.tasks.map(task => [task.title, task.parent ?? null, task.state]), [["Check the figures", null, "done"], ["Figures", "figures", "done"]]);
  assert.deepEqual(w.failures, []);
});

test("a part asks the person, waits in its own place in line and comes back with the answer, also when the Host was started again meanwhile", { timeout: 90_000 }, async t => {
  for (const restarted of [false, true]) await t.test(restarted ? "after a restart" : "live", async t => {
    const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.", body => { assert.match(said(body), /The March figure is right/u); return "Ready."; }],
      part: [() => ({ name: "ask-user", input: { purpose: "person", why: "Which month counts?" } }), body => { assert.match(said(body), /March/u); return "The March figure is right."; }] });
    const { ref: from } = await w.start("WRITE_THE_REPORT");
    await w.ended(from);
    const { part_id } = (await w.parts())[0]!;
    const asking = await until(async () => { const [run] = await w.rounds(part_id); return run?.awaiting_input.length ? run : undefined; });
    assert.equal(w.slots.reserved(part_id), false, "one that waits for the person holds no place");
    assert.equal((await w.rounds()).length, 1, "a question of the person's does not wake the conversation");
    if (restarted) await w.restart();
    // It is where the round's sub-tasks are, on the page and on its step, and is answered there.
    const { subtasks } = w, [shown] = await subtasks().list(from), { questions: [question], messages } = await subtasks().conversation!(from, part_id);
    assert.deepEqual([shown!.subagent_id, shown!.role_name, shown!.task, shown!.state], [part_id, "Fact checker", "CHECK_THE_FIGURES in the draft.", "running"]);
    assert.deepEqual(messages.map(turn => [turn.kind, turn.text]).slice(0, 1), [["notice", "CHECK_THE_FIGURES in the draft."]], "what it was handed is not the person's words");
    assert.equal(question!.pending_id, asking.awaiting_input[0]!.pending_id);
    const holder = (await w.adapter.conversationBoard!.read(w.session)).tasks.find(task => task.title === "Figures")!;
    assert.deepEqual([holder.state, holder.holder?.kind === "session" && holder.holder.relation === "subtask" && holder.holder.subagent_id], ["waiting", part_id]);
    const answer = () => subtasks().command!(from, part_id, { kind: "answer", child_run: shown!.child_run!, request_id: "says-march", pending_id: question!.pending_id, pending_revision: question!.pending_revision!, text: "March" }, { actor_id: OWNER.actor_id, execution: {} });
    assert.equal((await answer()).state, "applied");
    assert.equal((await answer()).state, "applied", "asked again, it is the same answer");
    await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
    assert.deepEqual(w.failures, []);
  });
});

test("S-agent-handout one budget for all: what finds no room waits for its turn, is still known after a restart, and starts once there is room", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => step, () => handOut(""), () => "Handed out.", () => "Ready."], part: [() => "All right."] }, { limit: 0 });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  const [waiting] = await w.parts();
  assert.ok(waiting!.pending, "it keeps what it was handed until it starts");
  assert.equal(waiting!.role, null, "with no role named it is done as the round would do it");
  assert.equal((await w.rounds(waiting!.part_id)).length, 0);
  await w.restart();
  await until(() => w.slots.waiting(waiting!.part_id));
  assert.equal(w.seen.part.length, 0);
  w.allow(1);
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
  assert.equal((await w.parts())[0]!.pending, undefined);
  assert.deepEqual(w.failures, []);
});

test("S-agent-handout C-09 a plugin turned off lets nothing out: what waited for its turn never starts, and what ran is stopped and tells nothing", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>();
  const w = await world(t, { parent: [() => step, () => handOut(), () => handOut("plugin:other/layout"), () => "Handed out."], part: [async () => { reached.resolve(); await held.promise; return "Too late."; }] }, { limit: 1 });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  await reached.promise;
  const [running, waiting] = await w.parts();
  w.stopPlugin(); held.resolve();
  w.allow(3);
  await until(async () => (await w.rounds(running!.part_id))[0]!.ended_at);
  assert.notEqual((await w.rounds(running!.part_id))[0]!.phase, "completed");
  assert.equal((await w.rounds(waiting!.part_id)).length, 0);
  assert.equal((await w.rounds()).length, 1, "nobody goes on");
  assert.equal(w.seen.part.length, 1);
});

test("S-agent-handout a role that is not there, one that is turned off, or no step to wait on: refused with nothing opened", { timeout: 60_000 }, async t => {
  const refusals: string[] = [];
  const next = (call: Call | string) => (body: Body) => { const results = [...said(body).matchAll(/agent\.handout_\w+/gu)]; if (results.length) refusals.push(results.at(-1)![0]); return call; };
  const w = await world(t, { parent: [next(handOut()), next(step), next(handOut("personal:nobody")), next(handOut("personal:away")), next("I will do it myself.")], part: [] });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  assert.deepEqual(refusals, ["agent.handout_state", "agent.handout_state", "agent.handout_unknown", "agent.handout_invalid"]);
  assert.deepEqual(await w.parts(), []);
  assert.match(said(w.seen.parent.at(-1)!), /Take up a step for this with board-open first/u);
});

test("S-agent-handout a role's own tools narrow the part, and the round's narrow the role", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.", () => "Ready."], part: [() => "All right."] }, { tools: ["ask-user", "read-file", "run-command"] });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  await until(() => w.seen.part.length === 1);
  const [part] = await w.parts(), [run] = await w.rounds(part!.part_id);
  assert.deepEqual(run!.frozen.host_tools, ["ask-user", "read-file"], "run-command is the role's but not the round's");
});

for (const chosen of [undefined, "chosen-by-the-person"]) test(`S-agent-handout a part works on ${chosen ? "the model the person chose for its role" : "the model of the round that handed it out"}, first and called back`, { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.", body => ({ name: "follow-up-delegated-work", input: { work_id: /work_id\\*":\s*\\*"([^"\\]+)/u.exec(said(body))![1], text: "Check the last one again." } }), () => "Ready."],
    part: [() => "All right.", () => "Still right."] }, chosen ? { chosenFor: () => ({ model_selection: { provider_id: "p", model_id: chosen } }) } : {});
  w.asks({ model_selection: { provider_id: "p", model_id: "of-the-round" } });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  await until(() => w.seen.part.length === 2);
  assert.deepEqual(w.seen.part.map(body => body.model), Array(2).fill(chosen ?? "of-the-round"));
  assert.ok(w.seen.parent.every(body => body.model === "of-the-round"));
});

test("a part goes on by itself when what it waited for is back, and only then is its step over", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>();
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.", body => { assert.match(said(body), /Every source was found/u); return "Ready."; }],
    part: [() => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES: find the sources", idempotencyKey: "sources", background: true } } }),
      ...Array.from({ length: 4 }, () => async (body: Body) => {
        if (!body.tools!.some(tool => tool.name === "delegate-work")) { await held.promise; return "Sources listed."; }
        return said(body).includes("Sources listed.") ? "Every source was found." : "The helper is looking.";
      })] });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  const { part_id } = (await w.parts())[0]!;
  await until(async () => (await w.rounds(part_id))[0]?.ended_at);
  const figures = async () => (await w.adapter.conversationBoard!.read(w.session)).tasks.find(task => task.title === "Figures")!.state;
  assert.equal(await figures(), "running");
  assert.equal((await w.rounds()).length, 1);
  held.resolve();
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
  assert.equal((await w.rounds(part_id)).length, 2);
  assert.equal(await figures(), "done");
  assert.deepEqual(w.failures, []);
});

test("a helper of a part is the part's own business: its step, named after the part's, says nothing of how the part ended", () => {
  const at = (node_id: string, parent: string) => ({ node_id, parent, title: "", generation: 1, attempted: true as const, state: "succeeded" as const });
  const own = [at("p-1", "figures"), at("p-1.f1", "figures"), at("p-1.r1", "other")];
  assert.deepEqual(partSteps([...own, at("p-1.report", "p-1"), at("p-1.f1", "p-1"), at("p-1.f1.r2", "p-1.f1"), at("p-2", "figures")], "p-1"), own);
});

test("the person goes on with a part that ended, in their own words: beside its step, and the next round of the conversation is told", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.", () => "Ready.", body => { assert.match(said(body), /April is right too/u); return "Noted."; }],
    part: [() => "March is right.", body => { assert.match(said(body), /And April\?/u); return "April is right too."; }] });
  const { ref: from } = await w.start("WRITE_THE_REPORT");
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
  const { part_id } = (await w.parts())[0]!, [shown] = await w.subtasks().list(from);
  const go = await w.subtasks().command!(from, part_id, { kind: "continue", child_run: shown!.child_run!, request_id: "april", text: "And April?" }, { actor_id: OWNER.actor_id, original_text: "And April?", execution: {} });
  assert.equal(go.state, "applied");
  await until(async () => (await w.rounds(part_id))[1]?.ended_at);
  const { messages } = await w.subtasks().conversation!(from, part_id);
  assert.deepEqual(messages.map(turn => [turn.kind, turn.text]), [["notice", "CHECK_THE_FIGURES in the draft."], ["assistant", "March is right."], ["user", "And April?"], ["assistant", "April is right too."]]);
  assert.equal((await w.rounds()).length, 2, "what the person asked of it is told in the next round, which it does not start");
  await w.ended((await w.start("WRITE_THE_REPORT and close it.")).ref);
  assert.deepEqual(w.failures, []);
});

/** The refusal the last tool call came back with, by its code. */
const refused = (body: Body) => /agent\.handout_\w+/u.exec(JSON.stringify(body.messages.at(-1)))?.[0];

test("what a round handed to a role and falls short is called back: the same conversation, role and place, twice at most", { timeout: 60_000 }, async t => {
  const codes: Array<string | undefined> = [];
  let id = "";
  const again = (text: string) => (body: Body) => { codes.push(refused(body)); return { name: "follow-up-delegated-work", input: { work_id: id, text } }; };
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.",
    again("April is missing."), body => { codes.push(refused(body)); return "Sent back."; }, again("May is missing."), body => { codes.push(refused(body)); return "Sent back."; },
    again("June is missing."), body => { codes.push(refused(body)); return "I will do June."; }],
    part: [async () => { id = (await w.parts())[0]!.part_id; return "March is right."; }, body => { assert.match(said(body), /March is right.*April is missing/u, "it goes on where it was"); return "April too."; }, () => "May too."] });
  await w.start("WRITE_THE_REPORT");
  await until(async () => { const all = await w.rounds(); return all.length === 4 && all[3]!.ended_at; });
  assert.deepEqual(codes, [undefined, undefined, undefined, undefined, undefined, "agent.handout_limit"]);
  const rounds = await w.rounds(id);
  assert.deepEqual(rounds.map(round => [round.phase, round.frozen.character?.character_id]), [["completed", "checker"], ["completed", "checker"], ["completed", "checker"]]);
  assert.deepEqual((await w.adapter.conversationBoard!.read(w.session)).tasks.map(task => [task.parent ?? null, task.state]), [[null, "held"], ["figures", "done"], ["figures", "done"], ["figures", "done"]], "the last round is over and left its own step open");
  assert.deepEqual(w.failures, []);
});

test("a helper that falls short is called back once, with what it did still there", { timeout: 60_000 }, async t => {
  const helperId = (body: Body) => /sub-[a-z0-9]+-\w+/u.exec(said(body))![0], codes: Array<string | undefined> = [];
  let helped = 0;
  // Each time once the round that sent it is over: what comes back before that is still taken up in it.
  const helper = async (body: Body) => { const nth = helped++; if (nth === 1) assert.match(said(body), /March is right.*April is missing/u); await until(async () => (await w.rounds())[nth]?.ended_at); return nth === 0 ? "March is right." : "April too."; };
  const w = await world(t, { parent: [() => step, () => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES", idempotencyKey: "figures", background: true } } }), () => "The helper is on it.",
    body => ({ name: "follow-up-delegated-work", input: { work_id: helperId(body), text: "April is missing." } }), body => { codes.push(refused(body)); return "Sent back."; },
    body => { assert.match(said(body), /April too/u); return { name: "follow-up-delegated-work", input: { work_id: helperId(body), text: "May is missing." } }; }, body => { codes.push(refused(body)); return "I will do May."; }],
    part: [helper, helper, helper] });
  await w.start("WRITE_THE_REPORT");
  await until(async () => { const all = await w.rounds(); return all.length === 3 && all[2]!.ended_at; });
  assert.deepEqual(codes, [undefined, "agent.handout_limit"]);
  assert.equal(helped, 2);
  assert.deepEqual(w.failures, []);
});

test("S-agent-handout after a round that failed, what it handed out still comes back and the conversation goes on with it", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  let gone = true;
  const w = await world(t, { parent: [() => step, () => handOut(), ...Array.from({ length: 9 }, () => (body: Body) => { if (gone) throw new Error("model gone"); assert.match(said(body), /March is right/u); return finishSteps(body.messages as never) ?? "Ready."; })],
    part: [async () => { await held.promise; return "March is right."; }] });
  assert.equal((await w.ended((await w.start("WRITE_THE_REPORT")).ref)).phase, "failed");
  gone = false; held.resolve();
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
  assert.equal((await w.rounds())[1]!.phase, "completed");
});

test("S-agent-handout what one part brings is not lost because the person stopped another", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const figures = handOut(), also = { ...figures, input: { ...figures.input, title: "Sources" } }, bring = async () => { await held.promise; return "March is right."; };
  const w = await world(t, { parent: [() => step, () => figures, () => also, () => "Handed out.", ...Array.from({ length: 4 }, () => (body: Body) => { assert.match(said(body), /March is right/u); return finishSteps(body.messages as never) ?? "Ready."; })], part: [bring, bring] });
  const { ref: from } = await w.start("WRITE_THE_REPORT");
  await w.ended(from);
  await until(async () => w.seen.part.length === 2);
  await stopPart(w, from, (await w.parts())[0]!.part_id);
  await until(async () => (await stands(w))[0] === "cancelled");
  assert.deepEqual([(await w.rounds()).length, w.answers.length], [1, 0], "the one that was stopped wakes nobody, and the wait stays for the other");
  held.resolve();
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
});

/** The person's stop of a part, as its page sends it. */
const stopPart = async (w: Awaited<ReturnType<typeof world>>, from: AgentRunRef, id: string) => {
  const shown = (await w.subtasks().list(from)).find(one => one.subagent_id === id)!;
  return w.subtasks().command!(from, id, { kind: "stop", child_run: shown.child_run!, request_id: `stop-${id}` }, { actor_id: OWNER.actor_id, by_person: true, execution: {} });
};

for (const when of ["under way", "waiting for its helper", "waiting for its turn"] as const) test(`S-agent-handout a part the person stops while it is ${when} stays stopped: its conversation is told and cannot send it on, the person can`, { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>(), codes: Array<string | undefined> = [];
  let id = "", working = false;
  const told = (body: Body) => { assert.match(said(body), /Figures[^}]*stopped/u, "what became of it"); return { name: "follow-up-delegated-work", input: { work_id: id, text: "Go on." } }; };
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.", told, body => { codes.push(refused(body)); return "I go on without it."; }, ...Array.from({ length: 3 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Done.")],
    part: when === "under way" ? [async () => { working = true; await held.promise; return "Too late."; }, body => { assert.match(said(body), /Just March/u); return "March is right."; }]
      : [() => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES: find the sources", idempotencyKey: "sources", background: true } } }),
        ...Array.from({ length: 4 }, () => async (body: Body) => {
          if (!body.tools!.some(tool => tool.name === "delegate-work")) { working = true; await held.promise; return "Sources listed."; }
          return said(body).includes("Just March") ? "March is right." : "The helper is looking.";
        })] }, { limit: when === "waiting for its turn" ? 0 : 3 });
  t.after(() => held.resolve());
  const { ref: from } = await w.start("WRITE_THE_REPORT");
  await w.ended(from);
  id = (await w.parts())[0]!.part_id;
  if (when !== "waiting for its turn") await until(() => working);
  if (when === "waiting for its helper") await until(async () => (await w.rounds(id))[0]?.ended_at);
  assert.equal((await stopPart(w, from, id)).state, "applied");
  // It brought nothing back, so the conversation does not go on by itself: its next round is told.
  if (when === "waiting for its turn") w.allow(3);
  else await until(async () => w.answers.length);
  assert.deepEqual([(await w.rounds()).length, w.answers.filter(answer => "run" in answer)], [1, []]);
  await w.start("WRITE_THE_REPORT and close it.");
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
  assert.deepEqual(codes, ["agent.handout_invalid"]);
  const figures = async () => (await w.subtasks().list(from)).find(one => one.subagent_id === id)!;
  assert.equal((await figures()).state, "cancelled");
  held.resolve();
  await w.restart();
  assert.equal((await figures()).state, "cancelled", "also after a restart");
  const before = (await w.rounds(id)).length;
  assert.equal(before, when === "waiting for its turn" ? 0 : 1, "nothing of it goes on by itself");
  if (before) {
    const go = await w.subtasks().command!(from, id, { kind: "continue", child_run: (await figures()).child_run!, request_id: "go-on", text: "Just March." }, { actor_id: OWNER.actor_id, original_text: "Just March.", execution: {} });
    assert.equal(go.state, "applied");
    await until(async () => (await w.rounds(id))[1]?.ended_at);
    assert.equal((await figures()).state, "completed");
  }
  assert.deepEqual(w.failures, []);
});

for (const stopped of [false, true]) test(`S-agent-handout after the person stops only the reply, a part ${stopped ? "they stopped as well brings nothing, and nothing starts" : "it handed out still comes back, and the conversation goes on with it"}`, { timeout: 60_000 }, async t => {
  const replying = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  t.after(() => { reply.resolve(); held.resolve(); });
  const w = await world(t, { parent: [() => step, () => handOut(), async () => { replying.resolve(); await reply.promise; return "Too late."; },
    ...Array.from({ length: 5 }, () => (body: Body) => { assert.match(said(body), stopped ? /Figures[^}]*stopped/u : /March is right/u); return finishSteps(body.messages as never) ?? "The report is ready."; })],
    part: [async () => { await held.promise; return "March is right."; }] });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await replying.promise;
  const { part_id } = (await w.parts())[0]!;
  await until(() => w.seen.part.length);
  await w.adapter.control(ref, { kind: "stop" });
  assert.equal((await w.ended(ref)).phase, "stopped");
  assert.deepEqual((await w.rounds(part_id)).map(round => round.phase), ["running"], "a stop ends the reply, not what it handed out");
  if (stopped) {
    await stopPart(w, ref, part_id);
    await until(async () => (await w.adapter.collaboration!.read(OWNER.project_id))[0]?.continuation?.reason?.code === "agent.stopped_by_person");
    assert.equal((await w.rounds()).length, 1);
    await w.ended((await w.start("WRITE_THE_REPORT without them.")).ref);
  } else held.resolve();
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
  assert.equal((await w.rounds())[1]!.phase, "completed");
  assert.deepEqual(w.failures, []);
});

test("S-agent-handout a part the AI stops itself ends its step, so the round that handed it out waits for nothing", { timeout: 60_000 }, async t => {
  const running = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(), async body => { await running.promise; return { name: "stop-delegated-work", input: { work_id: /"work_id\\*":\\*"([\w-]+)/u.exec(said(body))![1] } }; },
    ...Array.from({ length: 4 }, () => (body: Body) => finishSteps(body.messages as never) ?? "I did it myself.")], part: [async () => { running.resolve(); await held.promise; return "Too late."; }] });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await w.ended(ref);
  const { part_id, node_id } = (await w.parts())[0]!;
  const { boards } = w.adapter.collaboration!, { board } = boards!.handouts.session(w.session.session_id)!;
  await until(async () => (await boards!.read(board!)).find(step => step.node_id === node_id)!.state === "cancelled");
  assert.deepEqual((await w.rounds(part_id)).map(round => round.phase), ["stopped"]);
  assert.deepEqual(w.failures, []);
});

test("S-agent-handout what was handed out before a restart is still called back after it, a role and a helper", { timeout: 90_000 }, async t => {
  for (const helper of [false, true]) await t.test(helper ? "a helper" : "a role", async t => {
    let id = "", worked = 0;
    const codes: Array<string | undefined> = [];
    const w = await world(t, { parent: [() => step, () => helper ? { name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES", idempotencyKey: "figures", background: true } } } : handOut(), () => "Handed out.",
      body => { assert.match(said(body), /March is right/u); id = helper ? /sub-[a-z0-9]+-\w+/u.exec(said(body))![0] : id; return { name: "board-read", input: { board: boardReport(said(body), "", "", "").input.board } }; },
      body => boardReport(said(body), "figures", "blocked", "April comes later."), () => "April comes later."],
      // Each time once the round that sent it is over: what comes back before that is still taken up in it.
      part: Array.from({ length: 3 }, () => async (body: Body) => { const nth = worked++; if (nth === 1) assert.match(said(body), /March is right.*April is missing/u); await until(async () => (await w.rounds())[nth === 0 ? 0 : 2]?.ended_at); return nth === 0 ? "March is right." : "April too."; }) });
    await w.start("WRITE_THE_REPORT");
    await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
    if (!helper) id = (await w.parts())[0]!.part_id;
    await w.restart();
    w.script.parent.splice(0, Infinity, () => ({ name: "board-open", input: { node: "figures" } }), () => ({ name: "follow-up-delegated-work", input: { work_id: id, text: "April is missing." } }),
      body => { codes.push(refused(body)); return "Sent back."; }, ...Array.from({ length: 5 }, () => (body: Body) => { assert.match(said(body), /April too/u); return finishSteps(body.messages as never) ?? "All there."; }));
    await w.start("WRITE_THE_REPORT with April.");
    await until(async () => { const all = await w.rounds(); return all.length === 4 && all[3]!.ended_at; });
    assert.deepEqual(codes, [undefined]);
    assert.equal(worked, 2);
    assert.deepEqual(w.failures, []);
  });
});

test("S-agent-handout C-09 nothing is called back once the plugin is turned off, or may not start rounds any more", { timeout: 90_000 }, async t => {
  for (const [name, helper, off] of [["a role, turned off", false, true], ["a helper, turned off", true, true], ["a role, no leave to start rounds", false, false]] as const) await t.test(name, async t => {
    const reached = Promise.withResolvers<void>(), held = Promise.withResolvers<void>(), refusals: string[] = [];
    let id = "", worked = 0;
    const w = await world(t, { parent: [() => step, () => helper ? { name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES", idempotencyKey: "figures", background: true } } } : handOut(), () => "Handed out.",
      async body => { id ||= /sub-[a-z0-9]+-\w+/u.exec(said(body))![0]; reached.resolve(); await held.promise; return { name: "follow-up-delegated-work", input: { work_id: id, text: "April is missing." } }; },
      body => { refusals.push(JSON.stringify(body.messages.at(-1))); return "I will do April."; }], part: Array.from({ length: 2 }, () => async () => { worked++; await until(async () => (await w.rounds())[0]!.ended_at); return "March is right."; }) });
    await w.ended((await w.start("WRITE_THE_REPORT")).ref);
    if (!helper) id = (await w.parts())[0]!.part_id;
    await reached.promise;
    if (off) w.stopPlugin(); else w.letStart(false);
    held.resolve();
    await until(async () => (await w.rounds())[1]!.ended_at);
    assert.equal(worked, 1, "nothing more of it runs");
    if (off) assert.deepEqual([(await w.rounds())[1]!.phase === "completed", refusals], [false, []]); else assert.match(refusals[0]!, /actions\.plugin_permission/u);
    assert.equal((await w.rounds()).length, 2, "and nobody goes on");
  });
});

test("S-surface-round S-agent-handout a part is given none of the side panel, and the person changes its step only through it", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>();
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.", () => "Ready."], part: [async () => { await held.promise; return "All right."; }] });
  t.after(() => held.resolve());
  const starts = t.mock.method(w.adapter, "start");
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  await until(() => w.seen.part.length);
  assert.deepEqual(starts.mock.calls.map(({ arguments: [request] }) => "side_panel" in (request as { role: object }).role), [true, false], "the round the person started has it, what it handed out has not");
  const { node_id } = (await w.parts())[0]!, { tasks } = await w.adapter.conversationBoard!.read(w.session), part = tasks.find(task => task.id === node_id)!;
  assert.equal(part.changeable, undefined);
  for (const change of [{ kind: "rename", node: node_id, title: "Something else" }, { kind: "remove", node: node_id }, { kind: "assign", node: node_id, to: "me" }] as const)
    await assert.rejects(w.adapter.collaboration!.revise(w.session.session_id, change, OWNER.actor_id), { code: "agent.plan_step_refused", text_key: "workbench.agent-host.error.step-elsewhere" });
  held.resolve();
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
  assert.deepEqual(w.failures, []);
});

test("S-agent-network S-agent-handout a part follows the network switch of the conversation that handed it out, off and on, and has none of its own", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>(), at: string[] = [];
  t.after(() => held.resolve());
  let id = "";
  const net = async (session_id: string) => (await w.adapter.conversation!.read({ runtime_id: "prologue", session_id })).network;
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.", () => ({ name: "follow-up-delegated-work", input: { work_id: id, text: "April is missing." } }), body => { assert.equal(refused(body), undefined); return "Sent back."; }],
    part: [async () => { await held.promise; return "March is right."; }, async () => { at.push(await net(id)); return "April too."; }] });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  id = (await w.parts())[0]!.part_id;
  await until(() => w.seen.part.length);
  for (const network of ["off", "on", "off"] as const) {
    await w.adapter.conversation!.setNetwork!(w.session, network);
    assert.deepEqual([await net(w.session.session_id), await net(id)], [network, network]);
  }
  await assert.rejects(w.adapter.conversation!.setNetwork!({ runtime_id: "prologue", session_id: id }, "on"), { code: "agent.session_unknown" });
  held.resolve();
  await until(async () => (await w.rounds(id))[1]?.ended_at);
  assert.deepEqual(at, ["off"], "sent on by a conversation that is offline, it works offline");
  await w.restart();
  assert.equal(await net(id), "off", "also after a restart");
  assert.deepEqual(w.failures, []);
});

test("S-agent-handout C-09 the place of a part that runs is the next one's once the plugin is turned off", { timeout: 60_000 }, async t => {
  const reached = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out."], part: [async () => { reached.resolve(); await held.promise; return "Too late."; }] }, { limit: 1 });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  await reached.promise;
  const { part_id } = (await w.parts())[0]!;
  assert.equal(w.slots.reserved(part_id), true);
  w.stopPlugin();
  await until(() => !w.slots.reserved(part_id));
  assert.equal(w.slots.reserve("someone else's"), true);
  assert.equal((await w.rounds()).length, 1, "and nothing is told");
});

for (const why of ["its role is turned off", "its start fails"] as const) test(`S-agent-handout a part that waited for its turn and cannot start because ${why} ends, its conversation is told once, and the person sees why`, { timeout: 60_000 }, async t => {
  let id = "";
  const codes: Array<string | undefined> = [], told: string[] = [];
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.",
    body => { told.push(said(body)); return { name: "check-delegated-work", input: {} }; }, body => { told.push(said(body)); return { name: "follow-up-delegated-work", input: { work_id: id, text: "Try again." } }; },
    body => { codes.push(refused(body)); return finishSteps(body.messages as never) ?? "I did it myself."; }, ...Array.from({ length: 4 }, () => (body: Body) => finishSteps(body.messages as never) ?? "I did it myself.")], part: [] }, { limit: 0 });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await w.ended(ref);
  id = (await w.parts())[0]!.part_id;
  if (why === "its role is turned off") w.choose(false); else w.holds({ readCharacter: () => { throw new ActionError("characters.unreadable", "Role unreadable", { text_key: "common.error.unavailable" }); }, resolveCharacter: () => { throw new ActionError("characters.unreadable", "Role unreadable", { text_key: "common.error.unavailable" }); } });
  w.allow(3);
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
  assert.match(told[0]!, /Figures[^}]*not-started/u);
  assert.match(told[1]!.slice(told[0]!.length), /not-started/u, "and reads as such when it is asked about");
  assert.deepEqual(codes, ["agent.handout_invalid"]);
  const [shown] = await w.subtasks().list(ref), code = why === "its role is turned off" ? "agent.handout_invalid" : "characters.unreadable";
  assert.deepEqual([shown!.state, shown!.queued, shown!.error_code], ["failed", undefined, code]);
  assert.ok(shown!.error);
  assert.deepEqual([(await w.rounds(id)).length, w.slots.reserved(id), w.slots.waiting(id)], [0, false, false]);
  w.choose(true); w.holds({});
  await w.ended((await w.start("WRITE_THE_REPORT and close it.")).ref);
  assert.doesNotMatch(JSON.stringify(w.seen.parent.at(-1)!.messages.slice(-3)), /not-started/u, "once");
  assert.equal(w.failures.length, 1, "it is logged too");
});

test("S-agent-handout the AI cannot call back a part it withdrew itself, and is not told the person stopped it", { timeout: 60_000 }, async t => {
  let id = "", answer = "";
  const w = await world(t, { parent: [() => step, () => handOut(), body => { id = /"work_id\\*":\\*"([\w-]+)/u.exec(said(body))![1]!; return { name: "stop-delegated-work", input: { work_id: id } }; }, body => { assert.match(said(body), /withdrawn/u); return { name: "follow-up-delegated-work", input: { work_id: id, text: "Do it after all." } }; },
    body => { answer = JSON.stringify(body.messages.at(-1)); return finishSteps(body.messages as never) ?? "Fine."; }, ...Array.from({ length: 4 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Fine.")], part: [] }, { limit: 0 });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await w.ended(ref);
  assert.match(answer, /You withdrew this task/u);
  assert.equal((await w.subtasks().list(ref))[0]!.state, "cancelled");
  const { boards } = w.adapter.collaboration!, { node_id } = (await w.parts())[0]!;
  assert.equal((await boards!.read(boards!.handouts.session(w.session.session_id)!.board!)).find(node => node.node_id === node_id)!.ended_by_person, undefined);
  assert.deepEqual(w.failures, []);
});

test("a part is started the way its round was: its choices, on the model the person left it on, without what that call alone was told", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [async () => { await until(() => ref); await w.adapter.control(ref!, { kind: "switch-model", provider_id: "other", model_id: "second" }); return step; }, () => handOut(), () => "Handed out."], part: [() => "All right."] });
  let ref: AgentRunRef | undefined;
  w.asks({ auto_skills: false, budget: { max_total_tokens: 50_000 } });
  w.holds({ round_instructions: [internalPrompt("system:agent-host", "round.scheduled", "THIS_IS_THE_SCHEDULE")] });
  ({ ref } = await w.start("WRITE_THE_REPORT"));
  await w.ended(ref);
  const { part_id } = (await w.parts())[0]!;
  await until(async () => (await w.rounds(part_id))[0]?.ended_at);
  const [parent] = await w.rounds(), [part] = await w.rounds(part_id);
  assert.deepEqual([part!.frozen.provider_id, part!.frozen.model_id], ["other", "second"]);
  assert.deepEqual([part!.frozen.auto_skills, part!.frozen.budget], [false, parent!.frozen.budget]);
  assert.match(JSON.stringify(w.seen.parent[0]), /THIS_IS_THE_SCHEDULE/u);
  assert.doesNotMatch(JSON.stringify(w.seen.part[0]), /THIS_IS_THE_SCHEDULE/u);
});

for (const how of ["works", "asks", "waits for its turn"] as const) test(`S-agent-handout putting a conversation away ends a part of it that ${how} first, and nothing starts`, { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out."], part: [how === "asks" ? () => ({ name: "ask-user", input: { purpose: "person", why: "Which month counts?" } }) : async () => { await held.promise; return "Too late."; }] }, { limit: how === "waits for its turn" ? 0 : 3 });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await w.ended(ref);
  const { part_id, node_id } = (await w.parts())[0]!;
  if (how === "works") await until(() => w.seen.part.length);
  if (how === "asks") await until(async () => (await w.rounds(part_id))[0]?.awaiting_input.length);
  await w.dispatches.end(w.session.session_id, { beforeEffect: async () => {}, assertCurrent: () => {} });
  await w.adapter.sessionLifecycle!.archive(w.session);
  const { boards } = w.adapter.collaboration!, cells = async () => boards!.read(boards!.handouts.session(w.session.session_id)!.board!);
  await until(async () => (await cells()).find(node => node.node_id === node_id)!.state === "cancelled" && (await w.rounds(part_id)).every(round => round.ended_at));
  const rounds = await w.rounds(part_id);
  assert.deepEqual(rounds.map(round => round.phase), how === "waits for its turn" ? [] : ["stopped"]);
  if (how === "asks") assert.deepEqual((await w.subtasks().conversation!(ref, part_id)).questions, [], "nobody is asked any more");
  assert.deepEqual([w.slots.reserved(part_id), w.slots.waiting(part_id)], [false, false]);
  assert.equal((await w.rounds()).length, 1);
  assert.deepEqual(w.failures, []);
});

test("S-agent-handout what was handed out before the conversation went on in a fresh session is called back from there", { timeout: 60_000 }, async t => {
  let id = "";
  const codes: Array<string | undefined> = [];
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.", ...Array.from({ length: 5 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready.")], part: [() => "March is right.", () => "April too."] });
  await w.start("WRITE_THE_REPORT");
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
  id = (await w.parts())[0]!.part_id;
  const next = await w.adapter.conversation!.continue!(w.session);
  w.script.parent.splice(0, Infinity, () => ({ name: "board-open", input: { id: "again", title: "Again", onFailure: "block-for-human" } }), () => ({ name: "follow-up-delegated-work", input: { work_id: id, text: "April is missing." } }),
    body => { codes.push(refused(body)); return "Sent back."; }, ...Array.from({ length: 5 }, () => (body: Body) => { assert.match(said(body), /April too/u); return finishSteps(body.messages as never) ?? "Done."; }));
  await w.start("WRITE_THE_REPORT with April.", next);
  await until(async () => { const all = await w.rounds(next.session_id); return all.length === 2 && all[1]!.ended_at; });
  assert.deepEqual(codes, [undefined]);
  assert.deepEqual((await w.rounds(id)).map(round => round.phase), ["completed", "completed"]);
  assert.deepEqual(w.failures, []);
});

test("a part is its conversation's in the project's list: its files count there, and its own conversation is never named as another at work on them", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(undefined, "CHECK_THE_FIGURES in draft.md first."), () => "Handed out."], part: [async () => { await held.promise; return "All right."; }] });
  const { ref, frozen } = await w.start("WRITE_THE_REPORT");
  await w.ended(ref);
  await until(() => w.seen.part.length);
  const probe = { directory: frozen.directory!.canonical_path, text: "Edit draft.md" }, { items } = await w.adapter.projectBoard!.read(OWNER.project_id);
  assert.deepEqual(items.map(item => item.session_id), [w.session.session_id]);
  assert.deepEqual((await w.adapter.projectBoard!.read(OWNER.project_id, { ...probe, session_id: w.session.session_id })).overlaps, []);
  assert.deepEqual((await w.adapter.projectBoard!.read(OWNER.project_id, probe)).overlaps.map(({ conversation, paths }) => [conversation.session_id, paths]), [[w.session.session_id, ["draft.md"]]], "another conversation is still warned");
});

test("S-agent-handout a part the person stops while its round is just being started stays stopped", { timeout: 60_000 }, async t => {
  let id = "", stops = 0;
  const codes: Array<string | undefined> = [], held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.", () => ({ name: "follow-up-delegated-work", input: { work_id: id, text: "Go on." } }), body => { codes.push(refused(body)); return "I go on without it."; },
    ...Array.from({ length: 3 }, () => (body: Body) => finishSteps(body.messages as never) ?? "I go on without it.")], part: [async () => { await held.promise; return "Too late."; }] }, { limit: 0 });
  const { ref: from } = await w.start("WRITE_THE_REPORT");
  await w.ended(from);
  id = (await w.parts())[0]!.part_id;
  // Its turn comes, and the person's stop lands while the start is still on its way back.
  const { host } = w.dispatches as unknown as { host: AgentHost }, start = host.start.bind(host);
  t.mock.method(host, "start", async (...args: Parameters<AgentHost["start"]>) => {
    const handle = await start(...args);
    if (handle.ref.session_id === id) { stops++; await stopPart(w, from, id); }
    return handle;
  });
  w.allow(3);
  await until(async () => w.answers.length);
  assert.equal((await w.rounds()).length, 1, "it wakes nobody");
  await w.start("WRITE_THE_REPORT and close it.");
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
  assert.deepEqual([stops, codes, (await w.rounds(id)).map(round => round.phase)], [1, ["agent.handout_invalid"], ["stopped"]]);
  assert.equal((await w.subtasks().list(from)).find(one => one.subagent_id === id)!.state, "cancelled");
});

test("S-agent-handout a follow-up that cannot start takes nothing from what the part did before: that stands, and it can be called back again", { timeout: 60_000 }, async t => {
  let id = "";
  const codes: Array<string | undefined> = [], back = (text: string) => ({ name: "follow-up-delegated-work", input: { work_id: id, text } });
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.",
    () => { w.allow(0); return back("April is missing."); }, body => { codes.push(refused(body)); return "Sent back."; },
    body => { assert.match(said(body), /Figures[^}]*follow-up-not-started/u); return { name: "check-delegated-work", input: {} }; },
    body => { assert.match(JSON.stringify(body.messages.at(-1)), /completed[^}]*March is right|March is right[^}]*completed/u); w.choose(true); return back("April, please."); }, body => { codes.push(refused(body)); return "Sent back again."; },
    ...Array.from({ length: 4 }, () => (body: Body) => { assert.match(said(body), /April too/u); return finishSteps(body.messages as never) ?? "The report is ready."; })],
    part: [() => "March is right.", () => "April too."] });
  const { ref: from } = await w.start("WRITE_THE_REPORT");
  id = (await until(async () => (await w.parts())[0]))!.part_id;
  await until(() => w.slots.waiting(id));
  w.choose(false); w.allow(3);
  await until(async () => { const all = await w.rounds(); return all.length === 4 && all[3]!.ended_at; });
  assert.deepEqual(codes, [undefined, undefined]);
  assert.equal((await w.subtasks().list(from)).find(one => one.subagent_id === id)!.state, "completed");
  assert.equal(w.failures.length, 1, "it is logged");
});

test("S-agent-handout a part whose permission ended while it waited for its turn is shown as one to check, and the person can stop it", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out."], part: [] }, { limit: 0 });
  const { ref: from } = await w.start("WRITE_THE_REPORT");
  await w.ended(from);
  const id = (await w.parts())[0]!.part_id, shown = async () => (await w.subtasks().list(from)).find(one => one.subagent_id === id)!;
  assert.deepEqual([(await shown()).state, (await shown()).queued], ["running", true]);
  await w.adapter.delegations!.endSessionWork(OWNER, id, { beforeEffect: async () => {}, assertCurrent: () => {} });
  w.allow(3);
  await until(() => w.failures.length);
  assert.deepEqual([(await shown()).state, (await shown()).queued], ["reconcile-required", undefined]);
  await stopPart(w, from, id);
  assert.deepEqual([(await shown()).state, (await w.rounds(id)).length], ["cancelled", 0]);
});

test("S-agent-handout S-agent-works C-09 no round of a part starts by itself once the work it is for was taken back: not one in line, called back or going on, and the person's own does", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  let working = false;
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out."], part: [() => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES: find the sources", idempotencyKey: "sources", background: true } } }),
    ...Array.from({ length: 4 }, () => async (body: Body) => {
      if (!body.tools!.some(tool => tool.name === "delegate-work")) { working = true; await held.promise; return "Sources listed."; }
      if (!said(body).includes("Just March")) return "The helper is looking.";
      return said(body).includes("CHECK_THE_FIGURES of March") ? "March is right." : { name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES of March", idempotencyKey: "march", background: true } } };
    })] });
  const { ref: from } = await w.start("WRITE_THE_REPORT");
  await w.ended(from);
  const id = (await w.parts())[0]!.part_id;
  await until(async () => working && (await w.rounds(id))[0]?.ended_at);
  assert.deepEqual(w.worked, [from], "asked for the round that handed it out");
  w.takeBack(); held.resolve();
  await until(() => w.worked.length === 2);
  await until(async () => (await w.adapter.collaboration!.read(OWNER.project_id, id))[0]?.continuation?.reason?.code === "agent.continuation_stopped");
  assert.equal((await w.rounds(id)).length, 1);
  const shown = (await w.subtasks().list(from)).find(one => one.subagent_id === id)!;
  assert.equal((await w.subtasks().command!(from, id, { kind: "continue", child_run: shown.child_run!, request_id: "go-on", text: "Just March." }, { actor_id: OWNER.actor_id, original_text: "Just March.", execution: {} })).state, "applied");
  await until(async () => (await w.rounds(id))[2]?.ended_at);
  assert.equal(w.worked.length, 2, "what they start themselves is theirs, and goes on by itself when its helper is back");
  assert.equal((await w.dispatches.parts(w.session.session_id))[0]!.works_for, undefined);
});

test("S-agent-handout S-agent-works C-09 a part that waited for its turn while the work was taken back never runs", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.", ...Array.from({ length: 4 }, () => (body: Body) => finishSteps(body.messages as never) ?? "I stop here.")], part: [] }, { limit: 0 });
  const { ref: from } = await w.start("WRITE_THE_REPORT");
  await w.ended(from);
  const id = (await w.parts())[0]!.part_id;
  w.takeBack(); w.allow(3);
  await until(async () => (await w.subtasks().list(from)).find(one => one.subagent_id === id)?.state === "failed");
  assert.deepEqual([(await w.rounds(id)).length, w.seen.part.length, (await w.subtasks().list(from))[0]!.error_code], [0, 0, "agent.delegation_ended"]);
});

test("what a helper asks while a role is still at work for the same step is told to the conversation once, and the role's result still comes back", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const heard: boolean[] = [], asks = (body: Body) => /subtask-questions[^]*Which month/u.test(said(body));
  const w = await world(t, { parent: [() => step, () => handOut(), () => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES: find the month", idempotencyKey: "month", background: true } } }), () => "Both are out.",
    ...Array.from({ length: 8 }, () => (body: Body) => { heard.push(asks(body)); return "I do not know that."; })],
    part: Array.from({ length: 6 }, () => async (body: Body) => {
      if (said(body).includes("find the month")) return { name: "ask-user", input: { purpose: "information", why: "Which month?" } };
      await held.promise; return "Two figures have no source.";
    }) });
  await w.start("WRITE_THE_REPORT");
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
  assert.deepEqual(heard, [true]);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal((await w.rounds()).length, 2, "and not again while nobody has answered it");
  held.resolve();
  await until(async () => { const all = await w.rounds(); return all.length === 3 && all[2]!.ended_at; });
  assert.match(said(w.seen.parent.at(-1)!), /Two figures have no source/u);
  assert.deepEqual(w.failures, []);
});

test("what a helper asks that only the person may answer wakes no round, while a role is still at work beside it", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  let asked = false;
  const w = await world(t, { parent: [() => step, () => handOut(), () => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES: find the months", idempotencyKey: "months", background: true } } }), () => "Both are out.",
    ...Array.from({ length: 8 }, () => () => "Nothing new.")],
    part: Array.from({ length: 6 }, () => async (body: Body) => {
      if (said(body).includes("find the months")) { asked = true; return { name: "ask-user", input: { purpose: "information", why: "Which months?", questions: [{ id: "months", type: "choice", multiple: true, prompt: "Which months?", options: [{ label: "March" }, { label: "April" }] }] } }; }
      await held.promise; return "Two figures have no source.";
    }) });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await until(async () => asked && (await w.subtasks().list(ref)).length === 2);
  const helper = async () => (await w.subtasks().list(ref)).find(one => one.subagent_id.startsWith("sub-"))!;
  await until(async () => (await w.subtasks().conversation!(ref, (await helper()).subagent_id)).questions.length === 1);
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal((await w.rounds()).length, 1, "it is on the helper's own card, and no round is begun for it");
  held.resolve();
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal((await w.rounds()).length, 2);
});

test("what a helper asks is still to come after a round the person started in a mode that uses no helpers: only what a round was told is taken as heard", { timeout: 60_000 }, async t => {
  const role = Promise.withResolvers<void>(), helper = Promise.withResolvers<void>(), heard: boolean[] = [];
  t.after(() => role.resolve());
  const hears = (body: Body) => { heard.push(/subtask-questions[^]*Which month/u.test(said(body))); return "I do not know that."; };
  const w = await world(t, { parent: [() => step, () => handOut(), () => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES: find the month", idempotencyKey: "month", background: true } } }), () => "Both are out.", hears, hears],
    part: Array.from({ length: 4 }, () => async (body: Body) => {
      if (!said(body).includes("find the month")) { await role.promise; return "Two figures have no source."; }
      await helper.promise; return { name: "ask-user", input: { purpose: "information", why: "Which month?" } };
    }) });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await w.ended(ref);
  // It may start no round by itself while the question comes in, so the person's is the first.
  w.letStart(false); helper.resolve();
  const asked = await until(async () => (await w.subtasks().list(ref)).find(one => one.subagent_id.startsWith("sub-")));
  await until(async () => (await w.subtasks().conversation!(ref, asked.subagent_id)).questions.length);
  w.asks({ role_id: "talker" });
  await w.ended((await w.start("WRITE_THE_REPORT: let us talk first.")).ref);
  w.asks({});
  await w.ended((await w.start("WRITE_THE_REPORT now.")).ref);
  assert.deepEqual(heard, [false, true]);
});

test("a round reads the past of its conversation for nothing when it waits for nobody: it asks only what its helpers ask now", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.", ...Array.from({ length: 6 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready.")], part: [() => "All are right."] });
  await w.start("WRITE_THE_REPORT");
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
  const { boards } = w.adapter.collaboration!, returned = t.mock.method(boards!, "returned"), asking = t.mock.method(boards!, "asking");
  await w.ended((await w.start("WRITE_THE_REPORT once more.")).ref);
  assert.deepEqual([returned.mock.callCount(), asking.mock.callCount()], [0, 1]);
});

test("roles that cannot be read cost a plugin's round that list alone: it is told so, and what it was told of them before stands", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => "Ready.", () => "Still ready."], part: [] });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  assert.match(said(w.seen.parent[0]!), /given:roles/u);
  w.holds({ roles: () => { throw new Error("The characters cannot be read"); } });
  assert.equal((await w.ended((await w.start("WRITE_THE_REPORT again.")).ref)).phase, "completed");
  const told = said(w.seen.parent.at(-1)!);
  assert.match(told, /given:roles:unread.{0,600}told_before[^a-z]+stands/u);
  assert.doesNotMatch(told, /Nothing is given under this name now/u);
});

const unreadable = () => ({ name: "ask-user", input: { purpose: 7, questions: "none" } });
const stands = async (w: Awaited<ReturnType<typeof world>>) => { const boards = w.adapter.collaboration!.boards!; return (await boards.read(boards.handouts.session(w.session.session_id)!.board!)).filter(node => node.node_id.startsWith("p-")).map(({ state }) => state); };
for (const how of ["the app is closed", "its plugin goes to sleep", "its plugin's grant ends while the conversation stays", "the Host itself stops its round"] as const) test(`S-agent-handout a part that is cut off as ${how} did not get done: the conversation that waits for it is told so, and can call it back`, { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>(), grant = new AbortController(), codes: Array<string | undefined> = [];
  t.after(() => held.resolve());
  let id = "";
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.", body => { assert.match(said(body), /Figures[^}]*failed/u, "what became of it"); return { name: "follow-up-delegated-work", input: { work_id: id, text: "Go on." } }; },
    body => { codes.push(refused(body)); return "Asked again."; }, ...Array.from({ length: 5 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready.")],
    part: how === "the Host itself stops its round" ? [unreadable, unreadable, () => "March is right."] : [async () => { await held.promise; return "Too late."; }, () => "March is right."] });
  if (how.includes("grant ends")) w.holds({ revocationSignal: grant.signal });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  id = (await w.parts())[0]!.part_id;
  await until(() => w.seen.part.length);
  w.holds({});
  if (how === "the app is closed") await w.restart();
  if (how === "its plugin goes to sleep") { w.stopPlugin(true); await until(async () => (await w.rounds(id))[0]?.ended_at); await w.startPlugin(); }
  if (how.includes("grant ends")) grant.abort(new Error("taken back"));
  await until(async () => (await stands(w))[0] === "failed");
  await until(async () => codes.length && (await w.rounds(id))[1]?.ended_at && (await stands(w))[1] === "succeeded");
  assert.deepEqual([codes, (await w.rounds(id))[1]!.phase, await stands(w)], [[undefined], "completed", ["failed", "succeeded"]]);
  assert.deepEqual((await w.adapter.conversationBoard!.read(w.session)).tasks.filter(task => task.parent).map(task => task.title), ["Figures", "Figures"], "called back, it goes by its own name");
});

test("S-agent-handout a part whose round was stopped, with nobody left to say so, is stopped and not taken for one that did not get done", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out."], part: [async () => { await held.promise; return "Too late."; }] });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  const [part] = await w.parts();
  await until(() => w.seen.part.length);
  await w.adapter.control((await w.rounds(part!.part_id))[0]!.ref, { kind: "stop" });
  await until(async () => (await stands(w))[0] === "cancelled");
});

test("a plugin is kept up for as long as a round of a conversation of its own is on, whoever began it, and a part's round like any", { timeout: 60_000 }, async t => {
  const go = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  t.after(() => { go.resolve(); held.resolve(); });
  const w = await world(t, { parent: [() => step, () => handOut(), async () => { await go.promise; return "Handed out."; }, ...Array.from({ length: 4 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready.")], part: [async () => { await held.promise; return "March is right."; }] });
  const { ref } = await w.start("WRITE_THE_REPORT"), kept = () => w.taker.kept.get(OWNER.plugin_id);
  await until(() => w.seen.parent.length === 3 && w.seen.part.length === 1);
  assert.equal(kept(), 2);
  go.resolve();
  await w.ended(ref);
  await until(() => kept() === 1);
  held.resolve();
  await until(async () => (await w.rounds())[1]?.ended_at);
  await until(() => kept() === 0);
});

test("S-agent-handout a plugin is kept up for as long as a helper of a round of its own is at work, also once the round is over, and let go then", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>(), kept = () => w.taker.kept.get(OWNER.plugin_id) ?? 0;
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES of March.", idempotencyKey: "March", background: true } } }), () => "Sent off.", ...Array.from({ length: 4 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready.")],
    part: [async () => { await held.promise; return "March is right."; }] });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  await until(() => w.seen.part.length);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(kept(), 1);
  held.resolve();
  await until(async () => (await w.rounds())[1]?.ended_at);
  await until(() => kept() === 0);
  assert.deepEqual(w.failures, []);
});

function withWorkingHelper(t: import("node:test").TestContext, work: Promise<void>) {
  return world(t, {
    parent: [() => step, () => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES of March.", idempotencyKey: "March", background: true } } }), () => "Handed out."],
    part: [async () => { await work; return "March is right."; }],
  });
}

for (const when of ["watching", "still subscribing", "read fails"] as const)
  test(`S-agent-handout a helper holds the plugin until the Host closes or its observation fails: ${when}`, { timeout: 60_000 }, async t => {
    const work = Promise.withResolvers<void>(), listen = Promise.withResolvers<void>(), watching = Promise.withResolvers<void>();
    t.after(() => { work.resolve(); listen.resolve(); });
    const w = await withWorkingHelper(t, work.promise);
    const kept = () => w.taker.kept.get(OWNER.plugin_id) ?? 0;
    const port = w.adapter.subagents!, subscribe = port.subscribe!.bind(port);
    const failure = new Error("Cannot read the child session");
    let removed = 0, reads = 0, notify: () => void;
    const list = port.list.bind(port);
    port.list = run => { reads++; return list(run); };
    port.subscribe = async (run, changed) => {
      notify = changed;
      const off = await subscribe(run, changed);
      watching.resolve();
      if (when === "still subscribing") await listen.promise;
      if (when === "read fails") {
        const list = port.list;
        port.list = async () => { port.list = list; throw failure; };
      }
      return () => { removed++; off(); };
    };
    await w.ended((await w.start("WRITE_THE_REPORT")).ref);
    await until(() => w.seen.part.length);
    await watching.promise;
    if (when !== "read fails") {
      assert.equal(kept(), 1);
      await w.restart();
      assert.equal(kept(), 0);
      const before = reads;
      notify!();
      assert.equal(reads, before, "a late event must not start a read on the closed Host");
      listen.resolve();
    }
    await until(() => removed === 1 && kept() === 0);
    assert.deepEqual(w.failures, when === "read fails" ? [failure] : []);
  });

for (const when of ["at the start of", "during", "after"] as const)
  test(`S-agent-handout a parent read returning ${when} close cannot open the helper ledger or subscribe to it`, { timeout: 60_000 }, async t => {
    const resume = Promise.withResolvers<void>(), work = Promise.withResolvers<void>();
    t.after(() => { resume.resolve(); work.resolve(); });
    const w = await withWorkingHelper(t, work.promise);
    const { ref } = await w.start("WRITE_THE_REPORT");
    await w.ended(ref);
    await until(() => w.seen.part.length);
    const old = w.adapter, read = old.read.bind(old), port = old.subagents!;
    const off = await port.subscribe!(ref, () => { if (when === "during") resume.resolve(); });
    let waiting = 0;
    old.read = async run => {
      const value = await read(run);
      waiting++;
      await resume.promise;
      return value;
    };
    const checks = Promise.allSettled([port.list(ref), port.subscribe!(ref, () => assert.fail("no subscription on a closed Host"))]);
    old.read = read;
    await until(() => waiting === 2);
    const closing = w.restart();
    if (when === "at the start of") resume.resolve();
    if (when === "after") { await closing; resume.resolve(); }
    const results = await checks;
    off();
    await closing;
    assert.deepEqual(results.map(one => one.status === "rejected" ? one.reason.code : "attached"), ["agent.runtime_closed", "agent.runtime_closed"]);
    assert.deepEqual(w.failures, []);
  });

test("a place in line is not lost to a round that never had one", () => {
  const granted: string[] = [], slots = new DispatchSlots({ apart: run => run(), limit: () => 1, onLimit: () => () => {}, changed: () => {}, failures: { failed: (_key, error) => { throw error; }, worked: () => {} } });
  slots.reserve("first");
  slots.wait("part", { grant: () => { granted.push("part"); } });
  // The person's own round there, seen because the board above changed.
  for (const phase of ["running", "completed"] as const) slots.phase("part", "theirs", phase);
  assert.equal(slots.waiting("part"), true);
  slots.forget("first");
  assert.deepEqual(granted, ["part"]);
  slots.close();
});
