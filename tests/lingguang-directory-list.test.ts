import assert from "node:assert/strict";
import test from "node:test";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { shippedPack } from "./fixtures/shipped-language-file.js";
import { LINGGUANG_DATABASE, LingguangStore, createLingguangActionHandlers, lingguangActions, lingguangManifest } from "../plugins/native/lingguang/dist/index.js";

test("the directory lists kept sparks in creation order, including an idle conversation", async t => {
  t.after(installTextForTest({ locale: "zh", packs: [shippedPack(new URL("../plugins/native/lingguang/locales/zh.json", import.meta.url))] }));
  const db = memoryPluginDatabase(LINGGUANG_DATABASE.schema);
  t.after(() => db.close());
  const store = new LingguangStore({ ...db, run: (sql, args = []) => db.raw.prepare(sql).run(...args) }, "project");
  t.mock.timers.enable({ apis: ["Date"] });
  const first = store.create({ title: "Draft" });
  t.mock.timers.tick(1);
  const blank = store.create({});
  t.mock.timers.tick(1);
  store.update(first.id, { title: "Revised idea" });
  store.openConversation([first.id]);
  store.discard([store.create({ title: "Discarded" }).id]);

  const id = lingguangManifest.plugin_uuid;
  const action = lingguangManifest.actions!.find(item => item.capability_id === "lingguang.directory.list")!;
  const handlers = createLingguangActionHandlers({ ...ownPartitionStores(run => run(store)), modelAvailability: () => ({ available: true }) });
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: action.action.permissions },
    plugins: [{
    id, actions: [{ ...action, provider: { provider_id: id, kind: "plugin", title: lingguangManifest.name }, availability: { available: true } }],
    invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!
      .handle({ ...caller, beforeEffect: async () => assert.fail("listing must not write") }, input),
  }],
  });
  assert.deepEqual(await boundActions.invoke(lingguangActions.directoryList, { limit: 2 }), {
    tools: { page: "directory", search: { key: "common.directory-list.search" },
      add: { label: { key: "lingguang.intake.capture.verb" }, target: "intake", id: "capture" } },
    sections: [{ rows: [{ id: blank.id, title: "未命名想法", kind: "lingguang_spark" }, { id: first.id, title: "Revised idea", kind: "lingguang_spark" }] }], more: 0,
  });
});
