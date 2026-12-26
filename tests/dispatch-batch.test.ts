/**
 * What one round handed out comes back together (AEG-04, specs/work-line/contract-design.md §9): the conversation goes on once when all of it is back, to
 * roles and to helpers of the runtime's alike, and earlier only for a reason of its own. What failed there and was done another way keeps nothing open.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { boardReport, finishSteps } from "./fixtures/board-report.js";
import { handOut, OWNER, said, step, world, type Body, type Call } from "./fixtures/dispatch-world.js";
import { MAKER } from "./fixtures/work-taker.js";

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
/** The person says yes to each card as it comes. */
const allows = async (w: World, n: number) => { for (let left = n; left; left--) { const { review_id, reference } = await until(() => w.queue.list(OWNER.project_id, "pending")[0], "the card"); await w.queue.respond({ review_id, version: reference.version, decision: "approve", actor_id: OWNER.actor_id } as never); } };
/** It goes on waiting: read for as long as what would have it go on takes, which for the runtime's own wait is until it has gathered what comes close together. */
const staysWaiting = async (w: World) => { for (const end = Date.now() + 2_000; Date.now() < end;) { const now = await wait(w); assert.deepEqual([now?.wait?.state, now?.continuation?.state], ["waiting", "armed"]); await new Promise(resolve => setTimeout(resolve, 20)); } };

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
      part: Array.from({ length: 6 }, () => async (body: Body) => { const month = said(body).includes("of March") ? "March" : "May"; await gates[month].promise; if (then === "fails") throw new Error("model gone"); return `${month} is right.`; }) }, { answered: true });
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
    await new Promise(resolve => setTimeout(resolve, 2_500));
    assert.deepEqual([(await w.rounds()).length, w.answers.filter(answer => "refused" in answer && answer.refused.code !== "agent.stopped_by_person"), w.toldEver.filter(([, what]) => what === "held"), w.failures], [3, [], [], []]);
  });

test("two steps, each with one part of its own round, and the second is back just as the round for the first begins, which is told of both: the second step still goes on, and nobody is told that something waits for them", { timeout: 60_000 }, async t => {
  const gates = { March: Promise.withResolvers<void>(), May: Promise.withResolvers<void>() };
  t.after(() => { gates.March.resolve(); gates.May.resolve(); });
  const w = await world(t, { parent: [() => step, () => toRole("March"), () => "Handed out.", () => ({ ...step, input: { ...step.input, id: "may", title: "Check May" } }), () => toRole("May"), () => "That too.", ...finishes(12)],
    part: Array.from({ length: 6 }, () => async (body: Body) => { const month = said(body).includes("of March") ? "March" : "May"; await gates[month].promise; return `${month} is right.`; }) }, { answered: true });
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
    if (!on && !first) { await new Promise(resolve => setTimeout(resolve, 1_500)); assert.deepEqual([(await w.rounds()).length, await stands()], [1, "waiting-person"]); await w.start("WRITE_THE_REPORT without it."); }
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
    may.resolve("broken");
    await until(async () => (await w.rounds())[1]?.ended_at, "the round told of May");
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
  march.resolve();
  await until(async () => (await w.rounds())[1]?.ended_at, "the round that begins it");
  assert.equal((await w.parts()).length, 2);
  assert.ok((await w.adapter.conversationBoard!.read(w.session)).tasks.some(task => task.title === "Figures" && task.state !== "done"), "May is still at work");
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
    part: Array.from({ length: 6 }, () => async (body: Body) => { const month = said(body).includes("of March") ? "March" : "May"; await gates[month].promise; return `${month} is right.`; }) }, { answered: true });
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
  await new Promise(resolve => setTimeout(resolve, 2_500));
  assert.deepEqual([w.answers.at(-1), (await w.rounds()).length, w.failures], [{ refused: { code: "agent.stopped_by_person" } }, 2, []]);
});
