import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { directHandoffLink, holdInstance, manualLink, newStation, workflowsActions, workflowsManifest as manifest,
  type WorkflowLink } from "@molis-ai/molis-work-plugin-workflows";
import { createWorkflowsSearchHandlers } from "../plugins/native/workflows/dist/search.js";
import { openWorkflowsStore } from "./fixtures/plugin-home-stores.js";

test("the directory follows workflow edits and prioritizes a request for review over another active run", async t => {
  const home = await mkdtemp(join(tmpdir(), "workflows-directory-"));
  const store = openWorkflowsStore(home, "isolated-test-project");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const handlers = createWorkflowsSearchHandlers(store.partition, run => run(store));
  const id = manifest.plugin_uuid;
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...new Set(manifest.actions!.flatMap(action => action.action.permissions))] },
    plugins: [{
    id, actions: manifest.actions!.map(action => ({ ...action, provider: { kind: "plugin", title: "workflows", provider_id: id }, availability: { available: true } })),
    invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!.handle({ ...caller, beforeEffect: async () => {} }, input),
  }],
  });
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 8, 10) });
  const stations = [newStation("notes"), newStation("drafts")];
  const create = (title: string, link: WorkflowLink) => {
    t.mock.timers.tick(1);
    return store.create({ title, chain: { stations, links: [link] } });
  };
  const item = { plugin: "notes", item_id: "one", title: "Notes" };
  const idle = create("Draft", directHandoffLink());
  const live = create("Send", directHandoffLink());
  const manual = create("Check", manualLink());
  const review = create("Review", { ...manualLink(), kind: "judgment", judgment: { capability_id: "review", provider_id: "judge" }, pass: ["ok"] });
  store.startInstance(manual, item);
  const held = store.startInstance(review, item);
  store.saveInstance(held, holdInstance(held, held.current, { at: held.created_at, reason: "judgment",
    verdict: { status: "needs_review", passed: false, choice: null, confidence: null, function_key: "review" } }));
  store.startInstance(review, item);
  store.startInstance(live, item);
  t.mock.timers.tick(1);
  store.update(idle.workflow_id, { title: "Write" });
  assert.deepEqual(await boundActions.invoke(workflowsActions.directoryList, { limit: 10 }), { sections: [{ rows: [
    { id: idle.workflow_id, title: "Write", kind: "workflow" }, { id: review.workflow_id, title: "Review", kind: "workflow", state: "waiting" },
    { id: manual.workflow_id, title: "Check", kind: "workflow", state: "waiting" }, { id: live.workflow_id, title: "Send", kind: "workflow", state: "running" },
  ] }], more: 0 });
});
