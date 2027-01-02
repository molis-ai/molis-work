import assert from "node:assert/strict";
import test from "node:test";
import "./fixtures/studio-page-words.js";
import { installTextForTest, listArg, t as frameWords } from "@molis-ai/molis-work-plugin-sdk/ui";
import { chinesePagePacks, withPagePacks } from "./fixtures/page-text-packs.js";
import { MODEL_PROVIDER_REASONS } from "@molis-ai/molis-work-contracts/services/models";
import { headView, mendWords, panelView, startView, stoppedWhy, usesView } from "../horizontal/plugin-studio/src/browser/views.js";
import { t as said } from "../horizontal/plugin-studio/src/browser/page.js";
import { against, asked, connected, doingNow, done, notDone, ruleParts, stageOf, standingPicks, type StudioFacts, toLookAt, unread, unseen, working } from "../horizontal/plugin-studio/src/browser/facts.js";
import { afterView, cutView, foundIn } from "../horizontal/plugin-studio/src/browser/change.js";
import { threadTurns } from "../horizontal/plugin-studio/src/browser/talk.js";

// Batch 114-2: which screen a draft shows follows from what is on record. The Studio keeps no step, so every way of getting to the same
// records (closing the page, stopping, answering from elsewhere) must lead to the same screen.

const round = (phase: string, more: object = {}) => ({ ref: { session_id: "s", run_id: "r" }, phase, ended_at: ["completed", "failed", "stopped"].includes(phase) ? "2026-12-29T00:00:00Z" : null, awaiting_input: [], turns: [], activity: [], ...more });
const session = (latest: object | null, more: object = {}) => ({ session: { runtime_id: "prologue", session_id: "s" }, title: "", runs: [], latest_run: latest, ...more });
const plan = (options: { id: string }[], chosen: object = {}) => ({ plan: { steps: [], options: options.map(one => ({ title: one.id, why: "", ...one })), pages: [], rules: [], uses: [] }, chosen, choose_again: false });
const build = (version: string) => ({ kept_id: 1, version, created_at: "2026-12-29T00:00:00Z", words: null, own: true, views: [], actions: [] });
const facts = (more: object = {}): StudioFacts => ({
  draft: { build_uuid: "b", plugin_uuid: "p", title: "Expenses", created_at: "", updated_at: "" }, installed: null, session: null, waits: null, resting: false, stopped: false,
  plan: { plan: null, chosen: {}, choose_again: false }, qa: { version: null, look: null, drawn: [], requirements: [] }, builds: [], uses: null, ...more,
}) as unknown as StudioFacts;
const requirement = (more: object = {}) => ({ requirement_id: "q1", via: "action" as const, statement: "a", expected: "b", result: null, ...more });
const waiting = (state = "waiting") => ({ session_id: "s", wait: { wait_id: "w", run_id: "r", state } });

test("the screen follows from the records, whatever led to them", () => {
  const ways = plan([{ id: "o1" }, { id: "o2" }]), picked = plan([{ id: "o1" }, { id: "o2" }], { option: "o1" }), on = session(round("running")), over = session(round("completed"));
  const cut = session(round("reconcile-required", { ended_at: null }), { recovery: { required: true } });
  const screens: [string, StudioFacts][] = [
    ["talk", facts()],
    ["talk", facts({ session: on })],
    ["pick", facts({ session: over, plan: ways })],
    // The assistant is still ending the turn it proposed them in.
    ["pick", facts({ session: on, plan: ways })],
    // Built only to try something out, or not looked at yet: the ways come first. Made and checked without a choice, it is made.
    ["pick", facts({ session: over, plan: ways, builds: [build("1")] })],
    ["pick", facts({ session: over, plan: ways, builds: [build("1")], qa: { version: "1", look: null, drawn: [], requirements: [requirement()] } })],
    ["ready", facts({ session: over, plan: ways, builds: [build("1")], qa: { version: "1", look: null, drawn: [], requirements: [requirement({ result: "passed" })] } })],
    ["make", facts({ session: on, plan: picked })],
    ["make", facts({ session: on, qa: { version: null, look: null, drawn: [], requirements: [requirement()] } })],
    ["make", facts({ session: on, plan: picked, builds: [build("1")] })],
    // Its members are at work between the assistant's turns.
    ["make", facts({ session: over, waits: waiting(), plan: picked })],
    ["halted", facts({ session: session(round("stopped")), plan: picked })],
    ["halted", facts({ session: session(round("reconcile-required", { ended_at: null }), { recovery: { required: true } }), plan: picked })],
    ["ready", facts({ session: over, plan: picked, builds: [build("1")] })],
    // Something of it runs, and it was cut off before anybody checked it: that is not made. What was checked is, however the turn ended.
    ["halted", facts({ session: cut, plan: picked, builds: [build("1")], qa: { version: "1", look: null, drawn: [], requirements: [requirement()] } })],
    ["halted", facts({ session: session(round("failed")), plan: picked, builds: [build("1")], qa: { version: "1", look: null, drawn: ["client.css:1 color"], requirements: [requirement({ result: "passed" })] } })],
    // Stopped between two of its turns, the last of which ended well: that is not made either.
    ["halted", facts({ session: over, stopped: true, plan: picked, builds: [build("1")], qa: { version: "1", look: null, drawn: [], requirements: [requirement()] } })],
    ["ready", facts({ session: cut, plan: picked, builds: [build("1")], qa: { version: "1", look: null, drawn: [], requirements: [requirement({ result: "passed" })] } })],
    ["ready", facts({ session: over, plan: picked, builds: [build("1")], qa: { version: "1", look: null, drawn: [], requirements: [requirement()] } })],
    ["trial", facts({ session: over, plan: picked, builds: [build("1")], installed: { trial: true, content: "c", current: true, renewal: null } })],
    // Changing it takes nothing away from the person who uses it.
    ["trial", facts({ session: on, plan: picked, builds: [build("1")], installed: { trial: true, content: "c", current: true, renewal: null } })],
    ["kept", facts({ session: over, plan: picked, builds: [build("1")], installed: { trial: false, content: "c", current: true, renewal: null } })],
  ];
  assert.deepEqual(screens.map(([, given]) => stageOf(given)), screens.map(([screen]) => screen));
});

test("a turn that is on counts before the last read of the session, and one held for the person is not work", () => {
  const ended = facts({ session: session(round("completed")) });
  assert.equal(working(ended), false);
  assert.equal(working(ended, round("running") as never), true);
  assert.equal(working(facts({ session: session(round("completed")), waits: { ...waiting(), continuation: { state: "blocked" } } })), false);
  // Closed meanwhile, its team goes on only once the person does: nothing is said to be under way, and there is something to go on with.
  const left = { session: session(round("completed")), waits: { ...waiting("failed"), continuation: { state: "eligible", auto: true } }, builds: [build("1")], qa: { version: "1", look: null, drawn: [], requirements: [requirement()] } };
  assert.deepEqual([working(facts(left)), stageOf(facts(left))], [true, "make"]);
  assert.deepEqual([working(facts({ ...left, resting: true })), stageOf(facts({ ...left, resting: true }))], [false, "halted"]);
});

test("questions of the assistant's come before those of its members, each with whose it is", () => {
  const own = { pending_id: "1", prompt: "Which day?" }, member = { subagent_id: "m", parent_run: { session_id: "s", run_id: "r" }, child_run: { session_id: "c", run_id: "x" }, question: { pending_id: "2", prompt: "Which colour?" } };
  const found = asked(facts({ session: session(round("awaiting-input", { awaiting_input: [own] })), waits: { session_id: "s", asks: [member] } }));
  assert.deepEqual(found.map(one => [one.pending_id, one.part?.subagent_id]), [["1", undefined], ["2", "m"]]);
  // The stream names the question; the card comes with the session.
  const live = round("awaiting-input", { awaiting_input: [{ pending_id: "1", unavailable_code: "loading" }] }), read = session(round("awaiting-input", { awaiting_input: [{ ...own, view: {} }] }));
  assert.deepEqual(asked(facts({ session: read }), live as never).map(unread), [false]);
  assert.deepEqual(asked(facts({ session: session(round("running")) }), live as never).map(unread), [true]);
  // Cut off with Molis Work, it can be answered no more: the page offers to go on instead.
  assert.deepEqual(asked(facts({ session: session(round("reconcile-required", { awaiting_input: [own] }), { recovery: { required: true } }) })), []);
  // A turn that is over asks nothing any more.
  assert.deepEqual(asked(facts({ session: session(round("stopped", { awaiting_input: [own] })) })), []);
});

test("the one line names the most particular step that runs", () => {
  const task = (id: string, state: string, parent?: string) => ({ id, generation: 1, title: id, title_from: "ai", state, ...(parent ? { parent } : {}) });
  assert.equal(doingNow(null), null);
  assert.equal(doingNow({ session_id: "s", version: 1, tasks: [task("all", "running"), task("page", "running", "all"), task("later", "waiting", "all")] } as never), "page");
  assert.equal(doingNow({ session_id: "s", version: 1, tasks: [task("all", "done")] } as never), null);
});

test("a rule shows the word the person chose in its place, and one without a word is said as it is", () => {
  const rule = { id: "r1", text: "Ask {days} after a quote", choices: ["7 days later", "3 days later"] };
  assert.deepEqual(ruleParts(rule, {}).map(part => part.text), ["Ask ", "7 days later", " after a quote"]);
  assert.equal(ruleParts(rule, { r1: "3 days later" })[1]!.text, "3 days later");
  assert.deepEqual(ruleParts({ ...rule, text: "Never delete" }, {}), [{ text: "Never delete" }]);
});

test("what the person picked goes along as far as the plan still offers it", () => {
  const plan = { steps: [], options: [], uses: [], pages: [{ id: "p1", title: "List", why: "" }, { id: "p3", title: "Board", why: "" }], rules: [{ id: "r1", text: "Ask {days}", choices: ["7 days", "3 days"] }, { id: "r2", text: "{Always} keep", choices: ["Always", "Never"] }] };
  assert.deepEqual(standingPicks(plan, { later: ["p2", "p3"], rules: { r1: "3 days", r2: "Sometimes", r9: "gone" } }), { later: ["p3"], rules: { r1: "3 days" } });
});

test("only what a build holds is connected, and only what QA could not see is left to the person", () => {
  const use = (state: string) => ({ kind: "permission", id: state, asked: false, available: true, state });
  assert.equal(connected({ from: "package", uses: [use("written"), use("added"), use("planned")] } as never), 2);
  const seen = { version: "2", requirements: [requirement({ result: "passed" }), requirement({ requirement_id: "q2", result: "unverifiable" }), requirement({ requirement_id: "q3", result: "unverifiable", person: { result: "right", version: "2" } }),
    requirement({ requirement_id: "q4", result: "unverifiable", person: { result: "right", version: "1" } })] };
  assert.deepEqual(toLookAt(seen as never).map(one => one.requirement_id), ["q2", "q4"], "what they saw on an earlier build says nothing of this one");
});

test("B3 what was built is held against the plan by their records: what is more, what is missing, and what was put off", () => {
  const use = (id: string, state: string) => ({ kind: "permission", id, state, asked: false, available: true }), uses = [use("storage:private", "written"), use("notifications:write", "added"), use("model:invoke", "planned")];
  const agreed = { plan: { steps: [], options: [], rules: [], uses: [], pages: [{ id: "p1", title: "Clients", why: "" }, { id: "p2", title: "Quotes", why: "" }] }, chosen: { later: ["p2"] }, choose_again: false };
  const ids = (given: object) => { const { added, left, later } = against(facts(given)); return [added.map(({ id }) => id), left.map(({ id }) => id), later]; };
  assert.deepEqual(ids({ plan: agreed, uses: { from: "package", uses } }), [["notifications:write"], ["model:invoke"], ["Quotes"]]);
  // Before there is a build all of it is only planned, and nothing of that is missing yet.
  assert.deepEqual(ids({ plan: agreed, uses: { from: "plan", uses: [use("model:invoke", "planned")] } }), [[], [], ["Quotes"]]);
  assert.deepEqual(ids({ uses: { from: "package", uses } }), [[], [], []], "nothing was agreed on, so nothing is more or less");
});

test("B4 B7 the conversation is read a turn at a time: what the person said and handed over, their answers where they were asked, what came of it, and what they added on the way", () => {
  const given = (input_id: string, text: string) => ({ ref: { input_id }, text, written_by: "person" }), frozen = { text_materials: [], image_materials: [] };
  const brought = (title: string, digit: string) => ({ material_id: `ca_${digit.repeat(64)}`, title });
  const handed = { ...frozen, text_materials: [{ material_id: "studio-plan", title: "The plan" }, brought("November.xlsx", "a")], image_materials: [brought("taxi.png", "b")] };
  const turn = (turn_id: string, kind: string, text: string, sequence: number, more = {}) => ({ turn_id, kind, text, sequence, ...more });
  const rounds = [
    { ref: { session_id: "s", run_id: "1" }, original_input: given("i1", "Track contracts"), frozen: handed, turns: [turn("a", "user", "Track contracts", 1), turn("b", "assistant", "Looking first", 2), turn("c", "assistant", "Three ways to do it", 6)],
      activity: [{ call_id: "w", sequence: 3, name: "write", state: "failed", summary: "write", error_code: "TOOL_ARGUMENTS_INVALID", output: "The \"write\" tool requires \"text\"." }, { call_id: "q", sequence: 4, answers: [{ values: ["30 days before", "<b>mine</b>"] }] }, { call_id: "helper", sequence: 5, answered_by_parent: true, answers: [{ values: ["not theirs"] }] }] },
    { ref: { session_id: "s", run_id: "2" }, original_input: given("i1", "Track contracts"), frozen: { ...frozen, continued_from: {} }, turns: [turn("a", "user", "Track contracts", 1), turn("d", "assistant", "It is ready", 3)], activity: [] },
    { ref: { session_id: "s", run_id: "3" }, original_input: given("i2", "Make it red"), frozen, turns: [turn("a", "user", "Make it red", 1), turn("e", "user", "and larger", 2, { steer: { id: "x", state: "read" } }), turn("f", "assistant", "Red and larger", 3)], activity: [] },
  ];
  const words = (html: string) => html.replace(/<[^>]+>/g, "|").split("|").map(one => one.trim()).filter(Boolean);
  const turns = threadTurns(rounds as never);
  // All of what is said, and nothing of what the tools answered.
  assert.deepEqual(turns.map(words), [["November.xlsx", "taxi.png", "Track contracts", "30 days before\n&lt;b&gt;mine&lt;/b&gt;", "[plugin-builder.page.thread.earlier]", "Three ways to do it", "It is ready"], ["Make it red", "and larger", "Red and larger"]]);
  assert.equal(turns[1]!.match(/data-receipt=/gu)?.length, 1, "only what was said while a round was on has a receipt");
  assert.deepEqual(threadTurns([]), []);
});

test("the first screen distinguishes untested, needs a person and passed, and only the matching open trial can answer", t => {
  t.after(installTextForTest({ locale: "en", packs: [] }));
  const render = (results: (string | null)[], installed: object | null = null, onTrial: string | null = null, previous = false) => {
    const requirements = results.map((result, i) => requirement({ requirement_id: `r${i}`, result, expected: `Check row ${i}`, evidence: "No data" }));
    const f = facts({ builds: [build("B")], installed, qa: { requirements, version: "B", drawn: [], look: null, previous } });
    return headView(f, { change, stage: stageOf(f), working: false, onTrial, busy: null, stopped: null, now: "", drawing: false, picking: { later: new Set(), rules: {} } });
  };
  const done = "[plugin-builder.page.ready.title]", ask = "[plugin-builder.page.ready.check]", button = "[plugin-builder.page.look.right]";
  assert.ok(render(["passed"]).includes(done));
  for (const results of [[], [null], ["unverifiable"], ["failed", "unverifiable", null]]) assert.ok(!render(results).includes(done));
  const check = render(["unverifiable"]);
  assert.ok(check.includes(ask) && check.includes("Check row 0") && !check.includes(button));
  assert.ok(render(["failed", "unverifiable", null]).includes(ask));
  assert.ok(render(["failed", "unverifiable", null]).includes('data-act="try"'), "what a check says never keeps them from trying it");
  assert.ok(render([null]).includes("[plugin-builder.page.ready.unseen]"));
  assert.ok(render(["passed"], null, null, true).includes("[plugin-builder.page.ready.previous]"));
  const trial = { trial: true, current: true, content: "second", version: "B", renewal: null, tables_waiting: 0, tables_replacing: [], tables_untaken: [] };
  const canAnswer = (installed: object, visible: string | null) => render(["unverifiable"], installed, visible).includes(button);
  assert.equal(canAnswer({ ...trial, current: false }, "second"), false);
  assert.equal(canAnswer({ ...trial, version: "A" }, "second"), false);
  assert.equal(canAnswer(trial, null), false);
  assert.equal(canAnswer(trial, "first"), false);
  assert.equal(canAnswer(trial, "second"), true);
});

test("why a turn is over is said by its kind: only the person's own stop is theirs, and each way a model fails says what helps", () => {
  const why = (phase: string, more: object = {}) => stoppedWhy(facts({ session: session(round(phase, more)) }));
  assert.equal(why("completed"), null);
  assert.equal(why("stopped"), "[plugin-builder.page.stopped.by-you]");
  assert.equal(why("stopped", { stop_reason_code: "person" }), "[plugin-builder.page.stopped.by-you]");
  // The platform ended it: the model gave no sign of life, or a guard stepped in.
  assert.equal(why("stopped", { stop_reason_code: "host" }), "[plugin-builder.page.stopped.failed]");
  assert.equal(why("cancelled"), "[plugin-builder.page.stopped.failed]");
  assert.equal(why("failed"), "[plugin-builder.page.stopped.failed]");
  const words = Object.fromEntries(Object.keys(MODEL_PROVIDER_REASONS).map(reason => [reason, why("failed", { model_failure: reason })?.slice("[plugin-builder.page.stopped.".length, -1)]));
  assert.deepEqual(words, { key_rejected: "model", permission_denied: "model", request_refused: "model", keyless_remote: "model", check_failed: "model", quota_exhausted: "model-limit", rate_limited: "model-limit",
    provider_failed: "model-away", unreachable: "model-away", timed_out: "model-away", response_invalid: "model-away", context_overflow: "model-room", content_refused: "model-refused", output_truncated: "model-cut" });
});

const change = { stays: false, trying: false, shown: new Set<string>() };
const shown = { change, onTrial: "one", working: false, busy: null, stopped: null, now: "", drawing: false, picking: { later: new Set<string>(), rules: {} } };
test("what they found wrong in what they try stays in sight with the way to have it changed, until another version is there", t => {
  t.after(installTextForTest({ locale: "en", packs: [] }));
  const head = (version: string, more: object = {}) => {
    const f = facts({ builds: [build(version)], installed: { trial: true, current: true, content: "one", version, renewal: null, tables_waiting: 0, tables_replacing: [], tables_untaken: [] },
      qa: { requirements: [requirement({ result: "unverifiable", statement: "The total is right", person: { version: "A", result: "wrong" } })], version, drawn: [], look: null } });
    return headView(f, { ...shown, stage: "trial", ...more });
  };
  const fix = 'data-act="fix"', fine = "[plugin-builder.page.trial.title]", wrong = "[plugin-builder.page.trial.wrong]";
  assert.ok(head("A").includes(fix) && head("A").includes("The total is right") && head("A").includes(wrong) && !head("A").includes(fine));
  // It is being changed; and then there is another one to look at.
  assert.ok(!head("A", { working: true }).includes(fix) && !head("A", { working: true }).includes(wrong));
  assert.ok(!head("B").includes(fix) && head("B").includes(fine) && head("B").includes("[plugin-builder.page.look.right]"));
});

test("the last build that worked is there to go back to while the source does not work, and is no earlier one otherwise", t => {
  t.after(installTextForTest({ locale: "en", packs: [] }));
  const back = (previous: boolean) => {
    const f = facts({ builds: [{ ...build("B"), kept_id: 2 }, build("A")], qa: { requirements: [], version: "B", drawn: [], look: null, previous } });
    return [...panelView(f, { ...shown, stage: "ready" }).matchAll(/data-act="back-to" data-value="([AB])"/gu)].map(([, version]) => version);
  };
  assert.deepEqual([back(false), back(true)], [["A"], ["B", "A"]]);
});

test("what cannot be used now says whether the tool starts without it", t => {
  t.after(installTextForTest({ locale: "en", packs: [] }));
  const says = (more: object) => usesView({ from: "package", uses: [{ kind: "action", id: "signin.list", title: "Who came", asked: false, state: "written", available: false, ...more }] });
  assert.ok(says({}).includes("[plugin-builder.page.uses.missing]"));
  assert.ok(says({ without: "You type them in" }).includes("You type them in"));
  assert.ok(says({ needed: true, without: "You type them in" }).includes("[plugin-builder.page.uses.missing-needed]"));
});

const acts = (html: string) => [...html.matchAll(/data-act="([^"]+)"/gu)].map(([, act]) => act);
/** Everything a draft can stand at, one of each kind with every one of the others. What is wrong with each is written beside it, and not worked out as the page does. */
const TRIED = "The imported table goes in once more.";
function everyStand(): { readonly name: string; readonly given: StudioFacts; readonly cut: boolean; readonly asks: boolean; readonly under: boolean; readonly short: boolean; readonly lost: boolean; readonly behind: boolean }[] {
  const question = { pending_id: "1", prompt: "Which day?", view: {} }, members = (more: object = {}) => ({ session: session(round("completed")), waits: { ...waiting(), ...more } });
  const turns: [string, object, { cut?: true; asks?: true; under?: true }][] = [
    ["said nothing", {}, {}], ["at work", { session: session(round("running")) }, { under: true }], ["asks", { session: session(round("awaiting-input", { awaiting_input: [question] })) }, { under: true, asks: true }],
    ["over", { session: session(round("completed")) }, {}], ["stopped", { session: session(round("stopped")) }, { cut: true }], ["no model", { session: session(round("failed", { model_failure: "quota_exhausted" })) }, { cut: true }],
    ["cut off", { session: session(round("reconcile-required", { ended_at: null }), { recovery: { required: true } }) }, { cut: true }], ["closed", { session: session(round("completed")), resting: true }, { cut: true }],
    ["stopped between", { session: session(round("completed")), stopped: true }, { cut: true }], ["members", members(), { under: true }],
    ["a member asks", members({ asks: [{ subagent_id: "m", question: { ...question, pending_id: "2" } }] }), { under: true, asks: true }],
  ];
  const ways = [{ id: "o1" }, { id: "o2" }], plans: [string, object][] = [["no plan", { plan: null, chosen: {}, choose_again: false }], ["to pick", plan(ways)], ["picked", plan(ways, { option: "o1" })]];
  const checks: [string, (string | null)[], boolean][] = [["nothing asked", [], true], ["unseen", [null], true], ["passed", ["passed"], false], ["failed", ["failed", "passed"], true], ["theirs to see", ["unverifiable", "passed"], false]];
  const LOST = "leaves something behind", builds: [string, object, boolean][] = [["built", {}, false], ["drawn", { drawn: ["client.css:1 color"] }, true], [LOST, { moved: [{ code: "plugin.declaration.moved_step_missing", text: "The step that copies costs into costs_2 is gone" }] }, true],
    ["leaves nothing behind", { moved: [{ code: "plugin.declaration.moved_table_dropped", text: "The schema no longer declares costs" }, { code: "plugin.declaration.index_changed", text: "The index by_day on costs is declared differently" }, { code: "plugin.declaration.moved_reference_left", text: "notes.cost refers to costs" }] }, true], ["last does not build", { previous: true }, true]];
  const copy = { content: "c", renewal: null, found: null, tables_waiting: 0, tables_replacing: [], tables_untaken: [] };
  const places: [string, object | null, boolean][] = [["not in", null, false], ["tried", { ...copy, trial: true, current: true, version: "1" }, false], ["tried, an earlier one", { ...copy, trial: true, current: false, version: null }, true],
    ["kept", { ...copy, trial: false, current: true, version: "1" }, false], ["kept, an earlier one", { ...copy, trial: false, current: false, version: null }, true], ["kept, and the next one was tried", { ...copy, trial: false, current: false, version: null, found: TRIED }, true]];
  return turns.flatMap(([turn, at, { cut = false, asks = false, under = false }]) => plans.flatMap(([planned, its]) => checks.flatMap(([check, results, open]) => [
    ...builds.flatMap(([made, more, wrong]) => places.map(([place, installed, behind]) => ({ name: [turn, planned, check, made, place].join(", "), cut, asks, under, short: open || wrong, lost: made === LOST, behind,
      given: facts({ ...at, plan: its, installed, builds: [build("1")], qa: { version: "1", look: null, drawn: [], requirements: results.map((result, i) => requirement({ requirement_id: `r${i}`, result })), ...more } }) }))),
    ...(results.every(result => result === null) ? [{ name: [turn, planned, check, "no build"].join(", "), cut, asks, under, short: true, lost: false, behind: false, given: facts({ ...at, plan: its, qa: { version: null, look: null, drawn: [], requirements: results.map(result => requirement({ result })) } }) }] : []),
  ])));
}
const screen = (given: StudioFacts) => {
  const { installed } = given, tried = installed && !installed.trial && !installed.current;
  // What they keep was tried with the new version before it is offered: what was found is in what that try says, for each of their places.
  const update = tried ? { of: "2", told: { spaces: installed.found ? [{ partition_id: "own", name: "Mine", held_back: false, entries: { before: 3, after: 2 }, findings: [{ code: "rows-left", text: installed.found }] }] : [] } } : undefined;
  const state = { ...shown, change: { ...change, ...(update ? { update } : {}) } as never, stage: stageOf(given), working: working(given) && !asked(given).length, stopped: stoppedWhy(given) };
  return headView(given, state) + panelView(given, state);
};

test("however a draft stands: a version is said to be made better only when it is done, and what was cut off is said on every screen with the way to go on", t => {
  t.after(installTextForTest({ locale: "en", packs: [] }));
  const word = (key: string) => `[plugin-builder.page.update.${key}]`, newer = ["waits", "unfinished", "newer", "previous", "misfits", "found", "ready", "stops"].map(word), wrong: string[] = [];
  const stands = everyStand();
  for (const { name, given, cut, asks, under, short, lost, behind } of stands) {
    const html = screen(given), { found } = given.installed ?? {}, kept = given.installed?.trial === false, says = newer.filter(one => html.includes(one)), presses = acts(html), fail = (what: string) => wrong.push(`${what}: ${name}`), done = !cut && !under && !short;
    if (says.length !== (behind && (!under || asks) ? 1 : 0)) fail(`says ${says.length} things of the version that is not in use`);
    const ready = word(kept ? "ready" : "waits"), wrongly = word(kept ? "stops" : "found");
    if ((says.includes(word("waits")) || says.includes(word("ready"))) && !done) fail("calls it better though it is not done");
    if (behind && done && !found && !says.includes(ready)) fail("does not say that it is done");
    if (says.length && (says.includes(wrongly) !== !!found || found && !html.includes(TRIED))) fail("does not say what was found as it was tried, or says so where nothing was");
    if (says.length && found ? !presses.includes("mend") || !html.includes(word(kept ? "have-fixed" : "try-anyway")) : presses.includes("mend")) fail("does not offer to have that mended, or does where nothing is wrong");
    if (says.length && !found && says.includes(word("misfits")) !== lost) fail("says what would not be seen where nothing is lost, or does not where it is");
    if (/costs|by_day/u.test(html)) fail("names what only the plugin's code does");
    if (says.length && !kept && html.includes(done || found ? word("try-first") : word("swap"))) fail("names the press for the other");
    // What they keep: nothing puts a version in that leaves something of theirs behind.
    if (says.length && kept && presses.includes("swap") === !!found) fail("offers to put in what would leave something behind, or does not where nothing would");
    if (cut && !html.includes("[plugin-builder.page.stopped.")) fail("does not say why it is not going on");
    const goesOn = cut || stageOf(given) === "halted" || behind && !done && !under && !found;
    if (goesOn !== presses.includes("go-on")) fail("offers to go on where it should not, or does not where it should");
    if (presses.filter(act => act === "go-on").length > 1) fail("offers to go on twice");
  }
  // Into the project they tried it on it goes once it is kept for good, and no sooner; what is in it by then is no longer offered.
  for (const { name, given } of stands) {
    const stage = stageOf(given), drawn = (joined: boolean) => acts(headView(given, { ...shown, stage, join: { name: "Trip", joined } })).filter(act => act === "join").length;
    if (drawn(false) !== (stage === "kept" ? 1 : 0) || drawn(true)) wrong.push(`offers the project where it should not, or does not where it should: ${name}`);
  }
  assert.deepEqual(wrong, []);
  // The round that is followed is over before the record says so: for that moment nothing is known of how far the version is, and then it is.
  const on = { ...stands.find(({ name }) => name === "at work, picked, unseen, built, tried, an earlier one")!.given }, ended = round("completed") as never;
  const moment = headView(on, { ...shown, stage: stageOf(on, ended), working: working(on, ended), stopped: stoppedWhy(on, ended), live: ended });
  assert.deepEqual(newer.filter(one => moment.includes(one)), []);
  assert.ok(screen({ ...on, session: session(round("completed")) } as never).includes(word("unfinished")));
});

test("a version for what they keep is said to be tried only while it is, is offered where that came to nothing, and is mended by what the try found", t => {
  t.after(installTextForTest({ locale: "en", packs: [] }));
  const given = facts({ session: session(round("completed")), builds: [build("2")], installed: { trial: false, current: false, content: "one", version: null, renewal: null, found: null, tables_waiting: 0, tables_replacing: [], tables_untaken: [] } });
  const head = (more: object) => headView(given, { ...shown, stage: "kept", change: { ...change, ...more } as never }), trying = "[plugin-builder.page.update.trying]";
  assert.ok(head({ trying: true }).includes(trying) && !acts(head({ trying: true })).includes("swap"));
  const untold = head({});
  assert.ok(!untold.includes(trying) && acts(untold).includes("swap") && untold.includes("[plugin-builder.page.update.review]"), "the sheet tries it then");
  const space = (findings: object[], more: object = {}) => ({ partition_id: "own", name: "Mine", held_back: false, findings, ...more }), told = (...spaces: object[]) => ({ spaces }) as never;
  assert.deepEqual([foundIn(null), foundIn(told(space([{ code: "entries-changed", text: "otherwise" }, { code: "rows-left", text: "left behind" }]))), foundIn(told(space([{ code: "rows-left", text: "not there" }], { held_back: true })))], [null, "left behind", null]);
  // Back on the one before: only the version they left is put in again, and not what the team is making since.
  const went = { earlier: { previous: { replaced_at: "2026-12-28" }, went_back: true, spaces: [], held: [], clears: false }, follow: [] }, newest = (more: object) => headView({ ...given, installed: { ...given.installed!, ...more } }, { ...shown, stage: "kept", change: { ...change, after: went } as never });
  assert.deepEqual([newest({ back: true }), newest({})].map(html => html.includes("[plugin-builder.page.back.title]")), [true, false]);
  // In place, and it does not start: that is no news of a version that went in, and the way back comes first.
  const still = { ...given, installed: { ...given.installed!, current: true, stopped: true as const } }, stays = (earlier: object | null) => headView(still, { ...shown, stage: "kept", change: { ...change, after: { earlier, follow: [] } } as never });
  const offered = stays({ previous: { replaced_at: "2026-12-28" }, spaces: [], held: [], clears: false }), alone = stays(null);
  assert.ok([offered, alone].every(html => html.includes("[plugin-builder.page.after.stopped-title]") && !html.includes("[plugin-builder.page.after.title]") && !html.includes("[plugin-builder.page.kept.title]")));
  assert.deepEqual([acts(offered).includes("earlier"), offered.includes("[plugin-builder.page.after.go-back]"), alone.includes("[plugin-builder.page.after.go-back]")], [true, true, false]);
  const unread = headView(still, { ...shown, stage: "kept", change: change as never });
  assert.ok(unread.includes("[plugin-builder.page.after.stopped-title]") && !unread.includes("[plugin-builder.page.after.stopped-alone]"), "until it is read, nothing is said of what there is to go back to");
  const trying_it = headView({ ...still, installed: { ...still.installed, trial: true } }, { ...shown, stage: "trial", change: { ...change, after: { earlier: null, follow: [] } } as never });
  assert.deepEqual([trying_it.includes("[plugin-builder.page.after.stopped-title]"), trying_it.includes("[plugin-builder.page.trial.title]"), acts(trying_it).includes("keep")], [true, false, false]);
  // What could not be read is not passed over where the rest came along.
  const after = afterView({ earlier: { spaces: [{ project_id: "a", name: "Here", state: "moved", tables: [] }, { project_id: "b", name: "There", state: "unreadable", tables: [] }], unopened: 1, held: [], clears: false }, follow: [] } as never, { busy: null });
  for (const key of ["moved", "unreadable", "unopened"]) assert.ok(after.includes(`[plugin-builder.page.after.${key}]`), key);
});

test("what becomes of a place that uses what goes is said in its owner's words, and nothing where the owner says nothing", () => {
  const places = [{ title: "On the home page", enabled: true, when_gone: "It goes blank" }, { title: "Elsewhere", enabled: true }];
  const cut = cutView({ parts: [{ kind: "action", id: "pdf", name: "PDF", state: "asked", used_at: places, times: null }], not_open: [], unknown: [] } as never, { busy: null }), after = afterView({ earlier: null, follow: places } as never, { busy: null });
  for (const [view, name] of [[cut, "cut"], [after, "after"]] as const) assert.equal(view.split("It goes blank").length, 2, name);
  assert.equal(after.split("[plugin-builder.page.after.follow-note]").length, 3);
  assert.doesNotMatch(cut, /used-note/u);
});

test("having a version mended that was only tried on a copy is not said of one that could not go in, and the other way round", () => {
  const kept = mendWords({ renewal: { state: "kept", reason: "r" }, found: null } as never), tried = mendWords({ renewal: null, found: "r" } as never);
  assert.deepEqual([kept, tried], ["[plugin-builder.page.update.mend.said]", "[plugin-builder.page.update.found.said]"]);
});

/** What the page reads its words with, until this is over. */
function reading<T>(words: object, run: () => T): T {
  const held = Object.getOwnPropertyDescriptor(globalThis, "t")!;
  Object.assign(globalThis, { t: words });
  try { return run(); } finally { Object.defineProperty(globalThis, "t", held); }
}
test("what the team stopped at is told as not met, with how often it was checked and what was found last, also on a build nobody checked it on", t => {
  t.after(installTextForTest({ locale: "en", packs: [] }));
  const steps = { instance: "i", steps: [{ kind: "scroll", ok: false, visible: false }] };
  const given = (more: object) => facts({ session: session(round("completed")), builds: [build("4")], qa: { version: "4", look: null, drawn: [], requirements: [requirement({ result: "passed" }), requirement({ requirement_id: "q2", statement: "The place is kept", ...more })] } });
  const stuck = given({ stuck: 3, evidence: "It opens at the top", verification: steps }), html = screen(stuck);
  assert.deepEqual([notDone(stuck.qa).length, unseen(stuck.qa).length, done(stuck), stageOf(stuck)], [1, 0, false, "ready"]);
  for (const said of ["[plugin-builder.page.checks.stuck]", "[plugin-builder.page.ready.partly]", "It opens at the top", "[plugin-builder.page.proof.control]"]) assert.ok(html.includes(said), said);
  for (const not of ["[plugin-builder.page.proof.incomplete]", "[plugin-builder.page.ready.unseen]"]) assert.ok(!html.includes(not), not);
  // The person looks at what nobody can check here as before, however often that was found.
  assert.deepEqual([notDone(given({ stuck: 3, result: "unverifiable" }).qa).length, toLookAt(given({ stuck: 3, result: "unverifiable" }).qa).length], [0, 1]);
});

test("names are read as they were written, on the screen and in what is said for the person", () => {
  const packs = chinesePagePacks("plugin-builder"), name = `R&D "Nov" <b>'s</b>`, shownAs = "R&amp;D &quot;Nov&quot; &lt;b&gt;&#039;s&lt;/b&gt;";
  withPagePacks("zh", packs, () => reading(frameWords, () => {
    for (const text of [said("plugin-builder.page.pick.said", { way: name }), said("plugin-builder.page.look.mend.said", { names: listArg([name]) }), mendWords({ renewal: { state: "kept", reason: name }, found: null } as never), mendWords({ renewal: null, found: name } as never), said("plugin-builder.page.delete.note", { title: name })]) assert.ok(text.includes(name), text);
    const given = facts({ draft: { build_uuid: "b", plugin_uuid: "p", title: name, created_at: "2026-12-29T00:00:00Z", updated_at: "" }, builds: [build("1")], plan: plan([{ id: "o1" }]),
      installed: { trial: true, content: "c", current: false, version: null, renewal: { state: "kept", reason: name }, found: null, tables_waiting: 0, tables_replacing: [name], tables_untaken: [name] },
      qa: { version: "1", look: name, drawn: [], requirements: [requirement({ result: "failed", statement: name, verification: { instance: "i", steps: [{ kind: "invoke", ok: false, completed: false, action: name }] } })] },
      uses: { from: "installed", uses: [], made: { pages: [name], does: [name] }, offers: [] } });
    const told = headView({ ...given, installed: { ...given.installed!, trial: false, renewal: null } }, { ...shown, stage: "kept", change: { ...change, update: { of: "1", told: { spaces: [
      { partition_id: "own", name, held_back: false, entries: { before: 2, after: 2 }, findings: [{ code: "entries-changed", text: name, told: [{ before: { id: "1", title: name }, after: { id: "1", title: name } }] }] }, { partition_id: "trip", name, held_back: false, findings: [] }] } } } as never });
    assert.ok(told.split(shownAs).length > 5, "what the person's own entries say as well");
    const html = told + screen(given) + panelView({ ...given, uses: { ...given.uses!, offers: [{ at: "assistant", names: [name] }] } }, { ...shown, stage: "kept" }) + startView([given.draft], false);
    assert.ok(html.split(shownAs).length > 10, "each place it stands in");
    for (const twice of ["&amp;amp;", "&amp;quot;", "&amp;lt;", "&amp;#039;"]) assert.ok(!html.includes(twice), twice);
    assert.ok(!html.includes("<b>'s"), "and none of it is markup");
  }));
});

test("what QA ran is told by the names of its actions and the day of the build, never by their ids", t => {
  t.after(installTextForTest({ locale: "en", packs: [] }));
  const ran = (more: object) => ({ verification: { instance: "i", steps: [{ kind: "invoke", capability_id: "costs.add", ok: false, completed: false, ...more }, { kind: "invoke", capability_id: "costs.list", ok: false, completed: true, checks: 2, matched: 1, ...more }, { kind: "click", capability_id: "costs.add", ok: false, visible: true, completed: false, ...more }] } });
  const head = (one: object) => {
    const words: unknown[] = [], word = (key: string, args?: unknown) => { words.push(args); return `[${key}]`; };
    const given = facts({ builds: [{ ...build("2"), kept_id: 2 }, { ...build("1f00c0de1f00c0de"), created_at: "2026-12-28T08:00:00Z" }], qa: { version: "2", look: null, drawn: [], requirements: [requirement(one)] } });
    return { html: reading(Object.assign(word, { text: word }), () => screen(given)), words: JSON.stringify(words) };
  };
  for (const [more, name] of [[{ action: "Add a cost" }, "[common.punctuation.quoted]"], [{}, "[plugin-builder.page.proof.an-action]"]] as const) {
    const { html, words } = head({ result: "failed", ...ran(more) });
    assert.ok(!(html + words).includes("costs."), "no id, with a name or without");
    assert.equal(words.split(JSON.stringify(name)).length - 1, 6, "each step that called one, in both places the record stands");
  }
  // What was to be turned down is not said to have been done, whether or not it was; nor by what code.
  for (const ok of [true, false]) {
    const turned = head({ result: ok ? "passed" : "failed", verification: { instance: "i", steps: [{ kind: "invoke", capability_id: "costs.add", action: "Add a cost", refused: "costs.no_amount", completed: !ok, ok }] } });
    assert.ok(turned.html.includes("[plugin-builder.page.proof.refused]") && !turned.html.includes("[plugin-builder.page.proof.action]") && !turned.html.includes("[plugin-builder.page.proof.compared]"));
    assert.ok(turned.words.includes(`"status":"[plugin-builder.page.checks.${ok ? "passed" : "failed"}]"`) && !(turned.html + turned.words).includes("costs."));
  }
});
