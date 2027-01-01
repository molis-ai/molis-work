import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionCallContext, ActionDefinition, ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { ALL_AGENTS_SUBJECT_KEY, capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { MAINLINE_PROVIDER_ID, mainlineItemActions, WORK_ITEM_KIND } from "@molis-ai/molis-work-contracts/services/mainline";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { assistantPersonActions } from "../apps/local-host/dist/assistant/assistant-action-policy.js";
import { actionKey } from "../horizontal/assistant/dist/change-undos.js";
import { ownMatter } from "../horizontal/assistant/dist/assistant-own-matter.js";
import { AssistantOutcomes } from "../horizontal/assistant/dist/assistant-outcomes.js";
import { ASSISTANT_WORK_LINE_ACTIONS, assistantWorkLineRegistration } from "../horizontal/assistant/dist/assistant-work-line.js";
import { mainlineRig, notesPlugin } from "./fixtures/mainline-items-plugin.js";

/*
 * A new conversation goes into the open work item it belongs to (decision 151): what a model is told of those items, and where the platform puts
 * the conversation. The mainline is the real service behind a real Host; which one it belongs to is the model's answer (`assistant-work-title.test.ts`).
 */
installHostUiText();
const PERSON = "local-person";
type Joined = { item_id: string };
const conversation = (work: { work_id: string }) => ({ kind: "assistant_work", id: work.work_id });

async function rigged(t: import("node:test").TestContext) {
  const notes = notesPlugin(), rig = await mainlineRig(t, { notes }, ["A"]), project = rig.project("A").project_id;
  const store = new AssistantStore(new DatabaseSync(":memory:"), undefined, () => rig.host.permissions!.service);
  const caller = (more: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: PERSON, project_id: project, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["mainline:read", "mainline:arrange", "notes:read"], ...more });
  const client = rig.host.actionClient(rig.project("A"));
  const person = { invoke: (action: ActionDefinition | { capability_id: string; provider_id: string }, input: unknown) => client.invoke(caller(), action as never, input as never) as Promise<unknown> };
  const line = assistantWorkLineRegistration(() => ({ store, actorId: PERSON, now: () => new Date(), person: async () => person as never, putOffs: () => [], putOff: () => {} })), own = new ActionService();
  // Beside the Host's mainline too: the person's client reads a conversation through it before it is put anywhere.
  for (const registry of [own, rig.host.actionRegistry()]) registry.registerProvider({ provider: { provider_id: "system.assistant.rules", title: "Assistant", kind: "system" }, ...line });
  const work = (title: string, more: object = {}) => { const made = store.create({ actor_id: PERSON, scope: project, project_ref: rig.project("A"), origin: null, title, ...more } as never); return store.update(PERSON, made.work_id, null, { session_id: "s-" + made.work_id }); };
  const round = (session: string) => caller({ audience: "agent", principal: { kind: "assistant" }, permissions: [], skill_round: { consumer: "assistant", named: [] }, runtime_session_id: session });
  const call = <T>(name: "join" | "leave", input: object, who: ActionCallContext) => own.invoke(who, ASSISTANT_WORK_LINE_ACTIONS[name] as never, input as never) as Promise<T>;
  const items = async () => (await person.invoke(mainlineItemActions.read, {}) as { mainline: { items: unknown[] } }).mainline;
  const held = async (item_id: string) => (await person.invoke(mainlineItemActions.contents, { item_id }) as { held: ActionSubject[] });
  return { store, person, work, round, call, items, held, caller, notes, rig };
}

test("S-49 a new conversation is put in the open item it belongs to, says so with its undo, and no name is given for one in 无痕 nor of an item kept from AI", { timeout: 90_000 }, async t => {
  const f = await rigged(t), at = new Date("2026-12-31T02:00:00.000Z");
  const item = async (name: string) => (await f.person.invoke(mainlineItemActions.create, { name }) as { item: { item_id: string } }).item.item_id;
  const party = await item("办志愿者答谢会"), lease = await item("续签场地合同"), over = await item("清点器材"), hidden = await item("体检");
  await f.person.invoke(mainlineItemActions.complete, { item_id: over, completed: true });
  let memory: { incognito: boolean; ended_at?: string } | undefined = { incognito: false }, unasked = true, refused: string | undefined;
  const own = (work: { work_id: string }) => ownMatter(work.work_id, { store: f.store, runsUnasked: () => unasked, actorId: PERSON, now: () => at, person: async () => f.person as never, remembering: () => memory, refused: (_work, view) => view.capability_id === refused,
    keptFromAi: subject => subject.id === hidden });
  const work = f.work("邀请函"), mine = own(work), offered = await mine.open();
  assert.deepEqual(offered.map(one => one.name).sort(), ["办志愿者答谢会", "续签场地合同"].sort(), "neither a finished one nor one kept from AI");
  await mine.put({ item_id: party, name: "办志愿者答谢会" });
  assert.deepEqual((await f.held(party)).held, [conversation(work)]);
  const [undo, ...more] = f.store.undos(PERSON, work.work_id);
  assert.deepEqual([more.length, undo!.state, undo!.put_in, undo!.what, undo!.reference.capability_id, undo!.input], [0, "available", { item_id: party, name: "办志愿者答谢会" }, "办志愿者答谢会", "assistant.work-item.leave", { work_id: work.work_id, item_id: party, created: false }]);
  await f.call("leave", undo!.input, f.caller());
  assert.deepEqual([(await f.held(party)).held, (await f.items()).items.length], [[], 4], "taken back, and the item stays");

  // Somewhere already, by the person or by the round, it stays there and nothing is said.
  const placed = f.work("合同"), round = await f.call<Joined>("join", { item_id: lease }, f.round(placed.session_id!));
  await own(placed).put({ item_id: party, name: "办志愿者答谢会" });
  assert.deepEqual([round.item_id, (await f.held(party)).held, f.store.undos(PERSON, placed.work_id)], [lease, [], []]);
  // Both at once: one of them puts it there, and it is in one item.
  const both = f.work("两边一起"), sat = await Promise.allSettled([f.call<Joined>("join", { item_id: lease }, f.round(both.session_id!)), own(both).put({ item_id: party, name: "办志愿者答谢会" })]);
  assert.equal([(await f.held(lease)).held, (await f.held(party)).held].flat().filter(one => one.id === both.work_id).length, 1, JSON.stringify(sat.map(one => one.status)));
  // Finished or gone by the time the answer came.
  const late = f.work("晚了");
  await own(late).put({ item_id: over, name: "清点器材" }); await own(late).put({ item_id: "gone", name: "没了" });
  assert.deepEqual([(await f.held(over)).held, f.store.undos(PERSON, late.work_id)], [[], []]);

  // None is named to a model, and nothing is put anywhere.
  const kept = async (why: string, one = f.work("留着")) => { assert.deepEqual(await own(one).open(), [], why); await own(one).put({ item_id: party, name: "办志愿者答谢会" }); assert.equal((await f.held(party)).held.some(held => held.id === one.work_id), false, why); };
  memory = { incognito: true }; await kept("无痕");
  memory = { incognito: false, ended_at: at.toISOString() }; await kept("无痕 before");
  memory = undefined; await kept("nobody can tell");
  memory = { incognito: false };
  unasked = false; await kept("the person is to be asked each time");
  unasked = true;
  for (refused of ["mainline.read", "assistant.work-item.join"]) await kept(`the person refused their Assistant ${refused}`);
  refused = undefined;
  await kept("opened by a plugin", f.work("插件开的", { opened_by: "x" }));
  await kept("opened in an item", f.work("在事项里开的", { work_item_id: lease }));
  assert.deepEqual((await own(f.work("平常的")).open()).length, 2);

  // Taken out on the person's own page, or the item gone: its undo has nothing left to do and does not fail.
  const moved = f.work("挪走了");
  await own(moved).put({ item_id: party, name: "办志愿者答谢会" });
  await f.person.invoke(mainlineItemActions.remove, { item_id: party });
  assert.deepEqual(await f.call("leave", f.store.undos(PERSON, moved.work_id)[0]!.input, f.caller()), { left: true });
});

test("122-4 automatic placement respects a take-back, any prior holder and the target's current state at write time", { timeout: 90_000 }, async t => {
  const f = await rigged(t), A = mainlineItemActions;
  const make = async (input: object) => (await f.person.invoke(A.create, input) as { item: { item_id: string } }).item.item_id;
  const a = await make({ name: "办答谢会" }), b = await make({ name: "找场地" });
  const start = async (id: string, beforeBind?: () => Promise<void>) => {
    const work = f.work("安排场地"), subject = conversation(work);
    const bind = (target: string) => f.person.invoke(A.holdsBind, { subject, target: { kind: WORK_ITEM_KIND, id: target } });
    const holders = async () => (await f.person.invoke(A.holdsList, { subject }) as { targets: ActionSubject[] }).targets.map(target => target.id);
    let interleaved = false;
    const placement = ownMatter(work.work_id, { store: f.store, actorId: PERSON, now: () => new Date(), remembering: () => ({ incognito: false }),
      runsUnasked: () => true, refused: () => false, keptFromAi: () => false, person: async () => ({ discover: async () => [], invoke: async (action, input) => {
        if (beforeBind && action.capability_id === A.holdsBind.capability_id) { await beforeBind(); interleaved = true; }
        return f.person.invoke(action, input);
      } }) });
    const candidate = (await placement.open()).find(item => item.item_id === id);
    assert.ok(candidate);
    const answer = async () => {
      await placement.put(candidate);
      if (beforeBind) assert.ok(interleaved, "the competing write went first");
      return { held: await holders(), undo: f.store.undos(PERSON, work.work_id).map(one => one.state) };
    };
    return { work, bind, holders, answer, placement };
  };
  const first = await start(a), { work } = first;
  const joined = await f.call<Joined>("join", { item_id: a }, f.round(work.session_id!));
  const outcomes = new AssistantOutcomes(f.store, { scopeActions: async () => ({ invoke: (_action: unknown, input: object) => f.call("leave", input, f.caller()) }) } as never,
    PERSON, () => new Date(), { read: async () => ({}) } as never);
  outcomes.recordUndo(work, { ...ASSISTANT_WORK_LINE_ACTIONS.join, provider: { provider_id: "system.assistant.rules", kind: "system", title: "Assistant" }, availability: { available: true } }, joined);
  const receipt = f.store.undos(PERSON, work.work_id)[0]!;
  await outcomes.undo(work.work_id, receipt.undo_id);
  assert.deepEqual(await first.holders(), []);
  assert.deepEqual(await first.answer(), { held: [], undo: ["undone"] });
  await first.bind(a); await first.bind(b);
  assert.deepEqual((await first.holders()).sort(), [a, b].sort(), "the person may still choose both");

  for (const choice of [b, a]) {
    const manual = await start(a, async () => { await manual.bind(choice); });
    assert.deepEqual(await manual.answer(), { held: [choice], undo: [] }, "never take credit for the person's change");
  }
  const closed = await start(a);
  await closed.bind(b);
  await f.person.invoke(A.complete, { item_id: b, completed: true });
  assert.deepEqual(await closed.answer(), { held: [b], undo: [] });
  const late = await start(a, async () => { await f.person.invoke(A.complete, { item_id: a, completed: true }); });
  assert.deepEqual(await late.answer(), { held: [], undo: [] });

  const note = { id: "venue", title: "订礼堂", status: "open" as const };
  f.notes.state.notes.set(note.id, note);
  const fromPlugin = await start(await make({ from: { kind: "note", id: note.id } }));
  f.notes.state.notes.set(note.id, { ...note, status: "done" });
  assert.deepEqual(await fromPlugin.answer(), { held: [], undo: [] });
  assert.deepEqual(await fromPlugin.placement.open(), [], "the next naming sees the same completion");
});

test("122-4 the last word still belongs to the person while the owner is reporting the state of an item", { timeout: 90_000 }, async t => {
  const f = await rigged(t), A = mainlineItemActions, join = ASSISTANT_WORK_LINE_ACTIONS.join;
  const key = actionKey({ capability_id: join.capability_id, provider_id: "system.assistant.rules" });
  const note = { id: "meeting", title: "约场地", status: "open" as const };
  f.notes.state.notes.set(note.id, note);
  const item_id = (await f.person.invoke(A.create, { from: { kind: "note", id: note.id } }) as { item: { item_id: string } }).item.item_id;
  let current = 0;
  const { personClient } = assistantPersonActions(f.rig.host, async () => f.caller({ assert_authority_current: () => { current++; } }));
  const client = personClient(f.rig.project("A"), undefined, undefined, new AbortController().signal);
  const invoke = ActionService.prototype.invoke;
  let answer: (() => Promise<void>) | undefined;
  t.mock.method(ActionService.prototype, "invoke", async function (this: ActionService, ...args: Parameters<typeof invoke>) {
    const result = await invoke.apply(this, args);
    if (answer && args[1].capability_id === "notes.presentation.values") {
      const apply = answer;
      answer = undefined;
      await apply();
    }
    return result;
  });
  const service = f.rig.host.permissions!.service, project = f.rig.project("A").project_id;
  const me = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: project };
  for (const change of ["private", "ask", "off and on", "undo", "project read", "project join", "default write"] as const) await t.test(change, async () => {
    const work = f.work("场地"), subject = conversation(work);
    let incognito = false;
    const placement = ownMatter(work.work_id, { store: f.store, actorId: PERSON, now: () => new Date(),
      remembering: () => ({ incognito }), runsUnasked: () => true, refused: () => false, keptFromAi: () => false,
      person: async () => client });
    const offered = (await placement.open()).find(item => item.item_id === item_id);
    assert.ok(offered);
    const joined = change === "undo" && await f.call<Joined>("join", { item_id }, f.round(work.session_id!));
    const outcomes = new AssistantOutcomes(f.store, { scopeActions: async () => ({ invoke: (_action: unknown, input: object) => f.call("leave", input, f.caller()) }) } as never,
      PERSON, () => new Date(), { read: async () => ({}) } as never);
    const turned = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    answer = async () => { turned.resolve(); await release.promise; };
    const pending = placement.put(offered);
    await Promise.race([turned.promise, pending.then(() => assert.fail("did not ask the owner"))]);
    if (joined) {
      outcomes.recordUndo(work, { ...join, provider: { provider_id: "system.assistant.rules", kind: "system", title: "Assistant" }, availability: { available: true } }, joined);
      await outcomes.undo(work.work_id, f.store.undos(PERSON, work.work_id)[0]!.undo_id);
    } else if (change === "private") incognito = true;
    else if (change === "ask") f.store.policies.setConfirmAlways(key, true);
    else if (change === "off and on") { f.store.policies.setEnabled(key, false); f.store.policies.setEnabled(key, true); }
    else if (change === "default write") {
      const grant = { scope: { kind: "home" }, subjectKey: ALL_AGENTS_SUBJECT_KEY, capability: capability.byDefault("local_write") } as const;
      await service.setAnswer(me, { ...grant, answer: "ask" });
      await service.setAnswer(me, { ...grant, answer: null });
    } else {
      const action = change === "project read" ? capability.actionOf(MAINLINE_PROVIDER_ID, A.read.capability_id) : capability.actionOf("system.assistant.rules", join.capability_id);
      const grant = { scope: { kind: "partition", partitionId: project }, subjectKey: "assistant", capability: action } as const;
      await service.setAnswer(me, { ...grant, answer: "deny" });
      await service.setAnswer(me, { ...grant, answer: null });
    }
    current = 0;
    release.resolve();
    await assert.rejects(pending, { code: "assistant.action_revoked" }, change);
    assert.ok(current > 0, "the original authority still runs");
    assert.deepEqual((await f.person.invoke(A.holdsList, { subject }) as { targets: ActionSubject[] }).targets, [], change);
    assert.deepEqual(f.store.undos(PERSON, work.work_id).map(one => one.state), joined ? ["undone"] : [], change);
    if (change === "ask") f.store.policies.setConfirmAlways(key, false);
  });
  // The restored settings apply to the next request.
  const next = f.work("再约场地");
  const placement = ownMatter(next.work_id, { store: f.store, actorId: PERSON, now: () => new Date(),
    remembering: () => ({ incognito: false }), runsUnasked: (_work, view) => f.store.policies.runsUnasked(view, { kind: "assistant" }, project),
    refused: () => false, keptFromAi: () => false, person: async () => client });
  const offered = (await placement.open()).find(item => item.item_id === item_id);
  assert.ok(offered);
  await placement.put(offered);
  assert.deepEqual((await f.person.invoke(A.holdsList, { subject: conversation(next) }) as { targets: ActionSubject[] }).targets, [{ kind: WORK_ITEM_KIND, id: item_id }]);
  assert.deepEqual(f.store.undos(PERSON, next.work_id).map(one => one.state), ["available"]);
});

test("a work item that takes too long to say its name holds up no naming", async () => {
  const store = new AssistantStore(new DatabaseSync(":memory:")), work = store.create({ actor_id: PERSON, scope: "p-1", project_ref: { project_id: "p-1" }, origin: null, title: "邀请函" } as never), started = Date.now();
  const own = ownMatter(work.work_id, { store, actorId: PERSON, now: () => new Date(), person: async () => ({ discover: async () => [], invoke: () => new Promise(() => {}) }), remembering: () => ({ incognito: false }), refused: () => false, runsUnasked: () => true, keptFromAi: () => false });
  await assert.rejects(own.open(), { name: "TimeoutError" });
  assert.ok(Date.now() - started < 15_000);
});
