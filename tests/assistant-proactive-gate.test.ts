import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { ASSISTANT_PROACTIVE_SETTING, DEFAULT_ASSISTANT_PROACTIVE, type AssistantProactive } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { AssistantStore, ProactiveGate, forgetProactiveProject, type ProactiveAsk } from "@molis-ai/molis-work-app-local-host/testing";
import { CALL_USE, callUsage, freshInput, GLANCE_USE } from "../horizontal/assistant/dist/assistant-usage-ledger.js";

const ACTOR = "web-user", ZONE = "Asia/Shanghai";
const on: AssistantProactive = { ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true };

/** 09:00 in Shanghai on December 30, moved on by the test. */
function gateAt(start = "2026-12-30T01:00:00.000Z") {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db), clock = { now: new Date(start), zone: ZONE };
  const gate = new ProactiveGate(db, store.preferences, ACTOR, () => clock.now, () => clock.zone);
  const ago = (minutes: number) => new Date(clock.now.getTime() - minutes * 60_000).toISOString();
  /** Something changed a while ago and has rested since, and no model can be asked about it. */
  const ask = (over: Partial<ProactiveAsk> = {}): ProactiveAsk => ({ project_id: "p1", opened: true, from: "2026-12-01T00:00:00.000Z", preference: on, skills: true, held_until: null, changes: async () => ({ first_at: ago(20), last_at: ago(15) }), glance: async () => null, ...over });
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
  /** It ended with its hand-in, which was empty. */
  const done = ({ look_id }: { look_id: string }) => { gate.keep(look_id, [], on, "nothing_new"); gate.end(look_id, "done"); };
  return { db, store, clock, gate, ask, ago, later, look, hold, done };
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

test("117-7 the first time a day needs no change; after that it is what changed since, once an hour has passed, as often as it does", async () => {
  const { gate, look, hold, ask, later, ago, done } = gateAt(), asked: string[] = [];
  const first = await look({ changes: async () => { throw new Error("not asked the first time"); } });
  done(first);
  later(0.5);
  assert.deepEqual(await gate.begin(ask()), { hold: "settling", again_at: "2026-12-30T02:00:00.000Z" }, "an hour after the look before, however long it has rested");
  later(0.5);
  assert.equal(await hold({ changes: async since => { asked.push(since); return null; } }), "unchanged");
  assert.deepEqual(asked, [first.started_at]);
  for (let nth = 2; nth < 6; nth++) { const next = await look(); assert.equal(next.nth, nth); done(next); later(2); }
  assert.deepEqual((await gate.begin(ask({ changes: async () => ({ first_at: ago(5), last_at: ago(3) }) }))), { hold: "settling", again_at: new Date(Date.parse(ago(3)) + 10 * 60_000).toISOString() });
});

test("117-7 it waits until what changed has rested ten minutes, and no longer than thirty after the first of it", async () => {
  const { gate, look, hold, ask, later, ago, done } = gateAt();
  done(await look()); later(3);
  const changing = (first: number, last: number) => ({ changes: async () => ({ first_at: ago(first), last_at: ago(last) }) });
  assert.deepEqual(await gate.begin(ask(changing(4, 1))), { hold: "settling", again_at: ago(-9) });
  assert.deepEqual(await gate.begin(ask(changing(25, 1))), { hold: "settling", again_at: ago(-5) }, "still being written, it is looked at in the end");
  assert.equal(await hold(changing(30, 0)), "look");
});

test("117-7 a project that stands open is not looked over for the day turning, only for a change", async () => {
  const { look, hold, later, done } = gateAt();
  done(await look()); later(24);
  assert.equal(await hold({ opened: false, changes: async () => null }), "unchanged");
  const next = await look({ opened: false });
  assert.deepEqual([next.day, next.nth], ["2026-12-31", 1]);
  done(next); later(24);
  assert.equal(await hold({ changes: async () => { throw new Error("opened first that day, it needs none"); } }), "look");
});

test("117-7 what a glance finds not worth a look is not asked about again, and its use counts against the person's limit", async () => {
  const { gate, store, look, hold, later, clock, ago, done } = gateAt(), since: string[] = [];
  done(await look({}, { fresh: 100, output: 10 })); later(2);
  const upto = ago(15), glanced = { changes: async () => ({ first_at: ago(20), last_at: upto }), glance: async () => ({ answer: "not_worth" as const, run_id: "g1" }) };
  assert.equal(await hold(glanced), "not_worth");
  assert.equal(gate.used().tokens, null, "a limit is not held against a glance nobody has told the use of yet");
  store.usage.record(ACTOR, { work_id: "w", run_id: `${GLANCE_USE}g1`, ended_at: clock.now.toISOString(), input: 200, output: 5, cached_input: 0, fresh: 200, coverage: { input: "reported", output: "reported", cached_input: "reported" } });
  assert.deepEqual(gate.used(), { looks: 1, projects: 1, tokens: 315 });
  assert.equal(await hold({ preference: { ...on, daily_tokens: 300 } }), "used_enough");
  assert.deepEqual(gate.lastToday(), [{ project_id: "p1", at: clock.now.toISOString(), said: 0, quiet: "not_worth", outcome: "done" }]);
  assert.equal(await hold({ changes: async at => { since.push(at); return null; } }), "unchanged");
  assert.deepEqual(since, [upto], "only what changed after that");
  for (const answer of ["cannot_tell", "worth"] as const) { later(2); const again = await look({ glance: async () => ({ answer, run_id: null }) }); done(again); }
});

test("117-7 one put off until tomorrow is back then as if nobody had answered it, once more aloud, and its undo is the same as before", async () => {
  const { gate, look, later } = gateAt(), [one, two] = gate.keep((await look()).look_id, ["a", "b"], on), stand = () => gate.suggestions<string>("p1").map(({ body, put_off }) => [body, put_off]);
  const id = one!.suggestion_id;
  assert.equal(gate.speak(id), true);
  gate.answer(id, "declined");
  assert.equal(gate.putOff(id), true);
  assert.deepEqual([stand(), gate.suggestion("p1", id)!.answer, gate.speak(id)], [[["b", undefined]], "later", false]);
  assert.deepEqual([gate.reopen(id), stand(), gate.speak(id)], [true, [["a", undefined], ["b", undefined]], false], "taken back, it stands again and is not said twice");
  gate.putOff(id); gate.answer(two!.suggestion_id, "started");
  assert.equal(gate.putOff(two!.suggestion_id), false, "what was started is not put off");
  later(15);
  assert.deepEqual([stand(), gate.speak(id), gate.speak(id)], [[["a", "2026-12-31"]], true, false], "past midnight where the person is");
  later(48); assert.equal(stand().length, 1);
  later(24); assert.deepEqual([stand(), gate.lapsed(gate.suggestion("p1", id)!)], [[], true], "three days from the day it was back");
  const again = gateAt(), [other] = again.gate.keep((await again.look()).look_id, ["c"], on);
  again.gate.putOff(other!.suggestion_id); again.later(24);
  assert.deepEqual([again.gate.answer(other!.suggestion_id, "started"), again.gate.answer(other!.suggestion_id, "declined")], [true, false]);
});

test("117-7 a look that had nothing to say keeps why, and the day is told project by project", async () => {
  const { gate, look, later, clock } = gateAt();
  const first = await look(); gate.keep(first.look_id, [], on, "in_hand"); gate.end(first.look_id, "done"); later(1);
  const second = await look({ project_id: "p2" }); gate.keep(second.look_id, ["a"], on); gate.end(second.look_id, "done"); later(1);
  const third = await look({ project_id: "p3" });
  assert.deepEqual(gate.lastToday().map(({ project_id, said, quiet, outcome }) => [project_id, said, quiet, outcome]), [["p3", 0, null, "running"], ["p2", 1, null, "done"], ["p1", 0, "in_hand", "done"]]);
  gate.end(third.look_id, "done"); later(24); void clock;
  assert.deepEqual(gate.lastToday(), []);
});

test("117-5 a day is the person's own, also where they travel, and what was missed is not made up for", async () => {
  const { look, hold, clock, done } = gateAt("2026-12-30T15:30:00.000Z");
  done(await look());
  clock.now = new Date("2026-12-30T16:30:00.000Z");
  const next = await look();
  assert.deepEqual([next.day, next.nth], ["2026-12-31", 1], "past midnight in Shanghai");
  done(next);
  clock.zone = "America/Los_Angeles";
  assert.equal(await hold(), "settling", "back on December 30, where it looked only just now");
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
  db.prepare("INSERT INTO assistant_glances(glance_id,actor_id,project_id,day,at,upto,answer) VALUES ('g',?,'p1','2026-12-30','t','t','not_worth')").run(ACTOR);
  forgetProactiveProject(db, "p1");
  assert.deepEqual([gate.suggestions("p1", false), gate.latest(), gate.leftOut("p1"), gate.lastToday()], [[], [], false, []]);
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
  const { gate, ask, later, done } = gateAt();
  const begin = async (project_id: string, previous: string | null) => {
    const answer = await gate.begin(ask({ project_id }));
    assert.ok("look" in answer);
    assert.equal(answer.previous, previous);
    gate.runsIn(answer.look.look_id, "work-" + answer.look.look_id, "run-" + answer.look.look_id);
    done(answer.look);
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

test("117-7 a look that failed saw nothing: what changed before it is told to the next one, which the person's coming back sets off after an hour, once", async () => {
  const { gate, look, hold, ask, later, done } = gateAt("2026-12-29T01:00:00.000Z"), since: string[] = [], asked = { changes: async (from: string) => { since.push(from); return null; } };
  const yesterday = await look(); done(yesterday); later(24);
  const failed = await look(); gate.end(failed.look_id, "failed"); later(0.5);
  assert.equal(await hold(asked), "unchanged");
  assert.deepEqual(since.splice(0), [yesterday.started_at], "what changed overnight is still to be told");
  later(0.5);
  const answer = await gate.begin(ask({ changes: async () => { throw new Error("the day's first needs no change"); } }));
  assert.ok("look" in answer);
  assert.equal(answer.previous, yesterday.started_at);
  gate.runsIn(answer.look.look_id, "w2", "r2"); gate.end(answer.look.look_id, "failed"); later(2);
  assert.equal(await hold(asked), "unchanged");
  assert.deepEqual(since, [answer.look.started_at], "twice in a row it is not made up for again, or one that cannot succeed would be paid for every hour");
});

test("117-7 what the person chose while a change was judged holds (C-09)", async () => {
  const { gate, look, ask, later, done } = gateAt(); done(await look()); later(2);
  const chosen = { preference: on, held_until: null as string | null };
  const judged = (then: () => void) => ({ ...ask(), get preference() { return chosen.preference; }, get held_until() { return chosen.held_until; }, glance: async () => { then(); return { answer: "worth" as const, run_id: null }; } });
  assert.deepEqual(await gate.begin(judged(() => { chosen.held_until = "2026-12-31T00:00:00.000Z"; })), { hold: "held" });
  chosen.held_until = null; later(1);
  assert.deepEqual(await gate.begin(judged(() => { chosen.preference = { ...on, daily_suggestions: 0 }; })), { hold: "said_enough" });
  assert.equal(gate.underWay().length, 0);
});

test("117-7 a glance without an answer is asked again later, takes nothing as seen, and what it used counts", async () => {
  const { gate, store, look, hold, ask, later, clock, done } = gateAt(), since: string[] = [];
  const first = await look({}, { fresh: 100, output: 10 }); done(first); later(2);
  const answer = await gate.begin(ask({ glance: async (_changes, asked) => { asked("g1"); store.usage.record(ACTOR, { work_id: "w", run_id: `${GLANCE_USE}g1`, ended_at: clock.now.toISOString(), input: 200, output: 5, cached_input: 0, fresh: 200, coverage: { input: "reported", output: "reported", cached_input: "reported" } }); return "unread"; } }));
  assert.deepEqual(answer, { hold: "unread", again_at: new Date(clock.now.getTime() + 600_000).toISOString() });
  assert.deepEqual([gate.used().tokens, gate.lastToday().map(({ at }) => at)], [315, [first.started_at]]);
  assert.equal(await hold({ changes: async from => { since.push(from); return null; } }), "unchanged");
  assert.deepEqual(since, [first.started_at]);
});

test("117-7 a day on which a project was only glanced at says so, and what was said there keeps its time", async () => {
  const { gate, look, hold, later, clock, done } = gateAt(), glanced = { opened: false, glance: async () => ({ answer: "not_worth" as const, run_id: null }) };
  const first = await look(); gate.keep(first.look_id, ["a", "b"], on); gate.end(first.look_id, "done"); later(4);
  assert.equal(await hold(glanced), "not_worth");
  assert.deepEqual(gate.lastToday().map(({ at, said }) => [at, said]), [[first.started_at, 2]]);
  later(24);
  assert.equal(await hold(glanced), "not_worth");
  assert.deepEqual([gate.used(), gate.lastToday().map(({ at, said, quiet }) => [at, said, quiet])], [{ looks: 0, projects: 1, tokens: 0 }, [[clock.now.toISOString(), 0, "not_worth"]]]);
  void done;
});

test("117-7 the undo of an answer leaves one that was back from being put off standing, however long ago it was said", async () => {
  const { gate, look, later } = gateAt(), [one] = gate.keep((await look()).look_id, ["a"], on), id = one!.suggestion_id, stands = () => gate.suggestions<string>("p1").map(({ put_off }) => put_off);
  later(48); gate.putOff(id); later(28);
  assert.deepEqual(stands(), ["2027-01-02"]);
  gate.answer(id, "declined");
  assert.deepEqual([stands(), gate.reopen(id), stands()], [[], true, ["2027-01-02"]]);
  gate.putOff(id);
  assert.deepEqual([stands(), gate.reopen(id), stands()], [[], true, ["2027-01-02"]], "put off once more and taken back");
});

test("117-7 tomorrow is the next day also in the night that has an hour more", async () => {
  const { gate, look, clock } = gateAt("2026-11-01T06:30:00.000Z"); clock.zone = "America/Los_Angeles";
  const [one] = gate.keep((await look()).look_id, ["a"], on);
  clock.now = new Date("2026-11-01T07:10:00.000Z");
  gate.putOff(one!.suggestion_id);
  assert.deepEqual(gate.suggestions("p1"), [], "ten past midnight on a day of 25 hours");
  clock.now = new Date("2026-11-02T09:00:00.000Z");
  assert.equal(gate.suggestions("p1").length, 1);
});

test("117-7 a glance that failed and told of no use does not stop the day under a limit; a look made up for is what the day is told by", async () => {
  const { gate, look, ask, later, done } = gateAt(), limited = { ...on, daily_tokens: 1000 };
  const failed = await look({ preference: limited }, { fresh: 10, output: 1 }); gate.end(failed.look_id, "failed"); later(1);
  assert.equal(gate.progress(), "failed");
  const again = await look({ preference: limited }, { fresh: 20, output: 2 }); done(again); later(2);
  assert.equal(gate.progress(), "done");
  assert.deepEqual(await gate.begin(ask({ preference: limited, glance: async (_changes, asked) => { asked("g1"); return "unread"; } })).then(answer => "hold" in answer && answer.hold), "unread");
  assert.deepEqual([gate.used().tokens, gate.spent(limited)], [33, null]);
});

test("117-7 a look the person stopped is not made up for", async () => {
  const { gate, look, hold, later } = gateAt(), since: string[] = [];
  const stopped = await look(); gate.end(stopped.look_id, "stopped"); later(2);
  assert.equal(await hold({ changes: async from => { since.push(from); return null; } }), "unchanged");
  assert.deepEqual(since, [stopped.started_at]);
});

test("117-8 a draft stands as long as its suggestion does, and is erased with it", async () => {
  const { db, store, clock, gate, look, later } = gateAt();
  const rows = () => (db.prepare("SELECT body FROM assistant_drafts ORDER BY body").all() as { body: string }[]).map(({ body }) => JSON.parse(body) as string);
  const many = { ...on, daily_suggestions: 9 }, { look_id } = await look(), [a, b, c, d] = gate.keep(look_id, ["a", "b", "c", "d"], many) as { suggestion_id: string }[];
  for (const [one, body] of [[a, "A"], [b, "B"], [c, "C"], [d, "D"]] as const) assert.equal(gate.keepDraft(look_id, one!.suggestion_id, body, on), true);
  assert.equal(gate.keepDraft(look_id, "made-up", "X", on), false);
  gate.answer(a!.suggestion_id, "started"); gate.answer(b!.suggestion_id, "withdrawn"); gate.answer(c!.suggestion_id, "declined");
  assert.deepEqual(rows(), ["C", "D"], "what was started has it in its conversation");
  gate.tidyDrafts(false);
  gate.reopen(c!.suggestion_id);
  assert.equal(gate.draft<string>(c!.suggestion_id)?.body, "C", "the undo brings one back whole");
  gate.answer(c!.suggestion_id, "declined"); gate.end(look_id, "done"); later(2); await look({ preference: many });
  assert.deepEqual(rows(), ["D"], "the next look clears what was dismissed");
  gate.putOff(d!.suggestion_id); later(24 * 3); gate.tidyDrafts();
  assert.deepEqual(rows(), ["D"], "one put off stands its three days from the day it is back");
  later(24);
  new ProactiveGate(db, store.preferences, ACTOR, () => clock.now, () => clock.zone).tidyDrafts();
  assert.deepEqual(rows(), [], "a Host that starts clears what nobody answered in its time");
  gate.endOpen();
  const { look_id: again } = await look({ project_id: "p9" }), [e] = gate.keep(again, ["e"], on);
  gate.keepDraft(again, e!.suggestion_id, "E", on);
  forgetProactiveProject(db, "p9");
  assert.deepEqual(rows(), [], "a deleted project takes its drafts along");
});

test("117-8 once a look handed in it is done, whatever became of what it went on to write", async () => {
  for (const close of [(gate: ProactiveGate, id: string) => gate.end(id, "failed"), (gate: ProactiveGate) => gate.endOpen(), (gate: ProactiveGate) => gate.endOpen("p1", "stopped")]) {
    const { gate, look } = gateAt(), { look_id } = await look();
    gate.keep(look_id, ["a"], on); close(gate, look_id);
    assert.equal(gate.progress(), "done");
  }
});

test("117-8 what stood in the open list was seen once, in its own project", async () => {
  const { gate, look, later } = gateAt(), [one, two] = gate.keep((await look()).look_id, ["a", "b"], on);
  const seen = () => gate.suggestions("p1", false).map(({ seen_at }) => seen_at);
  gate.seen("p2", [one!.suggestion_id]); assert.deepEqual(seen(), [null, null]);
  gate.seen("p1", [one!.suggestion_id]); const [at] = seen(); assert.ok(at);
  later(1); gate.seen("p1", [one!.suggestion_id, two!.suggestion_id]);
  assert.deepEqual([seen()[0], seen()[1] !== at], [at, true], "the first time is the one that is kept");
  assert.equal(gate.speak(one!.suggestion_id), false, "what the person saw in the list needs no announcing");
  gate.putOff(one!.suggestion_id); later(24); gate.seen("p1", [one!.suggestion_id]);
  assert.equal(gate.speak(one!.suggestion_id), true, "put off, it may speak up once more when it is back");
});

test("117-8 a draft is dropped only as it was read: the one that took its place meanwhile stays", async () => {
  const { gate, look, clock } = gateAt(), { look_id } = await look(), id = gate.keep(look_id, ["a"], on)[0]!.suggestion_id;
  gate.keepDraft(look_id, id, "first", on);
  const { written_at } = gate.draft(id)!;
  clock.now = new Date(clock.now.getTime() + 1000); gate.keepDraft(look_id, id, "second", on);
  gate.dropDraft(id, written_at); assert.equal(gate.draft(id)!.body, "second");
  gate.dropDraft(id); assert.equal(gate.draft(id), undefined);
});
