import assert from "node:assert/strict";
import test from "node:test";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { shippedPack } from "./fixtures/shipped-language-file.js";
import { FORM_DATABASE, FormStore, createFormActionHandlers, formActions, formManifest } from "../plugins/native/form/dist/index.js";

test("the directory lists forms by last edit", async t => {
  t.after(installTextForTest({ locale: "zh", packs: [shippedPack(new URL("../plugins/native/form/locales/zh.json", import.meta.url))] }));
  const db = memoryPluginDatabase(FORM_DATABASE.schema);
  t.after(() => db.close());
  const store = new FormStore({ ...db, run: (sql, args = []) => db.raw.prepare(sql).run(...args) }, "project");
  t.mock.timers.enable({ apis: ["Date"] });
  const first = store.create({ title: "Draft" });
  t.mock.timers.tick(1);
  const blank = store.create({});
  t.mock.timers.tick(1);
  store.update(first.id, { title: "Workshop feedback" });

  const id = formManifest.plugin_uuid;
  const action = formManifest.actions!.find(item => item.capability_id === "form.directory.list")!;
  const handlers = createFormActionHandlers({ ...ownPartitionStores(run => run(store)), modelAvailability: () => ({ available: true }) });
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: action.action.permissions },
    plugins: [{
    id, actions: [{ ...action, provider: { provider_id: id, kind: "plugin", title: formManifest.name }, availability: { available: true } }],
    invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!
      .handle({ ...caller, beforeEffect: async () => assert.fail("listing must not write") }, input),
  }],
  });
  assert.deepEqual(await boundActions.invoke(formActions.directoryList, { limit: 2 }), {
    tools: { page: "directory", search: { key: "common.directory-list.search" } },
    sections: [{ rows: [{ id: first.id, title: "Workshop feedback", kind: "form" }, { id: blank.id, title: "未命名问卷", kind: "form" }] }], more: 0,
  });
});
