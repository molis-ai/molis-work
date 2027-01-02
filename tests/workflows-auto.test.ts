import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { ActionError, bindActionHandler, type ActionCallContext, type ActionDefinition, type ActionUsagesInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineSearchEntriesAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { characterRoleActions } from "@molis-ai/molis-work-contracts/modules/characters";
import { withTrustedDecision } from "@molis-ai/molis-work-kernel";
import { runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { createActionDefinition, objectSchema as object, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import { ensureStorageSpace } from "@molis-ai/molis-work-storage";
import { workflowsActions as w, workflowsCollection, workflowsManifest, WORKFLOWS_PLUGIN_ID, type RunView, type Workflow } from "@molis-ai/molis-work-plugin-workflows";
import { installTextForTest, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { pluginNotificationsFor } from "../apps/local-host/dist/notifications/plugins.js";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { agentsOf, autoPlatform, memoryWorkflowsStore, workflowsTestService } from "./fixtures/workflows-actions.js";

test.after(installTextForTest({ locale: "zh", packs: [shippedPagePack("workflows", "zh"), shippedPagePack("workbench", "zh")] }));

const PROJECT = "project-1", FORM = "9b1c2f0e-6a55-4a0e-9e53-2a7f7d0a5b11", POST = "0d3f8a52-1f0b-4c1c-8a51-7f7c9e1d2b33";
const base = { actor_id: "person", project_id: PROJECT, permissions: ["workflows:read", "workflows:write", "model:invoke", "agent:run", "notifications:write"] };
const person = { ...base, principal: { kind: "human", entry: "workbench" }, audience: "user", source: { entry: "workbench", person_present: true } } as never as ActionCallContext;
const assistant = { ...base, actor_id: "assistant", principal: { kind: "assistant" }, audience: "agent" } as never as ActionCallContext;
const plugin = { ...base, actor_id: "plugin", principal: { kind: "plugin", plugin_uuid: WORKFLOWS_PLUGIN_ID }, audience: "plugin" } as never as ActionCallContext;
const text = { type: "string" } as const;
const define = <I, O>(id: string, effect: "query" | "local_write" | "external_send", input: object, output: object) => createActionDefinition<I, O>(id, effect,
  { title: id, description: id, scope: "project", audiences: ["user", "agent", "workflow"], permissions: [], subject_kinds: ["row"], scheduling: "concurrent", input_schema: input as never, output_schema: output as never });

/** What the platform hands over again carries the time it had, and starts nothing twice: another one here has a time of its own, as the platform's have. */
let latest = 0;
const nextTime = () => new Date(latest = Math.max(Date.now(), latest + 1)).toISOString();

/** A form whose answers are read, a list that rows are added to and a letter box, for a workflow that is to start at nine every day. */
function world(options: { add?: (name: string) => void | Promise<void>; send?: () => void | Promise<void>; store?: ReturnType<typeof memoryWorkflowsStore>; platform?: ReturnType<typeof autoPlatform> } = {}) {
  const db = new DatabaseSync(":memory:"), store = options.store ?? memoryWorkflowsStore(db), platform = options.platform ?? autoPlatform(), sent: string[] = [], added: string[] = [], as: string[] = [];
  let people: { id: string; name: string }[] = [], leave: () => void;
  const { service, settled } = workflowsTestService(store, PROJECT, () => person, { textModel: { available: true }, auto: platform, complete: async () => ({ text: "", validateResult() {}, value: { title: "回信", text: "你好" } }) });
  const answers = withResultItems(define<{ group?: string }, { items: typeof people }>("form.answers", "query", object({ group: text }, []), object({ items: { type: "array", items: object({ id: text, name: text }) } })), { list: "items", id: "id", title: "name" });
  const add = define<{ name: string; note?: string; row_id?: string; folder?: string }, { row: { id: string } }>("list.add", "local_write", object({ name: text, note: text, row_id: text, folder: text }, ["name"]), object({ row: object({ id: text }) }));
  // What it keeps, and that it says which form changed; of its drafts it does not.
  const forms = defineSearchEntriesAction("form.search.entries", [{ kind: "form", title: "问卷", surface: FORM, watchable: true }, { kind: "draft", title: "草稿", surface: FORM }], "forms", []);
  const come = () => { leave = service.registerProvider({ provider: { provider_id: FORM, plugin_id: FORM, title: "报名表", kind: "plugin", project_id: PROJECT }, definitions: [answers, add, forms], handlers: [
    bindActionHandler(forms, async () => ({ entries: [], next_cursor: null })),
    bindActionHandler(answers, async () => ({ items: people })), bindActionHandler(add, async ({ name }, caller) => { await options.add?.(name); added.push(name); as.push(caller.principal!.kind); return { row: { id: `row-${added.length}` } }; })] }); };
  come();
  const letter = define<{ to: string }, { id: string }>("letters.send", "external_send", object({ to: text }), object({ id: text }));
  service.registerProvider({ provider: { provider_id: POST, plugin_id: POST, title: "信箱", kind: "plugin", project_id: PROJECT }, definitions: [letter], handlers: [bindActionHandler(letter, async ({ to }) => { await options.send?.(); sent.push(to); return { id: "sent" }; })] });
  const call = <I, O>(action: ActionDefinition<I, O>, input: I, caller = person) => service.invoke(caller, action, input) as Promise<O>;
  const decide = (action: ActionDefinition<never, unknown>, input: object) => {
    const entry = { source: "web" as const, message_ref: "press" };
    return withTrustedDecision({ actor_id: "person", project_id: PROJECT, entry, action: { capability_id: action.capability_id, provider_id: WORKFLOWS_PLUGIN_ID }, input,
      attachExecution: () => undefined, assertCurrent: () => undefined, beforeEffect: async () => undefined } as never, () => service.invoke({ ...person, user_action: entry } as never, action, input as never));
  };
  const get = (id: string) => call(w.get, { id }), runs = async (id: string) => (await call(w.runs, { id })).items;
  /** The person turns it on: what the platform's card reads, their press, and the grant the Host writes after it. */
  const open = async (id: string, old = "skip", left = "do") => {
    const { revision } = (await get(id)).workflow, offer = await call(w.autoReview, { request_id: ["open", id, revision, old, left].join(":") }), input = offer.commands.open as { version: string };
    await decide(w.autoOpen as never, input);
    platform.grants.set(id, { version: input.version, since: new Date().toISOString() });
    return input as { version: string; uses: { action?: { capability_id: string }; kind?: string; about?: string }[] };
  };
  const due = async (id: string, at = nextTime()) => { await call(w.autoWake, { entry_key: `start:${id}`, due_at: at }, plugin); await settled(); };
  const last = async (id: string): Promise<RunView> => call(w.run, { id: (await runs(id))[0]!.run_id });
  return { store, platform, service, settled, call, /** The plugin with the answers and the list leaves, or comes back. */ away: (left = true) => { if (left) leave(); else come(); },
    /** When it starts next, as the one table of the project lists it. */ upcoming: async () => (await call(w.autoRunning, {})).items.flatMap(row => row.next_at ?? []),
    /** What another computer of the person's sends, over what is kept here. */
    sync: (kind: "workflow" | "run", record: Record<string, string | number | null>, remove = false) => workflowsCollection(PROJECT, { register: entry => { platform.times.set(entry.entry_key, entry.due_at); return entry; } })
      .create(db as never, { spaceId: "space", project: () => ({ title: "项目" }), canUploadProject: () => true, authorize() {}, hasArtifact: () => true } as never)
      .apply(JSON.stringify([PROJECT, kind, record[`${kind}_id`]]), remove ? null : { format: 1, spaceId: "space", project: { id: PROJECT, title: "项目" }, record: { ...db.prepare(`SELECT * FROM workflow_${kind === "run" ? "runs" : "definitions"} WHERE ${kind}_id=?`).get(record[`${kind}_id`]!), ...record } }), decide, get, runs, open, due, last, sent, added, as, people: (...ids: string[]) => { people = ids.map(id => ({ id, name: `人${id}` })); } };
}

/** The Assistant as a step hands work to it: for nobody but the person. */
const helper = (s: ReturnType<typeof world>, by: string[], during?: () => Promise<void>) => agentsOf(s.service, {
  start: async (_, caller) => { by.push(caller.principal.kind); await during?.(); return { id: "work-1" }; }, read: async () => ({ state: "succeeded", reply: "问好了" }) });
const time = { time: { rule: { unit: "day", every: 1 }, start: "2026-01-01", time: "09:00", time_zone: null } } as const;
const READ = "step-read1", EACH = "step-each1", ADD = "step-add-1", LETTER = "step-letter";
const read = { step_id: READ, type: "ability", title: "查报名", group: "报名表", action: { capability_id: "form.answers", provider_id: FORM }, input: {} };
const add = (step_id = ADD, note?: string) => ({ step_id, type: "ability", title: "加一行", group: "报名表", action: { capability_id: "list.add", provider_id: FORM }, input: { name: { step: EACH, path: "item.name" }, ...(note ? { note: { value: note } } : {}) } });
const letter = { step_id: LETTER, type: "ability", title: "发信", group: "信箱", action: { capability_id: "letters.send", provider_id: POST }, input: { to: { step: EACH, path: "item.name" } } };
const flow = (...inside: object[]) => [read, { step_id: EACH, type: "each", uses: [{ step: READ, path: "items" }], steps: inside.length ? inside : [add()] }] as never;
const made = async (s: ReturnType<typeof world>, steps = flow(), start: object | undefined = time, caller = person): Promise<Workflow> => (await s.call(w.create, { title: "理报名", steps, ...(start ? { start } : {}) } as never, caller)).workflow;

test("a start written down turns nothing on; only the person does, on what the platform's card reads, and never the Assistant", async () => {
  const s = world(); s.people("1");
  const { workflow_id: id } = await made(s, flow(add(), letter), time, assistant), before = await s.get(id);
  assert.deepEqual([before.auto?.on, before.auto?.next, s.platform.times.size], [false, null, 0]);
  await s.due(id);
  assert.deepEqual([await s.runs(id), s.added], [[], []]);
  const offer = await s.call(w.autoReview, { request_id: `open:${id}:1:skip:do` }), input = offer.commands.open as { uses: { action?: { capability_id: string }; kind?: string }[] };
  assert.deepEqual(input.uses.map(use => use.action?.capability_id ?? use.kind), ["form.answers", "list.add", "letters.send"]);
  await assert.rejects(s.call(w.autoOpen, input as never), { code: "actions.forbidden" });
  await assert.rejects(s.call(w.autoOpen, input as never, assistant), { code: "actions.forbidden" });
  await assert.rejects(s.decide(w.autoOpen as never, { ...input, version: "other" }), { code: "workflows.conflict" });
  await s.open(id);
  const on = await s.get(id);
  assert.deepEqual([on.auto?.on, typeof on.auto?.next, s.platform.times.has(`start:${id}`), await s.upcoming()], [true, "string", true, [on.auto?.next]]);
});

test("at its time it does what is new as the workflow itself, not as the person; what was there when it was turned on is left alone, and the same time never starts it twice", async () => {
  const s = world(); s.people("1", "2");
  const { workflow_id: id } = await made(s);
  assert.deepEqual((({ left, old, later }) => ({ left, old, later }))(await s.call(w.autoLook, { id })), { left: 0, old: 2, later: false });
  await s.open(id);
  s.people("1", "2", "3");
  const at = "2026-12-24T01:00:00.000Z";
  await s.due(id, at); await s.due(id, at);
  const run = await s.last(id);
  assert.deepEqual([(await s.runs(id)).length, run.run.state, run.run.by, s.added, s.as], [1, "done", { kind: "time", at }, ["人3"], ["workflow"]]);
  assert.deepEqual(s.platform.notices, [], "a run that went through says nothing");
  const all = world(); all.people("1", "2");
  const { workflow_id: other } = await made(all); await all.open(other, "do"); await all.due(other);
  assert.deepEqual(all.added, ["人1", "人2"], "the person can have those done too");
});

test("a run of the same time that came from another computer is not this one's, and is told of", async () => {
  const s = world(); s.people("1");
  const { workflow_id: id } = await made(s), at = "2026-12-24T01:00:00.000Z", when = "2026-12-24T01:00:05.000Z";
  await s.open(id); s.people("1", "2");
  s.sync("run", { run_id: "run-elsewhere", workflow_id: id, title: "理报名", state: "done", definition_json: "[]", steps_json: "[]", by_json: JSON.stringify({ kind: "time", at }), created_at: when, updated_at: when });
  assert.equal((await s.get(id)).auto?.elsewhere, when);
  assert.equal((await s.call(w.autoRunning, {})).items[0]!.last, undefined, "the local history excludes runs imported from another computer");
  await s.due(id, at);
  assert.deepEqual([(await s.runs(id)).length, s.added], [2, ["人2"]]);
});

test("the automatic overview keeps the last run after a full page of manual runs", async () => {
  const s = world(), { workflow_id: id } = await made(s, [read] as never);
  await s.open(id);
  await s.due(id);
  const { run } = await s.last(id);
  for (let index = 0; index < 20; index++) {
    await s.call(w.start, { id });
    await s.settled();
  }
  assert.equal((await s.runs(id)).length, 21);
  assert.deepEqual((await s.call(w.autoRunning, {})).items[0]!.last, { at: run.created_at, state: "done" });
});

test("removing a workflow through sync stops its local automatic run and returns the grant", async () => {
  const s = world(), { workflow_id: id } = await made(s, flow(letter));
  await s.open(id);
  s.people("1");
  await s.due(id);
  const { run } = await s.last(id);
  assert.equal(run.state, "waiting");
  s.platform.times.delete("overview:refresh");
  s.sync("workflow", { workflow_id: id }, true);
  assert.equal(s.store.run(run.run_id).state, "stopped");
  assert.equal(s.platform.times.has("overview:refresh"), true);
  await s.call(w.autoWake, { entry_key: "overview:refresh", due_at: nextTime() }, plugin);
  await s.settled();
  assert.deepEqual([s.platform.times.has(`start:${id}`), s.platform.grants.has(id), await s.upcoming()], [false, false, []]);
});

test("a run that stops for the person tells them once and how much waits; what they send goes out on their press, and the rest goes on as the workflow", async () => {
  const s = world();
  const { workflow_id: id } = await made(s, flow(letter, add()));
  await s.open(id); s.people("1", "2"); await s.due(id);
  const stands = await s.last(id);
  assert.deepEqual([stands.run.state, s.sent, s.platform.notices.map(notice => [notice.channel_id, notice.open?.id, notice.open?.title, notice.body])], ["waiting", [], [["waits", id, stands.run.title, { key: "workflows.auto.notice.count", args: [{ name: "count", kind: "number", number: 2 }] }]]]);
  const send = stands.items[EACH]![0]!.steps[0]!.send!;
  await s.decide(w.send as never, { id: stands.run.run_id, step: LETTER, item: "1", version: send.version, action: send.action, input: send.input }); await s.settled();
  assert.deepEqual([s.sent, s.added, s.as, s.platform.notices.length, s.platform.settled], [["人1"], ["人1"], ["workflow"], 1, []], "one more still waits: what was said stands");
  await s.due(id);
  assert.deepEqual([(await s.runs(id)).length, (await s.get(id)).auto?.note?.kind], [1, "busy"], "while it is not over the next time is let go");
  await s.call(w.stop, { id: stands.run.run_id });
  assert.deepEqual(s.platform.settled, [id], "stopped: it waits for nobody");
});

test("what comes in while a run still waits for the person is neither done twice nor left out: the next run takes it", async () => {
  const s = world(), { workflow_id: id } = await made(s, flow(letter, add()));
  await s.open(id); s.people("1"); await s.due(id);
  const waits = await s.last(id), of = async () => (await s.last(id)).items[EACH]!.map(one => [one.id, one.state]);
  s.people("1", "2"); await s.due(id);
  assert.deepEqual([(await s.runs(id)).length, await of()], [1, [["1", "waiting"]]]);
  await s.call(w.answer, { id: waits.run.run_id, step: EACH, item: "1", answer: "skip" } as never); await s.settled();
  await s.due(id);
  assert.deepEqual([(await s.runs(id)).length, await of()], [2, [["2", "waiting"]]]);
});

test("what was said is taken down once the last thing that waited is dealt with, sent or read, and not while another run of its own still waits", async () => {
  const sending = world(), { workflow_id: sends } = await made(sending, flow(letter));
  await sending.open(sends); sending.people("1"); await sending.due(sends);
  const one = await sending.last(sends), send = one.items[EACH]![0]!.steps[0]!.send!;
  await sending.decide(w.send as never, { id: one.run.run_id, step: LETTER, item: "1", version: send.version, action: send.action, input: send.input }); await sending.settled();
  assert.deepEqual([(await sending.last(sends)).run.state, sending.platform.settled], ["done", [sends]]);

  const reading = world(), { workflow_id: reads } = await made(reading, flow({ step_id: "step-look1", type: "review", uses: [{ step: EACH, path: "item.name" }] }));
  await reading.open(reads); reading.people("1"); await reading.due(reads);
  const waits = await reading.last(reads), own = await reading.call(w.start, { id: reads });
  await reading.settled();
  await reading.call(w.stop, { id: own.run.run_id });
  assert.deepEqual([(await reading.call(w.run, { id: waits.run.run_id })).run.state, reading.platform.settled], ["waiting", []], "the person's own run is another matter");
  await reading.call(w.answer, { id: waits.run.run_id, step: "step-look1", item: "1", answer: "read" }); await reading.settled();
  assert.deepEqual([(await reading.call(w.run, { id: waits.run.run_id })).run.state, reading.platform.settled], ["done", [reads]]);
});

test("what comes to wait after they dealt with something is told again", async () => {
  const s = world(), { workflow_id: id } = await made(s, flow(letter, { step_id: "step-look1", type: "review", uses: [{ step: EACH, path: "item.name" }] }));
  await s.open(id); s.people("1"); await s.due(id);
  const stands = await s.last(id), send = stands.items[EACH]![0]!.steps[0]!.send!;
  assert.equal(s.platform.notices.length, 1);
  await s.decide(w.send as never, { id: stands.run.run_id, step: LETTER, item: "1", version: send.version, action: send.action, input: send.input }); await s.settled();
  assert.deepEqual([s.sent, (await s.last(id)).items[EACH]!.map(one => one.state), s.platform.notices.length], [["人1"], ["waiting"], 2]);
});

/** The Host's own notifications of a Home. Each call waits for its caller's check, which `holds` makes last for the next one: `asked` says it has come to it. */
function noticesOf(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "workflows-notices-")), at = { install_id: "workflows-install", installation_generation: "1" };
  ensureStorageSpace(home); t.after(() => rmSync(home, { recursive: true, force: true }));
  const context = { ...at, plugin_id: WORKFLOWS_PLUGIN_ID, requireGrant() {} }, record = { ...at, plugin_id: WORKFLOWS_PLUGIN_ID, state: "running" };
  const client = pluginNotificationsFor(workflowsManifest, context as never, home, PROJECT, () => undefined, () => record as never)!, holds: { [call in "send" | "settle"]?: { asked: () => void; until: Promise<void> } } = {};
  const as = <T>(call: "send" | "settle", run: () => Promise<T>) => runInPluginAction({ ...at, definition: w.begin as never, caller: { ...person, beforeEffect: async () => { const held = holds[call]; delete holds[call]; held?.asked(); await held?.until; } } as never }, run);
  const hold = (call: "send" | "settle") => { const asked = Promise.withResolvers<void>(), go = Promise.withResolvers<void>(); holds[call] = { asked: asked.resolve, until: go.promise }; return { asked: asked.promise, go: go.resolve }; };
  const platform = { ...autoPlatform(), notifications: { send: input => as("send", () => client.send(input)), settle: target => as("settle", () => client.settle(target)) } } satisfies ReturnType<typeof autoPlatform>;
  return { platform, hold, told: () => (withPersonNotices(home, false, ({ all }) => all.current()) ?? []).map(({ notification_id, channel_id, object_id, waits }) => ({ notification_id, channel_id, object_id, waits })) };
}

test("a run the person stops while it is being told that it waits leaves no notice", { timeout: 20_000 }, async t => {
  const notices = noticesOf(t), s = world({ platform: notices.platform }), { workflow_id: id } = await made(s, flow(letter)), send = notices.hold("send");
  await s.open(id); s.people("1");
  await s.call(w.autoWake, { entry_key: `start:${id}`, due_at: new Date().toISOString() }, plugin); await send.asked;
  assert.equal((await s.last(id)).run.state, "waiting");
  await s.call(w.stop, { id: (await s.last(id)).run.run_id });
  send.go(); await s.settled();
  assert.deepEqual(notices.told(), []);
});

test("what a run comes to wait for while the last notice is being taken down is told, and stays", { timeout: 20_000 }, async t => {
  const adding = Promise.withResolvers<void>(), notices = noticesOf(t), s = world({ platform: notices.platform, add: () => adding.promise });
  const { workflow_id: id } = await made(s, flow(letter, add(), { step_id: "step-look1", type: "review", uses: [{ step: EACH, path: "item.name" }] }));
  await s.open(id); s.people("1"); await s.due(id);
  const [first] = notices.told(), stands = await s.last(id), sends = stands.items[EACH]![0]!.steps[0]!.send!, settle = notices.hold("settle");
  assert.deepEqual([first?.channel_id, first?.object_id, first?.waits], ["waits", id, true]);
  const press = s.decide(w.send as never, { id: stands.run.run_id, step: LETTER, item: "1", version: sends.version, action: sends.action, input: sends.input });
  await settle.asked;
  adding.resolve(); await s.settled();
  const now = () => notices.told().map(one => [one.channel_id, one.waits, one.notification_id === first!.notification_id]);
  assert.deepEqual([(await s.last(id)).run.state, now()], ["waiting", [["waits", true, false]]], "one run counts once, however often it came to stand still");
  settle.go(); await press;
  assert.deepEqual(now(), [["waits", true, false]], "only the one it had dealt with is gone");
});

test("C-11 work with tools in a run that began by itself is done for the person who presses, and that step alone; what comes after goes on as the workflow", async () => {
  const work = (uses: object[]) => ({ step_id: "step-work1", type: "ai", how: "work", instructions: "去问问", uses }), after = (from = "step-work1") => ({ ...add(), input: { name: { step: from, path: "text" } } });
  for (const inside of [true, false]) {
    const s = world(), by: string[] = [];
    helper(s, by);
    const { workflow_id: id } = await made(s, inside ? flow(work([{ step: EACH, path: "item.name" }]), after()) : [read, work([{ step: READ, path: "items" }]), after()] as never);
    await s.open(id); s.people("1", "2"); await s.due(id);
    assert.deepEqual([by, s.added], [[], []], "it stands until they press");
    const { run_id } = (await s.last(id)).run;
    await s.call(w.answer, { id: run_id, step: "step-work1", ...(inside ? { item: "1" } : {}), answer: "again" } as never); await s.settled();
    const now = await s.last(id);
    assert.deepEqual([by, s.added, s.as], [["human"], ["问好了"], ["workflow"]]);
    assert.deepEqual([now.run.state, now.items[EACH]?.map(one => one.state)], inside ? ["waiting", ["done", "held"]] : ["done", undefined]);
  }
});

test("the person's edits that add nothing leave it on; one that adds stops it, says what was added, and taking it out again turns it back on", async () => {
  const s = world(); s.people("1");
  const { workflow_id: id } = await made(s), update = (change: object, caller = person) => s.call(w.update, { id, ...change } as never, caller), auto = async () => (await s.get(id)).auto!;
  await s.open(id);
  await update({ steps: flow(add(ADD, "欢迎")) });
  assert.equal((await auto()).on, true, "words");
  await update({ start: { time: { ...time.time, time: "10:30" } } });
  assert.deepEqual([(await auto()).on, (s.platform.times.get(`start:${id}`) as { time: string }).time], [true, "10:30"], "another time");
  await update({ steps: flow(add(), letter) });
  assert.deepEqual([(await auto()).on, (await auto()).added?.map(one => one.title), s.platform.times.has(`start:${id}`)], [false, ["信箱 · 发信"], false]);
  await s.due(id); assert.deepEqual(await s.runs(id), []);
  await update({ steps: flow() });
  assert.deepEqual([(await auto()).on, s.platform.times.has(`start:${id}`)], [true, true]);
  for (const more of [[{ ...read, input: { group: { value: "周末" } } }, (flow() as object[])[1]], [read, { ...(flow() as object[])[1], all: true }]]) { await update({ steps: more }); assert.equal((await auto()).on, false, "another range, or all of it every time"); }
  await update({ steps: flow() }); assert.equal((await auto()).on, true);
  await update({ title: "改个名字" }, assistant);
  const off = await auto();
  assert.deepEqual([off.on, off.note?.kind, (off.note as { by?: string }).by, s.platform.grants.size, off.was?.steps.length], [false, "changed", "assistant", 0, 2], "whatever the Assistant changes");
});

test("what counts as doing more: a step like one that is there, an answer let through, a judge or a reading taken out, another object, another result", async () => {
  const s = world(), judge = (more: object) => ({ step_id: "step-judge", type: "judge", uses: [{ step: EACH, path: "item.name" }], ...more }), look = { step_id: "step-look1", type: "review", uses: [{ step: EACH, path: "item.name" }] };
  const rule = (...pass: string[]) => judge({ rule: { capability_id: "rules.reply", provider_id: FORM, title: "要不要回" }, pass }), test = { operator: "not_empty" };
  const paths = (...ways: { when: string[]; steps: object[] }[]) => judge({ test, paths: ways.map((way, index) => ({ path_id: `path-${index}00`, ...way })) }), given = (input: object, id = ADD) => ({ ...add(id), input: { ...add(id).input, ...input } });
  const cases: [string, object[], object[], boolean][] = [
    ["the same step once more, only with other words", [add(ADD, "一")], [add(ADD, "一"), add("step-add-2", "二")], false],
    ["other words", [add(ADD, "一")], [add(ADD, "二")], true],
    ["another order of steps nothing holds back", [add(ADD, "一"), add("step-add-2")], [add("step-add-2"), add(ADD, "一")], true],
    ["a step taken out", [add(ADD, "一"), letter], [add(ADD, "一")], true],
    ["one more answer let through", [rule("要回"), add()], [rule("要回", "不用回"), add()], false],
    ["one answer fewer", [rule("要回", "不用回"), add()], [rule("要回"), add()], true],
    ["the judge taken out", [rule("要回"), add()], [add()], false],
    ["what the judge held back put before it", [rule("要回"), add()], [add(), rule("要回")], false],
    ["a way on without steps, for an answer that ended here", [paths({ when: ["yes"], steps: [] }), add()], [paths({ when: ["yes"], steps: [] }, { when: ["no"], steps: [] }), add()], false],
    ["a step on another answer", [paths({ when: ["yes"], steps: [add()] }, { when: ["no"], steps: [] })], [paths({ when: ["yes"], steps: [] }, { when: ["no"], steps: [add()] })], false],
    ["what the person was to read first, no longer shown", [look, add()], [add()], false],
    ["something to read first", [add()], [look, add()], true],
    // What was to be read, or could end the run, inside a step holds back what comes after the whole of that step.
    ["something to read on a path, no longer shown", [paths({ when: ["yes"], steps: [look] }), add()], [paths({ when: ["yes"], steps: [] }), add()], false],
    ["a judge on a path that could end the run, taken out", [paths({ when: ["yes"], steps: [{ ...rule("要回"), step_id: "step-inner" }] }), add()], [paths({ when: ["yes"], steps: [] }), add()], false],
    ["another place to put it, whatever the blank is called", [given({ folder: { value: "甲" } })], [given({ folder: { value: "乙" } })], false],
    ["another object, by its id", [given({ row_id: { value: "row-1" } })], [given({ row_id: { value: "row-2" } })], false],
    ["another result", [given({ note: { step: EACH, path: "item.name" } })], [given({ note: { step: EACH, path: "item.id" } })], false],
  ];
  const told: Record<string, string[]> = { "the same step once more, only with other words": ["报名表 · 加一行"], "what the person was to read first, no longer shown": [uiText.text("workflows.auto.freer", { step: "报名表 · 加一行" })] };
  for (const [what, before, after, stays] of cases) {
    const { workflow_id: id } = await made(s, flow(...before)), { workflow } = await s.get(id);
    // Whether a rule that nobody offers here can run is another matter than what its answers let through.
    s.store.setAuto(id, { on: true, round: 1, version: "v", agreed: [], now: [], was: { steps: workflow.steps } });
    await s.call(w.update, { id, steps: flow(...before) } as never);
    const agreed = s.store.auto(id)!.now;
    s.store.setAuto(id, { ...s.store.auto(id)!, agreed }); s.platform.grants.set(id, { version: "v", since: "" });
    assert.equal((await s.get(id)).auto?.on, true, what);
    await s.call(w.update, { id, steps: flow(...after) } as never);
    const now = (await s.get(id)).auto!;
    assert.equal(now.on, stays, what);
    if (!stays) assert.ok(now.added!.length, `${what}: it says what was added`);
    // One more is told as such; one that was there and is no longer held back, as that.
    if (what in told) assert.deepEqual(now.added!.map(one => one.title), told[what], what);
    await s.call(w.update, { id, steps: flow(...before) } as never);
    assert.equal((await s.get(id)).auto?.on, true, `${what}: put back`);
  }
});

test("a step done once that is moved into what is done for each thing is more; with no start left it is off, and a new one turns nothing on", async () => {
  const s = world(), once = { ...add("step-once-1"), input: { name: { value: "开张" } } }, before = [...flow(add()) as object[], once] as never, { workflow_id: id } = await made(s, before);
  await s.open(id);
  await s.call(w.update, { id, steps: flow(add(), once) } as never);
  assert.deepEqual([(await s.get(id)).auto?.on, (await s.get(id)).auto?.added?.length], [false, 1]);
  await s.call(w.update, { id, steps: before } as never);
  assert.equal((await s.get(id)).auto?.on, true);
  // On a day with nothing new, what comes after it is not done: without it, or before it, it would be.
  for (const freed of [[...before as object[]].filter((_, index) => index !== 1), [before[0], once, before[1]]]) {
    await s.call(w.update, { id, steps: freed } as never);
    assert.deepEqual([(await s.get(id)).auto?.on, (await s.get(id)).auto?.added?.length], [false, 1]);
    await s.call(w.update, { id, steps: before } as never);
  }
  assert.equal((await s.get(id)).auto?.on, true);
  await s.call(w.update, { id, start: null } as never);
  assert.deepEqual([(await s.get(id)).auto?.on, s.platform.grants.has(id), s.platform.times.has(`start:${id}`)], [false, false, false]);
  await s.call(w.update, { id, start: time } as never);
  assert.deepEqual([(await s.get(id)).auto?.on, s.platform.times.has(`start:${id}`)], [false, false]);
});

test("C-09 the permission is taken back while the person's letter, or the work they pressed for, is under way: it ends there, and nothing goes on as them", async () => {
  for (const how of ["letter", "work"] as const) {
    const reached = Promise.withResolvers<void>(), go = Promise.withResolvers<void>(), hold = async () => { reached.resolve(); await go.promise; };
    const s = world({ send: hold }), work = { step_id: "step-work1", type: "ai", how: "work", instructions: "去问问", uses: [{ step: EACH, path: "item.name" }] };
    helper(s, [], hold);
    const { workflow_id: id } = await made(s, flow(how === "letter" ? letter : work, add()));
    await s.open(id); s.people("1"); await s.due(id);
    const { run, items } = await s.last(id), send = items[EACH]![0]!.steps[0]!.send;
    const press = how === "letter" ? s.decide(w.send as never, { id: run.run_id, step: LETTER, item: "1", version: send!.version, action: send!.action, input: send!.input })
      : s.call(w.answer, { id: run.run_id, step: "step-work1", item: "1", answer: "again" } as never);
    await reached.promise;
    s.platform.grants.delete(id); go.resolve();
    await press; await s.settled();
    const now = await s.last(id);
    assert.deepEqual([s.added, s.as, now.run.state, s.store.openRuns(id)], [[], [], "stopped", []], how);
    assert.deepEqual(now.items[EACH]![0]!.steps[0]!.state, "done", `${how}: what they did themselves is kept`);
  }
});

test("once it is off, what the person takes up again of a run is theirs: it goes on as them to its end, and nothing stops it as the workflow's", async () => {
  for (const how of ["off", "taken back"] as const) {
    const s = world(), { workflow_id: id } = await made(s, flow(add(), letter, add("step-add-2")));
    await s.open(id); s.people("1"); await s.due(id);
    if (how === "off") await s.call(w.autoClose, { id }); else s.platform.grants.delete(id);
    const half = await s.last(id), { run_id } = half.run;
    assert.deepEqual([half.run.state, half.items[EACH]!.map(one => one.state)], ["stopped", ["held"]], how);
    await s.call(w.answer, { id: run_id, step: LETTER, item: "1", answer: "again" } as never); await s.settled();
    await s.call(w.autoWake, { entry_key: "overview:refresh", due_at: new Date().toISOString() }, plugin); await s.settled();
    const waits = await s.last(id), send = waits.items[EACH]![0]!.steps[1]!.send!;
    assert.deepEqual([waits.run.state, waits.items[EACH]!.map(one => one.state)], ["waiting", ["waiting"]], how);
    await s.decide(w.send as never, { id: run_id, step: LETTER, item: "1", version: send.version, action: send.action, input: send.input }); await s.settled();
    assert.deepEqual([(await s.last(id)).run.state, s.sent, s.as], ["done", ["人1"], ["workflow", "human"]], how);
  }
});

test("taken back in Settings, what waited is there for the person's own run at once; a letter they had already pressed goes out and is told as sent", async () => {
  for (const next of ["start", "answer"] as const) {
    let held = 0; const reached = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
    const s = world({ send: async () => { if (!held++) { reached.resolve(); await go.promise; } } }), { workflow_id: id } = await made(s, next === "start" ? flow(letter, add()) : flow(add(), letter, add("step-add-2")));
    await s.open(id); s.people("1", "2"); await s.due(id);
    const { run, items } = await s.last(id), at = next === "start" ? 0 : 1, send = items[EACH]![0]!.steps[at]!.send!;
    const press = s.decide(w.send as never, { id: run.run_id, step: LETTER, item: "1", version: send.version, action: send.action, input: send.input });
    await reached.promise;
    s.platform.grants.delete(id);
    const meanwhile = await s.last(id);
    assert.deepEqual([meanwhile.run.state, meanwhile.items[EACH]!.map(one => one.state)], ["waiting", next === "start" ? ["running", "stopped"] : ["running", "held"]], "it is still shown as under way");
    if (next === "start") {
      const own = await s.call(w.start, { id }); await s.settled();
      assert.deepEqual((await s.call(w.run, { id: own.run.run_id })).items[EACH]!.map(one => [one.id, one.state]), [["2", "waiting"]], "the one being sent is left alone, the other is taken");
    } else await s.call(w.answer, { id: run.run_id, step: LETTER, item: "2", answer: "again" } as never);
    go.resolve(); await press; await s.settled();
    const { run: old, items: { [EACH]: things } } = await s.call(w.run, { id: run.run_id });
    assert.deepEqual([s.sent, things![0]!.steps[at]!.state], [["人1"], "done"], next);
    assert.deepEqual([old.state, things!.map(one => one.state), s.as], next === "start" ? ["stopped", ["held", "stopped"], []] : ["waiting", ["done", "waiting"], ["workflow", "workflow", "human"]], next);
  }
});

test("a run that waits for the person wakes nobody; one the platform would not take back is found, and told", async () => {
  const s = world(), { workflow_id: id } = await made(s, flow(letter, add())), look = async () => { s.platform.times.delete("overview:refresh"); await s.call(w.autoWake, { entry_key: "overview:refresh", due_at: new Date().toISOString() }, plugin); await s.settled(); return s.platform.times.has("overview:refresh"); };
  await s.open(id); s.people("1"); await s.due(id);
  assert.equal(await look(), false, "nothing is under way");
  const { run, items } = await s.last(id), send = items[EACH]![0]!.steps[0]!.send!, version = s.platform.grants.get(id)!;
  s.platform.refuses = true;
  await s.decide(w.send as never, { id: run.run_id, step: LETTER, item: "1", version: send.version, action: send.action, input: send.input }).catch(() => undefined); await s.settled();
  assert.deepEqual([s.platform.grants.get(id), s.platform.times.has("overview:refresh")], [version, true], "somebody comes to look");
  await look();
  assert.deepEqual([(await s.get(id)).auto?.note?.kind, s.platform.notices.length, s.added], ["cut", 2, []]);
});

test("what the person changed while it stayed on is what it goes back to; another name is weighed by nothing, and what cannot be weighed now asks them to look", async () => {
  const s = world(), { workflow_id: id } = await made(s, flow(add(ADD, "旧话"))), update = (change: object) => s.call(w.update, { id, ...change } as never), auto = async () => (await s.get(id)).auto!;
  await s.open(id);
  await update({ steps: flow(add(ADD, "新话")), start: { time: { ...time.time, time: "10:30" } } });
  await update({ steps: flow(add(ADD, "新话"), letter) });
  const { on, was } = await auto();
  assert.deepEqual([on, was?.steps, was?.start?.time?.time], [false, (await made(s, flow(add(ADD, "新话")))).steps, "10:30"]);
  await update({ steps: was!.steps }); assert.equal((await auto()).on, true);
  s.away();
  await update({ title: "改个名字" }); assert.equal((await auto()).on, true, "a name is weighed by nothing");
  await update({ steps: flow(add(ADD, "再改")) }); s.away(false);
  assert.deepEqual([(await auto()).on, (await auto()).added], [false, []], "its plugin was not there to say what is only words");
  await update({ steps: flow(add(ADD, "再改")) }); assert.equal((await auto()).on, true);
});

test("turned off or taken back, what it was doing by itself stops with it and writes nothing more; a run the person started goes on", async () => {
  let go: (() => void) | undefined;
  const s = world({ add: () => new Promise<void>(done => { go = done; }) });
  const { workflow_id: id } = await made(s), { workflow_id: mine } = await made(s);
  await s.open(id); s.people("1", "2");
  await s.call(w.autoWake, { entry_key: `start:${id}`, due_at: new Date().toISOString() }, plugin);
  while (!go) await new Promise(resolve => setImmediate(resolve));
  await s.call(w.autoClose, { id });
  assert.deepEqual([(await s.last(id)).run.state, (await s.last(id)).items[EACH]!.map(one => one.state), s.platform.grants.has(id), s.platform.times.has(`start:${id}`)], ["stopped", ["checking", "stopped"], false, false]);
  go!(); await s.settled();
  assert.deepEqual((await s.last(id)).items[EACH]!.map(one => one.state), ["checking", "stopped"]);
  await s.call(w.start, { id: mine }); await s.settled(); await s.call(w.autoClose, { id: mine });
  assert.equal((await s.last(mine)).run.state, "waiting");
});

test("a run cut off by this computer stopping is found when it starts again, told once, and what had called something is for the person to check", async () => {
  const store = memoryWorkflowsStore(), platform = autoPlatform(), cut = world({ store, platform, add: () => new Promise<void>(() => {}) });
  const { workflow_id: id } = await made(cut); await cut.open(id); cut.people("1");
  await cut.call(w.autoWake, { entry_key: `start:${id}`, due_at: new Date().toISOString() }, plugin);
  while (!store.items((await cut.runs(id))[0]!.run_id, EACH)[0]?.steps.some(step => step.attempted_at)) await new Promise(resolve => setImmediate(resolve));
  assert.ok(platform.times.has("overview:refresh"), "somebody comes to look");
  const s = world({ store, platform });
  for (let n = 0; n < 2; n++) await s.call(w.autoWake, { entry_key: "overview:refresh", due_at: new Date().toISOString() }, plugin);
  assert.deepEqual([(await s.get(id)).auto?.note?.kind, new Set(platform.notices.map(notice => notice.key)).size, (await s.last(id)).items[EACH]![0]!.state, s.added], ["cut", 1, "checking", []]);
});

test("work with tools that the person had begun when this computer stopped is left for their next press, which goes on in the same conversation", async () => {
  for (const stood of ["running", "waiting"] as const) {
    const store = memoryWorkflowsStore(), platform = autoPlatform(), work = { step_id: "step-work1", type: "ai", how: "work", instructions: "去问问", uses: [{ step: EACH, path: "item.name" }] };
    const begun = Promise.withResolvers<void>(); let looks = 0, state: "waiting" | "succeeded" = "waiting";
    // As the Host has it: a conversation is opened by the person alone.
    const conversations = (s: ReturnType<typeof world>, opened: string[], read: () => Promise<{ state: "running" | "waiting" | "succeeded"; reply: string | null }>) =>
      agentsOf(s.service, { start: async () => { opened.push("work"); return { id: `work-${opened.length}` }; }, read });
    const cut = world({ store, platform }), before: string[] = [];
    conversations(cut, before, async () => { if (looks++ || stood === "running") { begun.resolve(); await new Promise<void>(() => {}); } return { state: "waiting", reply: null }; });
    const { workflow_id: id } = await made(cut, flow(work, letter)); await cut.open(id); cut.people("1", "2"); await cut.due(id);
    const { run_id } = (await cut.last(id)).run;
    await cut.call(w.answer, { id: run_id, step: "step-work1", item: "1", answer: "again" } as never);
    await begun.promise;

    const s = world({ store, platform }), after: string[] = [];
    conversations(s, after, async () => ({ state, reply: state === "succeeded" ? "问好了" : null }));
    // The rest goes on as the workflow, which can neither read that conversation nor take it for failed.
    await s.call(w.answer, { id: run_id, step: "step-work1", item: "2", answer: "skip" } as never); await s.settled();
    const one = async () => (await s.last(id)).items[EACH]![0]!.steps[0]!;
    assert.deepEqual([(await one()).state, (await one()).conversation], ["held", "work-1"], stood);
    state = "succeeded";
    await s.call(w.answer, { id: run_id, step: "step-work1", item: "1", answer: "again" } as never); await s.settled();
    assert.deepEqual([before, after, (await one()).state, (await s.last(id)).items[EACH]![0]!.steps[1]!.state], [["work"], [], "done", "waiting"], `${stood}: the same conversation, and what comes after it`);
  }
});

test("An edit begun before the first approval is checked against the new grant at commit", async t => {
  const s = world(), { workflow_id: id } = await made(s);
  await s.open(id);
  // The edit's initial read sees no grant. Its write sees the one approved in between.
  t.mock.method(s.store, "auto", () => undefined, { times: 1 });
  await s.call(w.update, { id, steps: flow(add(), letter) } as never);
  const { auto } = await s.get(id);
  assert.equal(auto?.on, false);
  assert.deepEqual(auto?.added?.map(item => item.title), ["信箱 · 发信"]);
  assert.equal(s.platform.times.has(`start:${id}`), false);
});

test("two windows save at once, one more thing to do and another time: what is saved last is weighed with what the other left", async () => {
  const s = world(), { workflow_id: id } = await made(s); await s.open(id);
  await Promise.all([s.call(w.update, { id, steps: flow(add(), letter) } as never), s.call(w.update, { id, start: { time: { ...time.time, time: "10:00" } } } as never)]);
  const { workflow, auto } = await s.get(id);
  assert.deepEqual([(workflow.steps[1] as { steps: readonly unknown[] }).steps.length, workflow.start?.time?.time, auto?.on, auto?.added?.length], [2, "10:00", false, 1]);
});

test("S-unattended-work the commands a workflow starts and carries on with by itself answer nobody else", async () => {
  const s = world(); s.people("1");
  const { workflow_id: id } = await made(s); await s.open(id);
  const other = { ...base, actor_id: "workflow:x", principal: { kind: "workflow", workflow_id: "x" }, audience: "workflow" } as never as ActionCallContext;
  for (const caller of [person, assistant, plugin, other]) await assert.rejects(s.call(w.begin, { id, by: { kind: "time", at: new Date().toISOString() } }, caller), (error: ActionError) => ["actions.forbidden", "actions.not_found", "actions.dependency_missing", "actions.unavailable"].includes(error.code), JSON.stringify(caller.principal));
  assert.deepEqual(await s.runs(id), []);
});

test("a run that began by itself stops with another computer's change, and with the permission taken back in Settings; the next time does not wait for it", async () => {
  for (const how of ["synced", "taken"] as const) {
    const s = world(), { workflow_id: id } = await made(s, flow(letter));
    await s.open(id); s.people("1"); await s.due(id);
    assert.equal((await s.last(id)).run.state, "waiting");
    if (how === "taken") s.platform.grants.delete(id);
    else {
      s.platform.times.delete("overview:refresh");
      s.sync("workflow", { workflow_id: id, title: "另一台改的" });
      assert.equal(s.platform.times.has("overview:refresh"), true, "the plugin is woken to give its times and its permission back");
    }
    const { on, note, taken } = (await s.get(id)).auto!, { run, items } = await s.last(id);
    assert.deepEqual([on, note && "by" in note ? note.by : undefined, taken, run.state, items[EACH]!.map(one => one.state)], [false, how === "synced" ? "computer" : undefined, how === "taken" || undefined, "stopped", ["stopped"]], how);
    // The plugin is woken, or starts again: nothing stays registered or granted.
    await s.call(w.autoWake, { entry_key: "overview:refresh", due_at: new Date().toISOString() }, plugin); await s.settled();
    assert.deepEqual([s.platform.times.has(`start:${id}`), await s.upcoming(), s.platform.grants.has(id), s.store.openRuns(id)], [false, [], false, []], how);
    assert.ok(s.platform.settled.includes(id), `${how}: nothing waits any more, and nothing says that it does`);
    await s.open(id); s.people("1", "2"); await s.due(id);
    assert.deepEqual([(await s.runs(id)).length, (await s.last(id)).items[EACH]!.map(one => one.id)], [2, ["1", "2"]], `${how}: turned on again it begins anew`);
  }
});

/** How many times and objects it waits for, beside the platform's own entry that looks after a run under way. */
const waits = (s: ReturnType<typeof world>) => [...s.platform.times.keys()].filter(key => key.startsWith("start:") || key.startsWith("watch:")).length;
const SIGNUPS = { owner: FORM, kind: "form", id: "signups", title: "报名表" };
/** The platform says that what a workflow watches changed: by which runs of this plugin, by whom those set off, and whether by anyone else. */
const changed = async (s: ReturnType<typeof world>, id: string, change: { works?: string[]; led?: string[]; others?: boolean; gone?: true }, at = nextTime()) => {
  await s.call(w.autoWake, { entry_key: `watch:${id}`, due_at: at, change: { works: change.works ?? [], led: change.led ?? [], others: change.others ?? false, ...(change.gone ? { gone: true } : {}) } } as never, plugin); await s.settled();
};

test("an object it watches changed: it starts once for that, never for what it changed itself, and is asked about again when it is to watch another", async () => {
  const s = world(), { workflow_id: id } = await made(s, flow(), { watch: SIGNUPS });
  await changed(s, id, { others: true });
  assert.deepEqual([await s.runs(id), waits(s)], [[], 0], "not before it is turned on");
  await s.open(id);
  assert.deepEqual([...s.platform.times].filter(([key]) => key !== "overview:refresh"), [[`watch:${id}`, { subject: { plugin_uuid: FORM, kind: "form", id: "signups" } }]]);
  s.people("1");
  await changed(s, id, { others: true }, "2026-12-24T01:00:00.000Z");
  const run = await s.last(id);
  assert.deepEqual([run.run.by, run.run.state, s.added, s.as], [{ kind: "change", at: "2026-12-24T01:00:00.000Z" }, "done", ["人1"], ["workflow"]]);
  await changed(s, id, { works: [run.run.run_id] });
  assert.equal((await s.runs(id)).length, 1, "what it did itself is no change to start for");
  await changed(s, id, { works: [run.run.run_id], others: true });
  assert.equal((await s.runs(id)).length, 2, "the person changed it as well");
  const update = (start: object | null) => s.call(w.update, { id, start } as never), auto = async () => (await s.get(id)).auto!;
  await update({ watch: SIGNUPS, ...time });
  assert.deepEqual([(await auto()).on, (await auto()).added?.map(one => one.title), waits(s)], [false, ["按计划时间启动"], 0], "one more way to start");
  await update({ watch: { ...SIGNUPS, id: "other", title: "候补表" } });
  assert.deepEqual([(await auto()).on, (await auto()).added?.map(one => one.title)], [false, ["当「候补表」变化时启动"]]);
  await update({ watch: SIGNUPS });
  assert.deepEqual([(await auto()).on, waits(s)], [true, 1]);
});

test("two workflows that set each other off stop at the second turn and say so; a change that came while a run was not over is taken up once after it", async () => {
  const s = world(), { workflow_id: a } = await made(s, flow(), { watch: SIGNUPS }), { workflow_id: b } = await made(s, flow(), { watch: { ...SIGNUPS, id: "tidy" } });
  await s.open(a); await s.open(b);
  await changed(s, a, { others: true }); const first = (await s.last(a)).run.run_id;
  await changed(s, b, { works: [first] }); const second = await s.last(b);
  assert.deepEqual(second.run.by && "from" in second.run.by && second.run.by.from, [first]);
  await changed(s, a, { works: [second.run.run_id] });
  const stopped = (await s.get(a)).auto!;
  assert.deepEqual([(await s.runs(a)).length, stopped.on, stopped.note?.kind, (stopped.note as { workflow_id?: string }).workflow_id], [1, false, "loop", b]);
  const listed = (await s.call(w.list, {})).items;
  assert.deepEqual([listed.find(one => one.workflow_id === a)!.turned_off, listed.find(one => one.workflow_id === b)!.turned_off], [true, undefined], "its line in the list says so");
  assert.deepEqual(s.platform.notices.map(notice => [notice.channel_id, notice.open?.id, (notice.body as { key: string }).key]), [["off", a, "workflows.start.loop"]], "and the person is told once");
  await s.open(a);
  assert.deepEqual([(await s.call(w.list, {})).items.find(one => one.workflow_id === a)!.turned_off, s.platform.settled.includes(a)], [undefined, true]);

  const own = world(), { workflow_id: id } = await made(own, flow(letter), { watch: SIGNUPS });
  await own.open(id); own.people("1");
  await changed(own, id, { others: true }); const stands = await own.last(id);
  own.people("1", "2");
  await changed(own, id, { others: true }); await changed(own, id, { others: true });
  assert.deepEqual([(await own.runs(id)).length, (await own.get(id)).auto?.owes], [1, true]);
  await own.call(w.answer, { id: stands.run.run_id, step: LETTER, item: "1", answer: "skip" }); await own.settled();
  const next = await own.last(id);
  assert.deepEqual([(await own.runs(id)).length, next.items[EACH]?.map(one => one.id), (await own.get(id)).auto?.owes], [2, ["2"], undefined], "one more run, for all that changed");
});

test("R-46 a change owed to a workflow waits as well while the person holds everything back, and is taken up once that is over", async () => {
  const s = world(), { workflow_id: id } = await made(s, flow(letter), { watch: SIGNUPS });
  await s.open(id); s.people("1");
  await changed(s, id, { others: true }); const stands = await s.last(id);
  s.people("1", "2");
  await changed(s, id, { others: true });
  s.platform.held = new Date(Date.now() + 3_600_000).toISOString();
  await s.call(w.answer, { id: stands.run.run_id, step: LETTER, item: "1", answer: "skip" }); await s.settled();
  assert.deepEqual([(await s.runs(id)).length, (await s.get(id)).auto?.owes, s.platform.times.has(`owed:${id}`)], [1, true, true]);
  delete s.platform.held;
  await s.call(w.autoWake, { entry_key: `owed:${id}`, due_at: new Date().toISOString() }, plugin); await s.settled();
  assert.deepEqual([(await s.runs(id)).length, (await s.get(id)).auto?.owes, s.platform.times.has(`owed:${id}`)], [2, undefined, false]);
});

test("another plugin that changes what it watches because of what it did is a round without end: it stops at once and says so; set off by another workflow, or changed by the person as well, it starts", async () => {
  const s = world(), { workflow_id: a } = await made(s, flow(), { watch: SIGNUPS }), { workflow_id: b } = await made(s, flow(), { watch: SIGNUPS });
  await s.open(a); await s.open(b);
  await changed(s, a, { others: true }); const first = (await s.last(a)).run.run_id;
  await changed(s, a, { led: [first], others: true });
  assert.deepEqual([(await s.runs(a)).length, (await s.get(a)).auto!.on], [2, true], "the person changed it too");
  await changed(s, b, { led: [first] }); const second = (await s.last(b)).run;
  assert.deepEqual([second.by && "from" in second.by && second.by.from, (await s.get(b)).auto!.on], [[first], true], "not a round for this one");
  await changed(s, a, { led: [first] });
  const { on, note } = (await s.get(a)).auto!;
  assert.deepEqual([(await s.runs(a)).length, on, note?.kind, (note as { workflow_id?: string }).workflow_id], [2, false, "loop", undefined], "which plugin it was is not told");
  assert.deepEqual(s.platform.notices.map(notice => [notice.channel_id, notice.open?.id, (notice.body as { key: string }).key]), [["off", a, "workflows.auto.notice.off-loop"]]);
  // What the other workflow did by then counts too, though a plugin stood between.
  await s.open(a);
  await changed(s, a, { led: [second.run_id] });
  assert.deepEqual([(await s.runs(a)).length, (await s.get(a)).auto!.note?.kind], [2, "loop"]);
});

test("whoever refuses a step says that it is the person's to do; whatever the words, it waits for their press and is done as them", async () => {
  let refuses: string | undefined = "ask_person";
  const once = [{ step_id: ADD, type: "ability", title: "加一行", group: "报名表", action: { capability_id: "list.add", provider_id: FORM }, input: { name: { value: "一行" } } }] as never;
  const s = world({ add: async () => { if (refuses) throw new ActionError("actions.forbidden", "Not with nobody there", { text_key: "common.error.forbidden", ...(refuses === "ask_person" ? { recovery: "ask_person" as const } : {}) }); } });
  const { workflow_id: id } = await made(s, once);
  await s.open(id); await s.due(id);
  const stands = await s.last(id);
  assert.deepEqual([stands.run.state, stands.run.steps[0]!.state, stands.run.steps[0]!.press, s.added], ["held", "failed", true, []]);
  refuses = undefined;
  await s.call(w.answer, { id: stands.run.run_id, step: ADD, answer: "again" }); await s.settled();
  const done = await s.last(id);
  assert.deepEqual([done.run.state, done.run.steps[0]!.press, s.as], ["done", undefined, ["human"]]);
  // The same words without that are a failure: trying it again is the workflow's own doing.
  refuses = "no";
  await s.due(id, "2027-01-01T01:00:00.000Z");
  const failed = await s.last(id);
  assert.deepEqual([failed.run.steps[0]!.state, failed.run.steps[0]!.press], ["failed", undefined]);
  refuses = undefined;
  await s.call(w.answer, { id: failed.run.run_id, step: ADD, answer: "again" }); await s.settled();
  assert.deepEqual([(await s.last(id)).run.state, s.as], ["done", ["human", "workflow"]]);
});

test("a change that came while the last step waited for the person is taken up once they sent it, read it, or had the work with tools done", async () => {
  const looks = { step_id: "step-look1", type: "review", uses: [{ step: READ, path: "items" }] }, sends = { ...letter, input: { to: { value: "小林" } } };
  const works = { step_id: "step-work1", type: "ai", how: "work", instructions: "去问问", uses: [{ step: READ, path: "items" }] };
  for (const last of [sends, looks, works]) {
    const s = world();
    helper(s, []); s.people("1");
    const { workflow_id: id } = await made(s, [read, last] as never, { watch: SIGNUPS });
    await s.open(id);
    await changed(s, id, { others: true });
    const { run } = await s.last(id), send = run.steps[1]!.send;
    await changed(s, id, { others: true });
    assert.deepEqual([run.steps[1]!.state, (await s.runs(id)).length, (await s.get(id)).auto?.owes], [last === works ? "failed" : "waiting", 1, true]);
    if (send) await s.decide(w.send as never, { id: run.run_id, step: LETTER, version: send.version, action: send.action, input: send.input });
    else await s.call(w.answer, { id: run.run_id, step: last.step_id, answer: last === works ? "again" : "read" });
    await s.settled();
    assert.deepEqual([(await s.call(w.run, { id: run.run_id })).run.state, (await s.runs(id)).length, (await s.last(id)).run.steps[1]!.state, (await s.get(id)).auto?.owes], ["done", 2, last === works ? "failed" : "waiting", undefined], last.step_id);
  }
});

test("what is owed is taken up also where it came at the very time of what started the last run, and a change is not taken for the time that came with it", async () => {
  const at = "2026-12-24T01:00:00.000Z", s = world(), { workflow_id: id } = await made(s, flow(letter), { watch: SIGNUPS, ...time }), owes = async () => (await s.get(id)).auto?.owes, count = async () => (await s.runs(id)).length;
  const skip = async (item: string) => { await s.call(w.answer, { id: (await s.last(id)).run.run_id, step: LETTER, item, answer: "skip" }); await s.settled(); };
  await s.open(id); s.people("1");
  await changed(s, id, { others: true }, at); s.people("2");
  await changed(s, id, { others: true }, at);
  assert.deepEqual([await count(), await owes()], [1, true]);
  await skip("1");
  assert.deepEqual([await count(), await owes()], [2, undefined], "the one that was owed");
  await skip("2");
  assert.equal(await count(), 2, "taken up once");
  await s.due(id, at);
  assert.equal(await count(), 3, "a time that came with a change is not that change");
  await s.due(id, at); await changed(s, id, { others: true }, at);
  assert.equal(await count(), 3, "handed over again, each starts nothing");
});

test("choosing another object, or none, ends what was said of the first and what was owed for it", async () => {
  const s = world(), { workflow_id: id } = await made(s, flow(letter), { watch: SIGNUPS, ...time }), auto = async () => (await s.get(id)).auto!, update = (start: object) => s.call(w.update, { id, start } as never);
  await s.open(id); s.people("1");
  await changed(s, id, { others: true }); const stands = (await s.last(id)).run.run_id;
  await changed(s, id, { works: ["none"], others: true });
  assert.equal((await auto()).owes, true);
  await update(time);
  assert.deepEqual([(await auto()).on, (await auto()).owes], [true, undefined]);
  await s.call(w.answer, { id: stands, step: LETTER, item: "1", answer: "skip" }); await s.settled();
  assert.equal((await s.runs(id)).length, 1, "nothing is owed for what it no longer watches");
  await update({ watch: SIGNUPS, ...time });
  await s.open(id); await changed(s, id, { others: true, gone: true });
  assert.equal((await auto()).note?.kind, "gone");
  await s.call(w.update, { id, title: "改个名字" } as never);
  assert.equal((await auto()).note?.kind, "gone", "a name says nothing about it");
  await update({ watch: { ...SIGNUPS, id: "other", title: "候补表" }, ...time });
  assert.deepEqual([(await auto()).on, (await auto()).note], [false, undefined]);
});

test("a run owed for several changes knows every run that made them, and that somebody else did when one was theirs", async () => {
  for (const others of [false, true]) {
    const s = world(), { workflow_id: a } = await made(s, flow(letter), { watch: SIGNUPS }), other = async () => { const { workflow_id } = await made(s, flow()); return (await s.call(w.start, { id: workflow_id })).run.run_id; };
    await s.open(a); s.people("1"); await changed(s, a, { others: true });
    const stands = (await s.last(a)).run.run_id, one = await other(), two = await other(); await s.settled();
    await changed(s, a, { works: [one], others }); await changed(s, a, { works: [two] });
    await s.call(w.answer, { id: stands, step: LETTER, item: "1", answer: "skip" }); await s.settled();
    const { by } = (await s.last(a)).run;
    assert.deepEqual([(await s.runs(a)).length, by && "from" in by ? by.from : undefined], [2, others ? undefined : [one, two]]);
  }
});

test("what cannot say which one changed is not something to turn it on for, whoever wrote it down", async () => {
  const s = world();
  for (const watch of [{ ...SIGNUPS, kind: "draft" }, { ...SIGNUPS, owner: POST }]) {
    const { workflow_id: id } = await made(s, flow(), { watch }, assistant);
    await assert.rejects(s.open(id), { code: "workflows.not_ready", text_key: "workflows.auto.error.cannot-watch" });
  }
});

test("what it watches was deleted: it is turned off and says why, and what it was doing by itself stops", async () => {
  const s = world(), { workflow_id: id } = await made(s, flow(letter), { watch: SIGNUPS });
  await s.open(id); s.people("1"); await changed(s, id, { others: true });
  await changed(s, id, { others: true, gone: true });
  const { on, note } = (await s.get(id)).auto!;
  assert.deepEqual([on, note?.kind, (await s.last(id)).run.state, s.platform.grants.has(id), waits(s)], [false, "gone", "stopped", false, 0]);
});

test("who uses a plugin: the step, the object it starts for, a role that may use it, and what a run has still to do, which its workflow's later edits and deletion do not hide", async () => {
  const s = world(), NOTES = "7e0a4b1c-52c1-4b0e-9a40-0f1f2f9c3d55", SHEETS = "7e0a4b1c-52c1-4b0e-9a40-0f1f2f9c3d56", ref = { kind: "personal", character_id: "keeper" } as const;
  const roles = { in_project: true, originals: [{ ref, title: "管报名的", state: "active", origin: null, use: { projects: 0, changed: 0 }, availability: { available: true }, action_tools: [add().action], skills: [{ source: { kind: "plugin", plugin_id: SHEETS }, skill_id: "tidy" }] }], members: [], plugin_roles: [],
    defaults: { personal: null, project: null }, effective: { kind: "assistant", source: "assistant" } };
  let readable = true;
  s.service.registerProvider({ provider: { provider_id: "system.characters", title: "角色", kind: "system" }, definitions: [characterRoleActions.list],
    handlers: [bindActionHandler(characterRoleActions.list, async () => { if (!readable) throw new ActionError("actions.forbidden", "no", { text_key: "common.error.forbidden" }); return roles as never; })] });
  const asked = async (input: ActionUsagesInput) => (await s.call(w.usages, input)).usages.map(({ usage_id, enabled, uses }) => [usage_id.replace(/^(run:)?[^:]+/u, "$1"), enabled, ...(uses ?? []).map(({ kind, id }) => `${kind} ${id}`)]);
  const hand = (role: object) => ({ step_id: "step-hand1", type: "ai", how: "work", instructions: "招呼一下", uses: [], role: { ref: role, title: "管报名的" } });
  const { workflow_id: id } = await made(s, flow(letter, hand(ref)), { watch: SIGNUPS });
  assert.deepEqual(await asked({ plugin_id: FORM }), [[":start", false, "object form"], [`:${READ}`, true, "action form.answers"], [":step-hand1", true, "action list.add"]], "what it watches does nothing until it is turned on");
  assert.deepEqual(await asked({ plugin_id: POST }), [[`:${LETTER}`, true, "action letters.send"]]);
  assert.deepEqual(await asked({ plugin_id: SHEETS }), [[":step-hand1", true, "skill tidy"]]);
  assert.deepEqual(await asked({ action: { capability_id: "list.add", provider_id: FORM } }), [[":step-hand1", true, "action list.add"]]);
  readable = false;
  assert.deepEqual((await asked({ plugin_id: FORM })).length, 2, "whoever may not read the roles still gets the rest");
  readable = true;

  // Pressed, it stops at its first letter: that step and the ones after it are still to come, the one before is behind it.
  s.people("1");
  await s.call(w.start, { id }); await s.settled();
  assert.equal((await s.last(id)).run.state, "waiting");
  assert.deepEqual((await asked({ plugin_id: POST })).map(([where]) => where), [`:${LETTER}`, `run::${LETTER}`]);
  assert.deepEqual((await asked({ plugin_id: FORM })).map(([where]) => where), [":start", `:${READ}`, ":step-hand1", "run::step-hand1"]);
  await s.call(w.update, { id, steps: [hand({ kind: "plugin", plugin_id: NOTES, role_id: "scribe" })] } as never);
  assert.deepEqual([await asked({ plugin_id: POST }), await asked({ plugin_id: NOTES })], [[[`run::${LETTER}`, true, "action letters.send"]], [[":step-hand1", true, "role scribe"]]]);
  const run = (await s.runs(id))[0]!.run_id;
  await s.call(w.delete, { id });
  assert.deepEqual([(await asked({ plugin_id: POST })).length, await asked({ plugin_id: NOTES })], [1, []]);
  await s.call(w.stop, { id: run });
  assert.deepEqual(await asked({ plugin_id: POST }), []);

  const watching = world(), { workflow_id: on } = await made(watching, flow(), { watch: SIGNUPS });
  await watching.open(on);
  assert.equal((await watching.call(w.usages, { plugin_id: FORM })).usages[0]!.enabled, true, "turned on, it starts by itself for that object");
});
