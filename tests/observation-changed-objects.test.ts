import assert from "node:assert/strict";
import test from "node:test";
import {
  type ActionCallContext, type ActionDefinition, bindActionHandler, changedObjects, defineArtifactContinueAction, defineArtifactPinAction, defineObjectCopyAction, defineObjectRemoveAction,
  definePlacementRelationAction, LOCAL_PERSON_ACTOR_ID,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { githubIntegrationManifest } from "@molis-ai/molis-work-integration-catalog";
import { noteChangedObjects } from "@molis-ai/molis-work-kernel";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
import { ASSISTANT_WORK_LINE_ACTIONS } from "../apps/local-host/dist/assistant/assistant-work-line.js";
import { observationHome, person } from "./fixtures/observation-home.js";
import { openTestHome } from "./fixtures/test-home.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

type Action = ActionDefinition["action"];
const command = (capability_id: string, action: Partial<Action> = {}): ActionDefinition => ({ capability_id, operation: "command", action: { title: capability_id, description: capability_id, kind: "operation", effect: "local_write",
  scope: "project", audiences: ["user"], permissions: ["notes:write"], subject_kinds: ["note"], input_schema: { type: "object", properties: { id: { type: "string" } } },
  output_schema: { type: "object", properties: { id: { type: "string" }, version: { type: "integer" } } }, ...action } as Action });
/** An object as `kind:id`, with `@version` when one is known. */
const said = (kind: string, id: string, version?: string | number) => `${kind}:${id}${version === undefined ? "" : `@${version}`}`;

test("122-3 a finished command names what it changed by its declaration, or by the platform's own shapes where one declaration cannot", () => {
  const of = (definition: ActionDefinition, input: unknown, output: unknown) => changedObjects(definition, input, output).map(({ subject, revision }) => said(subject.kind, subject.id, revision));
  const note = { kind: "note", id: "n1" }, plan = { kind: "plan", id: "p1" };
  const part = (role: "bind" | "release" | "create") => definePlacementRelationAction("holds", role, `plans.${role}`, { kinds: [], title: "", description: "", permissions: [] }) as ActionDefinition;
  const copy = defineObjectCopyAction("notes.copy", ["note", "folder"], "", []) as ActionDefinition, remove = defineObjectRemoveAction("notes.remove", ["note", "folder"], "", []) as ActionDefinition;
  const cases: [string, ActionDefinition, input: unknown, output: unknown, string[]][] = [
    ["what it made, with its version", command("a", { result_subject: { id: "note.id", revision: "note.rev" } }), {}, { note: { id: "n1", rev: 3 } }, ["note:n1@3"]],
    ["what it was asked about, when it answers with no version", command("b", { input_subject: { id: "note_id" } }), { note_id: "n1" }, { saved: true }, ["note:n1"]],
    ["what it deleted", command("c", { removes_subject: true }), { id: "n1" }, {}, ["note:n1"]],
    ["an answer about something else", command("d", { result_subject: false }), { id: "x" }, { id: "y" }, []],
    ["nothing of its own", command("e", { subject_kinds: [] }), { id: "x" }, { id: "y" }, []],
    ["what only reads", command("f", { effect: "read" }), { id: "n1" }, {}, []],
    ["a query", { ...command("g", { kind: "query" }), operation: "query" }, { id: "n1" }, { id: "n1" }, []],
    ["a new object from a saved version", defineArtifactContinueAction("notes.continue", "Note", [], { item_kind: "note", artifact_types: [] }) as ActionDefinition, {}, { open: { surface: "s", id: "n2", title: "" } }, ["note:n2"]],
    ["the version it fixed, not the object it fixed it of", defineArtifactPinAction("notes.pin", "note", "Note", []) as ActionDefinition, { subject_id: "n1" }, { artifact: { version_uuid: "v1" }, ordinal: 1, recovered: false }, ["artifact:v1"]],
    ["both ends of a relation", part("bind"), { subject: note, target: plan }, { targets: [plan] }, ["note:n1", "plan:p1"]],
    ["both ends of one taken away", part("release"), { subject: note, target: plan }, { targets: [] }, ["note:n1", "plan:p1"]],
    ["the target it made, first in the answer", part("create"), { subject: note, name: "New" }, { targets: [{ kind: "plan", id: "p9" }, plan] }, ["note:n1", "plan:p9"]],
    ["the copy, not what it was copied from", copy, { subject: note }, { subject: { kind: "note", id: "n2" }, project_id: "p", revision: "7" }, ["note:n2@7"]],
    ["what was carried away", remove, { subject: note, revision: "1" }, { subject: note, removed: true }, ["note:n1"]],
    ["what stayed", remove, { subject: note, revision: "1" }, { subject: note, removed: false }, []],
    ["both ends of a link between two of its kind", command("h", { result_subject: false }), { link_id: "l" }, { relation: { from_note_id: "n1", to_note_id: "n2" } }, ["note:n1", "note:n2"]],
    ["both ends of one it was asked to make", command("i", { input_subject: { id: "from_note_id" } }), { from_note_id: "n1", to_note_id: "n2" }, { link_id: "l" }, ["note:n1", "note:n2"]],
    ["a saved version", command("j", { subject_kinds: ["artifact"] }), {}, { version_uuid: "v1", artifact_id: "a1" }, ["artifact:v1"]],
    ["a plugin's own kept item, which is no saved version of the library", command("k", { subject_kinds: ["artifact"] }), {}, { artifact: { version_uuid: "v1" } }, []],
    ["what it only has to do with", command("l", { subject_kinds: [] }), { subject: plan }, {}, []],
    ["a message at an outside service, by its id there", githubIntegrationManifest.actions!.find(item => item.capability_id === "github.issue.comment")!, { owner: "o", repository: "r", number: 1, body: "Hi" }, { id: "2981" }, []],
    ["an object of another kind, put off", ASSISTANT_WORK_LINE_ACTIONS.putOff as ActionDefinition, { kind: "todo_item", id: "t1", title: "", until: "" }, { until: "" }, []],
  ];
  for (const [what, definition, input, output, expected] of cases) assert.deepEqual(of(definition, input, output), expected, what);
});

test("122-3 the record of a call names the objects its own plugin noted, each once, and none for a draft, a read, or a call that failed or was refused", async t => {
  const f = observationHome(t);
  const fail = Object.assign(new Error("no"), { code: "notes.refused" });
  const change = command("notes.change", { result_subject: { id: "id", revision: "version" } }), batch = command("notes.batch", { result_subject: false }), broken = command("notes.broken"), draft = command("notes.draft", { draft: true }), look = { ...command("notes.look", { kind: "query", effect: "read" }), operation: "query" as const };
  const notes = (...ids: string[]) => ids.map(id => ({ kind: "note", id })), left: (() => void)[] = [];
  f.service.registerProvider({ provider: { provider_id: "notes-install", title: "Notes", kind: "plugin", plugin_id: "notes", plugin_install_id: "notes-install", project_id: "p1" }, definitions: [change, batch, broken, draft, look], handlers: [
    bindActionHandler(change, () => { noteChangedObjects("notes-install", notes("n1", "n2")); return { id: "n1", version: 4 }; }),
    bindActionHandler(batch, async () => { await Promise.resolve(); noteChangedObjects("notes-install", [...notes("n1", "n2", "n1"), { kind: "note", id: 7 } as never, null as never]); noteChangedObjects("tasks-install", [{ kind: "task", id: "t1" }]);
      left.push(() => noteChangedObjects("notes-install", notes("late"))); return { id: "receipt" }; }),
    bindActionHandler(broken, () => { noteChangedObjects("notes-install", notes("n1")); throw fail; }),
    bindActionHandler(draft, () => { noteChangedObjects("notes-install", notes("n1")); return { id: "n1" }; }),
    bindActionHandler(look, () => { noteChangedObjects("notes-install", notes("n1")); return { id: "n1" }; }),
  ] });
  const call = (definition: ActionDefinition, caller = person({ permissions: ["notes:write"] })) => f.service.invoke(caller, { capability_id: definition.capability_id, provider_id: "notes-install" }, { id: "n1" });
  await call(change); await call(batch); await assert.rejects(call(broken), { code: "notes.refused" }); await call(draft); await call(look);
  await assert.rejects(call(change, person({ audience: "agent", principal: { kind: "assistant" } })), { code: "actions.forbidden" });
  for (const run of left) run();
  const records = await f.records({ fact: "action.call" });
  assert.deepEqual(records.map(record => [record.detail.action, record.outcome, record.subjects.slice(1).map(one => said(one.kind, one.id, one.version))]), [
    ["notes.change", "succeeded", ["note:n1@4", "note:n2"]],
    ["notes.batch", "succeeded", ["note:n1", "note:n2"]],
    ["notes.broken", "failed", []],
    ["notes.draft", "succeeded", []],
    ["notes.look", "succeeded", []],
    ["notes.change", "refused", []],
  ]);
  assert.deepEqual((await f.records({ subject: { kind: "note", id: "n2" } })).map(record => record.detail.action), ["notes.change", "notes.batch"], "what happened to one object is found by it");
});

test("122-3 through a real Host every kind of change leaves the object it was about on record", { timeout: 120_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Objects", [TODO_PLUGIN_ID, GOALS_PLUGIN_ID]);
  const client = home.host.actionClient(project.reference);
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  const views = await home.host.inspectActions(caller, project.reference), owner = { ...caller, user_action: { source: "web", conversation_ref: "web:objects", message_ref: "web:press" }, permissions: [...new Set(views.flatMap(view => view.action.permissions))] };
  const run = async <Out>(capability_id: string, input: object) => {
    const view = views.find(item => item.capability_id === capability_id);
    assert.ok(view, `${capability_id} is offered`);
    return await client.invoke(owner, { capability_id, provider_id: view.provider.provider_id }, input) as Out;
  };
  type Todo = { item: { id: string; revision: string } };
  const one = (await run<Todo>("todo.items.create", { title: "Bring the projector" })).item, two = (await run<Todo>("todo.items.create", { title: "Print the signs" })).item;
  await run("todo.items.batch", { ids: [one.id, two.id], change: { status: "doing" } });
  await run("todo.items.delete", { id: two.id });
  await run("mainline.holds.create", { subject: { kind: "todo_item", id: one.id }, name: "Open day" });
  const goal = async (title: string) => (await run<{ goal: { goal_id: string } }>("goals.create", { title, idempotency_key: title })).goal.goal_id;
  const from = await goal("Open the terrace"), to = await goal("Book the tent");
  const { relation_id } = await run<{ relation_id: string }>("goals.relations.add", { from_goal_id: from, to_goal_id: to, type: "depends_on", idempotency_key: "add" });
  await run("goals.relations.deactivate", { relation_id, idempotency_key: "drop" });

  const { records } = await typedActionClient(client).invoke(owner, observationActions.recordsQuery, { fact: "action.call", limit: 500 });
  const named = (action: string) => records.filter(record => record.detail.action === action).map(record => record.subjects.slice(1).map(({ kind, id }) => said(kind, id)).sort());
  assert.deepEqual(named("todo.items.create"), [[`todo_item:${one.id}`], [`todo_item:${two.id}`]]);
  assert.deepEqual(named("todo.items.batch"), [[`todo_item:${one.id}`, `todo_item:${two.id}`].sort()], "each object of a batch, as its plugin reported it where it wrote");
  assert.deepEqual(named("todo.items.delete"), [[`todo_item:${two.id}`]]);
  assert.deepEqual(named("goals.create"), [[`goal:${from}`], [`goal:${to}`]]);
  for (const action of ["goals.relations.add", "goals.relations.deactivate"]) assert.deepEqual(named(action), [[`goal:${from}`, `goal:${to}`].sort()], action);
  const [held] = named("mainline.holds.create");
  assert.ok(held?.includes(`todo_item:${one.id}`) && held.length === 2, "what was put away, and what it was put into");
});
