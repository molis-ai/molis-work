import assert from "node:assert/strict";
import test from "node:test";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { shippedPack } from "./fixtures/shipped-language-file.js";
import { DATASET_DATABASE, DatasetStore, createDatasetActionHandlers, datasetActions, datasetManifest } from "../plugins/native/dataset/dist/index.js";

test("the directory lists tables by last edit", async t => {
  t.after(installTextForTest({ locale: "zh", packs: [shippedPack(new URL("../plugins/native/dataset/locales/zh.json", import.meta.url))] }));
  const db = memoryPluginDatabase(DATASET_DATABASE.schema);
  t.after(() => db.close());
  const store = new DatasetStore({ ...db, run: (sql, args = []) => db.raw.prepare(sql).run(...args) }, "project");
  t.mock.timers.enable({ apis: ["Date"] });
  const first = store.create({ title: "Draft" });
  t.mock.timers.tick(1);
  const blank = store.create({});
  t.mock.timers.tick(1);
  store.update(first.id, { title: "Workshop attendance" });

  const id = datasetManifest.plugin_uuid;
  const action = datasetManifest.actions!.find(item => item.capability_id === "dataset.directory.list")!;
  const handlers = createDatasetActionHandlers({ ...ownPartitionStores(run => run(store)), modelAvailability: () => ({ available: true }) });
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: action.action.permissions },
    plugins: [{
    id, actions: [{ ...action, provider: { provider_id: id, kind: "plugin", title: datasetManifest.name }, availability: { available: true } }],
    invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!
      .handle({ ...caller, beforeEffect: async () => assert.fail("listing must not write") }, input),
  }],
  });
  assert.deepEqual(await boundActions.invoke(datasetActions.directoryList, { limit: 2 }), {
    tools: { page: "directory", search: { key: "common.directory-list.search" } },
    sections: [{ rows: [{ id: first.id, title: "Workshop attendance", kind: "dataset" }, { id: blank.id, title: "未命名数据表", kind: "dataset" }] }], more: 0,
  });

  // 121-2: shown elsewhere it is its name and size; nothing of its rows goes along.
  const shown = datasetManifest.actions!.find(item => item.capability_id === "dataset.presentation.values")!;
  store.update(first.id, { columns: [{ id: "c1", name: "Name", type: "text" }], rows: [{ id: "r1", cells: { c1: "SECRET" } }] } as never);
  const { items } = await handlers.find(handler => handler.capability_id === shown.capability_id)!.handle({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["dataset:read"], beforeEffect: async () => assert.fail("a read writes nothing") } as never,
    { subjects: [{ kind: "dataset", id: first.id }, { kind: "dataset", id: "gone" }], fields: ["title", "rows", "columns"] } as never) as { items: Array<{ state: string; values?: Record<string, unknown> }> };
  assert.deepEqual(items.map(one => [one.state, one.values?.title, one.values?.rows, one.values?.columns]), [["ok", "Workshop attendance", 1, 1], ["deleted", undefined, undefined, undefined]]);
  assert.doesNotMatch(JSON.stringify(items), /SECRET/);
});
