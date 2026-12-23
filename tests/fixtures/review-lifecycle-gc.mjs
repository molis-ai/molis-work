import { reviewDecisionStorage } from "./review-decision-storage.ts";
import { testPermissionService } from "./test-permissions.ts";
import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";

const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store }), references = [];
async function create(id, finish) {
  const caller = { id }, execution = { id };
  references.push(new WeakRef(caller), new WeakRef(execution));
  queue.request({ reference: { owner: { kind: "agent-review", project_id: "project", plugin_id: "plugin", install_id: "install" }, id: id, version: "proposal-1" }, review_id: id, project_id: "project", plugin_id: "plugin", run: null,
    operation: { kind: "example-write", operation_id: id, workspace_id: "workspace", writes_workspace: true, directory: "/workspace", plugin_text: { owner: "review-plugin", key: "review-plugin.name" } }, kind: "operation",
    document: { kind: "operation", title_text: { owner: "review-plugin", key: "review-plugin.review.write" }, action_text: { owner: "review-plugin", key: "review-plugin.review.write.action" }, fields: [] },
    requested_at: new Date().toISOString(),
  }, { plugin_id: "plugin", install_id: "install", kind: "example-write", holds: () => caller.id === id });
  queue.registerDecisionHandler(id, async (input, commit) => {
    assert.equal(execution.id, id);
    return await commit();
  });
  if (finish === "reject") await queue.respond({ review_id: id, version: "proposal-1", decision: "reject", actor_id: "person" });
  else if (finish === "cancel") queue.cancel(id, { code: "actions.cancelled", text_key: "common.workspaces.cancelled" });
  else {
    await queue.respond({ review_id: id, version: "proposal-1", decision: "approve", actor_id: "person" });
    queue.consumeApproval(id);
    queue.settle(id, { ok: finish === "success", error: { code: "actions.execution_failed", text_key: "workbench.agent-review.error.effect-failed" } });
  }
}
function cancelDuringPublication() {
  const caller = { id: "observed" };
  references.push(new WeakRef(caller));
  const stop = queue.observe(request => queue.cancel(request.review_id, { code: "actions.cancelled", text_key: "common.workspaces.cancelled" }));
  queue.request({ reference: { owner: { kind: "agent-review", project_id: "project", plugin_id: "plugin", install_id: "install" }, id: "observed", version: "proposal-1" }, review_id: "observed", project_id: "project", plugin_id: "plugin", run: null,
    operation: { kind: "example-write", operation_id: "observed", workspace_id: "workspace", writes_workspace: true, directory: "/workspace", plugin_text: { owner: "review-plugin", key: "review-plugin.name" } }, kind: "operation",
    document: { kind: "operation", title_text: { owner: "review-plugin", key: "review-plugin.review.write" }, action_text: { owner: "review-plugin", key: "review-plugin.review.write.action" }, fields: [] },
    requested_at: new Date().toISOString(),
  }, { plugin_id: "plugin", install_id: "install", kind: "example-write", holds: () => caller.id === "observed" });
  stop();
}
try {
  for (const finish of ["reject", "cancel", "success", "failure"]) await create(finish, finish);
  cancelDuringPublication();
  let collected = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    await nextTurn(); globalThis.gc();
    if (references.every(reference => reference.deref() === undefined)) { collected = true; break; }
  }
  assert.ok(collected, "terminal reviews retain neither caller nor execution closures");
  assert.equal(queue.receipt("success").effect_settled, true);
  assert.deepEqual(queue.receipt("failure").effect_error, { code: "actions.execution_failed", text: { owner: "workbench", key: "workbench.agent-review.error.effect-failed" } });
} finally { queue.close(); }
