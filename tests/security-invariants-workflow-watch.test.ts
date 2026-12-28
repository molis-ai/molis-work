import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { defineSearchEntriesAction, piecesOnce, withPluginWork, type ActionDefinition, type PieceOfWork } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginDueChange } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ensureSystemAgentService, partitionPluginScope, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import { existingPartitionPluginHost } from "../apps/local-host/dist/partition-plugin-hosts.js";
import { pluginDueFor } from "../apps/local-host/dist/partition-platform-services.js";
import { WORKFLOWS_PLUGIN_ID, workflowsActions as w, type AutoView, type RunSummary } from "@molis-ai/molis-work-plugin-workflows";
import { agentPrompt, bodiesOf, declarationsOf } from "./fixtures/agent-prompts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { deskAction, deskStep, openWorkflowsHome } from "./fixtures/workflows-home.js";

// 124-8 ④ on a real Host: a workflow starts because one object of a plugin changed. The registry's own times are tests/scheduler.test.ts, and
// what a workflow makes of a change tests/workflows-auto.test.ts; here is who is heard, and as whose change.
const TODO = builtinPluginUuid("todo");
const PAGES = builtinPluginUuid("pages"), RISK = builtinPluginUuid("risk"), COGNIA = builtinPluginUuid("cognia"), JELLY = builtinPluginUuid("jelly"), LINGGUANG = builtinPluginUuid("lingguang"), FEED = builtinPluginUuid("feed"), DATASET = builtinPluginUuid("dataset"), FORM = builtinPluginUuid("form"), PPT = builtinPluginUuid("ppt"), BRIEF = builtinPluginUuid("work-brief");
interface Item { readonly id: string; readonly title: string; readonly notes: string }

async function world(t: TestContext, fixtures?: PluginDefinition[], more: Pick<NonNullable<Parameters<typeof openWorkflowsHome>[1]>, "targets" | "handle" | "model"> = {}) {
  const s = await openWorkflowsHome(t, { plugins: ["todo"], ...(fixtures ? { fixtures } : {}), ...more });
  const todo = async <T = { item: Item }>(action: string, input: object) => await s.client.invoke(await s.host.localPersonContext(s.project.reference), { capability_id: `todo.items.${action}`, provider_id: TODO }, input) as T;
  const make = async (title: string) => (await todo("create", { title })).item.id;
  const step = (step_id: string, action: string, input: Record<string, string>) => ({ step_id, type: "ability", title: action, group: "Todo", action: { capability_id: `todo.items.${action}`, provider_id: TODO }, input: Object.fromEntries(Object.entries(input).map(([name, value]) => [name, { value }])) });
  const services = () => runningPartitionPlatformServices(s.home)!, waits = () => services().due.entries({ partition_id: s.projectId }).items.filter(entry => entry.plugin_id === WORKFLOWS_PLUGIN_ID && entry.entry_key.startsWith("watch:"));
  const runs = async (id: string) => (await s.ok<{ items: RunSummary[] }>("GET", `/workflows/${id}/runs`)).items, auto = async (id: string) => (await s.ok<{ auto: AutoView | null }>("GET", `/workflows/${id}`)).auto;
  /** A workflow that watches one to-do, or what `of` says, turned on from the platform's card. */
  const watching = async (title: string, item: string, steps: readonly object[], of: object = { owner: TODO, kind: "todo_item" }) => {
    const { workflow_id } = await s.save(title, steps, { watch: { ...of, id: item, title: "盯着的" } });
    const asks = { action: w.autoOpen.capability_id, request_id: (await s.ok<{ request: string }>("GET", `/workflows/${workflow_id}/auto`)).request + ":skip:do" }, card = (await s.grantCard({ operation: "read", ...asks })).body;
    assert.deepEqual((await s.grantCard({ operation: "allow", ...asks, shown: card.shown, request_key: randomUUID() })).body, { decided: true });
    return workflow_id;
  };
  /** The quiet after the last change is over. That is heard a moment after the change can be read. */
  const quiet = async () => {
    for (const end = Date.now() + 20_000; !waits().length; await new Promise(resolve => setTimeout(resolve, 25))) assert.ok(Date.now() < end, "nothing waits");
    const [next] = waits(); await services().timer.fire(new Date(Date.parse(next!.due_at) + 1000));
  };
  const settledRun = async (id: string, count: number) => {
    for (const end = Date.now() + 20_000; ; await new Promise(resolve => setTimeout(resolve, 25))) { const found = await runs(id); if (found.length === count) return (await s.settled(found[0]!.run_id)).run; assert.ok(Date.now() < end, `run ${count} begins`); }
  };
  /** The quiet after every change so far is over, whoever waits for it. */
  const allQuiet = async () => { const next = services().due.entries({ partition_id: s.projectId }).items.filter(entry => entry.entry_key.startsWith("watch:")); assert.ok(next.length, "nothing waits"); await services().timer.fire(new Date(Math.max(...next.map(entry => Date.parse(entry.due_at))) + 1000)); };
  return { ...s, todo, make, step, waits, runs, auto, watching, quiet, allQuiet, settledRun };
}

test("124-8 a plugin whose objects can be watched says exactly which one was changed or deleted, also when one command does it to several, and nothing for what only stands beside it", { timeout: 160_000 }, async t => {
  const s = await openWorkflowsHome(t, { plugins: ["pages", "risk", "cognia", "jelly", "lingguang", "feed", "dataset", "todo", "form", "ppt", "work-brief"] }), { due } = runningPartitionPlatformServices(s.home)!;
  const call = async <T>(provider_id: string, capability_id: string, input: object) => await s.client.invoke(await s.host.localPersonContext(s.project.reference), { capability_id, provider_id }, input) as T;
  const owner = { install_id: "probe", plugin_id: WORKFLOWS_PLUGIN_ID, partition_id: s.projectId }, far = new Date(Date.now() + 86_400_000);
  /** What whoever waits for each of `ids` hears once `act` is done. */
  const heard = async (plugin_uuid: string, kind: string, ids: readonly string[], act: () => Promise<unknown>) => {
    for (const id of ids) due.watch(owner, id, { subject: { plugin_uuid, kind, id }, quiet_ms: 3_600_000, most_ms: 3_600_000 });
    await act();
    const told = ids.map(id => { const change = due.dueNow({}, far).due.find(entry => entry.install_id === "probe" && entry.entry_key === id)?.change; return change ? change.gone ? "gone" : "changed" : "nothing"; });
    for (const id of ids) due.cancel(owner, id);
    return told;
  };
  const day = { kind: "task", start_date: "2026-12-24", end_date: "2026-12-24" };

  const { risk } = await call<{ risk: { risk_id: string } }>(RISK, "risk.create", { title: "延期", statement: "可能晚一周", impact: "high", likelihood: "low" });
  assert.deepEqual(await heard(RISK, "risk", [risk.risk_id], () => call(RISK, "risk.review.cancel", { risk_id: risk.risk_id })), ["nothing"], "what was deleted is its review, not the risk");
  assert.deepEqual(await heard(RISK, "risk", [risk.risk_id], () => call(RISK, "risk.update", { risk_id: risk.risk_id, statement: "可能晚两周" })), ["changed"]);

  const folder = async (texts: Record<string, string>) => {
    const { preview } = await call<{ preview: { id: string } }>(COGNIA, "cognia.import.preview", { kind: "markdown", name: "资料", locator: "local:/fixture", files: Object.entries(texts).map(([path, text]) => ({ path, data: Buffer.from(text).toString("base64") })) });
    return (await call<{ receipt: { source_id: string; material_ids: string[] } }>(COGNIA, "cognia.import.commit", { preview_id: preview.id })).receipt;
  };
  const { source_id, material_ids } = await folder({ "一.md": "第一版", "二.md": "没变" });
  assert.deepEqual(await heard(COGNIA, "cognia_material", material_ids, () => folder({ "一.md": "第二版", "二.md": "没变" })), ["changed", "nothing"]);
  assert.deepEqual(await heard(COGNIA, "cognia_material", material_ids, () => call(COGNIA, "cognia.source.delete", { id: source_id })), ["gone", "gone"]);

  const item = async (title: string) => (await call<{ item: { id: string } }>(JELLY, "jelly.item.create", { item: { title, ...day } })).item.id, items = [await item("甲"), await item("乙")], third = await item("丙");
  assert.deepEqual(await heard(JELLY, "jelly_item", [...items, third], () => call(JELLY, "jelly.entries.change", { entries: items, change: "complete" })), ["changed", "changed", "nothing"]);
  assert.deepEqual(await heard(JELLY, "jelly_item", items, () => call(JELLY, "jelly.entries.change", { entries: items, change: "delete" })), ["gone", "gone"]);
  assert.deepEqual(await heard(JELLY, "jelly_item", [third], () => call(JELLY, "jelly.item.delete", { id: third })), ["gone"]);
  const { note } = await call<{ note: { id: string } }>(JELLY, "jelly.note.save", { title: "随手", body: "一句" });
  assert.deepEqual(await heard(JELLY, "jelly_note", [note.id], () => call(JELLY, "jelly.note.delete", { id: note.id })), ["gone"]);

  const split = async (first: string, pick: string) => {
    const { series } = await call<{ series: { id: string } }>(JELLY, "jelly.series.create", { series: { title: "周会", start_date: first, rule: { unit: "week", every: 1, weekdays: [1] } } });
    return heard(JELLY, "jelly_item", [series.id], async () => {
      const next = await call<{ series: { id: string } }>(JELLY, "jelly.series.update", { id: series.id, scope: "thisAndFuture", original_date: pick, patch: { title: "例会" } });
      assert.notEqual(next.series.id, series.id);
    });
  };
  assert.deepEqual(await split("2026-12-07", "2026-12-14"), ["changed"], "the original series still holds an earlier occurrence");
  assert.deepEqual(await split("2026-12-07", "2026-12-07"), ["gone"], "nothing remains under the original ID");

  const { spark } = await call<{ spark: { id: string } }>(LINGGUANG, "lingguang.create", { body: "一个念头" });
  assert.deepEqual(await heard(LINGGUANG, "lingguang_spark", [spark.id], () => call(LINGGUANG, "lingguang.discard", { ids: [spark.id] })), ["gone"]);
  const { document } = await call<{ document: { id: string } }>(PAGES, "pages.create", { title: "稿子" });
  const { form } = await call<{ form: { id: string } }>(FORM, "form.create", { title: "报名表" }), { presentation } = await call<{ presentation: { id: string } }>(PPT, "ppt.create", { title: "汇报" });
  for (const [plugin, kind, id, pin] of [[PAGES, "pages_document", document.id, "pages"], [FORM, "form", form.id, "form"], [PPT, "presentation", presentation.id, "ppt"]] as const)
    assert.deepEqual(await heard(plugin, kind, [id], () => call(plugin, `${pin}.artifacts.pin`, { subject_id: id })), ["nothing"], `${pin}: a version pinned beside it`);
  const { brief } = await call<{ brief: { brief_id: string } }>(BRIEF, "work-brief.briefs.refresh", {});
  assert.deepEqual(await heard(BRIEF, "brief", [brief.brief_id], () => call(BRIEF, "work-brief.briefs.refresh", {})), ["nothing"], "looked at again, and nothing was new");
  assert.deepEqual(await heard(PAGES, "pages_document", [document.id], () => call(PAGES, "pages.comments.append", { page_id: document.id, thread_id: "one", anchor: { kind: "document", excerpt: "稿子" }, detached: false, body: "这里再想想", message_id: "m1", request_id: "r1" })), ["nothing"], "what is said about it");
  // Saved again with nothing new in it: once it was heard at that version, there is nothing to hear.
  due.watch(owner, "twice", { subject: { plugin_uuid: PAGES, kind: "pages_document", id: document.id }, quiet_ms: 3_600_000, most_ms: 3_600_000 });
  const waits = () => due.dueNow({}, far).due.filter(entry => entry.entry_key === "twice"), save = (title: string) => call(PAGES, "pages.update", { id: document.id, title });
  await save("定稿"); due.settle(waits()[0]!); await save("定稿");
  assert.deepEqual(waits(), []);
  await save("又改了"); assert.equal(waits().length, 1); due.cancel(owner, "twice");
  assert.deepEqual(await heard(PAGES, "pages_document", [document.id], () => call(PAGES, "pages.delete", { id: document.id })), ["gone"]);

  // An answer that names the object without a new version left it as it was; a delivery that cannot name the version is told where the table is written.
  const { dataset } = await call<{ dataset: { id: string } }>(DATASET, "dataset.create", { title: "名单" }), table = (capability_id: string, input: object) => heard(DATASET, "dataset", [dataset.id], () => call(DATASET, capability_id, input));
  const row = { item_id: dataset.id, columns: [{ key: "name", title: "名字" }], rows: [{ key: "one", cells: ["小林"] }] };
  assert.deepEqual([await table("dataset.content.append", row), await table("dataset.content.append", row), await table("dataset.snapshot", { id: dataset.id }), await table("dataset.delete", { id: dataset.id })], [["changed"], ["nothing"], ["nothing"], ["gone"]]);
  const remind_at = new Date(Date.now() + 3_600_000).toISOString(), { item: todo } = await call<{ item: { id: string } }>(TODO, "todo.items.create", { title: "回信", remind_at });
  assert.deepEqual(await heard(TODO, "todo_item", [todo.id], () => call(TODO, "todo.reminders.acknowledge", { id: todo.id, remind_at })), ["nothing"], "a reminder that was seen changes nothing");

  const { source } = await call<{ source: { source_id: string } }>(FEED, "feed.sources.register", { kind: "address", url: "https://example.invalid/feed.xml", name: "取不到的" });
  assert.deepEqual(await heard(FEED, "source", [source.source_id], () => call(FEED, "feed.sources.sync", { source_id: source.source_id }).catch(() => undefined)), ["nothing"], "it was only looked at, and nothing came");
  assert.deepEqual(await heard(FEED, "source", [source.source_id], () => call(FEED, "feed.sources.update", { source_id: source.source_id, name: "换个名字" })), ["changed"]);
  assert.deepEqual(await heard(FEED, "source", [source.source_id], () => call(FEED, "feed.sources.delete", { source_id: source.source_id, history_decision: "retain_history" })), ["gone"]);
});

test("S-partition-wake-scope 124-8 the object it watches is changed: it runs once when that is quiet; what its own step then does to it, and another object, start nothing", { timeout: 120_000 }, async t => {
  const s = await world(t), item = await s.make("周六的报名"), beside = await s.make("别的事");
  const id = await s.watching("报名变了就记一笔", item, [s.step("step-note1", "update", { id: item, notes: "看过了" })]);
  assert.deepEqual([(await s.auto(id))?.on, s.waits()], [true, []]);
  await s.todo("update", { id: beside, notes: "x" });
  assert.deepEqual(s.waits(), []);
  await s.todo("update", { id: item, title: "周六的报名（改）" }); await s.todo("update", { id: item, title: "周六的报名（再改）" });
  assert.equal(s.waits().length, 1);
  await s.quiet();
  const run = await s.settledRun(id, 1);
  assert.deepEqual([run.state, run.by?.kind, (await s.todo("get", { id: item })).item.notes], ["done", "change", "看过了"]);
  // Its own step changed that very to-do: it is asked about once more, and finds that nobody else did.
  await s.quiet();
  assert.deepEqual([(await s.runs(id)).length, s.waits()], [1, []]);
  await s.todo("update", { id: item, title: "又改了" });
  await s.quiet();
  assert.equal((await s.settledRun(id, 2)).state, "done");
});

test("S-partition-wake-scope S-agent-works 124-8 what the AI of its own step changes of the object it watches starts nothing; what the person has changed there afterwards does", { timeout: 120_000 }, async t => {
  const s = await world(t, undefined, { model: true }), item = await s.make("周六的报名"), change = (notes: string) => ({ name: "change-capability", input: { capability_id: "todo.items.update", provider_id: TODO, input: { id: item, notes } } });
  const script = [change("AI 记的"), "记好了。", change("本人要的"), "也记好了。"];
  await recordingTextModel(t, s.home, body => { const next = (body.tools as unknown[] | undefined)?.length ? script.shift() ?? "好的。" : "标题"; return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next); }, s.withCatalog);
  const { reviews } = ensureSystemAgentService(s.host, s.home).agentHost, changed = async (notes: string) => {
    for (const end = Date.now() + 20_000; (await s.todo("get", { id: item })).item.notes !== notes; await new Promise(resolve => setTimeout(resolve, 25))) {
      assert.ok(Date.now() < end, `${notes}: ${JSON.stringify(reviews.list(s.projectId, "pending"))}`);
      for (const { review_id, reference } of reviews.list(s.projectId, "pending")) await reviews.respond({ review_id, version: reference.version, actor_id: "web-user", decision: "approve" });
    }
  };
  const id = await s.watching("报名变了就让 AI 记一笔", item, [{ step_id: "step-note-ai", type: "ai", how: "work", instructions: "给这条待办记一笔。", uses: [] }]), run_id = await s.start(id);
  await changed("AI 记的");
  // It waits while the card does, and goes on once that is answered.
  let { run } = await s.view(run_id);
  for (const end = Date.now() + 20_000; run.state !== "done"; { run } = await s.view(run_id)) { assert.ok(Date.now() < end, JSON.stringify(run)); await new Promise(resolve => setTimeout(resolve, 25)); }
  // The change is heard, and is its own.
  await s.quiet();
  assert.deepEqual([(await s.runs(id)).length, s.waits()], [1, []]);
  const { id: work_id } = run.steps[0]!.open as { id: string };
  assert.equal((await fetch(`${s.origin}/projects/${s.projectId}/api/assistant/send`, { method: "POST", headers: { origin: s.origin, "content-type": "application/json", "x-molis-work-control-token": s.controlToken, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify({ work_id, text: "再记一笔。", request_id: randomUUID() }) })).status, 200);
  await changed("本人要的");
  await s.quiet();
  for (const end = Date.now() + 20_000; (await s.runs(id)).length !== 2; await new Promise(resolve => setTimeout(resolve, 25))) assert.ok(Date.now() < end, "the person's own change starts it");
});

test("S-partition-wake-scope 124-8 two workflows that change what the other watches stop at the second turn, and one whose object is deleted is turned off", { timeout: 120_000 }, async t => {
  const s = await world(t), one = await s.make("甲"), two = await s.make("乙");
  const first = await s.watching("改了甲就改乙", one, [s.step("step-two-1", "update", { id: two, notes: "跟着甲" })]), second = await s.watching("改了乙就改甲", two, [s.step("step-one-1", "update", { id: one, notes: "跟着乙" })]);
  await s.todo("update", { id: one, title: "甲改了" });
  await s.quiet(); await s.settledRun(first, 1);
  await s.quiet(); await s.settledRun(second, 1);
  await s.quiet();
  assert.deepEqual([(await s.runs(first)).length, (await s.auto(first))?.on, (await s.auto(first))?.note?.kind, (await s.auto(second))?.on], [1, false, "loop", true]);
  await s.todo("delete", { id: two });
  await s.quiet();
  assert.deepEqual([(await s.auto(second))?.on, (await s.auto(second))?.note?.kind, (await s.runs(second)).length, s.waits()], [false, "gone", 1, []]);
});

test("S-partition-wake-scope another plugin's object is watched, and what happened to it handed over, only while `actions:delegate` is held", { timeout: 120_000 }, async t => {
  const s = await world(t), item = await s.make("报名"), platform = existingPartitionPluginHost(s.home)!.platform(WORKFLOWS_PLUGIN_ID, s.projectId)!, { install_id, installation_generation } = platform.runtime.list().find(row => row.plugin_id === WORKFLOWS_PLUGIN_ID)!;
  const asked: string[] = [], refused = Object.assign(new Error("not held"), { code: "actions.forbidden" });
  const due = pluginDueFor(s.home, partitionPluginScope(s.home, s.projectId, WORKFLOWS_PLUGIN_ID, install_id), { plugin_uuid: WORKFLOWS_PLUGIN_ID, permissions: [{ permission: "actions:delegate", reason: "declared" }] } as never,
    { install_id, installation_generation, requireGrant: (permission: string) => { asked.push(permission); throw refused; } }, () => {})!;
  assert.throws(() => due.watch("watch:x", { subject: { plugin_uuid: TODO, kind: "todo_item", id: item } }), refused);
  await s.todo("update", { id: item, title: "报名（改）" });
  assert.deepEqual([asked, s.waits()], [["actions:delegate"], []], "declared is not held, and nothing was registered");
  due.watch("watch:x", { subject: { plugin_uuid: WORKFLOWS_PLUGIN_ID, kind: "workflow", id: "own" } });
  assert.equal(asked.length, 1, "its own needs none");

  const id = await s.watching("报名变了就记一笔", item, [s.step("step-note", "update", { id: item, notes: "看过了" })]), change = { works: [], led: [], others: true };
  const hand = (needs: string) => platform.deliverDue(WORKFLOWS_PLUGIN_ID, { entry_key: `watch:${id}`, due_at: new Date().toISOString(), source: "plugin", late: false, delivered_at: new Date().toISOString(), change }, { needs });
  await hand("not:held");
  assert.deepEqual(await s.runs(id), []);
  await hand("actions:delegate");
  assert.equal((await s.settledRun(id, 1)).state, "done");
});

/** A plugin of somebody else's: it waits for a to-do, and says that its own note changed each time that did. It names no work of its own for that. */
function relay(heard: PluginDueChange[]): PluginDefinition {
  const id = testPluginUuid("relay"), command = (name: string): ActionDefinition => ({ capability_id: `relay.${name}`, operation: "command", action: { title: name, description: name, kind: "operation", effect: "local_write", scope: "project",
    audiences: ["user"], permissions: ["storage:private"], subject_kinds: [], scheduling: "concurrent", input_schema: { type: "object" }, output_schema: { type: "object" } } });
  const wait = command("wait"), touch = command("touch"), pass = command("pass"), entries = defineSearchEntriesAction("relay.search.entries", [{ kind: "relay_note", title: "Note", surface: id, watchable: true }], "relay", []);
  return { manifest: { plugin_uuid: id, name: "relay", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    permissions: ["storage:private", "actions:delegate"].map(permission => ({ permission, reason: "Follow a to-do" })), actions: [wait, touch, pass, entries],
    databases: { partition: { version: 1, read_permission: "storage:private", write_permission: "storage:private", schema: "CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY);" } } },
  async start({ services }) {
    const changed = () => services!.ui.invalidate({ topics: ["search"], subjects: [{ kind: "relay_note", id: "note" }] });
    return { actions: [
      { ...wait, handle: (_caller, input) => { services!.due!.watch("watch:todo", { subject: { plugin_uuid: TODO, kind: "todo_item", id: (input as { id: string }).id } }); return {}; } },
      { ...touch, handle: () => { changed(); return {}; } },
      { ...pass, handle: async (caller, input) => { await services!.actions!.directory!.invoke({ capability_id: "todo.items.update", provider_id: TODO }, input, { ...(caller.signal ? { signal: caller.signal } : {}), beforeEffect: caller.beforeEffect, work: "job-1" }); return {}; } },
      { ...entries, handle: () => ({ entries: [], next_cursor: null }) },
    ], onDue: async ({ change }) => { if (change) { heard.push(change); changed(); } return {}; } };
  } };
}

test("S-partition-wake-scope another plugin that changes what a workflow watches because of what that workflow did makes no round without end, whether or not it names its work; each hears only of its own work behind it", { timeout: 120_000 }, async t => {
  const heard: PluginDueChange[] = [], s = await world(t, [relay(heard)]), RELAY = testPluginUuid("relay"), one = await s.make("甲"), two = await s.make("乙");
  const relays = async (name: string, input: object = {}) => s.client.invoke({ ...await s.host.localPersonContext(s.project.reference), permissions: ["storage:private", "actions:delegate", "todo:read", "todo:write"] }, { capability_id: `relay.${name}`, provider_id: RELAY }, input);
  await relays("wait", { id: two });
  const id = await s.watching("便条变了就改乙", "note", [s.step("step-two-1", "update", { id: two, notes: "跟着便条" })], { owner: RELAY, kind: "relay_note" });
  await relays("touch");
  await s.allQuiet(); await s.settledRun(id, 1);
  await s.allQuiet();
  assert.deepEqual(heard, [{ works: [], led: [], others: true }], "whose change it was is not told");
  await s.allQuiet();
  const { on, note } = (await s.auto(id))!;
  assert.deepEqual([(await s.runs(id)).length, on, note?.kind, note && "workflow_id" in note], [1, false, "loop", false]);

  // The other way round: its own work goes through a workflow and comes back to it.
  const second = await s.watching("改了甲就改乙", one, [s.step("step-two-2", "update", { id: two, notes: "跟着甲" })]);
  await relays("pass", { id: one, title: "甲改了" });
  await s.allQuiet(); await s.settledRun(second, 1);
  await s.allQuiet();
  assert.deepEqual(heard.slice(1), [{ works: [], led: ["job-1"], others: false }]);
});

test("S-partition-wake-scope what the person changed while a workflow was busy is theirs in the run that takes it up, not the work of whoever had set the last one off", { timeout: 120_000 }, async t => {
  const heard: PluginDueChange[] = [], held: (() => void)[] = [], SLOW = deskAction("slow", [], { scheduling: "concurrent" });
  const s = await world(t, [relay(heard)], { targets: [SLOW], handle: async () => { await new Promise<void>(go => held.push(go)); return { note: `第 ${held.length} 次` }; } }), one = await s.make("甲"), two = await s.make("乙");
  const relays = async (name: string, input: object) => s.client.invoke({ ...await s.host.localPersonContext(s.project.reference), permissions: ["storage:private", "actions:delegate", "todo:read", "todo:write"] }, { capability_id: `relay.${name}`, provider_id: testPluginUuid("relay") }, input);
  const atWork = async (count: number) => { for (const end = Date.now() + 20_000; held.length < count; await new Promise(resolve => setTimeout(resolve, 25))) assert.ok(Date.now() < end, `run ${count} is at its slow step`); };
  await relays("wait", { id: two });
  const slow = deskStep(SLOW), id = await s.watching("改了甲就改乙", one, [slow, { ...s.step("step-two-1", "update", { id: two }), input: { id: { value: two }, notes: { step: slow.step_id, path: "note" } } }]);
  await relays("pass", { id: one, title: "插件改的" });
  await s.allQuiet(); await atWork(1);
  await s.todo("update", { id: one, title: "本人改的" });
  await s.allQuiet();
  held[0]!(); await atWork(2);
  await s.allQuiet();
  held[1]!(); await s.settledRun(id, 2);
  await s.allQuiet();
  assert.deepEqual(heard, [{ works: [], led: ["job-1"], others: false }, { works: [], led: [], others: true }]);
});

test("S-partition-wake-scope another plugin that answers through an event makes no round without end either", { timeout: 120_000 }, async t => {
  const POKER = testPluginUuid("poker"), ECHO = testPluginUuid("echo"), poked = { event_type_id: `${POKER}.poked`, type_version: 1 };
  const command = (capability_id: string, audiences: ("user" | "workflow")[]): ActionDefinition => ({ capability_id, operation: "command", action: { title: capability_id, description: capability_id, kind: "operation", effect: "local_write", scope: "project",
    audiences, permissions: ["storage:private"], subject_kinds: [], scheduling: "concurrent", input_schema: { type: "object", properties: {} }, output_schema: { type: "object", properties: {} } } });
  const manifest = (plugin_uuid: string, name: string) => ({ plugin_uuid, name, publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local" as const, entrypoint: "./index.js" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] }, permissions: [{ permission: "storage:private" as const, reason: "Keep a note" }],
    databases: { partition: { version: 1, read_permission: "storage:private" as const, write_permission: "storage:private" as const, schema: "CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY);" } } });
  const poke = command("poker.poke", ["user", "workflow"]), touch = command("echo.touch", ["user"]), entries = defineSearchEntriesAction("echo.search.entries", [{ kind: "echo_note", title: "Note", surface: ECHO, watchable: true }], "echo", []);
  const poker: PluginDefinition = { event_types: [{ ...poked, validate: payload => payload }], manifest: { ...manifest(POKER, "poker"), actions: [poke], events: { publishes: [poked], subscribes: [] } },
    start: async ({ services }) => ({ actions: [{ ...poke, handle: () => { services!.events!.publish({ ...poked, payload: {} }); return {}; } }] }) };
  const echo: PluginDefinition = { manifest: { ...manifest(ECHO, "echo"), actions: [touch, entries], events: { publishes: [], subscribes: [{ ...poked, from_plugin_ids: [POKER] }] } },
    async start({ services }) {
      const changed = () => services!.ui.invalidate({ topics: ["search"], subjects: [{ kind: "echo_note", id: "note" }] });
      return { actions: [{ ...touch, handle: () => { changed(); return {}; } }, { ...entries, handle: () => ({ entries: [], next_cursor: null }) }], onEvent: async () => { changed(); } };
    } };
  const s = await world(t, [poker, echo]);
  const id = await s.watching("便条变了就戳一下", "note", [{ step_id: "step-poke-1", type: "ability", title: "poke", group: "poker", action: { capability_id: poke.capability_id, provider_id: POKER }, input: {} }], { owner: ECHO, kind: "echo_note" });
  await s.client.invoke({ ...await s.host.localPersonContext(s.project.reference), permissions: ["storage:private"] }, { capability_id: touch.capability_id, provider_id: ECHO }, {});
  await s.quiet(); await s.settledRun(id, 1);
  for (const end = Date.now() + 20_000; !s.waits().length; await new Promise(resolve => setTimeout(resolve, 25))) assert.ok(Date.now() < end, "the event is answered");
  await s.quiet();
  const { on, note } = (await s.auto(id))!;
  assert.deepEqual([(await s.runs(id)).length, on, note?.kind], [1, false, "loop"]);
});

test("a change made for two of a plugin's pieces of work is the first one's that was worked for, wherever one of them had set the other off", { timeout: 120_000 }, async t => {
  const s = await world(t, []), { due } = runningPartitionPlatformServices(s.home)!, owner = { install_id: "probe-order", plugin_id: WORKFLOWS_PLUGIN_ID, partition_id: s.projectId }, far = new Date(Date.now() + 86_400_000);
  const [x, y] = ["x", "y"].map(work => ({ plugin_uuid: WORKFLOWS_PLUGIN_ID, work })) as [PieceOfWork, PieceOfWork], set = { ...x, led: true as const };
  // Two rounds a conversation goes on from, each with what it was for: as the lists come together, and whose change that is told as.
  for (const [pieces, once, change] of [[[set, y, x], [y, x], { works: ["y"], led: ["x"] }], [[x, set, y], [x, y], { works: ["x"], led: ["y"] }], [[x, y, x], [x, y], { works: ["x"], led: ["y"] }], [[set, y], [set, y], { works: ["y"], led: ["x"] }], [[set, x], [x], { works: ["x"], led: [] }]] as const) {
    const id = randomUUID(), subject = { plugin_uuid: TODO, kind: "todo_item", id };
    due.watch(owner, id, { subject, quiet_ms: 3_600_000, most_ms: 3_600_000 });
    due.changed(s.projectId, subject, piecesOnce(pieces));
    const { works, led, others } = due.dueNow({}, far).due.find(entry => entry.install_id === owner.install_id && entry.entry_key === id)!.change!;
    due.cancel(owner, id);
    assert.deepEqual([piecesOnce(pieces), { works, led }, others], [once, change, false]);
  }
});

test("P2-4 external dual-watch plugin preserves same-plugin led causal chain across work names while preserving self-edit non-trigger semantics", { timeout: 120_000 }, async t => {
  const DUAL = testPluginUuid("dual-watch");
  const seen: { readonly entry_key: string; readonly change: PluginDueChange }[] = [];
  const command = (capability_id: string, audiences: ("user" | "plugin")[]): ActionDefinition => ({
    capability_id, operation: "command",
    action: { title: capability_id, description: capability_id, kind: "operation", effect: "local_write", scope: "project",
      audiences, permissions: ["storage:private", "actions:delegate"], subject_kinds: [], scheduling: "concurrent",
      input_schema: { type: "object" }, output_schema: { type: "object" } },
  });
  const setupCmd = command("dual.setup", ["user"]), actCmd = command("dual.act", ["user", "plugin"]);
  let ids: { one: string; two: string } = { one: "", two: "" };
  const dual: PluginDefinition = {
    manifest: {
      plugin_uuid: DUAL, name: "dual-watch", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
      permissions: ["storage:private", "actions:delegate"].map(permission => ({ permission, reason: "Watch and update two items" })),
      actions: [setupCmd, actCmd],
      databases: { partition: { version: 1, read_permission: "storage:private", write_permission: "storage:private", schema: "CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY);" } },
    },
    async start({ services }) {
      return {
        actions: [
          { ...setupCmd, handle: (_caller, input) => {
            ids = input as { one: string; two: string };
            services!.due!.watch("watch:one", { subject: { plugin_uuid: TODO, kind: "todo_item", id: ids.one } });
            services!.due!.watch("watch:two", { subject: { plugin_uuid: TODO, kind: "todo_item", id: ids.two } });
            return {};
          } },
          { ...actCmd, handle: async (caller, input) => {
            const { work, target, notes } = input as { work: string; target: string; notes: string };
            await services!.actions!.directory!.invoke({ capability_id: "todo.items.update", provider_id: TODO }, { id: target, notes },
              { ...(caller.signal ? { signal: caller.signal } : {}), beforeEffect: caller.beforeEffect, work });
            return {};
          } },
        ],
        onDue: async (entry, delivery) => {
          if (!entry.change) return {};
          seen.push({ entry_key: entry.entry_key, change: entry.change });
          const ownWork = entry.entry_key === "watch:one" ? "job-1" : "job-2";
          if (entry.change.works.includes(ownWork) || entry.change.led.includes(ownWork)) return {};
          const target = entry.entry_key === "watch:one" ? ids.two : ids.one;
          await services!.actions!.invoke(actCmd, { work: ownWork, target, notes: `by:${ownWork}` },
            { signal: delivery.signal, beforeEffect: async () => { delivery.beforeEffect(); }, assert_authority_current: delivery.beforeEffect });
          return {};
        },
      };
    },
  };

  // Unit check of shared helper demotion & deduplication semantics.
  assert.deepEqual(
    withPluginWork([{ plugin_uuid: DUAL, work: "job-1" }, { plugin_uuid: TODO, work: "ext" }], DUAL, "job-2"),
    [{ plugin_uuid: DUAL, work: "job-1", led: true }, { plugin_uuid: TODO, work: "ext" }, { plugin_uuid: DUAL, work: "job-2" }],
  );
  assert.deepEqual(
    withPluginWork([{ plugin_uuid: DUAL, work: "job-1", led: true }], DUAL, "job-1"),
    [{ plugin_uuid: DUAL, work: "job-1" }],
  );
  // Another plugin's piece that set something off in one place and is worked for in another is worked for, whichever comes first.
  const ext = { plugin_uuid: TODO, work: "ext" }, both = [{ ...ext, led: true as const }, ext];
  for (const prior of [both, both.toReversed()]) assert.deepEqual(withPluginWork(prior, DUAL, "job-1"), [ext, { plugin_uuid: DUAL, work: "job-1" }]);

  const s = await world(t, [dual]), one = await s.make("甲"), two = await s.make("乙");
  const callDual = async (capability_id: string, input: object) => s.client.invoke(
    { ...await s.host.localPersonContext(s.project.reference), permissions: ["storage:private", "actions:delegate", "todo:read", "todo:write"] },
    { capability_id, provider_id: DUAL }, input,
  );
  await callDual("dual.setup", { one, two });

  // 1) Self-edit: `job-1` edits `one` directly -> `works: ["job-1"]`, `led: []`, does NOT re-trigger.
  await callDual("dual.act", { work: "job-1", target: one, notes: "self-edit" });
  await s.allQuiet();
  assert.deepEqual(seen, [{ entry_key: "watch:one", change: { works: ["job-1"], led: [], others: false } }]);

  // 2) Dual-watch cycle: person edits `one` -> `job-1` edits `two` -> `job-2` edits `one` -> `watch:one` receives `works: ["job-2"]` AND `led: ["job-1"]` and stops!
  await s.todo("update", { id: one, title: "甲（人改）" });
  await s.allQuiet();
  await s.allQuiet();
  await s.allQuiet();
  assert.deepEqual(seen.slice(1), [
    { entry_key: "watch:one", change: { works: [], led: [], others: true } },
    { entry_key: "watch:two", change: { works: ["job-1"], led: [], others: false } },
    { entry_key: "watch:one", change: { works: ["job-2"], led: ["job-1"], others: false } },
  ]);
});

test("P2-4 Workflow A -> Assistant -> Workflow B -> A and plugin services.agents.start preserve upstream led across work names", { timeout: 120_000 }, async t => {
  const AGENT_DUAL = testPluginUuid("agent-dual");
  const prompts = [agentPrompt("agent-dual", "Update the target todo.")];
  const agentSeen: { readonly entry_key: string; readonly change: PluginDueChange }[] = [];
  let targetOne = "";
  const setupAgent: ActionDefinition = {
    capability_id: "agent_dual.setup", operation: "command",
    action: { title: "setup", description: "setup", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: ["storage:private", "actions:delegate"], subject_kinds: [], scheduling: "concurrent", input_schema: { type: "object" }, output_schema: { type: "object" } },
  };
  const stepOne: ActionDefinition = {
    capability_id: "agent_dual.step1", operation: "command",
    action: { title: "step1", description: "step1", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: ["storage:private", "actions:delegate"], subject_kinds: [], scheduling: "concurrent", input_schema: { type: "object" }, output_schema: { type: "object" } },
  };
  const stepTwo: ActionDefinition = {
    capability_id: "agent_dual.step2", operation: "command",
    action: { title: "step2", description: "step2", kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "plugin"], permissions: ["agent:run"], subject_kinds: [], scheduling: "concurrent", input_schema: { type: "object" }, output_schema: { type: "object" } },
  };
  const agentDual: PluginDefinition = {
    manifest: {
      plugin_uuid: AGENT_DUAL, name: "agent-dual", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
      permissions: ["storage:private", "actions:delegate", "agent:run"].map(permission => ({ permission, reason: "Watch and hand work to own role" })),
      actions: [setupAgent, stepOne, stepTwo], prompts: declarationsOf(prompts),
      agent: { roles: [{ role_id: "worker", name: "Worker", execution: "operate", prompts: ["agent-dual"], host_tools: [] }], conversation: {} },
      databases: { partition: { version: 1, read_permission: "storage:private", write_permission: "storage:private", schema: "CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY);" } },
    },
    prompt_bodies: bodiesOf(prompts),
    async start({ services }) {
      return {
        actions: [
          { ...setupAgent, handle: (_caller, input) => {
            const { one, two } = input as { one: string; two: string };
            targetOne = one;
            services!.due!.watch("watch:one", { subject: { plugin_uuid: TODO, kind: "todo_item", id: one } });
            services!.due!.watch("watch:two", { subject: { plugin_uuid: TODO, kind: "todo_item", id: two } });
            return {};
          } },
          { ...stepOne, handle: async (caller, input) => {
            const { target, notes } = input as { target: string; notes: string };
            await services!.actions!.directory!.invoke({ capability_id: "todo.items.update", provider_id: TODO }, { id: target, notes },
              { ...(caller.signal ? { signal: caller.signal } : {}), beforeEffect: caller.beforeEffect, work: "agent-job-1" });
            return {};
          } },
          { ...stepTwo, handle: async (caller, input) => {
            const { request_id, target } = input as { request_id: string; target: string };
            return services!.agents!.start({ role: "worker", request_id, title: "Follow up", task: `Update ${target}` },
              { ...(caller.signal ? { signal: caller.signal } : {}), beforeEffect: caller.beforeEffect, work: "agent-job-2" });
          } },
        ],
        onDue: async (entry, delivery) => {
          if (!entry.change) return {};
          agentSeen.push({ entry_key: entry.entry_key, change: entry.change });
          if (entry.entry_key === "watch:two" && !entry.change.works.includes("agent-job-2") && !entry.change.led.includes("agent-job-2")) {
            await services!.actions!.invoke(stepTwo, { request_id: randomUUID(), target: targetOne },
              { signal: delivery.signal, beforeEffect: async () => { delivery.beforeEffect(); }, assert_authority_current: delivery.beforeEffect });
          }
          return {};
        },
      };
    },
  };

  const s = await world(t, [agentDual], { model: true }), one = await s.make("甲"), two = await s.make("乙");
  const { due } = runningPartitionPlatformServices(s.home)!;
  const update = (id: string, notes: string) => ({ name: "change-capability", input: { capability_id: "todo.items.update", provider_id: TODO, input: { id, notes } } });
  const script = [update(two, "A让助理改乙"), "改好乙了。", update(one, "插件AI改甲"), "改好甲了。"];
  await recordingTextModel(t, s.home, body => {
    const next = (body.tools as unknown[] | undefined)?.length ? script.shift() ?? "好的。" : "标题";
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, s.withCatalog);
  const { reviews } = ensureSystemAgentService(s.host, s.home).agentHost;
  const waitNotes = async (id: string, notes: string) => {
    for (const end = Date.now() + 20_000; (await s.todo("get", { id })).item.notes !== notes; await new Promise(resolve => setTimeout(resolve, 25))) {
      assert.ok(Date.now() < end, `${notes}: ${JSON.stringify(reviews.list(s.projectId, "pending"))}`);
      for (const { review_id, reference } of reviews.list(s.projectId, "pending")) await reviews.respond({ review_id, version: reference.version, actor_id: "web-user", decision: "approve" });
    }
  };

  // Part 1: Workflow A -> Assistant -> Workflow B -> A preserves `led: [runA]` alongside `works: [runB]` and stops the loop.
  const first = await s.watching("甲变了让助理改乙", one, [{ step_id: "step-a-ai", type: "ai", how: "work", instructions: "改乙。", uses: [] }]);
  const second = await s.watching("乙变了改甲", two, [s.step("step-b-one", "update", { id: one, notes: "B改甲" })]);
  const probeOwner = { install_id: "probe-p2-4", plugin_id: WORKFLOWS_PLUGIN_ID, partition_id: s.projectId };
  due.watch(probeOwner, "probe:one", { subject: { plugin_uuid: TODO, kind: "todo_item", id: one }, quiet_ms: 3_600_000, most_ms: 3_600_000 });

  const runA = await s.start(first);
  await waitNotes(two, "A让助理改乙");
  await s.settledRun(first, 1);

  await s.quiet();
  const runB = (await s.settledRun(second, 1)).run_id;
  const far = new Date(Date.now() + 86_400_000);
  const probe = due.dueNow({}, far).due.find(entry => entry.install_id === "probe-p2-4" && entry.entry_key === "probe:one");
  due.cancel(probeOwner, "probe:one");
  assert.deepEqual([probe?.change?.works, probe?.change?.led, probe?.change?.others], [[runB], [runA], false], "scheduler delivers both current work and upstream led work across Workflow A -> Assistant -> Workflow B");
  await s.quiet();
  assert.deepEqual([(await s.runs(first)).length, (await s.auto(first))?.on, (await s.auto(first))?.note?.kind], [1, false, "loop"]);

  // Part 2: Plugin `services.agents.start` (`plugin-agent-service.ts`) preserves prior same-plugin `led` work when starting a new named work.
  const three = await s.make("丙"), four = await s.make("丁");
  // Reset script for Part 2: worker role invokes `todo.items.update` on `three`.
  script.splice(0, script.length, update(three, "插件AI改丙"), "改好丙了。");
  const callAgentDual = async (capability_id: string, input: object) => s.client.invoke(
    { ...await s.host.localPersonContext(s.project.reference), permissions: ["storage:private", "actions:delegate", "agent:run", "todo:read", "todo:write"] },
    { capability_id, provider_id: AGENT_DUAL }, input,
  );
  await callAgentDual("agent_dual.setup", { one: three, two: four });
  await callAgentDual("agent_dual.step1", { target: four, notes: "第一步改丁" });
  await s.allQuiet();
  await waitNotes(three, "插件AI改丙");
  for (const end = Date.now() + 20_000; !due.entries({ partition_id: s.projectId }).items.some(entry => entry.plugin_id === AGENT_DUAL && entry.entry_key === "watch:one"); await new Promise(resolve => setTimeout(resolve, 25))) assert.ok(Date.now() < end, "watch:one is notified");
  await s.allQuiet();
  assert.deepEqual(agentSeen, [
    { entry_key: "watch:two", change: { works: ["agent-job-1"], led: [], others: false } },
    { entry_key: "watch:one", change: { works: ["agent-job-2"], led: ["agent-job-1"], others: false } },
  ]);
});
