import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { personalSpace } from "./fixtures/assistant-partition.js";
import { fakeBoundActionClient } from "@molis-ai/molis-work-test-kit";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ActionDefinition, ActionView, BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_STORE_BASELINE, AssistantService, AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";
import { EXECUTOR_MODES, roleOfCapability, roleViews } from "./fixtures/work-executor-fake.js";
import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { assistantFailureWords } from "../horizontal/assistant/dist/assistant-errors.js";
import { knownExecutors } from "../apps/local-host/dist/executor-offers.js";
import { WorkExecutor } from "../horizontal/assistant/dist/work-executor.js";

// S-62 (specs/archive/repository-anti-corruption PG-036, C8-3): the Assistant hands a part to a plugin only by the
// work-executor protocol and the plugin's id. A look-alike is not an executor; a plugin that is gone, unavailable or short of a role is
// refused and no other one takes its place; and nothing in the Assistant names a plugin.

const PLUGIN = "6cf4632e-98e7-4733-8503-c8effcdc63f2", KIND = "fixture_session", PROJECT = { project_id: "project", storage_key: "memory:project" };

/** A directory of executor providers; every call that reaches a role is counted by the plugin it reached. */
function directory(rows: Array<{ plugin: string; views: ActionView[]; prefix?: string }>) {
  const reached = new Map<string, string[]>();
  const actions: BoundActionClient = fakeBoundActionClient({ discover: async () => rows.flatMap(row => row.views),
    invoke: async <Input, Output>(definition: ActionDefinition<Input, Output>) => {
      // Resolved as the kernel does (W1-f): a named provider finds exactly its own registration; with none named, several are ambiguous.
      const named = (definition as { provider_id?: string }).provider_id;
      const matching = rows.filter(one => one.views.some(view => view.capability_id === definition.capability_id && (named === undefined || view.provider.provider_id === named)));
      if (matching.length !== 1) throw new ActionError(matching.length ? "actions.provider_ambiguous" : "actions.missing", "fixture resolution", { text_key: "" });
      const row = matching[0]!;
      const role = roleOfCapability(row.prefix ?? row.plugin, definition.capability_id);
      reached.set(row.plugin, [...reached.get(row.plugin) ?? [], role]);
      if (role === "state") return { modes: EXECUTOR_MODES, default_mode: "execute" } as Output;
      if (role === "session.open") return { session_id: "session-1" } as Output;
      if (role === "session.read") return { session_id: "session-1", title: "会话", mode: null, runs: [], runtime_session_id: null, recovery: null } as Output;
      if (role === "run.start") return { run_id: "run-1" } as Output;
      return { accepted: true } as Output;
    } });
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const host = { adapter: () => ({ readSession: async () => ({}), read: async () => null }), reviews: { list: () => [] }, newsForCaller: async () => null };
  const service = new AssistantService(store, { personalSpace, host: async () => host as never, authority: async () => { throw new Error("not used"); },
    personActions: async () => actions }, "web-user");
  /** A part the Assistant handed to that plugin, in the session it opened for it. */
  const part = () => {
    const above = store.create({ actor_id: "web-user", title: "上面", scope: "project", origin: null, project_ref: PROJECT });
    return store.create({ actor_id: "web-user", title: "做点什么", scope: "project", origin: { surface: "assistant" }, project_ref: PROJECT,
      executor: { kind: "plugin", plugin_id: PLUGIN, title: "样例 Agent", session_id: "session-1", runtime_session_id: "runtime-1" },
      delegated_by: { taskboard_id: "board", node_id: "step", title: above.title, acceptance: "好了", taken: { plugin_id: PLUGIN, role: { id: `plugin:${PLUGIN}/maker`, character_id: "maker" } } } }).work_id;
  };
  const say = (work_id: string, text = "做点什么") => service.send({ work_id, text, request_id: randomUUID() }, { project_ref: PROJECT });
  return { actions, reached, store, service, part, say };
}
const unavailable = (error: unknown) => (error as { code?: string }).code === "assistant.executor_unavailable", SCOPE = { homeDirectory: "", projectId: "project" };

test("RAC-440 S-62 a look-alike is not an executor: a provider short of a role, with the roles open to agents only, without a plugin id or without a session kind is not offered", async () => {
  const whole = roleViews(PLUGIN, "样例 Agent", KIND);
  const short = roleViews("f8308449-6616-479b-b089-5b0f2ae81788", "缺一个角色", "short_session", "run.control");
  const agentsOnly = roleViews("309a5b26-f6dd-48e8-a3a9-932c2f5da3d1", "只给 Agent", "agent_session").map((view): ActionView => ({ ...view, action: { ...view.action, audiences: ["agent"] } }));
  const anonymous = roleViews("14b65c0b-d534-4997-aa19-00facddb47c1", "没有插件标识", "anonymous_session").map((view): ActionView => ({ ...view, provider: { provider_id: view.provider.provider_id, kind: "plugin", title: view.provider.title } }));
  const kindless = roleViews("19c58189-7f08-4ebe-87db-57bf7d3c9e0a", "没有会话类型", "kindless_session").map((view): ActionView => ({ ...view, action: { ...view.action, subject_kinds: [] } }));
  const { actions, reached } = directory([{ plugin: PLUGIN, views: whole }, { plugin: "f8308449-6616-479b-b089-5b0f2ae81788", views: short }, { plugin: "309a5b26-f6dd-48e8-a3a9-932c2f5da3d1", views: agentsOnly },
    { plugin: "14b65c0b-d534-4997-aa19-00facddb47c1", views: anonymous }, { plugin: "19c58189-7f08-4ebe-87db-57bf7d3c9e0a", views: kindless }]);
  assert.deepEqual((await knownExecutors(actions, SCOPE)).filter(one => one.state).map(one => one.provider.plugin_id), [PLUGIN]);
  for (const [name, id] of [["short", "f8308449-6616-479b-b089-5b0f2ae81788"], ["agents", "309a5b26-f6dd-48e8-a3a9-932c2f5da3d1"], ["anonymous", "14b65c0b-d534-4997-aa19-00facddb47c1"], ["kindless", "19c58189-7f08-4ebe-87db-57bf7d3c9e0a"]]) {
    await assert.rejects(inAssistantPage("zh", () => WorkExecutor.bind(actions, id!)), unavailable, name);
    assert.equal(reached.get(id!), undefined, `${name}: none of its actions was called`);
  }
});

test("RAC-441 S-62 an executor whose actions are unavailable says why and is refused: none of its roles runs", async () => {
  const views = roleViews(PLUGIN, "样例 Agent", KIND).map(view => view.capability_id.endsWith(".run.start")
    ? { ...view, availability: { available: false as const, code: "actions.not_granted", reason: "Executor grant revoked" } } : view);
  const { actions, store, reached, part, say } = directory([{ plugin: PLUGIN, views }]), refused = { code: "assistant.executor_unavailable", kind: "invalid", text_key: "workbench.assistant.error.executor-revoked" };
  const [known] = await knownExecutors(actions, SCOPE, true);
  assert.equal(known!.state ?? null, null);
  assert.equal(assistantFailureWords(known!.problem), readWorkbenchText("workbench.assistant.error.executor-revoked"));
  const id = part();
  await assert.rejects(inAssistantPage("zh", () => say(id)), refused);
  assert.deepEqual(reached.get(PLUGIN)?.filter(role => role !== "session.read") ?? [], [], "where the part stands is all that was read there");
  assert.equal(store.rounds(id).length, 0, "no round was recorded");
});

test("RAC-442 S-62 a part whose plugin is gone is refused and no other provider takes its place: no round is recorded and nobody else is called", async () => {
  const mine = roleViews(PLUGIN, "样例 Agent", KIND), other = roleViews("c0c7cd8d-ea6f-453f-b561-fbb99b8e0628", "另一个 Agent", "other_session");
  const { store, reached, part, say } = directory([{ plugin: PLUGIN, views: mine }, { plugin: "c0c7cd8d-ea6f-453f-b561-fbb99b8e0628", views: other }]);
  const id = part(), objects = () => store.relations.forWork({ work_id: id, project_id: "project" }).length;
  await say(id);
  const rounds = store.rounds(id).length, had = objects();
  mine.length = 0;
  await assert.rejects(inAssistantPage("zh", () => say(id, "再来一轮")), unavailable);
  assert.equal(reached.get("c0c7cd8d-ea6f-453f-b561-fbb99b8e0628"), undefined, "the other provider was never called");
  assert.deepEqual([rounds, store.rounds(id).length, objects()], [1, rounds, had], "no round and no object was recorded for the refused one");
});

// Batch 113 W1-f: same names are allowed between plugins. Another plugin registering the executor's role actions under the same ids and
// versions is another provider: the work stays with the provider it was given to, and the look-alike is never called.
test("W1-f S-62 another plugin registering same-named executor roles does not take the work: every role call stays with the chosen provider", async () => {
  const IMPOSTOR = "2d7e3c41-8b5f-4c1a-9e6d-0f3a7b2c4e58";
  const mine = roleViews(PLUGIN, "样例 Agent", KIND);
  const lookAlike = mine.map((view): ActionView => ({ ...view, provider: { provider_id: IMPOSTOR, plugin_id: IMPOSTOR, kind: "plugin", title: "同名 Agent" } }));
  const { reached, part, say } = directory([{ plugin: PLUGIN, views: mine }, { plugin: IMPOSTOR, views: lookAlike, prefix: PLUGIN }]);
  const id = part();
  await say(id);
  assert.ok(reached.get(PLUGIN)?.includes("run.start"), "the chosen provider ran the round");
  assert.equal(reached.get(IMPOSTOR), undefined, "the same-named provider was never called");
  mine.length = 0;
  await assert.rejects(inAssistantPage("zh", () => say(id, "又一轮")), unavailable, "with its provider gone, the look-alike does not take its place");
  assert.equal(reached.get(IMPOSTOR), undefined);
});

test("RAC-443 S-62 the Assistant names no plugin: assistant-coding.ts is gone and no file of the Assistant spells Coding's id, its actions or its work kind", () => {
  const found: string[] = [];
  for (const folder of ["horizontal/assistant/src", "apps/local-host/src/assistant"]) for (const name of readdirSync(join(process.cwd(), folder)).filter(file => file.endsWith(".ts"))) {
    assert.notEqual(name, "assistant-coding.ts");
    const text = readFileSync(join(process.cwd(), folder, name), "utf8");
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
