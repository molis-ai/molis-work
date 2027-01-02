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
import { suggestionListAction, suggestionListRegistration, type SuggestionListed } from "../horizontal/assistant/dist/assistant-suggestion-actions.js";
import { onAttentionChangeOf } from "@molis-ai/molis-work-service-attention";
import { afterItsRound } from "../horizontal/assistant/dist/assistant-external-sessions.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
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
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const world = { /** What the person keeps from AI. */ kept: new Set<string>(), /** What its owner cannot answer for just now. */ busy: new Set<string>(), cut: false, since: [] as string[], /** What the register has, the first to change first. */ changed: [{ id: "n2", what: "changed", at: 20 }] as { id: string; what: "made" | "changed" | "gone"; at: number; state?: string }[],
    /** What a short judgment is asked, and answers; none: no model can be asked. */ judged: [] as { material: string; instructions: string }[], judges: undefined as string | undefined, overviews: [] as object[], states: new Map<string, AssistantWorkState>(), state: "running" as AssistantWorkState, intent: undefined as SendIntent | undefined, skills: [] as unknown[], reads: 0, /** What the person does while a look is only starting. */ meanwhile: {} as { lately?: () => unknown; opening?: () => unknown; accepted?: () => unknown } };
  const gate = store.proactiveGate("person", () => "Asia/Shanghai");
  store.preferences.transaction({ actor_id: "person", project_id: null } as never, tx => tx.writeChange({ key: ASSISTANT_PROACTIVE_SETTING, change: { set: { ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true } } } as never));
  const reads = { discover: async () => [view("note.read", "query", SUBJECT_READER)], invoke: async ({ capability_id }: { capability_id: string }, input: { subject_id: string; record_ids?: string[] }) => {
    if (capability_id === "mainline.read") return { mainline: { items: [{ item_id: "i1", name: "周六放映" }, { item_id: "i2", name: "早就办完的" }], groups: [{ items: [{ item_id: "i1" }] }] } };
    if (capability_id === "overview.read") return { items: world.overviews, spaces: [{ partition_id: "p-b", title: "乙项目" }], next_cursor: null };
    if (capability_id === "observation.records.query") return { records: records.filter(one => input.record_ids!.includes(one.record_id)).map(({ record_id, entry, who = "human", fact = "action.call", outcome = "succeeded", operation = "command" }) => ({ record_id, entry, fact, outcome, detail: { operation }, occurred_at: "2026-12-29T01:00:00.000Z", actor: { principal_kind: who } })) };
    if (world.busy.has(input.subject_id)) throw new Error("busy");
    const content = things.get(input.subject_id);
    if (content === undefined) throw new ActionError("note.missing", "Gone", { kind: "not_found", text_key: "common.error.unavailable" });
    return { subject: { kind: "note", id: input.subject_id }, title: input.subject_id, content, truncated: false, next_cursor: null };
  } };
  const looks = createProactiveLooks({ actorId: "person", store, gate, projectTitle: async () => "甲项目", state: async (work: { work_id: string }) => world.states.get(work.work_id) ?? world.state, goesOnFromParts: async () => null, round: async () => { throw new Error("unreadable"); },
    skills: async () => [{ ref: { source: { kind: "plugin", plugin_id: "pack" }, install_id: "i", skill_id: "reconcile" }, name: "两边对不上", description: "d", proactive: habit ? "habit" : true, state: "auto", availability: { available: true } }] as never,
    heldUntil: () => null, changes: async (_project: unknown, since: string) => { world.since.push(since); await world.meanwhile.lately?.(); const changed = world.changed.map(({ id, what, at, state }) => ({ subject: { plugin_uuid: "owner", kind: "note", id }, what, at: ago(at), ...(state ? { state } : {}) })); return changed.length ? { changed, first_at: changed[0]!.at, last_at: changed.at(-1)!.at } : null; }, byHand: async () => [], settleUse: async () => {}, reads: async () => reads as never, keptFromAi: (_project: string, subject: { id: string }) => world.kept.has(subject.id), judge: () => world.judges === undefined ? undefined : async (asked: { material: string; questions: { look: { instructions: string } }; beforeDispatch?: () => unknown; onReceipt?: (receipt: object) => void }) => {
      await asked.beforeDispatch?.(); world.judged.push({ material: asked.material, instructions: asked.questions.look.instructions });
      const told = (tokens: number) => ({ source: "reported", tokens });
      asked.onReceipt?.({ run_ref: { id: `glance-${world.judged.length}` }, usage: [{ input: told(200), output: told(5), cacheRead: told(0), promptIncludesCache: true }] });
      return { answers: { look: world.judges } };
    }, stop: (async work => { stopped.push(work.work_id); }) as ProactiveLooksPorts["stop"],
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
  const submit = async (input: object) => (await world.intent!.report!({ session_id: "s" })).submit(input, new AbortController().signal);
  const handIn = async (...suggestions: object[]) => {
    const { suggestions: named, ...counted } = await submit({ ...(suggestions.length ? {} : { quiet: "nothing_new" }), suggestions: suggestions.map(one => ({ kind: "reconcile", words: "提醒里还写着南门", first_step: "核对提醒", sources: [], ...one })) }) as { suggestions: { id: string }[]; kept: number };
    assert.equal(named.length, counted.kept, "each one kept is named, for what may be written ahead for it");
    return counted;
  };
  /** Written ahead for the first that stands, or the one named. */
  const write = (over: object = {}) => submit({ draft: { suggestion_id: gate.suggestions(PROJECT)[0]?.suggestion_id ?? "none", title: "提醒要改的一处", text: "17:30 在东门集合。", next_step: "把提醒改成东门", ...over } });
  /** The look is over, and what follows from it is done. */
  const over = async (work: Parameters<typeof looks.over>[0]) => { store.usage.record("person", { run_id: runOf(work.work_id), work_id: work.work_id, ended_at: clock.now.toISOString(), input: 10, output: 5, cached_input: 0, fresh: 10, coverage: { input: "reported", output: "reported", cached_input: "reported" } } as never); looks.over(work, "completed"); await Promise.all(apart); };
  return { store, gate, looks, things, world, stopped, erased, over, arrive, submit, handIn, write, caller, reads: reads as LookReads };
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
  b.world.state = "unreadable"; const waits = await next(); assert.ok("hold" in waits && waits.hold === "looking" && waits.again_at, "one that cannot be read may still be at it, and the page asks again later");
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
  for (const [state, submit, outcome] of [["completed", true, "done"], ["completed", false, "unknown"], /* Its report was in; what failed is what it went on to write ahead. */ ["failed", true, "done"],
    ["failed", false, "failed"], ["stopped", false, "stopped"], ["needs-check", false, "unknown"]] as const) {
    const b = bench(), work = await b.arrive();
    const notices = new AssistantNotices(b.store, {} as never, "person", () => new Date(), { lookOver: b.looks.over } as never, new AbortController().signal);
    const handler = assistantRunningRegistration(
      () => ({ running: () => [] }) as never,
      () => ({ gate: b.gate, looks: b.looks, enabled: () => true }),
      () => ({
        standingIn: async projectId => { assert.equal(projectId, PROJECT); return []; },
        withdraw: async () => assert.fail("reading a look must not stop a wait"),
      }),
      id => b.store.changeWaits.get(id),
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
  b.gate.endOpen(); // Nothing is announced while its look may still write something ahead for it.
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
  await b.arrive(); await b.handIn(SOUTH); b.gate.endOpen();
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
  await b.arrive(); await b.handIn(SOUTH); b.gate.endOpen();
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

const HOURS = 3_600_000;
/** A project looked over at nine; `later` is when the page asks again because something changed. */
async function lookedOver(t: import("node:test").TestContext, options?: Parameters<typeof bench>[0]) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-30T01:00:00.000Z") });
  const b = bench(options), first = await b.arrive();
  const over = async () => { const [work] = b.store.list("person", { archived: "any" }).filter(one => one.look).sort((x, y) => x.created_at < y.created_at ? 1 : -1); await b.over(work!); };
  const changed = (hours: number) => { t.mock.timers.setTime(Date.now() + hours * HOURS); return b.looks.arrive(project, b.caller, () => undefined, false); };
  return { b, first, over, changed };
}

test("S-task-report-read-only 117-7 what changed is judged by name first, as the Assistant may read it, and only what is worth it is looked over", async t => {
  const { b, over, changed } = await lookedOver(t);
  await b.handIn(); await over();
  b.things.set("n3", "新到的信：" + "入口改到东门。".repeat(200));
  b.world.changed = [{ id: "n1", what: "changed", at: 25, state: "open" }, { id: "n3", what: "made", at: 22 }, { id: "secret", what: "changed", at: 21 }, { id: "n9", what: "gone", at: 20 }];
  b.world.judges = "not_worth";
  assert.deepEqual(await changed(2), { hold: "not_worth" });
  const material = JSON.parse(b.world.judged[0]!.material) as { changes: { title?: string; text_now?: string; text_goes_on?: true; happened: string; state?: string }[]; open_now: string[] };
  assert.deepEqual(material.changes.map(({ title, happened, state }) => [title, happened, state]), [[undefined, "deleted", undefined], ["n3", "appeared", undefined], ["n1", "changed", "open"]], "one it may not read is not named either");
  assert.deepEqual(material.changes.map(one => [one.text_now?.length, one.text_goes_on]), [[undefined, undefined], [400, true], [b.things.get("n1")!.length, undefined]], "only the beginning of what each says now");
  assert.deepEqual(material.open_now, ["周六放映"], "and the names of what is under way, not of what is done");
  assert.equal(b.store.list("person", { archived: "any" }).filter(one => one.look).length, 1, "no conversation is opened for it");
  assert.equal(b.gate.used().tokens, 15 + 205, "what it used counts with the looks");
  assert.deepEqual(b.gate.lastToday().map(({ quiet, said }) => [quiet, said]), [["not_worth", 0]]);
  b.world.judges = "worth";
  assert.ok("look" in await changed(1));
  const event = b.world.intent!.event as LookEvent;
  assert.deepEqual(event.changed.map(({ id, what, state }) => [id, what, state]), [["n9", "gone", undefined], ["secret", "changed", undefined], ["n3", "made", undefined], ["n1", "changed", "open"]], "the look starts from the same changes");
});

test("S-task-report-read-only 117-7 where nothing that changed may be read no model is asked, and where no model can be asked it is looked over", async t => {
  const { b, over, changed } = await lookedOver(t);
  await b.handIn(); await over();
  b.world.judges = "worth"; b.world.changed = [{ id: "secret", what: "changed", at: 20 }];
  assert.deepEqual([await changed(2), b.world.judged], [{ hold: "not_worth" }, []]);
  b.world.judges = undefined;
  assert.ok("look" in await changed(1));
});

test("S-task-report-read-only C-09 117-7 switched off, paused or left out while it is judged, nothing is asked and nothing begins", async t => {
  const { b, over, changed } = await lookedOver(t);
  await b.handIn(); await over(); b.world.judges = "worth";
  let hour = 2;
  for (const [hold, off, on] of [["paused", () => b.gate.pause("2099-01-01T00:00:00.000Z"), () => b.gate.pause(null)], ["left_out", () => b.gate.leaveOut(PROJECT, true), () => b.gate.leaveOut(PROJECT, false)],
    ["off", () => b.store.preferences.set("person", "proactive", JSON.stringify(DEFAULT_ASSISTANT_PROACTIVE)), () => b.store.preferences.set("person", "proactive", JSON.stringify({ ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true }))]] as const) {
    b.world.meanwhile.lately = off;
    assert.deepEqual([await changed(hour), b.world.judged], [{ hold }, []], hold);
    on(); hour = 1;
  }
  b.world.meanwhile = {};
  assert.ok("look" in await changed(1));
  assert.equal(b.world.judged.length, 1);
});

test("117-7 in the personal space what changed in the overviews of joined projects counts, and no project is opened for it", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-30T01:00:00.000Z") });
  const b = bench(), personal = molisWorkHostProjectReference({ databasePath: "/tmp/me.db", projectId: PERSONAL_SPACE_PROJECT_ID }), ask = (opened: boolean) => b.looks.arrive(personal, b.caller, () => undefined, opened);
  b.world.changed = [];
  assert.ok("look" in await ask(true));
  await b.handIn(); await b.over(b.store.list("person", { archived: "any" }).find(one => one.look)!);
  t.mock.timers.setTime(Date.parse("2026-12-30T04:00:00.000Z"));
  assert.deepEqual(await ask(false), { hold: "unchanged" });
  const row = (partition_id: string, title: string, updated_at: string) => ({ partition_id, install_id: "i", plugin_id: "p", kind: "todo", row_id: title, fields: { title, updated_at } });
  b.world.overviews = [row("p-b", "定印量", "2026-12-30T03:30:00.000Z"), row("p-b", "昨天的", "2026-12-29T03:30:00.000Z"), row(PERSONAL_SPACE_PROJECT_ID, "自己的", "2026-12-30T03:30:00.000Z")];
  b.world.judges = "worth";
  assert.ok("look" in await ask(false));
  assert.deepEqual((b.world.intent!.event as LookEvent).elsewhere, [{ space: "乙项目", kind: "todo", title: "定印量", at: "2026-12-30T03:30:00.000Z" }]);
});

test("S-task-report-read-only 117-7 in the personal space a suggestion may rest on rows of the joined projects' overviews, and goes once one of them says something else", async () => {
  const b = bench(), personal = molisWorkHostProjectReference({ databasePath: "/tmp/me.db", projectId: PERSONAL_SPACE_PROJECT_ID }), at = "2027-01-07T17:00:00+08:00";
  const row = (row_id: string, title: string, due_at = at) => ({ partition_id: "p-b", install_id: "i", plugin_id: "todo", kind: "task", row_id, fields: { title, status: "open", due_at, updated_at: "2026-12-30T00:30:00.000Z" } });
  b.world.overviews = [row("t1", "布置放映场地"), row("t2", "主持校庆彩排"), { ...row("t0", "接孩子"), partition_id: PERSONAL_SPACE_PROJECT_ID }];
  assert.ok("look" in await b.looks.arrive(personal, b.caller, () => undefined));
  const clash = (over: object = {}) => ({ words: "周四 17:00 撞在一起", sources: [{ kind: "task", id: "t1", quote: "布置放映场地" }, { kind: "task", id: "t2", quote: "主持校庆彩排", ...over }] });
  await assert.rejects(b.handIn(clash({ id: "t3" })), refusal(/t3 cannot be read here/), "one it is not shown says nothing");
  await assert.rejects(b.handIn(clash({ quote: "编的" })), refusal(/does not say/));
  const own = { words: "和接孩子撞在一起", sources: [{ kind: "task", id: "t0", quote: "接孩子" }, { kind: "task", id: "t1", quote: "布置放映场地" }] };
  assert.deepEqual(await b.handIn(clash(), own), { kept: 2, said_before: 0, no_room: 0 }, "one may stand in the personal space itself");
  const [shown, mine] = await b.looks.read(personal, b.reads);
  assert.equal(mine!.sources[0]!.elsewhere!.project_id, PERSONAL_SPACE_PROJECT_ID);
  assert.deepEqual(shown!.sources, [["t1", "布置放映场地"], ["t2", "主持校庆彩排"]].map(([id, title]) => ({ subject: { kind: "task", id }, title, elsewhere: { project_id: "p-b", title: "乙项目", surface: "todo", at } })));
  b.world.overviews = [{ ...row("t1", "布置放映场地", new Date(at).toISOString()), fields: { ...row("t1", "布置放映场地", new Date(at).toISOString()).fields, updated_at: "2026-12-30T00:59:00.000Z" } }, row("t2", "主持校庆彩排")];
  assert.deepEqual((await b.looks.read(personal, b.reads)).map(one => one.words), ["周四 17:00 撞在一起"], "touched, or its time written another way as the person's page has it, it still says the same");
  const invoke: LookReads["invoke"] = async (reference, input) => ({ ...await b.reads.invoke(reference, input) as object, items: [], updating: true });
  const [late] = await b.looks.read(personal, { ...b.reads, invoke });
  assert.deepEqual(late!.sources.map(one => one.elsewhere), [undefined, undefined], "being refreshed, it is unread and not gone");
  b.world.overviews = [row("t1", "布置放映场地"), row("t2", "主持校庆彩排", "2027-01-08T17:00:00+08:00")];
  assert.deepEqual(await b.looks.read(personal, b.reads), [], "moved, they no longer clash");
});

test("117-7 in a project nothing of another one can be a source", async () => {
  const b = bench(); await b.arrive();
  b.world.overviews = [{ partition_id: "p-b", install_id: "i", plugin_id: "todo", kind: "task", row_id: "t1", fields: { title: "布置" } }];
  await assert.rejects(b.handIn({ sources: [{ kind: "task", id: "t1", quote: "布置" }] }), refusal(/t1 cannot be read here/));
});

/** The person pressed Start on the first suggestion: its conversation, as the page opens it. */
function begin(b: ReturnType<typeof bench>, state: AssistantWorkState) {
  const [one] = b.gate.suggestions(PROJECT), id = one!.suggestion_id, work = b.store.create({ actor_id: "person", title: "改集合地点", scope: PROJECT, project_ref: project, origin: null } as never);
  b.store.requests.claimRequest("person", `suggestion-${id}`); b.store.requests.bindWork("person", `suggestion-${id}`, work.work_id);
  b.gate.answer(id, "started"); b.world.states.set(work.work_id, state);
  return { id, work };
}

test("117-7 what the person started is told by how it stands, and one left unfinished may be reminded of once, leading back to its conversation", async t => {
  const { b, over, changed } = await lookedOver(t);
  await b.handIn(SOUTH); await over();
  const { id, work } = begin(b, "waiting"), before = () => (b.world.intent!.event as LookEvent).said_before.map(({ id: own, came_of }) => [own, came_of]);
  assert.ok("look" in await changed(26));
  assert.deepEqual(before(), [[id, "waiting"]]);
  await assert.rejects(b.handIn({ unfinished: "made-up" }), refusal(/not something the person started/));
  const again = { words: "提醒里的入口不对", sources: [{ kind: "note", id: "n1", quote: "入口在南门。17:30 集合。" }] };
  await assert.rejects(b.handIn(again), refusal(new RegExp(`already started on \\(${id}\\).*unfinished set to ${id}`)), "not as something new, whatever it is called or however much is quoted");
  b.world.states.set(work.work_id, "running");
  await assert.rejects(b.handIn(again), refusal(/under way\. Leave it out/));
  b.world.states.set(work.work_id, "waiting");
  assert.deepEqual(await b.handIn({ words: "场地两天没回", unfinished: id }), { kept: 1, said_before: 0, no_room: 0 }, "the conversation is what it rests on");
  const [shown] = await b.looks.read(project, b.reads);
  assert.deepEqual([shown!.words, shown!.unfinished?.work_id, shown!.unfinished?.title, shown!.unfinished?.state], ["场地两天没回", work.work_id, "改集合地点", "waiting"]);
  b.gate.answer(shown!.suggestion_id, "declined"); await over();
  assert.ok("look" in await changed(3));
  assert.deepEqual(before(), [[id, "waiting"]], "a reminder is no suggestion of its own");
  assert.deepEqual(await b.handIn({ words: "场地还是没回", unfinished: id }), { kept: 0, said_before: 1, no_room: 0 }, "not again while it stands the same");
  await over(); b.world.states.set(work.work_id, "failed");
  assert.ok("look" in await changed(3));
  assert.deepEqual(before(), [[id, "open"]]);
  assert.deepEqual(await b.handIn({ words: "没办成", unfinished: id }), { kept: 1, said_before: 0, no_room: 0 });
  b.world.states.set(work.work_id, "completed");
  assert.deepEqual(await b.looks.read(project, b.reads), [], "finished meanwhile, there is nothing to remind of");
  await over();
  assert.ok("look" in await changed(3));
  assert.deepEqual(before(), [[undefined, "finished"]]);
  assert.deepEqual(await b.handIn(again), { kept: 1, said_before: 0, no_room: 0 }, "once that is finished and it still says so, it may be said");
});

test("117-7 an empty hand-in says which kind of quiet it is", async () => {
  const b = bench(); await b.arrive();
  const submit = async (input: object) => (await b.world.intent!.report!({ session_id: "s" })).submit(input, new AbortController().signal);
  await assert.rejects(submit({ suggestions: [] }), refusal(/quiet does not say why/));
  await assert.rejects(submit({ suggestions: [], quiet: "no idea" }), refusal(/./));
  await submit({ suggestions: [], quiet: "in_hand" });
  assert.equal(b.gate.latest()[0]!.quiet, "in_hand");
});

test("117-7 whoever reports on a period reads what was suggested and what came of it, and no plugin does", async t => {
  const { b, over } = await lookedOver(t);
  await b.handIn(SOUTH, { words: "从东门进", sources: [SOUTH.sources[1]!] }); await over();
  const { work } = begin(b, "waiting");
  const [handler] = suggestionListRegistration(() => ({ gate: b.gate, looks: b.looks })).handlers, list = async (input: object) => (await handler!.handle(b.caller, input) as { suggestions: SuggestionListed[] }).suggestions;
  assert.deepEqual((await list({})).map(({ words, answer, came_of, conversation }) => [words, answer, came_of, conversation]), [["提醒里还写着南门", "started", "waiting", "改集合地点"], ["从东门进", "unanswered", undefined, undefined]]);
  b.world.states.set(work.work_id, "completed");
  assert.equal((await list({ since: "2026-12-29T00:00:00.000Z" }))[0]!.came_of, "finished");
  assert.deepEqual(await list({ since: "2026-12-31T00:00:00.000Z" }), []);
  await assert.rejects(list({ since: "yesterday" }), { code: "assistant.invalid" });
  const { audiences, plugin, permissions, effect } = suggestionListAction.action;
  assert.deepEqual([audiences, plugin, permissions, effect], [["agent"], false, ["conversations:read"], "read"]);
});

test("S-task-report-read-only 117-8 what a look writes ahead goes into its own list after its suggestions, for one that stands, and only from what the Assistant may read", async () => {
  const b = bench();
  await b.arrive();
  await assert.rejects(b.write(), refusal(/suggestions first/));
  await assert.rejects(b.submit({ suggestions: [], quiet: "nothing_new", draft: { suggestion_id: "x", title: "t", text: "x", next_step: "s" } }), refusal(/suggestions first/), "nor both in one call");
  await b.handIn(SOUTH);
  await assert.rejects(b.write({ suggestion_id: "made-up" }), refusal(/made-up is no suggestion/));
  await assert.rejects(b.write({ sources: [{ kind: "note", id: "nowhere" }] }), refusal(/note nowhere cannot be read/));
  b.things.set("n3", "志愿者 18 人。"); b.world.kept.add("n3");
  await assert.rejects(b.write({ sources: [{ kind: "note", id: "n3" }] }), refusal(/note n3 cannot be read/), "what the person keeps from AI is written from no more than it is read");
  await assert.rejects(b.write({ text: "" }), refusal(/./));
  const [one] = b.gate.suggestions<KeptSuggestion>(PROJECT);
  assert.equal(b.gate.draft(one!.suggestion_id), undefined, "one wrong source keeps nothing");
  b.world.kept.clear();
  assert.deepEqual(await b.write({ sources: [{ kind: "note", id: "n3" }], missing: ["领队是谁，名单里没写", " "] }), { draft: "kept" });
  assert.ok(!JSON.stringify(one).includes("东门集合"), "the suggestion itself keeps no words of it");
  const [shown] = await b.looks.read(project, b.reads);
  assert.deepEqual({ ...shown!.draft, written_at: "" }, { title: "提醒要改的一处", text: "17:30 在东门集合。", missing: ["领队是谁，名单里没写"], next_step: "把提醒改成东门", changed: [], written_at: "" });
  assert.deepEqual(await b.write({ title: "第二稿" }), { draft: "kept" }, "a later one takes its place");
  assert.equal((await b.looks.read(project, b.reads))[0]!.draft!.title, "第二稿");
  await assert.rejects(b.handIn(SOUTH), refusal(/already/), "and no second list of suggestions follows");
});

test("S-task-report-read-only C-09 117-8 stopped or answered while it is being written, a draft is not kept, also where it is switched on again at once", async () => {
  const offs: [string, (b: ReturnType<typeof bench>) => unknown][] = [
    ["off", b => { b.store.preferences.set("person", "proactive", JSON.stringify(DEFAULT_ASSISTANT_PROACTIVE)); return b.looks.halt(); }],
    ["paused", b => { b.gate.pause("2099-01-01T00:00:00.000Z"); return b.looks.halt(); }],
    ["left out", b => { b.gate.leaveOut(PROJECT, true); return b.looks.halt(PROJECT); }]];
  for (const [what, off] of offs) for (const back of [false, true]) {
    const b = bench(); await b.arrive(); await b.handIn(SOUTH);
    const [one] = b.gate.suggestions(PROJECT);
    await off(b);
    if (back) { b.store.preferences.set("person", "proactive", JSON.stringify({ ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true })); b.gate.pause(null); b.gate.leaveOut(PROJECT, false); }
    await assert.rejects(b.write({ suggestion_id: one!.suggestion_id }), { code: "assistant.action_revoked" }, `${what} ${back}`);
    assert.equal(b.gate.draft(one!.suggestion_id), undefined);
  }
  for (const answer of ["declined", "started", "withdrawn"] as const) {
    const b = bench(); await b.arrive(); await b.handIn(SOUTH);
    const { suggestion_id } = b.gate.suggestions(PROJECT)[0]!;
    b.gate.answer(suggestion_id, answer);
    assert.deepEqual(await b.write({ suggestion_id }), { draft: "not_wanted" }, answer);
    assert.equal(b.gate.draft(suggestion_id), undefined);
  }
});

test("S-task-report-read-only 117-8 what the person deletes or keeps from AI takes the draft along for good, and none of it reaches the conversation they start", async () => {
  const ready = async () => { const b = bench(); b.things.set("n3", "志愿者 18 人。"); await b.arrive(); await b.handIn(SOUTH); await b.write({ sources: [{ kind: "note", id: "n3" }] }); return { b, one: b.gate.suggestions<KeptSuggestion>(PROJECT)[0]! }; };
  const drafted = async (b: ReturnType<typeof bench>) => (await b.looks.read(project, b.reads)).map(({ words, draft }) => [words, draft?.changed]);
  {
    const { b, one } = await ready();
    assert.deepEqual(await b.looks.carried(one), { title: "提醒要改的一处", text: "17:30 在东门集合。", missing: [], next_step: "把提醒改成东门", changed: [], subjects: [{ kind: "note", id: "n1" }, { kind: "note", id: "n2" }, { kind: "note", id: "n3" }] });
    b.things.set("n3", "志愿者 19 人。");
    assert.deepEqual([await drafted(b), (await b.looks.carried(one))!.changed], [[["提醒里还写着南门", ["n3"]]], ["n3"]], "what says something else since is named, and the draft stays");
  }
  for (const gone of [(b: ReturnType<typeof bench>) => b.things.delete("n3"), (b: ReturnType<typeof bench>) => b.world.kept.add("n3")]) for (const first of ["page", "start"]) {
    const { b, one } = await ready();
    gone(b);
    if (first === "page") assert.deepEqual(await drafted(b), [["提醒里还写着南门", undefined]], "the suggestion stands without it"); else assert.equal(await b.looks.carried(one), undefined);
    assert.equal(b.gate.draft(one.suggestion_id), undefined, "and it is erased");
  }
  const { b, one } = await ready();
  b.world.busy.add("n3");
  assert.deepEqual([await drafted(b), await b.looks.carried(one)], [[["提醒里还写着南门", undefined]], undefined], "what cannot be read just now holds it back");
  b.world.busy.clear();
  assert.deepEqual(await drafted(b), [["提醒里还写着南门", []]], "and it is there again after");
  // The person goes on in the conversation of that look: it is theirs from there, and what was written ahead stands as it did.
  const [look] = b.store.list("person").filter(work => work.look);
  b.store.update("person", look!.work_id, null, { look: undefined });
  assert.deepEqual([await drafted(b), (await b.looks.carried(one))?.title], [[["提醒里还写着南门", []]], "提醒要改的一处"]);
  b.world.kept.add("n3");
  assert.equal(await b.looks.carried(one), undefined, "and is held to the same");
});

test("S-task-report-read-only 117-8 in the conversation a draft stays as long as its sources do, and one from another space's overview or from no object has nobody to ask again and is lent to one round", async () => {
  const after = (drawn_from: object[]) => afterItsRound({ material_id: "prepared-draft", kind: "text", explicit: false, title: "草稿", text: "x", drawn_from } as never, () => ({}));
  const own = { kind: "note", id: "n1" }, row = { kind: "task", id: "t1", space: "p-b" };
  assert.deepEqual(after([own]), { quotes: [{ subject: own, pin: { mode: "current", read_revision: "size:0" } }], told_once: true });
  for (const from of [[row], [own, row], []]) assert.deepEqual(after(from), { this_round_only: true });
  const b = bench(), personal = molisWorkHostProjectReference({ databasePath: "/tmp/me.db", projectId: PERSONAL_SPACE_PROJECT_ID });
  b.world.overviews = [{ partition_id: "p-b", install_id: "i", plugin_id: "todo", kind: "task", row_id: "t1", fields: { title: "布置放映场地", status: "open", updated_at: "2026-12-30T00:30:00.000Z" } }];
  assert.ok("look" in await b.looks.arrive(personal, b.caller, () => undefined));
  await b.handIn({ sources: [{ kind: "task", id: "t1", quote: "布置放映场地" }] });
  const [one] = b.gate.suggestions<KeptSuggestion>(PERSONAL_SPACE_PROJECT_ID);
  await b.write({ suggestion_id: one!.suggestion_id });
  assert.deepEqual((await b.looks.carried(one!))!.subjects, [row], "the row goes along with the space it stands in");
});

test("117-8 a suggestion speaks up once what is written ahead for it is there, and the page hears of each step", async () => {
  const b = bench(), work = await b.arrive();
  await b.handIn(SOUTH);
  const { suggestion_id } = b.gate.suggestions(PROJECT)[0]!, stands = async () => (await b.looks.standing(project))[0]!;
  const said = await stands();
  assert.deepEqual([said.writing, said.draft], [true, undefined]);
  assert.deepEqual([(await b.looks.read(project, b.reads))[0]!.unspoken, await b.looks.toSpeak(project, [suggestion_id], b.reads)], [false, []], "it waits while its look goes on");
  await b.write();
  assert.ok((await stands()).draft);
  const heard: (string | null)[] = [], stop = onAttentionChangeOf(id => heard.push(id));
  try { await b.over(work); await new Promise(resolve => setImmediate(resolve)); } finally { stop(); }
  assert.ok(heard.includes(PROJECT), "the page is told that it may say it now");
  assert.equal((await stands()).writing, undefined);
  assert.deepEqual([(await b.looks.read(project, b.reads))[0]!.unspoken, await b.looks.toSpeak(project, [suggestion_id], b.reads)], [true, [suggestion_id]]);
});

test("117-8 the next look is told which draft no longer goes by its sources and writes it again under the same suggestion", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-30T01:00:00.000Z") });
  const b = bench(), next = async (hour: number) => { b.gate.endOpen(); t.mock.timers.setTime(Date.parse(`2026-12-30T${String(hour).padStart(2, "0")}:00:00.000Z`)); await b.arrive(); return (b.world.intent!.event as LookEvent).said_before.map(({ rewrite }) => rewrite); };
  b.things.set("n3", "志愿者 18 人。");
  await b.arrive(); await b.handIn(SOUTH); await b.write({ sources: [{ kind: "note", id: "n3" }] });
  const { suggestion_id } = b.gate.suggestions(PROJECT)[0]!;
  assert.deepEqual(await next(3), [undefined], "nothing it was written from changed");
  b.things.set("n3", "志愿者 19 人。");
  assert.deepEqual(await next(5), [suggestion_id]);
  await b.handIn();
  assert.deepEqual(await b.write({ suggestion_id, title: "照新名单", sources: [{ kind: "note", id: "n3" }] }), { draft: "kept" });
  assert.deepEqual([b.gate.said(), (await b.looks.read(project, b.reads)).map(({ draft }) => [draft?.title, draft?.changed])], [1, [["照新名单", []]]], "it counts as no new suggestion");
  // What the person deleted takes the draft along for good, whether or not the page had read it before.
  b.things.delete("n3");
  assert.deepEqual([await next(7), b.gate.draft(suggestion_id)], [[undefined], undefined], "nothing asks for another");
});

test("117-8 a look whose end nobody heard of is closed by the next one that asks, and the page hears that its suggestion may be said", async () => {
  const b = bench(); await b.arrive(); await b.handIn(SOUTH);
  const [{ suggestion_id } = { suggestion_id: "" }] = b.gate.suggestions(PROJECT), heard: (string | null)[] = [], stop = onAttentionChangeOf(id => heard.push(id));
  b.world.state = "completed";
  try { await b.looks.arrive(project, b.caller, () => undefined); await new Promise(resolve => setImmediate(resolve)); } finally { stop(); }
  assert.ok(heard.includes(PROJECT));
  assert.deepEqual(await b.looks.toSpeak(project, [suggestion_id], b.reads), [suggestion_id]);
});
