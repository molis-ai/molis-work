import assert from "node:assert/strict";
import test from "node:test";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";
import { type ActionCallContext, type ActionExecutionContext, type ActionSubject, LOCAL_PERSON_ACTOR_ID, WORK_EXECUTOR_PROTOCOL } from "@molis-ai/molis-work-contracts/platform/actions";
import { mainlineItemActions, WORK_ITEM_KIND } from "@molis-ai/molis-work-contracts/services/mainline";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { type ObjectTouch, relationActions, type RelationsFindRequest } from "@molis-ai/molis-work-contracts/services/relations";
import { openHomeBlockDatabase, withHomeDatabase } from "@molis-ai/molis-work-storage";
import { decideRelation, findRelations, MAINLINE_HOME_TABLES, readMainline, undoRelation } from "@molis-ai/molis-work-service-mainline";
import { ASSISTANT_HOME_TABLES } from "../apps/local-host/dist/assistant/assistant-tables.js";
import { relationPorts } from "../apps/local-host/dist/relation-ports.js";
import { relationsAmong, type RelationInput } from "../horizontal/mainline/dist/relations.js";
import { mainlineRig, NOTES_PLUGIN_ID, notesPlugin } from "./fixtures/mainline-items-plugin.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

/*
 * How the person's matters bear on each other (122-3, decision 128): found from what was done to which object, whichever plugin's it is, and
 * settled by the person. The plugin these run on is one the platform has never heard of.
 */
const guide: ActionSubject = { kind: "note", id: "guide" }, page: ActionSubject = { kind: "note", id: "page" };
const touch = (minute: number, session: string | undefined, did: ObjectTouch["did"], subject: ActionSubject, version?: string): ObjectTouch =>
  ({ at: `2026-12-27T10:${String(minute).padStart(2, "0")}:00.000Z`, ...(session ? { session } : {}), did, subject, ...(version ? { version } : {}) });

test("122-3 a relation is told only from what happened, and what merely looks like one is not", () => {
  const talks: RelationInput["conversations"] = new Map([["x", { item_id: "X", unfinished: true }], ["x2", { item_id: "X", unfinished: true }], ["y", { item_id: "Y", unfinished: true }], ["over", { item_id: "Y", unfinished: false }], ["nowhere", { unfinished: true }], ["closed", { item_id: "Z", unfinished: true }]]);
  const found = (touches: ObjectTouch[], more: Partial<RelationInput> = {}) => relationsAmong({ matters: [{ item_id: "X", things: [] }, { item_id: "Y", things: [] }], touches, conversations: talks, waits: [], ignored: ({ kind }) => kind === "talk", ...more })
    .map(({ kind, code, a, b }) => `${kind}/${code} ${a}-${b}`);
  const inX = { matters: [{ item_id: "X", things: [guide] }, { item_id: "Y", things: [] }] }, inBoth = { matters: [{ item_id: "X", things: [guide] }, { item_id: "Y", things: [guide] }] };
  const shares = "related/both_use X-Y", clash = "contention/both_change X-Y", stale = "affected/basis_changed X-Y";
  const cases: [string, ObjectTouch[], Partial<RelationInput>, string[]][] = [
    ["both are changing one thing", [touch(2, "x", "changed", guide), touch(20, "y", "changed", guide)], {}, [clash, shares]],
    ["one of the two is over", [touch(2, "x", "changed", guide), touch(20, "over", "changed", guide)], {}, [shares]],
    ["both work for one matter", [touch(2, "x", "changed", guide), touch(20, "x2", "changed", guide)], {}, []],
    ["one belongs to no matter", [touch(2, "x", "changed", guide), touch(20, "nowhere", "changed", guide)], {}, []],
    ["one belongs to a matter that is done", [touch(2, "x", "changed", guide), touch(20, "closed", "changed", guide)], {}, []],
    ["they change different things", [touch(2, "x", "changed", guide), touch(20, "y", "changed", page)], {}, []],
    ["the thing is a conversation", [touch(2, "x", "changed", { kind: "talk", id: "t" }), touch(20, "y", "changed", { kind: "talk", id: "t" })], {}, []],
    ["the person changed it after the conversation began", [touch(2, "y", "used", page), touch(5, undefined, "changed", guide), touch(20, "y", "changed", guide)], inX, [clash, shares]],
    ["the person changed it before it began", [touch(1, undefined, "changed", guide), touch(20, "y", "changed", guide)], inX, [shares]],
    ["it had only been talked to before the person changed it", [touch(2, "y", "other", page), touch(5, undefined, "changed", guide), touch(20, "y", "changed", guide)], inX, [shares]],
    ["the person changed what both have: for which is not known", [touch(2, "y", "changed", guide), touch(5, undefined, "changed", guide)], inBoth, [shares]],
    ["what it was made from changed", [touch(1, "over", "used", guide, "1"), touch(3, "over", "changed", page), touch(9, "x", "changed", guide, "2")], {}, [stale, shares]],
    ["nothing was made from it", [touch(1, "over", "used", guide, "1"), touch(9, "x", "changed", guide, "2")], {}, [shares]],
    ["it went on after the change", [touch(1, "over", "used", guide, "1"), touch(3, "over", "changed", page), touch(9, "x", "changed", guide, "2"), touch(12, "over", "changed", page)], {}, [shares]],
    ["another conversation of the same matter was given the change", [touch(1, "over", "used", guide, "1"), touch(3, "over", "changed", page), touch(9, "x", "changed", guide, "2"), touch(12, "y", "used", guide, "2")], {}, [shares]],
    ["it went on without making anything", [touch(1, "over", "used", guide, "1"), touch(3, "over", "changed", page), touch(9, "x", "changed", guide, "2"), touch(12, "over", "other", page)], {}, [shares]],
    ["one of them only marked it", [touch(2, "x", "changed", guide), touch(20, "y", "other", guide)], {}, []],
    ["the person only put it away", [touch(2, "y", "changed", guide), touch(5, undefined, "other", guide)], inX, [shares]],
    ["it was given the change", [touch(1, "over", "used", guide, "1"), touch(3, "over", "changed", page), touch(9, "x", "changed", guide, "2"), touch(12, "over", "used", guide, "2")], {}, [shares]],
    ["it is the version it had", [touch(1, "over", "used", guide, "2"), touch(3, "over", "changed", page), touch(9, "x", "changed", guide, "2")], {}, [shares]],
    ["both have it in them", [], inBoth, [shares]],
    ["one waits for the other", [], { waits: [{ session: "y", after: "x" }, { session: "x2", after: "x" }, { session: "y", after: "gone" }] }, ["order/waits X-Y"]],
  ];
  for (const [what, touches, more, expected] of cases) assert.deepEqual(found(touches, more), expected, what);
});

const PERSON = LOCAL_PERSON_ACTOR_ID;
async function rigged(t: import("node:test").TestContext) {
  const notes = notesPlugin(), rig = await mainlineRig(t, { notes }, ["A", "B"]), project = rig.project("A"), store = new AssistantStore(openHomeBlockDatabase(rig.home, ASSISTANT_HOME_TABLES));
  t.after(() => { store.close(); });
  const client = typedActionClient(rig.host.actionClient(project)), layer = rig.host.observation!.layer;
  const person: ActionCallContext = { actor_id: PERSON, project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["mainline:read", "mainline:arrange", "notes:read", "notes:write"] };
  const agent = (session?: string): ActionCallContext => ({ ...person, audience: "agent", principal: { kind: "assistant" }, ...(session ? { runtime_session_id: session } : {}) });
  /** The conversations with something under way: the only thing a Host without an Agent runtime cannot say. */
  const underWay = new Set<string>(), waits: { session_id: string; waits_for: string[] }[] = [];
  const above = new Map<string, string[]>();
  /** Conversations of a plugin that carries work on: its object for each is a memo. */
  const memoOf = new Map<string, string>(), maker = { plugin_uuid: "maker", actions: [{ action: { ...WORK_EXECUTOR_PROTOCOL["session.open"], subject_kinds: ["memo"] } }] };
  const agents = { runs: () => true, adapter: () => ({ projectBoard: { inHand: async () => [...underWay], read: async () => ({ items: waits, overlaps: [] }) } }), allAbove: async (session: string) => above.get(session) ?? [], conversation: (session: string) => memoOf.has(session) ? { owner: { plugin_id: "maker" }, item_id: memoOf.get(session) } : undefined };
  const relations = relationPorts({ observation: rig.host.observation!, works: () => store, agents: async () => agents as never, manifests: async () => [notes.definition.manifest, maker as never] });
  const items = { homeDirectory: rig.home, declarations: async () => [] }, running = (caller: ActionCallContext) => ({ ...caller, beforeEffect: async () => {} }) as ActionExecutionContext;
  const matter = async (name: string) => (await client.invoke(person, mainlineItemActions.create, { name })).item.item_id;
  return {
    ...rig, notes, client, person, agent, underWay, above, memoOf, waits, matter, layer,
    note: (id: string, title: string) => { notes.state.notes.set(id, { id, title, status: "open" }); return { kind: "note", id }; },
    put: (subject: ActionSubject, item_id: string) => client.invoke(person, mainlineItemActions.holdsBind, { subject, target: { kind: WORK_ITEM_KIND, id: item_id } }),
    talk: (title: string, item_id: string) => { const { work_id } = store.create({ actor_id: PERSON, scope: project.project_id, project_ref: project, origin: null, title, work_item_id: item_id } as never), session_id = `s-${work_id}`; store.update(PERSON, work_id, null, { session_id }); underWay.add(session_id); return session_id; },
    edit: (caller: ActionCallContext, id: string, title: string) => client.invoke(caller, { capability_id: "notes.edit", provider_id: NOTES_PLUGIN_ID } as never, { id, title } as never),
    /** What a round was given, as the Agent host keeps it. */
    gave: (session: string, subject: ActionSubject, version: string) => layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: PERSON, project_id: project.project_id }).record({ fact: "agent.materials", outcome: "succeeded", subjects: [{ kind: "agent_session", id: session }, { ...subject, version }] }),
    find: (request: RelationsFindRequest = {}, caller = person) => findRelations(running(caller), client, items, relations, request),
    decide: (input: Parameters<typeof decideRelation>[4]) => decideRelation(running(person), client, items, relations, input),
    undo: (relation_id: string) => undoRelation(running(person), items, { relation_id }),
  };
}

test("122-3 two conversations change one note of an unknown plugin; the person says who goes first, it stands, and can be taken back", { timeout: 90_000 }, async t => {
  const f = await rigged(t), entry = await f.matter("更新入场指引"), signup = await f.matter("报名页加场次");
  f.note("guide", "入场指引");
  const one = f.talk("改指引", entry), two = f.talk("改报名页", signup);
  await f.edit(f.agent(one), "guide", "入场指引二"); await f.edit(f.agent(two), "guide", "入场指引三");
  const { relations: [clash, ...rest], missing } = await f.find();
  assert.deepEqual([rest, missing], [[], []]);
  assert.deepEqual([clash!.kind, clash!.state, clash!.reason], ["contention", "open", { code: "both_change", subject: { kind: "note", id: "guide", title: "入场指引三" } }]);
  assert.deepEqual(new Set([clash!.a.title, clash!.b.title]), new Set(["更新入场指引", "报名页加场次"]));
  assert.deepEqual(clash!.evidence.map(({ who, item_id, did }) => [who, item_id, did]), [["conversation", entry, "changed"], ["conversation", signup, "changed"]]);
  assert.deepEqual((await f.find({}, f.agent())).relations, [clash], "the Assistant is told the same");
  assert.deepEqual((await f.find({ item_id: entry })).relations, [clash]);
  assert.deepEqual((await f.find({ subject: { kind: "note", id: "other" } })).relations, []);

  for (const [why, input] of [["neither of the two", { choice: "first", first: "elsewhere" }], ["no one named", { choice: "first" }]] as const) await assert.rejects(f.decide({ relation_id: clash!.relation_id, ...input }), { code: "mainline.relation_changed" }, why);
  assert.deepEqual(await f.decide({ relation_id: clash!.relation_id, choice: "first", first: entry }), { relation_id: clash!.relation_id, state: "linked" });
  const kept = withHomeDatabase(f.home, MAINLINE_HOME_TABLES, ({ writer }) => JSON.stringify(writer.prepare("SELECT * FROM mainline_links").all()));
  assert.ok(kept?.includes("guide") && !kept.includes("入场指引"), "the answer is kept by reference, without the name of anything (MLN-12)");
  const linked = (await f.find()).relations;
  assert.deepEqual(linked.map(({ kind, state, a, b }) => [kind, state, a.item_id, b.item_id]), [["order", "linked", entry, signup]]);
  await f.decide({ relation_id: clash!.relation_id, choice: "first", first: signup });
  assert.deepEqual((await f.find()).relations.map(({ a, b }) => [a.item_id, b.item_id]), [[signup, entry]], "turned round, it is the same relation");
  await f.decide({ relation_id: clash!.relation_id, choice: "first", first: entry });
  await f.client.invoke(f.person, mainlineItemActions.complete, { item_id: entry, completed: true });
  assert.equal((await f.find()).relations[0]?.first_done, true, "the first is done: it is the other one's turn");
  await f.client.invoke(f.person, mainlineItemActions.complete, { item_id: entry, completed: false });

  await f.client.invoke(f.person, mainlineItemActions.remove, { item_id: entry });
  assert.deepEqual((await f.find()).relations, []);
  await f.client.invoke(f.person, mainlineItemActions.restore, { item_id: entry });
  assert.deepEqual((await f.find()).relations, linked, "a matter that comes back brings what was settled about it");
  await f.undo(clash!.relation_id);
  assert.deepEqual((await f.find()).relations, [clash]);
  await assert.rejects(f.undo(clash!.relation_id), { code: "mainline.relation_changed" });

  await f.decide({ relation_id: clash!.relation_id, choice: "dismiss" });
  await f.edit(f.agent(two), "guide", "入场指引四");
  assert.deepEqual((await f.find()).relations.map(({ kind }) => kind), ["related"], "put away, the same two on the same thing do not come back");
  await f.edit(f.agent(f.talk("再改指引", entry)), "guide", "入场指引五");
  assert.deepEqual((await f.find()).relations.map(({ kind }) => kind), ["contention"], "another conversation on it is another clash");
});

test("122-3 an order holds over what the person had chosen to do first, and the first one's own plugin may say that it is done", { timeout: 90_000 }, async t => {
  const f = await rigged(t), bound = async (name: string) => (await f.client.invoke(f.person, mainlineItemActions.create, { create_as: { kind: "note", name }, request_id: name })).item;
  const entry = await bound("更新入场指引"), signup = await f.matter("报名页加场次"), poster = f.note("poster", "海报");
  f.note("guide", "入场指引"); await f.put(poster, signup);
  await f.edit(f.agent(f.talk("改指引", entry.item_id)), "guide", "入场指引二"); await f.edit(f.agent(f.talk("改报名页", signup)), "guide", "入场指引三");
  const [{ relation_id }] = (await f.find()).relations as [Awaited<ReturnType<typeof f.find>>["relations"][number]], read = async () => (await f.client.invoke(f.person, mainlineItemActions.read, { counts: true })).mainline;
  await f.client.invoke(f.person, mainlineItemActions.first, { subject: poster });
  await f.decide({ relation_id, choice: "first", first: signup });
  assert.deepEqual((await read()).first, poster, "what they had chosen is of the one that goes first");
  await f.undo(relation_id);
  await f.decide({ relation_id, choice: "first", first: entry.item_id });
  assert.deepEqual([(await read()).first, (await read()).orders], [null, [{ first: entry.item_id, then: signup }]], "it is of the one that waits now");

  const note = f.notes.state.notes.get(entry.source!.id)!;
  f.notes.state.notes.set(entry.source!.id, { ...note, status: "done" });
  assert.deepEqual((await read()).orders, [{ first: entry.item_id, then: signup, first_done: true }]);
  assert.equal((await f.client.invoke(f.person, relationActions.find, {})).relations[0]?.first_done, true, "and whoever asks how they are related hears the same");
  // A plugin that does not answer holds nobody up, and it is said that it could not be asked.
  const ports = { homeDirectory: f.home, declarations: async () => f.notes.definition.manifest.presentation!.objects.map(object => ({ ...object, owner: "notes", owner_prefix: "notes", provider_id: NOTES_PLUGIN_ID })) as never };
  const silent = { discover: (caller: never) => (f.client as never as { discover(caller: never): Promise<never> }).discover(caller), invoke: async (_caller: never, action: { capability_id: string }) => action.capability_id === "notes.presentation.values" ? new Promise(() => {}) : { items: [] } } as never;
  const began = Date.now(), { mainline } = await readMainline({ ...f.person, beforeEffect: async () => {} } as never, silent, ports, { counts: true }, async () => ({ tasks: [] }));
  assert.deepEqual(mainline.orders, [{ first: entry.item_id, then: signup, first_unread: true }]);
  assert.ok(Date.now() - began < 10_000);
});

test("122-3 what a conversation was given changed afterwards; looked at, it is told again only once that changes again", { timeout: 90_000 }, async t => {
  const f = await rigged(t), plan = await f.matter("改活动方案"), signup = await f.matter("报名页"), subject = f.note("plan", "活动方案");
  f.note("page", "报名页草稿"); await f.put(subject, plan);
  const talk = f.talk("做报名页", signup);
  f.gave(talk, subject, "1"); await f.edit(f.agent(talk), "page", "报名页一版");
  assert.deepEqual((await f.find()).relations.map(({ kind }) => kind), ["related"]);
  await f.edit(f.person, "plan", "活动方案改");
  const [stale] = (await f.find()).relations;
  assert.deepEqual([stale?.kind, stale?.a.item_id, stale?.b.item_id, stale?.evidence.map(({ who, did }) => `${who} ${did}`)], ["affected", plan, signup, ["conversation used", "person changed"]]);
  await assert.rejects(f.decide({ relation_id: stale!.relation_id, choice: "first", first: plan }), { code: "mainline.relation_changed" }, "there is no going first in it");
  await f.decide({ relation_id: stale!.relation_id, choice: "dismiss" });
  assert.deepEqual((await f.find()).relations.map(({ kind }) => kind), ["related"]);
  await f.edit(f.person, "plan", "活动方案又改");
  assert.deepEqual((await f.find()).relations.map(({ kind }) => kind), ["affected"]);
});

test("122-3 a wait on the board is told as it is and not asked about, and an order never makes a matter wait for itself", { timeout: 90_000 }, async t => {
  const f = await rigged(t), [a, b, c] = [await f.matter("甲"), await f.matter("乙"), await f.matter("丙")] as [string, string, string];
  const talks = [f.talk("甲", a), f.talk("乙", b), f.talk("丙", c)] as const;
  f.waits.push({ session_id: talks[1], waits_for: [talks[0]] });
  const [wait] = (await f.find()).relations;
  assert.deepEqual([wait?.kind, wait?.state, wait?.reason, wait?.a.item_id, wait?.b.item_id], ["order", "fact", { code: "waits" }, a, b]);
  await assert.rejects(f.decide({ relation_id: wait!.relation_id, choice: "dismiss" }), { code: "mainline.relation_changed" });
  f.waits.length = 0;
  const order = async (first: string, then: string, on: string) => {
    f.note(on, on); for (const item of [first, then]) await f.edit(f.agent(talks[[a, b, c].indexOf(item)]!), on, on);
    const one = (await f.find({ subject: { kind: "note", id: on } })).relations[0]!;
    return await f.decide({ relation_id: one.relation_id, choice: "first", first });
  };
  await order(a, b, "n1"); await order(b, c, "n2");
  await assert.rejects(order(c, a, "n3"), { code: "mainline.relation_circular" });
  await f.client.invoke(f.person, mainlineItemActions.remove, { item_id: b });
  await order(c, a, "n3");
  await f.client.invoke(f.person, mainlineItemActions.restore, { item_id: b });
  const orders = (await f.find()).relations.filter(({ state }) => state === "linked").map(({ a: first, b: then }) => [first.title, then.title].join(""));
  assert.deepEqual(orders.sort(), ["丙甲", "乙丙"].sort(), "a matter that comes back does not bring an order that now runs in a circle");
});

test("122-3 putting a thing into a matter, or marking it, changes nothing; what a sub-task does is its conversation's", { timeout: 90_000 }, async t => {
  const f = await rigged(t), one = await f.matter("更新入场指引"), two = await f.matter("报名页"), guideNote = f.note("guide", "入场指引"); f.note("page", "报名页"); f.note("other", "别的");
  const talk = f.talk("做报名页", two);
  f.gave(talk, guideNote, "1"); await f.edit(f.agent(talk), "page", "报名页一版");
  await f.put(guideNote, one);
  assert.deepEqual((await f.find()).relations.map(({ kind }) => kind), ["related"], "it was only put there");
  await f.edit(f.person, "guide", "入场指引二");
  assert.deepEqual((await f.find()).relations.map(({ kind }) => kind), ["affected"]);
  f.above.set("s-part", [talk]); await f.edit(f.agent("s-part"), "other", "别的二");
  assert.deepEqual((await f.find()).relations.map(({ kind }) => kind), ["related"], "a sub-task is how the conversation went on");
  await f.edit(f.agent("s-part"), "guide", "入场指引三"); await f.edit(f.agent(talk), "guide", "入场指引四"); await f.edit(f.person, "guide", "入场指引五");
  const [clash] = (await f.find()).relations;
  assert.equal(clash?.kind, "contention");
  await f.decide({ relation_id: clash!.relation_id, choice: "dismiss" });
  f.above.set("s-part2", [talk]); await f.edit(f.agent("s-part2"), "guide", "入场指引六");
  assert.deepEqual((await f.find()).relations.map(({ kind }) => kind), ["related"], "put away, it does not come back under a sub-task's name");
});

test("122-3 a part with a matter of its own is that matter's; without one, or in the same one, it is its conversation's", { timeout: 90_000 }, async t => {
  const f = await rigged(t), one = await f.matter("甲"), two = await f.matter("乙"), three = await f.matter("丙"); for (const id of ["n1", "n2", "n3", "n4"]) f.note(id, id);
  const inOne = f.talk("甲的部分", one), inTwo = f.talk("乙的部分", two), other = f.talk("乙的另一段", two), above = f.talk("丙的对话", three);
  f.above.set(inOne, ["s-loose"]); f.above.set(inTwo, ["s-loose"]); f.underWay.add("s-loose");
  const told = async (id: string) => (await f.find({ subject: { kind: "note", id } })).relations.map(({ kind, a, b }) => [kind, ...[a.title, b.title].sort()].join(" "));
  await f.edit(f.agent(inOne), "n1", "n1"); await f.edit(f.agent(inTwo), "n1", "n1");
  assert.deepEqual(await told("n1"), ["contention 乙 甲"], "two parts of one conversation, each for its own matter");
  await f.edit(f.agent(inTwo), "n2", "n2"); await f.edit(f.agent(other), "n2", "n2");
  assert.deepEqual(await told("n2"), [], "both are for one matter, whoever handed one of them out");
  f.above.set(inOne, [above]); await f.edit(f.agent(inOne), "n3", "n3"); await f.edit(f.agent(above), "n3", "n3");
  assert.deepEqual(await told("n3"), ["contention 丙 甲"], "a part in another matter than its conversation");
  f.above.set(other, ["s-between", inTwo]);
  await f.edit(f.agent(other), "n4", "n4"); await f.edit(f.agent(inOne), "n4", "n4");
  const [clash] = (await f.find({ subject: { kind: "note", id: "n4" } })).relations;
  await f.decide({ relation_id: clash!.relation_id, choice: "dismiss" });
  await f.edit(f.agent(inTwo), "n4", "n4"); f.above.set("s-between", [inTwo]); await f.edit(f.agent("s-between"), "n4", "n4");
  assert.deepEqual(await told("n4"), ["related 乙 甲"], "in the same matter, a part and its conversation are one");
});

test("122-3 what a part did stays with its own matter once that is done", { timeout: 90_000 }, async t => {
  const f = await rigged(t), one = await f.matter("甲"), two = await f.matter("乙"), three = await f.matter("丙"); f.note("n1", "n1");
  const above = f.talk("甲的对话", one), part = "s-part", other = f.talk("丙的对话", three);
  f.notes.state.memos.add("part"); f.memoOf.set(part, "part"); f.underWay.add(part); f.above.set(part, [above]);
  await f.put({ kind: "memo", id: "part" }, two);
  for (const talk of [part, other]) await f.edit(f.agent(talk), "n1", "n1");
  const told = async () => (await f.find()).relations.map(({ kind, a, b }) => [kind, ...[a.title, b.title].sort()].join(" "));
  assert.deepEqual(await told(), ["contention 丙 乙"]);
  await f.client.invoke(f.person, mainlineItemActions.complete, { item_id: two, completed: true });
  assert.deepEqual(await told(), [], "the conversation it works for changed nothing");
});

test("122-3 an order holds when the thing it was made about is gone, and can still be taken back", { timeout: 90_000 }, async t => {
  const f = await rigged(t), one = await f.matter("甲"), two = await f.matter("乙"), talks = [f.talk("甲", one), f.talk("乙", two)];
  for (const id of ["n1", "n2"]) { f.note(id, id); for (const talk of talks) await f.edit(f.agent(talk), id, id); }
  const [about] = (await f.find({ subject: { kind: "note", id: "n2" } })).relations;
  await f.decide({ relation_id: about!.relation_id, choice: "first", first: one });
  const kinds = async (caller: ActionCallContext) => (await f.find({}, caller)).relations.map(({ kind, reason }) => [kind, reason.subject?.id]), blind = ["mainline:read"];
  assert.deepEqual([await kinds(f.agent()), await kinds({ ...f.agent(), permissions: blind }), await kinds({ ...f.person, permissions: blind })], [[["order", "n2"]], [], [["order", undefined]]], "the person always finds what they settled");
  f.notes.state.notes.delete("n2");
  const { relations: [order, ...rest], missing } = await f.find();
  assert.deepEqual([order?.relation_id, order?.kind, order?.reason, rest, missing], [about!.relation_id, "order", { code: "both_change" }, [], []]);
  assert.deepEqual((await f.find({}, { ...f.agent(), kept_from_ai: (subjects: readonly ActionSubject[]) => subjects.filter(({ id }) => id === "n2") } as never)).relations, [], "kept from AI, gone or not, nothing is said");
  await f.undo(order!.relation_id);
  assert.deepEqual((await f.find()).relations.map(({ kind, reason }) => [kind, reason.subject?.id]), [["contention", "n1"]]);
});

test("122-3 a relation told for one thing can be settled by it, and an order holds whichever thing is asked about", { timeout: 90_000 }, async t => {
  const f = await rigged(t), one = await f.matter("甲"), two = await f.matter("乙"), talks = [f.talk("甲", one), f.talk("乙", two)];
  for (const id of ["n1", "n2"]) { f.note(id, id); for (const talk of talks) await f.edit(f.agent(talk), id, id); }
  const about = async (id: string) => (await f.find({ subject: { kind: "note", id } })).relations[0];
  const [first, second] = [await about("n1"), await about("n2")];
  assert.deepEqual([first?.reason.subject?.id, second?.reason.subject?.id], ["n1", "n2"]);
  await f.decide({ relation_id: first!.relation_id, choice: "dismiss" });
  assert.equal((await f.find()).relations[0]?.reason.subject?.id, "n2");
  await f.decide({ relation_id: second!.relation_id, choice: "first", first: two });
  await f.undo(first!.relation_id);
  assert.deepEqual([(await f.find()).relations.map(({ state }) => state), await about("n1")], [["linked"], undefined]);
});

test("122-3 what could not be read just now is said to be so, and is not settled as if it were gone", { timeout: 90_000 }, async t => {
  const f = await rigged(t), one = await f.matter("甲"), two = await f.matter("乙"); f.note("guide", "入场指引");
  for (const [title, item] of [["甲", one], ["乙", two]] as const) await f.edit(f.agent(f.talk(title, item)), "guide", "入场指引");
  const [clash] = (await f.find()).relations;
  f.notes.state.unreadable = true;
  assert.deepEqual(await f.find().then(({ relations, missing }) => [relations, missing]), [[], [{ code: "unread" }]]);
  await assert.rejects(f.decide({ relation_id: clash!.relation_id, choice: "dismiss" }), { code: "mainline.source_unavailable", text_key: "workbench.mainline.error.relation-unread" });
  f.notes.state.unreadable = false;
  assert.deepEqual((await f.find()).relations, [clash]);
});

test("122-3 through the Host's own directory: person and Assistant get one answer, what cannot be read or is kept from AI is not told, a plugin is told nothing, and records that are off are said to be off", { timeout: 90_000 }, async t => {
  const f = await rigged(t), one = await f.matter("报名"), two = await f.matter("签到"), form = f.note("form", "报名表");
  await f.put(form, one); await f.put(form, two);
  const ask = (caller: ActionCallContext) => f.client.invoke(caller, relationActions.find, {}), shared = (await ask(f.person)).relations;
  assert.deepEqual(shared.map(({ kind, reason }) => [kind, reason.subject?.title]), [["related", "报名表"]]);
  assert.deepEqual((await ask(f.agent())).relations, shared);
  await assert.rejects(f.client.invoke(f.person, relationActions.decide, { relation_id: shared[0]!.relation_id, choice: "dismiss" }), { code: "mainline.relation_changed" }, "two matters that merely share something are not asked about");
  assert.deepEqual((await f.find({}, { ...f.agent(), kept_from_ai: (subjects: readonly ActionSubject[]) => subjects.filter(({ id }) => id === "form") } as never)).relations, []);
  for (const behind of [{ answers_plugins: ["other"] }, { enclosing_plugins: ["other"] }, { delegated_by: "other" }]) await assert.rejects(f.find({}, { ...f.agent(), ...behind }), { code: "actions.forbidden" }, JSON.stringify(behind));
  f.notes.state.notes.delete("form");
  assert.deepEqual((await ask(f.person)).relations, []);
  await f.client.invoke(f.person, observationActions.settingsSet, { uses: { assistant: false } } as never);
  assert.deepEqual((await ask(f.person)).missing, [{ code: "off" }]);
});
