import assert from "node:assert/strict";
import test from "node:test";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { shippedPack } from "./fixtures/shipped-language-file.js";
import { PPT_DATABASE, PptStore, createPptActionHandlers, pptActions, pptManifest } from "../plugins/native/ppt/dist/index.js";

test("the directory lists presentations by last edit", async t => {
  const pack = shippedPack(new URL("../plugins/native/ppt/locales/zh.json", import.meta.url));
  t.after(installTextForTest({ locale: "zh", packs: [pack] }));
  const db = memoryPluginDatabase(PPT_DATABASE.schema);
  t.after(() => db.close());
  const store = new PptStore({ ...db, run: (sql, args = []) => db.raw.prepare(sql).run(...args) }, "project");
  t.mock.timers.enable({ apis: ["Date"] });
  const first = store.create({ title: "Draft" });
  t.mock.timers.tick(1);
  const blank = store.create({});
  t.mock.timers.tick(1);
  store.update(first.id, { title: "Workshop outline" });

  const id = pptManifest.plugin_uuid;
  const action = pptManifest.actions!.find(item => item.capability_id === "ppt.directory.list")!;
  const handlers = createPptActionHandlers(ownPartitionStores(run => run(store)));
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: action.action.permissions },
    plugins: [{
    id, actions: [{ ...action, provider: { provider_id: id, kind: "plugin", title: pptManifest.name }, availability: { available: true } }],
    invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!
      .handle({ ...caller, beforeEffect: async () => assert.fail("listing must not write") }, input),
  }],
  });
  assert.deepEqual(await boundActions.invoke(pptActions.directoryList, { limit: 2 }), {
    tools: { page: "directory", search: { key: "common.directory-list.search" } },
    sections: [{ rows: [{ id: first.id, title: "Workshop outline", kind: "presentation" }, { id: blank.id, title: pack.messages["ppt.deck.untitled"], kind: "presentation" }] }], more: 0,
  });
});
