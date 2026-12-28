import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { emptyFixedVersions } from "./fixtures/published-object.js";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { COGNIA_DATABASE, CogniaStore, cogniaActions, cogniaManifest, createCogniaActionHandlers } from "../plugins/native/cognia/dist/index.js";

test("the directory groups materials by domain in list order and keeps unfiled materials last", async t => {
  const db = memoryPluginDatabase(COGNIA_DATABASE.schema);
  t.after(() => db.close());
  const store = new CogniaStore({ ...db, run: (sql, args = []) => db.raw.prepare(sql).run(...args) });
  const work = store.createDomain("Work"), arts = store.createDomain("Arts");
  const empty = store.createDomain("Empty");
  t.mock.timers.enable({ apis: ["Date"] });
  const early = store.createMaterial({ title: "Draft", body: "Study", domain_id: arts.id });
  const plan = store.createMaterial({ title: "Plan", body: "Milestones", domain_id: work.id });
  t.mock.timers.tick(1);
  const late = store.createMaterial({ title: "Sketch", body: "Graphite", domain_id: arts.id });
  const loose = store.createMaterial({ title: "Notes", body: "Ideas" });

  const id = cogniaManifest.plugin_uuid;
  const action = cogniaManifest.actions!.find(item => item.capability_id === "cognia.directory.list")!;
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: action.action.permissions },
    plugins: [{
    id, actions: [{ ...action, provider: { provider_id: id, kind: "plugin", title: cogniaManifest.name }, availability: { available: true } }],
    invoke: (ref, input, caller, runtime) => {
      const handlers = createCogniaActionHandlers({ ...ownPartitionStores(run => run(store)), fixedVersions: emptyFixedVersions,
        actions: runtime.actions, model: () => ({}), ai: () => ({}), scan: async () => assert.fail("listing does not scan files") });
      return handlers.find(handler => handler.capability_id === ref.capability_id)!
        .handle({ ...caller, beforeEffect: async () => assert.fail("listing must not write") }, input);
    },
  }],
  });
  const tools = { page: "directory", search: { key: "cognia.directory.search" }, filters: [
    { id: "domain", label: { key: "cognia.field.domain" }, choices: [
      { value: "all", label: { key: "cognia.filter.all-domains" } }, { value: arts.id, label: { literal: "Arts" } },
      { value: empty.id, label: { literal: "Empty" } }, { value: work.id, label: { literal: "Work" } },
      { value: "unclassified", label: { key: "cognia.domain.unfiled" } },
    ] },
    { id: "source", label: { key: "cognia.field.source" }, choices: [
      { value: "all", label: { key: "cognia.filter.all-sources" } }, { value: "manual", label: { key: "cognia.source.manual" } },
    ] },
  ] };
  const artsSection = { title: "Arts", rows: [{ id: late.id, title: "Sketch", kind: "cognia_material" }, { id: early.id, title: "Draft", kind: "cognia_material" }] };
  assert.deepEqual(await boundActions.invoke(cogniaActions.directoryList, { limit: 4 }), { tools,
    sections: [
    artsSection,
    { title: "Work", rows: [{ id: plan.id, title: "Plan", kind: "cognia_material" }] },
    { title_text: { key: "cognia.domain.unfiled" }, rows: [{ id: loose.id, title: "Notes", kind: "cognia_material" }] },
  ], more: 0 });
  assert.deepEqual(await boundActions.invoke(cogniaActions.directoryList, { limit: 2 }), { tools,
    sections: [artsSection], more: 2 });
  const search = (domain: string) => boundActions.invoke(cogniaActions.directoryList, { limit: 1, search: "graphite",
    filters: [{ id: "source", value: "manual" }, { id: "domain", value: domain }] });
  assert.deepEqual((await search(arts.id)).sections.flatMap(section => section.rows.map(row => row.id)), [late.id]);
  assert.deepEqual((await search(work.id)).sections, []);
});
