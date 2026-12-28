import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { createRiskPlugin, riskActions as actions } from "@molis-ai/molis-work-plugin-risk";
import { createRiskActionHandlers } from "../plugins/native/risk/dist/actions.js";
import { RiskStore } from "../plugins/native/risk/dist/store.js";
import { ownerSyncFixture } from "./fixtures/plugin-sync-stores.js";

test("the directory includes accepted and mitigating risks in list order without closed risks", async t => {
  const home = await mkdtemp(join(tmpdir(), "risk-directory-"));
  const { client, manifest, close } = ownerSyncFixture(home, createRiskPlugin());
  t.after(async () => { close(); await rm(home, { recursive: true, force: true }); });
  const unused = (): never => { throw new Error("A directory read needs only the risk library"); };
  const handlers = createRiskActionHandlers({ read: run => run(new RiskStore(client)), write: unused, readSubject: unused, schedule: unused, now: unused });
  const id = manifest.plugin_uuid;
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...new Set(manifest.actions!.flatMap(action => action.action.permissions))] },
    plugins: [{
    id, actions: manifest.actions!.map(action => ({ ...action, provider: { kind: "plugin", title: "risk", provider_id: id }, availability: { available: true } })),
    invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!.handle({ ...caller, beforeEffect: async () => {} }, input),
  }],
  });
  await client.transaction(tx => {
    const store = new RiskStore(tx);
    const add = (id: string, title: string) => store.create(tx, {
      title, statement: "A delivery may slip", likelihood: "medium", impact: "high", treatment: "", owner_name: null, links: [],
    }, "owner", "2026-09-10T12:00:00Z", id);
    add("a", "Supplier");
    add("b", "Scope");
    add("c", "Budget");
    add("d", "Hiring");
    store.setStatus(tx, "b", "accepted", null, "owner", "2026-09-12T12:00:00Z");
    store.setStatus(tx, "c", "mitigating", null, "owner", "2026-09-11T12:00:00Z");
    store.setStatus(tx, "d", "closed", null, "owner", "2026-09-13T12:00:00Z");
  });
  assert.deepEqual(await boundActions.invoke(actions.directoryList, { limit: 10 }), { tools: { page: "directory", search: { key: "common.directory-list.search" } },
    sections: [{ rows: [
    { id: "b", title: "Scope", kind: "risk" }, { id: "c", title: "Budget", kind: "risk" }, { id: "a", title: "Supplier", kind: "risk" },
  ] }], more: 0 });
});
