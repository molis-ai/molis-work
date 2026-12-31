import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionCallContext, ActionDefinition, ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { mainlineItemActions } from "@molis-ai/molis-work-contracts/services/mainline";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ownMatter } from "../horizontal/assistant/dist/assistant-own-matter.js";
import { ASSISTANT_WORK_LINE_ACTIONS, assistantWorkLineRegistration } from "../horizontal/assistant/dist/assistant-work-line.js";
import { mainlineRig, notesPlugin } from "./fixtures/mainline-items-plugin.js";

/*
 * A new conversation goes into the open work item it belongs to (decision 150): what a model is told of those items, and where the platform puts
 * the conversation. The mainline is the real service behind a real Host; which one it belongs to is the model's answer (`assistant-work-title.test.ts`).
 */
installHostUiText();
const PERSON = "local-person";
type Joined = { item_id: string };
const conversation = (work: { work_id: string }) => ({ kind: "assistant_work", id: work.work_id });

async function rigged(t: import("node:test").TestContext) {
  const rig = await mainlineRig(t, { notes: notesPlugin() }, ["A"]), project = rig.project("A").project_id, store = new AssistantStore(new DatabaseSync(":memory:"));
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
  return { store, person, work, round, call, items, held, caller };
}

test("S-49 a new conversation is put in the open item it belongs to, says so with its undo, and no name is given for one in 无痕 nor of an item kept from AI", { timeout: 90_000 }, async t => {
  const f = await rigged(t), at = new Date("2026-12-31T02:00:00.000Z");
  const item = async (name: string) => (await f.person.invoke(mainlineItemActions.create, { name }) as { item: { item_id: string } }).item.item_id;
  const party = await item("办志愿者答谢会"), lease = await item("续签场地合同"), over = await item("清点器材"), hidden = await item("体检");
  await f.person.invoke(mainlineItemActions.complete, { item_id: over, completed: true });
  let memory: { incognito: boolean; ended_at?: string } | undefined = { incognito: false }, asEach = new Set<string>(), refused: string | undefined;
  const own = (work: { work_id: string }) => ownMatter(work.work_id, { store: Object.assign(Object.create(f.store) as typeof f.store, { confirmAlways: () => asEach }), actorId: PERSON, now: () => at, person: async () => f.person as never, remembering: () => memory, refused: (_work, view) => view.capability_id === refused,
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
  asEach = new Set([JSON.stringify(["assistant.work-item.join", "system.assistant.rules"])]); await kept("the person is to be asked each time");
  asEach = new Set();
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

test("a work item that takes too long to say its name holds up no naming", async () => {
  const store = new AssistantStore(new DatabaseSync(":memory:")), work = store.create({ actor_id: PERSON, scope: "p-1", project_ref: { project_id: "p-1" }, origin: null, title: "邀请函" } as never), started = Date.now();
  const own = ownMatter(work.work_id, { store, actorId: PERSON, now: () => new Date(), person: async () => ({ discover: async () => [], invoke: () => new Promise(() => {}) }), remembering: () => ({ incognito: false }), refused: () => false, keptFromAi: () => false });
  await assert.rejects(own.open(), { name: "TimeoutError" });
  assert.ok(Date.now() - started < 15_000);
});
