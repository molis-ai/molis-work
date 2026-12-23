import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { createTodoActionHandlers, todoActions as actions, todoManifest as manifest } from "@molis-ai/molis-work-plugin-todo";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";

test("the directory lists active to-dos in the all view's order and never asks the person to act on someone else's turn", async t => {
  const home = await mkdtemp(join(tmpdir(), "todo-directory-"));
  const store = openTodoStore(home);
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const handlers = createTodoActionHandlers(ownPartitionStores(run => run(store)));
  const id = manifest.plugin_uuid;
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...new Set(manifest.actions!.flatMap(action => action.action.permissions))] },
    plugins: [{
    id, actions: manifest.actions!.map(action => ({ ...action, provider: { kind: "plugin", title: "todo", provider_id: id }, availability: { available: true } })),
    invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!.handle({ ...caller, beforeEffect: async () => {} }, input),
  }],
  });
  const later = await boundActions.invoke(actions.create, { title: "Plan", due_date: "2026-09-13" });
  const waiting = await boundActions.invoke(actions.create, { title: "Reply", status: "waiting", due_date: "2026-09-12",
    waiting: { who: "Sam", what: "Review", follow_up_on: null } });
  const first = await boundActions.invoke(actions.create, { title: "Draft", important: true, status: "doing" });
  const done = await boundActions.invoke(actions.create, { title: "Done", status: "done" });
  await boundActions.invoke(actions.archive, { id: done.item.id, archived: true });
  await boundActions.invoke(actions.create, { title: "Cancelled", status: "cancelled" });
  await boundActions.invoke(actions.create, { title: "Sent", status: "done" });
  assert.deepEqual(await boundActions.invoke(actions.directoryList, { limit: 10 }), { sections: [{ rows: [
    { id: first.item.id, title: "Draft", kind: "todo_item", state: "running" }, { id: later.item.id, title: "Plan", kind: "todo_item" }, { id: waiting.item.id, title: "Reply", kind: "todo_item" },
  ] }], more: 0 });
});
