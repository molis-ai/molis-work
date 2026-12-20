import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { memoryServiceHome } from "./fixtures/memory-service-home.js";
import { MemoryService, characterOwner, type MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_PERMISSIONS, MEMORY_PROVIDER_ID, memoryActions, memoryLearningActions, type MemoryWriteRequest } from "@molis-ai/molis-work-contracts/services/memory";
import { MEMORY_SETTING_KEYS, memorySettingActions } from "@molis-ai/molis-work-service-memory";
import { callerPlugin, projectPluginCaller } from "./fixtures/plugin-callers.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

async function memoryHome(t: Parameters<typeof memoryServiceHome>[0]) {
  const env = await memoryServiceHome(t, { projects: ["project-q4", "project-q1"], projectTitle: async id => id === "project-q4" ? "Q4 plan" : "Q1 plan" });
  return { home: env.home, service: await env.open() };
}

const work = (character: { id: string; title: string } | null, project = "project-q4"): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project, consumer: "assistant",
  work: { work_id: `work-${character?.id ?? "none"}-${project}`, title: "写周报" }, character });
// Real Character references look like this: a colon-separated artifact id.
const writer = { id: "character:project-onboarding-a2b1f6ba-bd73-43db-bcb7-e32f0d25fb3d:f7a122c9-7ea4-4dc8-8353-b49da5196add", title: "写作顾问" },
  analyst = { id: "character:project-onboarding-a2b1f6ba-bd73-43db-bcb7-e32f0d25fb3d:0b2c9d7e-1111-4a2b-9c3d-000000000002", title: "数据分析师" };
const personIn = (project: string | null): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project, consumer: "ui", person: true });
const texts = (items: ReadonlyArray<{ text: string }>) => items.map(item => item.text).sort();
/** The Assistant's way of keeping something: the Host hands the gate the messages the person typed (the third argument), and `said` points at one of them. These tests state that message in `said`. */
const keep = (service: MemoryService, caller: MemoryCaller, request: MemoryWriteRequest) => service.write(caller, request, { originals: request.said ? [request.said] : [] });

test("a Character's memory is used only in work that Character carries: not by another Character, not without one, not in another project; the person sees and switches it off in the project", { timeout: 60_000 }, async t => {
  const { service } = await memoryHome(t);
  await keep(service, work(null), { scope: "personal", text: "周报用要点列表", said: "周报用要点列表" });
  await keep(service, work(null), { scope: "project", text: "Q4 plan 的周报先写风险", said: "Q4 plan 的周报先写风险" });
  const kept = await keep(service, work(writer), { scope: "character", text: "写周报时语气克制，不用感叹号", said: "写周报时语气克制，不用感叹号" });
  assert.equal(kept.outcome, "written");
  assert.equal(kept.memory!.scope, "character");
  assert.equal(kept.memory!.character_id, writer.id);
  assert.equal(kept.memory!.character_title, "写作顾问");
  assert.match(kept.memory!.origin, /写周报/, "provenance names the work it was said in");
  // Without a Character carrying the work, there is nowhere to keep it.
  await assert.rejects(keep(service, work(null), { scope: "character", text: "x", said: "记住 x" }), { code: "memory.scope", text_key: "workbench.memory.error.no-character" });

  const query = { query: "写周报 语气 风险 要点" };
  assert.deepEqual(texts((await service.recall(work(writer), query)).items), ["Q4 plan 的周报先写风险", "写周报时语气克制，不用感叹号", "周报用要点列表"]);
  assert.deepEqual(texts((await service.recall(work(analyst), query)).items), ["Q4 plan 的周报先写风险", "周报用要点列表"], "another Character never gets it");
  assert.deepEqual(texts((await service.recall(work(null), query)).items), ["Q4 plan 的周报先写风险", "周报用要点列表"], "work no Character carries never gets it");
  assert.deepEqual(texts((await service.recall(work(writer, "project-q1"), query)).items), ["周报用要点列表"], "the same Character in another project: neither the project's nor its Q4 memories");

  // The Host supplies the exact character scope; the SDK recalls current entries when the Run starts.
  const run = await service.forRun({ ...work(writer), consumer: "agent" }, query);
  assert.ok(run);
  assert.deepEqual(run.pinned, [], "the Host recipe does not pre-read and pin a stale body");
  assert.deepEqual(run.scopes?.find(item => item.scope === "character"), { scope: "character", owner: characterOwner("project-q4", writer.id) });
  assert.equal(run.task, true);
  // A real Character reference is long: the owner stays a short key Prologue can store (at most 128 characters, one segment).
  assert.match(characterOwner("project-onboarding-a2b1f6ba-bd73-43db-bcb7-e32f0d25fb3d", "character:project-onboarding-a2b1f6ba-bd73-43db-bcb7-e32f0d25fb3d:f7a122c9-7ea4-4dc8-8353-b49da5196add"), /^pc-[0-9a-f]{40}$/);

  // The person sees it in the project's memories, named with its Character; not in another project.
  const listed = (await service.list(personIn("project-q4"))).items.find(item => item.scope === "character");
  assert.equal(listed?.character_title, "写作顾问");
  assert.equal(listed?.project_id, "project-q4");
  assert.equal((await service.list(personIn("project-q1"))).items.some(item => item.scope === "character"), false);
  // Switched off, it is no longer used even by its own Character.
  await service.change(personIn("project-q4"), { memory_id: kept.memory!.memory_id, action: "disable" });
  assert.deepEqual(texts((await service.recall(work(writer), query)).items), ["Q4 plan 的周报先写风险", "周报用要点列表"]);
  // Switching the project's “Agent 工作” off also closes that project's Character memories to Agent work.
  await service.change(personIn("project-q4"), { memory_id: kept.memory!.memory_id, action: "enable" });
  service.savePrefs(personIn("project-q4"), "project", { consumers: { agent: false } } as never);
  const agentRun = await service.recall({ ...work(writer), consumer: "agent" }, query);
  assert.deepEqual(texts(agentRun.items), ["周报用要点列表"]);
  assert.match(agentRun.reason ?? "", /project memory and role memory|role memory and project memory/);

  // Clearing the project clears what its page shows, its Characters' memories included; a change after the preview stops it.
  assert.equal((await service.list(personIn("project-q4"))).items.filter(item => item.scope !== "personal").length, 2);
  await keep(service, work(analyst), { scope: "character", text: "图表先给结论", said: "图表先给结论" });
  assert.equal((await service.list(personIn("project-q4"))).items.filter(item => item.scope !== "personal").length, 3, "nothing went");
  const expectedIds = (await service.list(personIn("project-q4"))).items.filter(item => item.scope !== "personal").map(item => item.memory_id).sort((a, b) => a.localeCompare(b));
  const cleared = await service.clearScope(personIn("project-q4"), "project");
  assert.deepEqual({ ...cleared, items: [...cleared.items].sort((a, b) => a.memory_id.localeCompare(b.memory_id)) }, {
    removed: 3, complete: true, items: expectedIds.map(memory_id => ({ memory_id, outcome: "completed" })),
  });
  assert.deepEqual(texts((await service.list(personIn("project-q4"))).items), ["周报用要点列表"]);
  assert.deepEqual(texts((await service.recall(work(writer), query)).items), ["周报用要点列表"]);
});

test("memories limited to a plugin, an object kind or a Goal come only where that holds; a plugin's own memories are read by that plugin alone and obey the person's switches", { timeout: 60_000 }, async t => {
  const { service } = await memoryHome(t);
  const person = personIn("project-q4");
  await service.write(person, { scope: "project", text: "表格插件里金额保留两位小数", applies: { plugin_ids: ["tables"] } });
  await service.write(person, { scope: "project", text: "改 Goal 的描述时保留原来的量化指标", applies: { object_kinds: ["goal"] } });
  await service.write(person, { scope: "project", text: "发布里程碑这个 Goal 用英文写进展", applies: { objects: [{ plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", kind: "goal", id: "goal-launch" }] } });
  await service.write(person, { scope: "project", text: "周报先写风险" });
  const at = (situation: object) => service.recall(work(null), { query: "金额 描述 进展 风险 周报", situation } as never).then(result => texts(result.items));
  assert.deepEqual(await at({}), ["周报先写风险"], "no plugin, object or Goal: only the unlimited one");
  assert.deepEqual(await at({ plugin_id: "tables" }), ["周报先写风险", "表格插件里金额保留两位小数"]);
  assert.deepEqual(await at({ plugin_id: builtinPluginUuid("pages") }), ["周报先写风险"], "another plugin never gets it");
  assert.deepEqual(await at({ object_kind: "goal", objects: [{ plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", kind: "goal", id: "goal-other" }] }), ["周报先写风险", "改 Goal 的描述时保留原来的量化指标"]);
  assert.deepEqual(await at({ object_kind: "goal", objects: [{ plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", kind: "goal", id: "goal-launch" }] }), ["发布里程碑这个 Goal 用英文写进展", "周报先写风险", "改 Goal 的描述时保留原来的量化指标"]);

  // A plugin keeps its own memories (namespace = its identity from the Host); only it reads them.
  const tables: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-q4", consumer: "plugin", plugin_id: "tables" };
  const pages: MemoryCaller = { ...tables, plugin_id: builtinPluginUuid("pages") };
  const own = await service.write(tables, { scope: "project", text: "上次导出用的是 CSV 格式", kind: "preference" });
  assert.equal(own.outcome, "written");
  assert.equal(own.memory!.source, "plugin");
  assert.equal(own.memory!.plugin_id, "tables");
  assert.deepEqual(own.memory!.approved_by, { by: "policy", policy: "plugin:tables", version: 1 });
  assert.match(own.memory!.origin, /Saved by plugin "tables"/);
  assert.ok((await service.recall(tables, { query: "导出 格式" })).items.some(item => item.text === "上次导出用的是 CSV 格式"));
  assert.equal((await service.recall(pages, { query: "导出 格式" })).items.some(item => item.text === "上次导出用的是 CSV 格式"), false, "another plugin never reads it");
  assert.equal((await service.recall(work(null), { query: "导出 格式" })).items.some(item => item.text === "上次导出用的是 CSV 格式"), false, "nor the Assistant");
  assert.ok((await service.list(person)).items.some(item => item.text === "上次导出用的是 CSV 格式" && item.source === "plugin"), "the person sees everything kept for them");
  // The person's switches hold for plugins: this plugin blocked → it neither writes nor reads; switched off for plugins → the same.
  service.savePrefs(person, "project", { plugins: { tables: { allowed: false, kinds: ["preference"] } } } as never);
  await assert.rejects(service.write(tables, { scope: "project", text: "再记一条" }), { code: "memory.forbidden", text_key: "workbench.memory.error.plugin-forbidden" });
  const blocked = await service.recall(tables, { query: "导出 格式 金额" });
  assert.deepEqual(blocked.items, [], "none of the project's memories, its own included");
  assert.match(blocked.reason ?? "", /Plugin.*project memory/);
  service.savePrefs(person, "project", { plugins: { tables: { allowed: true, kinds: ["preference", "convention"] } }, consumers: { plugin: false } } as never);
  await assert.rejects(service.write(tables, { scope: "project", text: "再记一条" }), { code: "memory.forbidden", text_key: "workbench.memory.error.plugin-forbidden" });
  // A disabled plugin memory stays off even for its own plugin.
  service.savePrefs(person, "project", { consumers: { plugin: true } } as never);
  await service.change(person, { memory_id: own.memory!.memory_id, action: "disable" });
  assert.equal((await service.recall(tables, { query: "导出 格式" })).items.some(item => item.text === "上次导出用的是 CSV 格式"), false);
});

// Ordinary platform Memory reads, writes and management remain closed to plugin callers.
// C2 separately exposes owner-bound learning enqueue/form; directory visibility does not supply a project or source owner.
// This issued project plugin (a plugin runs in a partition, batch 109-3) proves the source-owner refusal; formation-owner and installation
// gates have their own C2 regressions.

test("only owner-bound learning commands are offered to plugins; personal preference reads are listed as unavailable", { timeout: 60_000 }, async t => {
  // A plugin that declares and holds every memory permission, started by the Host: the call context it presents carries the caller the Host issued it.
  const tables = callerPlugin("memorytables", Object.fromEntries(MEMORY_PERMISSIONS.map(permission => [permission, true])));
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [tables.definition] } });
  const project = await f.project("Memory plugin actions"), host = f.host, reference = project.reference, client = host.actionClient(reference);
  const plugin: ActionCallContext = await projectPluginCaller(host, reference, tables, [...MEMORY_PERMISSIONS]);
  const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...MEMORY_PERMISSIONS] };
  const agent: ActionCallContext = { actor_id: "agent:coding-1", project_id: project.project_id, audience: "agent", principal: { kind: "assistant" }, permissions: [...MEMORY_PERMISSIONS] };
  const ofMemory = (views: readonly { provider: { provider_id: string }; capability_id: string }[]) => views.filter(view => view.provider.provider_id === MEMORY_PROVIDER_ID).map(view => view.capability_id).sort();

  // The ordinary memory actions still have no plugin audience; the two C2 source-owner commands are separate.
  for (const action of [memoryActions.recall, memoryActions.list, memoryActions.write, memoryActions.erase]) {
    assert.equal(action.action.audiences.includes("plugin" as never), false, action.capability_id);
    assert.equal(action.action.plugin, false, action.capability_id);
  }
  assert.equal(memoryActions.change.action.audiences.includes("plugin" as never), false, memoryActions.change.capability_id);
  // The settings contract publishes read metadata to agents and plugins. The Memory owner marks it unavailable to both.
  const learning = ["memory.learning.enqueue", "memory.learning.form"];
  const preferenceRead = memorySettingActions.read.capability_id;
  for (const [views, ordinary] of [
    [await client.discover(plugin), learning], [await host.inspectActions(plugin, reference), learning],
    [await client.discover(agent), ["memory.erase", "memory.list", "memory.recall", "memory.write"]],
  ] as const) {
    assert.deepEqual(ofMemory(views), [...ordinary, preferenceRead].sort());
    const status = views.find(row => row.capability_id === preferenceRead)?.availability;
    assert.ok(status && !status.available && status.code === "memory.forbidden");
  }
  for (const caller of [plugin, agent]) {
    await assert.rejects(client.invoke(caller, memorySettingActions.read, { keys: [MEMORY_SETTING_KEYS.personal] }), { code: "memory.forbidden" });
  }

  // A call from a plugin is refused whatever the permission it holds, and nothing was kept.
  const asPerson = bindActionClient(client, () => person);
  const call = (action: { capability_id: string }, input: unknown) => client.invoke(plugin, { capability_id: action.capability_id, provider_id: MEMORY_PROVIDER_ID }, input);
  const forbidden = { code: "actions.forbidden" };
  await assert.rejects(call(memoryActions.write, { scope: "personal", text: "表格默认按日期倒序" }), forbidden);
  await assert.rejects(call(memoryActions.recall, { query: "表格 日期 排序" }), forbidden);
  await assert.rejects(call(memoryActions.list, {}), forbidden);
  await assert.rejects(call(memoryActions.remove, { memory_id: "m1", expected_version: 1 }), forbidden);
  await assert.rejects(call(memoryActions.erase, { memory_id: "m1", passage: "secret" }), forbidden);
  // This issued project plugin is not the source owner of a session it does not own; the source-owner gate refuses both commands.
  await assert.rejects(call(memoryLearningActions.enqueue, { session_id: "not-owned-session", run_id: "not-owned-run" }), { code: "memory.forbidden" });
  await assert.rejects(call(memoryLearningActions.form, { session_id: "not-owned-session", run_id: "not-owned-run", task_key: "not-owned-task" }), { code: "memory.forbidden" });
  assert.deepEqual((await asPerson.invoke(memoryActions.list, {})).items, []);
  assert.deepEqual((await asPerson.invoke(memoryActions.candidates, {})).candidates, []);
});
