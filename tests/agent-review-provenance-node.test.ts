import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentReviewQueue, createPrologueNodeAdapter, reviewProposalVersion } from "@molis-ai/molis-work-service-agent-host";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { createHomeSnapshot, restoreHomeSnapshot, type HomeSnapshotManifest } from "@molis-ai/molis-work-app-local-host/testing";
import { gatedWriter, testWorktreePort } from "./fixtures/test-vcs.js";
import { gitAuthority, gitIntent } from "./fixtures/plugin-operation-intents.js";
import { installGitWordsZh } from "./fixtures/git-words.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { commandRounds } from "./fixtures/command-round.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";

// Git words its refusals and uncertain outcomes by key (batch 109-2); these assertions read them as a Chinese reader does.
installGitWordsZh();
const noModel = async () => null;

// The runtime keeps every record as one row of its own SQLite library (`<storage>/records.sqlite`): a record is (kind, id, envelope).
function recordRows(storageRoot: string, kindPrefix: string): Array<{ kind: string; id: string; envelope: Buffer }> {
  const db = new DatabaseSync(join(storageRoot, "records.sqlite"), { readOnly: true });
  try {
    return (db.prepare("SELECT kind, id, envelope FROM records WHERE substr(kind, 1, ?) = ? ORDER BY kind, id").all(kindPrefix.length, kindPrefix) as Array<{ kind: string; id: string; envelope: Uint8Array }>)
      .map(row => ({ kind: row.kind, id: row.id, envelope: Buffer.from(row.envelope) }));
  } finally { db.close(); }
}

test("APR-07/12: Home backup and restore retain the exact encrypted decision source with the original SDK key", async t => {
  const area = await mkdtemp(join(tmpdir(), "review-source-backup-")), home = join(area, "home"), storageRoot = join(home, "agent-runtime"), snapshot = join(area, "snapshot");
  await mkdir(home);
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null }); await host.close();
  const app = { appId: "molis.review.backup", appVersion: "1.0.0" };
  let queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["project"] }) }), adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, modelConfiguration: noModel, app, storageRoot, reviewQueue: queue });
  t.after(async () => { await adapter.close(); queue.close(); await rm(area, { recursive: true, force: true }); });
  const review = await adapter.pluginOperations!.prepare(gitIntent({ project_id: "project", workspace_id: "workspace", operation_id: "backup-decision",
    proposal_fingerprint: reviewProposalVersion({ target: "note", content: "reviewed" }) }), { authority: gitAuthority("git-index", "original", () => true, "plugin"), check: async () => {}, execute: async () => { assert.fail("rejected operation must never execute"); } });
  await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "reject", actor_id: "original-person", note: "Keep the original" });
  await adapter.close(); queue.close();
  const originalKey = await readFile(join(storageRoot, "storage.key"));
  assert.equal((await createHomeSnapshot({ homeDirectory: home, destination: snapshot })).status, "created");
  const manifest = JSON.parse(await readFile(join(snapshot, "manifest.json"), "utf8")) as HomeSnapshotManifest;
  assert.ok(manifest.entries.some(entry => entry.path === "agent-runtime/records.sqlite"), "the snapshot carries the runtime's record library");
  const [decision, otherDecision] = recordRows(storageRoot, "molis-review-decision-");
  assert.ok(decision, "the normal SDK record inventory includes the new source kind"); assert.equal(otherDecision, undefined);
  assert.deepEqual(recordRows(join(snapshot, "data", "agent-runtime"), "molis-review-decision-"), [decision], "the snapshot holds the same encrypted decision");
  assert.equal(manifest.entries.some(entry => entry.path === "agent-runtime/storage.key"), false, "the snapshot keeps ciphertext only, never a copy of the key");
  const live = new DatabaseSync(join(storageRoot, "records.sqlite"));
  try { live.prepare("DELETE FROM records WHERE kind = ? AND id = ?").run(decision.kind, decision.id); } finally { live.close(); }
  assert.deepEqual(recordRows(storageRoot, "molis-review-decision-"), []);
  assert.equal((await restoreHomeSnapshot({ homeDirectory: home, source: snapshot })).status, "restored");
  assert.deepEqual(await readFile(join(storageRoot, "storage.key")), originalKey);
  queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["project"] }) }); adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, modelConfiguration: noModel, app, storageRoot, reviewQueue: queue });
  await queue.refresh("project");
  const receipt = queue.receipt(review.review_id)!;
  assert.equal(receipt.status, "rejected"); assert.equal(receipt.note, "Keep the original"); assert.deepEqual(receipt.source, { kind: "person", actor_id: "original-person" });
  assert.deepEqual(queue.get(review.review_id)?.reference, review.reference); assert.equal((await queue.decisions(review.review_id)).approve.available, false);
  await assert.rejects(queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "another-person" }), { code: "agent.review_already_decided" });
});

test("APR-08/12: a created worktree whose original authority ends before provenance registration stays uncertain across restart", async t => {
  const root = await mkdtemp(join(tmpdir(), "review-partial-worktree-")), repo = join(root, "repo"); await mkdir(repo);
  const run = promisify(execFile), git = (args: string[]) => run("git", args, { cwd: repo });
  await git(["init", "-q"]); await git(["config", "user.name", "Test"]); await git(["config", "user.email", "test@example.invalid"]);
  await writeFile(join(repo, "note"), "original"); await git(["add", "note"]); await git(["commit", "-qm", "original"]);
  // The worktree is Git's, made in its derived directory through the platform's executor (batch 109-2); here a stand-in over real git.
  const worktrees = testWorktreePort(repo), proposed = await worktrees.preview("reviewed"), directory = worktrees.vcs.derivedPath("out", "reviewed");
  const app = { appId: "molis.review.partial-worktree", appVersion: "1.0.0" };
  let queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["project"] }) }), adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, modelConfiguration: noModel, app, storageRoot: join(root, "sdk"), reviewQueue: queue });
  t.after(async () => { await adapter.close(); queue.close(); worktrees.vcs.close(); await rm(root, { recursive: true, force: true }); });
  let executions = 0;
  let refusal: unknown;
  const review = await adapter.pluginOperations!.prepare(gitIntent({ project_id: "project", workspace_id: "workspace", operation_id: "partial-worktree", kind: "git-worktree",
    proposal_fingerprint: reviewProposalVersion({ repo, proposed }), summary: directory }), { authority: gitAuthority("git-worktree", "original", () => !existsSync(join(directory, ".git")), "plugin"), check: async () => {},
    execute: async assertCurrent => {
      executions++;
      try { await worktrees.create("reviewed", proposed.base_commit, gatedWriter(worktrees.vcs.writer({ workspace_id: "out" }), assertCurrent)); }
      catch (error) { refusal = error; throw error; }
    } });
  const receipt = await queue.respond({ review_id: review.review_id, version: review.reference.version, actor_id: "person", decision: "approve" });
  assert.ok(receipt.effect_uncertain); assert.equal(receipt.effect_settled, false); assert.equal(receipt.effect_error, null);
  assert.ok(refusal instanceof Error);
  assert.partialDeepStrictEqual({ ...refusal }, { code: "EFFECT_RECONCILE_REQUIRED", recovery: "check_result",
    text_key: "git.error.uncertain-worktree", text_args: { directory: "reviewed", branch: proposed.branch } });
  // The receipt keeps the refusal's dictionary words (Git's own key and arguments, read where it arrived), never its developer diagnostic.
  const { text_key, text_args } = refusal as ActionError;
  const words = tryUiText(text_key!, text_args);
  assert.ok(words); assert.deepEqual(receipt.effect_uncertain?.text, { literal: words }, "a plugin's key travels as the words it read where it arrived");
  // The authority ended before the plugin could read the worktree's real path (every run after it is refused), so the record names the
  // worktree by its id in the installation's derived area, with its branch (batch 109-2: the plugin does not compute absolute paths).
  assert.ok(words.includes("reviewed")); assert.ok(words.includes(proposed.branch));
  assert.equal(await readFile(join(directory, "note"), "utf8"), "original");
  assert.equal((await git(["rev-parse", proposed.branch])).stdout.trim(), proposed.base_commit);
  const inspected = await worktrees.inspect(); assert.deepEqual(inspected.owned, []); assert.equal(inspected.unavailable.length, 1);
  await adapter.close(); queue.close(); queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["project"] }) });
  adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, modelConfiguration: noModel, app, storageRoot: join(root, "sdk"), reviewQueue: queue });
  await queue.refresh("project");
  assert.ok(queue.receipt(review.review_id)?.effect_uncertain); assert.equal(queue.receipt(review.review_id)?.effect_error, null);
  // After a restart the platform's generic words for an uncertain plugin operation (batch 109-2: the adapter knows no kind by name).
  // The failure's details could not be saved once the authority ended, so nothing of Git's is left to read.
  assert.deepEqual(queue.receipt(review.review_id)!.effect_uncertain?.text, { owner: "workbench", key: "workbench.assistant-card-view.status-unknown" });
  assert.equal((await queue.decisions(review.review_id)).approve.available, false); assert.equal(executions, 1);
  assert.equal(await readFile(join(directory, "note"), "utf8"), "original");
});

test("APR-08: the real SDK Git dispatch carries original authority through the owner's asynchronous preparation", async t => {
  const root = await mkdtemp(join(tmpdir(), "review-git-authority-")), target = join(root, "note"); await writeFile(target, "original");
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["project"] }) }), adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, modelConfiguration: noModel, app: { appId: "molis.review.git-tail", appVersion: "1.0.0" }, storageRoot: join(root, "sdk"), reviewQueue: queue });
  t.after(async () => { await adapter.close(); queue.close(); await rm(root, { recursive: true, force: true }); });
  let current = true, writes = 0;
  const request = await adapter.pluginOperations!.prepare(gitIntent({ project_id: "project", workspace_id: "workspace", operation_id: "original-operation",
    proposal_fingerprint: reviewProposalVersion({ root, text: "reviewed" }) }), { authority: gitAuthority("git-index", "original-install", () => current, "plugin"), check: async () => {},
    execute: async assertCurrent => { await Promise.resolve(); current = false; assertCurrent(); writes++; await writeFile(target, "reviewed"); } });
  const receipt = await queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "person" });
  assert.equal(writes, 0); assert.equal(await readFile(target, "utf8"), "original");
  assert.deepEqual(receipt.source, { kind: "person", actor_id: "person" }); assert.ok(receipt.effect_error); assert.equal(receipt.effect_settled, false);
});

for (const refuseProjection of [false, true]) test(`APR-07/12: real Node Git decision survives restart ${refuseProjection ? "before its recovery projection" : "after dispatch"} without replay`, async t => {
  const root = await mkdtemp(join(tmpdir(), "review-source-node-")), target = join(root, "note");
  await writeFile(target, "before");
  const app = { appId: "molis.review.source-node", appVersion: "1.0.0" }, queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["project"] }) });
  let adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, modelConfiguration: noModel, app, storageRoot: join(root, "sdk"), reviewQueue: queue });
  const history = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["project"] }) });
  t.after(async () => { await adapter.close(); queue.close(); history.close(); await rm(root, { recursive: true, force: true }); });
  let executions = 0, refused = false;
  const request = await adapter.pluginOperations!.prepare(gitIntent({ project_id: "project", workspace_id: "workspace", operation_id: "original-operation",
    proposal_fingerprint: reviewProposalVersion({ root, path: "note", before: "before", after: "after" }) }), { authority: gitAuthority("git-index", "original-install", () => true, "plugin"), check: async () => {}, execute: async () => { executions++; await writeFile(target, "after"); } });
  const deciding = queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "person" }, {
    async beforeEffect() { if (refuseProjection && queue.receipt(request.review_id)?.source) { refused = true; throw new Error("entry revoked before projection"); } },
    assertCurrent() { if (refused) throw new Error("entry revoked"); },
  });
  if (refuseProjection) await assert.rejects(deciding, /entry revoked/); else assert.equal((await deciding).effect_settled, true);
  assert.equal(executions, refuseProjection ? 0 : 1);
  assert.equal(await readFile(target, "utf8"), refuseProjection ? "before" : "after");
  await adapter.close(); queue.close();
  adapter = await createPrologueNodeAdapter({ permissions: history.permissions, boardPermission: sameProjectBoards, modelConfiguration: noModel, app, storageRoot: join(root, "sdk"), reviewQueue: history });
  await history.refresh("project");
  const receipt = history.receipt(request.review_id);
  assert.equal(receipt?.status, "approved"); assert.deepEqual(receipt?.source, { kind: "person", actor_id: "person" });
  assert.deepEqual(history.get(request.review_id)?.reference, request.reference);
  assert.equal(receipt?.effect_settled, !refuseProjection); if (refuseProjection) assert.ok(receipt?.effect_error);
  assert.equal((await history.decisions(request.review_id)).approve.available, false);
  await assert.rejects(history.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "another-person" }), { code: "agent.review_already_decided" });
  assert.equal(executions, refuseProjection ? 0 : 1);
});

test("APR-08/13: Git recovery revocation at the evidence commit leaves the original receipt uncertain", async t => {
  const root = await mkdtemp(join(tmpdir(), "review-git-evidence-"));
  const app = { appId: "molis.review.git-evidence", appVersion: "1.0.0" };
  const storageRoot = join(root, "sdk");
  let queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["project"] }) }), adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, modelConfiguration: noModel, app, storageRoot, reviewQueue: queue });
  t.after(async () => { await adapter.close(); queue.close(); await rm(root, { recursive: true, force: true }); });
  let executions = 0;
  const request = await adapter.pluginOperations!.prepare(gitIntent({ project_id: "project", workspace_id: "workspace", operation_id: "manual-recovery-operation",
    proposal_fingerprint: reviewProposalVersion({ target: "note", change: "reviewed" }) }), { authority: gitAuthority("git-index", "original", () => true, "plugin"), check: async () => {}, execute: async () => {
    executions++;
    throw Object.assign(new Error("no final receipt"), { code: "EFFECT_RECONCILE_REQUIRED" });
  } });
  const approved = await queue.respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: "person" });
  assert.ok(approved.effect_uncertain);
  const [evidence, otherEvidence] = recordRows(storageRoot, "molis-plugin-operation-");
  assert.ok(evidence); assert.equal(otherEvidence, undefined);
  const evidenceRecord = () => recordRows(storageRoot, evidence.kind).find(row => row.id === evidence.id)!.envelope, initialRecord = evidence.envelope;

  const observe = async () => ({ revision: "original-index", observed_at: new Date().toISOString(), files: [], matches_before: true, matches_after: false });
  const input = { review_id: request.review_id, action: "not-happened" as const, actor_id: "person", revision: "original-index", reason: "Checked the original index." };
  const controller = new AbortController();
  await assert.rejects(queue.recover(input, observe, {
    async beforeEffect() { await Promise.resolve(); controller.abort(new Error("the recovery request ended before commit")); },
    assertCurrent: () => controller.signal.throwIfAborted(),
  }), /ended before commit/);
  assert.ok(evidenceRecord().equals(initialRecord), "the original durable recovery record was not replaced");
  assert.ok(queue.receipt(request.review_id)?.effect_uncertain);
  assert.equal(queue.receipt(request.review_id)?.reconciliation, undefined);

  await adapter.close(); queue.close();
  queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["project"] }) }); adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, modelConfiguration: noModel, app, storageRoot, reviewQueue: queue });
  await queue.refresh("project");
  assert.ok(queue.receipt(request.review_id)?.effect_uncertain);
  assert.equal(queue.receipt(request.review_id)?.reconciliation, undefined);
  const recovered = await queue.recover(input, observe, { beforeEffect() {}, assertCurrent() {} });
  assert.ok(!evidenceRecord().equals(initialRecord), "a current caller saves the original evidence");
  assert.equal(recovered.receipt.reconciliation?.reason, input.reason);
  assert.equal(recovered.receipt.effect_uncertain, undefined);
  assert.equal(executions, 1);
});

// 105-1a #resume-approvals: a command round's reviews after the Host really stops and opens the same SDK storage again,
// in the personal space and in a project alike. Only the decision store and the original execution record are read back.
for (const project_id of [PERSONAL_SPACE_PROJECT_ID, "project-restart"]) {
  test(`105-1a ${project_id}: an unanswered command is shown as not approved after a restart and never runs`, { timeout: 60_000 }, async t => {
    const f = await commandRounds(t, { project_id });
    await writeFile(join(f.directory, "mark.mjs"), "import { writeFileSync } from 'node:fs'; writeFileSync('marked.txt', 'ran');\n");
    const { review } = await f.next(await f.start("Mark", [{ executable: "node", argv: ["mark.mjs"] }]));
    assert.ok(review, "the cautious project asks first");
    await f.restart();
    const receipt = f.queue.receipt(review.review_id);
    assert.equal(receipt?.status, "cancelled"); assert.equal(receipt?.source, undefined, "no decision was ever saved, none is invented");
    assert.equal((await f.queue.decisions(review.review_id)).approve.available, false);
    await assert.rejects(f.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" }), { code: "agent.review_already_decided" });
    assert.equal(existsSync(join(f.directory, "marked.txt")), false, "the old proposal is kept for review, never executed");
  });

  test(`105-1a ${project_id}: an approved command that never dispatched is shown as not run after a restart, and its approval is not revived`, { timeout: 60_000 }, async t => {
    const f = await commandRounds(t, { project_id });
    await writeFile(join(f.directory, "mark.mjs"), "import { writeFileSync } from 'node:fs'; writeFileSync('marked.txt', 'ran');\n");
    let approved = false;
    // The Host's recheck at the real dispatch refuses once the approval is in: the SDK has the answer, the command never leaves.
    const ref = await f.start("Mark", [{ executable: "node", argv: ["mark.mjs"] }], { beforeDispatch: () => { if (approved) throw new Error("the Host is stopping"); } });
    const { review } = await f.next(ref);
    assert.ok(review);
    approved = true;
    await f.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person", lifespan: "once" });
    await f.next(ref);
    await f.restart();
    const receipt = f.queue.receipt(review.review_id)!;
    assert.equal(receipt.status, "approved"); assert.deepEqual(receipt.source, { kind: "person", actor_id: "person" });
    assert.equal(receipt.effect_settled, false); assert.ok(receipt.effect_error, "settled as not run, from the original dispatch record");
    assert.equal(receipt.effect_uncertain, undefined);
    assert.equal((await f.queue.decisions(review.review_id)).approve.available, false, "the one-time approval does not come back");
    assert.equal(existsSync(join(f.directory, "marked.txt")), false);
  });

  test(`105-1a ${project_id}: a command that ran keeps its original receipt after a restart and is never run again`, { timeout: 60_000 }, async t => {
    const f = await commandRounds(t, { project_id });
    await writeFile(join(f.directory, "count.mjs"), "import { appendFileSync } from 'node:fs'; appendFileSync('count.txt', 'x');\n");
    const ref = await f.start("Count", [{ executable: "node", argv: ["count.mjs"] }]);
    const { review } = await f.next(ref);
    assert.ok(review);
    await f.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" });
    const { view } = await f.next(ref);
    assert.equal(view?.phase, "completed");
    // A round can complete and its approval settle even when the program exited unsuccessfully.
    // Establish the original command receipt and its effect before testing recovery.
    assert.equal(view.command_outputs?.length, 1);
    const session = { runtime_id: "prologue", session_id: ref.session_id };
    const output = await f.adapter.readCommandOutput(session, view.command_outputs[0]!);
    assert.equal(output.exit_code, 0, `count.mjs exited ${output.exit_code}: ${output.stderr}`);
    const count = () => readFile(join(f.directory, "count.txt"), "utf8");
    assert.equal(await count(), "x", "ran exactly once before restart");
    await f.restart();
    const receipt = f.queue.receipt(review.review_id)!;
    assert.equal(receipt.status, "approved"); assert.equal(receipt.effect_settled, true); assert.equal(receipt.effect_error, null);
    await f.queue.refresh(f.owner.project_id);
    assert.deepEqual(await f.adapter.readCommandOutput(session, output.ref), output);
    assert.equal(await count(), "x", "not replayed on restart or refresh");
  });
}
