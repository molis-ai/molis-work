import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient, isSubjectReader, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { datasetManifest } from "@molis-ai/molis-work-plugin-dataset";
import { cogniaActions } from "@molis-ai/molis-work-plugin-cognia";
import { formActions, formManifest } from "@molis-ai/molis-work-plugin-form";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { inboxActions } from "@molis-ai/molis-work-plugin-inbox";
import { lingguangActions } from "@molis-ai/molis-work-plugin-lingguang";
import { pagesManifest } from "@molis-ai/molis-work-plugin-pages";
import { pptManifest } from "@molis-ai/molis-work-plugin-ppt";
import { createRiskPlugin, RISK_WRITE } from "@molis-ai/molis-work-plugin-risk";
import { scheduleActions } from "@molis-ai/molis-work-plugin-schedule";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createTodoActionHandlers, TODO_ACTION_PERMISSIONS, todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { createRiskActionHandlers, createRiskSearchHandlers } from "../plugins/native/risk/dist/actions.js";
import { RiskStore } from "../plugins/native/risk/dist/store.js";
import { datasetTestPorts } from "./fixtures/dataset-actions.js";
import { formTestPorts } from "./fixtures/form-actions.js";
import { pagesTestPorts } from "./fixtures/pages-actions.js";
import { openDatasetStore, openFormStore, openPagesStore, openPptStore, openTodoStore } from "./fixtures/plugin-home-stores.js";
import { ownerSyncFixture } from "./fixtures/plugin-sync-stores.js";
import { pptTestPorts } from "./fixtures/ppt-actions.js";
import { madeRecorder, type MadeStep } from "./fixtures/round-made.js";
import { scheduleBench, weekly } from "./fixtures/schedule-bench.js";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";

test.after(installTextForTest({ locale: "zh", packs: chinesePagePacks("schedule") }));

/**
 * What a turn says it made comes from what the action declares (`changeOf`), so each plugin's own actions run here and the round keeps their
 * answers: a creation entry's object is created, a changed one updated, and a deletion, a snapshot or a run says neither. A create that is no
 * creation entry (`intake`) says neither too: its object is listed, not said to be new (decided by the person, 2026-12-23).
 */
type Made = readonly [change: "created" | "updated" | null, id: string] | null;
const said = (kept: ReturnType<ReturnType<typeof madeRecorder>["round"]>): Made => kept[0] ? [kept[0].change ?? null, kept[0].subject.id] : null;

/**
 * Calls the plugin's actions as its Manifest declares them, and says what a round keeps of each. A version it keeps is the one the plugin's
 * own reader answers with then: any other would show the object as changed by someone else.
 */
function rounds(actions: readonly ActionDefinition[], invoke: (definition: ActionDefinition, input: object) => Promise<unknown>) {
  const recorder = madeRecorder();
  return async (capability_id: string, input: object): Promise<{ made: Made; output: any; step: MadeStep }> => {
    const definition = actions.find(item => item.capability_id === capability_id);
    assert.ok(definition, `${capability_id} is declared`);
    const output = await invoke(definition, input), step: MadeStep = [definition, input, output], kept = recorder.round(step), [made] = kept;
    const reader = made?.revision ? actions.find(({ action }) => isSubjectReader(action) && action.subject_kinds[0] === made.subject.kind) : undefined;
    if (reader) assert.equal(made!.revision, (await invoke(reader, { subject_id: made!.subject.id }) as { revision: string }).revision, `${capability_id} says the version its reader gives`);
    return { made: said(kept), output, step };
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
  const keyed = { id, rows: [{ key: "tape", cells: { name: "Tape" } }] };
  assert.deepEqual((await round("dataset.rows.append", keyed)).made, updated);
  const again = await round("dataset.rows.append", keyed);
  assert.deepEqual([again.made, again.output.skipped], [neither, 1], "every row was already there");
  assert.deepEqual((await round("dataset.edit", { id, read_version: again.output.dataset.version, title: "Office supplies" })).made, updated);
  assert.deepEqual((await round("dataset.columns.add", { id, prompt: "Shelf" })).made, updated);
  assert.deepEqual((await round("dataset.import", { id, csv: "Name\nGlue" })).made, updated);
  const snapshot = await round("dataset.snapshot", { id });
  assert.deepEqual(snapshot.made, neither);
  const restored = await round("dataset.rollback", { id, version_id: snapshot.output.version.id });
  assert.deepEqual(restored.made, updated);
  const later = await round("dataset.edit", { id, read_version: restored.output.dataset.version, title: "Later" });
  const skipped = await round("dataset.rollback", { id, version_id: restored.output.replaced_version_id, undo_of: restored.output.dataset.version });
  assert.deepEqual([skipped.made, skipped.output.undo_skipped, skipped.output.dataset.title], [neither, true, later.output.dataset.title]);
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
  const { round: keep } = madeRecorder(), form = { id: "f1", version: 4, title: "Lunch" };
  assert.deepEqual(said(keep([formActions.draft, { id: "f1" }, { status: "done", form }])), ["updated", "f1"]);
  assert.deepEqual(keep([formActions.draft, { id: "f1" }, { status: "needs_input", interaction: {} }]), []);
});

test("134-3 a deck is said to be updated by an edit, not by a deletion", async t => {
  const { actions } = pptTestPorts(library(t, home => openPptStore(home, "a")), "a");
  const round = rounds(pptManifest.actions!, (definition, input) => actions.invoke(definition, input));
  assert.equal((await round("ppt.content.create", { title: "Blank" })).made?.[0], "created");
  const { id, slides: [slide] } = (await round("ppt.create", { title: "Review" })).output.presentation, updated = ["updated", id];
  assert.deepEqual((await round("ppt.update", { id, title: "Quarter review" })).made, updated);
  const data_base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  assert.deepEqual((await round("ppt.images.add", { id, slide_id: slide.id, data_base64, alt: "A dot" })).made, updated);
  assert.deepEqual((await round("ppt.charts.refresh", { id })).made, [null, id], "no figures changed");
  assert.deepEqual((await round("ppt.delete", { id })).made, [null, id]);
});

test("134-3 steps of one round on one object: an edit is said whatever stands around it, and what may be new is not said to be updated", async t => {
  const { actions } = datasetTestPorts(library(t, home => openDatasetStore(home, "a")), "a");
  const round = rounds(datasetManifest.actions!, (definition, input) => actions.invoke(definition, input));
  const created = await round("dataset.create", { title: "Supplies" }), id = created.output.dataset.id as string;
  const columns = await round("dataset.update", { id, columns: [{ id: "name", name: "Name", type: "text" }] });
  const snapshot = await round("dataset.snapshot", { id }), edit = await round("dataset.edit", { id, read_version: 2, title: "Office supplies" }), later = await round("dataset.snapshot", { id });
  const handed = await round("dataset.content.append", { item_id: id, columns: [{ key: "name", title: "Name" }], rows: [{ key: "glue", cells: ["Glue"] }] }), removed = await round("dataset.delete", { id });
  const { round: keep, recorded } = madeRecorder();
  /** What the entry says, at which version, and which of the given steps it speaks for. */
  let calls = 0;
  const kept = (...steps: MadeStep[]) => {
    const [made] = keep(...steps), first = calls;
    calls += steps.length;
    return [made!.change ?? null, made!.revision, made!.call_ids.map(call => Number(call.slice("call-".length)) - first - 1)];
  };
  assert.deepEqual(kept(created.step, columns.step), [null, "2", [0, 1]], "made without a creation entry and then filled in: neither new nor changed is said");
  assert.deepEqual(kept(snapshot.step, edit.step), ["updated", "3", [1]]);
  assert.deepEqual(kept(edit.step, later.step), ["updated", "3", [0]]);
  assert.deepEqual(kept(snapshot.step, edit.step, removed.step), ["updated", "3", [1]], "the snapshot and the deletion speak for themselves");
  keep(edit.step);
  keep(later.step);
  assert.equal(recorded(id), "3", "a later round that leaves the table as it was keeps the version a person's edit is told by");
  keep(handed.step);
  assert.equal(recorded(id), null, "rows handed over changed the table and told no version: an old one would show them as somebody else's");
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
  assert.deepEqual((await round("pages.folders.restore", { folder: removed.output.removed })).made, [null, folder], "put back, neither new nor changed");
});

test("134-3 a risk is said to be updated by an edit, a link or a note, at the version its readers see", async t => {
  const home = mkdtempSync(join(tmpdir(), "made-risk-")), { client, manifest, close } = ownerSyncFixture(home, createRiskPlugin());
  t.after(() => { close(); rmSync(home, { recursive: true, force: true }); });
  const subject = { kind: "todo_item", id: "todo-1" }, store = new RiskStore(client);
  const handlers = createRiskActionHandlers({ read: run => run(store), write: run => client.transaction(tx => run(new RiskStore(tx), tx)), now: () => "2026-09-28T02:30:00.000Z",
    readSubject: async linked => ({ subject: linked, revision: "1", title: "Call them", content: "", truncated: false, next_cursor: null }), schedule: async () => ({ items: [], next_cursor: null }) as never });
  handlers.push(...createRiskSearchHandlers(run => run(store)));
  const round = rounds(manifest.actions!, async (definition, input) => handlers.find(handler => handler.capability_id === definition.capability_id)!
    .handle({ ...person(RISK_WRITE)(), beforeEffect: async () => {} }, input as never));
  const made = await round("risk.create", { title: "Late parts", statement: "The parts may come late", impact: "high", likelihood: "medium" });
  const { risk_id } = made.output.risk, updated = ["updated", risk_id];
  assert.deepEqual(made.made, [null, risk_id], "no creation entry, so it is not said to be new");
  assert.deepEqual((await round("risk.update", { risk_id, treatment: "Ask a second supplier" })).made, updated);
  for (const [action, input] of [["risk.links.add", { subject }], ["risk.links.remove", { subject }], ["risk.notes.add", { text: "Called them" }]] as const)
    assert.deepEqual((await round(action, { risk_id, ...input })).made, updated, action);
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

test("134-4 a goal is said to be created, with its name", () => {
  const { round } = madeRecorder();
  const [made] = round([goalsActions.create, { title: "Ship it" }, { goal: { goal_id: "g1", project_id: "a", title: "Ship it", outcome: "Shipped" }, replayed: false, observed_event_cursor: 1, recorded: true, completion_effect: false }]);
  assert.deepEqual([made!.subject, made!.change, made!.title, made!.revision], [{ kind: "goal", id: "g1" }, "created", "Ship it", null]);
});

test("134-4 what an action answers with is not listed as its subject kind when it is something else", () => {
  const { round } = madeRecorder(), none = (...step: MadeStep) => assert.deepEqual(round(step), [], step[0].capability_id);
  none(cogniaActions.createDomain, { name: "Work" }, { domain: { id: "domain-1", name: "Work" } });
  none(cogniaActions.updateDomain, { id: "domain-1", name: "Home" }, { domain: { id: "domain-1", name: "Home" } });
  none(cogniaActions.updateSource, { id: "source-1", name: "Notes" }, { source: { id: "source-1", name: "Notes" } });
  none(cogniaActions.preview, { locator: "a", files: [] }, { preview: { id: "preview-1" } });
  none(cogniaActions.synthesize, { material_ids: ["m1"] }, { draft: { id: "draft-1", title: "Draft" } });
  none(cogniaActions.archiveDraft, { id: "draft-1" }, { deleted: true });
  none(inboxActions.generatePages, { entry_keys: ["e1"] }, { document: { id: "doc-1", version: 1, title: "Draft" }, replayed: false, request_id: "r", entry_keys: ["e1"] });
  none(lingguangActions.openConversation, { spark_ids: ["s1"] }, { conversation: { id: "talk-1" }, sparks: [], messages: [] });
  none(lingguangActions.message, { id: "talk-1", body: "More" }, { conversation: { id: "talk-1" }, sparks: [], messages: [] });
});

test("134-4 a material and a spark are recorded at the version their readers give", () => {
  const { round } = madeRecorder();
  const material = { id: "m1", title: "Notes", revision: 3, hash: "abc" };
  assert.equal(round([cogniaActions.updateMaterial, { id: "m1" }, { material, previous: material, version: "3:abc" }])[0]!.revision, "3:abc");
  assert.equal(round([lingguangActions.update, { id: "s1" }, { spark: { id: "s1", updated_at: "2026-12-24T01:00:00.000Z", status: "inbox" }, previous: {} }])[0]!.revision, "2026-12-24T01:00:00.000Z");
});
