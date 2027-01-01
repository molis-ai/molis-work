import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { ASSISTANT_LINE_ACTIONS, assistantLineRegistration, AssistantStore, type AssistantLineSource } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, type ActionCallContext, type ActionDefinition, type ActionSubject, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { mainlineActions, mainlineItemActions, WORK_ITEM_KIND, type WorkLineReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ASSISTANT_CONVERSATION_ACTIONS, ASSISTANT_WORK_LINE_ACTIONS, answeredNotes, assistantWorkLineRegistration, keepMade, lineOrder, matterEvidence, readPersonPath, workItemOf, type AssistantWorkLineSource } from "../horizontal/assistant/dist/assistant-work-line.js";
import { AssistantOutcomes } from "../horizontal/assistant/dist/assistant-outcomes.js";
import { assistantTaskTable } from "../horizontal/assistant/dist/assistant-line-actions.js";
import { directEligible } from "../horizontal/assistant/dist/change-undos.js";
import { BACKGROUND_PLUGIN_ID, backgroundPlugin, type BackgroundPlugin } from "./fixtures/home-background-plugin.js";
import { mainlineRig, notesPlugin } from "./fixtures/mainline-items-plugin.js";

/*
 * The Assistant on the person's line of matters (specs/work-mainline §4.1, batch 122): a conversation goes into a work item, what it newly
 * makes follows it there, and what the person settles on the way is kept with the round. The mainline is the real service behind a real Host.
 */
installHostUiText();
const PERSON = "local-person";

async function rigged(t: import("node:test").TestContext, background?: BackgroundPlugin) {
  const notes = notesPlugin(), rig = await mainlineRig(t, { notes, ...(background ? { background } : {}) }, ["A", "B"]), project = rig.project("A").project_id;
  const store = new AssistantStore(new DatabaseSync(":memory:"), () => new Date("2026-12-24T02:00:00.000Z"));
  const putOff: Array<{ project_id: string; object_id: string; mark: string; until: string }> = [];
  const source: AssistantWorkLineSource = { store, actorId: PERSON, now: () => new Date("2026-12-24T02:00:00.000Z"), person: async () => person as never, putOffs: () => putOff, putOff: (project_id, one) => { putOff.push({ project_id, ...one }); } };
  // The Assistant's own provider beside the Host's mainline: the person's client reads a conversation through it, as in the App.
  const work_line = assistantWorkLineRegistration(() => source), events = assistantLineRegistration(() => ({ works: async (id: string) => store.list(PERSON).filter(work => work.scope.project_id === id).map(work => ({ work, state: "completed" as const })), settled: () => [], incognito: () => false }) as unknown as AssistantLineSource);
  const isEvents = ({ capability_id }: { capability_id: string }) => capability_id === ASSISTANT_LINE_ACTIONS.events.capability_id;
  const registration = { definitions: [...work_line.definitions, ...events.definitions.filter(isEvents)], handlers: [...work_line.handlers, ...events.handlers.filter(isEvents)] }, own = new ActionService();
  own.registerProvider({ provider: { provider_id: "system.assistant.rules", title: "Assistant", kind: "system" }, definitions: registration.definitions, handlers: registration.handlers });
  rig.host.actionRegistry().registerProvider({ provider: { provider_id: "system.assistant.rules", title: "Assistant", kind: "system" }, definitions: registration.definitions, handlers: registration.handlers });
  const caller = (more: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: PERSON, project_id: project, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: ["mainline:read", "mainline:arrange", "mainline:place", "notes:read", "notes:write", "homebg:read"], ...more });
  const client = rig.host.actionClient(rig.project("A"));
  const person = { invoke: (action: ActionDefinition | { capability_id: string; provider_id: string }, input: unknown) => client.invoke(caller(), action as never, input as never) as Promise<unknown> };
  const base = { actor_id: PERSON, scope: project, project_ref: rig.project("A"), origin: null };
  const work = (title: string, more: object = {}) => { const made = store.create({ ...base, title, ...more } as never); return store.update(PERSON, made.work_id, null, { session_id: "s-" + made.work_id }); };
  const round = (session: string | null, more: Partial<ActionCallContext> = {}) => caller({ audience: "agent", principal: { kind: "assistant" }, permissions: [], skill_round: { consumer: "assistant", named: [] }, ...(session ? { runtime_session_id: session } : {}), ...more });
  const call = <T>(name: keyof typeof ASSISTANT_WORK_LINE_ACTIONS, input: object, who: ActionCallContext) => own.invoke(who, ASSISTANT_WORK_LINE_ACTIONS[name] as never, input as never) as Promise<T>;
  const items = async () => (await person.invoke(mainlineItemActions.read, {}) as { mainline: { items: Array<{ item_id: string; name?: string }>; completed: string[] } }).mainline;
  const held = async (item_id: string) => (await person.invoke(mainlineItemActions.contents, { item_id }) as { held: ActionSubject[]; related: Array<{ subjects: ActionSubject[] }> });
  return { ...rig, notes, store, source, putOff, person, work, round, call, items, held, caller, project, elsewhere: rig.project("B").project_id };
}
const conversation = (work: { work_id: string }) => ({ kind: "assistant_work", id: work.work_id });
type Joined = { work_id: string; item_id: string; name: string; created: boolean };

test("a conversation makes its own work item in the person's words or joins one there is; it says how to undo that, and stays where it is", { timeout: 90_000 }, async t => {
  const f = await rigged(t), work = f.work("帮我把庆功宴安排了"), me = f.round(work.session_id!);
  const made = await f.call<Joined>("join", { name: " 安排庆功宴 " }, me);
  assert.deepEqual([made.name, made.created, made.work_id], ["安排庆功宴", true, work.work_id]);
  assert.deepEqual((await f.held(made.item_id)).held, [conversation(work)]);
  assert.deepEqual(await f.call<Joined>("join", { item_id: made.item_id }, me), { ...made, created: false }, "asked again, it is there already");
  const other = (await f.person.invoke(mainlineItemActions.create, { name: "别的事" }) as { item: { item_id: string } }).item.item_id;
  await assert.rejects(f.call("join", { item_id: other }, me), { code: "assistant.conflict" }, "which one it belongs to is the person's");
  await f.call("leave", { work_id: work.work_id, item_id: made.item_id, created: true }, f.caller());
  assert.deepEqual((await f.items()).items.map(item => item.name), ["别的事"], "the item made for it goes with the undo");
  const joined = await f.call<Joined>("join", { item_id: other }, me);
  assert.deepEqual([joined.name, joined.created], ["别的事", false]);
  await f.call("leave", { work_id: work.work_id, item_id: other, created: false }, f.caller());
  assert.deepEqual([(await f.held(other)).held, (await f.items()).items.length], [[], 1], "an item that was there stays");
  for (const input of [{}, { name: "  " }, { name: "a", item_id: other }]) await assert.rejects(f.call("join", input, me), { code: "assistant.invalid" }, JSON.stringify(input));
});

test("only a round of the Assistant's own conversation, in its project, may do any of it", { timeout: 90_000 }, async t => {
  const f = await rigged(t), work = f.work("甲"), stranger = f.work("乙");
  for (const [why, who] of [["another plugin's Agent", f.round(work.session_id!, { skill_round: { consumer: "coding", named: [] } })], ["no conversation", f.round(null)], ["a session that is not the Assistant's", f.round("s-other")],
    ["another project", f.round(work.session_id!, { project_id: f.elsewhere })], ["a call a plugin handed on", f.round(work.session_id!, { host_plugin: { plugin_id: "x", install_id: "i", project_id: f.project } as never })]] as const)
    await assert.rejects(f.call("note", { text: "一句" }, who as ActionCallContext), { code: "assistant.scope" }, why);
  await assert.rejects(f.call("note", { text: "一句" }, f.caller()), { code: "actions.forbidden" }, "the person's page writes no note in the Assistant's name");
  await assert.rejects(f.call("leave", { work_id: stranger.work_id, item_id: "x", created: false }, f.round(work.session_id!)), { code: "assistant.not_found" }, "another conversation is not its to move");
  assert.deepEqual(f.store.pathSince(PERSON, "2026-01-01T00:00:00.000Z"), []);
});

test("leave refuses forged created:true and only removes a created item when nothing else is in it", { timeout: 90_000 }, async t => {
  const f = await rigged(t), work = f.work("订场地"), otherWork = f.work("写通知"), me = f.round(work.session_id!);
  const existing = (await f.person.invoke(mainlineItemActions.create, { name: "既有事项" }) as { item: { item_id: string } }).item.item_id;
  // Forged created:true on a pre-existing item is refused for both agent and human, even after joining it.
  await assert.rejects(f.call("leave", { work_id: work.work_id, item_id: existing, created: true }, me), { code: "assistant.scope" });
  await assert.rejects(f.call("leave", { work_id: work.work_id, item_id: existing, created: true }, f.caller()), { code: "assistant.scope" });
  await f.call<Joined>("join", { item_id: existing }, me);
  await assert.rejects(f.call("leave", { work_id: work.work_id, item_id: existing, created: true }, me), { code: "assistant.scope" });
  assert.deepEqual((await f.items()).items.map(item => item.item_id), [existing], "existing item stays untouched");
  await f.call("leave", { work_id: work.work_id, item_id: existing, created: false }, me);

  // Another conversation cannot claim creation of an item created by a different conversation.
  const madeForOther = await f.call<Joined>("join", { name: "别人的事项" }, f.round(otherWork.session_id!));
  await assert.rejects(f.call("leave", { work_id: work.work_id, item_id: madeForOther.item_id, created: true }, me), { code: "assistant.scope" });
  assert.ok((await f.items()).items.some(item => item.item_id === madeForOther.item_id));

  // If another object was bound to a created item, leave releases only the conversation and clears the record.
  const withNote = await f.call<Joined>("join", { name: "带笔记的事项" }, me);
  f.notes.state.notes.set("n1", { id: "n1", title: "报价单", status: "open" });
  await f.person.invoke(mainlineItemActions.holdsBind, { subject: { kind: "note", id: "n1" }, target: { kind: WORK_ITEM_KIND, id: withNote.item_id } });
  await f.call("leave", { work_id: work.work_id, item_id: withNote.item_id, created: true }, f.caller());
  assert.ok((await f.items()).items.some(item => item.item_id === withNote.item_id), "item with other held objects is kept");
  assert.deepEqual((await f.held(withNote.item_id)).held, [{ kind: "note", id: "n1" }], "only this conversation was taken out");
  await assert.rejects(f.call("leave", { work_id: work.work_id, item_id: withNote.item_id, created: true }, f.caller()), { code: "assistant.scope" }, "created record cleared after leave");

  // If another conversation was opened inside a created item (related), leave keeps the item too.
  const withRelated = await f.call<Joined>("join", { name: "带子对话的事项" }, me);
  const inside = f.work("补充问题", { work_item_id: withRelated.item_id });
  await f.call("leave", { work_id: work.work_id, item_id: withRelated.item_id, created: true }, f.caller());
  assert.ok((await f.items()).items.some(item => item.item_id === withRelated.item_id), "item with related conversations is kept");
  assert.deepEqual((await f.held(withRelated.item_id)).held, []);
  assert.deepEqual((await f.held(withRelated.item_id)).related.flatMap(group => group.subjects), [conversation(inside)]);

  // Removing an empty created item clears the record so a restored item cannot be deleted again via replay.
  const removable = await f.call<Joined>("join", { name: "可撤销事项" }, me);
  await f.call("leave", { work_id: work.work_id, item_id: removable.item_id, created: true }, f.caller());
  assert.equal((await f.items()).items.some(item => item.item_id === removable.item_id), false);
  await f.person.invoke(mainlineItemActions.restore, { item_id: removable.item_id });
  await assert.rejects(f.call("leave", { work_id: work.work_id, item_id: removable.item_id, created: true }, f.caller()), { code: "assistant.scope" });
});

test("what a conversation newly made goes into its work item, a part's into the one of the work that asked; in several items or in none it goes nowhere", { timeout: 90_000 }, async t => {
  const f = await rigged(t), work = f.work("庆功宴"), part = f.work("比较餐厅"), note = (id: string) => { f.notes.state.notes.set(id, { id, title: id, status: "open" }); return { kind: "note", id }; };
  const parentOf = (one: { work_id: string }) => one.work_id === part.work_id ? work : undefined, keep = (from: typeof work, made: ActionSubject, current = () => {}) => keepMade(from, made, f.person as never, parentOf as never, current);
  await keep(work, note("n0"));
  const { item_id } = await f.call<Joined>("join", { name: "安排庆功宴" }, f.round(work.session_id!));
  await keep(work, note("n1")); await keep(part, note("n2"));
  assert.deepEqual((await f.held(item_id)).held, [conversation(work), { kind: "note", id: "n1" }, { kind: "note", id: "n2" }]);
  await assert.rejects(keep(work, note("n3"), () => { throw new ActionError("assistant.state", "Work archived", { text_key: "" }); }), { code: "assistant.state" });
  assert.equal((await f.held(item_id)).held.length, 3, "put away meanwhile: nothing more is written");
  const second = (await f.person.invoke(mainlineItemActions.create, { name: "另一件" }) as { item: { item_id: string } }).item.item_id;
  await f.person.invoke(mainlineItemActions.holdsBind, { subject: conversation(work), target: { kind: WORK_ITEM_KIND, id: second } });
  assert.equal(await workItemOf(work, f.person as never), undefined);
  await keep(work, note("n4"));
  assert.equal((await f.held(item_id)).held.length + (await f.held(second)).held.length, 4, "nobody said whose it is");
  await f.person.invoke(mainlineItemActions.complete, { item_id: second, completed: true });
  assert.equal((await workItemOf(work, f.person as never))?.item_id, item_id, "one that is done does not count");
});

test("a round's own record puts what it made into the work item once; an object it only changed, and one the person took out, stay out", { timeout: 90_000 }, async t => {
  const f = await rigged(t), work = f.work("庆功宴"), { item_id } = await f.call<Joined>("join", { name: "安排庆功宴" }, f.round(work.session_id!));
  const puts: string[] = [], signal = new AbortController().signal;
  const outcomes = new AssistantOutcomes(f.store, { scopeActions: async () => ({ invoke: async (action: { capability_id: string }, input: { subject?: ActionSubject }) => {
    const done = await f.person.invoke(action as never, input);
    // Counted once it is in: what the person takes out below is there to take.
    if (action.capability_id === mainlineItemActions.holdsBind.capability_id) puts.push(input.subject!.id);
    return done;
  } }) } as never, PERSON, () => new Date("2026-12-24T02:00:00.000Z"), { jobs: { follow: async () => {} }, signal, parentOf: () => undefined } as never);
  const view = (more: object): ActionView => ({ capability_id: "notes.save", operation: "command", provider: { provider_id: "fixture.notes", kind: "plugin", title: "Notes" }, availability: { available: true },
    action: { title: "Save", description: "", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: ["note"], result_subject: { kind: "note", id: "id", revision: "version" }, ...more } }) as never;
  const create = view({ intake: { item_kind: "note" } }), change = view({ input_subject: { id: "id" } }), put = async (n: number) => { for (let i = 0; i < 200 && puts.length < n; i++) await new Promise(resolve => setTimeout(resolve, 10)); await new Promise(resolve => setTimeout(resolve, 50)); return puts; };
  for (const id of ["made", "there"]) f.notes.state.notes.set(id, { id, title: id, status: "open" });
  const answer = (id: string, version: number) => ({ id, version }), step = (call_id: string) => ({ run_id: "r1", call_id });
  outcomes.recordResult(work, create, { title: "made" }, answer("made", 1), false, step("c1"));
  assert.deepEqual(await put(1), ["made"]);
  outcomes.recordResult(work, change, { id: "there" }, answer("there", 2), false, step("c2"));
  await f.person.invoke(mainlineItemActions.holdsRelease, { subject: { kind: "note", id: "made" }, target: { kind: WORK_ITEM_KIND, id: item_id } });
  outcomes.recordResult(work, create, { title: "made" }, answer("made", 2), false, step("c3"));
  assert.deepEqual(await put(2), ["made"]);
  assert.deepEqual((await f.held(item_id)).held, [conversation(work)], "taken out by the person, it is not put back");
});

test("matter links keep creations distinct from suggested edits and inputs across rounds and scopes", async t => {
  const f = await rigged(t), item = (await f.person.invoke(mainlineItemActions.create, { name: "Launch" }) as { item: { item_id: string } }).item;
  const { work_id } = f.work("Draft", { work_item_id: item.item_id });
  const add = (run_id: string, id: string, change: "created" | "updated") => {
    f.store.addRound(work_id, { run_id, text: "private", materials: [], context: null, started_at: "2026-12-24T01:59:00.000Z" } as never);
    f.store.madeInRound(work_id, run_id, { subject: { kind: "note", id }, revision: run_id, change, call_ids: [run_id] });
  };
  add("r1", "new", "created");
  add("r2", "new", "updated");
  add("r3", "existing", "updated");
  for (const id of ["new", "existing", "source"]) {
    f.store.relations.link({ project_id: f.project, work_id }, "material", { kind: "note", id, revision: null }, "Reference");
  }
  const owner = { store: f.store, actorId: PERSON };
  const noLookup = async () => assert.fail("a known owner never uses a second link");
  const evidence = await matterEvidence(owner, f.project, item.item_id, [work_id], noLookup);
  assert.equal(evidence.get("note:new")?.reason, "created");
  assert.equal(evidence.get("note:existing")?.reason, "updated");
  assert.equal(evidence.get("note:source")?.reason, "material");
  assert.equal((await matterEvidence(owner, f.project, "other", [work_id], noLookup)).size, 0);
  assert.equal((await matterEvidence(owner, f.elsewhere, item.item_id, [work_id], noLookup)).size, 0);
  assert.equal((await matterEvidence({ store: f.store, actorId: "another" }, f.project, item.item_id, [work_id], noLookup)).size, 0);
  const joined = f.work("Invite");
  f.store.relations.link({ project_id: f.project, work_id: joined.work_id }, "material", { kind: "note", id: "guest-list", revision: null }, "List");
  const readJoined = (heldBy: (subject: ActionSubject) => Promise<string | undefined>) => matterEvidence(owner, f.project, item.item_id, [joined.work_id], heldBy);
  assert.equal((await readJoined(async subject => subject.id === joined.work_id ? item.item_id : undefined)).get("note:guest-list")?.reason, "material");
  assert.equal((await readJoined(async () => undefined)).size, 0, "a conversation in several open items has no single owner");
  assert.deepEqual((await f.held(item.item_id)).held, [], "reading evidence creates no links");
});

test("MLN-16 a conversation opened in a work item is listed there by the Assistant's own relation; to the person it has a name and a place, to anyone else it is not there", { timeout: 90_000 }, async t => {
  const f = await rigged(t), item_id = (await f.person.invoke(mainlineItemActions.create, { name: "订场地" }) as { item: { item_id: string } }).item.item_id, work = f.work("问问场地", { work_item_id: item_id });
  const read = await f.held(item_id);
  assert.deepEqual([read.held, read.related.flatMap(group => group.subjects)], [[], [conversation(work)]]);
  const other = (await f.person.invoke(mainlineItemActions.create, { name: "别的事" }) as { item: { item_id: string } }).item.item_id;
  const { counts } = await f.person.invoke(mainlineItemActions.read, { counts: true }) as { counts: { subject_items?: Array<{ subject: ActionSubject; item_id: string }> } };
  assert.deepEqual(counts.subject_items, [{ subject: conversation(work), item_id }], "the line says whose it is too, and nothing of it is the other's");
  assert.deepEqual((await f.held(other)).related, []);
  const seen = await f.person.invoke(ASSISTANT_CONVERSATION_ACTIONS.subject, { subject_id: work.work_id }) as { title: string; content: string; open: unknown };
  assert.deepEqual([seen.title, seen.content, seen.open], ["问问场地", "", { surface: "assistant", id: work.work_id }]);
  for (const audience of ["agent", "plugin", "mcp", "workflow"] as const) assert.equal(ASSISTANT_CONVERSATION_ACTIONS.subject.action.audiences.includes(audience as never), false, audience);
});

test("a note is one of the Assistant's and can be taken back; what the person settled cannot", { timeout: 90_000 }, async t => {
  const f = await rigged(t), work = f.work("订场地"), me = f.round(work.session_id!), since = "2026-12-01T00:00:00.000Z";
  const first = await f.call<{ note_id: string }>("note", { text: " 场地方周五回信 " }, me);
  assert.equal(f.store.pathSince(PERSON, since).length, 0, "its round is not recorded yet");
  f.store.addRound(work.work_id, { run_id: "r1", text: "订场地", materials: [], context: null, started_at: "2026-12-24T01:59:00.000Z" } as never);
  assert.deepEqual(f.store.pathSince(PERSON, since).map(({ note }) => [note.by, note.text]), [["assistant", "场地方周五回信"]]);
  f.store.notePath(work.work_id, "r1", [{ note_id: "p1", at: "2026-12-24T02:01:00.000Z", by: "person", text: "几点开放？", said: ["18:30"] }]);
  const undo = (note_id: string) => f.call<{ removed: boolean }>("unnote", { work_id: work.work_id, note_id }, f.caller());
  assert.deepEqual([await undo("p1"), await undo(first.note_id)], [{ removed: false }, { removed: true }]);
  assert.deepEqual(f.store.pathSince(PERSON, since).map(({ note }) => note.note_id), ["p1"]);
  assert.deepEqual(f.store.pathSince(PERSON, "2026-12-24T02:02:00.000Z"), []);
});

test("122-4 whether a conversation is finished is the person's to say, or its own round's for them; it is taken back as it was and moves nothing", { timeout: 90_000 }, async t => {
  const f = await rigged(t), work = f.work("订场地"), other = f.work("写通知"), me = f.round(work.session_id!), goes = () => f.store.get(PERSON, work.work_id).goes_on;
  type Finished = { work_id: string; finished: boolean; before: boolean };
  const stood = f.store.list(PERSON).map(one => one.work_id);
  assert.deepEqual(await f.call<Finished>("finish", { finished: false }, me), { work_id: work.work_id, finished: false, before: true }, "nobody had said so");
  const ended = await f.call<Finished>("finish", { finished: true }, me);
  assert.deepEqual([ended.before, goes()], [false, false]);
  await f.call("setFinished", { work_id: ended.work_id, finished: ended.before }, f.caller());
  assert.deepEqual([goes(), f.store.list(PERSON).map(one => one.work_id)], [true, stood], "taken back, and no newer among the conversations than it was");
  await assert.rejects(f.call("setFinished", { work_id: other.work_id, finished: true }, me), { code: "assistant.not_found" }, "a round speaks for its own conversation");
  await assert.rejects(f.call("setFinished", { work_id: work.work_id, finished: true }, f.caller({ project_id: f.elsewhere })), { code: "assistant.not_found" });
});

test("122-4 a conversation left open rests by itself only while it is in no work item: in one, in two or in one that is complete it is that item's, and taken out it is back; a plugin leaves nothing open so", { timeout: 90_000 }, async t => {
  const background = backgroundPlugin(() => ({ source: { surface: BACKGROUND_PLUGIN_ID, title: "编辑", icon: "code" }, tasks: [] }));
  background.state.events = () => ({ source: { surface: BACKGROUND_PLUGIN_ID, title: "示例", icon: "list" }, events: [{ event_id: "e1", subject: { kind: "homebg_item", id: "i1" }, title: "插件自己的", summary: "", content: "", facts: [], category: "personal",
    placement: "occurred", occurred_at: "2026-12-24T01:00:00.000Z", needs_attention: false, open: null, left_open: true }] });
  const f = await rigged(t, background), work = f.work("找场地");
  const item = async (name: string) => (await f.person.invoke(mainlineItemActions.create, { name }) as { item: { item_id: string } }).item.item_id;
  const path = async () => (await readPersonPath(f.person as never, [], f.source.now())).path, resting = async () => (await path()).resting.map(step => step.subject.id);
  const later = { from: "2027-01-24T00:00:00.000Z", to: "2027-01-25T00:00:00.000Z", now: "2027-01-24T02:00:00.000Z" };
  const membership = async (which: typeof work, window = later) => {
    const subject = conversation(which), { events } = await f.person.invoke(mainlineActions.line, window) as WorkLineReadResult;
    const { on_line } = await f.person.invoke(mainlineActions.contains, { subject, window }) as { on_line: boolean };
    return [events.some(event => !event.along_the_way && event.subject.kind === subject.kind && event.subject.id === subject.id), on_line];
  };
  assert.deepEqual(await resting(), [], "nobody said it goes on");
  assert.deepEqual((await path()).done.filter(event => event.subject.kind === "homebg_item").map(event => [event.title, event.left_open]), [["插件自己的", undefined]], "a plugin's object has its own way to be done");
  await f.call("setFinished", { work_id: work.work_id, finished: false }, f.caller());
  assert.deepEqual(await resting(), [work.work_id]);
  assert.deepEqual(await membership(work), [true, true], "left open on its own across windows");
  const one = await item("读书会"), two = await item("开放日"), target = (id: string) => ({ subject: conversation(work), target: { kind: WORK_ITEM_KIND, id } });
  await f.person.invoke(mainlineItemActions.holdsBind, target(one));
  assert.deepEqual(await resting(), [], "the item rests");
  assert.deepEqual(await membership(work), [false, false], "in an item, only in its own window");
  const task = { kind: "homebg_task", id: "t1" };
  background.state.serves.set(task.id, []);
  await assert.rejects(f.person.invoke(mainlineActions.place, { task, to: { kind: "event", subject: conversation(work) }, window: later }), { code: "mainline.event_unreadable" });
  assert.deepEqual(background.state.serves.get(task.id), [], "a task cannot be attached to this missing event");
  assert.deepEqual(await membership(work, { from: "2026-12-24T00:00:00.000Z", to: "2026-12-25T00:00:00.000Z", now: f.source.now().toISOString() }), [true, true]);
  await f.person.invoke(mainlineItemActions.holdsBind, target(two));
  assert.deepEqual(await resting(), [], "in two of them it has no row of its own either");
  await f.person.invoke(mainlineItemActions.holdsRelease, target(two));
  await f.person.invoke(mainlineItemActions.complete, { item_id: one, completed: true });
  assert.deepEqual(await resting(), [], "with the item done, so is what was in it");
  assert.deepEqual(await membership(work), [false, false]);
  await f.person.invoke(mainlineItemActions.remove, { item_id: one });
  assert.deepEqual(await resting(), [work.work_id], "off the line, the item holds nothing");
  assert.deepEqual(await membership(work), [true, true]);
  // One opened in an item from the start belongs to it by the conversation's own word, and goes the same way.
  const three = await item("茶话会"), inside = f.work("借茶具", { work_item_id: three });
  await f.call("setFinished", { work_id: inside.work_id, finished: false }, f.caller());
  await f.call("setFinished", { work_id: work.work_id, finished: true }, f.caller());
  assert.deepEqual(await resting(), []);
  assert.deepEqual(await membership(inside), [false, false], "opened in an item from the start");
  // Only the owner of conversations opened in an item fails. The events and tasks still answer.
  f.source.store = { ...f.source.store, list: () => { throw new Error("Conversation ownership unavailable"); } };
  const partial = await readPersonPath(f.person as never, [], new Date(later.now));
  assert.deepEqual(partial.issues.map(issue => issue.source.capability_id), [ASSISTANT_CONVERSATION_ACTIONS.ofItems.capability_id]);
  const assistant = assistantTaskTable(partial, partial.path.resting);
  assert.deepEqual(assistant.line.resting, []);
  assert.ok(assistant.unreadable.includes(ASSISTANT_CONVERSATION_ACTIONS.ofItems.action.title));
  assert.deepEqual(await membership(inside), [false, false]);
  await assert.rejects(f.person.invoke(mainlineActions.place, { task, to: { kind: "event", subject: conversation(inside) }, window: later }), { code: "mainline.event_unreadable" });
  assert.deepEqual(background.state.serves.get(task.id), []);
  const sameDay = await f.person.invoke(mainlineActions.line, { from: "2026-12-24T00:00:00.000Z", to: "2026-12-25T00:00:00.000Z", now: f.source.now().toISOString() }) as WorkLineReadResult;
  assert.deepEqual(sameDay.events.filter(event => event.subject.id === inside.work_id).map(event => event.left_open), [undefined]);
  assert.ok(sameDay.events.some(event => event.subject.kind === "homebg_item"));
  f.source.store = f.store;
  assert.deepEqual((await readPersonPath(f.person as never, [], new Date(later.now))).issues, []);
  assert.deepEqual(await membership(inside), [false, false]);
  await f.person.invoke(mainlineItemActions.complete, { item_id: three, completed: true });
  assert.deepEqual(await resting(), []);
  await f.person.invoke(mainlineItemActions.remove, { item_id: three });
  assert.deepEqual(await resting(), [inside.work_id]);
});

test("S-notification-source putting something off waits for the person each time; joining an item and a note say how they are undone", () => {
  const offered = Object.values(ASSISTANT_WORK_LINE_ACTIONS).map(definition => ({ ...definition, provider: { provider_id: definition.provider_id }, availability: { available: true } }) as unknown as ActionView);
  const direct = offered.filter(view => directEligible(view, offered, () => true)).map(view => view.capability_id);
  assert.deepEqual(direct, ["assistant.work-item.join", "assistant.work-line.note", "assistant.conversation.finish"]);
});

test("S-notification-source only what waits for the person now is put off, to a later time, under the title they confirmed", { timeout: 90_000 }, async t => {
  const f = await rigged(t), work = f.work("甲"), me = f.round(work.session_id!), n = { id: "n1", title: "看一下报价", status: "review" as const };
  f.notes.state.notes.set("n1", n);
  const off = (input: object) => f.call<{ until: string }>("putOff", { kind: "note", id: "n1", title: "看一下报价", until: "2026-12-26T01:00:00.000Z", ...input }, me);
  await assert.rejects(off({ until: "2026-12-20T01:00:00.000Z" }), { code: "actions.input_invalid" });
  await assert.rejects(off({}), { code: "assistant.not_found" }, "nothing on the line asks about it");
  assert.deepEqual(f.putOff, []);
});

test("S-notification-source once confirmed it is off the person's line until its time, by the mark their own page gives it, and asking again asks for nothing that waits", { timeout: 90_000 }, async t => {
  const asks = { subject: { kind: "homebg_task", id: "gate" }, title: "入场指引", state: "approval", waiting: true, details: [], updated_at: "2026-12-24T01:00:00.000Z", executor: { kind: "plugin", label: "编辑" }, serves: [], scope: "project", commands: [], open: null,
    decisions: [{ id: "d-gate", ask: "入口改到东门？", changes: [], answers: [] }] };
  const f = await rigged(t, backgroundPlugin(() => ({ source: { surface: BACKGROUND_PLUGIN_ID, title: "编辑", icon: "code" }, tasks: [asks] }))), work = f.work("甲"), me = f.round(work.session_id!), until = "2026-12-26T01:00:00.000Z";
  const line = async () => (await readPersonPath(f.person as never, f.source.putOffs(f.project), new Date("2026-12-24T02:00:00.000Z"))).path, off = (title: string) => f.call<{ until: string }>("putOff", { kind: "homebg_task", id: "gate", title, until }, me);
  assert.deepEqual((await line()).now.map(step => step.title), ["入场指引"]);
  await assert.rejects(off("别的名字"), { code: "assistant.invalid" }, "the card the person confirmed named something else");
  assert.deepEqual(await off("入场指引"), { until });
  const after = await line();
  assert.deepEqual([after.now, after.ahead.map(step => [step.title, step.way])], [[], [["入场指引", { code: "put_off", at: until }]]]);
  await assert.rejects(off("入场指引"), { code: "assistant.not_found" });
});

test("what the person answered is kept in the words they were asked in and theirs, one note a question; an answer left empty settled nothing", () => {
  const question = (index: number, prompt: string, more: object = {}) => ({ index, prompt, type: "text", required: true, options: [], multiple: false, allow_other: false, ...more });
  const asked = { prompt: "几件事", options: [], questions: [question(1, "几点开放？", { type: "choice", allow_other: true, options: [{ index: 1, label: "18:00" }, { index: 2, label: "18:30" }] }), question(2, "多少人？", { type: "number", unit: "人" }), question(3, "还有什么？", { required: false }),
    question(4, "放进哪篇？", { type: "reference" })] } as never;
  assert.deepEqual(answeredNotes(asked, { answers: [{ question: 1, indexes: [2], other: "雨天改室内" }, { question: 2, value: 40 }, { question: 3, value: null }, { question: 4, value: [{ kind: "note", id: "n", label: "入场指引" }] }] }),
    [{ text: "几点开放？", said: ["18:30", "雨天改室内"] }, { text: "多少人？", said: ["40 人"] }, { text: "放进哪篇？", said: ["入场指引"] }]);
  assert.deepEqual(answeredNotes({ prompt: "可以吗", options: [{ value: "y", label: "可以" }] }, { text: "y" }), [{ text: "可以吗", said: ["可以"] }]);
  assert.deepEqual(answeredNotes({ prompt: "说说看", options: [] }, { text: "  " }), []);
});

test("122-3 the Assistant is told which day is only a plan, so it calls nothing late for having passed one", () => {
  const step = { key: "k", subject: { kind: "todo_item", id: "a" }, title: "写稿", asks: [] }, day = "2026-12-28";
  const { now, ahead } = lineOrder({ done: [], idle: [], resting: [], now: [{ ...step, reason: { code: "due", at: day, planned: true } }, { ...step, reason: { code: "due", at: day } }], ahead: [{ ...step, way: { code: "dated", at: day }, event: { planned: true } as never }, { ...step, way: { code: "dated", at: day } }] });
  assert.deepEqual([...now, ...ahead].map(one => [one.day, one.planned]), [[day, true], [day, undefined], [day, true], [day, undefined]]);
});

test("readPersonPath keeps pure YYYY-MM-DD due dates on their calendar day under negative UTC offsets", async () => {
  const prevTz = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  try {
    const now = new Date("2026-12-28T12:00:00.000Z");
    const fakePerson = {
      invoke: async (action: { capability_id: string }) => {
        if (action.capability_id === mainlineItemActions.read.capability_id) {
          return { mainline: { groups: [], orders: [], items: [], completed: [], first: null }, counts: { subject_items: [] }, sources: [{ kind: "todo_item", complete: true }] };
        }
        return {
          events: [{ event_id: "e1", id: "e1", subject: { kind: "todo_item", id: "t1" }, title: "交表", summary: "", content: "", facts: [], category: "personal", placement: "active", occurred_at: "2026-12-28T09:00:00.000Z", scheduled_at: "2026-12-28", needs_attention: false, open: null, source: { capability_id: "todo.events", provider_id: "todo" }, origin: { surface: "todo", title: "待办", icon: "check" }, wing: "next", rank: 0, waiting: false, tasks: { running: 0, waiting: 0, refs: [] } }],
          issues: [],
          table: { tasks: [], issues: [] },
        };
      },
    };
    const { path } = await readPersonPath(fakePerson as never, [], now);
    assert.equal(path.now[0]?.reason.code, "due", "pure YYYY-MM-DD stays due today instead of shifting to overdue");
  } finally {
    if (prevTz === undefined) delete process.env.TZ; else process.env.TZ = prevTz;
  }
});
