import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { datasetManifest } from "@molis-ai/molis-work-plugin-dataset";
import { formActions, formManifest } from "@molis-ai/molis-work-plugin-form";
import { pagesManifest } from "@molis-ai/molis-work-plugin-pages";
import { pptManifest } from "@molis-ai/molis-work-plugin-ppt";
import { createRiskPlugin, RISK_WRITE } from "@molis-ai/molis-work-plugin-risk";
import { scheduleActions } from "@molis-ai/molis-work-plugin-schedule";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { createTodoActionHandlers, TODO_ACTION_PERMISSIONS, todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { createRiskActionHandlers } from "../plugins/native/risk/dist/actions.js";
import { RiskStore } from "../plugins/native/risk/dist/store.js";
import { datasetTestPorts } from "./fixtures/dataset-actions.js";
import { formTestPorts } from "./fixtures/form-actions.js";
import { pagesTestPorts } from "./fixtures/pages-actions.js";
import { openDatasetStore, openFormStore, openPagesStore, openPptStore, openTodoStore } from "./fixtures/plugin-home-stores.js";
import { ownerSyncFixture } from "./fixtures/plugin-sync-stores.js";
import { pptTestPorts } from "./fixtures/ppt-actions.js";
import { roundMade } from "./fixtures/round-made.js";
import { scheduleBench, weekly } from "./fixtures/schedule-bench.js";

/**
 * What a turn says it made comes from what the action declares (`changeOf`), so each plugin's own actions run here and the round keeps their
 * answers: a creation entry's object is created, a changed one updated, and a deletion, a snapshot or a run says neither. A create that is no
 * creation entry (`intake`) says neither too: its object is listed, not said to be new (decided by the person, 2026-12-23).
 */
type Made = readonly [change: "created" | "updated" | null, id: string] | null;
const said = (made: ReturnType<typeof roundMade>): Made => made ? [made.change ?? null, made.subject.id] : null;

/** Calls the plugin's actions as its Manifest declares them, and says what the round keeps of each. */
function rounds(actions: readonly ActionDefinition[], invoke: (definition: ActionDefinition, input: object) => Promise<unknown>) {
  return async (capability_id: string, input: object): Promise<{ made: Made; output: any }> => {
    const definition = actions.find(item => item.capability_id === capability_id);
    assert.ok(definition, `${capability_id} is declared`);
    const output = await invoke(definition, input);
    return { made: said(roundMade(definition, input, output)), output };
  };
}
function library<S extends { close(): void }>(t: TestContext, open: (home: string) => S): S {
  const home = mkdtempSync(join(tmpdir(), "made-")), store = open(home);
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  return store;
}
const person = (permissions: readonly string[]) => () => ({ actor_id: "web-user", project_id: "a", audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions });

test("134-3 a table is said to be updated by an edit, not by a snapshot or a deletion", async t => {
  const { actions } = datasetTestPorts(library(t, home => openDatasetStore(home, "a")), "a");
  const round = rounds(datasetManifest.actions!, (definition, input) => actions.invoke(definition, input));
  assert.equal((await round("dataset.content.create", { title: "Blank" })).made?.[0], "created");
  const made = await round("dataset.create", { title: "Supplies" }), id = made.output.dataset.id as string, updated = ["updated", id], neither = [null, id];
  assert.deepEqual(made.made, neither, "no creation entry, so it is not said to be new");
  assert.deepEqual((await round("dataset.update", { id, columns: [{ id: "name", name: "Name", type: "text" }] })).made, updated);
  const appended = await round("dataset.rows.append", { id, rows: [{ cells: { name: "Tape" } }] });
  assert.deepEqual(appended.made, updated);
  assert.deepEqual((await round("dataset.edit", { id, read_version: appended.output.dataset.version, title: "Office supplies" })).made, updated);
  assert.deepEqual((await round("dataset.columns.add", { id, prompt: "Shelf" })).made, updated);
  assert.deepEqual((await round("dataset.import", { id, csv: "Name\nGlue" })).made, updated);
  const snapshot = await round("dataset.snapshot", { id });
  assert.deepEqual(snapshot.made, neither);
  assert.deepEqual((await round("dataset.rollback", { id, version_id: snapshot.output.version.id })).made, updated);
  assert.deepEqual((await round("dataset.delete", { id })).made, neither);
});

test("134-3 a form is said to be updated by an edit, not by an answer to it or a deletion", async t => {
  const { actions } = formTestPorts(library(t, home => openFormStore(home, "a")), "a");
  const round = rounds(formManifest.actions!, (definition, input) => actions.invoke(definition, input));
  assert.equal((await round("form.content.create", { title: "Blank" })).made?.[0], "created");
  const id = (await round("form.create", { title: "Lunch" })).output.form.id as string, updated = ["updated", id], neither = [null, id];
  assert.deepEqual((await round("form.update", { id, questions: [{ id: "dish", type: "text", title: "Dish" }] })).made, updated);
  assert.deepEqual((await round("form.questions.add", { id, prompt: "Drink" })).made, updated);
  assert.deepEqual((await round("form.publish", { id })).made, updated);
  assert.deepEqual((await round("form.submit", { id, answers: { dish: "Noodles" } })).made, neither, "the answer is about the form, which stays as it was");
  assert.deepEqual((await round("form.close", { id })).made, updated);
  assert.deepEqual((await round("form.delete", { id })).made, neither);
  // Drafting with a model: questions were added, or it asked the person first and the form is untouched.
  const form = { id: "f1", version: 4, title: "Lunch" };
  assert.deepEqual(said(roundMade(formActions.draft, { id: "f1" }, { status: "done", form })), ["updated", "f1"]);
  assert.equal(roundMade(formActions.draft, { id: "f1" }, { status: "needs_input", interaction: {} }), undefined);
});

test("134-3 a deck is said to be updated by an edit, not by a deletion", async t => {
  const { actions } = pptTestPorts(library(t, home => openPptStore(home, "a")), "a");
  const round = rounds(pptManifest.actions!, (definition, input) => actions.invoke(definition, input));
  assert.equal((await round("ppt.content.create", { title: "Blank" })).made?.[0], "created");
  const { id, slides: [slide] } = (await round("ppt.create", { title: "Review" })).output.presentation, updated = ["updated", id];
  assert.deepEqual((await round("ppt.update", { id, title: "Quarter review" })).made, updated);
  const data_base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  assert.deepEqual((await round("ppt.images.add", { id, slide_id: slide.id, data_base64, alt: "A dot" })).made, updated);
  assert.deepEqual((await round("ppt.delete", { id })).made, [null, id]);
});

test("134-3 a to-do is created and updated, and stays as it was when its reminder is put away or it is deleted", async t => {
  const store = library(t, home => openTodoStore(home, () => new Date("2026-09-28T10:30:00+08:00"), "a")), service = new ActionService();
  service.registerProvider({ provider: { provider_id: todoManifest.plugin_uuid, title: "Todo", kind: "plugin" }, definitions: todoManifest.actions!,
    handlers: createTodoActionHandlers({ ...ownPartitionStores(run => run(store)), today: () => "2026-09-28" }) });
  const client = bindActionClient(service, person(TODO_ACTION_PERMISSIONS));
  const round = rounds(todoManifest.actions!, (definition, input) => client.invoke(definition, input));
  const made = await round("todo.items.create", { title: "Send the plan", remind_at: "2026-09-28T09:00:00+08:00" }), { id, remind_at } = made.output.item;
  assert.deepEqual(made.made, ["created", id]);
  assert.deepEqual((await round("todo.items.update", { id, title: "Send the plan to Lee" })).made, ["updated", id]);
  assert.deepEqual((await round("todo.reminders.acknowledge", { id, remind_at })).made, [null, id]);
  assert.deepEqual((await round("todo.items.status", { id, status: "done" })).made, ["updated", id]);
  assert.deepEqual((await round("todo.items.delete", { id })).made, [null, id]);
});

test("134-3 a document and a folder are said to be updated by an edit, not by a deletion or by being put back", async t => {
  const { actions } = pagesTestPorts(library(t, home => openPagesStore(home, "a")), "a");
  const round = rounds(pagesManifest.actions!, (definition, input) => actions.invoke(definition, input));
  const made = await round("pages.create", { title: "Notes", markdown: "One line" }), id = made.output.document.id as string;
  assert.deepEqual(made.made, ["created", id]);
  assert.deepEqual((await round("pages.update", { id, title: "Meeting notes" })).made, ["updated", id]);
  assert.deepEqual((await round("pages.delete", { id })).made, [null, id]);
  const folder = (await round("pages.folders.create", { title: "Plans" })).output.folder.id as string;
  assert.deepEqual((await round("pages.folders.update", { id: folder, title: "Old plans" })).made, ["updated", folder]);
  const removed = await round("pages.folders.delete", { id: folder });
  assert.deepEqual(removed.made, [null, folder]);
  assert.deepEqual((await round("pages.folders.restore", { folder: removed.output.removed })).made, [null, folder]);
});

test("134-3 a risk is said to be updated by an edit, a link or a note, at the version its readers see", async t => {
  const home = mkdtempSync(join(tmpdir(), "made-risk-")), { client, manifest, close } = ownerSyncFixture(home, createRiskPlugin());
  t.after(() => { close(); rmSync(home, { recursive: true, force: true }); });
  const subject = { kind: "todo_item", id: "todo-1" }, store = new RiskStore(client);
  const handlers = createRiskActionHandlers({ read: run => run(store), write: run => client.transaction(tx => run(new RiskStore(tx), tx)), now: () => "2026-09-28T02:30:00.000Z",
    readSubject: async linked => ({ subject: linked, revision: "1", title: "Call them", content: "", truncated: false, next_cursor: null }), schedule: async () => ({ items: [], next_cursor: null }) as never });
  const round = rounds(manifest.actions!, async (definition, input) => handlers.find(handler => handler.capability_id === definition.capability_id)!
    .handle({ ...person(RISK_WRITE)(), beforeEffect: async () => {} }, input as never));
  const made = await round("risk.create", { title: "Late parts", statement: "The parts may come late", impact: "high", likelihood: "medium" });
  const { risk_id } = made.output.risk, updated = ["updated", risk_id];
  assert.deepEqual(made.made, [null, risk_id], "no creation entry, so it is not said to be new");
  assert.deepEqual((await round("risk.update", { risk_id, treatment: "Ask a second supplier" })).made, updated);
  for (const [action, input] of [["risk.links.add", { subject }], ["risk.links.remove", { subject }], ["risk.notes.add", { text: "Called them" }]] as const) {
    const changed = await round(action, { risk_id, ...input });
    assert.deepEqual([changed.made, changed.output.revision], [updated, store.get(risk_id).revision], action);
  }
  assert.deepEqual((await round("risk.status.set", { risk_id, status: "accepted" })).made, updated);
});

test("134-3 a scheduled task is updated by an edit, and only run by a run", async t => {
  const bench = await scheduleBench(t), round = rounds(Object.values(scheduleActions), (definition, input) => bench.call(definition, input));
  const id = (await round("schedule.tasks.create", { title: "Brief", instructions: "Three lines on the week.", repeat: weekly([1]) })).output.item.id as string;
  assert.deepEqual((await round("schedule.tasks.update", { task_id: id, title: "Weekly brief" })).made, ["updated", id]);
  assert.deepEqual((await round("schedule.tasks.enabled", { id, enabled: false })).made, ["updated", id]);
  assert.deepEqual((await round("schedule.tasks.run", { id })).made, [null, id]);
  assert.deepEqual((await round("schedule.tasks.delete", { id })).made, [null, id]);
});
