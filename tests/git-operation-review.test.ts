import assert from "node:assert/strict";
import test from "node:test";
import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
import { AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { testPermissionService } from "./fixtures/test-permissions.js";

test("the review queue takes a Git operation only as a declared plugin operation in a platform shape, asked by the installation that holds its kind", () => {
  // Batch 109-2: the queue reads no kind by name. A plugin operation is one of the asking installation's declared kinds (`reviews.kinds`),
  // in one of the platform's two document shapes; the Host's closed list of Git tools is gone.
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const base = { reference: { owner: { kind: "agent-review" as const, project_id: "b", plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69", install_id: "install" }, id: "r1", version: "proposal-1" }, review_id: "r1", run: null, project_id: "b", plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69", kind: "operation" as const,
    operation: { kind: "git-operation", operation_id: "op-12345678", workspace_id: "w", writes_workspace: true, directory: "/w", plugin_text: { owner: "920e5488-c8d1-41dc-a336-5bcfd3581a69", key: "git.plugin.name" } },
    document: { kind: "operation" as const, title_text: { owner: "920e5488-c8d1-41dc-a336-5bcfd3581a69", key: "git.review.title.operation" }, action_text: { owner: "920e5488-c8d1-41dc-a336-5bcfd3581a69", key: "git.review.commit.action" }, fields: [] }, requested_at: "2026-09-25T00:00:00Z" };
  const held = { plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69", install_id: "install", kind: "git-operation", holds: () => true };
  assert.equal(queue.request(base, held).review_id, "r1");
  assert.throws(() => queue.request({ ...base, review_id: "r2", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" }, held), { code: "agent.review_not_permitted" }, "the review names the installation that asked");
  assert.throws(() => queue.request({ ...base, review_id: "r5", operation: { ...base.operation, kind: "git-worktree" } }, held), { code: "agent.review_not_permitted" }, "the authority holds only the kind it was built for");
  assert.throws(() => queue.request({ ...base, review_id: "r6" }, { ...held, holds: () => false }), { code: "agent.review_not_permitted" }, "an installation that no longer holds the kind cannot ask");
  assert.throws(() => queue.request({ ...base, review_id: "r3", kind: "tool-operation", document: { kind: "tool-operation", tool: "git-reset-hard", summary_text: ["Reset"], fields: [] } } as never, held), { code: "agent.review_unknown", text_key: "common.error.invalid" }, "only the platform's two shapes");
  assert.throws(() => queue.request({ ...base, review_id: "r4", operation: { ...base.operation, workspace_id: "" } }, held), { code: "agent.review_unknown", text_key: "common.error.invalid" });
});


test("QEA-21 review choices follow current owner facts without writing decisions or granting execution", async () => {
  let now = new Date("2026-11-16T10:00:00Z"), held = true, effects = 0;
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), now: () => now, decisions: reviewDecisionStorage().store });
  const request = { reference: { owner: { kind: "agent-review" as const, project_id: "project", plugin_id: "9aaae7c5-f386-4244-9b53-b144fb058dd5", install_id: "original" }, id: "current", version: "proposal-1" }, review_id: "current", run: null, project_id: "project", plugin_id: "9aaae7c5-f386-4244-9b53-b144fb058dd5", kind: "operation" as const,
    operation: { kind: "git-operation", operation_id: "operation-123", workspace_id: "main", writes_workspace: true, directory: "/main", plugin_text: { owner: "9aaae7c5-f386-4244-9b53-b144fb058dd5", key: "example.git.name" } },
    document: { kind: "operation" as const, title_text: { owner: "9aaae7c5-f386-4244-9b53-b144fb058dd5", key: "example.git.review.operation" }, action_text: { owner: "9aaae7c5-f386-4244-9b53-b144fb058dd5", key: "example.git.review.commit" }, fields: [] },
    requested_at: now.toISOString() };
  queue.request(request, { plugin_id: request.plugin_id, install_id: "original", kind: "git-operation", holds: () => held });
  assert.equal((await queue.decisions(request.review_id)).approve.available, false);
  assert.equal((await queue.decisions(request.review_id)).reject.available, false);
  queue.registerDecisionHandler(request.review_id, async (input, commit) => {
    const receipt = await commit();
    if (input.decision === "approve") { queue.consumeApproval(input.review_id); effects++; }
    return receipt;
  });
  assert.deepEqual(await queue.decisions(request.review_id), { approve: { available: true }, reject: { available: true } });
  held = false;
  const rejectionOnly = { approve: { available: false, code: "agent.review_not_permitted", reason: { owner: "workbench", key: "workbench.agent-review.authority-ended" } }, reject: { available: true } };
  assert.deepEqual(await queue.decisions(request.review_id), rejectionOnly);
  assert.equal(queue.receipt(request.review_id)?.status, "pending");
  assert.equal(effects, 0);
  await assert.rejects(queue.respond({ version: "proposal-1", review_id: request.review_id, decision: "approve", actor_id: "user" }), { code: "agent.review_not_permitted" });
  now = new Date("2026-11-16T10:10:00Z");
  assert.deepEqual(await queue.decisions(request.review_id), rejectionOnly);
  assert.equal(queue.receipt(request.review_id)?.status, "pending");
  const declined = await queue.respond({ version: "proposal-1", review_id: request.review_id, decision: "reject", actor_id: "user" });
  assert.equal(declined.status, "rejected");
  assert.equal(effects, 0);
  const missing = (await queue.decisions("missing")).approve;
  assert.ok(!missing.available);
  assert.equal(missing.code, "agent.review_unknown");

  held = true;
  const next = { ...request, reference: { ...request.reference, id: "next", owner: { ...request.reference.owner, install_id: "next" } }, review_id: "next" };
  queue.request(next, { plugin_id: request.plugin_id, install_id: "next", kind: "git-operation", holds: () => held });
  queue.registerDecisionHandler(next.review_id, async (input, commit) => {
    const receipt = await commit(); queue.consumeApproval(input.review_id); effects++; return receipt;
  });
  await queue.respond({ version: "proposal-1", review_id: next.review_id, decision: "approve", actor_id: "user" });
  assert.equal((await queue.decisions(next.review_id)).approve.available, false);
  assert.equal((await queue.decisions(next.review_id)).reject.available, false);
  assert.equal(effects, 1);
  await assert.rejects(queue.respond({ version: "proposal-1", review_id: next.review_id, decision: "approve", actor_id: "user" }), { code: "agent.review_already_decided" });
  assert.equal(effects, 1);
  const cancelled = { ...request, reference: { ...request.reference, id: "cancelled", owner: { ...request.reference.owner, install_id: "next" } }, review_id: "cancelled" };
  queue.request(cancelled, { plugin_id: request.plugin_id, install_id: "next", kind: "git-operation", holds: () => held });
  queue.cancel(cancelled.review_id, { code: "actions.cancelled", text_key: "common.workspaces.cancelled" });
  assert.equal((await queue.decisions(cancelled.review_id)).approve.available, false);
  assert.equal((await queue.decisions(cancelled.review_id)).reject.available, false);
});
