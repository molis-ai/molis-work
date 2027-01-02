import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { ASSISTANT_PROACTIVE_SETTING, DEFAULT_ASSISTANT_PROACTIVE, type AssistantProactive } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { AssistantStore, ProactiveGate, forgetProactiveProject, type ProactiveAsk } from "@molis-ai/molis-work-app-local-host/testing";
import { CALL_USE, callUsage, freshInput } from "../horizontal/assistant/dist/assistant-usage-ledger.js";

const ACTOR = "web-user", ZONE = "Asia/Shanghai";
const on: AssistantProactive = { ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true };

/** 09:00 in Shanghai on December 30, moved on by the test. */
function gateAt(start = "2026-12-30T01:00:00.000Z") {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db), clock = { now: new Date(start), zone: ZONE };
  const gate = new ProactiveGate(db, store.preferences, ACTOR, () => clock.now, () => clock.zone);
  const ask = (over: Partial<ProactiveAsk> = {}): ProactiveAsk => ({ project_id: "p1", preference: on, skills: true, held_until: null, changedSince: async () => true, ...over });
  const later = (hours: number) => { clock.now = new Date(clock.now.getTime() + hours * 3_600_000); };
  const look = async (over: Partial<ProactiveAsk> = {}, use?: { fresh?: number; output: number }) => {
    const answer = await gate.begin(ask(over));
    assert.ok("look" in answer, `expected a look, got ${JSON.stringify(answer)}`);
    const work_id = `work-${answer.look.look_id}`;
    gate.runsIn(answer.look.look_id, work_id, `run-${answer.look.look_id}`);
    if (use) store.usage.record(ACTOR, { work_id, run_id: `run-${answer.look.look_id}`, ended_at: clock.now.toISOString(), input: 90_000, output: use.output, cached_input: 60_000,
      coverage: { input: "reported", output: "reported", cached_input: "reported" }, ...(use.fresh === undefined ? {} : { fresh: use.fresh }) });
    return answer.look;
  };
  const hold = async (over: Partial<ProactiveAsk> = {}) => { const answer = await gate.begin(ask(over)); return "hold" in answer ? answer.hold : "look"; };
  return { db, store, clock, gate, ask, later, look, hold };
}

test("117-5 it looks only once the person turned it on, a Skill for it is on and nothing is held back", async () => {
  const { gate, hold, clock } = gateAt();
  assert.equal(await hold({ preference: DEFAULT_ASSISTANT_PROACTIVE }), "off");
  assert.equal(await hold({ skills: false }), "no_skill");
  assert.equal(await hold({ held_until: "2026-12-31T00:00:00.000Z" }), "held");
  gate.pause("2026-12-30T16:00:00.000Z");
  assert.equal(await hold(), "paused");
  gate.pause(null);
  gate.leaveOut("p1", true);
  assert.equal(await hold(), "left_out");
  assert.equal(await hold({ project_id: "p2" }), "look");
  gate.leaveOut("p1", false);
  assert.equal(await hold(), "looking", "one project at a time");
  gate.endOpen();
  gate.pause("2026-12-30T16:00:00.000Z");
  clock.now = new Date("2026-12-30T16:00:00.000Z");
  assert.equal(await hold(), "look", "a pause that has ended holds nothing");
});

test("117-5 the first time a day needs no change, the second needs four hours and one, and there is no third", async () => {
  const { gate, look, hold, later } = gateAt();
  gate.end((await look({ changedSince: async () => { throw new Error("not asked the first time"); } })).look_id, "done");
  later(3);
  assert.equal(await hold(), "looked");
  later(1);
  assert.equal(await hold({ changedSince: async () => false }), "unchanged");
  assert.equal(await hold({ changedSince: async () => null }), "unchanged", "records that cannot tell are no change");
  const second = await look();
  assert.equal(second.nth, 2);
  gate.end(second.look_id, "done");
  later(5);
  assert.equal(await hold(), "looked");
});

test("117-5 a day is the person's own, also where they travel, and what was missed is not made up for", async () => {
  const { gate, look, hold, clock } = gateAt("2026-12-30T15:30:00.000Z");
  gate.end((await look()).look_id, "done");
  clock.now = new Date("2026-12-30T16:30:00.000Z");
  const next = await look();
  assert.deepEqual([next.day, next.nth], ["2026-12-31", 1], "past midnight in Shanghai");
  gate.end(next.look_id, "done");
  clock.zone = "America/Los_Angeles";
  assert.equal(await hold(), "looked", "back on December 30, where it looked an hour ago");
});

test("117-5 two that ask at the same moment begin one look", async () => {
  const { gate, ask } = gateAt();
  const answers = await Promise.all([gate.begin(ask()), gate.begin(ask()), gate.begin(ask({ project_id: "p2" }))]);
  assert.equal(answers.filter(answer => "look" in answer).length, 1);
  const { gate: again, ask: asking, look, later } = gateAt();
  again.end((await look()).look_id, "done");
  later(5);
  const both = await Promise.all([again.begin(asking()), again.begin(asking())]);
  assert.equal(both.filter(answer => "look" in answer).length, 1);
});

test("117-5 what a day says is counted over every project, and handing in more keeps only what there is room for", async () => {
  const { gate, look, hold, later } = gateAt();
  const first = await look();
  assert.equal(gate.keep(first.look_id, ["a", "b"], on).length, 2);
  gate.end(first.look_id, "done");
  assert.deepEqual(gate.keep(first.look_id, ["late"], on), [], "a look that is over hands in nothing");
  const other = await look({ project_id: "p2" });
  assert.deepEqual(gate.keep(other.look_id, ["c", "d"], on).map(one => one.body), ["c"]);
  gate.end(other.look_id, "done");
  assert.equal(await hold({ project_id: "p3" }), "said_enough");
  assert.equal(await hold({ project_id: "p3", preference: { ...on, daily_suggestions: 5 } }), "look");
  gate.endOpen(); later(24);
  assert.equal(await hold({ project_id: "p3" }), "look");
});

test("117-5 switched off, paused or left out meanwhile, a look hands in nothing (C-09)", async () => {
  const { gate, look } = gateAt();
  const { look_id } = await look();
  assert.deepEqual(gate.keep(look_id, ["a"], DEFAULT_ASSISTANT_PROACTIVE), []);
  gate.pause("2026-12-30T16:00:00.000Z");
  assert.deepEqual(gate.keep(look_id, ["a"], on), []);
  gate.pause(null); gate.leaveOut("p1", true);
  assert.deepEqual(gate.keep(look_id, ["a"], on), []);
  gate.leaveOut("p1", false);
  assert.equal(gate.keep(look_id, ["a"], on).length, 1);
});

test("117-5 use is counted at full price, only against a limit the person set, and one nobody told stops the day", async () => {
  const { gate, look, hold } = gateAt(), limited = { ...on, daily_tokens: 40_000 };
  gate.end((await look({}, { fresh: 30_000, output: 5_000 })).look_id, "done");
  assert.deepEqual(gate.used(), { tokens: 35_000, looks: 1, projects: 1 });
  assert.equal(gate.perLook(), 35_000);
  assert.equal(await hold({ project_id: "p2", preference: limited }), "look");
  gate.endOpen();
  const { gate: full, look: looks, hold: holds } = gateAt();
  full.end((await looks({}, { fresh: 38_000, output: 2_000 })).look_id, "done");
  assert.equal(await holds({ project_id: "p2", preference: limited }), "used_enough");
  assert.equal(await holds({ project_id: "p2" }), "look", "no limit, no hold");
  const { gate: silent, look: untold, hold: asked } = gateAt();
  silent.end((await untold({}, { output: 100 })).look_id, "done");
  assert.equal(silent.used().tokens, null);
  assert.equal(await asked({ project_id: "p2", preference: limited }), "use_unknown");
  assert.equal(await asked({ project_id: "p2" }), "look");
});

test("117-5 a suggestion speaks up once, is answered once, and a declined one can be taken back", async () => {
  const { gate, look } = gateAt();
  const [one, two] = gate.keep((await look()).look_id, ["a", "b"], on);
  assert.deepEqual([gate.speak(one!.suggestion_id), gate.speak(one!.suggestion_id)], [true, false]);
  assert.deepEqual([gate.answer(one!.suggestion_id, "declined"), gate.answer(one!.suggestion_id, "started")], [true, false]);
  assert.deepEqual(gate.suggestions<string>("p1").map(row => row.body), ["b"]);
  assert.equal(gate.reopen(one!.suggestion_id), true);
  assert.deepEqual(gate.suggestions<string>("p1").map(row => row.body), ["a", "b"]);
  gate.answer(two!.suggestion_id, "started");
  assert.equal(gate.reopen(two!.suggestion_id), false, "what was started is not undone here");
  assert.equal(gate.speak(two!.suggestion_id), false);
});

test("117-5 a deleted project leaves nothing behind", async () => {
  const { db, gate, look } = gateAt();
  gate.keep((await look()).look_id, ["a"], on); gate.leaveOut("p1", true);
  forgetProactiveProject(db, "p1");
  assert.deepEqual([gate.suggestions("p1", false), gate.latest(), gate.leftOut("p1")], [[], [], false]);
});

test("117-5 the preference is off until the person sets it, and a value that is none is refused", () => {
  const { store } = gateAt(), write = (value: unknown) => store.preferences.transaction({ actor_id: ACTOR, project_id: null } as never, tx => tx.writeChange({ key: ASSISTANT_PROACTIVE_SETTING, change: { set: value } } as never));
  assert.deepEqual(store.preferences.proactive(ACTOR), DEFAULT_ASSISTANT_PROACTIVE);
  write({ ...on, daily_tokens: 100_000 });
  assert.deepEqual(store.preferences.proactive(ACTOR), { ...on, daily_tokens: 100_000 });
  for (const wrong of [{ ...on, daily_suggestions: 0 }, { ...on, daily_tokens: 0 }, { ...on, daily_tokens: 1.5 }, { enabled: true }, { ...on, more: 1 }]) assert.throws(() => write(wrong), { code: "assistant.setting_invalid" });
  assert.deepEqual(store.preferences.proactive(ACTOR), { ...on, daily_tokens: 100_000 });
});

test("117-5 what nobody answered stands for three days, and an answer can be taken back", async () => {
  const { gate, look, later } = gateAt();
  const { look_id } = await look(), [first] = gate.keep(look_id, ["a", "b"], on);
  gate.answer(first!.suggestion_id, "declined");
  assert.deepEqual(gate.suggestions("p1").map(one => one.body), ["b"]);
  assert.equal(gate.reopen(first!.suggestion_id), true);
  assert.deepEqual(gate.suggestions("p1").map(one => one.body), ["a", "b"]);
  assert.deepEqual([gate.suggestion("p1", first!.suggestion_id)?.body, gate.suggestion("p2", first!.suggestion_id)], ["a", undefined], "a suggestion is known in its own project only");
  later(71); assert.equal(gate.suggestions("p1").length, 2);
  assert.deepEqual(gate.suggestions("p1", false).map(one => gate.lapsed(one)), [false, false]);
  later(2); assert.deepEqual(gate.suggestions("p1"), []);
  gate.answer(first!.suggestion_id, "declined");
  assert.deepEqual(gate.suggestions("p1", false).map(one => gate.lapsed(one)), [false, true], "only what nobody answered");
  assert.equal(gate.suggestions("p1", false).length, 2, "what was said is still known to the next look");
});

test("117-5 only the original looks count towards today's limit, including after taking over and restarting", async () => {
  const { store, db, gate, look, clock, later } = gateAt();
  const first = await look({}, { fresh: 20, output: 10 });
  gate.end(first.look_id, "done"); later(5);
  const second = await look({}, { fresh: 20, output: 10 });
  gate.end(second.look_id, "done");
  const work = `work-${second.look_id}`;
  store.usage.record(ACTOR, { work_id: work, run_id: "follow-up", ended_at: clock.now.toISOString(), input: 60, output: 10,
    cached_input: 0, fresh: 60, coverage: { input: "reported", output: "reported", cached_input: "reported" } });
  const reopened = new ProactiveGate(db, store.preferences, ACTOR, () => clock.now, () => clock.zone);
  assert.equal(store.usage.of(ACTOR, [work]).rounds, 2);
  assert.deepEqual([reopened.used().tokens, reopened.perLook(), reopened.spent({ ...on, daily_tokens: 100 })], [60, 30, null]);
});

test("117-5 a separate call keeps its reported subtotal without using up a look’s allowance", async () => {
  const { gate, store, clock, look } = gateAt();
  const { look_id } = await look(), work_id = `work-${look_id}`, ended_at = clock.now.toISOString();
  store.usage.record(ACTOR, { work_id, run_id: `run-${look_id}`, ended_at, input: 20, output: 10, cached_input: 0, fresh: 20,
    coverage: { input: "reported", output: "reported", cached_input: "reported" } });
  gate.end(look_id, "done");
  const told = (tokens: number) => ({ source: "reported" as const, tokens });
  const usage = callUsage([
    { input: told(40), output: told(3), cacheRead: told(10), promptIncludesCache: true },
    { input: told(20), output: told(2), cacheRead: { source: "unknown", tokens: undefined }, promptIncludesCache: true },
  ]);
  assert.deepEqual([usage.fresh, usage.coverage.cached_input], [50, "partial"]);
  store.usage.record(ACTOR, { work_id, run_id: `${CALL_USE}judgment`, ended_at, ...usage });
  const total = store.usage.of(ACTOR, [work_id]);
  assert.deepEqual([total.rounds, total.input, total.output, total.coverage.cached_input], [1, 80, 15, "partial"]);
  assert.deepEqual([gate.used().tokens, gate.perLook(), gate.spent({ ...on, daily_tokens: 40 })], [30, 30, null]);
});

test("117-5 incomplete receipts keep their subtotal in overall usage, never as a complete proactive charge", async () => {
  for (const [field, source, includesCache, expected] of [
    ["input", "partial", false, null], ["output", "partial-estimated", true, null], ["cached_input", "partial", true, null],
    ["cached_input", "unknown", false, 30], ["input", "estimated", true, 25], ["output", "estimated", false, 30],
  ] as const) {
    const { gate, store, clock, look, hold } = gateAt(), { look_id } = await look();
    const usage = { input: 20, output: 10, cached_input: 5, coverage: { input: "reported", output: "reported", cached_input: "reported", [field]: source } } as const;
    const fresh = freshInput(usage, includesCache, "round");
    store.usage.record(ACTOR, { ...usage, work_id: `work-${look_id}`, run_id: `run-${look_id}`, ended_at: clock.now.toISOString(), ...(fresh === undefined ? {} : { fresh }) });
    gate.end(look_id, "done");
    const total = store.usage.of(ACTOR, [`work-${look_id}`]);
    assert.deepEqual([total.input, total.output, gate.used().tokens, gate.perLook()], [20, 10, expected, expected], field);
    assert.equal(await hold({ project_id: "p2", preference: { ...on, daily_tokens: 100 } }), expected === null ? "use_unknown" : "look");
    if (expected === null) assert.equal(await hold({ project_id: "p2" }), "look");
  }
});

test("117-5 the previous time belongs to this project, including across days and interleaved openings", async () => {
  const { gate, ask, later } = gateAt();
  const begin = async (project_id: string, previous: string | null) => {
    const answer = await gate.begin(ask({ project_id }));
    assert.ok("look" in answer);
    assert.equal(answer.previous, previous);
    gate.runsIn(answer.look.look_id, "work-" + answer.look.look_id, "run-" + answer.look.look_id);
    gate.end(answer.look.look_id, "done");
    return answer.look.started_at;
  };
  const first = await begin("A", null); later(1);
  const other = await begin("B", null); later(3);
  const next = await begin("A", first); later(24);
  await begin("A", next); await begin("B", other);
});

test("117-5 a closed host and an explicit stop do not turn into completed reports on restart", async () => {
  const { db, store, clock, gate, look } = gateAt();
  assert.equal(gate.progress(), null);
  const first = await look();
  gate.endOpen("p1", "stopped");
  gate.end(first.look_id, "done");
  assert.equal(gate.progress(), "stopped");
  await look({ project_id: "p2" });
  const after = new ProactiveGate(db, store.preferences, ACTOR, () => clock.now, () => clock.zone);
  after.endOpen();
  assert.deepEqual([after.progress(), after.latest().find(one => one.project_id === "p1")!.outcome], ["unknown", "stopped"]);
});
