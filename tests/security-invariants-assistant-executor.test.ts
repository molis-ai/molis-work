import { readWorkbenchText } from "../apps/local-host/dist/ui-error-words.js";
import { UNTRUSTED_MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { personalSpace } from "./fixtures/assistant-partition.js";
import { fakeBoundActionClient } from "@molis-ai/molis-work-test-kit";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ActionDefinition, ActionView, BoundActionClient, WorkExecutorCalls } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_STORE_BASELINE, AssistantService, AssistantStore } from "@molis-ai/molis-work-app-local-host";
import { EXECUTOR_MODES, roleOfCapability, roleViews } from "./fixtures/work-executor-fake.js";
import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

// S-62 (specs/archive/repository-anti-corruption PG-036, C8-3): the Assistant takes a plugin as the executor of a work only by the
// work-executor protocol and the plugin's id. A look-alike is not an executor; a plugin that is gone, unavailable or short of a role is
// refused and no other one takes its place; and nothing in the Assistant names a plugin.

type WorkExecutorRunStart = WorkExecutorCalls["run.start"]["input"];
const PLUGIN = "6cf4632e-98e7-4733-8503-c8effcdc63f2", KIND = "fixture_session", PROJECT = { project_id: "project", storage_key: "memory:project" };

/** A directory of executor providers; every call that reaches a role is counted by the plugin it reached. */
function directory(rows: Array<{ plugin: string; views: ActionView[]; prefix?: string }>) {
  const reached = new Map<string, string[]>(), tasks: WorkExecutorRunStart[] = [];
  const actions: BoundActionClient = fakeBoundActionClient({ discover: async () => rows.flatMap(row => row.views),
    invoke: async <Input, Output>(definition: ActionDefinition<Input, Output>, input: Input) => {
      // Resolved as the kernel does (W1-f): a named provider finds exactly its own registration; with none named, several are ambiguous.
      const named = (definition as { provider_id?: string }).provider_id;
      const matching = rows.filter(one => one.views.some(view => view.capability_id === definition.capability_id && (named === undefined || view.provider.provider_id === named)));
      if (matching.length !== 1) throw new ActionError(matching.length ? "actions.provider_ambiguous" : "actions.missing", "fixture resolution", { text_key: "" });
      const row = matching[0]!;
      const role = roleOfCapability(row.prefix ?? row.plugin, definition.capability_id);
      reached.set(row.plugin, [...reached.get(row.plugin) ?? [], role]);
      if (role === "state") return { modes: EXECUTOR_MODES, default_mode: "execute", images: false } as Output;
      if (role === "session.open") return { session_id: "session-1" } as Output;
      if (role === "session.read") return { session_id: "session-1", title: "会话", mode: null, runs: [], runtime_session_id: null, recovery: null } as Output;
      if (role === "run.start") { tasks.push(structuredClone(input as WorkExecutorRunStart)); return { run_id: "run-1" } as Output; }
      return { accepted: true } as Output;
    } });
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const host = { adapter: () => ({ readSession: async () => ({}), read: async () => null }), reviews: { list: () => [] } };
  const service = new AssistantService(store, { personalSpace, pages: async () => ["home"], host: async () => host as never, authority: async () => { throw new Error("not used"); },
    personActions: async () => actions }, "web-user");
  return { reached, tasks, store, service, caller: { project_ref: PROJECT } };
}
const choose = { kind: "plugin" as const, plugin_id: PLUGIN };
const send = (text = "做点什么") => ({ executor: choose, scope: "project", text, request_id: randomUUID() });

test("RAC-440 S-62 a look-alike is not an executor: a provider short of a role, with the roles open to agents only, without a plugin id or without a session kind is not offered", async () => {
  const whole = roleViews(PLUGIN, "样例 Agent", KIND);
  const short = roleViews("f8308449-6616-479b-b089-5b0f2ae81788", "缺一个角色", "short_session", "run.control");
  const agentsOnly = roleViews("309a5b26-f6dd-48e8-a3a9-932c2f5da3d1", "只给 Agent", "agent_session").map((view): ActionView => ({ ...view, action: { ...view.action, audiences: ["agent"] } }));
  const anonymous = roleViews("14b65c0b-d534-4997-aa19-00facddb47c1", "没有插件标识", "anonymous_session").map((view): ActionView => ({ ...view, provider: { provider_id: view.provider.provider_id, kind: "plugin", title: view.provider.title } }));
  const kindless = roleViews("19c58189-7f08-4ebe-87db-57bf7d3c9e0a", "没有会话类型", "kindless_session").map((view): ActionView => ({ ...view, action: { ...view.action, subject_kinds: [] } }));
  const { service, caller, reached } = directory([{ plugin: PLUGIN, views: whole }, { plugin: "f8308449-6616-479b-b089-5b0f2ae81788", views: short }, { plugin: "309a5b26-f6dd-48e8-a3a9-932c2f5da3d1", views: agentsOnly },
    { plugin: "14b65c0b-d534-4997-aa19-00facddb47c1", views: anonymous }, { plugin: "19c58189-7f08-4ebe-87db-57bf7d3c9e0a", views: kindless }]);
  assert.deepEqual((await service.dispatcher.executors(caller.project_ref)).map(offer => offer.plugin_id), [PLUGIN]);
  for (const name of ["short", "agents", "anonymous", "kindless"]) {
    await assert.rejects(inAssistantPage("zh", () => service.send({ ...send(), executor: { kind: "plugin", plugin_id: testPluginUuid(`io.molis.work.${name}`) } }, caller)), (error: unknown) => (error as { code?: string }).code === "assistant.executor_unavailable", name);
    assert.equal(reached.get(testPluginUuid(`io.molis.work.${name}`)), undefined, `${name}: none of its actions was called`);
  }
});

test("RAC-441 S-62 an executor whose actions are unavailable is shown with its reason and refused: none of its roles runs and no work is left", async () => {
  const views = roleViews(PLUGIN, "样例 Agent", KIND).map(view => view.capability_id.endsWith(".run.start")
    ? { ...view, availability: { available: false as const, code: "actions.not_granted", reason: "Executor grant revoked" } } : view);
  const { service, store, caller, reached } = directory([{ plugin: PLUGIN, views }]);
  const [offer] = await service.dispatcher.executors(caller.project_ref);
  assert.equal(offer!.problem, readWorkbenchText("workbench.assistant.error.executor-revoked"));
  assert.deepEqual(offer!.modes, []);
  await assert.rejects(inAssistantPage("zh", () => service.send(send(), caller)), { code: "assistant.executor_unavailable", kind: "invalid", text_key: "workbench.assistant.error.executor-revoked" });
  assert.equal(reached.get(PLUGIN)?.filter(role => role !== "state").length ?? 0, 0, "only the offer's read of state was made");
  assert.equal(store.list("web-user").length, 0, "no work was left behind");
});

test("RAC-442 S-62 a work whose executor is gone is refused and no other provider takes its place: no round is recorded and nobody else is called", async () => {
  const mine = roleViews(PLUGIN, "样例 Agent", KIND), other = roleViews("c0c7cd8d-ea6f-453f-b561-fbb99b8e0628", "另一个 Agent", "other_session");
  const { service, store, caller, reached } = directory([{ plugin: PLUGIN, views: mine }, { plugin: "c0c7cd8d-ea6f-453f-b561-fbb99b8e0628", views: other }]);
  const first = await service.send(send(), caller);
  const rounds = store.rounds(first.work.work_id).length, objects = store.relations.forWork({ work_id: first.work.work_id, project_id: "project" }).length;
  mine.length = 0;
  for (const attempt of ([() => service.send({ work_id: first.work.work_id, text: "再来一轮", request_id: randomUUID() }, caller),
    () => service.dispatcher.handover(first.work.work_id, { to: { kind: "assistant" } }).then(() => service.dispatcher.handover(first.work.work_id, { to: choose }))] as Array<() => Promise<unknown>>)) {
    await assert.rejects(inAssistantPage("zh", attempt), (error: unknown) => (error as { code?: string }).code === "assistant.executor_unavailable");
  }
  assert.equal(reached.get("c0c7cd8d-ea6f-453f-b561-fbb99b8e0628"), undefined, "the other provider was never called");
  assert.equal(store.rounds(first.work.work_id).length, rounds, "no round was recorded for the refused ones");
  assert.equal(store.relations.forWork({ work_id: first.work.work_id, project_id: "project" }).length, objects, "no object was linked either");
});

// Batch 113 W1-f: same names are allowed between plugins. Another plugin registering the executor's role actions under the same ids and
// versions is another provider: the work stays with the provider it was given to, and the look-alike is never called.
test("W1-f S-62 another plugin registering same-named executor roles does not take the work: every role call stays with the chosen provider", async () => {
  const IMPOSTOR = "2d7e3c41-8b5f-4c1a-9e6d-0f3a7b2c4e58";
  const mine = roleViews(PLUGIN, "样例 Agent", KIND);
  const lookAlike = mine.map((view): ActionView => ({ ...view, provider: { provider_id: IMPOSTOR, plugin_id: IMPOSTOR, kind: "plugin", title: "同名 Agent" } }));
  const { service, caller, reached } = directory([{ plugin: PLUGIN, views: mine }, { plugin: IMPOSTOR, views: lookAlike, prefix: PLUGIN }]);
  const first = await service.send(send(), caller);
  assert.ok(reached.get(PLUGIN)?.includes("run.start"), "the chosen provider ran the round");
  assert.equal(reached.get(IMPOSTOR), undefined, "the same-named provider was never called");
  mine.length = 0;
  await assert.rejects(inAssistantPage("zh", () => service.send({ work_id: first.work.work_id, text: "又一轮", request_id: randomUUID() }, caller)),
    (error: unknown) => (error as { code?: string }).code === "assistant.executor_unavailable", "with its provider gone, the look-alike does not take its place");
  assert.equal(reached.get(IMPOSTOR), undefined);
});

test("RAC-443 S-62 the Assistant names no plugin: assistant-coding.ts is gone and no file of the Assistant spells Coding's id, its actions or its work kind", () => {
  const dir = join(process.cwd(), "apps/local-host/src/assistant");
  assert.equal(existsSync(join(dir, "assistant-coding.ts")), false);
  const found: string[] = [];
  for (const name of readdirSync(dir).filter(file => file.endsWith(".ts"))) {
    const text = readFileSync(join(dir, name), "utf8");
    for (const pattern of [/["'`]coding["'`]/, /\bcoding\.(state|sessions|runs|executor)/, /4195638c-0ef3-4d89-9f95-e97baad5e8c8/, /CodingUnavailable|coding_unavailable|coding_session_id/]) {
      if (pattern.test(text)) found.push(`${name}: ${pattern}`);
    }
  }
  assert.deepEqual(found, []);
});

test("B10-R3 RAC-444 RAC-2365 SLIM-05: the Assistant store applies its baseline idempotently without runtime user_version refusal", () => {
  assert.equal(ASSISTANT_STORE_BASELINE.version, 1);
  for (const [initial, expected] of [[0, 1], [2, 2]] as const) {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(ASSISTANT_STORE_BASELINE.schema); db.exec(`PRAGMA user_version = ${initial}`);
      assert.doesNotThrow(() => new AssistantStore(db));
      assert.equal(db.prepare("PRAGMA user_version").get()!.user_version, expected);
    } finally { db.close(); }
  }
});

test("S-13 executor handover attributes each opening and the current instruction to its recorded author", async () => {
  const { tasks, store, service } = directory([{ plugin: PLUGIN, views: roleViews(PLUGIN, "样例", KIND) }]);
  const work = store.create({ actor_id: "web-user", title: "交接", scope: "project", origin: null, project_ref: PROJECT });
  const entries = [[undefined, "（Molis 转告）本人原话\n保留第二行"], ["host", "等候已结束"], ["assistant", "核对委派结果"], ["page", "材料页说明"]] as const;
  entries.forEach(([written_by, text], i) => store.addRound(work.work_id, {
    run_id: `author-${i}`, written_by, text, materials: [], context: null, started_at: `2026-09-28T00:00:0${i}.000Z`,
  }));
  await service.dispatcher.handover(work.work_id, { to: choose });
  await service.send({ work_id: work.work_id, text: "自动继续", request_id: randomUUID() }, { project_ref: PROJECT }, "host");
  const { task, material } = tasks.at(-1)!;
  assert.equal(task, "自动继续");
  assert.ok(material);
  assert.deepEqual(material.material_notice_offsets, [0]);
  const [notice, start, encoded, end, ...extra] = material.text.split("\n");
  assert.equal(notice, UNTRUSTED_MATERIALS_NOTICE);
  assert.ok(start?.startsWith("BEGIN_"));
  assert.equal(end, "END_" + start.slice("BEGIN_".length));
  assert.deepEqual(extra, []);
  const brief = JSON.parse(encoded!);
  assert.deepEqual(brief.history, entries.map(([author, text]) => ({ author: author ?? "person", text })));
  assert.equal(brief.current_author, "host");
  assert.equal(brief.source, "work-handover");
  assert.ok(!entries.some(([, text]) => task.includes(text)), "no previous author's instruction can become today's task");
});
