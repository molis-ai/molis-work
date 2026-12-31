import { OVERVIEW_REFRESH_ENTRY_KEY } from "@molis-ai/molis-work-contracts/platform/plugin";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantWork, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { pluginInstallRecords, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import { SCHEDULE_PLUGIN_ID, scheduleActions, type ScheduleItem } from "@molis-ai/molis-work-plugin-schedule";
import { existingPartitionPluginHost, startPartitionPeer } from "../apps/local-host/dist/partition-plugin-hosts.js";
import { personOf, scheduleHome } from "./fixtures/schedule-home.js";
import { fireScheduleDue } from "./fixtures/schedule-runtime.js";
import { openTestHome } from "./fixtures/test-home.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

async function until<T>(read: () => Promise<T | undefined | false>, what: string): Promise<T> {
  const end = Date.now() + 20_000;
  for (;;) {
    const found = await read();
    if (found) return found;
    assert.ok(Date.now() < end, what);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

test("Schedule undo requires a fresh personal creation receipt and no edits or runs", { timeout: 60_000 }, async t => {
  const f = await scheduleHome(t, { model: false });
  const { client, person } = f;
  const at = new Date(Date.now() + 3_600_000).toISOString();
  const input = { title: "周报", instructions: "整理这周的工作。", at };
  const create = (request_id: string) => client.invoke(person, scheduleActions.createOnPage, { ...input, request_id });
  const undo = (id: string, creation_token: string) => client.invoke(person, scheduleActions.discard, { id, creation_token });
  const changed = { code: "actions.conflict", text_key: "schedule.error.discard-changed" };
  const invalid = { code: "actions.missing", text_key: "schedule.error.discard-invalid" };
  const first = await create("new");
  const { id } = first.item;
  assert.ok(first.creation_token);
  assert.deepEqual(await create("new"), { item: first.item }, "a replay cannot issue another receipt");
  await assert.rejects(client.invoke(person, scheduleActions.createOnPage, { ...input, title: "其他", request_id: "new" }), { code: "actions.request_reused" });
  const other = await create("other");
  assert.ok(other.creation_token);
  assert.equal("creation_token" in (await client.invoke(person, scheduleActions.create, input)), false, "the existing action contract is unchanged");
  await assert.rejects(undo(other.item.id, first.creation_token), invalid);
  await assert.rejects(undo(id, "unrelated"), invalid);
  await assert.rejects(client.invoke({ ...person, actor_id: "another-person" }, scheduleActions.discard, { id, creation_token: first.creation_token }), invalid);
  for (const audience of ["mcp", "agent", "workflow", "plugin"] as const) {
    const otherCaller = { ...person, audience };
    // A plugin must first present an identity issued by this host. The handler's own check is exercised by schedule.test.
    const denied = { code: audience === "plugin" ? "host.plugin_caller_invalid" : "actions.forbidden" };
    await assert.rejects(client.invoke(otherCaller, scheduleActions.createOnPage, { ...input, request_id: "attempt-" + audience }), denied);
    await assert.rejects(client.invoke(otherCaller, scheduleActions.discard, { id, creation_token: first.creation_token }), denied);
  }
  await assert.rejects(client.invoke({ ...person, permissions: ["schedule:read"] }, scheduleActions.discard,
    { id, creation_token: first.creation_token }), { code: "actions.forbidden" });
  assert.equal(scheduleActions.discard.action.plugin, false);
  assert.deepEqual(scheduleActions.discard.action.audiences, ["user"]);
  assert.deepEqual(await undo(id, first.creation_token), { discarded: true });
  await assert.rejects(undo(id, first.creation_token), invalid);
  await assert.rejects(f.item(id), { code: "schedule.not_found" });
  await assert.rejects(create("new"), { code: "schedule.not_found" });

  // Changing a task back does not restore the creation revision, even with identical visible fields.
  await client.invoke(person, scheduleActions.setEnabled, { id: other.item.id, enabled: false });
  await client.invoke(person, scheduleActions.setEnabled, { id: other.item.id, enabled: true });
  await assert.rejects(undo(other.item.id, other.creation_token), changed);
  assert.equal((await f.item(other.item.id)).state, "on");
  const ran = await create("run");
  assert.ok(ran.creation_token);
  await client.invoke(person, scheduleActions.run, { id: ran.item.id });
  await assert.rejects(undo(ran.item.id, ran.creation_token), changed);
  assert.equal((await f.item(ran.item.id)).runs[0]?.state, "failed", "even a failed run keeps its history");
  await client.invoke(person, scheduleActions.remove, { id: ran.item.id });
  await assert.rejects(undo(ran.item.id, ran.creation_token), invalid);

  const missed = await create("missed");
  assert.ok(missed.creation_token);
  await fireScheduleDue(f.home, f.project.project_id, new Date(Date.parse(at) + 3_600_000));
  assert.equal((await f.item(missed.item.id)).runs[0]?.state, "missed");
  await assert.rejects(undo(missed.item.id, missed.creation_token), changed);
  assert.equal((await f.item(missed.item.id)).runs[0]?.state, "missed");
});

test("125-4b a time opens an ordinary conversation that only reads, and the person goes on there as in any other", { timeout: 60_000 }, async t => {
  const f = await scheduleHome(t);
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
  const f = await scheduleHome(t, { model: false }), task = await f.create({ at: new Date(Date.now() + 3_600_000).toISOString() });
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

test("125-4b C-09 a plugin the project does not enable is refused, never started for a time of its own", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("没启用的插件", ["schedule"].map(builtinPluginUuid)), off = builtinPluginUuid("ppt");
  await f.host.actionClient(project.reference).discover(personOf(project.project_id));
  // An open project runs what it enables already; asked for while it is closed, only what it enables is started.
  await f.host.closeProject(project.reference);
  await assert.rejects(startPartitionPeer(f.home, project.project_id, off), { code: "actions.plugin_unavailable" });
  assert.equal(existingPartitionPluginHost(f.home)!.platform(off, project.project_id), undefined);
});
