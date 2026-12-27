import { requestRecords } from "./fixtures/plugin-requests.js";
import { declarationsOf, instructionPrompt, promptCall } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { defineAction, definePlugin } from "@molis-ai/molis-work-plugin-sdk";
import {
  assertPluginActionCurrent, createPluginBackgroundClient, createPluginModelClient, MemoryPluginRuntimeRepository, PluginRuntime, type PluginModelPort,
} from "@molis-ai/molis-work-plugin-runtime";
import { ActionError, type ActionCallContext, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";

import { pluginErrors, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ownersOf } from "./fixtures/isolated-host.js";

/**
 * PG-047 (S-18): once a model answer is handed to a call, the platform checks it again itself, whether the plugin calls
 * `validateResult()` or not. These run the real dispatcher (`ActionService`) and Runtime; the plugin's model client and background
 * client are the Runtime's own, over a gate whose `model:invoke` grant the test can take away and a model port whose answer the
 * test can make stale. A write here is what every platform write service does first (`assertPluginActionCurrent`), and only then
 * the row; RAC-333 in `tests/plugin-model-service.test.ts` proves the same through the Host's private storage.
 */

const PLUGIN = "718eaa84-cbb5-4a05-820f-0369f09359ed";
const MODEL = "model:invoke";
const PROBE = instructionPrompt("probe", "回答。"), prompt = promptCall(PROBE, "数据");
const empty = { type: "object" } as const;
const idInput = { type: "object", required: ["id"], properties: { id: { type: "string" } } } as const;

type Step = { step: string; outcome: string };
const outcome = async (run: () => unknown): Promise<string> =>
  Promise.resolve().then(run).then(() => "ok", error => error instanceof ActionError ? error.code : String(error));

async function openProbe() {
  const state = { revoked: false, stale: false };
  const seen: Step[] = [], rows: string[] = [];
  const service = new ActionService();
  const ask = defineAction<Record<string, never>, string>({ capability_id: `${PLUGIN}.ask`, operation: "command",
    action: { title: "ask", description: "调模型后写一行", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: [MODEL],
      scheduling: "concurrent", subject_kinds: [], input_schema: empty, output_schema: { type: "string" } } }, async () => "unused");
  const status = defineAction<{ id: string }, { state: string }>({ capability_id: `${PLUGIN}.status`, operation: "query",
    action: { title: "status", description: "后台执行的状态", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [MODEL], subject_kinds: [],
      input_schema: idInput, output_schema: { type: "object", required: ["state"], properties: { state: { type: "string" } } } } },
    async () => ({ state: "running" }));
  const start = defineAction<{ id: string }, { id: string; state: string }>({ capability_id: `${PLUGIN}.start`, operation: "command",
    action: { title: "start", description: "后台调模型后写一行", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: [MODEL],
      scheduling: "concurrent", subject_kinds: [], input_schema: idInput,
      output_schema: { type: "object", required: ["id", "state"], properties: { id: { type: "string" }, state: { type: "string" } } },
      background_job: { status: { capability_id: status.definition.capability_id }, id: "id", input: "id", state: "state", done: ["succeeded"], failed: ["failed"] } } },
    async () => ({ id: "unused", state: "running" }));
  const manifest: PluginManifest = { plugin_uuid: PLUGIN, name: "模型结果探针",
    publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission: MODEL, reason: "模型结果探针" }], capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, prompts: declarationsOf([PROBE]), actions: [ask.definition, status.definition, start.definition] };
  let background: Promise<unknown> | undefined;
  const definition = definePlugin({ manifest, async start(context) {
    const gate = { install_id: context.install_id, installation_generation: context.installation_generation, assertActive() {},
      installationPermissions: manifest.permissions.map(row => row.permission), requireGrant(permission: string) {
        if (state.revoked && permission === MODEL) throw pluginErrors.grant_denied(`Plugin 没有 ${MODEL} grant`, { key: "" });
        context.requireGrant(permission);
      } };
    const port: PluginModelPort = { choices: () => [], availability: () => ({ available: true }),
      async complete(_owner, _prompt, dispatch) {
        await dispatch.beforeDispatch();
        return { text: "回答", validateResult() { if (state.stale) throw new ActionError("actions.configuration_changed", "模型配置已改变", { text_key: "" }); } };
      } };
    const model = createPluginModelClient(manifest, port, gate), backgroundClient = createPluginBackgroundClient(gate).client;
    // What a platform write service does: check the running call, then write the row.
    const write = (row: string) => { assertPluginActionCurrent(gate); rows.push(row); };
    const after = async (control: Pick<ActionExecutionContext, "beforeEffect">, change: () => void) => {
      await model.complete(prompt);
      change();
      seen.push({ step: "beforeEffect", outcome: await outcome(() => control.beforeEffect()) });
      seen.push({ step: "write", outcome: await outcome(() => write("answer")) });
    };
    return { actions: [
      { ...ask.definition, handle: async (caller: ActionExecutionContext) => { await after(caller, () => { state.revoked = true; }); return "done"; } },
      { ...status.definition, handle: () => ({ state: "running" }) },
      { ...start.definition, handle: async (_caller: ActionExecutionContext, input: unknown) => {
        const handle = await backgroundClient.start(async control => { await after(control, () => { state.stale = true; }); return "done"; });
        background = handle.result;
        return { id: (input as { id: string }).id, state: "running" };
      } },
    ] };
  } });
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined,
    { owners: ownersOf(), actions: { registry: service, project_id: "project-one" } });
  // This fixture Host owns the definition, as the Host's build owns its own plugins.
  const installed = runtime.install({ definition, deployment: "local", grants: [MODEL] }).install;
  await runtime.start(installed.install_id);
  const caller: ActionCallContext = { actor_id: "alice", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "project-one", permissions: [MODEL] };
  return { service, caller, ask: ask.definition, start: start.definition, seen, rows, settled: () => background };
}

test("RAC-334 PG-047 S-18 once the installation's model:invoke is taken away after the model answered, the call's beforeEffect and its next write are refused and nothing is written, though the plugin never called validateResult", async () => {
  const probe = await openProbe();
  await probe.service.invoke(probe.caller, probe.ask, {});
  assert.deepEqual(probe.seen, [{ step: "beforeEffect", outcome: "plugin.grant_denied" }, { step: "write", outcome: "plugin.grant_denied" }]);
  assert.deepEqual(probe.rows, [], "the answer of a call that lost model:invoke wrote no row");
});

test("RAC-335 PG-047 S-18 background work the call accepted holds its model answers too: once the answer goes stale, the work's own beforeEffect and its next write are refused and nothing is written", async () => {
  const probe = await openProbe();
  await probe.service.invoke(probe.caller, probe.start, { id: "one" });
  assert.equal(await probe.settled(), "done");
  assert.deepEqual(probe.seen, [
    { step: "beforeEffect", outcome: "actions.configuration_changed" },
    { step: "write", outcome: "actions.configuration_changed" },
  ]);
  assert.deepEqual(probe.rows, [], "the stale answer wrote no row from the background work");
});

test("PR-41 / P0-31: real-Host pluginDatabaseClient rejects SQLite writes after model result goes stale even without calling reply.validateResult()", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const { pluginDatabaseClient } = await import("@molis-ai/molis-work-app-local-host/testing");
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec("CREATE TABLE items (id TEXT PRIMARY KEY)");

  const state = { stale: false };
  const service = new ActionService();
  const writeAction = defineAction<Record<string, never>, string>({
    capability_id: `${PLUGIN}.dbwrite`,
    operation: "command",
    action: {
      title: "dbwrite", description: "调模型后直接写 SQLite", kind: "operation", effect: "local_write",
      scope: "project", audiences: ["user"], permissions: [MODEL], scheduling: "concurrent",
      subject_kinds: [], input_schema: empty, output_schema: { type: "string" },
    },
  }, async () => "unused");
  const manifest: PluginManifest = {
    plugin_uuid: PLUGIN, name: "模型写库探针",
    publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [
      { permission: MODEL, reason: "model" },
      { permission: "storage:private", reason: "db" },
    ],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    prompts: declarationsOf([PROBE]), actions: [writeAction.definition],
  };
  let txError: unknown;
  const definition = definePlugin({
    manifest,
    async start(context) {
      const gate = {
        install_id: context.install_id,
        installation_generation: context.installation_generation,
        assertActive() {},
        installationPermissions: manifest.permissions.map(row => row.permission),
        requireGrant(permission: string) { context.requireGrant(permission); },
      };
      const port: PluginModelPort = {
        choices: () => [],
        availability: () => ({ available: true }),
        async complete(_owner, _prompt, dispatch) {
          await dispatch.beforeDispatch();
          return {
            text: "回答",
            validateResult() { if (state.stale) throw new ActionError("actions.configuration_changed", "模型配置已改变", { text_key: "common.error.conflict" }); },
          };
        },
      };
      const model = createPluginModelClient(manifest, port, gate);
      const dbClient = pluginDatabaseClient(
        { reader: sqlite, writer: sqlite, inTransaction: () => sqlite.isTransaction },
        { version: 1, read_permission: "storage:private", write_permission: "storage:private", schema: "" },
        permission => context.requireGrant(permission),
        gate as never,
        () => false,
        requestRecords(sqlite),
      );
      return {
        actions: [{
          ...writeAction.definition,
          handle: async () => {
            await model.complete(prompt);
            // Intentionally never calls reply.validateResult(); pluginDatabaseClient must still refuse!
            state.stale = true;
            try {
              await dbClient.transaction(tx => {
                tx.run("INSERT INTO items (id) VALUES (?)", ["stale-row"]);
              });
            } catch (error) {
              txError = error;
            }
            return "done";
          },
        }],
      };
    },
  });
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: ownersOf(), actions: { registry: service, project_id: "project-one" } });
  const installed = runtime.install({ definition, deployment: "local", grants: [MODEL, "storage:private"] }).install;
  await runtime.start(installed.install_id);
  const caller: ActionCallContext = { actor_id: "alice", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "project-one", permissions: [MODEL, "storage:private"] };
  await service.invoke(caller, writeAction.definition, {});
  assert.ok(txError instanceof ActionError);
  assert.equal(txError.code, "actions.configuration_changed");
  assert.deepEqual(sqlite.prepare("SELECT id FROM items").all(), [], "zero rows written after model went stale");
});
