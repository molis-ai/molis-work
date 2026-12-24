import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { readReviewNotice } from "@molis-ai/molis-work-contracts/services/agent-host";
import { say } from "@molis-ai/molis-work-plugin-sdk/ui";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { AgentReviewQueue, createPrologueNodeAdapter, reviewProposalVersion } from "@molis-ai/molis-work-service-agent-host";
import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
import { createProloguePluginOperations as createPrologueGitReviews, PLUGIN_OPERATION_REVIEW_RULE as GIT_REVIEW_RULE } from "../horizontal/agent-host/dist/adapters/prologue-plugin-operations.js";
import { abortPluginActivationCalls, PluginRuntime, pluginCallSignal } from "@molis-ai/molis-work-plugin-runtime";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import { callerPlugin } from "./fixtures/plugin-callers.js";

// Batch 109-2: the Host's hard-coded Git review adapter became the generic plugin-operation adapter. Git's reviews are now its declared kinds
// (`reviews.kinds`: git-index, git-operation, git-worktree, git-integration) in the platform's two document shapes; the guarantees below are the same.
import { gitAuthority, gitIntent, gitWords } from "./fixtures/plugin-operation-intents.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { createRuntime } = await import(requireSdk.resolve("@prologue/sdk"));
const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
type GitReviewPorts = Parameters<typeof createPrologueGitReviews>[0];
type StoredDecision = NonNullable<Awaited<ReturnType<GitReviewPorts["readDecision"]>>>;

async function gitRuntime(root: string, appId: string): Promise<GitReviewPorts["runtime"]> {
  const sdk: GitReviewPorts["runtime"] = await createRuntime({ app: { appId, appVersion: "1.0.0" },
    host: createNodeHost({ storageRoot: path.join(root, "sdk") }), preset: "local-agent", posture: { sandbox: "workspace-write" }, rules: [GIT_REVIEW_RULE] });
  // The SDK freezes its public ports. Inject faults on the adapter's copy, keeping the real effect ledger.
  return Object.create(sdk, { effects: { value: { ...sdk.effects } } });
}

/** A real port implementation: decisions live on this instance, not in the reader's closure. */
class StoredGitReviewPorts implements GitReviewPorts {
  readonly sources = reviewDecisionStorage();
  readonly decisionStore = this.sources.store;
  readonly decisions = new Map<string, StoredDecision>();
  reads = 0;
  failOnRead?: number;
  readFailure?: Error;
  decisionFailure?: Error;
  constructor(readonly runtime: GitReviewPorts["runtime"], public queue: AgentReviewQueue) { queue.bindDecisionStore(this.decisionStore); }
  async publish(value: unknown) {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    const stage = this.runtime.resources.stage({ mediaKind: "text", byteLength: bytes.byteLength, label: "receiver review" });
    try { stage.write(bytes); return (await stage.publishDurable()).ref; }
    catch (error) { stage.discard(); throw error; }
  }
  async read(ref: Parameters<GitReviewPorts["read"]>[0]) {
    const handle = this.runtime.resources.inspect(ref);
    assert.ok(handle);
    const chunk = await this.runtime.resources.readChunk(ref, 0, handle.byteLength);
    assert.equal(chunk.done, true);
    return JSON.parse(new TextDecoder().decode(chunk.bytes));
  }
  async saveDecision(key: string, value: StoredDecision) {
    if (this.decisionFailure) throw this.decisionFailure;
    this.decisions.set(key, structuredClone(value));
  }
  async saveFailure(key: string, failure: NonNullable<StoredDecision["failure"]>) {
    const decision = this.decisions.get(key); assert.ok(decision);
    this.decisions.set(key, { ...decision, failure });
  }
  async saveReconciliation(key: string, value: NonNullable<StoredDecision["reconciliation"]>) {
    const decision = this.decisions.get(key); assert.ok(decision);
    this.decisions.set(key, { ...decision, reconciliation: value, reconciliation_undone: undefined });
  }
  async undoReconciliation(key: string, value: { actor_id: string; at: string }) {
    const decision = this.decisions.get(key); assert.ok(decision);
    this.decisions.set(key, { ...decision, reconciliation: undefined, reconciliation_undone: value });
  }
  async saveAcknowledgement(key: string, value: NonNullable<StoredDecision["acknowledged"]>) {
    const decision = this.decisions.get(key); assert.ok(decision);
    this.decisions.set(key, { ...decision, acknowledged: value });
  }
  async readDecision(key: string) {
    this.reads++;
    if (this.reads === this.failOnRead) throw this.readFailure;
    return this.decisions.get(key);
  }
}

/** Restore an actual SDK effect that never dispatched, with its original persisted human decision. */
async function restoredGitDecision(t: import("node:test").TestContext, freeReader = false) {
  const root = await mkdtemp(path.join(tmpdir(), "git-decision-receiver-"));
  let runtime: GitReviewPorts["runtime"] | undefined, reviews: ReturnType<typeof createPrologueGitReviews> | undefined;
  t.after(async () => {
    try { await reviews?.close(); }
    finally { try { await runtime?.shutdown(); } finally { await rm(root, { recursive: true, force: true }); } }
  });
  const sdk = await gitRuntime(root, "molis.git.receiver");
  runtime = sdk;
  const ports = new StoredGitReviewPorts(sdk, new AgentReviewQueue({ permissions: testPermissionService() }));
  reviews = createPrologueGitReviews(ports);
  const request = await reviews.prepare(gitIntent({ project_id: "board", workspace_id: "workspace", operation_id: "receiver-operation",
    proposal_fingerprint: reviewProposalVersion({ operation: "receiver-operation", before: "before", after: "after" }) }), { authority: held, check: async () => {}, execute: async () => { assert.fail("the restored effect must never execute"); } });
  const effect = (await sdk.effects.readRecovery()).effects.find(value => request.review_id === `prologue-plugin:${value.pending?.ref.id}`);
  assert.ok(effect?.pending);
  // The person's decision lives in the decision store; the projection beside it keeps what was learned afterwards (the reconciliation).
  const decision: StoredDecision = { status: "approved", decided_by: "original-reviewer", decided_at: new Date().toISOString(), note: "the original decision",
    reconciliation: { actor_id: "original-verifier", at: new Date().toISOString(), reason: "The original effect was checked and did not dispatch." } };
  await ports.decisionStore.save({ reference: request.reference, decision: "approve", actor_id: "original-reviewer", decided_at: decision.decided_at!, note: typeof decision.note === "string" ? decision.note : null,
    source: { kind: "person", actor_id: "original-reviewer" } }, request, { beforeEffect() {}, assertCurrent() {} });
  await ports.saveDecision(effect.proposal.inputFingerprint, decision);
  const answered = await sdk.effects.answer(effect.pending.ref, { kind: "effect-approval", answer: "allow" });
  assert.equal(answered.authorized, true);
  let executions = 0;
  await assert.rejects(sdk.effects.dispatch(effect.ref, { recheck: async () => false, run: async () => { executions++; } }), { code: "POLICY_DENIED" });
  assert.equal(executions, 0);
  assert.equal(sdk.effects.get(effect.ref)?.state, "failed");
  assert.equal((await sdk.effects.inspectDispatch(effect.ref)).state, "not-dispatched");
  await reviews.close();
  ports.queue = new AgentReviewQueue({ permissions: testPermissionService() });
  ports.queue.bindDecisionStore(ports.decisionStore);
  if (freeReader) {
    const decisions = ports.decisions;
    ports.readDecision = async key => decisions.get(key);
  }
  reviews = createPrologueGitReviews(ports);
  return { ports, decision, request, reviews, runtime: sdk, refresh: () => ports.queue.refresh("board") };
}

test("APR-07/12: an unreadable Git decision stays blocked until the decision store reads, then projects the original decision without replay", async t => {
  const f = await restoredGitDecision(t);
  const answers = t.mock.method(f.runtime.effects, "answer");
  f.ports.sources.faults.beforeRead = () => { throw new Error("temporary source read failure"); };
  await f.refresh();
  assert.ok(f.ports.queue.receipt(f.request.review_id)?.decision_save_error);
  assert.equal((await f.ports.queue.decisions(f.request.review_id)).approve.available, false);
  f.ports.sources.faults.beforeRead = undefined;
  await f.refresh();
  const receipt = f.ports.queue.receipt(f.request.review_id)!;
  assert.equal(receipt.status, "approved"); assert.deepEqual(receipt.source, { kind: "person", actor_id: "original-reviewer" }); assert.equal(receipt.decided_by, "original-reviewer");
  assert.equal(receipt.decision_save_error, undefined); assert.ok(receipt.effect_error); assert.equal(receipt.effect_settled, false);
  assert.equal((await f.ports.queue.decisions(f.request.review_id)).reject.available, false);
  assert.throws(() => f.ports.queue.consumeApproval(f.request.review_id), { code: "agent.review_not_approved" }); assert.equal(answers.mock.callCount(), 0);
});

for (const freeReader of [false, true]) test(`${freeReader ? "R38-GIT-RECEIVER-02" : "R38-GIT-RECEIVER-01"} production Git settlement restores the stored decision with ${freeReader ? "a receiver-free reader" : "a stateful Ports method"}`, t => inAssistantPage("en", async () => {
  const fixture = await restoredGitDecision(t, freeReader);
  await fixture.refresh();
  const receipt = fixture.ports.queue.receipt(fixture.request.review_id);
  assert.ok(receipt);
  assert.equal(receipt.status, fixture.decision.status);
  assert.equal(receipt.decided_by, "original-reviewer");
  assert.equal(receipt.note, "the original decision");
  assert.deepEqual(receipt.reconciliation, fixture.decision.reconciliation);
  assert.deepEqual(receipt.effect_error?.text, { owner: "workbench", key: "workbench.agent-review.not-happened" });
  assert.equal(receipt.effect_settled, false);
  if (!freeReader) assert.equal(fixture.ports.reads, 1, "only the production settlement reads the projection, on the original Ports instance");
}));

for (const undone of [false, true]) test(`R38-GIT-RECEIVER-03: retry the original reconciliation after a read error (undone=${undone})`, async t => {
  const f = await restoredGitDecision(t);
  const answers = t.mock.method(f.runtime.effects, "answer");
  const dispatches = t.mock.method(f.runtime.effects, "dispatch");
  if (undone) await f.ports.undoReconciliation([...f.ports.decisions.keys()][0]!, { actor_id: "original-verifier", at: new Date().toISOString() });
  const failure = new Error("temporary reconciliation read failure");
  f.ports.failOnRead = 1;
  f.ports.readFailure = failure;
  await f.refresh();
  assert.equal(f.ports.reads, 1);
  assert.ok(f.ports.queue.receipt(f.request.review_id)?.effect_uncertain);
  const receipt = () => f.ports.queue.receipt(f.request.review_id)!;
  assert.equal(receipt().effect_settled, false);
  assert.equal(receipt().reconciliation, undefined);
  assert.equal(receipt().effect_error, null);
  await f.refresh();
  assert.equal(receipt().status, "approved");
  assert.equal(receipt().decided_by, "original-reviewer");
  assert.deepEqual(receipt().reconciliation, undone ? undefined : f.decision.reconciliation);
  assert.equal(Boolean(receipt().effect_uncertain), undone);
  assert.equal(answers.mock.callCount(), 0);
  assert.equal(dispatches.mock.callCount(), 0);
});

test("R38-GIT-RECEIVER-03: refreshing an undone reconciliation by hand cannot infer non-dispatch from a read error", async t => {
  const f = await restoredGitDecision(t);
  await f.refresh();
  const observe = async () => ({ revision: "checked", observed_at: new Date().toISOString(), files: [], matches_before: true, matches_after: false });
  const input = { review_id: f.request.review_id, actor_id: "original-verifier" };
  const control = { beforeEffect() {}, assertCurrent() {} };
  await f.ports.queue.recover({ ...input, action: "undo" }, observe, control);
  f.ports.failOnRead = f.ports.reads + 1;
  f.ports.readFailure = new Error("unavailable projection");
  for (const attempt of [1, 2]) {
    const result = await f.ports.queue.recover({ ...input, action: "refresh" }, observe, control);
    assert.ok(result.receipt.effect_uncertain, "still unresolved after refresh " + attempt);
    assert.equal(result.receipt.effect_error, null);
    assert.equal(result.receipt.reconciliation, undefined);
  }
});

test("R38-GIT-RECEIVER-03: a persistently unreadable reconciliation leaves other workspaces usable", async t => {
  const f = await restoredGitDecision(t);
  const originalKey = [...f.ports.decisions.keys()][0]!;
  const read = f.ports.readDecision.bind(f.ports);
  f.ports.readDecision = async key => {
    if (key === originalKey) throw new Error("projection not available");
    return read(key);
  };
  await f.refresh();
  let executions = 0;
  const other = await f.reviews.prepare(gitIntent({ project_id: "board", workspace_id: "other", operation_id: "different",
    proposal_fingerprint: reviewProposalVersion({ workspace: "other", operation_id: "different" }) }),
    { authority: held, check: async () => {}, execute: async () => { executions++; } });
  await f.refresh();
  const result = await f.ports.queue.respond({ review_id: other.review_id, version: other.reference.version, decision: "approve", actor_id: "person" });
  assert.ok(result.effect_settled);
  assert.equal(executions, 1);
  assert.ok(f.ports.queue.receipt(f.request.review_id)?.effect_uncertain);
  assert.equal(f.ports.queue.receipt(f.request.review_id)?.effect_error, null);
});

/** The installation asking, as the Host passes it (PG-009): here one that holds its kind throughout. */
const held = gitAuthority();
const heldFor = (kind: string) => gitAuthority(kind);

async function liveGitDecision(t: import("node:test").TestContext, authorityForReview = () => held) {
  const root = await mkdtemp(path.join(tmpdir(), "git-decision-lifecycle-"));
  const sdk = await gitRuntime(root, "molis.git.lifecycle");
  const ports = new StoredGitReviewPorts(sdk, new AgentReviewQueue({ permissions: testPermissionService() })), reviews = createPrologueGitReviews(ports);
  t.after(async () => { try { await reviews.close(); await sdk.shutdown(); } finally { ports.queue.close(); await rm(root, { recursive: true, force: true }); } });
  const prepare = (operation_id: string, execute: () => Promise<void> = async () => { assert.fail("unapproved operation ran"); }) =>
    reviews.prepare(gitIntent({ project_id: "board", workspace_id: "workspace", operation_id, proposal_fingerprint: reviewProposalVersion({ workspace: "workspace", operation_id }) }),
      { authority: authorityForReview(), check: async () => {}, execute });
  return { sdk, ports, reviews, prepare };
}

test("APR-13: the original plugin approval can dispatch once after two days", async t => {
  const { sdk, ports, prepare } = await liveGitDecision(t);
  let executions = 0;
  const request = await prepare("long-review", async () => { executions++; });
  const effect = (await sdk.effects.readRecovery()).effects.find(item => request.review_id === `prologue-plugin:${item.pending?.ref.id}`);
  assert.ok(effect?.pending);
  assert.equal(effect.pending.expiresAtMs, undefined);
  const now = performance.now.bind(performance);
  t.mock.method(performance, "now", () => now() + 2 * 86_400_000);
  const decision = { review_id: request.review_id, version: request.reference.version, decision: "approve" as const, actor_id: "person" };
  assert.equal((await ports.queue.respond(decision)).effect_settled, true);
  await assert.rejects(ports.queue.respond(decision), { code: "agent.review_already_decided" });
  assert.equal(executions, 1);
});

for (const reason of ["deactivation", "permission revocation"] as const) test(`S-50/C-09 plugin ${reason} releases its pending SDK effect and the folder without executing it`, async t => {
  const grant = { scopeKey: "partition:board", capability: `review:${held.kind}` } as const;
  const plugin = callerPlugin("review-lifecycle", { [grant.capability]: true });
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS });
  const { install } = runtime.install({ definition: plugin.definition, deployment: "local", grants: plugin.held });
  await runtime.start(install.install_id);
  t.after(async () => { await runtime.stop(install.install_id); });
  const authorityForReview = () => {
    const signal = pluginCallSignal(plugin.context(), undefined, grant);
    assert.ok(signal);
    return { ...gitAuthority(held.kind, install.install_id, () => true, plugin.id), signal };
  };
  const { sdk, ports, reviews, prepare } = await liveGitDecision(t, authorityForReview);
  const originalAuthority = authorityForReview();
  let oldWrites = 0, newWrites = 0;
  const original = await reviews.prepare(gitIntent({ project_id: "board", workspace_id: "workspace", operation_id: "withdrawn",
    proposal_fingerprint: reviewProposalVersion("withdrawn") }), { authority: originalAuthority,
    check: async () => {}, execute: async () => { oldWrites++; } });
  const originalEffect = (await sdk.effects.readRecovery()).effects.find(item => original.review_id === `prologue-plugin:${item.pending?.ref.id}`);
  assert.ok(originalEffect);
  await assert.rejects(prepare("replacement"), { code: "actions.conflict", text_key: "workbench.prologue.error.operation-busy" });
  if (reason === "deactivation") await runtime.stop(install.install_id);
  else abortPluginActivationCalls(plugin.id, new Error("Permission revoked"), grant);
  assert.equal(originalAuthority.signal.aborted, true);
  assert.equal(ports.queue.receipt(original.review_id)?.status, "cancelled");
  const choices = await ports.queue.decisions(original.review_id);
  assert.equal(choices.approve.available, false); assert.equal(choices.reject.available, false);
  const decision = { review_id: original.review_id, version: original.reference.version, actor_id: "person", decision: "approve" as const };
  await assert.rejects(ports.queue.respond(decision), { code: "agent.review_already_decided" });
  if (reason === "deactivation") await runtime.start(install.install_id);
  const replacement = await prepare("replacement", async () => { newWrites++; });
  assert.notEqual(replacement.review_id, original.review_id);
  assert.equal((await ports.queue.respond({ ...decision, review_id: replacement.review_id, version: replacement.reference.version })).effect_settled, true);
  await reviews.close();
  assert.equal(sdk.effects.get(originalEffect.ref)?.state, "cancelled");
  assert.deepEqual([oldWrites, newWrites], [0, 1]);
});

test("APR-07/12: Git source read-back closes an undelivered live SDK approval without dispatch", async t => {
  const f = await liveGitDecision(t); let executed = 0;
  const review = await f.prepare("source-read-back", async () => { executed++; });
  f.ports.sources.faults.afterCommit = () => { throw new Error("lost source commit return"); };
  f.ports.sources.faults.beforeRead = () => { throw new Error("source read unavailable"); };
  await assert.rejects(f.ports.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" }), { code: "agent.review_decision_pending" });
  assert.equal((await f.ports.queue.decisions(review.review_id)).reject.available, false);
  f.ports.sources.faults.beforeRead = undefined;
  await f.ports.queue.refresh("board");
  const receipt = f.ports.queue.receipt(review.review_id);
  assert.equal(receipt?.status, "approved"); assert.ok(receipt?.effect_error); assert.equal(receipt?.delivery_error, undefined);
  assert.deepEqual(receipt?.source, { kind: "person", actor_id: "person" }); assert.equal(executed, 0);
  assert.throws(() => f.ports.queue.consumeApproval(review.review_id), { code: "agent.review_not_approved" });
  const next = await f.prepare("after-source-read-back"); assert.notEqual(next.review_id, review.review_id);
});

for (const operation of ["git-index", "git-worktree"] as const) test(`APR-07/11/12: ${operation} retains an unreadable receipt and close waits for the in-process check`, async t => {
  const f = await liveGitDecision(t), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let unknown = true, hold = false, executed = 0, closed = false;
  const inspect = f.sdk.effects.inspectDispatch.bind(f.sdk.effects);
  t.mock.method(f.sdk.effects, "inspectDispatch", async (ref: Parameters<typeof inspect>[0]) => {
    if (hold) { entered.resolve(); await release.promise; }
    return unknown ? { state: "unknown", fingerprint: "unavailable", receiptId: undefined, ok: undefined } : inspect(ref);
  });
  let refreshing: Promise<void> | undefined, closing: Promise<void> | undefined;
  try {
    const execute = async () => { executed++; };
    const review = operation === "git-index" ? await f.prepare("receipt-recovery", execute) : await f.reviews.prepare(gitIntent({
      project_id: "board", workspace_id: "workspace", operation_id: "worktree-receipt-recovery", kind: operation,
      proposal_fingerprint: reviewProposalVersion({ workspace: "workspace", operation }), summary: "Prepare the original worktree",
    }), { authority: heldFor(operation), check: async () => {}, execute });
    const approval = { review_id: review.review_id, version: review.reference.version, decision: "approve" as const, actor_id: "person" };
    await f.ports.queue.respond(approval);
    assert.ok(f.ports.queue.receipt(review.review_id)?.effect_uncertain);
    await f.ports.queue.refresh("board"); assert.ok(f.ports.queue.receipt(review.review_id)?.effect_uncertain);
    await assert.rejects(f.ports.queue.respond(approval), { code: "agent.review_already_decided" });
    unknown = false; hold = true;
    refreshing = f.ports.queue.refresh("board"); await entered.promise;
    closing = f.reviews.close().then(() => { closed = true; });
    await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(closed, false);
    release.resolve(); await refreshing; await closing;
    const receipt = f.ports.queue.receipt(review.review_id)!;
    assert.equal(receipt.effect_settled, true); assert.equal(receipt.effect_uncertain, undefined); assert.equal(receipt.delivery_error, undefined);
    assert.equal(executed, 1); assert.deepEqual(receipt.source, { kind: "person", actor_id: "person" });
  } finally { release.resolve(); await refreshing; await closing; }
});

for (const decision of ["approve", "reject"] as const) test(`APR-07/12: a saved Git ${decision} whose delivery fails and dispatch read throws remains recoverable`, async t => {
  const f = await liveGitDecision(t); let unreadable = true, executed = 0;
  const inspect = f.sdk.effects.inspectDispatch.bind(f.sdk.effects);
  t.mock.method(f.sdk.effects, "inspectDispatch", (ref: Parameters<typeof inspect>[0]) => {
    if (unreadable) return Promise.reject(new Error("dispatch receipt unavailable"));
    return inspect(ref);
  });
  const review = await f.prepare(`delivery-failed-${decision}`, async () => { executed++; });
  f.ports.decisionFailure = new Error("old projection unavailable");
  await assert.rejects(f.ports.queue.respond({ review_id: review.review_id, version: review.reference.version, decision, actor_id: "person" }), /old projection unavailable/);
  assert.ok(f.ports.queue.receipt(review.review_id)?.delivery_error); assert.ok(f.ports.queue.receipt(review.review_id)?.effect_uncertain);
  await f.ports.queue.refresh("board"); assert.ok(f.ports.queue.receipt(review.review_id)?.effect_uncertain);
  unreadable = false; await f.ports.queue.refresh("board");
  const receipt = f.ports.queue.receipt(review.review_id)!;
  assert.equal(receipt.status, decision === "approve" ? "approved" : "rejected"); assert.deepEqual(receipt.source, { kind: "person", actor_id: "person" });
  assert.equal(receipt.delivery_error, undefined); assert.equal(receipt.effect_uncertain, undefined);
  assert.equal(receipt.effect_settled, false); if (decision === "approve") assert.ok(receipt.effect_error);
  assert.equal(executed, 0);
});

for (const decision of ["approve", "reject"] as const) test(`APR-07/12: Git ${decision} delivery and refresh cannot race different final receipts`, t => inAssistantPage("en", async () => {
  const f = await liveGitDecision(t), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const cancel = f.sdk.effects.cancel.bind(f.sdk.effects), inspect = t.mock.method(f.sdk.effects, "inspectDispatch");
  t.mock.method(f.sdk.effects, "cancel", async (ref: Parameters<typeof cancel>[0]) => { entered.resolve(); await release.promise; return cancel(ref); });
  let answering: Promise<void> | undefined;
  try {
    const review = await f.prepare(`race-final-${decision}`);
    f.ports.decisionFailure = new Error("original projection failure");
    answering = assert.rejects(f.ports.queue.respond({ review_id: review.review_id, version: review.reference.version, decision, actor_id: "person" }), /original projection failure/);
    await entered.promise;
    const reads = inspect.mock.callCount(); await f.ports.queue.refresh("board");
    assert.equal(inspect.mock.callCount(), reads, "the active handler still owns this operation's final receipt");
    release.resolve(); await answering;
    const receipt = f.ports.queue.receipt(review.review_id)!;
    assert.equal(receipt.delivery_error, undefined); assert.equal(receipt.effect_uncertain, undefined);
    if (decision === "approve") assert.deepEqual(receipt.effect_error?.text, { owner: "workbench", key: "workbench.prologue.error.not-run" });
    else assert.equal(receipt.status, "rejected");
    await f.ports.queue.refresh("board"); assert.deepEqual(f.ports.queue.receipt(review.review_id), receipt);
  } finally { release.resolve(); await answering; }
}));

test("BL-359: a real Git decision storage failure cancels before dispatch, releases the workspace and sends no change event", t => inAssistantPage("en", async () => {
  const { sdk, ports, prepare } = await liveGitDecision(t);
  const events: string[] = [];
  ports.queue.observeSettlement(review => events.push(review.review_id));
  const first = await prepare("save-fails");
  const effect = (await sdk.effects.readRecovery()).effects.find(item => item.pending?.ref.id === first.review_id.slice("prologue-plugin:".length));
  assert.ok(effect);
  ports.decisionFailure = new Error("decision storage unavailable");
  await assert.rejects(ports.queue.respond({ review_id: first.review_id, version: first.reference.version, decision: "approve", actor_id: "person" }), /decision storage unavailable/);
  assert.equal(sdk.effects.get(effect.ref)?.state, "cancelled");
  assert.equal((await sdk.effects.inspectDispatch(effect.ref)).state, "not-dispatched");
  assert.equal(ports.decisions.size, 0);
  assert.deepEqual(ports.queue.receipt(first.review_id)?.effect_error?.text, { owner: "workbench", key: "workbench.prologue.error.not-run" });
  assert.equal(ports.queue.receipt(first.review_id)?.effect_uncertain, undefined);
  assert.deepEqual(events, []);
  ports.decisionFailure = undefined;
  const next = await prepare("new-operation");
  assert.equal(ports.queue.receipt(next.review_id)?.status, "pending", "the cancelled operation no longer blocks this workspace");
  await ports.queue.respond({ review_id: next.review_id, version: next.reference.version, decision: "reject", actor_id: "person" });
}));

test("BL-359: a failed Git dispatch inspection cannot turn a delivery failure into a no-dispatch conclusion", t => inAssistantPage("en", async () => {
  const { sdk, ports, prepare } = await liveGitDecision(t);
  const first = await prepare("unreadable-dispatch");
  ports.decisionFailure = new Error("decision storage unavailable");
  const inspection = t.mock.method(sdk.effects, "inspectDispatch", async () => { throw new Error("dispatch ledger unavailable"); });
  await assert.rejects(ports.queue.respond({ review_id: first.review_id, version: first.reference.version, decision: "approve", actor_id: "person" }), /decision storage unavailable/);
  assert.equal(ports.queue.receipt(first.review_id)?.effect_error, null);
  assert.deepEqual(ports.queue.receipt(first.review_id)?.delivery_error?.text, { owner: "workbench", key: "workbench.prologue.error.decision-undelivered" });
  assert.deepEqual(ports.queue.receipt(first.review_id)?.effect_uncertain?.text, { owner: "workbench", key: "workbench.assistant-card-view.status-unknown" });
  await assert.rejects(prepare("not-allowed-yet"), { code: "actions.conflict", text_key: "workbench.prologue.error.operation-busy" });
  inspection.mock.restore();
}));

test("BL-359: closing while a Git decision is saving proves cancellation without dispatch or notification", t => inAssistantPage("en", async () => {
  const { sdk, ports, reviews, prepare } = await liveGitDecision(t);
  const saving = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), cancelled = Promise.withResolvers<void>();
  const saveDecision = ports.saveDecision.bind(ports), cancel = sdk.effects.cancel.bind(sdk.effects);
  t.mock.method(ports, "saveDecision", async (key: string, value: StoredDecision) => {
    saving.resolve(); await release.promise; await saveDecision(key, value);
  });
  t.mock.method(sdk.effects, "cancel", async (ref: Parameters<typeof cancel>[0]) => {
    const result = await cancel(ref); cancelled.resolve(); return result;
  });
  let executions = 0;
  const events: string[] = [];
  ports.queue.observeSettlement(review => events.push(review.review_id));
  const request = await prepare("closing-before-dispatch", async () => { executions++; });
  const decision = ports.queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "person" });
  const rejected = assert.rejects(decision, { code: "agent.review_version_changed", text_key: "workbench.prologue.error.decision-expired" });
  await saving.promise;
  const closing = reviews.close();
  try { await cancelled.promise; } finally { release.resolve(); }
  await rejected; await closing;
  const effect = (await sdk.effects.readRecovery()).effects.find(item => item.pending?.ref.id === request.review_id.slice("prologue-plugin:".length));
  assert.ok(effect);
  assert.equal(sdk.effects.get(effect.ref)?.state, "cancelled");
  assert.equal((await sdk.effects.inspectDispatch(effect.ref)).state, "not-dispatched");
  assert.equal(executions, 0);
  assert.equal(ports.decisions.size, 1, "saving finished before the original wait rejected the answer");
  assert.deepEqual([ports.queue.receipt(request.review_id)?.effect_error?.text, ports.queue.receipt(request.review_id)?.effect_error?.reason], [{ owner: "workbench", key: "workbench.prologue.error.not-run-reason" }, { owner: "workbench", key: "workbench.prologue.error.decision-expired" }]);
  assert.equal(ports.queue.receipt(request.review_id)?.delivery_error, undefined);
  assert.deepEqual(events, []);
}));

test("BL-360: a Git pending closed during entry waiting cannot be approved or dispatched", async t => {
  const { sdk, ports, prepare } = await liveGitDecision(t);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  let executions = 0;
  const request = await prepare("pending-ended-before-commit", async () => { executions++; });
  const effect = (await sdk.effects.readRecovery()).effects.find(item => item.pending?.ref.id === request.review_id.slice("prologue-plugin:".length));
  assert.ok(effect?.pending);
  const result = ports.queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "person" }, {
    beforeEffect: async () => { entered.resolve(); await release.promise; },
  });
  const rejected = assert.rejects(result, { code: "agent.review_already_decided", text_key: "workbench.agent-review.no-waiter" });
  await entered.promise;
  await sdk.effects.answer(effect.pending.ref, { kind: "effect-approval", answer: "deny" });
  assert.notEqual(sdk.effects.pendings.get(effect.pending.ref)?.state, "open");
  release.resolve(); await rejected;
  assert.equal(ports.queue.receipt(request.review_id)?.status, "pending");
  assert.equal(ports.queue.receipt(request.review_id)?.decided_by, null);
  assert.equal(ports.decisions.size, 0); assert.equal(executions, 0);
  assert.equal((await sdk.effects.inspectDispatch(effect.ref)).state, "not-dispatched");
});

test("BL-359: Git close waits for an already-dispatched decision to publish its actual settlement", async t => {
  const { ports, reviews, prepare } = await liveGitDecision(t);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const events: string[] = [];
  ports.queue.observeSettlement(review => events.push(review.review_id));
  const request = await prepare("in-flight", async () => { entered.resolve(); await release.promise; });
  const decision = ports.queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "person" });
  await entered.promise;
  let closed = false;
  const closing = reviews.close().then(() => { closed = true; });
  try {
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(closed, false, "storage and queue notifications remain available to the dispatched operation");
  } finally { release.resolve(); }
  await decision; await closing;
  assert.equal(ports.queue.receipt(request.review_id)?.effect_settled, true);
  assert.deepEqual(events, [request.review_id]);
});

test("BL-359: Git close waits for accepted recovery to save its result and rejects new recovery", t => inAssistantPage("en", async () => {
  const { sdk, ports, reviews, prepare } = await liveGitDecision(t);
  const request = await prepare("recovering-at-close", async () => {
    throw Object.assign(new Error("lost dispatch receipt"), { code: "EFFECT_RECONCILE_REQUIRED" });
  });
  await ports.queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "person" });
  assert.ok(ports.queue.receipt(request.review_id)?.effect_uncertain);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  assert.deepEqual([...ports.decisions.values()][0]?.failure, { code: "EFFECT_RECONCILE_REQUIRED" });
  const saveReconciliation = ports.saveReconciliation.bind(ports);
  t.mock.method(ports, "saveReconciliation", async (key: string, value: NonNullable<StoredDecision["reconciliation"]>) => {
    entered.resolve(); await release.promise; await saveReconciliation(key, value);
  });
  const observe = async () => ({ revision: "original-index", observed_at: new Date().toISOString(), files: [], matches_before: true, matches_after: false });
  const events: string[] = [];
  ports.queue.observeSettlement(review => events.push(review.review_id));
  const input = { review_id: request.review_id, action: "not-happened" as const, actor_id: "person", revision: "original-index", reason: "The fixture stopped before applying an index change." };
  const control = { beforeEffect() {}, assertCurrent() {} };
  const recovery = ports.queue.recover(input, observe, control);
  await entered.promise;
  let closed = false, closing: Promise<void>;
  try {
    const scanned = Promise.withResolvers<void>(), readRecovery = sdk.effects.readRecovery.bind(sdk.effects);
    t.mock.method(sdk.effects, "readRecovery", async () => {
      const report = await readRecovery(); scanned.resolve(); return report;
    });
    closing = reviews.close().then(() => { closed = true; });
    await assert.rejects(ports.queue.recover(input, observe, control), { code: "agent.review_decision_pending", text_key: "workbench.agent-review.recovery-still-busy" });
    await assert.rejects(ports.queue.inspectRecovery(request.review_id, observe), { code: "agent.runtime_closed", text_key: "common.error.service-stopping" });
    await scanned.promise;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(closed, false);
  } finally { release.resolve(); }
  const result = await recovery; await closing;
  assert.equal(result.receipt.effect_uncertain, undefined);
  assert.deepEqual(result.receipt.effect_error?.text, { owner: "workbench", key: "workbench.agent-review.not-happened" });
  assert.equal(result.receipt.reconciliation?.reason, input.reason);
  assert.equal((await sdk.effects.readRecovery()).effects.find(effect => effect.pending?.ref.id === request.review_id.slice("prologue-plugin:".length))?.state, "failed");
  assert.deepEqual(events, [request.review_id]);
}));

test("APR-13: passive Git refresh leaves unknown history readable and cannot take an accepted manual settlement", async t => {
  const { sdk, ports, reviews, prepare } = await liveGitDecision(t);
  const request = await prepare("manual-recovery-notification", async () => {
    throw Object.assign(new Error("lost dispatch receipt"), { code: "EFFECT_RECONCILE_REQUIRED" });
  });
  await ports.queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "person" });
  await reviews.close(); ports.queue.close();
  ports.queue = new AgentReviewQueue({ permissions: testPermissionService() });
  ports.queue.bindDecisionStore(ports.decisionStore);
  const restored = createPrologueGitReviews(ports);
  const release = Promise.withResolvers<void>();
  let manual: Promise<unknown> | undefined;
  try {
    const resumeHistory = Promise.withResolvers<void>(), readRecovery = sdk.effects.readRecovery.bind(sdk.effects);
    const historicalRead = t.mock.method(sdk.effects, "readRecovery", async () => { await resumeHistory.promise; return readRecovery(); });
    const loading = ports.queue.refresh("board");
    const preparing = assert.rejects(restored.prepare(gitIntent({ project_id: "board", workspace_id: "workspace", operation_id: "another-operation",
      proposal_fingerprint: reviewProposalVersion({ action: "stage another change" }) }), { authority: held, check: async () => { assert.fail("unknown history must block preparation"); }, execute: async () => { assert.fail("unexpected dispatch"); } }), { code: "actions.conflict", text_key: "workbench.prologue.error.operation-busy" });
    resumeHistory.resolve();
    await Promise.all([loading, preparing]);
    assert.equal(historicalRead.mock.callCount(), 1, "refresh and prepare share the first recovery read");
    historicalRead.mock.restore();
    ports.failOnRead = ports.reads + 1;
    ports.readFailure = new Error("temporary old Git record read failure");
    await ports.queue.refresh("board");
    assert.ok(ports.queue.receipt(request.review_id)?.effect_uncertain);

    const written = Promise.withResolvers<void>(), reconcile = sdk.effects.reconcile.bind(sdk.effects);
    t.mock.method(sdk.effects, "reconcile", async (...args: Parameters<typeof reconcile>) => {
      const result = await reconcile(...args);
      written.resolve(); await release.promise; return result;
    });
    const events: string[] = [];
    ports.queue.observeSettlement(review => events.push(review.review_id));
    const observe = async () => ({ revision: "original-index", observed_at: new Date().toISOString(), files: [], matches_before: true, matches_after: false });
    const input = { review_id: request.review_id, action: "not-happened" as const, actor_id: "person", revision: "original-index", reason: "Checked this index." };
    const result = ports.queue.recover(input, observe, { beforeEffect() {}, assertCurrent() {} });
    manual = result;
    await Promise.race([written.promise, result]);
    await ports.queue.refresh("board");
    assert.ok(ports.queue.receipt(request.review_id)?.effect_uncertain);
    assert.deepEqual(events, []);
    release.resolve();
    const view = await result;
    assert.equal(view.receipt.effect_uncertain, undefined);
    assert.equal(view.receipt.reconciliation?.reason, input.reason);
    assert.deepEqual(events, [request.review_id]);
  } finally { release.resolve(); await manual?.catch(() => undefined); await restored.close(); }
});

test("APR-07/13: going on after an unknown outcome frees the folder and settles nothing, only over what the person saw, and stays so after a restart", async t => {
  const { sdk, ports, reviews, prepare } = await liveGitDecision(t);
  let runs = 0;
  const lost = async () => { runs++; throw Object.assign(new Error("lost dispatch receipt"), { code: "EFFECT_RECONCILE_REQUIRED" }); };
  const request = await prepare("lost-operation", lost);
  await ports.queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "person" });
  const seen = { revision: "now", observed_at: new Date().toISOString(), matches_before: false, matches_after: false };
  const control = { beforeEffect() {}, assertCurrent() {} }, input = { review_id: request.review_id, action: "acknowledge" as const, actor_id: "person", revision: "now" };
  const reconciled = t.mock.method(sdk.effects, "reconcile"), receipt = () => ports.queue.receipt(request.review_id)!;
  await assert.rejects(ports.queue.recover(input, async () => ({ ...seen, revision: "moved" }), control), { code: "agent.recovery_refused", text_key: "workbench.agent-review.acknowledge-changed" });
  await assert.rejects(ports.queue.recover(input, async () => { throw new Error("cannot be read"); }, control), { code: "agent.recovery_refused" });
  await assert.rejects(ports.queue.recover(input, async () => seen, { beforeEffect() {}, assertCurrent() { throw new Error("revoked"); } }), /revoked/);
  assert.equal(receipt().acknowledged, undefined);
  await assert.rejects(prepare("held-operation"), { code: "actions.conflict", text_key: "workbench.prologue.error.operation-busy" });

  const events: string[] = []; ports.queue.observeSettlement(review => events.push(review.review_id));
  const view = await ports.queue.recover(input, async () => seen, control);
  assert.equal(view.can_acknowledge, false); assert.equal(view.receipt.acknowledged?.actor_id, "person"); assert.ok(view.receipt.effect_uncertain);
  assert.deepEqual([view.receipt.effect_settled, view.receipt.effect_error, view.receipt.reconciliation], [false, null, undefined]);
  assert.deepEqual(events, [request.review_id]); assert.equal(reconciled.mock.callCount(), 0, "the effect stays as it is");
  await prepare("next-operation");

  await reviews.close(); ports.queue.close();
  ports.queue = new AgentReviewQueue({ permissions: testPermissionService() }); ports.queue.bindDecisionStore(ports.decisionStore);
  const restored = createPrologueGitReviews(ports);
  try {
    await ports.queue.refresh("board");
    assert.equal(receipt().acknowledged?.actor_id, "person"); assert.ok(receipt().effect_uncertain);
    await restored.prepare(gitIntent({ project_id: "board", workspace_id: "workspace", operation_id: "after-restart", proposal_fingerprint: reviewProposalVersion({ after: "restart" }) }), { authority: held, check: async () => {}, execute: async () => {} });
    assert.equal(runs, 1);
  } finally { await restored.close(); }
});

test("APR-07/13: a finding that was undone and then gone on from stays unknown in the real store, on refresh and after a restart", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "git-undone-")); let queue!: AgentReviewQueue, adapter!: Awaited<ReturnType<typeof createPrologueNodeAdapter>>;
  const start = async () => { queue = new AgentReviewQueue({ permissions: testPermissionService() });
    adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "molis.git.undone", appVersion: "1.0.0" }, storageRoot: path.join(root, "sdk"), reviewQueue: queue, modelConfiguration: async () => { throw new Error("no model"); } }); };
  const intent = (operation_id: string) => gitIntent({ project_id: "board", workspace_id: "workspace", operation_id, proposal_fingerprint: reviewProposalVersion({ operation_id }) });
  const observe = async () => ({ revision: "seen", observed_at: new Date().toISOString(), matches_before: true, matches_after: false }), control = { beforeEffect() {}, assertCurrent() {} };
  try {
    await start();
    const { review_id, reference } = await adapter.pluginOperations!.prepare(intent("undone-operation"), { authority: held, check: async () => {}, execute: async () => { throw Object.assign(new Error("lost"), { code: "EFFECT_RECONCILE_REQUIRED" }); } });
    await queue.respond({ review_id, version: reference.version, decision: "approve", actor_id: "person" });
    for (const action of ["not-happened", "undo", "acknowledge"] as const) await queue.recover({ review_id, action, actor_id: "person", revision: "seen" }, observe, control);
    const stillUnknown = () => { const receipt = queue.receipt(review_id)!; assert.ok(receipt.effect_uncertain); assert.equal(receipt.effect_error, null); assert.equal(receipt.acknowledged?.actor_id, "person"); };
    await queue.refresh("board"); stillUnknown();
    await adapter.close(); await start(); await queue.refresh("board"); stillUnknown();
    await adapter.pluginOperations!.prepare(intent("later-operation"), { authority: held, check: async () => {}, execute: async () => {} });
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("worktree creation with a missing dispatch receipt remains unknown after restart and cannot be retried as an index operation", async () => {
  const root=await mkdtemp(path.join(tmpdir(),"worktree-uncertain-"));let queue=new AgentReviewQueue({ permissions: testPermissionService() }),calls=0;
  const make=()=>createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,app:{appId:"molis.worktree.unknown",appVersion:"1.0.0"},storageRoot:path.join(root,"sdk"),reviewQueue:queue,modelConfiguration:async()=>{throw new Error("no model for directory preparation");}});
  let adapter=await make();
  const intent=gitIntent({project_id:"b",workspace_id:"w",operation_id:"worktree-unknown",proposal_fingerprint:reviewProposalVersion({directory:root}),kind:"git-worktree",summary:root});
  const execution={authority:heldFor("git-worktree"),check:async()=>{},execute:async()=>{calls++;await writeFile(path.join(root,"created"),"created once");throw Object.assign(new Error("lost receipt"),{code:"EFFECT_RECONCILE_REQUIRED"});}};
  try {
    const request=await adapter.pluginOperations!.prepare(intent,execution);
    await queue.respond({review_id:request.review_id, version: request.reference.version,decision:"approve",actor_id:"test"});
    assert.equal(queue.receipt(request.review_id)?.effect_settled,false);assert.ok(queue.receipt(request.review_id)?.effect_uncertain);
    await adapter.close();queue=new AgentReviewQueue({ permissions: testPermissionService() });adapter=await make();await queue.refresh("b");
    assert.equal(queue.get(request.review_id)?.operation?.kind,"git-worktree");assert.ok(queue.receipt(request.review_id)?.effect_uncertain);
    await assert.rejects(adapter.pluginOperations!.prepare({...intent,operation:{...intent.operation,operation_id:"worktree-next"}},execution),{ code: "actions.conflict", text_key: "workbench.prologue.error.operation-busy" });
    await assert.rejects(queue.respond({review_id:request.review_id, version: request.reference.version,decision:"approve",actor_id:"test"}), { code: "agent.review_already_decided" });
    assert.equal(calls,1);assert.equal(await readFile(path.join(root,"created"),"utf8"),"created once");
  } finally {await adapter.close();await rm(root,{recursive:true,force:true});}
});

test("Git uses the SDK's durable effect receipt and blocks redispatch after an uncertain result across restart", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "git-effect-")), target = path.join(root, "effect-count");
  let queue!: AgentReviewQueue, adapter!: Awaited<ReturnType<typeof createPrologueNodeAdapter>>, calls = 0;
  const start = async () => {
    queue = new AgentReviewQueue({ permissions: testPermissionService() });
    adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "molis.git.test", appVersion: "1.0.0" }, storageRoot: path.join(root, "sdk"), reviewQueue: queue,
      modelConfiguration: async () => { throw new Error("manual Git operations must not request a model"); } });
  };
  const intent = gitIntent({ project_id: "board", workspace_id: "workspace", operation_id: "operation-uncertain", proposal_fingerprint: reviewProposalVersion({ path: "note", before: "before", after: "after" }) });
  try {
    await start();
    const request = await adapter.pluginOperations!.prepare(intent, { authority: held, check: async () => {}, execute: async () => {
      calls++; await writeFile(target, String(calls)); throw Object.assign(new Error("receipt unavailable after dispatch"), { code: "EFFECT_RECONCILE_REQUIRED" });
    } });
    const duplicate = await adapter.pluginOperations!.prepare(intent, { authority: held, check: async () => {}, execute: async () => { calls++; } });
    assert.equal(duplicate.review_id, request.review_id); assert.equal(calls, 0);
    await assert.rejects(adapter.pluginOperations!.prepare({ ...intent, document: { ...intent.document, action_text: gitWords("git.review.unstage.action") } }, { authority: held, check: async () => {}, execute: async () => {} }), { code: "actions.conflict", text_key: "common.error.conflict" });
    const result = await queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "tester" });
    assert.equal(result.effect_settled, false); assert.ok(result.effect_uncertain); assert.equal(await readFile(target, "utf8"), "1");
    await adapter.close(); await start(); await queue.refresh("board");
    assert.ok(queue.receipt(request.review_id)?.effect_uncertain);
    await assert.rejects(adapter.pluginOperations!.prepare({ ...intent, operation: { ...intent.operation, operation_id: "second-operation" } }, { authority: held, check: async () => {}, execute: async () => { calls++; } }), { code: "actions.conflict", text_key: "workbench.prologue.error.operation-busy" });
    await assert.rejects(queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "tester" }), { code: "agent.review_already_decided" });
    assert.equal(calls, 1); assert.equal(await readFile(target, "utf8"), "1");
  } finally { await adapter!?.close(); await rm(root, { recursive: true, force: true }); }
});


// 104-2: in production a plugin's error reaches the Host from its own process with a key always set (its kind's sentence when it named none,
// or its own key, which the Host cannot read at settle time). An unconfirmed outcome must still read as unconfirmed and never retried,
// not as the kind's "please try again".
test("104-2: an uncertain plugin operation whose error carries only its kind's sentence is recorded as unconfirmed, never as try again", t => inAssistantPage("en", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "git-effect-kind-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "molis.git.kind", appVersion: "1.0.0" },
    storageRoot: path.join(root, "sdk"), reviewQueue: queue, modelConfiguration: async () => { throw new Error("manual Git operations must not request a model"); } });
  t.after(() => adapter.close());
  for (const [operation_id, text_key] of [["kind-only", "common.error.internal"], ["unreadable-own", "some-plugin.error.result-unknown"]] as const) {
    const request = await adapter.pluginOperations!.prepare(gitIntent({ project_id: "board", workspace_id: "workspace-" + operation_id, operation_id,
      proposal_fingerprint: reviewProposalVersion({ operation_id }) }), { authority: held, check: async () => {}, execute: async () => {
      throw new ActionError("EFFECT_RECONCILE_REQUIRED", "receipt unavailable after dispatch", { kind: "internal", recovery: "check_result", text_key });
    } });
    const result = await queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "tester" });
    assert.equal(result.effect_settled, false);
    assert.deepEqual(result.effect_uncertain?.text, { owner: "workbench", key: "workbench.assistant-card-view.status-unknown" }, operation_id);
    assert.doesNotMatch(readReviewNotice(result.effect_uncertain!, text => say.text(text)), /try again/iu, operation_id);
  }
}));

test("integration with an uncertain write retains its original review and blocks replay after restart", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "integration-uncertain-"));
  let queue = new AgentReviewQueue({ permissions: testPermissionService() }), calls = 0;
  const make = () => createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "molis.integration.unknown", appVersion: "1.0.0" }, storageRoot: path.join(root, "sdk"), reviewQueue: queue, modelConfiguration: async () => { throw new Error("manual operation"); } });
  let adapter = await make();
  const base = gitIntent({ project_id: "b", workspace_id: "w", operation_id: "integration-original", proposal_fingerprint: reviewProposalVersion({ root, path: "created", after: "once", base: "base" }), kind: "git-integration",
    files: [{ path: "created", before_text: null, after_text: "once", before_mode: null, after_mode: "100644" }] });
  const intent = { ...base, operation: { ...base.operation, directory: root, source_run: { session_id: "s", run_id: "r", subagent_id: "child" }, quiet_directories: [root + "/child"] },
    document: { ...base.document, fields: [{ label_text: gitWords("git.review.source-directory"), value: root + "/child" }, { label_text: gitWords("git.review.source-base"), value: "branch · base" }] } };
  const execution = { authority: heldFor("git-integration"), check: async () => {}, execute: async () => { calls++; await writeFile(path.join(root, "created"), "once"); throw Object.assign(new Error("write result uncertain"), { code: "EFFECT_RECONCILE_REQUIRED" }); } };
  try {
    const original = await adapter.pluginOperations!.prepare(intent, execution);
    await queue.respond({ review_id: original.review_id, version: original.reference.version, decision: "approve", actor_id: "user" });
    assert.ok(queue.receipt(original.review_id)?.effect_uncertain);
    await adapter.close(); queue = new AgentReviewQueue({ permissions: testPermissionService() }); adapter = await make(); await queue.refresh("b");
    assert.deepEqual(queue.get(original.review_id)?.document, intent.document);
    assert.ok(queue.receipt(original.review_id)?.effect_uncertain);
    await assert.rejects(adapter.pluginOperations!.prepare({ ...intent, operation: { ...intent.operation, operation_id: "integration-retry" } }, execution), { code: "actions.conflict", text_key: "workbench.prologue.error.operation-busy" });
    assert.equal(calls, 1); assert.equal(await readFile(path.join(root, "created"), "utf8"), "once");
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("after a restart, review refreshes bring earlier Git operations back once and do not reread the whole execution ledger", async () => {
  const fs = (await import("node:fs")).default, { syncBuiltinESMExports } = await import("node:module");
  const root = await mkdtemp(path.join(tmpdir(), "git-refresh-once-"));
  let queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const make = () => createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "molis.git.refresh", appVersion: "1.0.0" }, storageRoot: path.join(root, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => { throw new Error("manual Git operations must not request a model"); } });
  let adapter = await make();
  const original = fs.readFileSync;
  try {
    for (const operation_id of ["operation-one", "operation-two", "operation-three"]) {
      const request = await adapter.pluginOperations!.prepare(gitIntent({ project_id: "board", workspace_id: "workspace", operation_id, proposal_fingerprint: reviewProposalVersion({ path: operation_id, before: "a", after: "b" }),
        files: [{ path: operation_id, before_text: "a", after_text: "b", before_mode: "100644", after_mode: "100644" }] }),
        { authority: held, check: async () => {}, execute: async () => {} });
      await queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "tester" });
    }
    await adapter.close(); queue = new AgentReviewQueue({ permissions: testPermissionService() }); adapter = await make();
    await queue.refresh("board");
    assert.equal(queue.list("board").filter(item => item.operation?.kind === "git-index").length, 3, "the earlier operations are back after the restart");
    let reads = 0;
    fs.readFileSync = ((...args: Parameters<typeof original>) => { reads++; return original(...args); }) as typeof original; syncBuiltinESMExports();
    for (let index = 0; index < 5; index++) await queue.refresh("board");
    fs.readFileSync = original; syncBuiltinESMExports();
    assert.equal(reads, 0, "a refresh after the first finds nothing new to bring back and reads no stored record");
    assert.equal(queue.list("board").filter(item => item.operation?.kind === "git-index").length, 3);
  } finally { fs.readFileSync = original; syncBuiltinESMExports(); await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("BL-360: a real persisted Git wait restored after adapter shutdown offers neither decision and never dispatches", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "git-decisions-restart-"));
  let queue = new AgentReviewQueue({ permissions: testPermissionService() }), executions = 0;
  const make = () => createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "molis.git.decisions", appVersion: "1.0.0" }, storageRoot: path.join(root, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => { throw new Error("this operation needs no model"); } });
  let adapter = await make();
  try {
    const original = await adapter.pluginOperations!.prepare(gitIntent({ project_id: "board", workspace_id: "workspace", operation_id: "waiting-1", proposal_fingerprint: reviewProposalVersion({ path: "note", before: "before", after: "after" }) }), { authority: held, check: async () => {}, execute: async () => { executions++; } });
    assert.equal((await queue.decisions(original.review_id)).approve.available, true);
    await adapter.close(); queue.close(); queue = new AgentReviewQueue({ permissions: testPermissionService() }); adapter = await make(); await queue.refresh("board");
    assert.equal(queue.receipt(original.review_id)?.status, "cancelled");
    const decisions = await queue.decisions(original.review_id);
    assert.equal(decisions.approve.available, false); assert.equal(decisions.reject.available, false);
    await assert.rejects(queue.respond({ review_id: original.review_id, version: original.reference.version, decision: "reject", actor_id: "person" }), { code: "agent.review_already_decided" });
    await assert.rejects(queue.respond({ review_id: original.review_id, version: original.reference.version, decision: "approve", actor_id: "person" }), { code: "agent.review_already_decided" });
    assert.equal(executions, 0); assert.equal(queue.receipt(original.review_id)?.decided_by, null);
  } finally { await adapter.close(); queue.close(); await rm(root, { recursive: true, force: true }); }
});
