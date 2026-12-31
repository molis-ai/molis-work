import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import type { AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { testPermissionService } from "./fixtures/test-permissions.js";

const request = (id: string): AgentReviewRequest => ({
  review_id: id, reference: { owner: { kind: "agent-review", project_id: "project", plugin_id: "review-plugin", install_id: "install" }, id, version: "proposal-1" }, project_id: "project", plugin_id: "review-plugin", run: null,
  operation: { kind: "example-write", operation_id: id, workspace_id: "workspace", writes_workspace: true, directory: "/workspace", plugin_text: { owner: "review-plugin", key: "review-plugin.name" } }, kind: "operation",
  document: { kind: "operation", title_text: { owner: "review-plugin", key: "review-plugin.review.write" }, action_text: { owner: "review-plugin", key: "review-plugin.review.write.action" }, fields: [] },
  requested_at: new Date().toISOString(),
});

function ask(queue: AgentReviewQueue, id: string, holds = () => true) {
  queue.request(request(id), { plugin_id: "review-plugin", install_id: "install", kind: "example-write", holds });
  let calls = 0;
  queue.registerDecisionHandler(id, async (_input, commit) => { calls++; return await commit(); });
  return () => calls;
}

test("BL-359 APR-07: terminal reviews cannot dispatch their old handler, be registered again or consume twice", async () => {
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store });
  try {
    for (const kind of ["reject", "cancel", "approve"] as const) {
      const calls = ask(queue, kind);
      if (kind === "cancel") queue.cancel(kind, { code: "actions.cancelled", text_key: "common.workspaces.cancelled" });
      else await queue.respond({ review_id: kind, version: "proposal-1", decision: kind, actor_id: "person" });
      await assert.rejects(queue.respond({ review_id: kind, version: "proposal-1", decision: "approve", actor_id: "other" }), { code: "agent.review_already_decided" });
      assert.throws(() => queue.registerDecisionHandler(kind, async (_input, commit) => await commit()), { code: "agent.review_already_decided" });
      assert.equal(calls(), kind === "cancel" ? 0 : 1);
      if (kind === "approve") queue.consumeApproval(kind);
      assert.throws(() => queue.consumeApproval(kind), { code: "agent.review_not_approved" });
    }
  } finally { queue.close(); }
});

test("BL-359 APR-13: untouched reviews wait for a decision or cancellation across clock changes", async t => {
  const now = new Date("2026-11-13T00:00:00Z");
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store });
  try {
    const calls = ask(queue, "decide");
    const cancelledCalls = ask(queue, "cancel");
    t.mock.timers.tick(2 * 86_400_000);
    assert.equal(queue.receipt("decide")?.status, "pending");
    assert.equal(calls(), 0);
    const receipt = await queue.respond({ review_id: "decide", version: "proposal-1", decision: "reject", actor_id: "person" });
    assert.equal(receipt.status, "rejected");
    assert.equal(receipt.decided_by, "person");
    assert.equal(calls(), 1);
    queue.cancel("cancel", { code: "actions.cancelled", text_key: "common.workspaces.cancelled" });
    assert.equal(queue.receipt("cancel")?.status, "cancelled");
    assert.equal(cancelledCalls(), 0);
  } finally { queue.close(); }
});

test("BL-359 S-50: unknown and delivery failure retain original settlement provenance until the real outcome", async () => {
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store });
  const events: Array<{ id: string; outcome: string; recipient: string | null }> = [];
  queue.observeSettlement((review, receipt, origin) => events.push({ id: review.review_id,
    outcome: receipt.effect_uncertain ? "unknown" : receipt.effect_settled ? "succeeded" : "failed",
    recipient: origin?.holds() ? origin.install_id : null }));
  try {
    for (const ok of [true, false]) {
      const id = String(ok); let active = true;
      ask(queue, id, () => active);
      await queue.respond({ review_id: id, version: "proposal-1", decision: "approve", actor_id: "person" });
      queue.consumeApproval(id);
      queue.deliveryFailed(id, { code: "actions.delivery_unknown", text_key: "workbench.agent-review.error.delivery-unknown" });
      queue.uncertain(id, { code: "actions.outcome_unknown", text_key: "workbench.assistant-card-view.status-unknown" });
      assert.equal(events.at(-1)?.recipient, "install");
      active = ok; // A stopped activation is not replaced by a new activation with the same installation id.
      queue.settle(id, { ok, error: ok ? undefined : { code: "actions.execution_failed", text_key: "workbench.agent-review.error.effect-failed" } });
      const count = events.length;
      queue.settle(id, { ok, error: ok ? undefined : { code: "actions.execution_failed", text_key: "workbench.agent-review.error.effect-failed" } });
      assert.equal(events.length, count, "a repeated settlement does not notify twice");
      assert.deepEqual(events.at(-1), { id, outcome: ok ? "succeeded" : "failed", recipient: ok ? "install" : null });
    }
    queue.restoreDecision(request("history"), { status: "approved", decided_by: "person", decided_at: new Date().toISOString(), note: null });
    const count = events.length;
    queue.settle("history", { ok: true }, { restored: true });
    assert.equal(events.length, count, "restoration does not announce a new operation");
  } finally { queue.close(); }
});

test("BL-359: closing a queue withdraws pending decisions and refuses a new request", async () => {
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store });
  ask(queue, "pending");
  queue.close(); queue.close();
  assert.equal(queue.receipt("pending")?.status, "cancelled");
  await assert.rejects(queue.respond({ review_id: "pending", version: "proposal-1", decision: "approve", actor_id: "person" }), { code: "agent.review_already_decided" });
  assert.throws(() => ask(queue, "new"), { code: "agent.capability_unavailable" });
});

test("BL-359 S-50: observers see the original authority and cannot leave one attached after synchronous cancellation", async () => {
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store });
  try {
    let responding: Promise<unknown> | undefined;
    queue.observe(review => {
      if (review.review_id === "cancelled-in-observer") queue.cancel(review.review_id, { code: "actions.cancelled", text_key: "common.workspaces.cancelled" });
      else {
        queue.registerDecisionHandler(review.review_id, async (_input, commit) => commit());
        responding = queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" });
      }
    });
    const authority = { plugin_id: "review-plugin", install_id: "install", kind: "example-write", holds: () => true };
    queue.request(request("approved-in-observer"), authority);
    await responding;
    assert.equal(queue.receipt("approved-in-observer")?.status, "approved");
    queue.consumeApproval("approved-in-observer");
    queue.request(request("cancelled-in-observer"), authority);
    assert.equal(queue.receipt("cancelled-in-observer")?.status, "cancelled");
    assert.throws(() => queue.registerDecisionHandler("cancelled-in-observer", async (_input, commit) => await commit()), { code: "agent.review_already_decided" });
  } finally { queue.close(); }
});

test("a listing hands out the queue's own read-only proposals, and a proposal changed after it was asked changes nothing here", () => {
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store });
  try {
    const asked = request("listed");
    queue.request(asked, { plugin_id: "review-plugin", install_id: "install", kind: "example-write", holds: () => true });
    asked.requested_at = "changed";
    const [first] = queue.list("project"), [second] = queue.list("project", "pending");
    assert.equal(first, second, "nothing is copied to list it");
    assert.notEqual(first!.requested_at, "changed");
    assert.throws(() => { (first!.document as { kind: string }).kind = "forged"; }, TypeError);
    const own = queue.get("listed")!;
    (own.document as { kind: string }).kind = "mine";
    assert.equal(queue.get("listed")!.document.kind, "operation");
  } finally { queue.close(); }
});

test("BL-359: terminal queue entries release execution closures without discarding the receipt", () => {
  execFileSync(process.execPath, ["--expose-gc", new URL("./fixtures/review-lifecycle-gc.mjs", import.meta.url).pathname], { timeout: 20_000 });
});

test("BL-359 S-50: an unknown review releases the stopped Host caller and never targets its replacement", () => {
  execFileSync(process.execPath, ["--expose-gc", new URL("./fixtures/review-caller-gc.mjs", import.meta.url).pathname], { timeout: 40_000 });
});
