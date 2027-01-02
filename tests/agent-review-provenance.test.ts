import { say, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readReviewNotice } from "@molis-ai/molis-work-contracts/services/agent-host";
import { shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";
import assert from "node:assert/strict";
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentReviewQueue, reviewProposalVersion } from "@molis-ai/molis-work-service-agent-host";
import {
  PrologueApprovalBridge,
  ReviewDecisionStore,
  commandPermission,
  reviewDecisionKey,
  surfacePermission,
  type ReviewDecisionStorage,
  prologueEffects,
  type NodeHost,
} from "@molis-ai/molis-work-service-agent-host/testing";
import { createPrologueReviewDecisions } from "../horizontal/agent-host/dist/adapters/prologue-review-decisions.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentReviewRequest, ReviewDecisionRecord } from "@molis-ai/molis-work-contracts/services/agent-host";
import { testPermissionService } from "./fixtures/test-permissions.js";

const owner = { kind: "agent-review" as const, project_id: "project", plugin_id: "plugin", install_id: "original-install" };
const request = (id: string, command = "pwd", runId = id): AgentReviewRequest => ({
  review_id: id, reference: { owner, id, version: reviewProposalVersion({ command, args: [], run_id: runId }) },
  project_id: owner.project_id, plugin_id: owner.plugin_id, run: { session_id: "session", run_id: runId }, kind: "command",
  document: { kind: "command", command, args: [], cwd: ".", timeout_ms: 1000, escalate: false },
  requested_at: new Date().toISOString(),
});
const input = (review: AgentReviewRequest, actor = "person") => ({ review_id: review.review_id, version: review.reference.version, decision: "approve" as const, actor_id: actor });
const gate = () => { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; };

test("APR-08: close after SDK acceptance preserves the decision but cannot create a new app allowance", async () => {
  const f = fixture(), accepted = gate(), returnAnswer = gate(); let appGrants = 0;
  const pending = { ref: { kind: "pending" as const, id: "desktop", revision: 1 }, kind: "effect-approval", state: "open" as const, preparedAtMs: Date.now(),
    origin: { session: "session", run: "run" }, why: "Click" };
  const document = { kind: "tool-operation" as const, tool: "surface-act", summary_text: ["Click"], round_allow: { app: "test.application", label: "Test" }, fields: [] };
  const reference = { ...request("prologue:desktop").reference, version: reviewProposalVersion(document) };
  const approval = { beforeEffect: async () => {}, assertCurrent() {}, permission: surfacePermission({ surface: "desktop", action: "pointer", scope: "test.application" }, true) };
  const bridge = new PrologueApprovalBridge({ queue: f.queue, pendings: { read: async () => pending, document: async () => document,
    reference: async () => reference, approvalAuthority: async () => approval, canAnswer: () => true,
    answer: async (_ref, _answer, assertCurrent) => { assertCurrent(); accepted.release(); await returnAnswer.promise; return { authorized: true }; },
  }, rememberDesktopApp: async () => { appGrants++; } });
  let closing: Promise<void> | undefined;
  try {
    const review = bridge.mirror({ pending, owner, run: { session_id: "session", run_id: "run" }, kind: "tool-operation", document, reference, approval });
    const deciding = f.queue.respond({ ...input(review), remember: "permanent" });
    await accepted.promise; closing = bridge.close(); returnAnswer.release();
    const receipt = await deciding; await closing;
    assert.deepEqual(receipt.source, { kind: "person", actor_id: "person" }); assert.equal(receipt.status, "approved");
    assert.ok(receipt.remember_error); assert.equal(receipt.delivery_error, undefined); assert.equal(appGrants, 0);
    assert.equal((await f.store.read(reference))?.record.decision, "approve");
  } finally { returnAnswer.release(); await closing; f.queue.close(); }
});

test("APR-07/12: absent source recovery retries only its original history and coalesces concurrent reads", { timeout: 10_000 }, async t => {
  const f = fixture(), r = request("original-history"); t.after(() => f.queue.close());
  const entered = gate(), resume = gate(); let reads = 0, fail = true;
  f.queue.restoreUnreadableDecision({ ...r, requested_at: "2026-11-13T00:00:00Z" }, async () => {
    reads++; if (fail) throw new Error("history temporarily unreadable");
    entered.release(); await resume.promise;
    return { request: r, decision: { status: "approved", decided_by: "original-person", decided_at: "2026-11-12T00:00:00Z", note: "original decision",
      source: { kind: "person", actor_id: "forged-old-field" } } };
  });
  await f.queue.refresh(owner.project_id);
  const unreadable = f.queue.receipt(r.review_id)?.decision_save_error;
  assert.deepEqual(unreadable?.text, { owner: "workbench", key: "workbench.agent-review.error.decision-unreadable" });
  const notices = ["en", "ja"].map(locale => withPagePacks(locale, [shippedPagePack("workbench", locale)], () => {
    const notice = readReviewNotice(unreadable!, text => say.text(text));
    assert.equal(notice, uiText.text("workbench.agent-review.error.decision-unreadable"));
    return notice;
  }));
  assert.notEqual(notices[0], notices[1], "the same receipt is read in each reader's language");
  fail = false;
  const first = f.queue.refresh(owner.project_id); await entered.promise;
  f.queue.restoreUnreadableDecision(r, async () => { assert.fail("repeat recovery registration must not replace the original claim"); });
  const second = f.queue.refresh(owner.project_id);
  const choices = await f.queue.decisions(r.review_id); assert.equal(choices.approve.available, false); assert.equal(choices.reject.available, false);
  assert.ok(f.queue.receipt(r.review_id)?.decision_save_error); resume.release(); await Promise.all([first, second]);
  assert.equal(reads, 2); assert.deepEqual(f.queue.get(r.review_id), r);
  const receipt = f.queue.receipt(r.review_id)!;
  assert.equal(receipt.status, "approved"); assert.equal(receipt.decided_by, "original-person"); assert.equal(receipt.source, undefined);
  assert.equal(receipt.decision_save_error, undefined); assert.equal(f.answers(), 0);
  assert.throws(() => f.queue.consumeApproval(r.review_id), { code: "agent.review_not_approved" });
});

test("APR-08: a history placeholder cannot replace a live in-flight decision claim", { timeout: 10_000 }, async t => {
  const f = fixture(), r = request("live"); t.after(() => f.queue.close()); f.admit(r);
  const entered = gate(), resume = gate();
  f.hooks.beforeCreate = async () => { entered.release(); await resume.promise; };
  const deciding = f.queue.respond(input(r)); await entered.promise;
  f.queue.restoreUnreadableDecision(r, async () => { assert.fail("live decisions cannot enter old-history recovery"); });
  await assert.rejects(f.queue.respond(input(r)), { code: "agent.review_decision_pending" });
  resume.release(); const receipt = await deciding;
  assert.equal(receipt.effect_settled, true); assert.equal(receipt.decision_save_error, undefined); assert.equal(f.answers(), 1);
});

/** Controlled storage failures around the production decision service's CAS and read-back algorithm. */
function fixture() {
  const values = new Map<string, unknown>();
  const transactions: string[][] = [];
  const hooks: { beforeCreate?: () => Promise<void>; afterCreate?: () => Promise<void>; beforeRead?: () => Promise<void> } = {};
  const createMany: NonNullable<ReviewDecisionStorage["createMany"]> = async (entries, control) => {
    await hooks.beforeCreate?.(); await control.beforeEffect(); control.assertCurrent();
    if (entries.some(({ id }) => values.has(id))) throw new Error("CAS conflict");
    for (const { id, value } of entries) values.set(id, structuredClone(value));
    transactions.push(entries.map(entry => entry.id));
    await hooks.afterCreate?.();
  };
  const store = new ReviewDecisionStore({
    async read(id) { await hooks.beforeRead?.(); return structuredClone(values.get(id)); },
    create: (id, value, control) => createMany([{ id, value }], control),
    createMany,
    async withControl(control, work) { await control.beforeEffect(); control.assertCurrent(); return work(); },
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["project"] }), decisions: store });
  let answers = 0;
  const admit = (review: AgentReviewRequest, available?: () => Promise<() => boolean>, assertApprovalCurrent?: () => void) => {
    queue.request(review);
    const { document } = review;
    // The execution owner's reading of the command, as the Prologue adapter takes it from the runtime's published plan.
    const permission = document.kind === "command" ? commandPermission(review, { executable: document.command, argv: document.args, cwd: document.cwd,
      envAllowlist: document.env_allowlist ?? [], timeoutMs: document.timeout_ms, escalate: document.escalate !== false }, true) : undefined;
    queue.registerDecisionHandler(review.review_id, async (decision, commit) => {
      await commit(); commit.assertCurrent();
      if (decision.decision === "approve") queue.consumeApproval(review.review_id);
      answers++;
      return decision.decision === "approve" ? queue.settle(review.review_id, { ok: true }) : queue.receipt(review.review_id)!;
    }, { available, assertApprovalCurrent, permission });
    // The adapter's one automatic answer for a command, through the same decision path as a click.
    void (async () => {
      const rule = permission && await queue.matchRule(permission, true);
      if (rule) await queue.respondAutomatically(review, rule.source, rule.assertCurrent);
    })().catch(() => { /* a lost race leaves the person's decision */ });
  };
  return { values, transactions, hooks, store, queue, admit, answers: () => answers };
}

const choice = (review: AgentReviewRequest, decision: "approve" | "reject" = "approve") =>
  ({ review_id: review.review_id, version: review.reference.version, decision });
const submission = (...items: ReturnType<typeof choice>[]) => ({ actor_id: "person", submission_id: "one-choice-set", items });

test("one submission cannot mix two runs or two sessions, even for the same person and project", async t => {
  const f = fixture();
  t.after(() => f.queue.close());
  const a = request("A"), b = request("B"), c = request("C", "pwd", "A");
  c.run = { session_id: "other", run_id: "A" };
  for (const item of [a,b,c]) f.admit(item);
  for (const other of [b,c]) {
    await assert.rejects(f.queue.respondMany(submission(choice(a), choice(other))), { code: "agent.answer_invalid" });
  }
  assert.equal(f.values.size, 0);
  assert.equal(f.answers(), 0);
});

test("one guarded SDK transaction releases independent answers and never repeats an uncertain delivery", async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-review-decisions-"));
  const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
  const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node")) as { createNodeHost(options: { storageRoot: string }): NodeHost };
  const host = createNodeHost({ storageRoot: join(root, "sdk") }), effects = prologueEffects(host);
  const store = createPrologueReviewDecisions(effects, "molis.review.decisions");
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["project"] }), decisions: store });
  const transactions: string[][] = [], answers: string[] = [];
  const guarded = effects.host.storage.commitGuarded!.bind(effects.host.storage);
  effects.host.storage.commitGuarded = async (entries, check) => {
    await guarded(entries, check);
    transactions.push(entries.map(entry => entry.id));
    throw new Error("commit return lost");
  };
  const pending = (id: string) => ({ ref: { kind: "pending" as const, id, revision: 1 }, kind: "effect-approval", state: "open" as const, preparedAtMs: Date.now(),
    origin: { session: "session", run: "run" }, why: "Review" });
  const approval = { beforeEffect: async () => {}, assertCurrent() {} };
  const bridge = new PrologueApprovalBridge({ queue, pendings: {
    read: async ref => pending(ref.id), canAnswer: () => true, approvalAuthority: async () => approval,
    document: async row => request(row.ref.id).document, reference: async row => request("prologue:" + row.ref.id).reference,
    async answer(ref, answer, assertCurrent) {
      assertCurrent();
      answers.push(ref.id + ":" + answer.answer);
      if (ref.id === "C") throw new Error("delivery unknown");
      if (answer.answer === "allow") {
        await appendFile(join(root, "executed"), ref.id);
        queue.settle("prologue:" + ref.id, { ok: true });
      }
      return { authorized: answer.answer === "allow" };
    },
  } });
  t.after(async () => { await bridge.close(); queue.close(); effects.close(); await host.closeStorage(); await rm(root, { recursive: true, force: true }); });
  const ask = (id: string) => {
    const { reference, kind, document } = request("prologue:" + id);
    return bridge.mirror({ pending: pending(id), owner, run: { session_id: "session", run_id: "run" }, reference, kind, document, approval });
  };
  const a = ask("A"), b = ask("B"), c = ask("C"), later = ask("later");
  const batch = submission(choice(a), choice(b, "reject"), choice(c));
  const results = await queue.respondMany(batch);
  assert.deepEqual(results.map(result => "receipt" in result && result.receipt.status), ["approved", "rejected", "approved"]);
  assert.equal(queue.receipt(a.review_id)?.effect_settled, true);
  // The executor's own error is a diagnostic: the receipt reads the platform's words for an unknown delivery.
  assert.deepEqual(queue.receipt(c.review_id)?.delivery_error?.text, { owner: "workbench", key: "workbench.agent-review.error.delivery-unknown" });
  assert.equal(queue.receipt(later.review_id)?.status, "pending");
  assert.equal(await store.read(later.reference), undefined);
  for (const item of batch.items) {
    const key = reviewDecisionKey(queue.get(item.review_id)!.reference);
    const saved = await store.storage.read(key) as { submission_id: string; record: ReviewDecisionRecord };
    assert.equal(saved.submission_id, batch.submission_id);
    assert.equal(saved.record.decision, item.decision);
    assert.deepEqual(saved.record.source, { kind: "person", actor_id: batch.actor_id });
  }
  const replay = await queue.respondMany(batch);
  assert.ok(replay.every(result => "code" in result && result.code === "agent.review_already_decided"));
  assert.deepEqual(transactions, [[a, b, c].map(review => reviewDecisionKey(review.reference))]);
  assert.deepEqual(answers.sort(), ["A:allow", "B:deny", "C:allow"]);
  assert.equal(await readFile(join(root, "executed"), "utf8"), "A");
  assert.throws(() => queue.consumeApproval(c.review_id), { code: "agent.review_not_approved" });
});

test("a stale selection returns only that row and does not strand the other owners at commit", async t => {
  const f = fixture(), a = request("A", "pwd", "round"), b = request("B", "pwd", "round"), c = request("C", "pwd", "round");
  t.after(() => f.queue.close());
  for (const review of [a, b, c]) f.admit(review);
  const results = await f.queue.respondMany(submission(choice(a), { ...choice(b), version: "previous" }, choice(c)));
  assert.deepEqual(results.map(item => "receipt" in item ? item.receipt.effect_settled : item.code), [true, "agent.review_version_changed", true]);
  assert.deepEqual(results[1], { review_id: "B", code: "agent.review_version_changed", reason: { owner: "workbench", key: "workbench.agent-review.error.proposal-changed" } });
  assert.deepEqual(f.transactions, [[reviewDecisionKey(a.reference), reviewDecisionKey(c.reference)]]);
  assert.equal(f.answers(), 2); assert.equal(f.queue.receipt("B")?.status, "pending");
});

test("a single decision racing a batch claims once and only the other keys retry after a CAS conflict", async t => {
  const f = fixture(), other = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["project"] }), decisions: f.store });
  const a = request("A", "pwd", "round"), b = request("B", "pwd", "round"), c = request("C", "pwd", "round"), entered = gate(), resume = gate();
  t.after(() => { resume.release(); f.queue.close(); other.close(); });
  for (const review of [a, b, c]) f.admit(review);
  let answers = 0;
  other.request(b);
  other.registerDecisionHandler("B", async (_input, commit) => { const receipt = await commit(); answers++; return receipt; });
  f.hooks.beforeCreate = async () => { f.hooks.beforeCreate = undefined; entered.release(); await resume.promise; };
  const batch = f.queue.respondMany(submission(choice(a), choice(b), choice(c)));
  await entered.promise;
  await assert.rejects(f.queue.respond(input(b)), { code: "agent.review_decision_pending" });
  await other.respond({ ...input(b, "winner"), decision: "reject" });
  resume.release();
  const results = await batch;
  assert.deepEqual(results.map(item => "receipt" in item ? item.receipt.effect_settled : item.code), [true, "agent.review_already_decided", true]);
  assert.deepEqual(f.transactions, [[reviewDecisionKey(b.reference)], [reviewDecisionKey(a.reference), reviewDecisionKey(c.reference)]]);
  assert.equal(f.answers(), 2); assert.equal(answers, 1);
  assert.equal(f.queue.receipt("B")?.status, "rejected"); assert.equal((await f.store.read(b.reference))?.record.actor_id, "winner");
});

test("two queues submitting identical choices with the same key and clock cannot both deliver", async t => {
  const f = fixture(), a = request("A", "pwd", "round"), b = request("B", "pwd", "round"), recorded = gate(), release = gate();
  let deliveries = 0;
  const open = () => {
    const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["project"] }), decisions: f.store, now: () => new Date(0) });
    for (const review of [a, b]) {
      queue.request(review);
      queue.registerDecisionHandler(review.review_id, async (_input, commit) => { const receipt = await commit(); deliveries++; return receipt; });
    }
    return queue;
  };
  const first = open(), second = open(), batch = submission(choice(a), choice(b));
  t.after(() => { release.release(); first.close(); second.close(); f.queue.close(); });
  f.hooks.afterCreate = async () => { recorded.release(); await release.promise; throw new Error("return lost"); };
  const writing = first.respondMany(batch);
  await recorded.promise;
  const replay = await second.respondMany(batch);
  assert.deepEqual(replay.map(item => "code" in item && item.code), ["agent.review_already_decided", "agent.review_already_decided"]);
  assert.equal(deliveries, 0);
  release.release();
  assert.deepEqual((await writing).map(item => "receipt" in item && item.receipt.status), ["approved", "approved"]);
  assert.equal(f.transactions.length, 1); assert.equal(deliveries, 2);
});

test("a waiter lost after persistence keeps its decision and never blocks the other delivery", async t => {
  const f = fixture(), a = request("A", "pwd", "round"), b = request("B", "pwd", "round");
  t.after(() => f.queue.close());
  let open = true;
  f.admit(a); f.admit(b, async () => () => open);
  f.hooks.afterCreate = async () => { open = false; };
  const [first, lost] = await f.queue.respondMany(submission(choice(a), choice(b)));
  assert.ok(first && "receipt" in first && first.receipt.effect_settled);
  assert.ok(lost && "receipt" in lost && lost.receipt.delivery_error);
  assert.equal(lost.receipt.status, "approved"); assert.equal(lost.receipt.effect_settled, false);
  assert.equal((await f.store.read(b.reference))?.record.decision, "approve");
  assert.equal(f.answers(), 1);
  await assert.rejects(f.queue.respond(input(b)), { code: "agent.review_already_decided" });
  assert.throws(() => f.queue.consumeApproval("B"), { code: "agent.review_not_approved" });
});

test("owner exit before commit and loss of authority at the storage fence leave independent choices intact", async t => {
  const f = fixture(), a = request("A", "pwd", "round"), b = request("B", "pwd", "round"), c = request("C", "pwd", "round"), d = request("D", "pwd", "round");
  t.after(() => f.queue.close());
  f.admit(a); f.admit(d); f.queue.request(b); f.queue.request(c);
  let current = true, delivered = false;
  f.queue.registerDecisionHandler("B", async () => { throw new ActionError("agent.pending_not_open", "Owner left", { text_key: "" }); });
  f.queue.registerDecisionHandler("C", async (_input, commit) => {
    const receipt = await commit(() => { if (!current) throw new ActionError("agent.review_not_permitted", "Authority ended", { text_key: "" }); });
    delivered = true; return receipt;
  });
  f.hooks.beforeCreate = async () => { current = false; };
  const results = await f.queue.respondMany(submission(choice(a), choice(b), choice(c), choice(d)));
  assert.deepEqual(results.map(item => "receipt" in item ? item.receipt.effect_settled : item.code),
    [true, "agent.pending_not_open", "agent.review_not_permitted", true]);
  assert.deepEqual(f.transactions, [[reviewDecisionKey(a.reference), reviewDecisionKey(d.reference)]]);
  assert.equal(delivered, false); assert.equal(f.answers(), 2);
  assert.equal(f.queue.isDeciding("B"), false); assert.equal(f.queue.isDeciding("C"), false);
});

test("a failed batch with absent read-back delivers nothing and leaves both decisions open", async t => {
  const f = fixture(), a = request("A", "pwd", "round"), b = request("B", "pwd", "round");
  t.after(() => f.queue.close()); f.admit(a); f.admit(b);
  let writes = 0, reads = 0;
  f.hooks.beforeCreate = async () => { writes++; throw new Error("write failed"); };
  f.hooks.beforeRead = async () => { reads++; };
  const results = await f.queue.respondMany(submission(choice(a), choice(b, "reject")));
  assert.deepEqual(results.map(item => "code" in item && item.code), ["actions.execution_failed", "actions.execution_failed"]);
  assert.equal(writes, 1); assert.equal(reads, 2); assert.equal(f.answers(), 0); assert.equal(f.values.size, 0);
  assert.equal((await f.queue.decisions("A")).approve.available, true);
  assert.equal((await f.queue.decisions("B")).reject.available, true);
});

// APR-07 / APR-07/12: version and provenance refer to the original operation; display/order changes cannot mint a second key.
test("APR-07: canonical proposal versions bind content, while the CAS key excludes version", () => {
  assert.equal(reviewProposalVersion({ a: 1, b: { y: 2, x: 3 } }), reviewProposalVersion({ b: { x: 3, y: 2 }, a: 1 }));
  assert.notEqual(reviewProposalVersion({ command: "pwd" }), reviewProposalVersion({ command: "rm" }));
  const original = request("r").reference;
  const changedVersion = { ...original, version: "other" };
  assert.equal(reviewDecisionKey(original), reviewDecisionKey(changedVersion));
  assert.notEqual(reviewDecisionKey(original), reviewDecisionKey({ ...original, owner: { ...owner, install_id: "replacement" } }));
});

test("APR-07: a stale displayed version cannot write a decision or answer an owner", async t => {
  const f = fixture(); t.after(() => f.queue.close()); const r = request("r"); f.admit(r);
  await assert.rejects(f.queue.respond({ ...input(r), version: "stale" }), { code: "agent.review_version_changed" });
  assert.equal(f.values.size, 0); assert.equal(f.answers(), 0); assert.equal(f.queue.receipt(r.review_id)?.status, "pending");
});

test("APR-14/16: the owner projects the committed decision and its original version, even after restoration", async t => {
  const f = fixture(), reopened = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["project"] }), decisions: f.store });
  t.after(() => { f.queue.close(); reopened.close(); });
  const r = request("fixed-review"); f.admit(r);
  assert.equal((await f.queue.readMany([r.review_id]))[0]?.decision, undefined);
  await f.queue.respond(input(r));
  const expected = { reference: r.reference, decision_id: r.review_id };
  assert.deepEqual((await f.queue.readMany([r.review_id]))[0]?.decision, expected);
  reopened.restoreDecision(r, { status: "approved", decided_by: "person", decided_at: "2026-11-12T00:00:00Z", note: null });
  assert.equal((await reopened.readMany([r.review_id]))[0]?.decision, undefined, "a legacy receipt alone cannot identify an authoritative record");
  const original = await f.store.read(r.reference);
  assert.ok(original);
  reopened.restoreRecordedDecision(original);
  assert.deepEqual((await reopened.readMany([r.review_id]))[0]?.decision, expected);
  assert.equal((await reopened.readMany([r.review_id]))[0]?.decisions.approve.available, false);
});

test("APR-08: revocation after a storage wait refuses the actual commit", async t => {
  const f = fixture(); t.after(() => f.queue.close()); const r = request("r"); f.admit(r);
  const entered = gate(), resume = gate(); let current = true;
  f.hooks.beforeCreate = async () => { entered.release(); await resume.promise; };
  const deciding = f.queue.respond(input(r), { assertCurrent() { assert.ok(current, "entry revoked"); } });
  await entered.promise; current = false; resume.release();
  await assert.rejects(deciding, /entry revoked/);
  assert.equal(f.values.size, 0); assert.equal(f.answers(), 0); assert.equal(f.queue.receipt(r.review_id)?.status, "pending");
});

test("APR-07/12: cancellation after atomic write preserves the person fact but never answers or permits reuse", async t => {
  const f = fixture(); t.after(() => f.queue.close()); const r = request("r"); f.admit(r);
  const committed = gate(), resume = gate();
  f.hooks.afterCreate = async () => { committed.release(); await resume.promise; };
  const deciding = f.queue.respond(input(r));
  await committed.promise; f.queue.cancel(r.review_id, { code: "actions.cancelled", text_key: "common.workspaces.cancelled" }); resume.release();
  await assert.rejects(deciding, { code: "agent.pending_not_open" });
  assert.equal(f.answers(), 0); assert.equal(f.queue.receipt(r.review_id)?.status, "approved");
  assert.deepEqual(f.queue.receipt(r.review_id)?.source, { kind: "person", actor_id: "person" });
  assert.equal((await f.store.read(r.reference))?.record.decision, "approve");
  assert.ok(f.queue.receipt(r.review_id)?.delivery_error);
  assert.throws(() => f.queue.consumeApproval(r.review_id), { code: "agent.review_not_approved" });
});

test("APR-07/12: a lost commit return is resolved by this invocation's token and delivered once", async t => {
  const f = fixture(); t.after(() => f.queue.close()); const r = request("r"); f.admit(r);
  f.hooks.afterCreate = async () => { throw new Error("reply lost after rename"); };
  const receipt = await f.queue.respond(input(r));
  assert.equal(receipt.status, "approved"); assert.equal(receipt.effect_settled, true); assert.equal(f.answers(), 1);
  await assert.rejects(f.queue.respond(input(r)), { code: "agent.review_already_decided" });
  assert.equal(f.answers(), 1); assert.equal(f.values.size, 1);
});

test("APR-07/12: uncertain save blocks both choices; later read restores only the fact, never delivery", async t => {
  const f = fixture(); t.after(() => f.queue.close()); const r = request("r"); f.admit(r);
  f.hooks.afterCreate = async () => { throw new Error("reply lost"); };
  f.hooks.beforeRead = async () => { throw new Error("disk unavailable"); };
  await assert.rejects(f.queue.respond(input(r)), { code: "agent.review_decision_pending" });
  assert.equal(f.answers(), 0); assert.ok(f.queue.receipt(r.review_id)?.decision_save_error);
  const decisions = await f.queue.decisions(r.review_id);
  assert.equal(decisions.approve.available, false); assert.equal(decisions.reject.available, false);
  f.hooks.beforeRead = undefined;
  await f.queue.refresh(owner.project_id);
  assert.equal(f.queue.receipt(r.review_id)?.status, "approved"); assert.equal(f.queue.receipt(r.review_id)?.decision_save_error, undefined);
  assert.equal(f.answers(), 0); assert.throws(() => f.queue.consumeApproval(r.review_id), { code: "agent.review_not_approved" });
});

test("APR-07/12: two queues racing the same CAS produce one source and one answer", async t => {
  const f = fixture(), other = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["project"] }), decisions: f.store }); t.after(() => { f.queue.close(); other.close(); });
  const r = request("r"); f.admit(r); other.request(r); let otherAnswers = 0;
  other.registerDecisionHandler(r.review_id, async (_decision, commit) => { await commit(); otherAnswers++; return other.receipt(r.review_id)!; });
  const results = await Promise.allSettled([f.queue.respond(input(r, "first")), other.respond(input(r, "second"))]);
  assert.equal(results.filter(item => item.status === "fulfilled").length, 1);
  assert.equal(f.answers() + otherAnswers, 1); assert.equal(f.values.size, 1);
  const saved = await f.store.read(r.reference); assert.ok(saved);
  assert.deepEqual(saved.record.source, { kind: "person", actor_id: saved.record.actor_id });
  assert.equal(f.queue.receipt(r.review_id)?.decided_by, other.receipt(r.review_id)?.decided_by);
});

test("APR-07/12: a person beating a waiting session policy keeps person provenance", async t => {
  const f = fixture(); t.after(() => f.queue.close()); const first = request("first"); f.admit(first);
  await f.queue.respond({ ...input(first, "rule-setter"), remember: "permanent" });
  const second = request("second"), entered = gate(), resume = gate(); let reads = 0;
  f.admit(second, async () => { if (++reads === 1) { entered.release(); await resume.promise; } return () => true; });
  await entered.promise;
  const receipt = await f.queue.respond(input(second, "clicker")); resume.release();
  assert.deepEqual(receipt.source, { kind: "person", actor_id: "clicker" }); assert.equal(receipt.standing_rule, undefined);
  assert.deepEqual((await f.store.read(second.reference))?.record.source, receipt.source);
  assert.equal(f.answers(), 2);
});

test("APR-07/12: repeated exact commands carry a stable policy reference instead of a person vote", async t => {
  const f = fixture(); t.after(() => f.queue.close()); const first = request("first"); f.admit(first);
  await f.queue.respond({ ...input(first), remember: "permanent" });
  const second = request("second"), third = request("third");
  for (const r of [second, third]) {
    const done = gate(), detach = f.queue.observeSettlement(row => { if (row.review_id === r.review_id) done.release(); });
    f.admit(r); await done.promise; detach();
  }
  const a = (await f.store.read(second.reference))?.record.source, b = (await f.store.read(third.reference))?.record.source;
  assert.equal(a?.kind, "policy"); assert.deepEqual(a, b); assert.equal(f.answers(), 3);
});

test("APR-07/12: malformed provenance is an explicit read failure, not an absent decision", async () => {
  const f = fixture(), r = request("r");
  const record: ReviewDecisionRecord = { reference: r.reference, decision: "approve", actor_id: "p", decided_at: new Date().toISOString(), note: null, source: { kind: "person", actor_id: "p" } };
  await f.store.save(record, r, { beforeEffect() {}, assertCurrent() {} });
  const key = reviewDecisionKey(r.reference), original = f.values.get(key) as { record: ReviewDecisionRecord };
  for (const decision of [["approve"], ["reject"]]) {
    f.values.set(key, { ...original, record: { ...record, decision } });
    await assert.rejects(f.store.read(r.reference), { code: "agent.review_unreadable" });
  }
  f.values.set(key, { ...original, record: { ...record, source: { kind: "person", actor_id: "forged" } } });
  await assert.rejects(f.store.read(r.reference), { code: "agent.review_unreadable" }); f.queue.close();
});

test("APR-12: one unreadable Host decision leaves the others visible and can be read again", async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-approval-history-"));
  const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
  const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node")) as { createNodeHost(options: { storageRoot: string }): NodeHost };
  const host = createNodeHost({ storageRoot: join(root, "sdk") }), effects = prologueEffects(host);
  const store = createPrologueReviewDecisions(effects, "molis.approval.history");
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: store });
  t.after(async () => { queue.close(); effects.close(); await host.closeStorage(); await rm(root, { recursive: true, force: true }); });
  const save = async (id: string) => {
    const card: AgentReviewRequest = { ...request(id), run: null, operation: { kind: "hand-work", operation_id: id },
      kind: "tool-operation", document: { kind: "tool-operation", tool: "delegate-work", summary_text: [id], fields: [] } };
    const result = await store.save({ reference: card.reference, decision: "approve", decided_at: card.requested_at,
      actor_id: "owner", note: null, source: { kind: "person", actor_id: "owner" } }, card, { beforeEffect() {}, assertCurrent() {} });
    assert.equal(result.state, "committed");
    return reviewDecisionKey(card.reference);
  };
  const first = await save("first"), second = await save("second");
  const read = host.storage.readSecure.bind(host.storage), list = host.storage.list.bind(host.storage);
  let reads = 0, blocked = true;
  host.storage.readSecure = async query => {
    if (query.id === first) { reads++; if (blocked) throw new Error("simulated unavailable row"); }
    return read(query);
  };
  let incomplete = 0;
  const refresh = () => queue.refresh(owner.project_id, () => { incomplete++; });
  await Promise.all([refresh(), refresh()]);
  assert.equal(queue.get("first"), null);
  assert.equal(queue.receipt("second")?.status, "approved");
  assert.equal(reads, 1, "concurrent refreshes share the same scan");
  blocked = false;
  await refresh();
  assert.equal(queue.receipt("first")?.status, "approved");
  assert.equal((await queue.decisions("first")).approve.available, false);
  await refresh();
  assert.equal(reads, 2, "a complete history stays cached");
  assert.equal(incomplete, 2, "both concurrent callers see the incomplete history");

  host.storage.readSecure = query => read({ ...query, id: second });
  const swapped = new AgentReviewQueue({ permissions: testPermissionService(), decisions: store });
  try {
    await swapped.refresh(owner.project_id, () => { incomplete++; });
    assert.equal(incomplete, 3, "each decision must match the key in the index");
    assert.equal(swapped.get("first"), null);
    assert.equal(swapped.receipt("second")?.status, "approved");
  } finally { swapped.close(); }

  host.storage.readSecure = read;
  host.storage.list = async query => {
    const page = await list(query);
    return { ...page, records: page.records.filter(record => record.id !== first), damaged: [first] };
  };
  const damaged = new AgentReviewQueue({ permissions: testPermissionService(), decisions: store });
  try {
    await damaged.refresh(owner.project_id, () => { incomplete++; });
    assert.equal(damaged.get("first"), null);
    assert.equal(damaged.receipt("second")?.status, "approved");
    assert.equal(incomplete, 4, "the SDK reports damaged keys separately from the records");
    host.storage.list = list;
    await damaged.refresh(owner.project_id);
    assert.equal(damaged.receipt("first")?.status, "approved");
  } finally { damaged.close(); }

  let pages = 0;
  host.storage.list = async () => {
    assert.ok(++pages <= 2, "a repeated cursor must stop pagination");
    return { records: [], cursor: "repeated" };
  };
  await assert.rejects(store.alone(), { code: "agent.review_unreadable" });
  assert.equal(pages, 2);
});

test("APR-07: concurrent read-back coalesces and a late refresh cannot erase the next decision's claim", { timeout: 10_000 }, async t => {
  const f = fixture(); t.after(() => f.queue.close()); const r = request("r"); f.admit(r);
  f.hooks.beforeCreate = async () => { throw new Error("write unavailable"); };
  f.hooks.beforeRead = async () => { throw new Error("read unavailable"); };
  await assert.rejects(f.queue.respond(input(r)), { code: "agent.review_decision_pending" });
  const lateRead = gate(), reading = gate(); let reads = 0, ownerReads = 0;
  t.mock.method(f.store.storage, "read", async (id: string) => {
    reads++; return structuredClone(f.values.get(id));
  });
  f.queue.registerRefresh(async () => { if (++ownerReads === 2) { reading.release(); await lateRead.promise; } });
  const firstRefresh = f.queue.refresh(owner.project_id), secondRefresh = f.queue.refresh(owner.project_id);
  await reading.promise; await firstRefresh;
  assert.equal(reads, 1, "the unknown decision is read once across concurrent refreshes");
  const writing = gate(), allowWrite = gate();
  f.hooks.beforeCreate = async () => { writing.release(); await allowWrite.promise; };
  const next = f.queue.respond(input(r)); await writing.promise;
  lateRead.release(); await secondRefresh;
  assert.equal((await f.queue.decisions(r.review_id)).approve.available, false, "the new decision still owns its claim");
  allowWrite.release(); await next; assert.equal(f.answers(), 1);
});

test("APR-07: an original-owner read rejects a saved version that differs from the frozen proposal", async t => {
  const f = fixture(); t.after(() => f.queue.close()); const r = request("r"); f.admit(r); await f.queue.respond(input(r));
  await assert.rejects(f.store.read({ ...r.reference, version: "another-proposal" }), { code: "agent.review_version_changed" });
});

test("APR-08: original authority revoked during the CAS wait blocks approval but leaves rejection available", async t => {
  const f = fixture(); t.after(() => f.queue.close()); const r = request("revoked");
  let current = true;
  f.admit(r, async () => () => true, () => assert.ok(current, "original authority revoked"));
  const entered = gate(), resume = gate();
  f.hooks.beforeCreate = async () => { entered.release(); await resume.promise; };
  const deciding = f.queue.respond(input(r)); await entered.promise; current = false; resume.release();
  await assert.rejects(deciding, /original authority revoked/);
  assert.equal(f.values.size, 0); assert.equal(f.answers(), 0);
  const choices = await f.queue.decisions(r.review_id);
  assert.equal(choices.approve.available, false); assert.equal(choices.reject.available, true);
  f.hooks.beforeCreate = undefined;
  const rejected = await f.queue.respond({ ...input(r), decision: "reject" });
  assert.equal(rejected.status, "rejected"); assert.equal(f.answers(), 1);
  assert.equal((await f.store.read(r.reference))?.record.decision, "reject");
});

test("APR-07/12: one unreadable source stays blocked while other reviews remain readable, then recovers the original snapshot", async t => {
  const f = fixture(); t.after(() => f.queue.close()); const original = request("saved"), other = request("other");
  await f.store.save({ reference: original.reference, decision: "approve", actor_id: "person", decided_at: new Date().toISOString(), note: null,
    source: { kind: "person", actor_id: "person" } }, original, { beforeEffect() {}, assertCurrent() {} });
  f.queue.restoreUnreadableDecision({ ...original, document: { kind: "command", command: "unreadable preview", args: [], cwd: ".", timeout_ms: 1000, escalate: false } });
  f.admit(other); f.hooks.beforeRead = async () => { throw new Error("temporarily unavailable"); };
  await f.queue.refresh(owner.project_id);
  assert.equal((await f.queue.decisions(original.review_id)).approve.available, false);
  assert.equal((await f.queue.decisions(other.review_id)).approve.available, true);
  f.hooks.beforeRead = undefined; await f.queue.refresh(owner.project_id);
  assert.deepEqual(f.queue.get(original.review_id), original);
  assert.deepEqual(f.queue.receipt(original.review_id)?.source, { kind: "person", actor_id: "person" });
  assert.equal(f.answers(), 0);
});
