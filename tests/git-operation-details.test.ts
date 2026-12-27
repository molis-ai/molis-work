import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { callerPlugin, startPlugin } from "./fixtures/plugin-callers.js";
import { gitHomeHost } from "./fixtures/git-home-host.js";
import { holdServicesAsGranted } from "./fixtures/home-runtime.js";

const NAMES = ["second", "third", "fourth", "fifth", "sixth"];
/**
 * What Git's `git.prepare-operation@1` and `git.operations@1` declare, and the repository read: a caller holds them (Git holds the review kinds);
 * `vcs:run` too, since Git's reads run git on the caller's holding (batch 113 #2627).
 */
const GRANTS = ["artifact:read", "storage:private", "workspace:read", "vcs:run"];

// What an approved Git operation produced is kept beside its review, since a receipt only says whether it happened; since batch 109-2
// that is the Git plugin's own storage, no longer a Home file (`git-operation-details.json`). Operations in different workspaces run at the
// same time when a person approves them together, and each keeps its own description: none overwrites another's. Git writes only in a
// project's output (SSC-15), so each workspace is the output of a project of its own, all in one Home.
test("Git operations approved together in several workspaces each keep what they produced", { timeout: 60_000 }, async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("this test sends nothing"); });
  const f = await gitHomeHost(t);
  const projects = [f, ...await Promise.all(NAMES.map(name => f.project(name)))];
  const plugin = callerPlugin("details", Object.fromEntries(GRANTS.map(grant => [grant, false])));
  for (const [index, { reference }] of projects.entries()) {
    const store = new LocalProjectDatabase(join(f.root, `plugins-${index}.sqlite`));
    t.after(() => store.close());
    await startPlugin(f.host, reference, store, plugin, { grants: GRANTS, dependencies: f.host.client(reference) });
    // The person's agreement to vcs:run, kept in the permission service as their enable records it (batch 113 P3).
    await holdServicesAsGranted(f.host, reference.project_id, plugin.id, GRANTS);
  }
  const reviews = f.agent.agentHost.reviews;
  const prepared = [];
  for (const { projectId, workspaceId: workspace_id } of projects) {
    const actions = plugin.actions(projectId);
    const summary = await actions.invoke(gitActions.inspect, { workspace_id, kind: "summary" });
    assert.ok(summary.outcome === "summary", "the fixture repository reads");
    const asked = await actions.invoke(gitActions.prepareOperation, { workspace_id, operation_id: `operation-${workspace_id}`, revision: summary.revision,
      operation: { action: "branch-create", name: "fixture-branch", checkout: false } });
    prepared.push({ projectId, ...asked });
  }
  // The person approves all of them at once: the operations run, and save what they produced, at the same time.
  const receipts = await Promise.all(prepared.map(({ review_id }) => reviews.respond({ review_id, version: reviews.get(review_id)!.reference.version, decision: "approve", actor_id: "web-user" })));
  assert.deepEqual(receipts.map(receipt => [receipt.status, receipt.effect_settled, receipt.effect_error]), projects.map(() => ["approved", true, null]));
  for (const { projectId, workspaceId: workspace_id, git } of projects) {
    const records = await plugin.actions(projectId).invoke(gitActions.operations, { workspace_id });
    // Git keeps its own words for what it produced, as the key and its arguments (drawn in the viewer's language).
    assert.deepEqual(records.items.map(record => [record.operation_id, record.outcome, record.detail_text && "key" in record.detail_text ? record.detail_text.key : null]),
      [[`operation-${workspace_id}`, "succeeded", "git.host.done-create"]], `${workspace_id} keeps what its operation produced`);
    assert.match(JSON.stringify(records.items[0]!.detail_text), /fixture-branch/u, `${workspace_id} names its own branch`);
    assert.match(git("branch", "--list", "fixture-branch"), /fixture-branch/u, `${workspace_id} has the branch`);
  }
  const { projectId, workspaceId: workspace_id } = f, actions = plugin.actions(projectId);
  const summary = await actions.invoke(gitActions.inspect, { workspace_id, kind: "summary" });
  assert.ok(summary.outcome === "summary");
  const ask = (operation_id: string) => actions.invoke(gitActions.prepareOperation, { workspace_id, operation_id, revision: summary.revision,
    operation: { action: "branch-create", name: operation_id, checkout: false } });
  const second = await ask("operation-next");
  const firstPage = await actions.invoke(gitActions.operations, { workspace_id, page_size: 1 });
  assert.deepEqual(firstPage.items.map(row => row.review_id), [second.review_id]);
  assert.ok(firstPage.next_cursor);
  // A folder holds one open review at a time: the person turns the second down before a newer one is asked for.
  await reviews.respond({ review_id: second.review_id, version: reviews.get(second.review_id)!.reference.version, decision: "reject", actor_id: "web-user" });
  await ask("operation-newest");
  const tail = await actions.invoke(gitActions.operations, { workspace_id, page_size: 1, cursor: firstPage.next_cursor });
  assert.deepEqual(tail.items.map(row => row.operation_id), [`operation-${workspace_id}`]);
  assert.equal(tail.next_cursor, null);
  const byId = await actions.invoke(gitActions.operations, { workspace_id, operation_id: `operation-${workspace_id}` });
  assert.deepEqual(byId.items, tail.items, "a stored draft can recover its receipt independently of the first page");
  assert.equal(existsSync(join(f.home, "git-operation-details.json")), false, "what a Git operation produced is the Git plugin's, not a Home file");
});
