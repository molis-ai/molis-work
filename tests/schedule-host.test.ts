import { OVERVIEW_REFRESH_ENTRY_KEY } from "@molis-ai/molis-work-contracts/platform/plugin";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantWork, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { pluginInstallRecords, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { SCHEDULE_PLUGIN_ID, scheduleActions, scheduledOperationActions, type ScheduleItem } from "@molis-ai/molis-work-plugin-schedule";
import { FEED_PLUGIN_ID } from "@molis-ai/molis-work-plugin-feed";
import { existingPartitionPluginHost, startPartitionPeer } from "../apps/local-host/dist/partition-plugin-hosts.js";
import { asideReply } from "./fixtures/background-calls.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { fireScheduleDue, scheduleRuntimeFixture } from "./fixtures/schedule-runtime.js";
import { openTestHome } from "./fixtures/test-home.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

const personOf = (project_id: string) => ({ actor_id: "web-user", project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["schedule:read", "schedule:write", "risk:read", "risk:write"] });
async function until<T>(read: () => Promise<T | undefined | false>, what: string): Promise<T> {
  const end = Date.now() + 20_000;
  for (;;) {
    const found = await read();
    if (found) return found;
    assert.ok(Date.now() < end, what);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

async function scheduled(t: TestContext, options: { model?: boolean } = {}) {
  const f = await openTestHome(t), project = await f.createProject("定时项目", ["schedule", "risk"].map(builtinPluginUuid)), prompts: { system: string; body: string; tools: string[] }[] = [];
  const model = createServer(async (request, response) => {
    let body = "";
    for await (const part of request.setEncoding("utf8")) body += part;
    const aside = asideReply(body), read = JSON.parse(body) as { system?: unknown; tools?: { name: string }[] };
    if (!aside) prompts.push({ system: JSON.stringify(read.system ?? ""), body, tools: (read.tools ?? []).map(tool => tool.name) });
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(await cogniaModelResponse(aside ?? "本周三件事都办完了。").text());
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  t.after(async () => { model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); });
  const address = model.address(); assert.ok(address && typeof address === "object");
  if (options.model !== false) await seedConfiguredModels(f.home, [{ provider_id: "fixture", model_id: "fixture" }], `http://127.0.0.1:${address.port}`, f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog));
  const client = typedActionClient(f.host.actionClient(project.reference)), person = personOf(project.project_id);
  return { ...f, project, client, person, prompts,
    create: async (input: object) => (await client.invoke(person, scheduleActions.create, { title: "周一简报", instructions: "把这周的进展写成三句话的简报。", ...input }) as { item: ScheduleItem }).item,
    item: async (id: string) => (await client.invoke(person, scheduleActions.get, { id }) as { item: ScheduleItem }).item,
    fire: (item: ScheduleItem) => fireScheduleDue(f.home, project.project_id, new Date(Date.parse(item.next_at!) + 1000)),
  };
}

test("125-4b a time opens an ordinary conversation that only reads, and the person goes on there as in any other", { timeout: 60_000 }, async t => {
  const f = await scheduled(t);
  const { risk } = await f.client.invoke(f.person, { capability_id: "risk.create" } as never, { title: "场地可能被取消", statement: "场地方还没签字", impact: "high", likelihood: "medium" }) as { risk: { risk_id: string } };
  const task = await f.create({ at: new Date(Date.now() + 3_600_000).toISOString(), subject: { kind: "risk", id: risk.risk_id } });
  assert.deepEqual(await f.fire(task), { invoked: 1, failed: 0, skipped: 0 });
  const done = await until(async () => { const item = await f.item(task.id); return item.runs[0]?.state === "succeeded" && item; }, "the conversation answered");
  assert.deepEqual([done.state, done.runs[0]!.reply], ["ended", "本周三件事都办完了。"]);
  const work_id = done.runs[0]!.work_id!, works = (await f.web.get<{ items: AssistantWork[] }>(`/projects/${f.project.project_id}/api/assistant/works`)).items;
  const work = works.find(entry => entry.work_id === work_id)!;
  assert.equal(work.title, "周一简报", "it is in the conversation list under the name the person gave");
  const view = await f.web.get<AssistantWorkView>(`/projects/${f.project.project_id}/api/assistant/works/${work_id}`);
  assert.ok(JSON.stringify(view).includes("把这周的进展写成三句话的简报。"), "it opens with the person's own words");
  const [first] = f.prompts;
  assert.match(first!.body, /场地方还没签字/u, "what it is about was read from its owner for the round");
  assert.match(first!.system + first!.body, /This turn only reads/u);
  assert.ok(!first!.tools.some(name => /change|write|edit|delegate|command/iu.test(name)), first!.tools.join(","));
  // The person says something there: a round like any other, no longer bound to reading.
  await f.web.post(`/projects/${f.project.project_id}/api/assistant/send`, { work_id, text: "接着把第二件展开说说", request_id: "follow-1" });
  const second = await until(async () => f.prompts[1], "the person's own round reached the model");
  assert.match(second.body, /接着把第二件展开说说/u);
  assert.doesNotMatch(second.system, /This turn only reads/u);
  assert.ok(second.tools.length > first!.tools.length, second.tools.join(","));
});

test("125-4b without a model the time says so, and the conversation nobody could answer is not left behind", { timeout: 60_000 }, async t => {
  const f = await scheduled(t, { model: false }), task = await f.create({ at: new Date(Date.now() + 3_600_000).toISOString() });
  await f.fire(task);
  const [run] = (await f.item(task.id)).runs;
  assert.deepEqual([run!.state, run!.work_id, run!.problem], ["failed", null, { text_key: "common.error.model-required" }]);
  assert.deepEqual((await f.web.get<{ items: AssistantWork[] }>(`/projects/${f.project.project_id}/api/assistant/works`)).items, []);
});

test("SYS-15-S7: settings stop Schedule here, keep what is set, and give it back its times", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("Schedule lifecycle"), person = personOf(project.project_id);
  const client = typedActionClient(f.host.actionClient(project.reference));
  const { item } = await client.invoke(person, scheduleActions.create, { title: "Morning brief", instructions: "Summarize supplied facts", repeat: { rule: { unit: "day", every: 1 }, start: "2026-12-01", time: "08:30", time_zone: null } }) as { item: ScheduleItem };
  const installs = async () => f.host.withProject(project.reference, runtime => pluginInstallRecords(runtime.store.db).list().find(record => record.plugin_id === SCHEDULE_PLUGIN_ID)!);
  const before = await installs(), path = `/api/settings/projects/${encodeURIComponent(project.project_id)}/plugins`;
  const entries = () => runningPartitionPlatformServices(f.home)!.due.entries({ partition_id: project.project_id }).items.filter(entry => entry.plugin_id === SCHEDULE_PLUGIN_ID && entry.entry_key !== OVERVIEW_REFRESH_ENTRY_KEY).map(entry => entry.due_at);
  assert.deepEqual(entries(), [item.next_at]);
  const offered = async () => (await client.discover(person)).some(view => view.provider.plugin_id === SCHEDULE_PLUGIN_ID && view.availability.available);
  await f.web.delete(path, { plugin_id: builtinPluginUuid("schedule"), expected_revision: await projectPluginRevision(f.web, project.project_id) });
  assert.deepEqual([entries(), await offered()], [[], false]);
  assert.equal((await fireScheduleDue(f.home, project.project_id, new Date(Date.parse(item.next_at!) + 1000))).invoked, 0);
  await f.host.closeProject(project.reference);
  assert.equal(await offered(), false, "reopening reads the persisted disabled membership");
  await f.web.post(path, { plugin_id: builtinPluginUuid("schedule"), expected_revision: await projectPluginRevision(f.web, project.project_id) });
  assert.equal((await installs()).installation_generation, before.installation_generation);
  const { items } = await client.invoke(person, scheduleActions.list, {}) as { items: readonly ScheduleItem[] };
  assert.deepEqual(items.map(entry => [entry.id, entry.state, entry.next_at]), [[item.id, "on", item.next_at]]);
  await until(async () => entries().length === 1, "its time is waited for again");
});

test("SYS-15-D1/N1: a plugin's own timed action survives reopening, runs once, and the person is told its result once", { timeout: 60_000 }, async t => {
  const f = await scheduleRuntimeFixture(t), at = new Date(Date.now() + 86_400_000).toISOString();
  assert.deepEqual(runningPartitionPlatformServices(f.home)!.due.entries({ partition_id: f.project.project_id }).items.filter(entry => entry.plugin_id === FEED_PLUGIN_ID), []);
  await assert.rejects(f.sdk.invoke(scheduledOperationActions.add, { at, operation: "summarize", input: { unexpected: true } }), { code: "actions.input_invalid" });
  const { scheduleId } = await f.sdk.invoke(scheduledOperationActions.add, { at, operation: "summarize", input: { text: "今天的汇总" }, notify_done: true });
  const installation = await f.record();
  await f.reopen();
  assert.equal((await f.record()).installation_generation, installation.installation_generation);
  assert.deepEqual([await f.tick(at), (await f.tick(at)).invoked, f.calls()], [{ invoked: 1, failed: 0, skipped: 0 }, 0, 1]);
  const [notice, ...more] = f.told();
  assert.deepEqual([notice!.channel_id, notice!.level, notice!.content.detail, notice!.content.open, more.length],
    ["done", "gentle", { literal: "今天的汇总" }, { surface: SCHEDULE_PLUGIN_ID, id: scheduleId, title: "汇总", project_id: f.project.project_id }, 0]);
  assert.deepEqual([(await f.item(scheduleId)).state, (await f.item(scheduleId)).runs[0]!.state], ["ended", "succeeded"]);
});

for (const outcome of ["failed", "unknown"] as const) test(`SYS-15-D2: a real scheduled dependency ${outcome} keeps its outcome and never replays unknown work`, { timeout: 60_000 }, async t => {
  const f = await scheduleRuntimeFixture(t);
  f.execute(async () => { throw new ActionError(outcome === "unknown" ? "actions.outcome_unknown" : "actions.execution_failed", "External failure", { text_key: "" }); });
  const { scheduleId } = await f.sdk.invoke(scheduledOperationActions.add, { operation: "summarize", input: { text: "run" }, repeat: { rule: { unit: "day", every: 1 }, start: "2026-12-01", time: "08:30", time_zone: "UTC" } });
  const due = (await f.item(scheduleId)).next_at!;
  await f.tick(due);
  const item = await f.item(scheduleId);
  assert.deepEqual([item.runs[0]!.state, item.state, f.told().length], outcome === "unknown" ? ["unknown", "review", 1] : ["failed", "on", 1]);
  await f.tick(new Date(Date.parse(due) + 86_400_000).toISOString());
  assert.equal(f.calls(), outcome === "unknown" ? 1 : 2);
});

test("125-4b C-09 a sleeping plugin is started for its operation; one the project does not enable is refused, never started", { timeout: 60_000 }, async t => {
  const f = await scheduleRuntimeFixture(t), { project_id } = f.project, at = new Date(Date.now() + 3_600_000).toISOString();
  await f.sdk.invoke(scheduledOperationActions.add, { at, operation: "summarize", input: { text: "睡着时" } });
  // Nobody has the project open: only the clock runs.
  await f.host.closeProject(f.project.reference);
  const running = (id: string) => existingPartitionPluginHost(f.home)!.platform(id, project_id) !== undefined;
  assert.equal(running(f.id), false);
  assert.deepEqual([await fireScheduleDue(f.home, project_id, at), f.calls(), running(f.id)], [{ invoked: 1, failed: 0, skipped: 0 }, 1, true]);
  const off = builtinPluginUuid("ppt");
  await assert.rejects(startPartitionPeer(f.home, project_id, off), { code: "actions.plugin_unavailable" });
  assert.equal(running(off), false);
});

test("125-4b C-08 on a real Host, an operation whose plugin is turned off while it runs is left for the person, not called a failure", { timeout: 60_000 }, async t => {
  const f = await scheduleRuntimeFixture(t), at = new Date(Date.now() + 3_600_000).toISOString(), entered = Promise.withResolvers<void>();
  f.execute(async caller => { await caller.beforeEffect(); entered.resolve(); return new Promise((_resolve, reject) => { const stop = caller.execution_signal ?? caller.signal!; stop.addEventListener("abort", () => reject(stop.reason), { once: true }); }); });
  const { scheduleId } = await f.sdk.invoke(scheduledOperationActions.add, { at, operation: "summarize", input: { text: "做到一半" } });
  const fired = fireScheduleDue(f.home, f.project.project_id, at);
  await entered.promise;
  await existingPartitionPluginHost(f.home)!.platform(f.id, f.project.project_id)!.runtime.stop((await f.record()).install_id);
  await fired;
  const item = await f.item(scheduleId);
  assert.deepEqual([item.state, item.runs.map(run => run.state), f.told().map(row => (row.content.text as { key: string }).key)], ["review", ["unknown"], ["schedule.notification.operation-unsure"]]);
});
