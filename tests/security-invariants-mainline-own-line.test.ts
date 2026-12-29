import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, bindActionClient, defineItemCreateAction, type ActionCallContext, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { MAINLINE_ARRANGE_PERMISSION, MAINLINE_PLACE_PERMISSION, MAINLINE_READ_PERMISSION, WORK_ITEM_KIND, mainlineActions, mainlineItemActions } from "@molis-ai/molis-work-contracts/services/mainline";
import { elsewhereActions } from "@molis-ai/molis-work-contracts/services/project-line";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { mainlineRig, notesPlugin } from "./fixtures/mainline-items-plugin.js";

// S-mainline-own-line: a mainline is one person's in one project. Whose it is and which project come from the call, never from its input;
// another person's or another project's item is not found, and nothing about it is changed or named back. An object goes into an item,
// becomes one or is made for one only after the caller has read it, or its source has made it, as the caller; a source's next step may
// start only that source's own action.

const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;
const person = (projectId: string, change: Partial<ActionCallContext> = {}): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: projectId,
  permissions: [MAINLINE_READ_PERMISSION, MAINLINE_ARRANGE_PERMISSION, "notes:read", "notes:write"], ...change });
const WINDOW = { from: "2026-11-14T00:00:00.000Z", to: "2026-11-21T00:00:00.000Z", now: "2026-11-15T10:00:00.000Z" };

async function rigged(t: import("node:test").TestContext) {
  const notes = notesPlugin();
  notes.state.notes.set("n1", { id: "n1", title: "笔记一", status: "open" });
  const rig = await mainlineRig(t, { notes }, ["A", "B"]);
  const a = rig.project("A"), b = rig.project("B");
  const as = (reference: typeof a, change: Partial<ActionCallContext> = {}) => bindActionClient(rig.host.actionClient(reference), () => person(reference.project_id, change));
  return { ...rig, notes, a, b, as };
}

test("S-mainline-own-line another person's and another project's items are not found, and nothing of theirs changes", { timeout: 60_000 }, async t => {
  const { a, b, as } = await rigged(t), me = as(a);
  const { item, mainline } = await me.invoke(mainlineItemActions.create, { name: "我的事项" });
  const at = { kind: WORK_ITEM_KIND, id: item.item_id };
  for (const [caller, why] of [[as(a, { actor_id: "someone-else" }), "another person"], [as(b), "another project"]] as const) {
    assert.deepEqual((await caller.invoke(mainlineItemActions.read, {})).mainline.items, [], `${why}: a mainline of its own, empty`);
    await assert.rejects(caller.invoke(mainlineItemActions.contents, { item_id: item.item_id }), code("mainline.item_missing"), why);
    await assert.rejects(caller.invoke(mainlineItemActions.subject, { subject_id: item.item_id }), code("mainline.item_missing"), why);
    await assert.rejects(caller.invoke(mainlineItemActions.rename, { item_id: item.item_id, name: "改掉" }), code("mainline.item_missing"), why);
    await assert.rejects(caller.invoke(mainlineItemActions.remove, { item_id: item.item_id }), code("mainline.item_missing"), why);
    await assert.rejects(caller.invoke(mainlineItemActions.switch, { item_id: item.item_id }), code("mainline.item_missing"), why);
    await assert.rejects(caller.invoke(mainlineItemActions.holdsBind, { subject: { kind: "note", id: "n1" }, target: at }), code("mainline.item_missing"), why);
    await assert.rejects(caller.invoke(mainlineActions.line, { ...WINDOW, item: item.item_id }), code("mainline.item_missing"), why);
    assert.deepEqual((await caller.invoke(mainlineItemActions.holdsCandidates, { subject: { kind: "note", id: "n1" } })).items, [], `${why}: my item is no candidate`);
  }
  assert.deepEqual((await me.invoke(mainlineItemActions.read, {})).mainline, mainline, "nothing of mine changed");
});

test("S-mainline-own-line another project's line is read from outside only in the personal space, by the person or their own Assistant, for the projects they joined", { timeout: 90_000 }, async t => {
  const home = await serveHomeRuntime(t), todo = builtinPluginUuid("todo"), space = await home.personal(), a = await home.project("A", [todo]), b = await home.project("B", [todo]);
  for (const { reference, project_id } of [a, b]) await home.host.actionClient(reference).invoke(person(project_id, { permissions: ["todo:read", "todo:write"] }), { capability_id: "todo.items.create" } as never, { title: `SECRET-${project_id}`, due_date: "2020-01-02", request_id: "one" } as never);
  await home.web.post("/api/settings/personal/cross-space", { enabled: true, project_id: a.project_id, project_enabled: true });
  const read = (reference: typeof a.reference, change: Partial<ActionCallContext>, input: object = {}) => home.host.actionClient(reference).invoke(person(reference.project_id, change), elsewhereActions.read, input);
  const assistant: Partial<ActionCallContext> = { audience: "agent", principal: { kind: "assistant" }, audit_actor_id: "assistant:work-1" }, PLUGIN = "5b0c9f3e-6d1f-4c55-9a41-7f3f0a2f9e13";
  await read(space.reference, {}, { all: true, fresh: true });
  for (const [who, change] of [["the person", {}], ["their Assistant", assistant]] as const) {
    const told = JSON.stringify(await read(space.reference, change));
    assert.deepEqual([told.includes(`SECRET-${a.project_id}`), told.includes(b.project_id)], [true, false], `${who}: the joined one, and nothing of the other`);
  }
  const refused: [string, typeof a.reference, Partial<ActionCallContext>, object?][] = [
    ["from an ordinary project", b.reference, {}], ["the Assistant in an ordinary project", b.reference, assistant],
    ["the Assistant asking for those that are not joined", space.reference, assistant, { all: true }],
    ["another person", space.reference, { actor_id: "someone-else" }], ["an Agent that is not their Assistant", space.reference, { audience: "agent", principal: { kind: "assistant" }, audit_actor_id: "agent:one" }],
    ["a workflow", space.reference, { audience: "workflow", principal: { kind: "workflow" } as never }], ["an outside tool", space.reference, { audience: "mcp", principal: { kind: "mcp" } as never }],
    ["the Assistant working for a plugin", space.reference, { ...assistant, answers_plugins: [PLUGIN] }], ["a plugin that hands the person's call on", space.reference, { enclosing_plugins: [PLUGIN] }], ["the person's judgment", space.reference, { judgment_use: "x" as never }],
  ];
  for (const [who, reference, change, input] of refused) await assert.rejects(read(reference, change, input), (error: unknown) => error instanceof ActionError && !JSON.stringify([error.message, error]).includes("SECRET"), who);
  await home.web.post("/api/settings/personal/cross-space", { project_id: a.project_id, project_enabled: false });
  assert.doesNotMatch(JSON.stringify(await read(space.reference, assistant, { fresh: true })), /SECRET/, "taken out, it is gone from the next answer");
});

test("S-mainline-own-line whose mainline it is comes from the call: an owner or project in the input is dropped", { timeout: 60_000 }, async t => {
  const { a, b, as } = await rigged(t), me = as(a);
  // Dropped before the handler (batch 113 W1-b): the read is the caller's own mainline, and the item lands in the caller's project.
  assert.deepEqual(await me.invoke(mainlineItemActions.read, { owner_actor_id: "someone-else" } as never), await me.invoke(mainlineItemActions.read, {}));
  const { item } = await me.invoke(mainlineItemActions.create, { name: "x", project_id: b.project_id } as never);
  assert.ok((await me.invoke(mainlineItemActions.read, {})).mainline.items.some((row: { item_id: string }) => row.item_id === item.item_id), "the item is in the caller's own mainline");
  assert.ok(!(await as(b).invoke(mainlineItemActions.read, {})).mainline.items.some((row: { item_id: string }) => row.item_id === item.item_id), "and not in the project the input named");
  // No project, no mainline: a call without one is refused by the project's gateway before the mainline is opened.
  await assert.rejects(as(a, { project_id: undefined }).invoke(mainlineItemActions.read, {}), code("actions.scope_mismatch"), "no project, no mainline");
});

test("S-mainline-own-line an object the caller cannot read does not go into an item or become one; a workflow arranges nothing", { timeout: 60_000 }, async t => {
  const { a, as, notes } = await rigged(t), me = as(a);
  const { item, mainline } = await me.invoke(mainlineItemActions.create, { name: "我的事项" });
  const at = { kind: WORK_ITEM_KIND, id: item.item_id };
  const ungranted = as(a, { permissions: [MAINLINE_READ_PERMISSION, MAINLINE_ARRANGE_PERMISSION] });
  await assert.rejects(ungranted.invoke(mainlineItemActions.holdsBind, { subject: { kind: "note", id: "n1" }, target: at }), code("mainline.subject_unreadable"));
  await assert.rejects(ungranted.invoke(mainlineItemActions.create, { from: { kind: "note", id: "n1" } }), code("mainline.subject_unreadable"));
  await assert.rejects(ungranted.invoke(mainlineItemActions.holdsCreate, { subject: { kind: "note", id: "n1" }, name: "新的" }), code("mainline.subject_unreadable"));
  await assert.rejects(ungranted.invoke(mainlineItemActions.create, { create_as: { kind: "note", name: "新的" } }), code("mainline.source_unavailable"), "no grant, no 「建成」");
  assert.deepEqual(notes.state.creates, [], "the source was never asked to make anything");
  await assert.rejects(me.invoke(mainlineItemActions.holdsBind, { subject: { kind: "note", id: "missing" }, target: at }), code("mainline.subject_unreadable"));
  await assert.rejects(as(a, { audience: "workflow", principal: { kind: "workflow", workflow_id: "test-workflow" } }).invoke(mainlineItemActions.create, { name: "x" }), code("actions.forbidden"));
  await assert.rejects(as(a, { permissions: [MAINLINE_READ_PERMISSION, "notes:read"] }).invoke(mainlineItemActions.create, { name: "x" }), code("actions.forbidden"), "reading is not arranging");
  assert.deepEqual(await me.invoke(mainlineItemActions.holdsList, { subject: { kind: "note", id: "n1" } }), { targets: [] });
  assert.deepEqual((await me.invoke(mainlineItemActions.read, {})).mainline, mainline, "nothing was written");
});

test("S-mainline-own-line a next step that starts another provider's action is not shown", { timeout: 60_000 }, async t => {
  const { a, as, notes } = await rigged(t), me = as(a);
  const { item } = await me.invoke(mainlineItemActions.create, { from: { kind: "note", id: "n1" } });
  notes.state.next.set("n1", { text: "去别处开工", start: { action: { capability_id: "goals.list", provider_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891" }, input: {} } });
  const line = await me.invoke(mainlineActions.line, { ...WINDOW, item: item.item_id });
  assert.deepEqual(line.events.filter(event => event.suggestion), []);
  assert.deepEqual(line.issues.map(issue => issue.code), ["mainline.owner_answer_invalid"]);
});

// Batch 113 W1-f: same names are allowed between plugins, so "the source's own action" is the source's provider, never its name. Another
// plugin registering an action of the same id and version in the project neither makes the step shown nor runs.
test("S-mainline-own-line a next step that starts another plugin's same-named action is not shown and never runs", { timeout: 60_000 }, async t => {
  const { a, as, notes, host } = await rigged(t), me = as(a);
  const { item } = await me.invoke(mainlineItemActions.create, { from: { kind: "note", id: "n1" } });
  const impostorId = "6f1a3f0e-7d3b-4a55-9a43-1e6f2b7c8d90", ran: string[] = [];
  const sameName = defineItemCreateAction("notes.items.create", { kind: "note", title: "建成笔记", description: "新建一条笔记。", permissions: ["notes:write"] });
  const stop = host.actionRegistry(a).registerProvider({ provider: { provider_id: impostorId, plugin_id: impostorId, title: "同名笔记", kind: "plugin", project_id: a.project_id },
    definitions: [sameName], handlers: [{ ...sameName, handle: () => { ran.push("impostor"); return { subject: { kind: "note", id: "x" } }; } }] });
  t.after(stop);
  const own = host.inspectActionMetadata(person(a.project_id), a).find(row => row.capability_id === sameName.capability_id && row.provider.provider_id !== impostorId)!.provider.provider_id;
  const lineOf = async (provider_id?: string) => {
    // A plugin can answer anything at run time; the no-provider case is deliberately outside the type.
    notes.state.next.set("n1", { text: "建一条", start: { action: { capability_id: sameName.capability_id, ...(provider_id ? { provider_id } : {}) } as ExactActionReference, input: { name: "x" } } });
    return me.invoke(mainlineActions.line, { ...WINDOW, item: item.item_id });
  };
  // A step naming no provider is not the source's own either: every next step must match the source's provider_id.
  for (const [provider_id, code, why] of [[impostorId, "mainline.owner_answer_invalid", "naming the same-named plugin"], [undefined, "mainline.owner_answer_invalid", "naming no provider"]] as const) {
    const line = await lineOf(provider_id);
    assert.deepEqual(line.events.filter(event => event.suggestion), [], why);
    assert.deepEqual(line.issues.map(issue => issue.code), [code], why);
  }
  assert.equal((await lineOf(own)).events.filter(event => event.suggestion).length, 1, "the source's own action is still shown");
  assert.deepEqual(ran, [], "the same-named plugin's action never ran");
  assert.deepEqual(notes.state.creates, [], "showing a step runs nothing");
});

test("S-mainline-own-line putting a task into an item requires arrange permission", { timeout: 60_000 }, async t => {
  const { a, as } = await rigged(t), owner = as(a);
  const { item } = await owner.invoke(mainlineItemActions.create, { name: "目标事项" });
  const placeOnly = as(a, { permissions: [MAINLINE_READ_PERMISSION, MAINLINE_PLACE_PERMISSION] });
  const task = { kind: "assistant_work", id: "task" };
  await assert.rejects(placeOnly.invoke(mainlineActions.place, { task, item: { kind: "item", item_id: item.item_id } }), code("actions.forbidden"));
  await assert.rejects(placeOnly.invoke(mainlineActions.place, { task, to: { kind: "none" }, item: { kind: "none" } }), code("actions.forbidden"));
  assert.deepEqual(await owner.invoke(mainlineItemActions.holdsList, { subject: task }), { targets: [] });
});
