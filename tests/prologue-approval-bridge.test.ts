// SLIM-13: Prologue SDK approval bridge aligns with host UnifiedPermissionService and permanent-by-default grants.
import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { pageText } from "./fixtures/page-text.js";
import { say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readReviewNotice } from "@molis-ai/molis-work-contracts/services/agent-host";
import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import assert from "node:assert/strict";
import test from "node:test";
import type { AgentReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import {
  PrologueApprovalBridge,
  surfacePermission,
  type ProloguePending,
  type ProloguePendingPort,
  type ProloguePendingState,
} from "@molis-ai/molis-work-service-agent-host/testing";
import { testPermissionService } from "./fixtures/test-permissions.js";

const BOARD = "board-coding";
const PLUGIN = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const REFERENCE = { owner: { kind: "agent-review" as const, project_id: BOARD, plugin_id: PLUGIN, install_id: "install" }, id: "prologue:pending-1", version: "proposal-1" };
const APPROVAL = { beforeEffect: async () => {}, assertCurrent() {} };
const RUN = { run_id: "run-1", session_id: "session-1" };

const document: AgentReviewDocument = {
  kind: "text-edit",
  target_path: "src/login.ts",
  exists: true,
  before_text: "const retries = 0;",
  after_text: "const retries = 3;",
};

function pendingLedger(input: {
  state?: ProloguePendingState;
  authorized?: boolean;
  throwOnAnswer?: string;
} = {}) {
  const answers: Array<"allow" | "deny" | "later"> = [];
  const pending: ProloguePending = {
    ref: { kind: "pending", id: "pending-1", revision: 1 },
    kind: "effect-approval",
    state: input.state ?? "open",
    why: "要把 src/login.ts 的重试次数从 0 改成 3",
    effectRef: { kind: "effect", id: "effect-1", revision: 1 },
    origin: { session: "session-1", run: "run-1", character: "builder@2" },
    preparedAtMs: Date.parse("2026-09-19T00:00:00.000Z"),
  };
  const port: ProloguePendingPort = {
    reference: async () => REFERENCE, approvalAuthority: async () => APPROVAL,
    async document() { return document; },
    canAnswer() { return true; },
    async read() {
      return pending;
    },
    async answer(_ref, answer) {
      answers.push(answer.answer);
      if (input.throwOnAnswer !== undefined) throw new Error(input.throwOnAnswer);
      return { authorized: answer.answer === "allow" && (input.authorized ?? true) };
    },
  };
  return { pending, port, answers };
}

function bridgeFor(port: ProloguePendingPort) {
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store, now: () => new Date("2026-09-19T00:00:00.000Z") });
  const bridge = new PrologueApprovalBridge({
    queue,
    pendings: port,
  });
  return { queue, bridge };
}

test("an approved effect is released only after the Host records the decision", async () => {
  const ledger = pendingLedger();
  const { queue, bridge } = bridgeFor(ledger.port);

  const request = bridge.mirror({ pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "text-edit", document, reference: REFERENCE, approval: APPROVAL });
  assert.equal(request.review_id, "prologue:pending-1");
  assert.equal(request.project_id, BOARD);
  assert.deepEqual(queue.list(BOARD, "pending").map((item) => item.review_id), ["prologue:pending-1"]);
  assert.deepEqual(ledger.answers, [], "只是摆到审查面上，还没有答复执行主人");

  const receipt = await queue.respond({
    review_id: "prologue:pending-1", version: "proposal-1",
    decision: "approve",
    actor_id: "tester",
  });
  assert.deepEqual(ledger.answers, ["allow"]);
  assert.equal(receipt.status, "approved");
  assert.equal(receipt.decided_by, "tester");
  assert.equal(receipt.effect_settled, false, "批准不能冒充实际回执");
});

test("a rejected effect tells Prologue deny and never consumes an approval", async () => {
  const ledger = pendingLedger();
  const { queue, bridge } = bridgeFor(ledger.port);
  bridge.mirror({ pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "text-edit", document, reference: REFERENCE, approval: APPROVAL });

  const receipt = await queue.respond({
    review_id: "prologue:pending-1", version: "proposal-1",
    decision: "reject",
    actor_id: "tester",
    note: "先别动这个文件",
  });
  assert.deepEqual(ledger.answers, ["deny"]);
  assert.equal(receipt.status, "rejected");
  assert.equal(receipt.effect_settled, false);
  assert.equal(queue.receipt("prologue:pending-1")?.note, "先别动这个文件");
});

test("deciding twice is refused, so a replayed decision cannot authorize a second effect", async () => {
  const ledger = pendingLedger();
  const { queue, bridge } = bridgeFor(ledger.port);
  bridge.mirror({ pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "text-edit", document, reference: REFERENCE, approval: APPROVAL });

  await queue.respond({ review_id: "prologue:pending-1", version: "proposal-1", decision: "approve", actor_id: "tester" });
  await assert.rejects(
    () => queue.respond({ review_id: "prologue:pending-1", version: "proposal-1", decision: "approve", actor_id: "tester" }),
    (error: unknown) => (error as { code?: string }).code === "agent.review_already_decided",
  );
  assert.deepEqual(ledger.answers, ["allow"], "只能答复执行主人一次");
});

test("the execution owner decides whether the effect was authorized, not our record", async () => {
  // The user approved here, but Prologue reports it did not authorize.
  const ledger = pendingLedger({ authorized: false });
  const { queue, bridge } = bridgeFor(ledger.port);
  bridge.mirror({ pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "text-edit", document, reference: REFERENCE, approval: APPROVAL });

  const receipt = await inAssistantPage("en", () => queue.respond({
    review_id: "prologue:pending-1", version: "proposal-1",
    decision: "approve",
    actor_id: "tester",
  }));
  assert.equal(receipt.status, "approved", "用户确实批准了");
  assert.equal(receipt.effect_settled, false, "但执行主人没认，就不能说已经发生");
  assert.deepEqual(receipt.effect_error, { code: "agent.review_not_approved", text: { owner: "workbench", key: "workbench.prologue.error.operation-unapproved" } });
});

test("a failure answering the execution owner is reported, not swallowed", async () => {
  const ledger = pendingLedger({ throwOnAnswer: "连接执行主人失败" });
  const { bridge, queue } = bridgeFor(ledger.port);
  bridge.mirror({ pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "text-edit", document, reference: REFERENCE, approval: APPROVAL });

  const receipt = await inAssistantPage("en", () => queue.respond({
    review_id: "prologue:pending-1", version: "proposal-1",
    decision: "approve",
    actor_id: "tester",
  }));
  assert.equal(receipt.effect_settled, false);
  assert.equal(receipt.effect_error, null);
  const key = "workbench.agent-review.error.delivery-unknown";
  // The receipt names the reason by its code and words, read by whoever shows it in their own language: the same in every page.
  const notice = { code: "actions.delivery_unknown", text: { owner: "workbench", key } };
  assert.deepEqual(receipt.delivery_error, notice);
  assert.deepEqual(inAssistantPage("ja", () => queue.receipt("prologue:pending-1")?.delivery_error), notice);
  assert.equal(inAssistantPage("ja", () => readReviewNotice(notice, text => say.text(text))), pageText("ja")(key));
  assert.deepEqual(ledger.answers, ["allow"]);
});

test("failed durable rejection feedback does not wake the SDK or pretend the decision was delivered", async () => {
  const ledger = pendingLedger(), queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store, now: () => new Date("2026-09-19T00:00:00.000Z") });
  const bridge = new PrologueApprovalBridge({ queue, pendings: ledger.port,
    recordDecision: async (_pending, receipt) => { assert.equal(receipt.note, "修改第 2 行"); throw new Error("反馈保存失败"); } });
  bridge.mirror({ pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "text-edit", document, reference: REFERENCE, approval: APPROVAL });
  const receipt = await inAssistantPage("en", () => queue.respond({ review_id: "prologue:pending-1", version: "proposal-1", decision: "reject", actor_id: "user", note: "修改第 2 行" }));
  assert.equal(receipt.status, "rejected"); assert.deepEqual(receipt.delivery_error?.text, { owner: "workbench", key: "workbench.agent-host.error.decision-not-sent" });
  assert.equal(receipt.effect_settled, false); assert.deepEqual(ledger.answers, []);
  await assert.rejects(queue.respond({ review_id: "prologue:pending-1", version: "proposal-1", decision: "approve", actor_id: "user" }), { code: "agent.review_already_decided" });
});

test("a pending the execution owner already closed cannot be approved here", async () => {
  const ledger = pendingLedger();
  const { queue, bridge } = bridgeFor(ledger.port);
  bridge.mirror({ pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "text-edit", document, reference: REFERENCE, approval: APPROVAL });

  // Prologue expires it while the user is looking at the review.
  ledger.pending.state = "expired";
  await assert.rejects(
    () => queue.respond({ review_id: "prologue:pending-1", version: "proposal-1", decision: "approve", actor_id: "tester" }),
    (error: unknown) => {
      // I6-01: an expired SDK pending remains refused and no answer is sent.
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "agent.review_already_decided");
      assert.equal(error.text_key, "workbench.agent-review.cannot-decide");
      assert.equal(error.kind, "invalid");
      assert.equal(actionHttpStatus(error), 400);
      return true;
    },
  );
  assert.deepEqual(ledger.answers, [], "已结束的待批不能再答复");
});

test("a closed pending is never mirrored onto the review surface", () => {
  const ledger = pendingLedger({ state: "cancelled" });
  const { queue, bridge } = bridgeFor(ledger.port);
  assert.throws(
    () => bridge.mirror({ pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "text-edit", document, reference: REFERENCE, approval: APPROVAL }),
    (error: unknown) => error instanceof ActionError
      && error.code === "agent.pending_not_open",
  );
  assert.deepEqual(queue.list(BOARD), []);
});

test("deferring leaves the effect unauthorized and still answerable", async () => {
  const ledger = pendingLedger();
  const { queue, bridge } = bridgeFor(ledger.port);
  bridge.mirror({ pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "text-edit", document, reference: REFERENCE, approval: APPROVAL });

  assert.equal(ledger.pending.state, "open", "稍后处理不关闭原 SDK pending");
  assert.deepEqual(ledger.answers, [], "稍后处理不关闭原 SDK pending");
  assert.equal(queue.receipt("prologue:pending-1")?.status, "pending", "稍后不是放行，也不是结论");

  const receipt = await queue.respond({
    review_id: "prologue:pending-1", version: "proposal-1",
    decision: "approve",
    actor_id: "tester",
  });
  assert.equal(receipt.status, "approved");
  assert.deepEqual(ledger.answers, ["allow"]);
});

test("Host dispatch reaches the original exact SDK pending once and does not claim completion", async () => {
  const ledger = pendingLedger();
  const seen: unknown[] = [];
  const { queue, bridge } = bridgeFor({ ...ledger.port, async answer(ref, answer, assertBeforeAnswer) { seen.push(ref); return ledger.port.answer(ref, answer, assertBeforeAnswer); } });
  const input = { pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "text-edit" as const, document, reference: REFERENCE, approval: APPROVAL };
  const request = bridge.mirror(input);
  const result = await queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "user" });
  assert.deepEqual(seen, [{ kind: "pending", id: "pending-1", revision: 1 }]);
  assert.equal(result.effect_settled, false);
  bridge.mirror(input);
  await assert.rejects(queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "user" }), { code: "agent.review_already_decided" });
  assert.equal(seen.length, 1);
  queue.settle(request.review_id, { ok: true });
  assert.equal(queue.receipt(request.review_id)?.effect_settled, true);
});

test("a stale pending cancels only its own review, and a mismatched origin never enters the queue", async () => {
  const ledger = pendingLedger();
  const { queue, bridge } = bridgeFor(ledger.port);
  const input = { pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "text-edit" as const, document, reference: REFERENCE, approval: APPROVAL };
  const first = bridge.mirror(input);
  queue.request({ ...first, review_id: "sibling", reference: { ...first.reference, id: "sibling" } });
  ledger.pending.state = "cancelled";
  await assert.rejects(queue.respond({ review_id: first.review_id, version: first.reference.version, decision: "approve", actor_id: "user" }), { code: "agent.review_already_decided" });
  assert.equal(queue.receipt("sibling")?.status, "pending");
  ledger.pending.state = "open";
  assert.throws(() => bridge.mirror({ ...input, run: { ...RUN, session_id: "another-session" } }), { code: "agent.pending_unknown", text_key: "common.error.invalid" });
});

test("failed deny delivery remains visible and cannot be mistaken for an SDK denial", async () => {
  const ledger = pendingLedger({ throwOnAnswer: "拒绝答复连接中断" });
  const { queue, bridge } = bridgeFor(ledger.port);
  const request = bridge.mirror({ pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "text-edit", document, reference: REFERENCE, approval: APPROVAL });
  const receipt = await inAssistantPage("en", () => queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "reject", actor_id: "user" }));
  assert.equal(receipt.status, "rejected");
  assert.equal(receipt.effect_error, null);
  assert.deepEqual(receipt.delivery_error?.text, { owner: "workbench", key: "workbench.agent-review.error.delivery-unknown" });
  assert.deepEqual(ledger.answers, ["deny"]);
});

test("an open restored pending without a live waiter cannot receive approval", async () => {
  const ledger = pendingLedger();
  const { queue, bridge } = bridgeFor({ ...ledger.port, canAnswer: () => false });
  const request = bridge.mirror({ pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "text-edit", document, reference: REFERENCE, approval: APPROVAL });
  await assert.rejects(queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "user" }),
    { code: "agent.review_already_decided" });
  assert.equal(queue.receipt(request.review_id)?.status, "cancelled");
  assert.deepEqual(queue.receipt(request.review_id)?.note, { code: "agent.pending_not_open", text: { owner: "workbench", key: "workbench.agent-review.no-waiter" } });
  assert.deepEqual(ledger.answers, []);
});

test("a missing immutable review cannot become a generic approvable tool summary", async () => {
  const ledger = pendingLedger();
  const { queue, bridge } = bridgeFor({ ...ledger.port, document: async () => { throw new Error("review resource unavailable"); } });
  await assert.rejects(bridge.mirrorPending({ pendingRef: ledger.pending.ref, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN } }), /resource unavailable/);
  assert.deepEqual(queue.list(BOARD), []);
});

test("approval must be durably recorded before SDK answer; a storage failure never releases work", async () => {
  for (const fail of [false, true]) {
    const ledger = pendingLedger();
    const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store, now: () => new Date("2026-09-19T00:00:00.000Z") });
    let persisted = false;
    const answer = ledger.port.answer;
    ledger.port.answer = async (...args) => { assert.equal(persisted, true); return answer(...args); };
    const bridge = new PrologueApprovalBridge({ queue, pendings: ledger.port,
      recordDecision: async (_pending, receipt) => {
        assert.equal(receipt.status, "approved"); assert.deepEqual(ledger.answers, []);
        if (fail) throw new Error("decision storage unavailable");
        persisted = true;
      } });
    const request = bridge.mirror({ pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "text-edit", document, reference: REFERENCE, approval: APPROVAL });
    const receipt = await inAssistantPage("en", () => queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "tester" }));
    assert.equal(receipt.effect_settled, false);
    assert.deepEqual(ledger.answers, fail ? [] : ["allow"]);
    if (fail) assert.deepEqual(receipt.delivery_error?.text, { owner: "workbench", key: "workbench.agent-host.error.decision-not-sent" });
    else {
      const restored = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store });
      restored.restoreDecision(request, receipt);
      assert.throws(() => restored.consumeApproval(request.review_id), { code: "agent.review_not_approved", text_key: "workbench.agent-review.error.approval-required" });
      await assert.rejects(restored.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "tester" }), { code: "agent.review_already_decided" });
      restored.settle(request.review_id, { ok: true });
      assert.equal(restored.receipt(request.review_id)?.effect_settled, true);
    }
  }
});

test("withdrawn reviews retain their original receipt after the SDK closes its waiter", async () => {
  for (const state of ["closed", "no-waiter", "expired"] as const) {
    const ledger = pendingLedger();
    let now = new Date("2026-09-19T00:00:00.000Z");
    const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store, now: () => now });
    const recorded: any[] = [];
    const bridge = new PrologueApprovalBridge({ queue, pendings: ledger.port,
      recordDecision: async (_pending, receipt) => { recorded.push({ receipt }); },
    });
    const request = (await bridge.mirrorPending({ pendingRef: ledger.pending.ref, owner: { project_id: BOARD, plugin_id: PLUGIN }, run: RUN }))!;
    assert.deepEqual(recorded, []);
    now = new Date(state === "expired" ? "2026-09-19T02:00:00.000Z" : "2026-09-19T00:10:00.000Z");
    if (state === "no-waiter") ledger.port.canAnswer = () => false;
    else ledger.pending.state = state === "expired" ? "expired" : "cancelled";
    await assert.rejects(queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "tester" }), { code: "agent.review_already_decided" });
    assert.deepEqual(ledger.answers, [], "withdrawal never answers or dispatches the old effect");
    const receipt = queue.receipt(request.review_id)!;
    assert.equal(receipt.status, "cancelled");
    // This port hands a person's delivery on. Cancellation/expiry is kept by the original runtime's refresh, covered by the real Pages run.
    assert.deepEqual(recorded, []);
    const restored = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store, now: () => new Date("2026-09-20T00:00:00.000Z") });
    restored.restoreDecision(request, receipt);
    assert.deepEqual(restored.get(request.review_id), request);
    assert.deepEqual(restored.receipt(request.review_id), receipt);
    assert.throws(() => restored.consumeApproval(request.review_id), { code: "agent.review_not_approved" });
    await assert.rejects(restored.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "tester" }), { code: "agent.review_already_decided" });
  }
});

test("a repeated decision on an ended pending never redelivers prior approval or rejection feedback", async () => {
  for (const decision of ["approve", "reject"] as const) {
    for (const closed of [true, false]) {
      const ledger = pendingLedger();
      const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store, now: () => new Date("2026-09-19T00:00:00.000Z") });
      const deliveries: string[] = [];
      const bridge = new PrologueApprovalBridge({ queue, pendings: ledger.port,
        recordDecision: async (_pending, receipt) => { deliveries.push(receipt.status); } });
      const request = bridge.mirror({ pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "text-edit", document, reference: REFERENCE, approval: APPROVAL });
      await queue.respond({ review_id: request.review_id, version: request.reference.version, decision, actor_id: "tester", note: "This feedback is delivered exactly once." });
      const receipt = queue.receipt(request.review_id);
      if (closed) ledger.pending.state = "settled";
      else ledger.port.canAnswer = () => false;
      await assert.rejects(queue.respond({ review_id: request.review_id, version: request.reference.version, decision, actor_id: "tester" }), { code: "agent.review_already_decided" });
      assert.deepEqual(deliveries, [decision === "approve" ? "approved" : "rejected"]);
      assert.equal(ledger.answers.length, 1);
      assert.deepEqual(queue.receipt(request.review_id), receipt);
    }
  }
});

// SAI-06/08/09: permission changes after the pending read must fail at the original decision owner.
test("SAI-08/09: a scoped review refuses revocation after canAnswer without recording approval", async () => {
  const ledger = pendingLedger(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let current = true;
  ledger.port.canAnswer = (async () => { entered.resolve(); await release.promise; return true; }) as unknown as ProloguePendingPort["canAnswer"];
  const { queue, bridge } = bridgeFor(ledger.port);
  const request = bridge.mirror({ pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "text-edit", document, reference: REFERENCE, approval: APPROVAL });
  const deciding = queue.respond({ review_id: request.review_id, version: request.reference.version, actor_id: "person", decision: "approve" }, {
    async beforeEffect() {}, assertCurrent() { if (!current) throw new Error("Work taken back"); },
  });
  await entered.promise; current = false; release.resolve();
  await assert.rejects(deciding, /Work taken back/);
  assert.equal(queue.receipt(request.review_id)!.status, "pending");
  assert.deepEqual(ledger.answers, []);
});

test("SAI-08: an original decision commit cannot escape to detached asynchronous writes", async () => {
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store, now: () => new Date("2026-09-19T00:00:00.000Z") });
  for (const review_id of ["own", "sibling"]) queue.request({ review_id, reference: { ...REFERENCE, id: review_id }, project_id: BOARD, plugin_id: PLUGIN, kind: "text-edit", document, run: RUN, requested_at: "2026-09-19T00:00:00.000Z" });
  const release = Promise.withResolvers<void>(); let escaped!: Promise<unknown>, effects = 0;
  queue.registerDecisionHandler("own", async (_input, commit) => {
    const receipt = await commit();
    escaped = release.promise.then(() => commit.effect(async () => { effects++; }));
    return receipt;
  });
  await queue.respond({ review_id: "own", version: REFERENCE.version, actor_id: "person", decision: "approve" }, { async beforeEffect() {}, assertCurrent() {} });
  release.resolve(); await assert.rejects(escaped, { code: "agent.pending_not_open" });
  assert.equal(effects, 0); assert.equal(queue.receipt("own")!.status, "approved"); assert.equal(queue.receipt("sibling")!.status, "pending");
});

// The owner's reading of the original desktop subject: an ordinary action in that app, which the person may allow for good.
const APP_APPROVAL = { ...APPROVAL, permission: surfacePermission({ surface: "desktop", action: "pointer", scope: "fixture" }, true) };

test("SAI-06/08: an app allowance requires the original pending's accepted delivery", async () => {
  for (const failure of ["uncertain", "refused", "accepted"]) {
    const ledger = pendingLedger(failure === "uncertain" ? { throwOnAnswer: "Delivery lost" } : { authorized: failure === "accepted" });
    const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store, now: () => new Date("2026-09-19T00:00:00.000Z") });
    let allowed = 0;
    const bridge = new PrologueApprovalBridge({ queue, pendings: ledger.port, rememberDesktopApp: () => { allowed++; } });
    const request = bridge.mirror({ pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "tool-operation", document: { kind: "tool-operation", tool: "surface-act", summary_text: ["Click original app"], fields: [], round_allow: { app: "fixture", label: "Fixture" } }, reference: REFERENCE, approval: APP_APPROVAL });
    await queue.respond({ review_id: request.review_id, version: request.reference.version, actor_id: "person", decision: "approve", remember: "permanent" });
    assert.equal(allowed, Number(failure === "accepted"));
  }
});

test("SAI-06/08: a refused wider app allowance preserves the already accepted decision", async () => {
  const ledger = pendingLedger(), queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store, now: () => new Date("2026-09-19T00:00:00.000Z") });
  const bridge = new PrologueApprovalBridge({ queue, pendings: ledger.port, rememberDesktopApp: () => { throw new Error("Work taken back after acceptance"); } });
  const request = bridge.mirror({ pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "tool-operation", document: { kind: "tool-operation", tool: "surface-act", summary_text: ["Click original app"], fields: [], round_allow: { app: "fixture", label: "Fixture" } }, reference: REFERENCE, approval: APP_APPROVAL });
  const receipt = await queue.respond({ review_id: request.review_id, version: request.reference.version, actor_id: "person", decision: "approve", remember: "permanent" });
  assert.deepEqual(ledger.answers, ["allow"]); assert.equal(receipt.status, "approved"); assert.ok(!receipt.delivery_error);
});

test("approval delivery failure before consumeApproval still locks one-time consumption and allows subsequent settlement", async () => {
  const ledger = pendingLedger(), queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store, now: () => new Date("2026-09-19T00:00:00.000Z") });
  const bridge = new PrologueApprovalBridge({
    queue, pendings: ledger.port,
    recordDecision: async () => { throw new Error("记录审批结果失败"); },
  });
  const request = bridge.mirror({ pending: ledger.pending, run: RUN, owner: { project_id: BOARD, plugin_id: PLUGIN }, kind: "text-edit", document, reference: REFERENCE, approval: APPROVAL });
  const receipt = await inAssistantPage("en", () => queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "tester" }));
  assert.equal(receipt.status, "approved");
  assert.deepEqual(receipt.delivery_error?.text, { owner: "workbench", key: "workbench.agent-host.error.decision-not-sent" });
  assert.deepEqual(ledger.answers, [], "never answered execution owner after recordDecision failed");
  assert.throws(() => queue.consumeApproval(request.review_id), { code: "agent.review_not_approved" },
    "committed approval whose delivery failed cannot be consumed again");
  const failed = { code: "actions.execution_failed", text_key: "workbench.prologue.error.result-incomplete" };
  const settled = queue.settle(request.review_id, { ok: false, error: failed });
  assert.equal(settled.effect_settled, false);
  assert.deepEqual(settled.effect_error, { code: failed.code, text: { owner: "workbench", key: "workbench.prologue.error.result-incomplete" } });
  assert.equal(settled.delivery_error, undefined);
});
