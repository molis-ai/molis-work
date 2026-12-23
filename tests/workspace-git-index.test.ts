import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import assert from "node:assert/strict";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import test, { after } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, readFile, rm, realpath, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { readStatusOrDiff, prepareGitIndex as prepareOf, inspectGitIndex } from "@molis-ai/molis-work-plugin-git";
import type { PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { gatedWriter, grantFolders, testReadContext, testVcs, type TestVcs } from "./fixtures/test-vcs.js";
import { AgentReviewQueue, createPrologueNodeAdapter, reviewProposalVersion } from "@molis-ai/molis-work-service-agent-host";
import type { AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { gitAuthority, gitIntent } from "./fixtures/plugin-operation-intents.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
const held = gitAuthority("git-index");
const exec = promisify(execFile);

// The index review moved from the Host into the Git plugin (batch 109-2): it reads and writes through the platform's executor, here a
// stand-in over real git whose folders are the test's grants as they are now, so revoking them is answered on the next call.
const opened: TestVcs[] = [];
after(() => { for (const vcs of opened) vcs.close(); });
type Context = ReturnType<typeof contextOf>;
function contextOf(grants: () => readonly ProjectWorkspaceRef[]) {
  const folders = grantFolders(grants), vcs = testVcs({ folders });
  opened.push(vcs);
  return { ...testReadContext(vcs, folders), vcs };
}
/** An index review executes with the writing client the approved review's execution gets (bound to its folder and card), unless a test gates it. */
async function prepareGitIndex(context: Context, intent: Parameters<typeof prepareOf>[1]) {
  const prepared = await prepareOf(context, intent);
  const writer = () => context.vcs.writer({ workspace_id: intent.workspace_id, document: { shape: "file-changes", action_text: { owner: "920e5488-c8d1-41dc-a336-5bcfd3581a69", key: "git.review.stage.action" }, files: prepared.files } });
  return { ...prepared, writer, execute: (with_: PluginVcsWriteClient = writer()) => prepared.execute(with_) };
}

for (const revokeAt of ["preflight", "publish"] as const) test(`APR-08: Git index ${revokeAt} revocation refuses the original write`, async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "review-index-tail-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => exec("git", args, { cwd: root });
  await git("init", "-q", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
  await writeFile(path.join(root, "note"), "original\n"); await git("add", "note"); await git("commit", "-qm", "base");
  await writeFile(path.join(root, "note"), "reviewed\n");
  const grants = [{ workspace_id: "w", canonical_path: root, realpath_verified: true }] as ProjectWorkspaceRef[], context = contextOf(() => grants);
  const diff = await readStatusOrDiff(context, { workspace_id: "w", path: ["note"], kind: "diff", side: "worktree" });
  assert.equal(diff.outcome, "diff"); if (diff.outcome !== "diff") throw new Error("diff unavailable");
  let current = true;
  const prepared = await prepareGitIndex(context, { workspace_id: "w", files: [{ path: ["note"], revision: diff.revision }], action: "stage" });
  const original = await readFile(path.join(root, ".git/index"));
  // The platform checks the original review again before every write of the execution; it is revoked before the first write
  // (preflight) or as the built index is about to replace the live one (publish).
  const gated = gatedWriter(prepared.writer(), () => assert.ok(current, "original approval revoked"));
  const writer: PluginVcsWriteClient = revokeAt === "publish" ? { ...gated, publishIndex: async input => { current = false; return gated.publishIndex(input); } } : gated;
  if (revokeAt === "preflight") current = false;
  await assert.rejects(prepared.execute(writer), /original approval revoked/);
  assert.deepEqual(await readFile(path.join(root, ".git/index")), original);
  assert.equal((await git("show", ":note")).stdout, "original\n");
  assert.equal(await readFile(path.join(root, "note"), "utf8"), "reviewed\n");
  await assert.rejects(readFile(path.join(root, ".git/index.lock")), { code: "ENOENT" });
});
test("Git index preparation writes nothing, stages exact bytes/modes and refuses changed facts or another writer's lock", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "git-index-"))), index = path.join(root, ".git/index");
  const git = (...args: string[]) => exec("git", args, { cwd: root });
  let grants = [{ workspace_id: "w", canonical_path: root, realpath_verified: true }] as ProjectWorkspaceRef[];
  const context = contextOf(() => grants);
  const prepare = async (name: string, action: "stage" | "unstage") => {
    const diff = await readStatusOrDiff(context, { workspace_id: "w", path: [name], kind: "diff", side: action === "stage" ? "worktree" : "index" });
    assert.equal(diff.outcome, "diff"); if (diff.outcome !== "diff") throw new Error(JSON.stringify(diff));
    return prepareGitIndex(context, { workspace_id: "w", files: [{ path: [name], revision: diff.revision }], action });
  };
  try {
    await git("init", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid"); await git("config", "core.filemode", "true");
    await writeFile(path.join(root, "note"), "base\n"); await git("add", "."); await git("commit", "-m", "base");
    const body = "\uFEFFfixed🙂\r\n"; await writeFile(path.join(root, "note"), body); await chmod(path.join(root, "note"), 0o755);
    const before = await readFile(index), staged = await prepare("note", "stage");
    assert.deepEqual(await readFile(index), before); assert.equal((await git("show", ":note")).stdout, "base\n");
    assert.equal(staged.files[0]!.after_text, body); assert.equal(staged.files[0]!.after_mode, "100755");
    await staged.execute(); assert.equal((await git("show", ":note")).stdout, body); assert.match((await git("ls-files", "--stage", "note")).stdout, /^100755/);
    const unstaged = await prepare("note", "unstage"); await unstaged.execute(); assert.equal((await git("show", ":note")).stdout, "base\n"); assert.equal(await readFile(path.join(root, "note"), "utf8"), body);
    const stale = await prepare("note", "stage"); await writeFile(path.join(root, "note"), "later\n");
    await assert.rejects(stale.execute(), { code: "git.changed", text_key: "git.error.index.changed-during-review" }); assert.equal((await git("show", ":note")).stdout, "base\n");
    const diffBeforeEdit = await readStatusOrDiff(context, { workspace_id: "w", path: ["note"], kind: "diff", side: "worktree" });
    assert.equal(diffBeforeEdit.outcome, "diff");
    await assert.rejects(prepareGitIndex(context, { workspace_id: "w", files: [{ path: ["note"], revision: "stale-revision" }], action: "stage" }), { code: "git.changed", text_key: "git.error.index.revision-changed" });
    await assert.rejects(prepareGitIndex(context, { workspace_id: "w", files: [{ path: ["gone"], revision: "gone" }], action: "stage" }),
      { code: "git.read_failed", text_key: "git.error.diff.selection-gone", details: { outcome: "missing" } });
    await git("config", "core.autocrlf", "true");
    if (diffBeforeEdit.outcome === "diff") {
      await assert.rejects(prepareGitIndex(context, { workspace_id: "w", files: [{ path: ["note"], revision: diffBeforeEdit.revision }], action: "stage" }), { code: "git.invalid", text_key: "git.error.index.eol" });
    }
    await git("config", "core.autocrlf", "false");
    const locked = await prepare("note", "stage"); await writeFile(index + ".lock", "other writer");
    await assert.rejects(locked.execute(), { code: "vcs.index_locked" }); assert.equal(await readFile(index + ".lock", "utf8"), "other writer"); await rm(index + ".lock");
    // A folder no longer the project's is refused by the platform's executor before anything runs (batch 109-2: a structured code).
    const revoked = await prepare("note", "stage"); grants = []; await assert.rejects(revoked.execute(), { code: "vcs.directory_denied" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Git unstage restores both names of a rename; unborn files can be removed from index without deleting disk files", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "git-unstage-")));
  const git = (...args: string[]) => exec("git", args, { cwd: root });
  const grants = [{ workspace_id: "w", canonical_path: root, realpath_verified: true }] as ProjectWorkspaceRef[], context = contextOf(() => grants);
  const unstage = async (name: string) => {
    const diff = await readStatusOrDiff(context, { workspace_id: "w", path: [name], kind: "diff", side: "index" });
    assert.equal(diff.outcome, "diff"); if (diff.outcome !== "diff") throw new Error("no diff");
    return prepareGitIndex(context, { workspace_id: "w", files: [{ path: [name], revision: diff.revision }], action: "unstage" });
  };
  try {
    await git("init", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
    await writeFile(path.join(root, "old"), "unchanged\n"); await git("add", ".");
    await (await unstage("old")).execute(); assert.equal((await git("ls-files")).stdout, ""); assert.equal(await readFile(path.join(root, "old"), "utf8"), "unchanged\n");
    await git("add", "."); await git("commit", "-m", "base"); await git("mv", "old", "new");
    const prepared = await unstage("new"); assert.deepEqual(prepared.files.map(file => [file.path, file.after_text]), [["new", null], ["old", "unchanged\n"]]);
    await prepared.execute(); assert.equal((await git("ls-files")).stdout, "old\n"); assert.equal(await readFile(path.join(root, "new"), "utf8"), "unchanged\n");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Git stages several files under one review, leaves out and names what cannot be reviewed, and writes all of them or none", async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "git-index-many-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = async (...args: string[]) => (await exec("git", args, { cwd: root })).stdout;
  const write = (name: string, body: string | Buffer) => writeFile(path.join(root, name), body);
  const context = contextOf(() => [{ workspace_id: "w", canonical_path: root, realpath_verified: true }] as ProjectWorkspaceRef[]);
  const prepare = (action: "stage" | "unstage", files?: { path: string[]; revision?: string }[]) => prepareGitIndex(context, { workspace_id: "w", action, ...(files ? { files } : {}) });
  const staged = async () => (await git("diff", "--cached", "--name-only", "--no-renames")).split("\n").filter(Boolean);
  await git("init", "-q", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
  await assert.rejects(prepare("stage"), { code: "git.invalid", text_key: "git.error.index.nothing-to-stage" });
  for (const name of ["one", "two", "old"]) await write(name, `base ${name}\n`);
  await write("large", "x".repeat(257 * 1024));
  await git("add", "."); await git("commit", "-qm", "base");
  await write("one", "changed one\n"); await write("two", "changed two\n"); await write("new", "new file\n");
  await write("picture", Buffer.from([1, 0, 2])); await write(".env", "TOKEN=secret\n"); await write("large", "small now\n"); await write("-dash", "dash\n");
  await write(".gitattributes", "filtered text eol=crlf\n"); await write("filtered", "filtered\n");

  const all = await prepare("stage");
  assert.deepEqual(all.files.map(file => [file.path, file.before_text, file.after_text]),
    [["one", "base one\n", "changed one\n"], ["two", "base two\n", "changed two\n"], [".gitattributes", null, "filtered text eol=crlf\n"], ["new", null, "new file\n"]]);
  assert.deepEqual(Object.fromEntries(all.left_out.map(({ why, paths }) => [why, paths])),
    { name: ["-dash"], protected: [".env"], converted: ["filtered"], "too-large": ["large"], "not-text": ["picture"] });
  assert.deepEqual(await staged(), [], "asking changes nothing");
  // One of the files moves while the person reads the card: none of them is staged.
  await write("two", "later\n");
  await assert.rejects(all.execute(), { code: "git.changed", text_key: "git.error.index.changed-during-review" });
  assert.deepEqual(await staged(), []);
  // What cannot be reviewed says why when it is asked for alone, or at the revision the person opened.
  await assert.rejects(prepare("stage", [{ path: ["picture"] }]), { code: "git.read_failed", text_key: "git.error.diff.binary" });
  await assert.rejects(prepare("stage", [{ path: ["one"] }, { path: ["picture"], revision: "seen" }]), { code: "git.read_failed", text_key: "git.error.diff.binary" });
  await assert.rejects(prepare("stage", [{ path: ["one"] }, { path: ["two"], revision: "older" }]), { code: "git.changed", text_key: "git.error.index.revision-changed" });

  await assert.rejects(prepare("stage", [{ path: [".env"] }]), { code: "git.read_failed", text_key: "common.error.forbidden" });
  // Named twice, a file is one entry, and the revision seen for it still holds whichever comes last.
  const twice = await prepare("stage", [{ path: ["one"] }, { path: ["one"] }]);
  assert.deepEqual(twice.paths, ["one"]);
  await assert.rejects(prepare("stage", [{ path: ["one"], revision: "older" }, { path: ["one"] }]), { code: "git.changed", text_key: "git.error.index.revision-changed" });

  await chmod(path.join(root, "new"), 0o755);
  const some = await prepare("stage", [{ path: ["new"] }, { path: ["one"] }]);
  assert.deepEqual([some.files.map(file => [file.path, file.after_mode]), some.left_out], [[["new", "100755"], ["one", "100644"]], []], "a file that will run says so on the card");
  await some.execute();
  assert.deepEqual(await staged(), ["new", "one"]);
  assert.match(await git("ls-files", "--stage", "new"), /^100755 /);
  await git("mv", "old", "renamed");
  const back = await prepare("unstage");
  assert.deepEqual(new Set(back.files.map(file => file.path)), new Set(["new", "one", "old", "renamed"]));
  await back.execute();
  assert.deepEqual(await staged(), []);
  assert.equal(await readFile(path.join(root, "renamed"), "utf8"), "base old\n", "unstaging leaves the working files alone");
});

// The real index recovery cases keep their original assertions beside the index owner tests.
for (const applied of [false, true]) test(`Git recovery ${applied ? 'retains uncertainty after an applied write without a receipt' : 'requires fresh facts and explicit evidence before confirming no write'} across restart`, () => inAssistantPage("en", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'git-recovery-')));
  const git = (...args: string[]) => promisify(execFile)('git', args, { cwd: root });
  let grants: ProjectWorkspaceRef[] = [{ workspace_id: 'workspace', display_name: 'workspace', canonical_path: root, realpath_verified: true }];
  const context = contextOf(() => grants);
  let queue!: AgentReviewQueue, adapter!: Awaited<ReturnType<typeof createPrologueNodeAdapter>>, calls = 0;
  const start = async () => {
    queue = new AgentReviewQueue({ permissions: testPermissionService() });
    adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: 'molis.git.recovery.test', appVersion: '1.0.0' }, storageRoot: path.join(root, 'sdk'), reviewQueue: queue,
      modelConfiguration: async () => { throw new Error('manual Git recovery does not request a model'); } });
  };
  const observe = async (request: AgentReviewRequest) => {
    assert.ok(request.operation);
    if (request.operation.kind !== 'git-index' || request.document.kind !== 'file-changes') throw new Error('expected an index review');
    return inspectGitIndex(context, request.operation.workspace_id!, request.document);
  };
  try {
    await git('init', '-b', 'main'); await git('config', 'user.name', 'Fixture'); await git('config', 'user.email', 'fixture@example.invalid');
    await writeFile(path.join(root, 'note'), 'base\n'); await git('add', 'note'); await git('commit', '-m', 'base');
    await writeFile(path.join(root, 'note'), '\uFEFFafter🙂\r\n');
    const diff = await readStatusOrDiff(context, { kind: 'diff', workspace_id: 'workspace', path: ['note'], side: 'worktree' });
    assert.equal(diff.outcome, 'diff'); if (diff.outcome !== 'diff') throw new Error('missing diff');
    const prepared = await prepareGitIndex(context, { workspace_id: 'workspace', files: [{ path: ['note'], revision: diff.revision }], action: 'stage' });
    const intent = gitIntent({ project_id: 'board', workspace_id: 'workspace', operation_id: 'unknown-operation', proposal_fingerprint: reviewProposalVersion({ root, revision: diff.revision, files: prepared.files }), files: prepared.files, directory: root });
    const another = (operation_id: string) => ({ ...intent, operation: { ...intent.operation, operation_id } });
    await start();
    const request = await adapter.pluginOperations!.prepare(intent, { authority: held, check: prepared.check, execute: async () => {
      calls++; if (applied) await prepared.execute();
      throw Object.assign(new Error('lost original dispatch receipt'), { code: 'EFFECT_RECONCILE_REQUIRED' });
    } });
    const id = request.review_id;
    await queue.respond({ review_id: id, version: request.reference.version, decision: 'approve', actor_id: 'tester' });
    await adapter.close(); await start(); await queue.refresh('board');
    const initial = await queue.inspectRecovery(id, observe);
    assert.equal(initial.observation?.matches_before, !applied);
    assert.equal(initial.observation?.matches_after, applied);
    assert.equal(initial.can_confirm_not_happened, !applied);
    assert.deepEqual(initial.message, { owner: "workbench", key: applied ? "workbench.agent-review.recovery-matches-after" : "workbench.agent-review.recovery-matches-before" });
    const original = "fatal: " + "原始错误 ".repeat(400) + "<tail>";
    const failedRead = await queue.inspectRecovery(id, async () => { throw new Error(original); });
    assert.deepEqual(failedRead.message, { owner: "workbench", key: "workbench.agent-review.recovery-unreadable" });
    const named = await queue.inspectRecovery(id, async () => {
      throw new ActionError("agent.directory_busy", "Folder in use", { kind: "conflict", text_key: "workbench.prologue.error.folder-busy", text_args: { title: original } });
    });
    assert.deepEqual(named.message, { owner: "workbench", key: "workbench.prologue.error.folder-busy", args: [{ name: "title", kind: "text", text: original }] });
    assert.equal(named.can_confirm_not_happened, false);
    const plugin = await queue.inspectRecovery(id, async () => {
      throw new ActionError("git.changed", "Review changed", { kind: "conflict", text_key: "git.error.index.reconcile-changed" });
    });
    assert.deepEqual(plugin.message, { owner: request.plugin_id, key: "git.error.index.reconcile-changed" });
    assert.equal(plugin.can_confirm_not_happened, false);
    assert.equal(failedRead.can_confirm_not_happened, false);
    const otherFailure = await queue.inspectRecovery(id, async () => { throw null; });
    // The platform's words for any plugin operation whose current state cannot be read (batch 109-2: the adapter knows no kind by name).
    assert.deepEqual(otherFailure.message, { owner: "workbench", key: "workbench.agent-review.recovery-unreadable" });
    const control = { beforeEffect() {}, assertCurrent() {} };
    const refresh = await queue.recover({ review_id: id, action: 'refresh', actor_id: 'tester' }, observe, control);
    assert.ok(refresh.receipt.effect_uncertain); assert.equal(refresh.receipt.effect_settled, false); assert.equal(calls, 1);
    const input = { review_id: id, action: 'not-happened' as const, actor_id: 'tester', revision: initial.observation!.revision, reason: 'The fixture interrupted the execution before the index writer was called.' };
    if (applied) {
      await assert.rejects(queue.recover(input, observe, control), { code: "agent.recovery_refused", text_key: "workbench.prologue.error.evidence-changed" });
      await assert.rejects(adapter.pluginOperations!.prepare(another('next-operation'), { authority: held, check: prepared.check, execute: () => prepared.execute() }), { code: "actions.conflict", text_key: "workbench.prologue.error.operation-busy" });
      assert.equal((await git('show', ':note')).stdout, '\uFEFFafter🙂\r\n');
      assert.ok(queue.receipt(id)?.effect_uncertain); assert.equal(queue.receipt(id)?.reconciliation, undefined);
    } else {
      await assert.rejects(queue.recover({ ...input, revision: 'outdated' }, observe, control), { code: "agent.recovery_refused", text_key: "workbench.prologue.error.evidence-changed" });
      await writeFile(path.join(root, '.git/index.lock'), 'other writer');
      assert.equal((await queue.inspectRecovery(id, observe)).can_confirm_not_happened, false);
      await assert.rejects(queue.recover(input, observe, control), { code: "agent.recovery_refused", text_key: "workbench.prologue.error.evidence-changed" });
      assert.equal(await readFile(path.join(root, '.git/index.lock'), 'utf8'), 'other writer'); await rm(path.join(root, '.git/index.lock'));
      const originalGrants = grants; grants = [];
      assert.equal((await queue.inspectRecovery(id, observe)).observation, null);
      await assert.rejects(queue.recover(input, observe, control), { code: "agent.recovery_refused", text_key: "workbench.prologue.error.evidence-changed" }); grants = originalGrants;
      let observations = 0;
      await assert.rejects(queue.recover(input, async request => {
        if (++observations === 2) { await writeFile(path.join(root, 'other'), 'concurrent'); await git('add', 'other'); }
        return observe(request);
      }, control), { code: "agent.recovery_refused", text_key: "workbench.prologue.error.evidence-unsaved" }); // the platform's words for any plugin operation (batch 109-2)
      assert.ok(queue.receipt(id)?.effect_uncertain);
      await adapter.close(); await start(); await queue.refresh('board');
      assert.ok(queue.receipt(id)?.effect_uncertain); assert.equal(queue.receipt(id)?.reconciliation, undefined, 'saving provenance alone must not resolve the SDK effect');
      const current = await queue.inspectRecovery(id, observe), before = await readFile(path.join(root, '.git/index'));
      // SUP-04: closing as not-happened succeeds in one step without a reason (observation revision still enforced per C-08) and supports undo.
      const resolvedNoReason = await queue.recover({ review_id: id, action: 'not-happened', actor_id: 'tester', revision: current.observation!.revision }, observe, control);
      assert.equal(resolvedNoReason.receipt.effect_uncertain, undefined); assert.equal(resolvedNoReason.receipt.effect_settled, false);
      assert.equal(resolvedNoReason.receipt.reconciliation?.reason, ''); assert.deepEqual(resolvedNoReason.receipt.effect_error?.text, { owner: "workbench", key: "workbench.agent-review.not-happened" });
      assert.deepEqual(await readFile(path.join(root, '.git/index')), before);
      await assert.rejects(queue.recover(input, observe, control), { code: "agent.recovery_refused", text_key: "workbench.agent-review.recovery-settled" });
      const undone = await queue.recover({ review_id: id, action: 'undo', actor_id: 'tester' }, observe, control);
      assert.ok(undone.receipt.effect_uncertain, 'undo returns the review to uncertain state');
      assert.equal(undone.receipt.reconciliation, undefined);
      assert.equal(undone.can_confirm_not_happened, true);
      await assert.rejects(adapter.pluginOperations!.prepare(another('blocked-while-undone'), { authority: held, check: prepared.check, execute: () => prepared.execute() }), { code: "actions.conflict", text_key: "workbench.prologue.error.operation-busy" });
      await adapter.close(); await start(); await queue.refresh('board');
      assert.ok(queue.receipt(id)?.effect_uncertain, 'undone state survives restart');
      assert.equal(queue.receipt(id)?.reconciliation, undefined);
      const afterUndo = await queue.inspectRecovery(id, observe);
      const resolved = await queue.recover({ ...input, revision: afterUndo.observation!.revision }, observe, control);
      assert.equal(resolved.receipt.effect_uncertain, undefined); assert.equal(resolved.receipt.effect_settled, false);
      assert.equal(resolved.receipt.reconciliation?.reason, input.reason); assert.deepEqual(resolved.receipt.effect_error?.text, { owner: "workbench", key: "workbench.agent-review.not-happened" });
      assert.deepEqual(await readFile(path.join(root, '.git/index')), before);
      await assert.rejects(queue.recover(input, observe, control), { code: "agent.recovery_refused", text_key: "workbench.agent-review.recovery-settled" });
      await assert.rejects(queue.respond({ review_id: id, version: request.reference.version, decision: 'approve', actor_id: 'tester' }), { code: "agent.review_already_decided" });
      await adapter.close(); await start(); await queue.refresh('board');
      assert.deepEqual(queue.receipt(id), resolved.receipt, 'SDK outcome and Host provenance survive restart');
      assert.equal((await adapter.pluginOperations!.prepare(intent, { authority: held, check: prepared.check, execute: () => prepared.execute() })).review_id, id);
      const next = await adapter.pluginOperations!.prepare(another('new-operation'), { authority: held, check: async () => {}, execute: async () => { calls++; } });
      await queue.respond({ review_id: next.review_id, version: next.reference.version, decision: 'reject', actor_id: 'tester' });
      assert.equal(calls, 1); assert.equal((await git('show', ':note')).stdout, 'base\n');
    }
  } finally { await adapter!?.close(); await rm(root, { recursive: true, force: true }); }
}));
