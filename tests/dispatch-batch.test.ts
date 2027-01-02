/**
 * What one round handed out comes back together (AEG-04, specs/work-line/contract-design.md §9): the conversation goes on once when all of it is back, to
 * roles and to helpers of the runtime's alike, and earlier only for a reason of its own. What failed there and was done another way keeps nothing open.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import type { AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { sessionSubagentExecution } from "@molis-ai/molis-work-service-agent-host";
import { boardReport, finishSteps } from "./fixtures/board-report.js";
import { handOut, OWNER, said, step, world, type Body, type Call } from "./fixtures/dispatch-world.js";
import { MAKER } from "./fixtures/work-taker.js";
import { goOnNow } from "../horizontal/agent-host/dist/rounds/going-on.js";

installHostUiText();

async function until<T>(read: () => Promise<T> | T, what: string): Promise<NonNullable<T>> {
  for (const end = Date.now() + 40_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 20))) { const value = await read(); if (value) return value as NonNullable<T>; }
  throw new Error(`Expected ${what} not reached`);
}
type World = Awaited<ReturnType<typeof world>>;
const toRole = (month: string) => handOut("personal:checker", `CHECK_THE_FIGURES of ${month}.`);
const toHelper = (month: string): Call => ({ name: "delegate-work", input: { subagent: { instruction: `CHECK_THE_FIGURES of ${month}.`, idempotencyKey: month, background: true } } });
/** A round that reads its board and writes down as failed what a helper came back without, one call at a time; then it says its words. */
const writesDownFailed = () => { let written = false; return (body: Body) => { const next = written ? undefined : finishSteps(body.messages as never) as Call | undefined; if (next?.name !== "board-report") return next; written = true; return { ...next, input: { ...next.input, state: "failed" } }; }; };
const finishes = (n = 8) => Array.from({ length: n }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready.");

/** March and May are checked by whoever they are handed to, each until it is let go, and `May` fails when it is told to. */
function checkers(t: TestContext) {
  const march = Promise.withResolvers<void>(), may = Promise.withResolvers<"right" | "broken">();
  t.after(() => { march.resolve(); may.resolve("right"); });
  const part = Array.from({ length: 8 }, () => async (body: Body) => {
    if (said(body).includes("of March")) { await march.promise; return "March is right."; }
    if (await may.promise === "broken") throw new Error("model gone");
    return "May is right.";
  });
  return { march, may, part };
}
const wait = async (w: World) => (await w.adapter.collaboration!.read(OWNER.project_id, w.session.session_id))[0];
/** What was handed out from the step the conversation holds, and is back: a role's step is done, a helper's that was not reported is the conversation's again. */
const back = async (w: World) => (await w.adapter.conversationBoard!.read(w.session)).tasks.filter(task => task.parent && (task.state === "done" || task.returned_by)).length;
/** What the round that goes on from a wait is told of it: how it stands, whether the person had it go on, and each thing waited for. */
const factsOf = (body: Body) => {
  const all = body.messages.flatMap(({ content }) => typeof content === "string" ? [...content.matchAll(/^\{"source":"wait".*\}$/gmu)] : []);
  const { state, continued_by_person, conditions } = JSON.parse(all.at(-1)![0]) as { state: string; continued_by_person?: true; conditions: Array<{ status: string }> };
  return { state, pressed: continued_by_person === true, seen: conditions.map(one => one.status) };
};
/** The person says yes to each card as it comes. */
const allows = async (w: World, n: number) => { for (let left = n; left; left--) { const { review_id, reference } = await until(() => w.queue.list(OWNER.project_id, "pending")[0], "the card"); await w.queue.respond({ review_id, version: reference.version, decision: "approve", actor_id: OWNER.actor_id } as never); } };
/** It goes on waiting: read for as long as what would have it go on takes, which for the runtime's own wait is until it has gathered what comes close together. */
const staysWaiting = async (w: World) => { for (const end = Date.now() + 2_000; Date.now() < end;) { const now = await wait(w); assert.deepEqual([now?.wait?.state, now?.continuation?.state], ["waiting", "armed"]); await new Promise(resolve => setTimeout(resolve, 20)); } };
/** Deterministic convergence: wait until no open wait or armed/eligible/claimed continuation remains on `sessionId`, then yield one turn. */
const settled = async (w: World, sessionId = w.session.session_id) => {
  await until(async () => (await w.adapter.collaboration!.read(OWNER.project_id, sessionId))
    .every(one => one.wait?.state !== "waiting" && !["armed", "eligible", "claimed"].includes(one.continuation?.state ?? "")), "no pending wait or continuation");
  await new Promise(resolve => setImmediate(resolve));
};

for (const [what, first, second] of [["two roles", toRole, toRole], ["two helpers", toHelper, toHelper], ["a helper and a role", toHelper, toRole], ["a role and a helper", toRole, toHelper]] as const)
  test(`what one round handed to ${what} comes back together: the first to be back starts nothing, and one round is told of both`, { timeout: 60_000 }, async t => {
    const { march, may, part } = checkers(t);
    const w = await world(t, { parent: [() => step, () => first("March"), () => second("May"), () => "Handed out.", ...finishes()], part });
    await w.ended((await w.start("WRITE_THE_REPORT")).ref);
    await until(() => w.seen.part.length === 2, "both at work");
    march.resolve();
    await until(async () => await back(w) === 1, "March back");
    await staysWaiting(w);
    assert.equal((await w.rounds()).length, 1);
    const before = w.seen.parent.length;
    may.resolve("right");
    await until(async () => (await w.rounds())[1]?.ended_at, "the round that goes on");
    assert.match(said(w.seen.parent[before]!), /March is right[^]*May is right|May is right[^]*March is right/u);
    assert.doesNotMatch(said(w.seen.parent[before]!), /status\\*":\\*"pending/u, "and of none as still at work");
    assert.equal((await w.rounds()).length, 2);
    assert.deepEqual(w.failures, []);
  });

// One that waits for the person holds nothing back, so what the stop left is asked about before it is done: nothing is there yet, and it still comes back.
for (const waits of ["asks the person", "asks for their yes"] as const)
  test(`the person stops the role's part, and the helper of the same round, which ${waits} meanwhile, still has the conversation go on once it is back`, { timeout: 90_000 }, async t => {
    const march = Promise.withResolvers<void>(), may = Promise.withResolvers<void>(), asks = waits === "asks the person";
    t.after(() => { march.resolve(); may.resolve(); });
    let asked = false;
    const w = await world(t, { parent: [() => step, () => toRole("March"), () => toHelper("May"), () => "Handed out.", ...finishes(12)], part: Array.from({ length: 8 }, () => async (body: Body) => {
      if (said(body).includes("of March")) { await march.promise; return "March is right."; }
      await may.promise;
      if (asked) return "May is right.";
      asked = true;
      return asks ? { name: "ask-user", input: { purpose: "person", why: "Which May?" } } : { name: "write", input: { path: "may.txt", text: "May" } };
    }) });
    const { ref } = await w.start("WRITE_THE_REPORT");
    await w.ended(ref);
    await until(() => w.seen.part.length === 2, "both at work");
    const { part_id } = (await w.parts())[0]!, shown = async () => w.subtasks().list(ref), role = (await shown()).find(one => one.subagent_id === part_id)!;
    may.resolve();
    const helper = await until(async () => (await shown()).find(one => one.subagent_id !== part_id && (asks ? asked && one.child_run : w.queue.list(OWNER.project_id, "pending").length)), "the helper waiting for them");
    await w.subtasks().command!(ref, part_id, { kind: "stop", child_run: role.child_run!, request_id: "stop-it" }, { actor_id: OWNER.actor_id, by_person: true, execution: {} });
    const stands = async () => (await wait(w))?.continuation?.reason?.code;
    await until(() => w.answers.length, "it to be asked about");
    assert.deepEqual([w.answers.at(-1), await stands()], [{ later: { code: "agent.handout_changed" } }, undefined], "the helper is still to come");
    assert.equal((await w.rounds()).length, 1);
    if (asks) {
      const [question] = (await until(async () => { const talk = await w.adapter.subagents!.conversation!(ref, helper.subagent_id); return talk?.questions?.length ? talk : undefined; }, "its question")).questions!;
      await w.adapter.subagents!.command!(ref, helper.subagent_id, { kind: "answer", child_run: helper.child_run!, request_id: "says", pending_id: question!.pending_id, pending_revision: question!.pending_revision!, text: "This year's" }, { actor_id: OWNER.actor_id, original_text: "This year's", execution: {} });
    } else await allows(w, 1);
    const before = w.seen.parent.length;
    await until(async () => (await w.rounds())[1]?.ended_at, "the round that goes on");
    assert.match(said(w.seen.parent[before]!), /May is right/u);
    assert.equal((await w.rounds()).length, 2);
    assert.deepEqual(w.failures, []);
  });

test("the person stops the role's part and then the helper of the same round that asked them something: with nothing left to come, the conversation is theirs and does not read as at work", { timeout: 60_000 }, async t => {
  const march = Promise.withResolvers<void>();
  t.after(() => march.resolve());
  const w = await world(t, { parent: [() => step, () => toRole("March"), () => toHelper("May"), () => "Handed out.", ...finishes()], part: Array.from({ length: 4 }, () => async (body: Body) => {
    if (said(body).includes("of March")) { await march.promise; return "March is right."; }
    return { name: "ask-user", input: { purpose: "person", why: "Which May?" } };
  }) });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await w.ended(ref);
  const { part_id } = (await w.parts())[0]!, all = async () => w.subtasks().list(ref), stands = async () => (await w.dispatches.standing(await w.dispatches.own(w.session.session_id))).state;
  await until(async () => (await w.adapter.subagents!.conversation!(ref, (await all()).find(one => one.subagent_id !== part_id)!.subagent_id))?.questions?.length, "its question");
  const stop = async (role: boolean) => { const one = (await all()).find(one => (one.subagent_id === part_id) === role)!; await w.subtasks().command!(ref, one.subagent_id, { kind: "stop", child_run: one.child_run!, request_id: `stop-${role}` }, { actor_id: OWNER.actor_id, by_person: true, execution: {} }); };
  await stop(true);
  await until(() => w.answers.length, "it to be asked about");
  assert.deepEqual([w.answers.at(-1), await stands()], [{ later: { code: "agent.handout_changed" } }, "waiting"]);
  await stop(false);
  await until(async () => await stands() === "waiting-person", "it to be theirs");
  assert.deepEqual([w.answers.at(-1), (await w.rounds()).length, w.failures], [{ refused: { code: "agent.stopped_by_person" } }, 1, []]);
});

// Each step of the conversation waits for its own: what is open under one says nothing of what the person stopped under another.
for (const [stopped, other] of [["March", "May"], ["May", "March"]] as const) for (const then of ["comes back", "fails"] as const)
  test(`two steps, each with one part of its own round: the person stops the ${stopped === "March" ? "first" : "second"}, the other one ${then}, and the conversation goes on once with that, with nobody told that something waits for them`, { timeout: 60_000 }, async t => {
    const gates = { March: Promise.withResolvers<void>(), May: Promise.withResolvers<void>() };
    t.after(() => { gates.March.resolve(); gates.May.resolve(); });
    const w = await world(t, { parent: [() => step, () => toRole("March"), () => "Handed out.", () => ({ ...step, input: { ...step.input, id: "may", title: "Check May" } }), () => toRole("May"), () => "That too.", ...finishes()],
      part: Array.from({ length: 6 }, () => async (body: Body) => { const month = said(body).includes("of March") ? "March" : "May"; await gates[month].promise; if (then === "fails") throw new Error("model gone"); return `${month} is right.`; }) });
    const first = await w.start("WRITE_THE_REPORT");
    await w.ended(first.ref);
    const second = await w.start("WRITE_THE_REPORT and check May.");
    await w.ended(second.ref);
    await until(() => w.seen.part.length === 2, "both at work");
    const from = stopped === "March" ? first.ref : second.ref, all = await w.parts(), { part_id } = all[stopped === "March" ? 0 : 1]!;
    const shown = (await w.subtasks().list(from)).find(one => one.subagent_id === part_id)!;
    await w.subtasks().command!(from, part_id, { kind: "stop", child_run: shown.child_run!, request_id: "stop-it" }, { actor_id: OWNER.actor_id, by_person: true, execution: {} });
    await until(() => w.answers.length, "it to be asked about");
    assert.deepEqual(w.answers, [{ refused: { code: "agent.stopped_by_person" } }], "that step waits for nothing more");
    const before = w.seen.parent.length;
    gates[other].resolve();
    await until(async () => (await w.rounds())[2]?.ended_at, "the round that goes on");
    assert.match(said(w.seen.parent[before]!), then === "fails" ? /Figures[^}]*failed/u : new RegExp(`${other} is right`, "u"));
    await until(async () => (await w.adapter.collaboration!.read(OWNER.project_id, w.session.session_id))
      .every(one => one.wait?.state !== "waiting" && one.continuation?.state !== "armed" && one.continuation?.state !== "claimed"), "no pending wait or armed continuation");
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([(await w.rounds()).length, w.answers.filter(answer => "refused" in answer && answer.refused.code !== "agent.stopped_by_person"), w.toldEver.filter(([, what]) => what === "held"), w.failures], [3, [], [], []]);
  });

test("two steps, each with one part of its own round, and the second is back just as the round for the first begins, which is told of both: the second step still goes on, and nobody is told that something waits for them", { timeout: 60_000 }, async t => {
  const gates = { March: Promise.withResolvers<void>(), May: Promise.withResolvers<void>() };
  t.after(() => { gates.March.resolve(); gates.May.resolve(); });
  const w = await world(t, { parent: [() => step, () => toRole("March"), () => "Handed out.", () => ({ ...step, input: { ...step.input, id: "may", title: "Check May" } }), () => toRole("May"), () => "That too.", ...finishes(12)],
    part: Array.from({ length: 6 }, () => async (body: Body) => { const month = said(body).includes("of March") ? "March" : "May"; await gates[month].promise; return `${month} is right.`; }) });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  await w.ended((await w.start("WRITE_THE_REPORT and check May.")).ref);
  await until(() => w.seen.part.length === 2, "both at work");
  const goOn = w.dispatches.goOn.bind(w.dispatches), before = w.seen.parent.length;
  t.mock.method(w.dispatches, "goOn", async (request: Parameters<typeof goOn>[0]) => { gates.May.resolve(); await until(async () => await back(w) === 2, "May back"); return goOn(request); });
  gates.March.resolve();
  await until(async () => (await w.adapter.conversationBoard!.read(w.session)).tasks.every(task => task.state === "done"), "both steps done");
  assert.match(said(w.seen.parent[before]!), /March is right[^]*May is right|May is right[^]*March is right/u);
  await until(async () => (await w.dispatches.standing(await w.dispatches.own(w.session.session_id))).state === "ended", "nothing left");
  assert.deepEqual([(await w.rounds()).length, w.answers.every(answer => "run" in answer), w.toldEver.filter(([, what]) => what === "held"), w.failures], [4, true, [], []]);
});

const toPlugin = (month: string) => handOut(MAKER, `CHECK_THE_FIGURES of ${month}.`);
for (const [what, first, second] of [["two roles", toRole, toRole], ["two helpers", toHelper, toHelper], ["a helper and a role", toHelper, toRole], ["a role and a helper", toRole, toHelper], ["two of another plugin's", toPlugin, toPlugin]] as const)
  test(`all of it is back, and the conversation goes on, though another one of the Home went on while the first waited for the second: ${what}`, { timeout: 90_000 }, async t => {
    const gates: Record<string, PromiseWithResolvers<void>> = { March: Promise.withResolvers(), May: Promise.withResolvers(), April: Promise.withResolvers() };
    t.after(() => { for (const gate of Object.values(gates)) gate.resolve(); });
    const w = await world(t, { parent: [() => step, () => first("March"), () => second("May"), () => "Handed out.", () => step, () => toHelper("April"), () => "Handed April out.", ...finishes(12)],
      part: Array.from({ length: 8 }, () => async (body: Body) => { const month = ["March", "April", "May"].find(one => said(body).includes(`of ${one}`))!; await gates[month]!.promise; return `${month} is right.`; }) }, { limit: 9, taker: true });
    const cards = first === toPlugin ? allows(w, 2) : undefined;
    await w.ended((await w.start("WRITE_THE_REPORT")).ref);
    await cards;
    await until(() => w.seen.part.length === 2, "both at work");
    const other = await w.host.createSession("prologue", { ...OWNER, title: "Other", role_id: "editor" }, await w.authority());
    await w.ended((await w.host.start("prologue", { ...OWNER, session: other, role_id: "editor", task: "WRITE_THE_REPORT two", action_gateway: true, directory: { canonical_path: w.home, realpath_verified: true } }, await w.authority())).ref);
    await until(() => w.seen.part.length === 3, "April at work");
    gates.March!.resolve();
    await until(async () => await back(w) === 1, "March back");
    await staysWaiting(w);
    gates.April!.resolve();
    await until(async () => (await w.rounds(other.session_id))[1]?.ended_at, "the other conversation going on");
    const before = w.seen.parent.length;
    gates.May!.resolve();
    await until(async () => (await w.rounds())[1]?.ended_at, "the round that goes on");
    assert.match(said(w.seen.parent[before]!), /March is right[^]*May is right|May is right[^]*March is right/u);
    assert.equal((await w.rounds()).length, 2);
    assert.deepEqual(w.failures, []);
  });

for (const [what, first] of [["a role", toRole], ["a helper", toHelper]] as const)
  test(`the app is closed and opened while ${what} is back and a role still waits for its turn: the conversation goes on with both once that one is back too`, { timeout: 90_000 }, async t => {
    const march = Promise.withResolvers<void>();
    t.after(() => march.resolve());
    const w = await world(t, { parent: [() => step, () => first("March"), () => toRole("May"), () => "Handed out.", ...finishes(12)], part: Array.from({ length: 8 }, () => async (body: Body) => { await march.promise; return `${said(body).includes("of May") ? "May" : "March"} is right.`; }) }, { limit: 0 });
    await w.ended((await w.start("WRITE_THE_REPORT")).ref);
    const { part_id: may } = (await w.parts()).at(-1)!;
    await until(() => w.slots.waiting(may), "May in line");
    w.allow(1);
    await until(() => w.seen.part.length, "March at work");
    w.allow(0); march.resolve();
    await until(async () => await back(w) === 1, "March back");
    assert.equal((await w.rounds(may)).length, 0);
    await staysWaiting(w);
    await w.restart();
    await staysWaiting(w);
    w.allow(3);
    const before = w.seen.parent.length;
    await until(async () => (await w.rounds())[1]?.ended_at, "the round that goes on");
    assert.match(said(w.seen.parent[before]!), /March is right[^]*May is right|May is right[^]*March is right/u);
    assert.equal((await w.rounds()).length, 2);
    assert.deepEqual(w.failures, []);
  });

// What a round leaves for looks outside is gone with the app (S-external-checks): the role is held for the person, and the conversation that waits for it with it.
for (const [what, first] of [["a role", toRole], ["a helper", toHelper], ["nothing else", undefined]] as const) for (const then of ["let it go on", "give up what it waited for"] as const)
  test(`a role that waited for something outside as the app closed is held for the person, and once they ${then} the conversation that handed it out goes on, with ${what} back before`, { timeout: 90_000 }, async t => {
    let asked = 0;
    const march = Promise.withResolvers<void>();
    t.after(() => march.resolve());
    const w = await world(t, { parent: [() => step, ...(first ? [() => first("March")] : []), () => toRole("May"), () => "Handed out.", ...finishes(12)],
      part: Array.from({ length: 12 }, () => async (body: Body) => {
        if (!said(body).includes("of May")) { await march.promise; return "March is right."; }
        const next = [{ name: "board-open", input: { id: "file", title: "Wait for it", onFailure: "block-for-human" } }, { name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path: "ready.txt" } }], reason: "The file" } }, "Waiting for the file."][asked++];
        return next ?? "May is right.";
      }) }), { ref } = await w.start("WRITE_THE_REPORT");
    await w.ended(ref);
    march.resolve();
    const may = (await w.parts()).at(-1)!.part_id, theirs = async () => (await w.adapter.collaboration!.read(OWNER.project_id, may))[0]!;
    await until(async () => (await theirs()).wait?.state === "waiting" && (await w.rounds(may))[0]!.ended_at && (!first || await back(w) === 1), "March back and May waiting");
    await w.restart();
    const { wait: held } = await until(async () => { const now = await theirs(); return now.wait?.state === "needs-reconciliation" ? now : undefined; }, "May held");
    const stands = async () => (await w.dispatches.standing(await w.dispatches.own(w.session.session_id))).state;
    await until(async () => await stands() === "waiting-person", "the conversation held with it");
    assert.equal((await w.rounds()).length, 1);
    const before = w.seen.parent.length, on = then === "let it go on";
    await w.adapter.collaboration!.control(OWNER.project_id, { kind: on ? "continue-now" : "cancel-wait", wait_id: held!.wait_id }, OWNER.actor_id);
    if (on) { const shown = (await w.subtasks().list(ref)).find(one => one.subagent_id === may)!; await w.subtasks().command!(ref, may, { kind: "continue", child_run: shown.child_run!, request_id: "on", text: "Go on without it." }, { actor_id: OWNER.actor_id, original_text: "Go on without it.", execution: {} }); }
    // Given up with nothing else to go on from, it is theirs to go on with.
    if (!on && !first) {
      await until(async () => await stands() === "waiting-person"
        && (await w.adapter.collaboration!.read(OWNER.project_id, w.session.session_id))
          .every(one => one.wait?.state !== "waiting" && one.continuation?.state !== "armed" && one.continuation?.state !== "claimed"), "no armed continuation");
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual([(await w.rounds()).length, await stands()], [1, "waiting-person"]);
      await w.start("WRITE_THE_REPORT without it.");
    }
    await until(async () => (await w.rounds())[1]?.ended_at, "the round that goes on");
    assert.match(said(w.seen.parent[before]!), on ? /May is right/u : /Figures[^}]*stopped/u);
    if (first) assert.match(said(w.seen.parent[before]!), /March is right/u);
    await until(async () => (await w.adapter.conversationBoard!.read(w.session)).tasks.find(task => task.title === "Check the figures")?.state === "done", "its step done");
    await until(async () => await stands() === "ended", "nothing held any more");
    assert.deepEqual(w.failures, []);
  });

for (const [who, hand] of [["a role", toRole], ["a helper", toHelper]] as const)
  test(`${who} that failed has the conversation go on at once, while the other is still at work, and the step it was under can still be finished`, { timeout: 60_000 }, async t => {
    const { march, may, part } = checkers(t), writes = writesDownFailed();
    const w = await world(t, { parent: [() => step, () => hand("March"), () => hand("May"), () => "Handed out.", ...Array.from({ length: 3 }, () => (body: Body) => writes(body) ?? "I check May myself."), ...finishes()], part });
    await w.ended((await w.start("WRITE_THE_REPORT")).ref);
    await until(() => w.seen.part.length === 2, "both at work");
    const before = w.seen.parent.length;
    may.resolve("broken");
    await until(async () => (await w.rounds())[1]?.ended_at, "the round told of May");
    assert.deepEqual(factsOf(w.seen.parent[before]!), { state: "failed", pressed: false, seen: ["pending", "failed"] }, "what it is told of the wait");
    assert.equal(w.seen.part.filter(body => said(body).includes("of March")).length, 1, "March is still at it");
    march.resolve();
    // May was checked another way: the step is done, though what was handed out under it failed and nobody put that down.
    await until(async () => (await w.adapter.conversationBoard!.read(w.session)).tasks.find(task => task.title === "Check the figures")?.state === "done", "the step done");
    assert.deepEqual(w.failures, []);
  });

for (const [who, hand] of [["a role", toRole], ["a helper", toHelper]] as const)
  test(`what is back is not held back for ${who} that comes to wait for the person`, { timeout: 60_000 }, async t => {
    const march = Promise.withResolvers<void>(), may = Promise.withResolvers<void>();
    t.after(() => { march.resolve(); may.resolve(); });
    const w = await world(t, { parent: [() => step, () => hand("March"), () => hand("May"), () => "Handed out.", ...finishes()], part: Array.from({ length: 4 }, () => async (body: Body) => {
      if (said(body).includes("of March")) { await march.promise; return "March is right."; }
      await may.promise; return { name: "ask-user", input: { purpose: "person", why: "Which May?" } };
    }) });
    await w.ended((await w.start("WRITE_THE_REPORT")).ref);
    await until(() => w.seen.part.length === 2, "both at work");
    march.resolve();
    await until(async () => await back(w) === 1, "March back");
    await staysWaiting(w);
    const before = w.seen.parent.length;
    may.resolve();
    await until(async () => (await w.rounds())[1]?.ended_at, "the round told of March");
    assert.match(said(w.seen.parent[before]!), /March is right/u);
    if (hand === toHelper) assert.match(said(w.seen.parent[before]!), /asks question/u, "one round is told of both");
    assert.deepEqual(factsOf(w.seen.parent[before]!), { state: "satisfied", pressed: false, seen: ["satisfied", hand === toHelper ? "satisfied" : "pending"] });
  });

test("a part that is back lets a step begin that was waiting for it: the conversation goes on with that one, while the other is still at work", { timeout: 60_000 }, async t => {
  const { march, part } = checkers(t);
  let w!: World;
  w = await world(t, { parent: [() => step, () => toRole("March"), () => toRole("May"), body => ({ name: "board-read", input: { board: boardReport(said(body), "", "", "").input.board } }),
    body => { const { input: { board, version } } = boardReport(said(body), "", "", ""), [first] = [...said(body).matchAll(/(p-[\w-]+) \[/gu)].map(match => match[1]!); return { name: "board-plan", input: { board, version, nodes: [{ id: "layout", title: "Lay March out", dependsOn: [first], onFailure: "block-for-human" }] } }; },
    () => "Handed out.", ...finishes()], part });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  assert.ok((await w.adapter.conversationBoard!.read(w.session)).tasks.some(task => task.title === "Lay March out"), "the plan stands");
  await until(() => w.seen.part.length === 2, "both at work");
  const before = w.seen.parent.length;
  march.resolve();
  await until(async () => (await w.rounds())[1]?.ended_at, "the round that begins it");
  assert.deepEqual(factsOf(w.seen.parent[before]!), { state: "satisfied", pressed: false, seen: ["satisfied", "pending"] }, "March is back, and nobody pressed anything");
  assert.equal((await w.parts()).length, 2);
  assert.ok((await w.adapter.conversationBoard!.read(w.session)).tasks.some(task => task.title === "Figures" && task.state !== "done"), "May is still at work");
});

test("a helper that is back and has done its step lets a step begin that was waiting for it: the conversation goes on with that one, while the other is still at work, and once more with that", { timeout: 60_000 }, async t => {
  const { march, may } = checkers(t), asked: Record<string, number> = {};
  let board = "";
  // Each says on the board itself that its step is done, as a step waits for the step and not for its report.
  const part = Array.from({ length: 6 }, () => async (body: Body): Promise<string | Call> => {
    // Its own task comes first: the board it reads names the other's as well.
    const month = /CHECK_THE_FIGURES of (March|May)/u.exec(said(body))![1]!, at = asked[month] = (asked[month] ?? 0) + 1;
    await (month === "March" ? march : may).promise;
    if (at === 1) return { name: "board-read", input: { board } };
    return at === 2 ? { name: "board-report", input: { board, version: Number(/board at version (\d+)/u.exec(JSON.stringify(body.messages.at(-1)))![1]), node: `figures.${month}`, state: "succeeded", note: "Checked." } } : `${month} is right.`;
  });
  const w = await world(t, { parent: [() => step, () => toHelper("March"), () => toHelper("May"), body => ({ name: "board-read", input: { board: boardReport(said(body), "", "", "").input.board } }),
    body => { const { input } = boardReport(said(body), "", "", ""); board = input.board; return { name: "board-plan", input: { board, version: input.version, nodes: [{ id: "layout", title: "Lay March out", dependsOn: ["figures.March"], onFailure: "block-for-human" }] } }; },
    () => "Handed out.", ...finishes(12)], part });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  await until(() => w.seen.part.length === 2, "both at work");
  const before = w.seen.parent.length;
  march.resolve();
  await until(async () => (await w.rounds())[1]?.ended_at, "the round that begins it");
  assert.match(said(w.seen.parent[before]!), /March is right/u);
  assert.deepEqual(factsOf(w.seen.parent[before]!), { state: "satisfied", pressed: false, seen: ["satisfied", "pending"] }, "March is back, and nobody pressed anything");
  const task = async (title: string) => (await w.adapter.conversationBoard!.read(w.session)).tasks.find(one => one.title === title)?.state;
  assert.deepEqual([asked.May, (await w.rounds()).length, await task("Check the figures") === "done"], [1, 2, false], "May is still at work");
  may.resolve("right");
  await until(async () => (await w.rounds())[2]?.ended_at, "the round with May");
  assert.match(said(w.seen.parent.at(-1)!), /May is right/u);
  assert.deepEqual([(await w.rounds()).length, w.answers.every(answer => "run" in answer), w.failures], [3, true, []]);
});

test("a helper that took a step of the plan, two levels below the one the round holds, is back and lets a step begin: the conversation goes on with it", { timeout: 60_000 }, async t => {
  const march = Promise.withResolvers<void>();
  t.after(() => march.resolve());
  let board = "", asked = 0;
  const w = await world(t, { parent: [() => step, body => ({ name: "board-read", input: { board: boardReport(said(body), "", "", "").input.board } }),
    body => { const { input } = boardReport(said(body), "", "", ""); board = input.board; return { name: "board-plan", input: { board, version: input.version, nodes: [{ id: "checks", title: "Checks", parent: "figures", onFailure: "block-for-human" },
      { id: "check", title: "Check March", parent: "checks", onFailure: "block-for-human" }, { id: "layout", title: "Lay March out", dependsOn: ["check"], onFailure: "block-for-human" }] } }; },
    () => { const { name, input: { subagent } } = toHelper("March") as { name: string; input: { subagent: object } }; return { name, input: { subagent: { ...subagent, node: "check" } } }; }, () => toHelper("May"), () => "Handed out.", ...finishes(12)],
  part: Array.from({ length: 8 }, () => async (body: Body) => {
    if (/CHECK_THE_FIGURES of (March|May)/u.exec(said(body))![1] === "May") return { name: "write", input: { path: "may.txt", text: "May" } };
    await march.promise;
    if (++asked === 1) return { name: "board-read", input: { board } };
    return asked === 2 ? { name: "board-report", input: { board, version: Number(/board at version (\d+)/u.exec(JSON.stringify(body.messages.at(-1)))![1]), node: "check", state: "succeeded", note: "Checked." } } : "March is right.";
  }) });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  // May waits for a yes from the start, so it is March being back, and nothing May does, that has the conversation go on.
  await until(() => w.queue.list(OWNER.project_id, "pending").length, "May's card");
  const before = w.seen.parent.length;
  march.resolve();
  await until(async () => (await w.rounds())[1]?.ended_at, "the round with March");
  assert.match(said(w.seen.parent[before]!), /March is right/u);
});

for (const [who, hand] of [["a role", toRole], ["a helper", toHelper]] as const)
  test(`what is back is not held back for ${who} that comes to wait for the person's yes`, { timeout: 60_000 }, async t => {
    const march = Promise.withResolvers<void>(), may = Promise.withResolvers<void>();
    t.after(() => { march.resolve(); may.resolve(); });
    const w = await world(t, { parent: [() => step, () => hand("March"), () => hand("May"), () => "Handed out.", ...finishes()], part: Array.from({ length: 4 }, () => async (body: Body) => {
      if (said(body).includes("of March")) { await march.promise; return "March is right."; }
      await may.promise; return { name: "write", input: { path: "may.txt", text: "May" } };
    }) });
    await w.ended((await w.start("WRITE_THE_REPORT")).ref);
    await until(() => w.seen.part.length === 2, "both at work");
    march.resolve();
    await until(async () => await back(w) === 1, "March back");
    await staysWaiting(w);
    const before = w.seen.parent.length;
    may.resolve();
    await until(async () => (await w.rounds())[1]?.ended_at, "the round told of March");
    assert.match(said(w.seen.parent[before]!), /March is right/u);
    assert.equal(w.queue.list(OWNER.project_id, "pending").length, 1);
  });

for (const what of ["the person ends the waiting", "the plugin's AI is let start nothing", "it went on by itself as often as it may"] as const)
  test(`one of two helpers is back and the other waits for a yes, but ${what}: no round starts`, { timeout: 60_000 }, async t => {
    const march = Promise.withResolvers<void>();
    t.after(() => march.resolve());
    const w = await world(t, { parent: [() => step, () => toHelper("March"), () => toHelper("May"), () => "Handed out.", ...finishes()], part: Array.from({ length: 4 }, () => async (body: Body) => {
      if (said(body).includes("of March")) { await march.promise; return "March is right."; }
      return said(body).includes("tool_result") ? "May is right." : { name: "write", input: { path: "may.txt", text: "May" } };
    }) }, { alone: what === "it went on by itself as often as it may" ? 0 : 50 });
    await w.ended((await w.start("WRITE_THE_REPORT")).ref);
    await until(() => w.queue.list(OWNER.project_id, "pending").length, "May's card");
    const { wait_id } = (await wait(w))!.wait!;
    if (what === "the person ends the waiting") await w.adapter.collaboration!.control(OWNER.project_id, { kind: "cancel-wait", wait_id }, OWNER.actor_id);
    if (what === "the plugin's AI is let start nothing") w.letStart(false);
    march.resolve();
    await until(async () => await back(w) === 1, "March back");
    if (what !== "the person ends the waiting") {
      const over = await until(async () => { const now = (await w.adapter.collaboration!.read(OWNER.project_id, w.session.session_id, wait_id))[0]?.wait; return now?.state === "satisfied" ? now : undefined; }, "the wait over with March");
      const first = (await w.adapter.subagents!.list((await w.rounds())[0]!.ref)).find(one => one.state === "completed");
      assert.deepEqual(over.background_subtasks?.map(one => one.subagent_id), [first!.subagent_id], "it would go on by what March was given: May's is not asked about");
    }
    if (what === "it went on by itself as often as it may") assert.equal((await until(async () => { const now = (await wait(w))?.continuation; return now?.reason ? now : undefined; }, "why it does not go on")).reason!.code, "agent.auto_round_cap");
    if (what === "the person ends the waiting") assert.equal((await wait(w))?.continuation, undefined, "nothing is left to go on from");
    assert.deepEqual([(await w.rounds()).length, w.answers.filter(answer => "run" in answer)], [1, []]);
  });

for (const why of ["March failed", "May waits for a yes"] as const)
  test(`the person is told that it is done only once all is back: ${why}, so the conversation goes on early, and that round ends well while May is at work`, { timeout: 60_000 }, async t => {
    const march = Promise.withResolvers<void>(), may = Promise.withResolvers<void>();
    t.after(() => { march.resolve(); may.resolve(); });
    const w = await world(t, { parent: [() => step, () => toHelper("March"), () => toHelper("May"), () => "Handed out.", ...Array.from({ length: 24 }, () => (body: Body) => said(body).includes("May is right") ? finishSteps(body.messages as never) ?? "Ready." : "I go on when the rest is here.")], part: Array.from({ length: 10 }, () => async (body: Body) => {
      if (said(body).includes("of March")) { await march.promise; if (why === "March failed") throw new Error("model gone"); return "March is right."; }
      if (why === "March failed") { await may.promise; return "May is right."; }
      return said(body).includes("tool_result") ? "May is right." : { name: "write", input: { path: "may.txt", text: "May" } };
    }) });
    await w.ended((await w.start("WRITE_THE_REPORT")).ref);
    await until(() => why === "March failed" ? w.seen.part.length === 2 : w.queue.list(OWNER.project_id, "pending").length, "May at work");
    march.resolve();
    await until(async () => (await w.rounds())[1]?.ended_at, "the round that goes on early");
    await until(async () => (await wait(w))?.wait?.state === "waiting", "it waiting for May");
    await staysWaiting(w);
    assert.deepEqual(w.toldEver, [], "it still waits for May");
    if (why === "March failed") may.resolve(); else await allows(w, 1);
    await until(() => w.toldEver.length, "the person told");
    assert.deepEqual([(await w.rounds()).length, w.toldEver], [3, [[w.session.session_id, "done"]]]);
  });

for (const [who, hand] of [["a role", toRole], ["a helper", toHelper]] as const)
  test(`${who} that asks has the conversation go on, though one of the same round is back and another still at work`, { timeout: 60_000 }, async t => {
    const gates: Record<string, PromiseWithResolvers<void>> = { March: Promise.withResolvers(), May: Promise.withResolvers(), June: Promise.withResolvers() };
    t.after(() => { for (const gate of Object.values(gates)) gate.resolve(); });
    const w = await world(t, { parent: [() => step, () => hand("March"), () => hand("May"), () => hand("June"), () => "Handed out.", ...finishes(12)], part: Array.from({ length: 8 }, () => async (body: Body) => {
      const month = ["March", "May", "June"].find(one => said(body).includes(`of ${one}`))!; await gates[month]!.promise;
      return month === "May" ? { name: "ask-user", input: { purpose: "information", why: "Which May?" } } : `${month} is right.`;
    }) });
    await w.ended((await w.start("WRITE_THE_REPORT")).ref);
    await until(() => w.seen.part.length === 3, "all at work");
    gates.March!.resolve();
    await until(async () => await back(w) === 1, "March back");
    await staysWaiting(w);
    const before = w.seen.parent.length;
    gates.May!.resolve();
    await until(async () => (await w.rounds())[1], "the round told of the question");
    await until(() => w.seen.parent.length > before, "its words");
    assert.match(said(w.seen.parent[before]!), /March is right[^]*Which May|Which May[^]*March is right/u);
    // June is not back when the next round could begin with that question again.
    await until(async () => (await w.rounds())[1]?.ended_at, "its end");
    gates.June!.resolve();
    await until(async () => (await w.rounds())[2]?.ended_at, "the round with June");
    assert.match(said(w.seen.parent.at(-1)!), /June is right/u);
    assert.equal((await w.rounds()).length, 3, "one round for the question, one for June");
  });

test("a role that asks, with nothing back yet: the round that goes on is told that it still waits, and not that the person had it go on", { timeout: 60_000 }, async t => {
  const w = await world(t, { parent: [() => step, () => toRole("May"), () => "Handed out.", ...finishes(12)], part: Array.from({ length: 4 }, () => () => ({ name: "ask-user", input: { purpose: "information", why: "Which May?" } })) });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  const before = 3;
  await until(async () => (await w.rounds())[1]?.ended_at, "the round told of the question");
  assert.match(said(w.seen.parent[before]!), /Which May/u);
  assert.deepEqual(factsOf(w.seen.parent[before]!), { state: "waiting", pressed: false, seen: ["pending"] });
});

for (const [who, hand, theirs] of [["roles", toRole, true], ["helpers", toHelper, true], ["helpers of one it was handed over to", toHelper, false]] as const)
  test(`the person has the conversation go on while the ${who} are at work: that round is told it was them`, { timeout: 60_000 }, async t => {
    const { part } = checkers(t);
    const w = await world(t, { parent: [() => step, () => hand("March"), () => hand("May"), () => "Handed out.", ...finishes(12)], part });
    await w.ended((await w.start("WRITE_THE_REPORT")).ref);
    await until(() => w.seen.part.length === 2, "both at work");
    const before = w.seen.parent.length;
    const open = (await wait(w))!, begin = theirs ? goOnNow(w.host, w.session, { wait: open.wait! }, OWNER, await w.authority()) : undefined;
    await w.adapter.collaboration!.control(OWNER.project_id, { kind: "continue-now", wait_id: open.wait!.wait_id, note: "" }, OWNER.actor_id, begin);
    await until(async () => (await w.rounds())[1]?.ended_at, "the round they pressed for");
    assert.deepEqual(factsOf(w.seen.parent[before]!), { state: "waiting", pressed: true, seen: ["pending", "pending"] });
  });

/**
 * March and May are helpers, and the conversation goes on before both are back: March is, and May waits for a yes, or March asks. The round that goes on
 * ends without its last words. `let_go` has May come back.
 */
async function endsEarly(t: TestContext, why: "May waits for a yes" | "March asks", ends: "fails" | "is stopped" | "has only its reply stopped", more: Parameters<typeof world>[2] = {}) {
  const march = Promise.withResolvers<void>(), may = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>(), words = Promise.withResolvers<void>();
  t.after(() => { for (const one of [march, may, words]) one.resolve(); });
  let down = true;
  const w = await world(t, { parent: [() => step, () => toHelper("March"), () => toHelper("May"), () => "Handed out.", ...Array.from({ length: 24 }, () => async (body: Body) => {
    if (down) { reached.resolve(); await words.promise; if (ends === "fails") throw new Error("model gone"); }
    return finishSteps(body.messages as never) ?? "Ready.";
  })], part: Array.from({ length: 8 }, () => async (body: Body) => {
    if (said(body).includes("of March")) { await march.promise; return why === "March asks" ? { name: "ask-user", input: { purpose: "information", why: "Which March?" } } : "March is right."; }
    if (why === "March asks") { await may.promise; return "May is right."; }
    return said(body).includes("tool_result") ? "May is right." : { name: "write", input: { path: "may.txt", text: "May" } };
  }) }, more);
  const { ref } = await w.start("WRITE_THE_REPORT");
  await w.ended(ref);
  await until(() => why === "March asks" ? w.seen.part.length === 2 : w.queue.list(OWNER.project_id, "pending").length, "May at work");
  march.resolve();
  const early = await until(async () => (await w.rounds())[1], "the round that goes on early");
  const helpers = () => w.adapter.subagents!.list(ref), let_go = async () => { if (why === "March asks") may.resolve(); else await allows(w, 1); };
  await reached.promise;
  if (ends !== "fails") await w.adapter.control(early.ref, { kind: "stop", ...(ends === "is stopped" ? {} : { reply_only: true as const }) });
  words.resolve();
  assert.equal((await w.ended(early.ref)).phase, ends === "fails" ? "failed" : "stopped");
  down = false;
  return { w, ref, helpers, let_go };
}

for (const why of ["May waits for a yes", "March asks"] as const) for (const ends of ["fails", "is stopped", "has only its reply stopped"] as const)
  test(`the round that goes on before all is back ${ends}, as ${why}: what May brings still has the conversation go on, once`, { timeout: 60_000 }, async t => {
    const { w, let_go } = await endsEarly(t, why, ends), before = w.seen.parent.length;
    const rest = (await until(async () => { const now = await wait(w); return now?.wait?.state === "waiting" ? now : undefined; }, "it waiting for the rest")).wait!;
    // As after a round that ended well: only a step that waits is held for the person when nobody can say what became of a part.
    await until(async () => (await w.adapter.collaboration!.boards!.read(rest.taskboard_id)).find(cell => cell.node_id === rest.node_id)?.state === "waiting", "its step waiting too");
    assert.equal((await w.rounds()).length, 2);
    await let_go();
    await until(async () => (await w.rounds())[2]?.ended_at, "the round with May");
    assert.match(said(w.seen.parent[before]!), /May is right/u);
    assert.deepEqual([(await w.rounds()).length, w.answers.length, w.failures], [3, 2, []]);
  });

test("the round that went on early fails, and the app is killed and opened while May is at work: the conversation goes on, told that May did not get done", { timeout: 60_000 }, async t => {
  const { w } = await endsEarly(t, "May waits for a yes", "fails"), before = w.seen.parent.length;
  await until(async () => (await wait(w))?.wait?.state === "waiting", "it waiting for the rest");
  await w.kill();
  await until(async () => (await w.rounds())[2]?.ended_at, "the round after it");
  assert.deepEqual(factsOf(w.seen.parent[before]!), { state: "failed", pressed: false, seen: ["failed"] });
});

// The last one is back while a round runs, or just as it ends, and that round ends before it is told: nothing is at work any more that would have the conversation go on.
for (const sent of ["the round that went on early", "the very round that sent it off"] as const) for (const ends of ["fails", "has only its reply stopped"] as const)
  test(`${sent} ${ends}, with May back before it heard of it: the conversation goes on with that by itself, once`, { timeout: 60_000 }, async t => {
    const march = Promise.withResolvers<void>(), may = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>(), words = Promise.withResolvers<void>(), early = sent === "the round that went on early";
    t.after(() => { for (const one of [march, may, words]) one.resolve(); });
    const w = await world(t, { parent: [() => step, ...(early ? [() => toHelper("March")] : []), () => toHelper("May"), ...(early ? [() => "Handed out."] : []), ...Array.from({ length: 24 }, () => async (body: Body) => {
      if (!said(body).includes("May is right")) { reached.resolve(); await words.promise; if (ends === "fails") throw new Error("model gone"); }
      return finishSteps(body.messages as never) ?? "Ready.";
    })], part: Array.from({ length: 8 }, () => async (body: Body) => {
      if (said(body).includes("of March")) { await march.promise; throw new Error("model gone"); }
      await may.promise; return "May is right.";
    }) });
    const { ref } = await w.start("WRITE_THE_REPORT");
    if (early) { await w.ended(ref); await until(() => w.seen.part.length === 2, "both at work"); march.resolve(); }
    await reached.promise;
    const at = early ? 1 : 0, cut = (await w.rounds())[at]!.ref;
    may.resolve();
    await until(async () => (await w.adapter.subagents!.list(ref)).at(-1)!.state === "completed", "May back");
    if (ends !== "fails") await w.adapter.control(cut, { kind: "stop", reply_only: true });
    words.resolve();
    assert.equal((await w.ended(cut)).phase, ends === "fails" ? "failed" : "stopped");
    await until(async () => (await w.rounds())[at + 1]?.ended_at, "the round with May");
    assert.deepEqual(factsOf(w.seen.parent.find(body => said(body).includes("May is right"))!), { state: "satisfied", pressed: false, seen: ["satisfied"] });
    await settled(w);
    assert.deepEqual([(await w.rounds()).length, (await wait(w))?.wait, w.failures], [at + 2, undefined, []]);
  });

test("the model stays gone: a round that was told of what is back and fails as well is not followed by another", { timeout: 60_000 }, async t => {
  const may = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>(), words = Promise.withResolvers<void>();
  t.after(() => { may.resolve(); words.resolve(); });
  const w = await world(t, { parent: [() => step, () => toHelper("May"), ...Array.from({ length: 24 }, () => async () => { reached.resolve(); await words.promise; throw new Error("model gone"); })],
    part: [async () => { await may.promise; return "May is right."; }] });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await reached.promise;
  may.resolve();
  await until(async () => (await w.adapter.subagents!.list(ref))[0]!.state === "completed", "May back");
  words.resolve();
  await until(async () => (await w.rounds())[1]?.ended_at, "the round with May");
  await settled(w);
  assert.deepEqual((await w.rounds()).map(round => round.phase), ["failed", "failed"]);
});

for (const what of ["the person gives the waiting up", "they stop what is left as well", "the plugin's AI is let start nothing", "it went on by itself as often as it may", "what May was given is taken back"] as const)
  test(`the round that went on early was stopped and May is still at work, but ${what}: no round starts`, { timeout: 60_000 }, async t => {
    const { w, ref, helpers, let_go } = await endsEarly(t, "May waits for a yes", "is stopped", { alone: what === "it went on by itself as often as it may" ? 1 : 50 });
    const { wait_id } = (await until(async () => { const now = await wait(w); return now?.wait?.state === "waiting" ? now : undefined; }, "it waiting for the rest")).wait!;
    if (what === "the person gives the waiting up") await w.adapter.collaboration!.control(OWNER.project_id, { kind: "cancel-wait", wait_id }, OWNER.actor_id);
    if (what === "the plugin's AI is let start nothing") w.letStart(false);
    if (what === "what May was given is taken back") w.holds({ sessionInstallation: { generation: "1", childSlot: async () => ({ reservation: "another", assertCurrent() {} }) as never } });
    if (what === "they stop what is left as well") {
      const may = (await helpers())[1]!;
      await w.subtasks().command!(ref, may.subagent_id, { kind: "stop", child_run: may.child_run!, request_id: "stop-may" }, { actor_id: OWNER.actor_id, by_person: true, execution: {} });
    } else { await let_go(); await until(async () => (await helpers())[1]!.state === "completed", "May back"); }
    const code = { "they stop what is left as well": "agent.stopped_by_person", "it went on by itself as often as it may": "agent.auto_round_cap", "what May was given is taken back": "agent.collaboration_unknown" }[what as string];
    if (code) await until(() => w.answers.some(answer => "refused" in answer && answer.refused.code === code), code);
    else if (what === "the plugin's AI is let start nothing") await until(async () => (await w.adapter.collaboration!.read(OWNER.project_id, w.session.session_id, wait_id))[0]?.wait?.state === "satisfied", "the wait over with May");
    else assert.equal((await wait(w))?.continuation, undefined, "nothing is left to go on from");
    assert.equal((await w.rounds()).length, 2);
  });

for (const [who, hand] of [["roles", toRole], ["helpers", toHelper]] as const)
  test(`the person writes when one of two is back, and that round is told of it (${who}); then the other comes to wait for a yes: there is nothing new, and no round starts until that one is back`, { timeout: 60_000 }, async t => {
    const march = Promise.withResolvers<void>(), may = Promise.withResolvers<void>();
    t.after(() => { march.resolve(); may.resolve(); });
    const w = await world(t, { parent: [() => step, () => hand("March"), () => hand("May"), () => "Handed out.", () => "I see March.", ...finishes(14)], part: Array.from({ length: 8 }, () => async (body: Body) => {
      if (said(body).includes("of March")) { await march.promise; return "March is right."; }
      if (said(body).includes("tool_result")) return "May is right.";
      await may.promise; return { name: "write", input: { path: "may.txt", text: "May" } };
    }) });
    await w.ended((await w.start("WRITE_THE_REPORT")).ref);
    await until(() => w.seen.part.length === 2, "both at work");
    march.resolve();
    await until(async () => await back(w) === 1, "March back");
    const asked = w.seen.parent.length;
    await w.ended((await w.start("WRITE_THE_REPORT: anything yet?")).ref);
    assert.match(said(w.seen.parent[asked]!), /March is right/u);
    may.resolve();
    await until(() => w.queue.list(OWNER.project_id, "pending").length, "May's card");
    if (hand === toHelper) await staysWaiting(w);
    const before = w.seen.parent.length;
    await allows(w, 1);
    await until(async () => (await w.rounds())[2]?.ended_at, "the round with May");
    assert.match(said(w.seen.parent[before]!), /May is right/u);
    assert.equal((await w.rounds()).length, 3);
  });

for (const how of ["one helper", "two helpers in turn", "two helpers together"])
  test(`the original conversation recovers after the person answers ${how} after a restart`, { timeout: 60_000 }, async t => {
    const names = how === "one helper" ? ["May"] : ["May", "June"];
    const reached = Promise.withResolvers<void>(), end = Promise.withResolvers<void>();
    t.after(() => end.resolve());
    let down = true;
    const w = await world(t, { parent: [() => step, ...names.map(name => () => toHelper(name)), ...Array.from({ length: 16 }, () => async (body: Body) => {
      if (down) { reached.resolve(); await end.promise; throw new Error("model gone"); }
      return finishSteps(body.messages as never) ?? "Ready.";
    })], part: [...names.map(() => () => ({ name: "ask-user", input: { purpose: "person", why: "Which project?" } })), ...names.map(() => () => "Figures checked.")] });
    const { ref } = await w.start("WRITE_THE_REPORT");
    await reached.promise;
    const helpers = await w.adapter.subagents!.list(ref);
    assert.equal(helpers.length, names.length);
    const questions = await Promise.all(helpers.map(async child => {
      const question = await until(async () => (await w.adapter.subagents!.conversation!(ref, child.subagent_id))?.questions?.[0], "the helper's question");
      return { id: child.subagent_id, original: { child_run: child.child_run!, pending_id: question.pending_id, pending_revision: question.pending_revision! } };
    }));
    end.resolve();
    await w.ended(ref);
    down = false;
    await until(async () => (await wait(w))?.wait?.state === "waiting", "the person's turn to decide");
    await w.restart();
    const blocked = async (left: number) => {
      assert.equal((await w.adapter.recovery!.inspect(w.session)).runs.length, left);
      assert.equal(Boolean((await w.adapter.readSession(w.session)).recovery), left > 0);
      assert.equal((await w.adapter.readSessionStatus!(w.session)).status.recovery, left > 0);
    };
    const port = w.adapter.subagents!, by = { actor_id: OWNER.actor_id, by_person: true };
    await blocked(names.length);
    const answer = async ({ id, original }: typeof questions[number], i: number) => {
      const send = () => port.command!(ref, id, { kind: "answer", request_id: `answer-${i}`, ...original, text: "Reports" }, { ...by, original_text: "Reports", execution: {} });
      const saved = await send();
      assert.equal(saved.state, "applied");
      assert.equal(saved.answer_delivery, "queued");
      if (how !== "two helpers together") await blocked(names.length - i - 1);
      assert.deepEqual(await port.checkRequest!(ref, id, `answer-${i}`, by.actor_id), saved);
      assert.deepEqual(await send(), saved);
    };
    if (how === "two helpers together") await Promise.all(questions.map(answer));
    else for (const [i, question] of questions.entries()) await answer(question, i);
    await blocked(0);
    assert.deepEqual([w.answers, (await w.rounds()).length], [[], 1]);
    for (const [i, { id, original }] of questions.entries()) {
      const execution = sessionSubagentExecution(w.host, await w.authority(), await w.adapter.readSession(w.session), await w.adapter.read(ref));
      const resumed = await port.command!(ref, id, { kind: "resume-answer", request_id: `continue-${i}`, ...original }, { ...by, execution });
      assert.equal(resumed.state, "applied");
    }
    const next = await until(() => w.answers[0], "the answer reached the parent");
    assert.ok("run" in next, JSON.stringify(next));
    await w.ended(next.run);
    assert.match(said(w.seen.parent.at(-1)!), /Figures checked/u);
    assert.deepEqual([(await w.rounds()).map(one => one.phase), w.answers.length, w.failures], [["failed", "completed"], 1, []]);
  });

for (const purpose of ["information", "person"] as const) for (const ends of ["is stopped", "fails"] as const)
  test(`while the round that went on early still runs, May asks the ${purpose === "person" ? "person" : "conversation"}, and that round ${ends} before it hears of it: ${purpose === "person" ? "no round starts for that" : "the conversation is told, once"}, and it goes on with what May brings`, { timeout: 60_000 }, async t => {
    const march = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>(), words = Promise.withResolvers<void>();
    t.after(() => { march.resolve(); words.resolve(); });
    let down = true;
    const w = await world(t, { parent: [() => step, () => toHelper("March"), () => toHelper("May"), () => "Handed out.", ...Array.from({ length: 24 }, () => async (body: Body) => {
      if (down) { reached.resolve(); await words.promise; if (ends === "fails") throw new Error("model gone"); }
      return finishSteps(body.messages as never) ?? "Ready.";
    })], part: Array.from({ length: 8 }, () => async (body: Body) => {
      if (said(body).includes("of March")) { await march.promise; return "March is right."; }
      // It waits for a yes first, so March alone has the conversation go on; then it asks.
      return [{ name: "write", input: { path: "may.txt", text: "May" } }, { name: "ask-user", input: { purpose, why: "Which May?" } }, "May is right."][(said(body).match(/"tool_result"/gu) ?? []).length]!;
    }) });
    const { ref } = await w.start("WRITE_THE_REPORT");
    await w.ended(ref);
    await until(() => w.queue.list(OWNER.project_id, "pending").length, "May's card");
    march.resolve();
    await reached.promise;
    await allows(w, 1);
    const may = async () => (await w.adapter.subagents!.list(ref))[1]!, question = await until(async () => (await w.adapter.subagents!.conversation!(ref, (await may()).subagent_id))?.questions?.[0], "May's question");
    const early = (await w.rounds())[1]!.ref;
    if (ends === "is stopped") await w.adapter.control(early, { kind: "stop", reply_only: true });
    words.resolve();
    await w.ended(early);
    down = false;
    if (purpose === "information") {
      await until(async () => (await w.rounds())[2]?.ended_at, "the round told of the question");
      assert.match(said(w.seen.parent.at(-1)!), /Which May/u);
      assert.deepEqual(factsOf(w.seen.parent.at(-1)!), { state: "satisfied", pressed: false, seen: ["satisfied"] }, "as after a round that ended well");
    } else await until(async () => (await wait(w))?.wait?.state === "waiting", "it waiting for May");
    const rounds = (await w.rounds()).length;
    await staysWaiting(w);
    await w.adapter.subagents!.command!(ref, (await may()).subagent_id, { kind: "answer", child_run: (await may()).child_run!, request_id: "says", pending_id: question.pending_id, pending_revision: question.pending_revision!, text: "This year's" }, { actor_id: OWNER.actor_id, original_text: "This year's", execution: {} });
    await until(async () => (await w.rounds())[rounds]?.ended_at, "the round with May");
    assert.match(said(w.seen.parent.at(-1)!), /May is right/u);
    assert.deepEqual([(await w.rounds()).map(round => round.phase), w.failures], [["completed", ends === "fails" ? "failed" : "stopped", ...(purpose === "information" ? ["completed"] : []), "completed"], []]);
  });

for (const ends of ["fails", "is stopped"] as const)
  test(`one of two helpers asks the person, the round that sent them off ${ends}, and then the other is back: the conversation goes on with that one, held back for nobody's answer`, { timeout: 60_000 }, async t => {
    const june = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>(), words = Promise.withResolvers<void>();
    t.after(() => { june.resolve(); words.resolve(); });
    let down = true;
    const w = await world(t, { parent: [() => step, () => toHelper("May"), () => toHelper("June"), ...Array.from({ length: 24 }, () => async (body: Body) => {
      if (down) { reached.resolve(); await words.promise; if (ends === "fails") throw new Error("model gone"); }
      return finishSteps(body.messages as never) ?? "Ready.";
    })],
      part: Array.from({ length: 6 }, () => async (body: Body) => {
        if (said(body).includes("of June")) { await june.promise; return "June is right."; }
        return said(body).includes("tool_result") ? "May is right." : { name: "ask-user", input: { purpose: "person", why: "Which May?" } };
      }) });
    const { ref } = await w.start("WRITE_THE_REPORT");
    await reached.promise;
    const [may] = await w.adapter.subagents!.list(ref);
    await until(async () => (await w.adapter.subagents!.conversation!(ref, may!.subagent_id))?.questions?.[0], "May's question");
    if (ends === "is stopped") await w.adapter.control(ref, { kind: "stop", reply_only: true });
    words.resolve();
    await w.ended(ref);
    down = false;
    const before = w.seen.parent.length;
    june.resolve();
    await until(async () => (await w.rounds())[1]?.ended_at, "the round with June");
    assert.match(said(w.seen.parent[before]!), /June is right/u);
    assert.deepEqual([(await w.rounds()).slice(0, 2).map(round => round.phase), w.failures], [[ends === "fails" ? "failed" : "stopped", "completed"], []]);
  });

/** A role whose helper is back while the role's own last answer is on its way; that answer never comes. `fail` has it fail. */
async function roleWithHelperBack(t: TestContext) {
  const last = Promise.withResolvers<void>(), words = Promise.withResolvers<void>();
  t.after(() => words.resolve());
  let asked = 0;
  const w = await world(t, { parent: [() => step, () => toRole("March"), () => "Handed out.", ...finishes()], part: Array.from({ length: 24 }, () => async (body: Body) => {
    if (!said(body).includes("of March")) return "June is right.";
    if (++asked === 1) return toHelper("June");
    last.resolve(); await words.promise; throw new Error("model gone");
  }) });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  await last.promise;
  const { part_id } = (await w.parts())[0]!, [round] = await w.rounds(part_id);
  await until(async () => (await w.adapter.subagents!.list(round!.ref))[0]?.state === "completed", "June back");
  return { w, part_id, round: round!.ref, fail: () => words.resolve() };
}
/** The part has failed, its conversation went on with that, and nothing of the part is left to go on from or for the person. */
async function failedForGood(w: World, part_id: string) {
  await until(async () => (await w.rounds())[1]?.ended_at, "the round told of March");
  await until(async () => (await w.subtasks().list((await w.rounds())[0]!.ref)).find(one => one.subagent_id === part_id)?.state === "failed", "the part marked failed");
  await settled(w, part_id);
  const [left] = await w.adapter.collaboration!.read(OWNER.project_id, part_id);
  assert.deepEqual([left?.wait?.state === "waiting", ["armed", "eligible", "claimed", "failed"].includes(left?.continuation?.state ?? "")], [false, false], JSON.stringify(left));
  assert.deepEqual([w.answers.filter(answer => "refused" in answer), w.toldEver.filter(([, what]) => what === "held"), w.failures], [[], [], []]);
}

test("a role's round fails just as a helper of its own is back: the part has failed, its conversation is told, and nothing of the part is left for the person", { timeout: 60_000 }, async t => {
  const { w, part_id, fail } = await roleWithHelperBack(t);
  fail();
  await failedForGood(w, part_id);
});

// Between letting go of what the part could go on from and writing its end there are moments: whatever stops the work there, the part still comes to its end.
for (const stops of ["the plugin goes to sleep before it is let go of", "the plugin goes to sleep right after", "the app is killed right after"] as const)
  test(`a role's round fails with its helper just back, and ${stops}: the part has failed once the app is there again, and its conversation is told`, { timeout: 90_000 }, async t => {
    const { w, part_id, round, fail } = await roleWithHelperBack(t), stopped = Promise.withResolvers<void>(), after: string[] = [];
    const { boards } = w.adapter.collaboration!, board = (await w.adapter.collaboration!.read(OWNER.project_id, w.session.session_id))[0]!.wait!.taskboard_id!;
    let hit = false;
    const off = boards!.watch(board, cells => {
      const part = cells?.find(one => one.session_id === part_id), june = cells?.find(one => one.title.includes("of June"));
      if (hit) { after.push(`${part?.state} ${part?.generation}`); return; }
      if (stops === "the plugin goes to sleep before it is let go of" ? june?.state !== "cancelled" : part?.generation !== 2) return;
      hit = true;
      if (stops === "the app is killed right after") w.killedNow(); else w.stopPlugin(true);
      stopped.resolve();
    });
    fail();
    await stopped.promise; await w.ended(round);
    await new Promise(resolve => setTimeout(resolve, 250));
    off();
    if (stops === "the app is killed right after") await w.kill();
    else {
      if (stops === "the plugin goes to sleep before it is let go of") assert.ok(after.every(one => !one.endsWith(" 2")), `nothing is let go of any more: ${after.join(", ")}`);
      await w.restart(); await w.startPlugin();
    }
    await failedForGood(w, part_id);
  });

/** A part another plugin took: its round ended well with a helper out, which is back, and it may not go on by itself. `off` has the person turn that plugin off. */
async function takenAndHeld(t: TestContext) {
  const june = Promise.withResolvers<void>();
  t.after(() => june.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(MAKER, "CHECK_THE_FIGURES of March."), () => "Handed over.", ...finishes()], part: [() => toHelper("June"), ...Array.from({ length: 4 }, () => async (body: Body) => {
    if (body.tools!.some(tool => tool.name === "delegate-work")) return "The helper is looking.";
    await june.promise; return "June is right.";
  })] }, { taker: true });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await allows(w, 1); await w.ended(ref);
  const { part_id, node_id } = (await w.parts())[0]!, left = async () => (await w.adapter.collaboration!.read(OWNER.project_id, part_id))[0];
  await until(async () => (await left())?.wait?.state === "waiting", "March waiting for June");
  w.taker.refuses = "agent.auto_round_cap"; june.resolve();
  await until(() => w.told.get(part_id)?.what === "held", "what is held");
  const { boards } = w.adapter.collaboration!, board = boards!.handouts.session(w.session.session_id)!.board!;
  return { w, part_id, node_id, left, board, stands: async () => (await w.adapter.collaboration!.boards!.read(board)).find(one => one.node_id === node_id)?.state, off: () => { w.taker.on = false; return w.turnedOff(); } };
}

test("a part held for the person ends with the plugin that took it turned off: whoever handed it out goes on, and the person is told nothing of it any more, also after a restart", { timeout: 90_000 }, async t => {
  const { w, part_id, left, stands, off } = await takenAndHeld(t);
  await off();
  assert.equal(await stands(), "failed");
  await until(async () => (await w.rounds())[1]?.ended_at, "the round told of March");
  await until(() => !w.told.has(part_id), "what is held to be over");
  const before = w.toldEver.length;
  await w.restart(); await w.turnedOff();
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.deepEqual([w.toldEver.slice(before).filter(([id]) => id === part_id), (await left())?.continuation?.state, await stands(), (await w.rounds()).length, w.failures], [[], undefined, "failed", 2, []]);
});

for (const at of ["waiting", "running"] as const)
  test(`the app is killed as such a part ends, let go of and still ${at}: its last round went well, and it is not taken for done, but ends once the plugin is seen to be off`, { timeout: 90_000 }, async t => {
    const { w, node_id, board, stands, off } = await takenAndHeld(t);
    let hit = false;
    const unwatch = w.adapter.collaboration!.boards!.watch(board, cells => { if (!hit && cells?.some(one => one.node_id === node_id && one.generation === 2 && one.state === at)) { hit = true; w.killedNow(); } });
    await off(); unwatch();
    assert.ok(hit, "it was let go of before it ended");
    w.taker.on = true;
    await w.kill();
    // What the Host looks at as it starts, here with nothing that would keep it from this part.
    await w.adapter.collaboration!.boards!.reconcileDelegations!(async () => () => {});
    assert.equal(await stands(), at);
    assert.deepEqual((w.adapter as AgentRuntimeAdapter).diagnostics!().ledger_failures.filter(one => one.kind === "work-graph-step-end-failed"), []);
    await off();
    assert.equal(await stands(), "failed");
    await until(async () => (await w.rounds())[1]?.ended_at, "the round told of March");
  });

for (const [what, may] of [["asks", { name: "ask-user", input: { purpose: "information", why: "Which May?" } }], ["waits for a yes and June is back", { name: "write", input: { path: "may.txt", text: "May" } }]] as const)
  test(`the round told that March asks fails, and then May ${what}: the conversation goes on with that, as it would have after a round that ended well`, { timeout: 60_000 }, async t => {
    const go = Promise.withResolvers<void>(), june = Promise.withResolvers<void>();
    t.after(() => { go.resolve(); june.resolve(); });
    let down = true;
    const w = await world(t, { parent: [() => step, () => toHelper("March"), () => toHelper("May"), () => toHelper("June"), () => "Handed out.", ...Array.from({ length: 24 }, () => (body: Body) => { if (down) throw new Error("model gone"); return finishSteps(body.messages as never) ?? "Ready."; })],
      part: Array.from({ length: 8 }, () => async (body: Body) => {
        if (said(body).includes("of March")) return { name: "ask-user", input: { purpose: "information", why: "Which March?" } };
        if (said(body).includes("of June")) { await june.promise; return "June is right."; }
        await go.promise; return may;
      }) });
    await w.ended((await w.start("WRITE_THE_REPORT")).ref);
    await until(async () => (await w.rounds())[1]?.ended_at, "the round told of March");
    assert.equal((await w.rounds())[1]!.phase, "failed");
    await until(async () => (await wait(w))?.wait?.state === "waiting", "it waiting for the rest");
    down = false;
    const before = w.seen.parent.length;
    go.resolve();
    if (what !== "asks") { await until(() => w.queue.list(OWNER.project_id, "pending").length, "May's card"); june.resolve(); }
    await until(async () => (await w.rounds())[2]?.ended_at, "the round that goes on");
    assert.deepEqual(factsOf(w.seen.parent[before]!), { state: "satisfied", pressed: false, seen: what === "asks" ? ["pending", "satisfied", "pending"] : ["pending", "pending", "satisfied"] });
  });

/**
 * May is a role's, and asks as the round that handed it out is still at work. That round takes its wait up at its next model call, so the Host waits anew
 * for May; then it ends without having heard of the question. `gone`: the model fails from then on, for one round or for good.
 */
async function asksUnheard(t: TestContext, gone?: "once" | "for good") {
  const asked = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>(), words = Promise.withResolvers<void>();
  t.after(() => { asked.resolve(); words.resolve(); });
  const w = await world(t, { parent: [() => step, () => toRole("May"), async () => { await asked.promise; return { name: "board-read", input: {} }; },
    ...Array.from({ length: 24 }, () => async (body: Body) => {
      const heard = said(body).includes("Which May");
      if (!heard) { reached.resolve(); await words.promise; }
      if (gone === "for good" || gone && !heard) throw new Error("model gone");
      return heard ? finishSteps(body.messages as never) ?? "Ready." : "Handed out.";
    })],
    part: [() => ({ name: "ask-user", input: { purpose: "information", why: "Which May?" } })] });
  const { ref } = await w.start("WRITE_THE_REPORT");
  // The wait it was handed out under is over with that question, and the round under way has it to take up.
  await until(async () => (await wait(w))?.continuation?.state === "claimed", "the wait over with the question");
  asked.resolve();
  await reached.promise;
  await until(async () => (await wait(w))?.wait?.state === "waiting", "it waiting anew");
  /** What of its parts is the person's to answer, as the plugin's page is told. */
  const asks = async () => ((await w.dispatches.seen((await wait(w))!)).asks ?? []).map(({ question }) => question.prompt);
  assert.deepEqual(await asks(), [], "it is the conversation's to answer first");
  return { w, ref, words, asks };
}

for (const [ends, gone, phase] of [["fails", "once", "failed"], ["ends well", undefined, "completed"], ["has only its reply stopped", undefined, "stopped"]] as const)
  test(`the round that handed a role its part ${ends} before it hears what that asks: the conversation goes on with the question by itself, once`, { timeout: 60_000 }, async t => {
    const { w, ref, words } = await asksUnheard(t, gone);
    if (phase === "stopped") await w.adapter.control(ref, { kind: "stop", reply_only: true });
    words.resolve();
    await w.ended(ref);
    await until(async () => (await w.rounds())[1]?.ended_at, "the round told of the question");
    assert.match(said(w.seen.parent.at(-1)!), /Which May/u);
    await staysWaiting(w);
    assert.deepEqual([(await w.rounds()).map(round => round.phase), w.failures], [[phase, "completed"], []]);
  });

for (const [what, asks] of [["asks", true], ["is back", false]] as const)
  test(`a conversation reported its step blocked while a role was at work for it, and that one ${what}: the conversation goes on with it by itself`, { timeout: 60_000 }, async t => {
    const go = Promise.withResolvers<void>();
    t.after(() => go.resolve());
    const w = await world(t, { parent: [() => step, () => toRole("May"), body => ({ name: "board-read", input: { board: boardReport(said(body), "", "", "").input.board } }), body => boardReport(said(body), "figures", "blocked", "The person has to say which year"), () => "Which year?", ...finishes()],
      part: [async () => { await go.promise; return asks ? { name: "ask-user", input: { purpose: "information", why: "Which May?" } } : "May is right."; }] });
    const { ref } = await w.start("WRITE_THE_REPORT");
    await w.ended(ref);
    assert.match(said(w.seen.parent.at(-1)!), /figures is blocked/u);
    go.resolve();
    await until(async () => (await w.rounds())[1]?.ended_at, "the round told of it");
    assert.match(w.seen.parent.map(said).join("\n"), asks ? /Which May/u : /May is right/u);
    assert.deepEqual([(await w.rounds()).length, w.failures], [2, []]);
  });

test("the round that handed a role its part fails before it hears what that asks, and the model stays gone: one more round is told, and then the question is the person's", { timeout: 60_000 }, async t => {
  const { w, ref, words, asks } = await asksUnheard(t, "for good");
  words.resolve();
  await w.ended(ref);
  await until(async () => (await asks()).length, "the question with the person");
  assert.deepEqual(await asks(), ["Which May?"]);
  await staysWaiting(w);
  assert.deepEqual([(await w.rounds()).map(round => round.phase), w.failures], [["failed", "failed"], []]);
});

test("the person stops the round that handed a role its part, and what it waits for, before it hears what that asks: no round starts for the question, which is the person's to answer", { timeout: 60_000 }, async t => {
  const { w, ref, words, asks } = await asksUnheard(t);
  assert.equal(await w.dispatches.stopOwn(await w.dispatches.own(ref.session_id), ref.run_id, { beforeEffect: async () => {}, assertCurrent: () => {} }), true);
  words.resolve();
  assert.equal((await w.ended(ref)).phase, "stopped");
  await until(async () => (await wait(w))?.wait?.state === "waiting", "it waiting for May all the same");
  await staysWaiting(w);
  assert.deepEqual([(await w.rounds()).length, w.answers, w.failures], [1, [], []]);
  // Nobody goes on to answer it, so it is the person's: on the plugin's page, and told of. The same once the app was closed and opened.
  assert.deepEqual(await asks(), ["Which May?"]);
  const { part_id } = (await w.parts())[0]!;
  await until(() => w.told.get(part_id)?.what === "asks", "the person told of it");
  await w.restart();
  await until(async () => (await asks()).length, "it with the person still");
  await staysWaiting(w);
  assert.deepEqual([(await w.rounds()).length, w.answers, w.failures], [1, [], []]);
  const [part] = await w.subtasks().list(ref), [question] = (await w.adapter.read(part!.child_run!)).awaiting_input;
  await w.subtasks().command!(ref, part_id, { kind: "answer", child_run: part!.child_run!, request_id: "says", pending_id: question!.pending_id, pending_revision: question!.pending_revision!, text: "This year's" }, { actor_id: OWNER.actor_id, original_text: "This year's", execution: {} });
  await until(async () => (await w.rounds())[1]?.ended_at, "the round with what May brings");
  assert.deepEqual([await asks(), w.told.has(part_id), (await w.rounds()).length, w.failures], [[], false, 2, []]);
});

test("the conversation may start no round for what a role asks, and the person gives it up with nothing at work: the question is theirs, and they are told", { timeout: 60_000 }, async t => {
  const { w, ref, words, asks } = await asksUnheard(t);
  w.letStart(false);
  words.resolve();
  await w.ended(ref);
  await until(async () => (await wait(w))?.continuation?.state === "eligible", "the wait over with the question");
  assert.deepEqual(await asks(), [], "it would go on with that once it may");
  assert.equal(await w.dispatches.stopOwn(await w.dispatches.own(ref.session_id), ref.run_id, { beforeEffect: async () => {}, assertCurrent: () => {} }), true);
  assert.deepEqual(await asks(), ["Which May?"]);
  const { part_id } = (await w.parts())[0]!;
  await until(() => w.told.get(part_id)?.what === "asks", "the person told of it");
  assert.equal((await w.rounds()).length, 1);
});

test("the person speaks after they stopped the round that handed a role its part: what that asks is theirs no more while their round is at work, which is told of it", { timeout: 60_000 }, async t => {
  const { w, ref, words, asks } = await asksUnheard(t), going = Promise.withResolvers<string>();
  t.after(() => going.resolve("Ready."));
  await w.dispatches.stopOwn(await w.dispatches.own(ref.session_id), ref.run_id, { beforeEffect: async () => {}, assertCurrent: () => {} });
  words.resolve();
  await w.ended(ref);
  await until(async () => (await asks()).length, "the question with the person");
  const before = w.seen.parent.length;
  w.script.parent.unshift(() => going.promise);
  const { ref: next } = await w.start("WRITE_THE_REPORT once more.");
  await until(() => w.seen.parent.length > before, "their round at work");
  assert.match(said(w.seen.parent[before]!), /Which May/u);
  assert.deepEqual(await asks(), [], "that round has a turn to answer it");
  going.resolve("Ready.");
  await w.ended(next);
  await until(async () => (await asks()).length, "it with the person again, unanswered");
  assert.deepEqual([(await w.rounds()).length, w.failures], [2, []]);
});

test("the person gives up waiting for March while the round is at work, and that hands May out and ends before it hears what May asks: the conversation goes on with the question, which they did not give up", { timeout: 60_000 }, async t => {
  const march = Promise.withResolvers<void>(), given = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>(), words = Promise.withResolvers<void>();
  t.after(() => { for (const one of [march, given, asked, words]) one.resolve(); });
  const w = await world(t, { parent: [() => step, () => toRole("March"), async () => { await given.promise; return toRole("May"); }, async () => { await asked.promise; return { name: "board-read", input: {} }; },
    async () => { reached.resolve(); await words.promise; return "Handed out."; }, ...finishes()],
    part: Array.from({ length: 2 }, () => async (body: Body) => { if (said(body).includes("of May")) return { name: "ask-user", input: { purpose: "information", why: "Which May?" } }; await march.promise; return "March is right."; }) });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await until(() => w.seen.part.length === 1, "March at work");
  await w.adapter.collaboration!.control(OWNER.project_id, { kind: "cancel-wait", wait_id: (await wait(w))!.wait!.wait_id }, OWNER.actor_id);
  given.resolve();
  await until(async () => (await wait(w))?.continuation?.state === "claimed", "the wait over with the question");
  asked.resolve();
  await reached.promise;
  await until(async () => (await wait(w))?.wait?.state === "waiting", "it waiting anew");
  words.resolve();
  await w.ended(ref);
  await until(async () => (await w.rounds())[1]?.ended_at, "the round told of the question");
  assert.match(said(w.seen.parent.at(-1)!), /Which May/u);
  assert.deepEqual([(await w.rounds()).length, w.failures], [2, []]);
});

for (const ends of ["fails", "is stopped"] as const)
  test(`the very round that sent a helper off ${ends}: ${ends === "fails" ? "what it brings still has the conversation go on" : "it is stopped with it, and nothing goes on"}`, { timeout: 60_000 }, async t => {
    const march = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>(), words = Promise.withResolvers<void>();
    t.after(() => { march.resolve(); words.resolve(); });
    let down = true;
    const w = await world(t, { parent: [() => step, () => toHelper("March"), ...Array.from({ length: 24 }, () => async (body: Body) => { if (down) { reached.resolve(); await words.promise; if (ends === "fails") throw new Error("model gone"); } return finishSteps(body.messages as never) ?? "Ready."; })],
      part: [async () => { await march.promise; return "March is right."; }] });
    const { ref } = await w.start("WRITE_THE_REPORT");
    await reached.promise;
    if (ends === "is stopped") await w.adapter.control(ref, { kind: "stop" });
    words.resolve();
    await w.ended(ref);
    down = false;
    if (ends === "is stopped") {
      await until(async () => (await w.adapter.subagents!.list(ref))[0]!.state === "cancelled", "the helper stopped");
      assert.deepEqual([(await wait(w))?.wait, (await w.rounds()).length], [undefined, 1]);
      return;
    }
    march.resolve();
    await until(async () => (await w.rounds())[1]?.ended_at, "the round with March");
    assert.match(said(w.seen.parent.at(-1)!), /March is right/u);
  });

for (const [who, hand] of [["roles", toRole], ["helpers", toHelper]] as const)
  test(`the person stops one of two ${who} while the other waits for their yes: that is no reason to go on, and the conversation goes on once the other is back`, { timeout: 60_000 }, async t => {
    const w = await world(t, { parent: [() => step, () => hand("March"), () => hand("May"), () => "Handed out.", ...finishes(12)], part: Array.from({ length: 6 }, () => (body: Body) => {
      const month = said(body).includes("of March") ? "March" : "May";
      return said(body).includes("tool_result") ? `${month} is right.` : { name: "write", input: { path: `${month}.txt`, text: month } };
    }) });
    const { ref } = await w.start("WRITE_THE_REPORT");
    await w.ended(ref);
    await until(() => w.queue.list(OWNER.project_id, "pending").length === 2, "both waiting for a yes");
    const first = (await w.subtasks().list(ref)).find(one => hand === toRole ? one.subagent_id === w.adapter.collaboration!.boards!.handouts.of(w.session.session_id)[0]!.part_id : true)!;
    await w.subtasks().command!(ref, first.subagent_id, { kind: "stop", child_run: first.child_run!, request_id: "stop-one" }, { actor_id: OWNER.actor_id, by_person: true, execution: {} });
    const other = await until(async () => { const all = await w.subtasks().list(ref); return all.some(one => one.state === "cancelled") ? all.find(one => one.state === "running") : undefined; }, "it stopped");
    await staysWaiting(w);
    const before = w.seen.parent.length, { review_id, reference } = w.queue.list(OWNER.project_id, "pending").find(card => card.run?.run_id === other.child_run!.run_id)!;
    await w.queue.respond({ review_id, version: reference.version, decision: "approve", actor_id: OWNER.actor_id } as never);
    await until(async () => (await w.rounds())[1]?.ended_at, "the round with the other");
    assert.match(said(w.seen.parent[before]!), /(?:May|March) is right/u);
    assert.deepEqual([(await w.rounds()).length, w.failures], [2, []]);
  });

for (const [who, hand] of [["roles", toRole], ["helpers", toHelper]] as const)
  test(`one of a later round is back, and one of an earlier round still waits for the rest of its own: the conversation goes on with the ${who} that are back`, { timeout: 60_000 }, async t => {
    const gates = Object.fromEntries(["March", "April", "May", "June"].map(month => [month, Promise.withResolvers<void>()]));
    t.after(() => { for (const gate of Object.values(gates)) gate.resolve(); });
    const w = await world(t, { parent: [() => step, () => hand("March"), () => hand("April"), () => hand("May"), () => "Handed out.", () => hand("June"), () => "June as well.", ...finishes(12)], part: Array.from({ length: 12 }, () => async (body: Body) => {
      const month = ["March", "April", "May", "June"].find(one => said(body).includes(`of ${one}`))!; await gates[month]!.promise;
      if (month === "March") throw new Error("model gone");
      return `${month} is right.`;
    }) }, { limit: 6 });
    await w.ended((await w.start("WRITE_THE_REPORT")).ref);
    gates.March!.resolve();
    await until(async () => (await w.rounds())[1]?.ended_at, "the round told of March, which hands June out");
    gates.May!.resolve();
    await staysWaiting(w);
    const before = w.seen.parent.length;
    gates.June!.resolve();
    await until(async () => (await w.rounds())[2]?.ended_at, "the round with June");
    assert.match(said(w.seen.parent[before]!), /June is right/u);
    assert.deepEqual(factsOf(w.seen.parent[before]!), { state: "satisfied", pressed: false, seen: ["pending", "satisfied", "satisfied"] }, "April is still at work");
  });

test("what the person had handed out in another round is another matter: it is not waited for", { timeout: 60_000 }, async t => {
  const { may, part } = checkers(t);
  const w = await world(t, { parent: [() => step, () => toRole("March"), () => "Handed out.", () => ({ ...step, input: { ...step.input, id: "may", title: "Check May" } }), () => toRole("May"), () => "That too.", ...finishes()], part });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  await w.ended((await w.start("WRITE_THE_REPORT and check May.")).ref);
  await until(() => w.seen.part.length === 2, "both at work");
  may.resolve("right");
  await until(async () => (await w.rounds())[2]?.ended_at, "the round told of May");
  assert.equal(w.seen.part.filter(body => said(body).includes("of March")).length, 1, "March is still at it");
});

test("a part one of whose helpers failed ends as its own round did, and whoever handed it out hears of it", { timeout: 60_000 }, async t => {
  const writes = writesDownFailed();
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.", ...finishes()],
    part: Array.from({ length: 8 }, () => (body: Body) => {
      if (said(body).includes("LOOK_FOR_THE_SOURCES") && !body.tools!.some(tool => tool.name === "delegate-work")) throw new Error("model gone");
      if (said(body).includes("back with you unfinished")) return writes(body) ?? "I found the sources myself.";
      return said(body).includes("LOOK_FOR_THE_SOURCES") ? "The helper is looking." : { name: "delegate-work", input: { subagent: { instruction: "LOOK_FOR_THE_SOURCES of CHECK_THE_FIGURES", idempotencyKey: "sources", background: true } } };
    }) });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  await until(async () => (await w.adapter.conversationBoard!.read(w.session)).tasks.find(task => task.title === "Figures")?.state === "done", "the part done");
  await until(async () => (await w.rounds())[1]?.ended_at, "the conversation told");
  assert.match(said(w.seen.parent[3]!), /I found the sources myself/u);
  assert.deepEqual(w.failures, []);
});

test("one step, two parts of one round: the conversation was told of the first as the person spoke, and when they stop the other it starts no round of its own", { timeout: 60_000 }, async t => {
  const gates = { March: Promise.withResolvers<void>(), May: Promise.withResolvers<void>() };
  t.after(() => { gates.March.resolve(); gates.May.resolve(); });
  const w = await world(t, { parent: [() => step, () => toRole("March"), () => toRole("May"), () => "Handed out.", () => "I hear you.", ...finishes()],
    part: Array.from({ length: 6 }, () => async (body: Body) => { const month = said(body).includes("of March") ? "March" : "May"; await gates[month].promise; return `${month} is right.`; }) });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await w.ended(ref);
  await until(() => w.seen.part.length === 2, "both at work");
  gates.March.resolve();
  await until(async () => await back(w) === 1, "March back");
  await w.ended((await w.start("WRITE_THE_REPORT: anything yet?")).ref);
  assert.match(said(w.seen.parent.at(-1)!), /March is right/u);
  const other = (await w.parts())[1]!.part_id, shown = (await w.subtasks().list(ref)).find(one => one.subagent_id === other)!;
  await w.subtasks().command!(ref, other, { kind: "stop", child_run: shown.child_run!, request_id: "stop-it" }, { actor_id: OWNER.actor_id, by_person: true, execution: {} });
  await until(() => w.answers.length, "it to be asked about");
  await until(async () => (await w.dispatches.standing(await w.dispatches.own(w.session.session_id))).state === "waiting-person"
    && (await w.adapter.collaboration!.read(OWNER.project_id, w.session.session_id))
      .every(one => one.wait?.state !== "waiting" && one.continuation?.state !== "armed" && one.continuation?.state !== "claimed"), "settled as waiting-person with no armed continuation");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([w.answers.at(-1), (await w.rounds()).length, w.failures], [{ refused: { code: "agent.stopped_by_person" } }, 2, []]);
});

test("a helper reads its own earlier steps back by the entry of their round, and no round of the conversation that sent it off", { timeout: 60_000 }, async t => {
  const back: string[] = [], reads = (id: string) => (body: Body) => { back.push(JSON.stringify(body.messages.at(-1))); return { name: "read-round-text", input: { id } }; };
  const w = await world(t, { parent: [() => step, () => toHelper("March"), () => "Handed out.", ...finishes()],
    part: [() => ({ name: "board-read", input: {} }), reads("r1"), reads("r2"), body => { back.push(JSON.stringify(body.messages.at(-1))); return "March is right."; }] });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  await until(() => back.length === 3, "its steps read back");
  // Its first round is `r1`. The conversation that sent it off has rounds too, and they are not among them.
  assert.match(back[1]!, /board-read/u);
  assert.match(back[1]!, /untrusted-earlier-result/u);
  assert.doesNotMatch(back[1]!, /WRITE_THE_REPORT|delegate-work/u);
  assert.match(back[2]!, /No range is available for this id\. An earlier round .*r1 to r1/u);
  await until(async () => (await w.rounds())[1]?.ended_at, "the round that goes on");
  assert.deepEqual(w.failures, []);
});

test("the app is killed as it closes on a helper at work, after any of its writes: no step reads as under way with nobody at it, and the conversation goes on by itself or is the person's to have go on", { timeout: 120_000 }, async t => {
  let write = 1;
  for (let killed = true; killed; write++) await t.test(`write ${write}`, async t => {
    const held = Promise.withResolvers<void>();
    t.after(() => held.resolve());
    const w = await world(t, { parent: [() => step, () => toHelper("March"), () => "Handed out.", ...finishes()], part: [async () => { await held.promise; return "March is right."; }] });
    await w.ended((await w.start("WRITE_THE_REPORT")).ref);
    await until(() => w.seen.part.length, "it at work");
    killed = await w.kill(write);
    const { boards } = w.adapter.collaboration!, steps = await boards!.read(boards!.handouts.session(w.session.session_id)!.board!);
    assert.notEqual(steps.find(one => one.node_id === "figures.March")!.state, "running");
    await until(async () => (await w.rounds())[1]?.ended_at || (await w.dispatches.standing(await w.dispatches.own(w.session.session_id))).state === "waiting-person", "a way on");
  });
  assert.ok(write > 3, "it writes more than once as it closes");
});

test("the app is closed while helpers are at work: once it is open again the conversation goes on by itself, once, told that they did not get done, and the person is told when it is done", { timeout: 90_000 }, async t => {
  const helper = (key: string) => () => ({ name: "delegate-work", input: { subagent: { instruction: `CHECK_THE_FIGURES ${key}`, idempotencyKey: key, background: true } } });
  // What each of the two helpers is at as the app closes.
  for (const [name, at] of [["both at work", ["works", "works"]], ["one is back", ["back", "works"]], ["the person stopped one", ["stopped", "works"]]] as const) await t.test(name, async t => {
    const held = Promise.withResolvers<void>();
    t.after(() => held.resolve());
    const w = await world(t, { parent: [() => step, helper("one"), helper("two"), () => "Handed out."],
      part: Array.from({ length: 2 }, () => async (body: Body) => { if (at[0] !== "back" || !/CHECK_THE_FIGURES one/u.test(said(body))) await held.promise; return "March is right."; }) });
    const { ref } = await w.start("WRITE_THE_REPORT");
    await w.ended(ref);
    await until(() => w.seen.part.length === 2, "both at work");
    const first = async () => (await w.subtasks().list(ref)).find(one => JSON.stringify(one).includes("CHECK_THE_FIGURES one"))!;
    if (at[0] === "stopped") {
      const { subagent_id, child_run } = await first();
      assert.equal((await w.subtasks().command!(ref, subagent_id, { kind: "stop", child_run: child_run!, request_id: "stop-it" }, { actor_id: OWNER.actor_id, by_person: true, execution: {} })).state, "applied");
    }
    if (at[0] !== "works") await until(async () => (await first()).state !== "running", "the end of the first");
    const steps = async () => { const { boards } = w.adapter.collaboration!; return Object.fromEntries((await boards!.read(boards!.handouts.session(w.session.session_id)!.board!)).map(one => [one.node_id, one.state])); };
    const states: Array<Record<string, string>> = [];
    w.script.parent.splice(0, Infinity, async body => { states.push(await steps()); return finishSteps(body.messages as never) ?? "April is missing."; },
      ...Array.from({ length: 6 }, () => (body: Body) => finishSteps(body.messages as never) ?? "April is missing."));
    await w.restart();
    await until(() => [...w.told.values()].some(news => news.what === "done"), "the word that it is done");
    assert.deepEqual((await w.rounds()).map(round => round.phase), ["completed", "completed"]);
    assert.equal(states[0]!["figures.two"], "failed", "it did not get done");
    assert.equal(states[0]!["figures.one"] === "failed", at[0] === "works", "one that was back, or that the person stopped, is not said to have failed");
    assert.equal((await steps())["figures"], "succeeded");
  });
});
