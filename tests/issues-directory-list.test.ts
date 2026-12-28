import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { issueActionHandlers, issuesActions as actions, issuesManifest as manifest } from "@molis-ai/molis-work-plugin-issues";
import { openIssuesSyncStore } from "./fixtures/plugin-sync-stores.js";

test("the directory follows creation order across issue pages and leaves out deleted records", async t => {
  const home = await mkdtemp(join(tmpdir(), "issues-directory-"));
  const owner = openIssuesSyncStore(home, "alice");
  t.after(async () => { owner.close(); await rm(home, { recursive: true, force: true }); });
  const handlers = issueActionHandlers(owner.store, async () => null);
  const id = manifest.plugin_uuid;
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...new Set(manifest.actions!.flatMap(action => action.action.permissions))] },
    plugins: [{
    id, actions: manifest.actions!.map(action => ({ ...action, provider: { kind: "plugin", title: "issues", provider_id: id }, availability: { available: true } })),
    invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!.handle({ ...caller, beforeEffect: async () => {} }, input),
  }],
  });
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 8, 10) });
  const create = (title: string) => boundActions.invoke(actions.create, { title, description: "Details", type: "bug" });
  for (let i = 0; i < 49; i++) await create("Earlier " + i);
  t.mock.timers.tick(1);
  const first = await create("First");
  t.mock.timers.tick(1);
  const last = await create("Last");
  t.mock.timers.tick(1);
  const removed = await create("Removed");
  await boundActions.invoke(actions.delete, { id: removed.id });
  await boundActions.invoke(actions.update, { id: first.id, title: "Edited" });
  assert.deepEqual(await boundActions.invoke(actions.directoryList, { limit: 2 }), { tools: { page: "directory", search: { key: "common.directory-list.search" },
      add: { label: { key: "issues.intake.issue.verb" }, target: "intake", id: "issue" } },
    sections: [{
    rows: [{ id: last.id, title: "Last" }, { id: first.id, title: "Edited" }],
  }], more: 49 });
  const found = await boundActions.invoke(actions.directoryList, { limit: 2, search: "EARLIER 2" });
  assert.equal(found.more, 9);
  assert.equal(found.sections[0]!.rows.length, 2);
  const rest = await boundActions.invoke(actions.directoryList, { limit: 10, offset: 2, search: "earlier 2" });
  assert.equal(rest.more, 0);
  assert.equal(new Set([...found.sections, ...rest.sections].flatMap(section => section.rows.map(row => row.id))).size, 11);
});
