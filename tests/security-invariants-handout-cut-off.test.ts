import assert from "node:assert/strict";
import { cp, rm } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { agentRoundOver } from "@molis-ai/molis-work-contracts/services/agent-host";
import { handOut, OWNER, said, step, world, type Body } from "./fixtures/dispatch-world.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { finishSteps } from "./fixtures/board-report.js";
import { heldByGroup, settleOnBoard } from "../horizontal/agent-host/dist/adapters/prologue-unknown-writes.js";

// A call that hands work out is cut off before its answer. For the runtime that is a write nobody knows the outcome of, which stops every other one of that
// conversation until a person says what became of it. This one the board tells.

const ends = () => Array.from({ length: 8 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready.");
type World = Awaited<ReturnType<typeof world>>;
const at = (w: World) => ({ runtime_id: "prologue" as const, session_id: w.session.session_id });
/** The round `w` starts gets as far as the start of its first part, which `held` answers. */
async function cut(t: TestContext, held: (start: () => ReturnType<World["adapter"]["start"]>) => ReturnType<World["adapter"]["start"]>) {
  const w = await world(t, { parent: [() => step, () => handOut(), ...ends()], part: Array.from({ length: 4 }, () => () => "March is right.") }), start = w.adapter.start.bind(w.adapter), reached = Promise.withResolvers<void>();
  let handed = 0;
  t.mock.method(w.adapter, "start", (...asked: Parameters<typeof start>) => {
    if (asked[0].session.session_id === w.session.session_id || handed++) return start(...asked);
    reached.resolve();
    return held(() => start(...asked));
  });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await reached.promise;
  return { w, ref };
}
const stateOf = (title: string) => async (w: World) => { const { boards } = w.adapter.collaboration!; return (await boards!.read(boards!.handouts.session(w.session.session_id)!.board!)).filter(cell => cell.title === title).map(({ state }) => state); };
const board = stateOf("Figures"), steps = stateOf("Check the figures");
/** Nobody is asked, the person speaks there, and work can be handed out again. */
async function goesOn(w: World) {
  await w.queue.refresh(OWNER.project_id);
  const { recovery, unsettled_write, latest_run } = await w.adapter.readSession(at(w));
  assert.deepEqual([w.queue.list(OWNER.project_id), recovery, unsettled_write, agentRoundOver(latest_run!), latest_run!.phase === "reconcile-required"], [[], undefined, undefined, true, false]);
  let answered = "";
  w.script.parent.splice(0, Infinity, () => ({ name: "board-open", input: { id: "again", title: "Check them again", onFailure: "block-for-human" } }), () => handOut(undefined, "CHECK_THE_FIGURES of April."), body => { answered = said(body); return "Handed out."; }, ...ends());
  await w.ended((await w.start("WRITE_THE_REPORT: go on")).ref);
  assert.match(answered, /delegated\\+":\{/u);
  assert.doesNotMatch(answered, /EFFECT_PAUSED/u);
}

for (const down of ["is closed", "is cut off"] as const) for (const begun of [false, true]) test(`S-agent-handout a round that hands work out as the app ${down}, ${begun ? "just after" : "before"} that begins: the board says what became of it, and the person speaks there again`, { timeout: 90_000 }, async t => {
  const going = Promise.withResolvers<void>(), { w, ref } = await cut(t, async start => { if (begun) await start(); going.resolve(); return new Promise(() => {}); });
  await going.promise;
  if (begun) await until(async () => (await board(w))[0] === "succeeded");
  if (down === "is cut off") {
    // The disk as the power went: nothing is written of how anything ended.
    const runtime = join(w.home, "runtime"), image = join(w.home, "as-the-power-went"), close = w.adapter.close.bind(w.adapter);
    await cp(runtime, image, { recursive: true });
    t.mock.method(w.adapter, "close", async () => { await close(); await rm(runtime, { recursive: true, force: true }); await cp(image, runtime, { recursive: true }); });
  }
  await w.restart();
  const { runs, blockers } = await w.adapter.recovery!.inspect(at(w));
  assert.deepEqual([blockers, runs.map(({ run_id, can_close, operations }) => [run_id, can_close, operations.some(({ outcome }) => outcome === "unknown")])], [[], down === "is closed" ? [] : [[ref.run_id, true, false]]]);
  // One that was cut off is closed like any other.
  for (const { run_id, version } of runs) await w.adapter.recovery!.close(at(w), run_id, version);
  await goesOn(w);
});

for (const how of ["before that begins", "just after that begins", "while that never answers"] as const) test(`S-agent-handout a round the person stops as it hands work out, ${how}: it is known at once what became of it, and nothing is asked or held back`, { timeout: 60_000 }, async t => {
  const go = Promise.withResolvers<void>(), { w, ref } = await cut(t, async start => {
    const begun = how === "just after that begins" ? await start() : undefined;
    if (how === "while that never answers") return new Promise(() => {});
    await go.promise;
    return begun ?? start();
  });
  if (how === "just after that begins") await until(async () => (await board(w))[0] === "running" || (await board(w))[0] === "succeeded");
  await w.adapter.control(ref, { kind: "stop" });
  await new Promise(resolve => setTimeout(resolve, 50));
  go.resolve();
  const { phase, activity } = await w.ended(ref), handing = activity.find(({ name }) => name === "delegate-work")!.state;
  if (how === "just after that begins") {
    assert.deepEqual([phase, handing], ["stopped", "completed"], "the part goes on, as when a round is stopped with one out");
    await until(async () => (await board(w))[0] === "succeeded");
    await until(async () => { const rounds = await w.rounds(); return rounds.length === 2 && rounds[1]!.ended_at; });
  } else if (how === "before that begins") assert.deepEqual([phase, handing, await board(w), await w.parts()], ["stopped", "failed", ["cancelled"], []], "nothing of it is left to wait for");
  await until(async () => !(await w.adapter.readSession(at(w))).unsettled_write);
  await goesOn(w);
});

for (const down of [false, true]) for (const begun of [false, true]) test(`S-agent-handout a round that calls a part back ${down ? "as the app is closed" : "and is stopped by the person"}, ${begun ? "just after" : "before"} the part goes on: the board says whether it did, and nothing is asked or held back`, { timeout: 90_000 }, async t => {
  const w = await world(t, { parent: [() => step, () => handOut(), ...ends()], part: Array.from({ length: 6 }, () => () => "March is right.") }), start = w.adapter.start.bind(w.adapter);
  await w.start("WRITE_THE_REPORT");
  await until(async () => (await board(w))[0] === "succeeded" && (await steps(w))[0] === "succeeded" && (await w.rounds()).at(-1)!.ended_at);
  const { part_id } = (await w.parts())[0]!, reached = Promise.withResolvers<void>();
  let held = 0;
  t.mock.method(w.adapter, "start", async (...asked: Parameters<typeof start>) => {
    if (asked[0].session.session_id !== part_id || held++) return start(...asked);
    const going = begun ? await start(...asked) : undefined;
    reached.resolve();
    // Without an answer until the app is gone, or for a moment.
    await new Promise(resolve => { if (!down) setTimeout(resolve, 200); });
    return going ?? start(...asked);
  });
  w.script.parent.splice(0, Infinity, () => ({ name: "board-open", input: { id: "more", title: "Look once more", onFailure: "block-for-human" } }), () => ({ name: "follow-up-delegated-work", input: { work_id: part_id, text: "April is missing." } }), ...ends());
  const { ref } = await w.start("WRITE_THE_REPORT with April.");
  await reached.promise;
  if (down) await w.restart(); else { await w.adapter.control(ref, { kind: "stop" }); await w.ended(ref); }
  // As the app is closed the part's own round is cut off with it, which is that part's to tell.
  if (begun && !down) await until(async () => (await board(w)).at(-1) === "succeeded");
  else if (!down) assert.deepEqual(await board(w), ["succeeded", "cancelled"], "what the part did before stands");
  const effects = (await w.adapter.recovery!.checkSteps(ref)).filter(({ outcome }) => outcome === "unknown");
  assert.deepEqual(effects, []);
  await until(async () => !(await w.adapter.readSession(at(w))).unsettled_write);
  await goesOn(w);
});

test("S-agent-handout a round the person stops as it takes a part back, while that never answers: the part is still at work, and nothing is asked or held back", { timeout: 60_000 }, async t => {
  const held = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>();
  const w = await world(t, { parent: [() => step, () => handOut(), async () => ({ name: "stop-delegated-work", input: { work_id: (await w.parts())[0]!.part_id } }), ...ends()], part: [async () => { await held.promise; return "March is right."; }, ...Array.from({ length: 4 }, () => () => "March is right.")] });
  const control = w.adapter.control.bind(w.adapter);
  let asked = 0;
  t.mock.method(w.adapter, "control", (...given: Parameters<typeof control>) => {
    if (given[0].session_id === w.session.session_id || asked++) return control(...given);
    reached.resolve();
    return new Promise(() => {});
  });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await reached.promise;
  await w.adapter.control(ref, { kind: "stop" });
  await w.ended(ref);
  await until(async () => !(await w.adapter.readSession(at(w))).unsettled_write);
  assert.deepEqual(await board(w), ["running"]);
  held.resolve();
  await until(async () => (await board(w))[0] === "succeeded");
  await goesOn(w);
});

/** What a round's calls of one tool came to, as every page reads it, now and once the app was closed and opened. */
async function cameTo(w: World, ref: { session_id: string; run_id: string }, tool: string) {
  const read = async () => { const { activity, phase, stop_category } = await w.adapter.read(ref); return { calls: activity.filter(({ name }) => name === tool).map(({ state, settled }) => settled?.outcome ?? state), phase, stop_category }; };
  await until(async () => !(await w.adapter.readSession(at(w))).unsettled_write);
  const now = await read();
  await w.restart();
  await w.adapter.readSession(at(w));
  assert.deepEqual(await read(), now, "the same after a restart");
  return now.calls;
}

for (const again of ["handed out", "called back"] as const) test(`S-agent-handout a round that is stopped as the same is ${again} for the second time, which never begins: it says so of the second call alone, also after a restart`, { timeout: 90_000 }, async t => {
  const w = await world(t, { parent: [() => step, () => handOut(), ...ends()], part: Array.from({ length: 6 }, () => () => "March is right.") }), start = w.adapter.start.bind(w.adapter), reached = Promise.withResolvers<void>();
  const done = async (count: number) => until(async () => (await board(w)).filter(state => state === "succeeded").length === count);
  if (again === "called back") {
    await w.start("WRITE_THE_REPORT");
    await until(async () => (await board(w))[0] === "succeeded" && (await steps(w))[0] === "succeeded" && (await w.rounds()).at(-1)!.ended_at);
  }
  let begun = 0;
  t.mock.method(w.adapter, "start", (...asked: Parameters<typeof start>) => {
    if (asked[0].session.session_id === w.session.session_id || !begun++) return start(...asked);
    reached.resolve();
    return new Promise(() => {});
  });
  const call = async () => again === "handed out" ? handOut() : { name: "follow-up-delegated-work", input: { work_id: (await w.parts())[0]!.part_id, text: "April is missing." } };
  const opens = (id: string) => ({ name: "board-open", input: { id, title: "Look once more", onFailure: "block-for-human" } });
  w.script.parent.splice(0, Infinity, () => opens("more"), call, async () => { await done(again === "handed out" ? 1 : 2); return opens("again"); }, call, ...ends());
  const { ref } = await w.start("WRITE_THE_REPORT once more.");
  await reached.promise;
  await w.adapter.control(ref, { kind: "stop" });
  await w.ended(ref);
  assert.deepEqual(await cameTo(w, ref, again === "handed out" ? "delegate-work" : "follow-up-delegated-work"), ["completed", "failed"]);
});

test("S-agent-handout a round the person stops as it hands work out, just after that begins and before it answers: it says the part was begun, also after a restart", { timeout: 60_000 }, async t => {
  const going = Promise.withResolvers<void>(), { w, ref } = await cut(t, async start => { await start(); going.resolve(); return new Promise(() => {}); });
  await going.promise;
  await w.adapter.control(ref, { kind: "stop" });
  await w.ended(ref);
  assert.deepEqual(await cameTo(w, ref, "delegate-work"), ["completed"]);
});

test("S-agent-handout a cut-off call that nothing tells from another one, or from what the person did, is not said to have happened", async () => {
  const mine = { session: "s", run: "r" }, helper = (attempts: number) => ({ ref: { id: "helper" }, parentSession: { id: "s" }, parentRun: { id: "r" }, attempts: Array.from({ length: attempts }, () => ({})) });
  const said = async (name: string, input: object, there: { same?: object[]; helpers?: object[]; answeredBy?: object } = {}) => {
    const call = (toolCall: string, given: object) => ({ ref: { id: toolCall }, state: "reconcile-required", preparedAtMs: 1, proposal: { origin: { ...mine, toolCall }, subject: { what: "tool", name, input: JSON.stringify(given) } } });
    const proofs: string[] = [], cut = call("c-1", input), effects = [cut, ...(there.same ?? []).map(given => ({ ...call("c-1", given), state: "completed" }))];
    await settleOnBoard({ state: { settledRuns: { add() {}, answered: (_id: string, settle: () => Promise<unknown>) => settle() } }, runtime: { subagents: { list: () => there.helpers ?? [] }, effects: { openEffects: () => [cut], readRecovery: async () => ({ effects }), reconcile: async (_ref: object, { kind }: { kind: string }) => { proofs.push(kind); },
      pendings: { get: () => ({ state: "settled", ...(there.answeredBy ? { answeredBy: there.answeredBy } : {}) }) } } } } as never, { handouts: { load: async () => {}, session: () => undefined, of: () => [] }, read: async () => [] } as never);
    return proofs[0];
  };
  const part = { title: "Figures", acceptance: "Each has a source." }, again = { work_id: "helper", text: "April as well." }, answer = { work_id: "helper", pending_id: "q", facts: ["March"] }, sent = { subagent: { instruction: "Check March." } };
  assert.equal(await said("delegate-work", part), "known-not-happened");
  assert.equal(await said("delegate-work", part, { same: [part] }), undefined, "an id used for two calls");
  assert.equal(await said("delegate-work", sent), "known-not-happened");
  assert.equal(await said("delegate-work", sent, { helpers: [helper(1)] }), undefined, "a helper is there: of this call, or of another");
  assert.equal(await said("follow-up-delegated-work", again, { helpers: [helper(1)] }), "known-not-happened");
  assert.equal(await said("follow-up-delegated-work", again, { helpers: [helper(2)] }), undefined, "it was sent on: by this call, by another, or by the person");
  assert.equal(await said("follow-up-delegated-work", answer, { helpers: [helper(1)], answeredBy: { kind: "parent", ...mine } }), "person-confirmed-happened");
  assert.equal(await said("follow-up-delegated-work", answer, { helpers: [helper(1)] }), "known-not-happened", "the person answered it, not this call");
});

test("S-agent-handout C-08 the group of a round is asked of the record alone: up to the conversation the person started, whoever runs what is in between, and with what cannot be read held as well", async () => {
  // The person's conversation gave `a` to another plugin and `b` to a role; the person gave `mine` out in `a`, in words of their own there. `deep` was given out by `b`; `work` is a plugin's, asked for in `a` by the part there; `branch` is the person's own, made of the conversation, and went on in a fresh session.
  const taken = { board: "of-top", taken_as: "x" }, from = (board: string) => ({ board });
  const sessions: Record<string, { parent_run?: { session_id: string; run_id: string }; handed_from?: object; conversation?: string; branch_of?: string[]; forked_from?: object }> = { top: {}, later: { conversation: "top" }, a: { handed_from: taken }, b: { handed_from: from("of-top") }, mine: { handed_from: from("of-a") }, deep: { handed_from: from("of-b") },
    helper: { parent_run: { session_id: "deep", run_id: "deep-1" } }, own_helper: { parent_run: { session_id: "a", run_id: "theirs" } }, work: { branch_of: ["a", "top"] }, branch: { branch_of: ["top"], forked_from: { session: "top" } }, branch_later: { conversation: "branch", branch_of: ["top"] }, other: {}, orphan: { handed_from: { board: "gone", taken_as: "y" } }, lost: { handed_from: from("nobody's") } };
  const out: Record<string, object[]> = { a: [{ part_id: "mine", instruction_session: "a", instruction_run: "theirs" }], top: [{ part_id: "a" }, { part_id: "b" }], b: [{ part_id: "deep", instruction_session: "b", instruction_run: "b-1" }] };
  const boards: Record<string, string | null> = { "of-top": "later", "of-a": "a", "of-b": "b", gone: null };
  type At = string | [session: string, run: string];
  const pair = (at: At) => (typeof at === "string" ? [at, `${at}-1`] : at) as [string, string];
  const held = async (at: At, unknown: readonly At[], { unreadable = [] as object[], to = undefined as object | undefined } = {}) => heldByGroup({ effects: {
    openEffects: () => unknown.map(pair).map(([session, run]) => ({ state: "reconcile-required", proposal: { kind: "external_send", origin: { session, run } } })), unreadableRecords: () => unreadable } } as never, {
    index: { read: async (id: string) => { if (id === "broken") throw new Error("unreadable"); return sessions[id]; }, peek: () => undefined },
    handedOut: { stepOf: () => undefined, handouts: { conversationOf: (board: string) => board in boards ? boards[board] : undefined, of: (id: string) => out[id] ?? [],
      session: (id: string) => ({ ...sessions[id], rounds: [{ run_id: `${id}-1` }, { run_id: "theirs", given: { person: true } }] }) } } } as never, ...pair(at), to as never);
  // Of the round's own tree the runtime says so itself.
  const tree = (at: At) => { const [id] = pair(at), { parent_run } = sessions[id]!; return parent_run?.session_id ?? id; };
  const GROUP: At[] = ["top", "later", "a", "b", "deep", "helper", "work"];
  for (const at of GROUP) for (const by of GROUP) assert.equal(await held(at, [by]), tree(at) !== tree(by), `${at} while a write of ${by} is unknown`);
  // What the person has going on in the conversation the other plugin took, and what they gave out there, is a group of its own, both ways.
  const THEIRS: At[] = [["a", "theirs"], "mine", "own_helper"];
  for (const at of THEIRS) for (const by of THEIRS) assert.equal(await held(at, [by]), tree(at) !== tree(by), `${at} while a write of ${by} is unknown`);
  for (const at of [...THEIRS, "other", "orphan", ["work", "theirs"], "branch", "branch_later"] as At[]) for (const by of GROUP) assert.deepEqual([await held(at, [by]), await held(by, [at])], [false, false], `${at} and ${by}`);
  assert.deepEqual([await held("top", []), await held("top", ["other", "b"]), await held("top", ["other"])], [false, true, false], "one of several is enough");
  // What cannot be told may be any of them, as the runtime has it for its own trees.
  assert.deepEqual([await held("lost", ["other"]), await held("other", ["lost"]), await held("other", ["broken"])], [true, true, true]);
  const row = (more: object) => ({ kind: "effect", id: "e", unknownOutcome: true, ...more });
  assert.deepEqual([await held("top", [], { unreadable: [row({ session: "b" })] }), await held("top", [], { unreadable: [row({ session: "other" })] }), await held("top", [], { unreadable: [row({})] }), await held("top", [], { unreadable: [row({ session: "b", unknownOutcome: false })] })],
    [true, false, true, false]);
  // A step put on a board: within the group it is nothing new. The runtime lets it by in its own tree too, so that one is asked about here as well.
  const step = (to: object, by = "b") => held("top", [by], { to });
  assert.deepEqual([await step({ board: "of-top", sessions: [] }), await step({ sessions: ["b"] }), await step({ sessions: ["other"] }), await step({ board: "nobody's", sessions: [] }), await step({ board: "of-top", sessions: ["other"] }), await step({ sessions: ["other"] }, "top"), await step({ board: "of-top", sessions: [] }, "top")], [false, false, true, true, true, true, false]);
});
