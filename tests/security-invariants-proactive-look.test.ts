import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ActionError, type ActionExecutionContext, type ActionView, SUBJECT_CONTEXT_TYPE, SUBJECT_REFERENCE_TYPE } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import { ASSISTANT_PROACTIVE_SETTING, DEFAULT_ASSISTANT_PROACTIVE } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { catalogIntegrationManifest } from "@molis-ai/molis-work-integration-catalog";
import { connectorRecordActions } from "@molis-ai/molis-work-service-connectors";
import { AssistantStore, molisWorkHostProjectReference, reportOnlyAuthority } from "@molis-ai/molis-work-app-local-host/testing";
import type { LookEvent, SendIntent } from "../horizontal/assistant/dist/assistant-inputs.js";
import { assistantRunningRegistration } from "../horizontal/assistant/dist/assistant-running.js";
import { AssistantNotices } from "../horizontal/assistant/dist/assistant-notices.js";
import { createProactiveLooks, type KeptSuggestion, type LookReads, type ProactiveLooksPorts } from "../horizontal/assistant/dist/assistant-proactive-looks.js";
import { toldNow } from "./fixtures/told-now.js";

// S-task-report-read-only, for a look the Assistant takes by itself (decision 141): nobody asked for it and nobody watches it, so it reads what is
// already here, asks nobody outside, and may only hand in a few sentences whose sources are checked.

const PROJECT = "project-a", project = molisWorkHostProjectReference({ databasePath: "/tmp/a.db", projectId: PROJECT });
const view = (capability_id: string, operation: "query" | "command", action: object = {}) => ({ capability_id, operation, availability: { available: true }, provider: { provider_id: "owner", kind: "plugin", title: "" },
  action: { effect: operation === "query" ? "read" : "local_write", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [], ...action } }) as unknown as ActionView;
const SUBJECT_READER = { input_type: SUBJECT_REFERENCE_TYPE, output_type: SUBJECT_CONTEXT_TYPE, subject_kinds: ["note"] };

const runOf = (work: string) => `run-${work}`;
type Occasion = { record_id: string; entry: string; who?: string; fact?: string; outcome?: string; operation?: string };
function bench({ records = [] as Occasion[], habit = false } = {}) {
  const store = new AssistantStore(new DatabaseSync(":memory:")), clock = { now: new Date("2026-12-30T01:00:00.000Z") };
  const things = new Map([["n1", "入口在南门。17:30 集合。"], ["n2", "场地今天改了：从东门进。"]]), stopped: string[] = [];
  const erased: string[] = [], apart: Promise<void>[] = [];
  const world = { cut: false, since: [] as string[], state: "running" as AssistantWorkState, intent: undefined as SendIntent | undefined, skills: [] as unknown[], reads: 0, /** What the person does while a look is only starting. */ meanwhile: {} as { lately?: () => unknown; opening?: () => unknown; accepted?: () => unknown } };
  const gate = store.proactiveGate("person", () => "Asia/Shanghai");
  store.preferences.transaction({ actor_id: "person", project_id: null } as never, tx => tx.writeChange({ key: ASSISTANT_PROACTIVE_SETTING, change: { set: { ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true } } } as never));
  const reads = { discover: async () => [view("note.read", "query", SUBJECT_READER)], invoke: async ({ capability_id }: { capability_id: string }, input: { subject_id: string; record_ids?: string[] }) => {
    if (capability_id === "observation.records.query") return { records: records.filter(one => input.record_ids!.includes(one.record_id)).map(({ record_id, entry, who = "human", fact = "action.call", outcome = "succeeded", operation = "command" }) => ({ record_id, entry, fact, outcome, detail: { operation }, occurred_at: "2026-12-29T01:00:00.000Z", actor: { principal_kind: who } })) };
    const content = things.get(input.subject_id);
    if (content === undefined) throw new ActionError("note.missing", "Gone", { kind: "not_found", text_key: "common.error.unavailable" });
    return { subject: { kind: "note", id: input.subject_id }, title: input.subject_id, content, truncated: false, next_cursor: null };
  } };
  const looks = createProactiveLooks({ actorId: "person", store, gate, projectTitle: async () => "甲项目", state: async () => world.state, goesOnFromParts: async () => null, round: async () => { throw new Error("unreadable"); },
    skills: async () => [{ ref: { source: { kind: "plugin", plugin_id: "pack" }, install_id: "i", skill_id: "reconcile" }, name: "两边对不上", description: "d", proactive: habit ? "habit" : true, state: "auto", availability: { available: true } }] as never,
    heldUntil: () => null, changes: async (_project: unknown, since: string) => { world.since.push(since); await world.meanwhile.lately?.(); return [{ kind: "note", id: "n2", at: new Date().toISOString() }]; }, byHand: async () => [], settleUse: async () => {}, reads: async () => reads as never, stop: (async work => { stopped.push(work.work_id); }) as ProactiveLooksPorts["stop"],
    erase: (async work => { if (world.cut) throw new Error("the computer went to sleep"); erased.push(work.work_id); }) as ProactiveLooksPorts["erase"], apart: (run => { apart.push(run().catch(() => {})); }) as ProactiveLooksPorts["apart"],
    start: (async (work, _text, materials, _context, intent, caller) => {
      await caller.beforeStart(); await world.meanwhile.opening?.(); caller.assertBeforeStart(); intent.handed?.(); world.intent = intent;
      // As the dispatcher does once the runtime took the round: asked again, and cancelled when it no longer holds.
      await world.meanwhile.accepted?.(); await caller.beforeStart(); caller.assertBeforeStart(); world.skills = materials.map(one => one.kind === "method" && one.method?.kind === "skill" ? one.method.ref.skill_id : one.kind);
      store.addRound(work.work_id, { run_id: runOf(work.work_id), text: "", materials: [], context: null, started_at: clock.now.toISOString(), written_by: "host", opening: { kind: "look" } } as never);
      return { work, run_id: runOf(work.work_id) } as never;
    }) as ProactiveLooksPorts["start"] } as never);
  const caller = { actor_id: "person", project_id: PROJECT, beforeEffect: async () => {} } as unknown as ActionExecutionContext;
  const arrive = async () => { const answer = await looks.arrive(project, caller, () => undefined); assert.ok("look" in answer, JSON.stringify(answer)); return store.get("person", store.list("person").find(work => work.look?.look_id === answer.look.look_id)!.work_id); };
  const handIn = async (...suggestions: object[]) => (await world.intent!.report!({ session_id: "s" })).submit({ suggestions: suggestions.map(one => ({ kind: "reconcile", words: "提醒里还写着南门", first_step: "核对提醒", sources: [], ...one })) }, new AbortController().signal);
  /** The look is over, and what follows from it is done. */
  const over = async (work: Parameters<typeof looks.over>[0]) => { store.usage.record("person", { run_id: runOf(work.work_id), work_id: work.work_id, ended_at: clock.now.toISOString(), input: 10, output: 5, cached_input: 0, fresh: 10, coverage: { input: "reported", output: "reported", cached_input: "reported" } } as never); looks.over(work, "completed"); await Promise.all(apart); };
  return { store, gate, looks, things, world, stopped, erased, over, arrive, handIn, caller, reads: reads as LookReads };
}
const SOUTH = { sources: [{ kind: "note", id: "n1", quote: "入口在南门。" }, { kind: "note", id: "n2", quote: "从东门进" }] };
const refusal = (pattern: RegExp) => (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid" && pattern.test(error.message);

test("S-task-report-read-only a look reads what is here: nothing outside, nothing that costs extra, no change", async () => {
  const all = [view("note.read", "query"), view("web.search", "query", { external: true }), view("model.ask", "query", { permissions: ["model:invoke"] }), view("paid.read", "query", { execution: { cost: "metered" } }), view("note.write", "command")];
  const invoked: string[] = [];
  const authority = { actions: async () => ({ discover: async () => all, discoverOne: async (action: { capability_id: string }) => all.find(one => one.capability_id === action.capability_id), invoke: async (action: { capability_id: string }) => { invoked.push(action.capability_id); } }) };
  const actions = await reportOnlyAuthority(authority as never, { inside: true }).actions!("prologue");
  assert.deepEqual((await actions!.discover()).map(one => one.capability_id), ["note.read"]);
  for (const { capability_id } of all.slice(1)) await assert.rejects(actions!.invoke({ capability_id, provider_id: "owner" }, {}), { code: "assistant.action_revoked" }, capability_id);
  await actions!.invoke({ capability_id: "note.read", provider_id: "owner" }, {});
  assert.deepEqual(invoked, ["note.read"], "a refused one never reaches its owner");
});

test("S-task-report-read-only a look reaches no account of the person's and no outside MCP server, though they too only read", async () => {
  const from = (kind: string, { capability_id, operation, action }: Pick<ActionView, "capability_id" | "operation" | "action">) => ({ capability_id, operation, action, availability: { available: true }, provider: { provider_id: "owner", kind, title: "" } }) as unknown as ActionView;
  const mail = catalogIntegrationManifest("outlook").actions!.find(one => one.capability_id === "outlook.message.search")!;
  assert.equal(mail.action.external, undefined, "nothing in its own words says that it goes out");
  const all = [view("note.read", "query"), from("plugin", mail), from("system", connectorRecordActions.read), from("mcp", view("server.search", "query", { execution: { cost: "unknown" } })),
    view("digest", "query", { required_actions: [{ capability_id: mail.capability_id, provider_id: "owner" }] })];
  const invoked: string[] = [];
  const authority = { actions: async () => ({ discover: async () => all, discoverOne: async (action: { capability_id: string }) => all.find(one => one.capability_id === action.capability_id), invoke: async (action: { capability_id: string }) => { invoked.push(action.capability_id); } }) };
  const actions = await reportOnlyAuthority(authority as never, { inside: true }).actions!("prologue");
  assert.deepEqual((await actions!.discover()).map(one => one.capability_id), ["note.read"], "the last one would have to ask the mailbox");
  for (const { capability_id } of all.slice(1)) await assert.rejects(actions!.invoke({ capability_id, provider_id: "owner" }, { query: "志愿者名单" }), { code: "assistant.action_revoked" }, capability_id);
  assert.deepEqual(invoked, []);
});

test("S-task-report-read-only what a look hands in is kept only when each quote stands where it says, once, and never twice on the same grounds", async () => {
  const b = bench();
  await b.arrive();
  await assert.rejects(b.handIn({ sources: [{ kind: "note", id: "n1", quote: "入口在西门。" }] }), refusal(/does not say/));
  await assert.rejects(b.handIn({ sources: [{ kind: "note", id: "nowhere", quote: "x" }] }), refusal(/cannot be read/));
  await assert.rejects(b.handIn({}), refusal(/names no source/));
  await assert.rejects(b.handIn(SOUTH, { sources: [{ kind: "note", id: "n1", quote: "编的" }] }), refusal(/Suggestion 2/));
  await assert.rejects(b.handIn({ ...SOUTH, kind: "not-a-kind" }), refusal(/./));
  assert.deepEqual(b.gate.suggestions(PROJECT), [], "one wrong source keeps nothing");
  assert.deepEqual(await b.handIn(SOUTH), { kept: 1, said_before: 0, no_room: 0 });
  await assert.rejects(b.handIn(SOUTH), refusal(/already/));
  assert.ok(!JSON.stringify(b.gate.suggestions(PROJECT)).includes("入口在南门"), "the words of a source are not kept");
  const [shown] = await b.looks.read(project, b.reads);
  assert.deepEqual(shown!.sources.map(one => one.quote), ["入口在南门。", "从东门进"]);
  b.gate.answer(shown!.suggestion_id, "declined"); b.gate.endOpen();
  const again = bench();
  await again.arrive();
  assert.deepEqual(await again.handIn(SOUTH, { ...SOUTH, words: "换一种说法" }), { kept: 1, said_before: 1, no_room: 0 });
});

test("S-task-report-read-only what nobody answered in its time may be said again on the same grounds; what was declined may not", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-30T01:00:00.000Z") });
  const b = bench(), EAST = { words: "从东门进", sources: [SOUTH.sources[1]!] }, next = async (day: string) => { b.gate.endOpen(); t.mock.timers.setTime(Date.parse(`${day}T06:00:00.000Z`)); await b.arrive(); };
  await b.arrive();
  assert.deepEqual(await b.handIn(SOUTH, EAST), { kept: 2, said_before: 0, no_room: 0 });
  b.gate.answer(b.gate.suggestions(PROJECT)[1]!.suggestion_id, "declined");
  await next("2026-12-31");
  assert.deepEqual(await b.handIn(SOUTH, EAST), { kept: 0, said_before: 2, no_room: 0 }, "one still stands and one was declined");
  await next("2027-01-03");
  assert.deepEqual((b.world.intent!.event as LookEvent).said_before.map(({ words, answer }) => [words, answer]), [["提醒里还写着南门", "lapsed"], ["从东门进", "declined"]], "and the round is told which is which");
  assert.deepEqual(await b.handIn(SOUTH, EAST), { kept: 1, said_before: 1, no_room: 0 });
  assert.deepEqual((await b.looks.read(project, b.reads)).map(one => one.words), ["提醒里还写着南门"]);
});

test("S-task-report-read-only a habit needs three times the person did it by hand", async () => {
  const b = bench({ records: [{ record_id: "a", entry: "workbench" }, { record_id: "b", entry: "desktop" }, { record_id: "c", entry: "workbench" }, { record_id: "ai", entry: "assistant", who: "assistant" }, { record_id: "flow", entry: "workflow" }, { record_id: "hers", entry: "workbench", who: "plugin" },
    { record_id: "seen", entry: "workbench", fact: "ui.dwell" }, { record_id: "read", entry: "workbench", operation: "query" }, { record_id: "failed", entry: "workbench", outcome: "failed" }] });
  await b.arrive();
  await assert.rejects(b.handIn({ occasions: ["a", "b"] }), refusal(/at least 3/));
  await assert.rejects(b.handIn({ occasions: ["a", "a", "a"] }), refusal(/names 1 occasions/));
  for (const other of ["ai", "flow", "hers", "made-up", "seen", "read", "failed"]) await assert.rejects(b.handIn({ occasions: ["a", "b", other] }), refusal(new RegExp(other)), other);
  assert.deepEqual(await b.handIn({ occasions: ["a", "b", "c"] }), { kept: 1, said_before: 0, no_room: 0 });
  const only = bench({ habit: true, records: ["a", "b", "c"].map(record_id => ({ record_id, entry: "workbench" })) });
  await only.arrive();
  await assert.rejects(only.handIn(SOUTH), refusal(/names 0 occasions/), "a kind that stands on what the person does is not said from two documents alone");
  assert.deepEqual(await only.handIn({ ...SOUTH, occasions: ["a", "b", "c"] }), { kept: 1, said_before: 0, no_room: 0 });
});

test("S-task-report-read-only C-09 switched off, paused or left out meanwhile, a look hands in nothing, and what stood is not shown until it is on again", async () => {
  for (const off of [(b: ReturnType<typeof bench>) => b.gate.pause("2099-01-01T00:00:00.000Z"), (b: ReturnType<typeof bench>) => b.gate.leaveOut(PROJECT, true)]) {
    const b = bench();
    await b.arrive(); off(b);
    await assert.rejects(b.handIn(SOUTH), { code: "assistant.action_revoked" });
    assert.deepEqual(b.gate.suggestions(PROJECT, false), []);
  }
  const b = bench(), work = await b.arrive();
  await b.handIn(SOUTH);
  await b.looks.halt();
  assert.deepEqual(b.stopped, [work.work_id]);
  const prefer = (enabled: boolean) => b.store.preferences.set("person", "proactive", JSON.stringify({ ...DEFAULT_ASSISTANT_PROACTIVE, enabled })), stands = async () => (await b.looks.read(project, b.reads)).length;
  prefer(false); assert.equal(await stands(), 0);
  prefer(true); assert.equal(await stands(), 1, "switching it back on is the whole undo");
  b.gate.leaveOut(PROJECT, true); assert.equal(await stands(), 0);
});

test("S-task-report-read-only C-09 what the person switches off while a look is only starting does not begin", async () => {
  const offs: [string, (b: ReturnType<typeof bench>) => unknown][] = [
    ["off", b => { b.store.preferences.set("person", "proactive", JSON.stringify(DEFAULT_ASSISTANT_PROACTIVE)); return b.looks.halt(); }],
    ["paused", b => { b.gate.pause("2099-01-01T00:00:00.000Z"); return b.looks.halt(); }],
    ["left_out", b => { b.gate.leaveOut(PROJECT, true); return b.looks.halt(PROJECT); }]];
  for (const [hold, off] of offs) for (const at of ["lately", "opening"] as const) {
    const b = bench(); b.world.state = "idle"; b.world.meanwhile[at] = () => off(b);
    assert.deepEqual(await b.looks.arrive(project, b.caller, () => undefined), { hold }, `${hold} ${at}`);
    assert.equal(b.world.intent, undefined, "the model never had it");
    assert.deepEqual([b.store.list("person", { archived: "any" }), b.gate.latest()], [[], []], "nothing of it is left");
  }
  // Taken by the model a moment before: it is over, it hands in nothing, and it counts as one of the day.
  const b = bench(); b.world.state = "idle"; b.world.meanwhile.accepted = () => offs[1]![1](b);
  assert.deepEqual(await b.looks.arrive(project, b.caller, () => undefined), { hold: "paused" });
  assert.ok(b.gate.latest()[0]!.ended_at);
  assert.deepEqual(b.gate.used(), { looks: 1, projects: 1, tokens: 0 }, "a limit on use is not left waiting for a round there never was");
  await assert.rejects(b.handIn(SOUTH), { code: "assistant.action_revoked" });
  // Switched off and on again within that moment, it is still over.
  const back = bench(); back.world.meanwhile.lately = async () => { await offs[1]![1](back); back.gate.pause(null); };
  await assert.rejects(back.looks.arrive(project, back.caller, () => undefined), { code: "assistant.action_revoked" });
  assert.equal(back.world.intent, undefined);
});

test("117-5 a look that failed to start, or whose end nobody heard of, holds up no other", async () => {
  const b = bench(); b.world.meanwhile.lately = () => { throw new Error("records are busy"); };
  await assert.rejects(b.looks.arrive(project, b.caller, () => undefined), /records are busy/);
  b.world.meanwhile = {};
  await b.arrive();
  const other = molisWorkHostProjectReference({ databasePath: "/tmp/b.db", projectId: "project-b" }), next = () => b.looks.arrive(other, b.caller, () => undefined);
  b.world.state = "unreadable"; assert.deepEqual(await next(), { hold: "looking" }, "one that cannot be read may still be at it");
  b.world.state = "completed"; assert.ok("look" in await next());
});

test("S-task-report-read-only two hand-ins at once are one, and a refused one may be put right", async () => {
  const b = bench();
  await b.arrive();
  const results = await Promise.allSettled([b.handIn(SOUTH), b.handIn({ ...SOUTH, sources: [SOUTH.sources[1]!] })]);
  assert.deepEqual(results.map(one => one.status), ["fulfilled", "rejected"]);
  assert.equal(b.gate.suggestions(PROJECT).length, 1);
});

test("S-task-report-read-only a source that is gone or says something else takes its suggestion along; one that cannot be read just now does not", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-30T01:00:00.000Z") });
  const b = bench(), EAST = { words: "从东门进", sources: [SOUTH.sources[1]!] };
  await b.arrive(); await b.handIn(SOUTH, EAST);
  const unread = { discover: async () => [], invoke: async () => { throw new Error("busy"); } } as never;
  assert.deepEqual((await b.looks.read(project, unread)).map(one => one.sources.map(source => source.quote)), [[undefined, undefined], [undefined]]);
  b.things.set("n1", "入口在东门。17:30 集合。");
  assert.deepEqual((await b.looks.read(project, b.reads)).map(one => one.words), ["从东门进"]);
  const [stands, ...rest] = b.gate.suggestions(PROJECT); assert.deepEqual(rest, []);
  // The next look is told of what the person turned down, and of nothing whose source is gone.
  b.gate.answer(stands!.suggestion_id, "declined"); b.gate.endOpen(); t.mock.timers.setTime(Date.parse("2026-12-30T06:00:00.000Z"));
  assert.ok("look" in await b.looks.arrive(project, b.caller, () => undefined));
  assert.deepEqual((b.world.intent!.event as LookEvent).said_before.map(({ words, answer }) => [words, answer]), [["从东门进", "declined"]]);
});

test("S-task-report-read-only only the latest look of a project keeps its conversation; what an earlier one read goes for good, but for words of the person's or a use not yet told", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-30T01:00:00.000Z") });
  const b = bench(), kept = () => b.store.list("person", { archived: "any" }).filter(work => work.look).map(work => work.work_id);
  const next = async (day: number) => { b.gate.endOpen(); t.mock.timers.setTime(Date.parse(`2027-01-${String(day).padStart(2, "0")}T01:00:00.000Z`)); return b.arrive(); };
  const first = await b.arrive();
  await b.handIn(SOUTH); await b.over(first);
  assert.deepEqual([kept(), b.erased], [[first.work_id], []]);
  const second = await next(1);
  assert.deepEqual(b.erased, [], "while the next is under way, the last one is still there");
  await b.over(second);
  assert.deepEqual([kept(), b.erased, b.store.rounds(first.work_id)], [[second.work_id], [first.work_id], []]);
  assert.deepEqual([b.gate.suggestions(PROJECT, false).length, b.store.usage.of("person", [first.work_id]).input], [1, 10], "what it said and what it used stay");
  assert.deepEqual([b.gate.used("2026-12-30").tokens, b.gate.perLook()], [15, 15], "deleting the old conversation preserves its original round in proactive usage");
  // The person had begun to write there: their words are not taken along.
  b.store.update("person", second.work_id, null, { draft: "这条我来" }, false);
  const third = await next(2); await b.over(third);
  assert.deepEqual(new Set(kept()), new Set([second.work_id, third.work_id]));
  b.store.update("person", second.work_id, null, { draft: "" }, false);
  // Cut short, it is finished after the next look; one they spoke in meanwhile is theirs.
  b.world.cut = true; const fourth = await next(3); await b.over(fourth);
  assert.equal(kept().length, 3);
  b.world.cut = false; b.store.update("person", third.work_id, null, { look: undefined });
  const fifth = await next(4); b.looks.over(fifth, "completed"); await b.over(fifth);
  assert.deepEqual([kept(), b.store.get("person", third.work_id).look], [[fifth.work_id], undefined]);
});

test("117-5 a look's conversation is in no list and no search, nothing is told of it, and it is the person's once they speak there", async () => {
  const b = bench(), work = await b.arrive();
  assert.equal(work.opened_by, undefined, "no plugin is behind it");
  assert.deepEqual(b.world.skills, ["reconcile"], "when to keep quiet is in a kind's Skill, so each goes with the round");
  assert.deepEqual(b.store.workPage("person", {}).items, []);
  assert.deepEqual(b.store.searched.entries("person", PROJECT), []);
  const over: string[] = [], notices = new AssistantNotices(b.store, {} as never, "person", () => new Date(), { lookOver: (one: { work_id: string }) => { over.push(one.work_id); }, phases: new Map(), rewinding: new Set() } as never, new AbortController().signal);
  notices.notice(work, "running"); notices.notice(work, "completed");
  assert.deepEqual([toldNow(b.store.notices), over], [[], [work.work_id]]);
  b.looks.over(work, "completed");
  assert.ok(b.gate.latest()[0]!.ended_at);
  b.store.update("person", work.work_id, null, { look: undefined });
  assert.deepEqual(b.store.workPage("person", {}).items.map(one => one.work_id), [work.work_id]);
});

test("117-5 each new look reads only the changes since this project was last seen and ignores repeated passages", async t => {
  const first = "2026-12-30T01:00:00.000Z";
  t.mock.timers.enable({ apis: ["Date"], now: new Date(first) });
  const b = bench();
  b.store.setSetting("person", "lookback", JSON.stringify({ count: 12, unit: "hours" }));
  await b.arrive();
  const from = "2026-12-29T13:00:00.000Z";
  assert.deepEqual([b.world.since, (b.world.intent!.event as LookEvent).looked_before], [[from], null]);
  assert.deepEqual(await b.handIn(SOUTH, { sources: [...SOUTH.sources].reverse() }), { kept: 1, said_before: 1, no_room: 0 });
  b.gate.answer(b.gate.suggestions(PROJECT)[0]!.suggestion_id, "declined");
  b.gate.endOpen();
  t.mock.timers.setTime(Date.parse("2026-12-30T06:00:00.000Z"));
  await b.arrive();
  assert.deepEqual([b.world.since, (b.world.intent!.event as LookEvent).looked_before], [[from, first], first]);
  const [a, z] = SOUTH.sources, other = { ...a, quote: "17:30 集合。" };
  assert.deepEqual(await b.handIn({ sources: [a, z, a] }, { sources: [a, other, a] }), { kept: 1, said_before: 1, no_room: 0 });
  assert.deepEqual((await b.looks.read(project, b.reads))[0]!.sources.map(x => x.quote), ["入口在南门。", "17:30 集合。"]);
});

test("117-5 a successful empty report, a missing report and an interrupted look remain distinct on the automatic page", async () => {
  for (const [state, submit, outcome] of [["completed", true, "done"], ["completed", false, "unknown"], ["failed", true, "failed"],
    ["failed", false, "failed"], ["stopped", false, "stopped"], ["needs-check", false, "unknown"]] as const) {
    const b = bench(), work = await b.arrive();
    const notices = new AssistantNotices(b.store, {} as never, "person", () => new Date(), { lookOver: b.looks.over } as never, new AbortController().signal);
    const handler = assistantRunningRegistration(
      () => ({ running: () => [] }) as never,
      () => ({ gate: b.gate, looks: b.looks, enabled: () => true }),
      () => ({
        standingIn: async projectId => { assert.equal(projectId, PROJECT); return []; },
        stop: async () => assert.fail("reading a look must not stop a wait"), again: async () => assert.fail("nor lay one down again"), work: () => null,
      }),
      () => ({ get: id => b.store.changeWaits.get(id), shown: () => undefined }),
    ).handlers[0]!;
    const last = async () => (await handler.handle(b.caller, {}) as { items: { last: { state: string } }[] }).items[0]!.last.state;
    if (submit) await b.handIn();
    notices.notice(work, "running");
    assert.deepEqual([b.gate.progress(), await last()], ["running", "running"]);
    notices.notice(work, state);
    assert.deepEqual([b.gate.progress(), await last(), b.gate.said(), toldNow(b.store.notices)], [outcome, outcome, 0, []]);
  }
});

test("117-5 a suggestion based only on work records needs the same three authorized occasions when acted on", async () => {
  const records = ["a", "b", "c"].map(record_id => ({ record_id, entry: "workbench" }));
  const b = bench({ records, habit: true });
  await b.arrive(); await b.handIn({ occasions: ["a", "b", "c"] });
  const one = b.gate.suggestions<KeptSuggestion>(PROJECT)[0]!;
  const id = one.suggestion_id;
  for (const failure of [new Error("temporarily unavailable"), new ActionError("observation.use_disabled", "Disabled", { kind: "forbidden", text_key: "common.error.forbidden" })]) {
    const unavailable = { discover: async () => [], invoke: async () => { throw failure; } };
    await assert.rejects(b.looks.holds(one, unavailable), error => error === failure);
    assert.deepEqual(await b.looks.toSpeak(project, [id], unavailable), []);
    assert.equal(b.gate.suggestion(PROJECT, id)!.answer, null);
  }
  assert.ok(await b.looks.holds(one, b.reads));
  assert.deepEqual(await b.looks.toSpeak(project, [id], b.reads), [id]);
  records.pop();
  assert.equal(await b.looks.holds(one, b.reads), false);
  assert.equal(b.gate.suggestion(PROJECT, id)!.answer, "withdrawn");
});

test("117-5 announcing needs a current source, an unavailable reader can recover, cancellation never withdraws", async () => {
  const b = bench();
  await b.arrive(); await b.handIn(SOUTH);
  const [one] = b.gate.suggestions<KeptSuggestion>(PROJECT), id = one!.suggestion_id;
  const offline = { ...b.reads, invoke: async () => { throw new Error("unavailable"); } };
  assert.deepEqual(await b.looks.toSpeak(project, [id], offline), []);
  await assert.rejects(b.looks.holds(one!, offline), { code: "assistant.state" });
  assert.deepEqual(await b.looks.toSpeak(project, [id], b.reads), [id]);
  b.things.delete("n1");
  const cancelled = new Error("cancelled");
  await assert.rejects(b.looks.toSpeak(project, [id], { ...b.reads, assertCurrent: () => { throw cancelled; } }), error => error === cancelled);
  assert.equal(b.gate.suggestion(PROJECT, id)!.answer, null);
  assert.deepEqual(await b.looks.toSpeak(project, [id], b.reads), []);
  assert.equal(b.gate.suggestion(PROJECT, id)!.answer, "withdrawn");
});

test("117-5 a start bound while reading a source wins over withdrawal and no reader is needed to return to it", async () => {
  const b = bench();
  await b.arrive(); await b.handIn(SOUTH);
  const [one] = b.gate.suggestions<KeptSuggestion>(PROJECT), id = one!.suggestion_id, request = `suggestion-${id}`;
  const work = b.store.create({ actor_id: "person", title: "核对提醒", scope: PROJECT, origin: null, project_ref: project });
  const entered = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  const checking = b.looks.toSpeak(project, [id], { ...b.reads, invoke: async (ref, input) => {
    entered.resolve(); await go.promise; return b.reads.invoke(ref, input);
  } });
  await entered.promise;
  b.store.requests.claimRequest("person", request);
  b.store.requests.bindWork("person", request, work.work_id);
  b.things.delete("n1");
  go.resolve();
  assert.deepEqual(await checking, []);
  assert.equal(b.gate.suggestion(PROJECT, id)!.answer, null);
  const unavailable = async () => { throw new Error("readers unavailable"); };
  const [shown] = await b.looks.read(project, { discover: unavailable, invoke: unavailable });
  assert.deepEqual([shown!.resume, shown!.unspoken, shown!.sources], ["unconfirmed", false, []]);
  assert.deepEqual(b.looks.previousStart(one!), { state: "unconfirmed", work_id: work.work_id });
});
