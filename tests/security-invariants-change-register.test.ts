import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ARTIFACT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import type { DueEntryRecord, DueSubscription } from "@molis-ai/molis-work-contracts/services/scheduler";
import { WORKFLOWS_PLUGIN_ID, workflowsActions as w } from "@molis-ai/molis-work-plugin-workflows";
import { ARTIFACTS_PROVIDER_ID } from "@molis-ai/molis-work-module-artifacts";
import { attachPlatformDue, partitionObjectsChanged, platformDueEntries } from "../apps/local-host/dist/partition-platform-services.js";
import { existingPartitionPluginHost } from "../apps/local-host/dist/partition-plugin-hosts.js";
import { carryKeptVersions } from "../apps/local-host/dist/placement-actions.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openTestHome } from "./fixtures/test-home.js";
import { deskAction, deskStep, openWorkflowsHome } from "./fixtures/workflows-home.js";

// S-partition-wake-scope, what the platform itself waits for (120-4), on a real Host with real plugins. The register's own rules are tests/scheduler.test.ts.
const TODO = builtinPluginUuid("todo"), PAGES = builtinPluginUuid("pages"), FORM = builtinPluginUuid("form"), DATASET = builtinPluginUuid("dataset"), RISK = builtinPluginUuid("risk"), LINGGUANG = builtinPluginUuid("lingguang"), SCHEDULE = builtinPluginUuid("schedule"), PPT = builtinPluginUuid("ppt");
const LOOKER = "system.looker", TIMES = { quiet_ms: 60_000, most_ms: 60_000 };

async function world(t: TestContext) {
  const s = await openTestHome(t, { catalogPolicy: false }), project = await s.createProject("等着的", [TODO, PAGES, FORM, DATASET, RISK, LINGGUANG, SCHEDULE, PPT]), project_id = project.project_id;
  const call = async <T>(provider_id: string, capability_id: string, input: object, at = project) => await s.host.actionClient(at.reference).invoke(await s.host.localPersonContext(at.reference), { capability_id, provider_id }, input) as T;
  const handed: DueEntryRecord[] = [], waits = platformDueEntries(s.home, LOOKER);
  t.after(attachPlatformDue(s.home, LOOKER, { due: async entry => { handed.push(entry); }, missed: () => undefined }));
  const rows = () => (runningPartitionPlatformServices(s.home)!.due as unknown as { db: { prepare(sql: string): { all(): Record<string, unknown>[] } } }).db.prepare("SELECT * FROM due_changes ORDER BY seq").all();
  return { ...s, project, project_id, call, rows,
    /** What a call changed is reported a moment after it answered. */
    reported: async (id: string, what: string, state: string | null = null) => {
      for (const end = Date.now() + 20_000; !rows().some(row => row.subject_id === id && row.what === what && row.state === state); await new Promise(resolve => setTimeout(resolve, 20))) assert.ok(Date.now() < end, `${what} ${state}: ${JSON.stringify(rows())}`);
    },
     subscribe: (key: string, subscription: Pick<DueSubscription, "to" | "since">, partition = project_id) => { waits.subscribe(partition, key, { ...subscription, ...TIMES }); },
    awake: () => [TODO, PAGES, FORM, DATASET, RISK].filter(id => existingPartitionPluginHost(s.home)?.platform(id, project_id) !== undefined),
    /** What each subscription is told once all is quiet. */
    told: async () => {
      handed.length = 0;
      await runningPartitionPlatformServices(s.home)!.timer.fire(new Date(Date.now() + 120_000));
      return Object.fromEntries(handed.map(({ entry_key, change }) => [entry_key, change!.changes!.map(({ subject, what, state }) => [subject.id, what, ...(state ? [state] : [])])]));
    } };
}

test("S-partition-wake-scope the platform hears of what is made, changed and deleted of one kind or in the whole project, with where it stands, also from before it began to wait", { timeout: 120_000 }, async t => {
  const s = await world(t), began = new Date().toISOString();
  const { item } = await s.call<{ item: { id: string } }>(TODO, "todo.items.create", { title: "小王的报价" });
  await s.reported(item.id, "made", "open");
  s.subscribe("todos", { to: { plugin_uuid: TODO, kind: "todo_item" }, since: { at: began } });
  s.subscribe("all", { to: "project" });
  assert.deepEqual(await s.told(), { todos: [[item.id, "made", "open"]] });
  await s.call(TODO, "todo.items.status", { id: item.id, status: "done" });
  const { form } = await s.call<{ form: { id: string } }>(FORM, "form.create", { title: "报名表" }), { dataset } = await s.call<{ dataset: { id: string } }>(DATASET, "dataset.create", { title: "名单" });
  const { risk } = await s.call<{ risk: { risk_id: string } }>(RISK, "risk.create", { title: "延期", statement: "可能晚一周", impact: "high", likelihood: "low" });
  await s.reported(item.id, "changed", "done"); await s.reported(form.id, "made", "draft"); await s.reported(risk.risk_id, "made", "open");
  const made = [[item.id, "changed", "done"], [form.id, "made", "draft"], [dataset.id, "made"], [risk.risk_id, "made", "open"]];
  const { all, ...rest } = await s.told();
  assert.deepEqual([rest, all!.map(([id, what, ...state]) => [id, what, ...(id === dataset.id ? [] : state)])], [{ todos: [made[0]] }, made]);
  await s.call(TODO, "todo.items.delete", { id: item.id }); await s.reported(item.id, "gone");
  assert.deepEqual(await s.told(), { todos: [[item.id, "gone"]], all: [[item.id, "gone"]] });
  // Nothing of what the person wrote is kept with it.
  const kept = JSON.stringify(s.rows());
  assert.ok(kept.includes(item.id));
  for (const words of ["小王的报价", "报名表", "可能晚一周"]) assert.ok(!kept.includes(words));
});

test("S-partition-wake-scope what is put back after it was deleted is new again, and what is only added to is not", { timeout: 120_000 }, async t => {
  const s = await world(t);
  s.subscribe("all", { to: "project" });
  /** What `act` does to an object is told as `what`; `versioned`: once the answer of the action was read too, which comes a moment later. */
  const became = async <T>(what: string, act: () => Promise<T>, idOf: (made: T) => string, versioned = false): Promise<T> => {
    const from = s.rows().length, made = await act(), id = idOf(made);
    for (const end = Date.now() + 20_000; !s.rows().slice(from).some(row => row.subject_id === id && row.what === what && (!versioned || row.revision !== null)); await new Promise(resolve => setTimeout(resolve, 20))) assert.ok(Date.now() < end, `${what}: ${JSON.stringify(s.rows().slice(from))}`);
    assert.deepEqual((await s.told()).all!.filter(([one]) => one === id).map(([, was]) => was), [what]);
    return made;
  };
  const { document } = await became("made", () => s.call<{ document: { id: string } }>(PAGES, "pages.create", { title: "方案" }), made => made.document.id);
  const { removal_id } = await became("gone", () => s.call<{ removal_id: string }>(PAGES, "pages.delete", { id: document.id }), () => document.id);
  await became("made", () => s.call(PAGES, "pages.restore", { removal_id }), () => document.id);
  const { spark } = await became("made", () => s.call<{ spark: { id: string } }>(LINGGUANG, "lingguang.create", { body: "一个念头" }), made => made.spark.id);
  const { discarded } = await became("gone", () => s.call<{ discarded: object }>(LINGGUANG, "lingguang.discard", { ids: [spark.id] }), () => spark.id);
  await became("made", () => s.call(LINGGUANG, "lingguang.restore", { discarded }), () => spark.id);
  const { item } = await became("made", () => s.call<{ item: { id: string } }>(SCHEDULE, "schedule.tasks.create", { title: "周报", instructions: "写周报", at: new Date(Date.now() + 86_400_000).toISOString() }), made => made.item.id);
  const { change_id } = await became("gone", () => s.call<{ change_id: string }>(SCHEDULE, "schedule.tasks.delete", { id: item.id }), () => item.id);
  await became("made", () => s.call(SCHEDULE, "schedule.tasks.revert", { change_id }), () => item.id);
  const { presentation } = await became("made", () => s.call<{ presentation: { id: string } }>(PPT, "ppt.create", { title: "汇报" }), made => made.presentation.id, true);
  await became("changed", () => s.call(PPT, "ppt.outline", { id: presentation.id, text: "# 一\n- 二" }), () => presentation.id, true);
});

test("S-partition-wake-scope a workflow that was deleted stays gone though its run goes on, and one thing that cannot be named loses none of the others", { timeout: 120_000 }, async t => {
  const slow = deskAction("slow", []), gate = Promise.withResolvers<void>(), s = await openWorkflowsHome(t, { targets: [slow], handle: async () => { await gate.promise; return { note: "好了" }; } });
  const rows = () => (runningPartitionPlatformServices(s.home)!.due as unknown as { db: { prepare(sql: string): { all(): Record<string, unknown>[] } } }).db.prepare("SELECT * FROM due_changes ORDER BY seq").all();
  const { workflow_id } = await s.save("慢慢来", [deskStep(slow)]), run_id = await s.start(workflow_id);
  await s.client.invoke(await s.host.localPersonContext(s.project.reference), { capability_id: w.delete.capability_id, provider_id: WORKFLOWS_PLUGIN_ID }, { id: workflow_id });
  gate.resolve(); await s.settled(run_id); await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(rows().filter(row => row.subject_id === workflow_id).at(-1)?.what, "gone");
  partitionObjectsChanged(s.home, s.projectId, TODO, [{ kind: "todo_item", id: "x".repeat(1_025) }, { kind: "todo_item", id: "named" }]);
  assert.deepEqual(rows().filter(row => row.subject_plugin === TODO).map(row => row.subject_id), ["named"]);
});

test("S-partition-wake-scope the 成果库 says exactly which version was added, moved with its object or taken back", { timeout: 120_000 }, async t => {
  const s = await world(t), { document } = await s.call<{ document: { id: string } }>(PAGES, "pages.create", { title: "方案" });
  s.subscribe("versions", { to: { plugin_uuid: ARTIFACTS_PROVIDER_ID, kind: ARTIFACT_SUBJECT_KIND } });
  const pin = async () => (await s.call<{ artifact: { version_uuid: string } }>(PAGES, "pages.artifacts.pin", { subject_id: document.id })).artifact.version_uuid;
  const first = await pin();
  assert.deepEqual(await s.told(), { versions: [[first, "made", "available"]] });
  assert.equal(await pin(), first);
  assert.deepEqual(await s.told(), {}, "the same content pinned again is that version");
  await s.call(PAGES, "pages.update", { id: document.id, title: "方案（定稿）" });
  const second = await pin();
  assert.deepEqual(await s.told(), { versions: [[second, "made", "available"]] });
  const { made_version_uuid: brought } = await s.call<{ made_version_uuid: string }>(ARTIFACTS_PROVIDER_ID, "artifacts.import.file", { source: "file", filename: "报价.md", content: "# 报价\n三万" });
  assert.deepEqual(await s.told(), { versions: [[brought, "made", "available"]] });
  await s.call(ARTIFACTS_PROVIDER_ID, "artifacts.import.discard", { version_uuid: brought });
  assert.deepEqual(await s.told(), { versions: [[brought, "changed", "archived"]] });
  // Its document moves to another project, and its versions go along.
  const there = await s.createProject("另一处", [PAGES]);
  await s.call(PAGES, "pages.create", { title: "已有的" }, there);
  s.subscribe("there", { to: { plugin_uuid: ARTIFACTS_PROVIDER_ID, kind: ARTIFACT_SUBJECT_KIND } }, there.project_id);
  assert.equal(carryKeptVersions(s.home, { kind: "pages_document", id: document.id }, PAGES, s.project_id, there.project_id), true);
  const moved = await s.told(), byId = (one: unknown[], other: unknown[]) => String(one[0]).localeCompare(String(other[0]));
  assert.deepEqual([moved.versions!.sort(byId), moved.there!.sort(byId)], [[first, second].map(id => [id, "gone"]).sort(byId), [first, second].map(id => [id, "made", "available"]).sort(byId)]);
});

test("S-partition-wake-scope hearing of a change wakes no plugin and opens no project, and a plugin cannot wait for a kind or a project", { timeout: 120_000 }, async t => {
  const s = await world(t);
  s.subscribe("all", { to: "project" });
  const { item } = await s.call<{ item: { id: string } }>(TODO, "todo.items.create", { title: "一件" });
  await s.reported(item.id, "made", "open");
  await s.host.closeProject(s.project.reference); await existingPartitionPluginHost(s.home)!.stopPlugin(undefined);
  assert.deepEqual(s.awake(), []);
  assert.deepEqual([await s.told(), s.awake()], [{ all: [[item.id, "made", "open"]] }, []]);
  const { due } = runningPartitionPlatformServices(s.home)!, plugin = { install_id: TODO, plugin_id: TODO, partition_id: s.project_id };
  for (const to of ["project", { plugin_uuid: TODO, kind: "todo_item" }] as const) assert.throws(() => due.subscribe(plugin, "x", { to, ...TIMES }), { code: "actions.forbidden" });
  assert.throws(() => due.watch(plugin, "x", { subject: { plugin_uuid: TODO, kind: "todo_item" } as never, ...TIMES }), { code: "actions.input_invalid" });
  // What changes in another space is that space's.
  const other = await s.createProject("别处", [TODO]);
  const { item: theirs } = await s.call<{ item: { id: string } }>(TODO, "todo.items.create", { title: "别处的一件" }, other);
  await s.reported(theirs.id, "made", "open");
  assert.deepEqual(await s.told(), {});
});
