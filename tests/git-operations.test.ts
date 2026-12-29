import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, readFile, rm, realpath, mkdir, rename, symlink, lstat, readdir } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { constants, promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { GIT_PLUGIN_ID, prepareGitIndex, readGitSummary as summaryOf, prepareGitOperation as prepareOf, readConflictFile as conflictOf, readStatusOrDiff } from "@molis-ai/molis-work-plugin-git";
import type { PluginVcsWriteClient } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { gatedWriter, workspaceContext } from "./fixtures/test-vcs.js";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PluginReviewField } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { installTextForTest, say, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

// Git words its cards and records as keys of its own language files; the assertions read them as a Chinese viewer would.
const gitZh = new URL("../plugins/native/git/locales/zh.json", import.meta.url);
installTextForTest({ locale: "zh", packs: [shippedPack(gitZh)] });
const said = (ref: OwnedTextRef) => say.text(ref);
const uncertain = (key: string) => (error: unknown) => error instanceof Error && "code" in error && error.code === "EFFECT_RECONCILE_REQUIRED"
  && "text_key" in error && error.text_key === key && "recovery" in error && error.recovery === "check_result";
const labelOf = (field: PluginReviewField) => said(field.label_text);
const valueOf = (field: PluginReviewField) => field.value_text ? said(field.value_text) : field.value!;
// The repository operations moved from the Host into the Git plugin (batch 109-2); they run here over a stand-in executor, and an
// operation executes with the writing client a review's execution gets (the same stand-in unless a test gates it).
type Workspace = { workspace_id: string; canonical_path: string };
const readGitSummary = (workspace: Workspace) => summaryOf(workspaceContext(workspace), workspace.workspace_id);
const readConflictFile = (workspace: Workspace, file: string) => conflictOf(workspaceContext(workspace), workspace.workspace_id, file);
async function prepareGitOperation(workspace: Workspace, revision: string, operation: Parameters<typeof prepareOf>[3]) {
  const context = workspaceContext(workspace), prepared = await prepareOf(context, workspace.workspace_id, revision, operation);
  // The writing client the approved review's execution gets: bound to the folder and to the card the person approved (S-git-plugin-command-scope).
  const writer = () => context.vcs.writer({ workspace_id: workspace.workspace_id, document: prepared.document ?? { shape: "operation", action_text: prepared.action_text, fields: prepared.fields } });
  return { ...prepared, writer, execute: (with_: PluginVcsWriteClient = writer()) => prepared.execute(with_) };
}
import type { ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { shippedPack } from "./fixtures/shipped-language-file.js";
const exec = promisify(execFile);

test("APR-08: a Git branch checks the original approval after asynchronous repository preflight", async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "review-git-tail-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => exec("git", args, { cwd: root });
  await git("init", "-q", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
  await writeFile(path.join(root, "note"), "original\n"); await git("add", "note"); await git("commit", "-qm", "base");
  const workspace = { workspace_id: "w", canonical_path: root, realpath_verified: true } as ProjectWorkspaceRef;
  const summary = await readGitSummary(workspace);
  const prepared = await prepareGitOperation(workspace, summary.revision, { action: "branch-create", name: "reviewed", checkout: true });
  let current = true;
  const executing = prepared.execute(gatedWriter(prepared.writer(), () => assert.ok(current, "original approval revoked")));
  current = false;
  // The outcome is uncertain to the person (the folder may have changed); the refusal that stopped the run is kept as the cause.
  await assert.rejects(executing, (error: Error & { code?: string; text_key?: string; recovery?: string }) => {
    assert.deepEqual([error.code, error.text_key, error.recovery], ["EFFECT_RECONCILE_REQUIRED", "git.error.uncertain-branch-create", "check_result"]);
    assert.match((error.cause as Error).message, /original approval revoked/);
    return true;
  });
  assert.equal((await git("branch", "--list", "reviewed")).stdout, ""); assert.equal((await git("branch", "--show-current")).stdout.trim(), "main");
  assert.equal(await readFile(path.join(root, "note"), "utf8"), "original\n");
});

test("the branch others are merged into is the one the remote names, else a local main or master, else nobody says", async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "git-main-branch-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => exec("git", args, { cwd: root });
  await git("init", "-q", "-b", "trunk"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
  await writeFile(path.join(root, "note"), "one\n"); await git("add", "note"); await git("commit", "-qm", "base");
  const workspace = { workspace_id: "w", canonical_path: root, realpath_verified: true } as ProjectWorkspaceRef;
  assert.equal((await readGitSummary(workspace)).main_branch, null);
  await git("branch", "master");
  assert.equal((await readGitSummary(workspace)).main_branch, "master");
  await git("update-ref", "refs/remotes/origin/trunk", "HEAD"); await git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  assert.equal((await readGitSummary(workspace)).main_branch, "trunk");
});

test("decision 91: a commit message goes to Git as written, however long; only its edges are trimmed", async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "git-message-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => exec("git", args, { cwd: root, maxBuffer: 16 * 1024 * 1024 });
  await git("init", "-q", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
  await writeFile(path.join(root, "note"), "one\n"); await git("add", "note"); await git("commit", "-qm", "base");
  await writeFile(path.join(root, "note"), "two\n"); await git("add", "note");
  const workspace = { workspace_id: "w", canonical_path: root, realpath_verified: true } as ProjectWorkspaceRef;
  const message = "标题 🟢 a*b_c\r\n\r\n\r\n# 不是注释  \r\n" + "长🟢".repeat(4000);
  const commit = await prepareGitOperation(workspace, (await readGitSummary(workspace)).revision, { action: "commit", message: "\n  " + message + "  \n" });
  assert.equal(valueOf(commit.fields.find(field => labelOf(field) === "提交说明")!), message, "the review shows the message as written");
  await commit.execute();
  // `--cleanup=verbatim`: Git keeps the message byte for byte (line endings, blank lines, a line starting with "#").
  const raw = (await git("cat-file", "commit", "HEAD")).stdout;
  assert.ok(raw.endsWith("\n\n" + message), "the commit holds exactly the message as written");
});

test("commit, branch and push run only as reviewed, against the repository as it was when prepared", { timeout: 60_000 }, async () => {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "git-operations-"))), root = path.join(home, "repo"), bare = path.join(home, "remote.git");
  await mkdir(root);
  const git = (...args: string[]) => exec("git", args, { cwd: root });
  await exec("git", ["init", "-q", "--bare", bare]);
  await git("init", "-q", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
  await writeFile(path.join(root, "a.txt"), "one\n"); await git("add", "."); await git("commit", "-qm", "base");
  await git("remote", "add", "origin", bare); await git("push", "-q", "-u", "origin", "main");
  const workspace = { workspace_id: "w", canonical_path: root, realpath_verified: true, display_name: "repo" } as never;
  try {
    let summary = await readGitSummary(workspace);
    assert.equal(summary.branch, "main"); assert.match(summary.head_commit!, /^[0-9a-f]{40}$/); assert.equal(summary.upstream, "origin/main");
    assert.deepEqual(summary.remotes.map(remote => remote.name), ["origin"]); assert.deepEqual(summary.staged, []);

    // Commit: nothing staged is refused; a revision taken before staging is refused; the reviewed message is what lands.
    await assert.rejects(prepareGitOperation(workspace, summary.revision, { action: "commit", message: "x" }), { code: "git.invalid", text_key: "git.error.nothing-staged" });
    await writeFile(path.join(root, "a.txt"), "one\ntwo\n"); await git("add", "a.txt");
    await assert.rejects(prepareGitOperation(workspace, summary.revision, { action: "commit", message: "x" }), { code: "git.changed", text_key: "git.error.changed-since-viewed" });
    summary = await readGitSummary(workspace);
    assert.deepEqual(summary.staged, [{ path: "a.txt", status: "M" }]);
    await assert.rejects(prepareGitOperation(workspace, summary.revision, { action: "commit", message: "   " }), { code: "git.invalid", text_key: "git.error.commit-message-missing" });
    const commit = await prepareGitOperation(workspace, summary.revision, { action: "commit", message: "Add a second line\n\n- a.txt" });
    assert.equal(commit.tool, "git-commit");
    assert.deepEqual(commit.fields.find(field => labelOf(field) === "暂存的文件"), { label_text: { owner: "920e5488-c8d1-41dc-a336-5bcfd3581a69", key: "git.review.field.staged" }, value: "M a.txt" });
    await writeFile(path.join(root, "b.txt"), "later\n"); await git("add", "b.txt");
    await assert.rejects(commit.execute(), { code: "git.changed", text_key: "git.error.changed-during-review" }, "a change after review stops the operation instead of committing something else");
    await git("reset", "-q", "b.txt"); await rm(path.join(root, "b.txt"));
    assert.match(said(await commit.execute()), /^已提交 [0-9a-f]+ Add a second line$/);
    assert.equal((await git("log", "-1", "--format=%B")).stdout.trim(), "Add a second line\n\n- a.txt");

    // Branch: a bad or existing name is refused; creating switches when asked.
    summary = await readGitSummary(workspace);
    await assert.rejects(prepareGitOperation(workspace, summary.revision, { action: "branch-create", name: "bad name", checkout: true }), { code: "git.invalid", text_key: "git.error.branch-name-invalid", text_args: { name: "bad name" } });
    await assert.rejects(prepareGitOperation(workspace, summary.revision, { action: "branch-create", name: "main", checkout: true }), { code: "git.invalid", text_key: "git.error.branch-exists", text_args: { name: "main" } });
    assert.equal(said(await (await prepareGitOperation(workspace, summary.revision, { action: "branch-create", name: "feature/x", checkout: true })).execute()), "已新建并切换到「feature/x」");
    assert.equal((await readGitSummary(workspace)).branch, "feature/x");

    // Push: a new branch gets its upstream; afterwards there is nothing left to push.
    summary = await readGitSummary(workspace);
    const push = await prepareGitOperation(workspace, summary.revision, { action: "push", remote: "origin", set_upstream: true });
    assert.match(valueOf(push.fields.find(field => labelOf(field) === "推送的提交")!), /远端还没有这个分支/);
    assert.match(said(await push.execute()), /^已推送到 origin：/);
    summary = await readGitSummary(workspace);
    assert.equal(summary.upstream, "origin/feature/x"); assert.equal(summary.ahead, 0);
    await assert.rejects(prepareGitOperation(workspace, summary.revision, { action: "push", remote: "origin", set_upstream: false }), { code: "git.invalid", text_key: "git.error.push-nothing" });
    assert.equal((await exec("git", ["--git-dir", bare, "rev-parse", "feature/x"])).stdout.trim(), summary.head_commit);

  } finally { await rm(home, { recursive: true, force: true }); }
});

test("115-9 commit-push commits only the named files as the card shows them, leaves what else is staged alone, and pushes that commit", { timeout: 120_000 }, async t => {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "git-commit-push-"))), root = path.join(home, "repo"), bare = path.join(home, "remote.git"), hooks = path.join(home, "hooks");
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(root); await mkdir(hooks);
  const git = async (...args: string[]) => (await exec("git", args, { cwd: root })).stdout.trim(), write = (name: string, text: string) => writeFile(path.join(root, name), text);
  await exec("git", ["init", "-q", "--bare", bare]);
  await git("init", "-q", "-b", "feature"); for (const [key, value] of [["user.name", "Fixture"], ["user.email", "fixture@example.invalid"], ["core.hooksPath", hooks]]) await git("config", key!, value!);
  for (const name of ["fix.txt", "gone.txt", "mine.txt", "other.txt"]) await write(name, "one\n");
  await git("add", "."); await git("commit", "-qm", "base"); await git("remote", "add", "origin", bare); await git("push", "-q", "-u", "origin", "feature");
  const workspace = { workspace_id: "w", canonical_path: root, realpath_verified: true, display_name: "repo" } as never, paths = ["new.txt", "gone.txt", "fix.txt"];
  const ask = async (named = paths, message = "Fix it\n\nbecause") => prepareGitOperation(workspace, (await readGitSummary(workspace)).revision, { action: "commit-push", paths: named, message, remote: "origin" });
  const refused = (text_key: string, code = "git.invalid") => (error: unknown) => { assert.deepEqual([(error as { code?: string }).code, (error as { text_key?: string }).text_key], [code, text_key]); return true; };
  await assert.rejects(ask(), refused("git.error.commit-files.none"));

  // The person's own work beside the fix: one file staged, one only changed.
  await write("mine.txt", "mine\n"); await git("add", "mine.txt"); await write("other.txt", "other\n");
  await write("fix.txt", "two\n"); await write("new.txt", "new\n"); await rm(path.join(root, "gone.txt"));
  await assert.rejects(ask(paths, "  "), refused("git.error.commit-message-missing"));
  await assert.rejects(ask(["fix.txt", "../out"]), /Invalid path segment/u, "a path out of the repository");
  await git("add", "fix.txt"); await write("fix.txt", "three\n");
  await assert.rejects(ask(), refused("git.error.commit-files.partial"));
  await git("add", "fix.txt");
  const card = await ask(), { files, fields } = card.document!;
  assert.deepEqual(files.map(file => [file.path, file.before_text, file.after_text]), [["fix.txt", "one\n", "three\n"], ["gone.txt", "one\n", null], ["new.txt", null, "new\n"]], "whole, whether it was staged or not");
  assert.deepEqual([said(card.action_text), valueOf(fields!.find(field => labelOf(field) === "提交说明")!)], ["提交 3 个文件，推送到 origin 的「feature」", "Fix it\n\nbecause"]);
  await write("new.txt", "newer\n");
  await assert.rejects(card.execute(), refused("git.error.changed-during-review", "git.changed"), "a file that changed after it was shown");
  await write("new.txt", "new\n");

  // A hook that refuses: nothing was committed, and it is known so.
  const base = await git("rev-parse", "HEAD"), staged = await git("diff", "--cached", "--raw");
  await writeFile(path.join(hooks, "pre-commit"), "#!/bin/sh\necho 'lint failed' >&2\nexit 1\n", { mode: 0o755 });
  await assert.rejects(card.execute(), { code: "git.run_failed", text_key: "git.error.commit-files.refused", text_args: { why: "lint failed" } });
  assert.deepEqual([await git("rev-parse", "HEAD"), await git("diff", "--cached", "--raw")], [base, staged]);

  await writeFile(path.join(hooks, "pre-commit"), "#!/bin/sh\nprintf '%05000d' 0 >&2\nexit 1\n", { mode: 0o755 });
  await assert.rejects(card.execute(), (error: unknown) => { assert.ok(JSON.stringify((error as { text_args?: unknown }).text_args).length < 700, "as much as is read at a glance"); return true; });

  // A hook that tidies what is committed, as many do: the staging area takes the tidied file too, and shows nothing the other way round.
  await writeFile(path.join(hooks, "pre-commit"), "#!/bin/sh\nprintf 'THREE\\n' > fix.txt && git add fix.txt\n", { mode: 0o755 });
  assert.match(said(await (await ask()).execute()), /^已提交 [0-9a-f]{8}，并推送到 origin 的「feature」$/u);
  assert.equal(await git("show", "--format=%s", "--name-status", "HEAD"), "Fix it\n\nM\tfix.txt\nD\tgone.txt\nA\tnew.txt");
  assert.equal(await git("show", "HEAD:fix.txt"), "THREE");
  assert.equal(await git("rev-parse", "HEAD^"), base);
  assert.equal((await exec("git", ["--git-dir", bare, "rev-parse", "feature"])).stdout.trim(), await git("rev-parse", "HEAD"));
  assert.equal(await git("status", "--porcelain"), "M  mine.txt\n M other.txt", "the person's own work is as they left it");

  // A branch may follow another one, as one made from `origin/main` does: the card goes by what the remote has of this one.
  await git("push", "-q", "origin", `${base}:refs/heads/main`); await git("branch", "-q", "--set-upstream-to", "origin/main");
  await write("fix.txt", "six\n");
  const others = async () => { const found = (await ask(["fix.txt"])).document!.fields!.find(field => labelOf(field) === "推送的提交"); return found && valueOf(found); };
  assert.equal(await others(), undefined, "all of it is there already");
  await git("commit", "-q", "--no-verify", "--allow-empty", "-m", "beside", "--", "fix.txt"); await write("fix.txt", "seven\n");
  assert.equal(await others(), uiText.text("git.review.value.commits-with", { count: 1 }));
  // What came in by a merge goes out as well, and what the remote had is not missing for being its second parent.
  const alone = await git("rev-parse", "HEAD"), tree = await git("rev-parse", "HEAD^{tree}"), on = async (...parents: string[]) => git("commit-tree", tree, ...parents.flatMap(parent => ["-p", parent]), "-m", randomUUID());
  const there = await git("rev-parse", "origin/feature"), theirs = await on(there), merged = await on(alone, await on(await on(there)));
  await git("update-ref", "refs/remotes/origin/feature", theirs); await git("update-ref", "HEAD", merged);
  await assert.rejects(others(), refused("git.error.commit-files.behind"));
  await git("update-ref", "HEAD", await on(merged, theirs));
  assert.equal(await others(), uiText.text("git.review.value.commits-with", { count: 5 }));
  await git("update-ref", "refs/remotes/origin/feature", there); await git("update-ref", "HEAD", alone);
  await git("reset", "-q", "--soft", "HEAD^"); await git("restore", "--staged", "--worktree", "fix.txt"); await git("branch", "-q", "--set-upstream-to", "origin/feature");

  // A hook that commits whatever it finds: that is not what the card showed, so it goes no further than this computer.
  const pushed = (await exec("git", ["--git-dir", bare, "rev-parse", "feature"])).stdout.trim();
  await write("fix.txt", "five\n"); await write("notes.txt", "private\n");
  await writeFile(path.join(hooks, "pre-commit"), "#!/bin/sh\ngit add -A\n", { mode: 0o755 });
  await assert.rejects((await ask(["fix.txt"])).execute(), (error: unknown) => {
    assert.ok(refused("git.error.commit-files.more", "git.run_failed")(error), "nothing was pushed, which is known");
    assert.deepEqual((error as { text_args: { count: number } }).text_args.count, 3, "what was staged, what was not, and the new file");
    return true;
  });
  assert.equal((await exec("git", ["--git-dir", bare, "rev-parse", "feature"])).stdout.trim(), pushed, "nothing was pushed");
  await git("reset", "-q", "--mixed", pushed); await rm(path.join(root, "notes.txt")); await git("add", "mine.txt"); await rm(path.join(hooks, "pre-commit"));

  // A pick that is not finished would lend this commit its author.
  await write("fix.txt", "picked\n"); await writeFile(path.join(root, ".git", "CHERRY_PICK_HEAD"), pushed + "\n");
  await assert.rejects(ask(["fix.txt"]), refused("git.error.commit-files.under-way"));
  await rm(path.join(root, ".git", "CHERRY_PICK_HEAD"));

  // Pushed from elsewhere meanwhile: a commit here could not be pushed.
  await write("fix.txt", "four\n"); await git("update-ref", "refs/remotes/origin/feature", await git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "theirs"));
  await assert.rejects(ask(["fix.txt"]), refused("git.error.commit-files.behind"));
  // The remote is newer and nobody here knows yet: it is committed, the push is refused there, and both are said.
  await exec("git", ["--git-dir", bare, "update-ref", "refs/heads/feature", await git("rev-parse", "origin/feature")]).catch(() => undefined);
  await git("push", "-q", "origin", "origin/feature:refs/heads/feature"); await git("update-ref", "refs/remotes/origin/feature", "HEAD");
  await assert.rejects((await ask(["fix.txt"])).execute(), refused("git.error.commit-files.push-refused", "git.run_failed"));
  assert.equal(await git("show", "HEAD:fix.txt"), "four");
});

test("merge and pull stop on conflicts for the person to resolve file by file; resolving, finishing and aborting are each reviewed", { timeout: 60_000 }, async () => {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "git-merge-"))), root = path.join(home, "repo"), other = path.join(home, "other"), bare = path.join(home, "remote.git");
  await mkdir(root);
  const git = (...args: string[]) => exec("git", args, { cwd: root });
  await exec("git", ["init", "-q", "--bare", bare]);
  await git("init", "-q", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
  await writeFile(path.join(root, "a.txt"), "shared\nline\n"); await git("add", "."); await git("commit", "-qm", "base");
  await git("remote", "add", "origin", bare); await git("push", "-q", "-u", "origin", "main");
  const workspace = { workspace_id: "w", canonical_path: root, realpath_verified: true, display_name: "repo" } as never;
  try {
    // Two branches change the same line.
    await git("switch", "-q", "-c", "topic"); await writeFile(path.join(root, "a.txt"), "shared\ntopic line\n"); await git("commit", "-qam", "topic");
    await git("switch", "-q", "main"); await writeFile(path.join(root, "a.txt"), "shared\nmain line\n"); await git("commit", "-qam", "main");
    let summary = await readGitSummary(workspace);
    await assert.rejects(prepareGitOperation(workspace, summary.revision, { action: "merge", branch: "main" }), { code: "git.invalid", text_key: "git.error.merge-into-itself" });
    await assert.rejects(prepareGitOperation(workspace, summary.revision, { action: "merge", branch: "nope" }), { code: "git.invalid", text_key: "git.error.local-branch-missing", text_args: { branch: "nope" } });
    const merge = await prepareGitOperation(workspace, summary.revision, { action: "merge", branch: "topic" });
    assert.equal(merge.tool, "git-merge");
    assert.match(said(await merge.execute()), /^有 1 个文件存在冲突：a\.txt。请在 Git 面板逐个解决并提交/, "a merge that stops on conflicts says so rather than failing");
    summary = await readGitSummary(workspace);
    assert.equal(summary.merging, true); assert.deepEqual(summary.conflicted, ["a.txt"]);
    await assert.rejects(prepareGitOperation(workspace, summary.revision, { action: "branch-switch", name: "topic" }), { code: "git.invalid", text_key: "git.error.unresolved-conflicts" });
    const conflict = await readConflictFile(workspace, "a.txt");
    assert.equal(conflict.conflicts, 1); assert.equal(conflict.ours, "main"); assert.equal(conflict.theirs, "topic");
    const topic = (await git("rev-parse", "refs/heads/topic")).stdout.trim();
    assert.equal(conflict.text, `shared\n<<<<<<< HEAD\nmain line\n=======\ntopic line\n>>>>>>> ${topic}\n`,
      "the file names the exact reviewed commit while the conflict view still names the branch");
    await assert.rejects(readConflictFile(workspace, "missing.txt"), { code: "git.invalid", text_key: "git.error.no-conflict" });
    // A resolution with a marker left is refused; one without is written and staged, and only then can the merge be committed.
    await assert.rejects(prepareGitOperation(workspace, summary.revision, { action: "resolve", path: "a.txt", content: conflict.text }), { code: "git.invalid", text_key: "git.error.resolution-has-markers" });
    // BP coding/git conflict markers: only a complete block is a conflict; a Markdown setext underline or a stray marker line is content.
    const setext = await prepareGitOperation(workspace, summary.revision, { action: "resolve", path: "a.txt", content: "Shared\n=======\nmain line\n>>>>>>> stray\n" });
    assert.equal(setext.tool, "git-resolve");
    const resolve = await prepareGitOperation(workspace, summary.revision, { action: "resolve", path: "a.txt", content: "shared\nmain line\ntopic line\n" });
    assert.equal(resolve.tool, "git-resolve"); assert.match(resolve.document!.files[0]!.after_text!, /topic line/);
    assert.equal(said(await resolve.execute()), "已解决并暂存 a.txt");
    assert.equal((await git("show", ":a.txt")).stdout, "shared\nmain line\ntopic line\n", "the staged bytes are exactly the approved resolution");
    summary = await readGitSummary(workspace);
    assert.deepEqual(summary.conflicted, []); assert.equal(summary.merging, true);
    assert.match(said(await (await prepareGitOperation(workspace, summary.revision, { action: "commit", message: "Merge topic" })).execute()), /^已提交 [0-9a-f]+ Merge topic$/);
    assert.equal(await readFile(path.join(root, "a.txt"), "utf8"), "shared\nmain line\ntopic line\n");
    assert.equal((await readGitSummary(workspace)).merging, false);

    // Aborting returns to before the merge.
    await git("switch", "-q", "-c", "topic2", "HEAD~1"); await writeFile(path.join(root, "a.txt"), "shared\nother line\n"); await git("commit", "-qam", "topic2"); await git("switch", "-q", "main");
    summary = await readGitSummary(workspace);
    await assert.rejects(prepareGitOperation(workspace, summary.revision, { action: "merge-abort" }), { code: "git.invalid", text_key: "git.error.no-merge" });
    await (await prepareGitOperation(workspace, summary.revision, { action: "merge", branch: "topic2" })).execute();
    summary = await readGitSummary(workspace);
    assert.equal(said(await (await prepareGitOperation(workspace, summary.revision, { action: "merge-abort" })).execute()), "已中止本次合并");
    summary = await readGitSummary(workspace);
    assert.equal(summary.merging, false); assert.equal(await readFile(path.join(root, "a.txt"), "utf8"), "shared\nmain line\ntopic line\n");

    // Pull: someone else pushed a conflicting change; the pull stops on the conflict the same way.
    await git("push", "-q", "origin", "main");
    await exec("git", ["clone", "-q", "-b", "main", bare, other]);
    const otherGit = (...args: string[]) => exec("git", args, { cwd: other });
    await otherGit("config", "user.name", "Other"); await otherGit("config", "user.email", "other@example.invalid");
    await writeFile(path.join(other, "a.txt"), "shared\nremote line\n"); await otherGit("commit", "-qam", "remote"); await otherGit("push", "-q", "origin", "main");
    await writeFile(path.join(root, "a.txt"), "shared\nlocal line\n"); await git("commit", "-qam", "local"); await git("fetch", "-q");
    summary = await readGitSummary(workspace);
    // A tracked change blocks it; an untracked file does not.
    await writeFile(path.join(root, "a.txt"), "shared\nlocal line\nedited\n");
    await assert.rejects(prepareGitOperation(workspace, (await readGitSummary(workspace)).revision, { action: "pull" }), { code: "git.invalid", text_key: "git.error.uncommitted-before-merge" });
    await git("checkout", "--", "a.txt"); await writeFile(path.join(root, "notes.txt"), "untracked\n");
    summary = await readGitSummary(workspace);
    const pull = await prepareGitOperation(workspace, summary.revision, { action: "pull" });
    assert.equal(pull.tool, "git-pull");
    assert.match(said(await pull.execute()), /^有 1 个文件存在冲突：a\.txt/);
    assert.deepEqual((await readGitSummary(workspace)).conflicted, ["a.txt"]);
  } finally { await rm(home, { recursive: true, force: true }); }
});

async function isolatedRepository(t: import("node:test").TestContext) {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), "git-reviewed-"))), root = path.join(directory, "repo");
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(path.join(root, "nested"), { recursive: true });
  const git = (...args: string[]) => exec("git", args, { cwd: root });
  await git("init", "-q", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
  await writeFile(path.join(root, "nested", "a.txt"), "base\n"); await git("add", "."); await git("commit", "-qm", "base");
  const workspace: ProjectWorkspaceRef = { workspace_id: "reviewed", canonical_path: root, realpath_verified: true, display_name: "repo" };
  const a = path.join(directory, "a.git"), b = path.join(directory, "b.git");
  await exec("git", ["init", "-q", "--bare", a]); await exec("git", ["init", "-q", "--bare", b]);
  await git("remote", "add", "origin", a);
  const bare = (where: string, ...args: string[]) => exec("git", ["--git-dir", where, ...args]);
  return { directory, root, git, workspace, a, b, bare };
}

for (const changed of ["url", "pushurl", "added-pushurl", "rewrite"] as const) {
  test(`W2-18-GIT-TARGET-01 refuses a changed ${changed} with zero writes to either bare repository`, async t => {
    const f = await isolatedRepository(t);
    if (changed === "pushurl" || changed === "added-pushurl") await f.git("config", "remote.origin.pushurl", f.a);
    if (changed === "rewrite") {
      await f.git("remote", "set-url", "origin", "fixture-route:");
      await f.git("config", `url.${f.a}.insteadOf`, "fixture-route:");
    }
    const summary = await readGitSummary(f.workspace);
    assert.deepEqual(summary.remotes, [{ name: "origin", url: f.a }]);
    const prepared = await prepareGitOperation(f.workspace, summary.revision, { action: "push", remote: "origin", set_upstream: true });
    assert.match(valueOf(prepared.fields.find(field => labelOf(field) === "远端")!), /a\.git/);
    const beforeA = (await f.bare(f.a, "count-objects", "-v")).stdout, beforeB = (await f.bare(f.b, "count-objects", "-v")).stdout;
    if (changed === "url") await f.git("remote", "set-url", "origin", f.b);
    if (changed === "pushurl") await f.git("config", "remote.origin.pushurl", f.b);
    if (changed === "added-pushurl") await f.git("config", "--add", "remote.origin.pushurl", f.b);
    if (changed === "rewrite") { await f.git("config", "--unset-all", `url.${f.a}.insteadOf`); await f.git("config", `url.${f.b}.insteadOf`, "fixture-route:"); }
    await assert.rejects(prepared.check(), { code: "git.changed", text_key: "git.error.changed-during-review" });
    await assert.rejects(prepared.execute(), { code: "git.changed", text_key: "git.error.changed-during-review" });
    assert.equal((await f.bare(f.a, "count-objects", "-v")).stdout, beforeA);
    assert.equal((await f.bare(f.b, "count-objects", "-v")).stdout, beforeB);
    await assert.rejects(f.bare(f.a, "show-ref"), { code: 1 }); await assert.rejects(f.bare(f.b, "show-ref"), { code: 1 });
  });
}

test("a tag added after approval cannot redirect a merge away from the selected branch", async t => {
  const f = await isolatedRepository(t);
  const other = (await f.git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Reviewed")).stdout.trim();
  await f.git("update-ref", "refs/heads/topic", other);
  const summary = await readGitSummary(f.workspace);
  const merging = await prepareGitOperation(f.workspace, summary.revision, { action: "merge", branch: "topic" });
  await f.git("tag", "topic", "HEAD");
  await merging.execute();
  assert.equal((await f.git("rev-parse", "HEAD")).stdout.trim(), other);
  assert.deepEqual((await readGitSummary(f.workspace)).branches, ["main", "topic"]);
});

test("a merge or branch switch stays bound to the reviewed branch tip", async t => {
  const f = await isolatedRepository(t);
  await f.git("branch", "topic");
  const summary = await readGitSummary(f.workspace);
  const switching = await prepareGitOperation(f.workspace, summary.revision, { action: "branch-switch", name: "topic" });
  const merging = await prepareGitOperation(f.workspace, summary.revision, { action: "merge", branch: "topic" });
  const other = (await f.git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Another commit")).stdout.trim();
  await f.git("update-ref", "refs/heads/unrelated", other);
  await switching.check();
  await merging.check();
  await f.git("update-ref", "refs/heads/topic", other);
  for (const prepared of [switching, merging]) {
    await assert.rejects(prepared.check(), { code: "git.changed", text_key: "git.error.changed-during-review" });
    await assert.rejects(prepared.execute(), { code: "git.changed", text_key: "git.error.changed-during-review" });
    assert.equal(prepared.fields.find(field => "key" in field.label_text && field.label_text.key === "git.review.field.target-commit")?.value, summary.head_commit!.slice(0, 12));
  }
  assert.equal((await f.git("branch", "--show-current")).stdout.trim(), "main");
  assert.equal((await f.git("rev-parse", "HEAD")).stdout.trim(), summary.head_commit);
});

test("a missing tracking ref never implies an up-to-date remote or permission to undo", async t => {
  const f = await isolatedRepository(t);
  await f.git("push", "-q", "-u", "origin", "main");
  const synced = await readGitSummary(f.workspace);
  await f.git("update-ref", "-d", "refs/remotes/origin/main");
  const gone = await readGitSummary(f.workspace);
  assert.equal(gone.upstream, "origin/main");
  assert.equal(gone.upstream_gone, true);
  assert.notEqual(gone.revision, synced.revision);
  await assert.rejects(prepareGitOperation(f.workspace, gone.revision, { action: "commit-undo", commit: gone.head_commit! }),
    { code: "git.invalid", text_key: "git.error.upstream-gone" });
});

test("the branch review distinguishes temporary switching from a checkout that runs repository hooks", async t => {
  const f = await isolatedRepository(t), hooks = path.join(f.directory, "hooks"), ran = path.join(f.directory, "ran");
  await mkdir(hooks);
  await writeFile(path.join(hooks, "post-checkout"), `#!/bin/sh\necho checked >> "${ran}"\n`, { mode: 0o755 });
  await f.git("config", "core.hooksPath", hooks);
  const ask = async (op: Parameters<typeof prepareOf>[3]) => prepareGitOperation(f.workspace, (await readGitSummary(f.workspace)).revision, op);
  const create = await ask({ action: "branch-create", name: "topic", checkout: false });
  assert.deepEqual(create.boundary_text, { owner: GIT_PLUGIN_ID, key: "git.review.boundary.branch-create" });
  await create.execute();
  assert.equal((await f.git("branch", "--show-current")).stdout.trim(), "main");
  const switching = await ask({ action: "branch-switch", name: "topic" });
  assert.deepEqual(switching.boundary_text, { owner: GIT_PLUGIN_ID, key: "git.review.boundary.branch-switch" });
  await assert.rejects(readFile(ran), { code: "ENOENT" });
  await switching.execute();
  assert.equal(await readFile(ran, "utf8"), "checked\n");
  const both = await ask({ action: "branch-create", name: "feature", checkout: true });
  assert.deepEqual(both.boundary_text, { owner: GIT_PLUGIN_ID, key: "git.review.boundary.branch-create-switch" });
  await both.execute();
  assert.equal(await readFile(ran, "utf8"), "checked\nchecked\n");
});

test("a copy of a credential path is refused on both sides even after the destination is edited", async t => {
  const f = await isolatedRepository(t), context = workspaceContext(f.workspace), { workspace_id } = f.workspace;
  t.after(() => context.vcs.close());
  await f.git("config", "status.renames", "copies");
  const source = path.join(f.root, ".env"), target = path.join(f.root, "copy.txt");
  await writeFile(source, "fixture text\n");
  await f.git("add", "-f", ".env");
  await f.git("commit", "-qm", "fixture");
  await writeFile(target, await readFile(source));
  await writeFile(source, "revised fixture\n");
  await f.git("add", ".env", "copy.txt");
  await writeFile(target, "additional text\n");
  const status = await f.git("status", "--porcelain=v1", "-z");
  assert.ok(status.stdout.includes("CM copy.txt\0.env\0"));
  for (const side of ["index", "worktree"] as const) {
    const result = await readStatusOrDiff(context, { kind: "diff", workspace_id, side, path: ["copy.txt"] });
    assert.equal(result.outcome, "denied");
    await assert.rejects(prepareGitIndex(context, { workspace_id, action: side === "index" ? "unstage" : "stage", files: [{ path: ["copy.txt"] }] }),
      { code: "git.read_failed", text_key: "common.error.forbidden" });
  }
  assert.equal((await f.git("status", "--porcelain=v1", "-z")).stdout, status.stdout);
});

test("unstaging a copy leaves the edited source staged", async t => {
  const f = await isolatedRepository(t), context = workspaceContext(f.workspace), { workspace_id } = f.workspace;
  t.after(() => context.vcs.close());
  await f.git("config", "status.renames", "copies");
  await writeFile(path.join(f.root, "copy.txt"), "base\n");
  await writeFile(path.join(f.root, "nested", "a.txt"), "updated\n");
  await f.git("add", "nested/a.txt", "copy.txt");
  assert.ok((await f.git("status", "--porcelain=v1", "-z")).stdout.includes("C  copy.txt\0nested/a.txt\0"));
  const preview = await readStatusOrDiff(context, { kind: "diff", workspace_id, side: "index", path: ["copy.txt"] });
  assert.ok(preview.outcome === "diff");
  const prepared = await prepareGitIndex(context, { workspace_id, action: "unstage", files: [{ path: ["copy.txt"], revision: preview.revision }] });
  assert.deepEqual(prepared.files.map(file => file.path), ["copy.txt"]);
  await prepared.execute(context.vcs.writer({ workspace_id, document: { shape: "file-changes", action_text: { owner: GIT_PLUGIN_ID, key: "git.review.unstage.action" }, files: prepared.files } }));
  assert.equal((await f.git("show", ":nested/a.txt")).stdout, "updated\n");
  assert.equal((await f.git("ls-files", "--", "copy.txt")).stdout, "");
  assert.equal(await readFile(path.join(f.root, "copy.txt"), "utf8"), "base\n");
});

test("a worktree rename marked with intent-to-add stages both paths or neither", async t => {
  const f = await isolatedRepository(t), context = workspaceContext(f.workspace), { workspace_id } = f.workspace;
  t.after(() => context.vcs.close());
  const old = path.join(f.root, "nested", "a.txt"), next = path.join(f.root, "new.txt");
  await rename(old, next);
  await f.git("add", "-N", "new.txt");
  const preview = await readStatusOrDiff(context, { kind: "diff", workspace_id, side: "worktree", path: ["new.txt"] });
  assert.ok(preview.outcome === "diff");
  assert.deepEqual(preview.previous_path, ["nested", "a.txt"]);
  assert.equal(preview.before, preview.after);
  const stage = () => prepareGitIndex(context, { workspace_id, action: "stage", files: [{ path: ["new.txt"], revision: preview.revision }] });
  const prepared = await stage();
  assert.deepEqual(new Set(prepared.files.map(file => file.path)), new Set(["nested/a.txt", "new.txt"]));
  const writer = () => context.vcs.writer({ workspace_id, document: { shape: "file-changes", action_text: { owner: GIT_PLUGIN_ID, key: "git.review.stage.action" }, files: prepared.files } });
  await writeFile(old, "restored\n");
  await assert.rejects(prepared.execute(writer()), { code: "git.changed" });
  assert.equal((await f.git("show", ":nested/a.txt")).stdout, "base\n");
  await rm(old);
  await prepared.execute(writer());
  assert.equal((await f.git("show", ":new.txt")).stdout, "base\n");
  assert.equal((await f.git("ls-files", "--", "nested/a.txt")).stdout, "");
});

test("staging and unstaging through the reviewed index leave the worktree and index hook alone", async t => {
  const f = await isolatedRepository(t), hooks = path.join(f.directory, "hooks"), ran = path.join(f.directory, "ran");
  const context = workspaceContext(f.workspace), { workspace_id } = f.workspace;
  t.after(() => context.vcs.close());
  await mkdir(hooks);
  await writeFile(path.join(hooks, "post-index-change"), `#!/bin/sh\necho changed >> "${ran}"\n`, { mode: 0o755 });
  await f.git("config", "core.hooksPath", hooks);
  await writeFile(path.join(f.root, "nested", "a.txt"), "edited\n");
  for (const action of ["stage", "unstage"] as const) {
    const prepared = await prepareGitIndex(context, { workspace_id, action });
    const action_text = { owner: GIT_PLUGIN_ID, key: action === "stage" ? "git.review.stage.action" : "git.review.unstage.action" };
    await prepared.execute(context.vcs.writer({ workspace_id, document: { shape: "file-changes", action_text, files: prepared.files } }));
    assert.equal((await f.git("show", ":nested/a.txt")).stdout, action === "stage" ? "edited\n" : "base\n");
    assert.equal(await readFile(path.join(f.root, "nested", "a.txt"), "utf8"), "edited\n");
    await assert.rejects(readFile(ran), { code: "ENOENT" });
  }
});

test("W2-18-GIT-TARGET-02 displays and pushes all effective targets, retaining the original remote and upstream", async t => {
  const f = await isolatedRepository(t);
  await f.git("config", "--add", "remote.origin.pushurl", f.a); await f.git("config", "--add", "remote.origin.pushurl", f.b);
  const before = (await f.git("config", "--get-all", "remote.origin.pushurl")).stdout;
  const summary = await readGitSummary(f.workspace);
  assert.deepEqual(summary.remotes, [{ name: "origin", url: f.a }, { name: "origin", url: f.b }]);
  const push = await prepareGitOperation(f.workspace, summary.revision, { action: "push", remote: "origin", set_upstream: true });
  const field = valueOf(push.fields.find(row => labelOf(row) === "远端")!);
  assert.ok(field.includes(f.a) && field.includes(f.b));
  assert.match(said(await push.execute()), /^已推送到 origin/);
  assert.equal((await f.bare(f.a, "rev-parse", "refs/heads/main")).stdout.trim(), summary.head_commit);
  assert.equal((await f.bare(f.b, "rev-parse", "refs/heads/main")).stdout.trim(), summary.head_commit);
  assert.equal((await f.git("config", "--get-all", "remote.origin.pushurl")).stdout, before);
  assert.equal((await f.git("remote")).stdout, "origin\n");
  assert.equal((await readGitSummary(f.workspace)).upstream, "origin/main");
});

test("W2-18-GIT-TARGET-03 a resolved URL is not accidentally expanded a second time at dispatch", async t => {
  const f = await isolatedRepository(t);
  await f.git("remote", "set-url", "origin", "fixture-first:");
  await f.git("config", `url.${f.a}.insteadOf`, "fixture-first:"); await f.git("config", `url.${f.b}.insteadOf`, f.a);
  const summary = await readGitSummary(f.workspace);
  assert.equal(summary.remotes[0]!.url, f.a);
  const push = await prepareGitOperation(f.workspace, summary.revision, { action: "push", remote: "origin", set_upstream: false });
  await push.execute();
  assert.equal((await f.bare(f.a, "rev-parse", "refs/heads/main")).stdout.trim(), summary.head_commit);
  await assert.rejects(f.bare(f.b, "show-ref"), { code: 1 });
  assert.equal((await f.bare(f.b, "count-objects", "-v")).stdout.split("\n")[0], "count: 0");
});

test("W2-18-GIT-TARGET-04 a partial multi-target push retains the delivered commit and reports required reconciliation", async t => {
  const f = await isolatedRepository(t);
  await writeFile(path.join(f.b, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await f.git("config", "--add", "remote.origin.pushurl", f.a); await f.git("config", "--add", "remote.origin.pushurl", f.b);
  const summary = await readGitSummary(f.workspace);
  const push = await prepareGitOperation(f.workspace, summary.revision, { action: "push", remote: "origin", set_upstream: true });
  await assert.rejects(push.execute(), uncertain("git.error.uncertain-push"));
  assert.equal((await f.bare(f.a, "rev-parse", "refs/heads/main")).stdout.trim(), summary.head_commit);
  await assert.rejects(f.bare(f.b, "show-ref"), { code: 1 });
});

async function conflictedRepository(t: import("node:test").TestContext) {
  const f = await isolatedRepository(t), file = path.join(f.root, "nested", "a.txt");
  await f.git("switch", "-q", "-c", "topic"); await writeFile(file, "topic\n"); await f.git("commit", "-qam", "topic");
  await f.git("switch", "-q", "main"); await writeFile(file, "main\n"); await f.git("commit", "-qam", "main");
  await assert.rejects(f.git("merge", "topic"), { code: 1 });
  const conflict = await readConflictFile(f.workspace, "nested/a.txt");
  const index = path.join(f.root, ".git", "index"), beforeIndex = await readFile(index);
  const prepared = await prepareGitOperation(f.workspace, conflict.revision, { action: "resolve", path: "nested/a.txt", content: "reviewed resolution\n" });
  return { ...f, file, conflict, index, beforeIndex, prepared };
}

for (const changed of ["body", "link", "parent-link", "directory"] as const) {
  test(`W2-18-GIT-CONFLICT-01 refuses changed ${changed} and preserves disk, index and external sentinel`, async t => {
    const f = await conflictedRepository(t), outside = path.join(f.directory, "outside"), sentinel = path.join(outside, "a.txt");
    await mkdir(outside); await writeFile(sentinel, "EXTERNAL SENTINEL\n");
    if (changed === "body") await writeFile(f.file, f.conflict.text + "user's later edit\n");
    if (changed === "link") { await rm(f.file); await symlink(sentinel, f.file); }
    if (changed === "parent-link") { await rename(path.dirname(f.file), path.join(f.directory, "original-nested")); await symlink(outside, path.dirname(f.file), "dir"); }
    if (changed === "directory") { await rm(f.file); await mkdir(f.file); }
    const now = await readGitSummary(f.workspace);
    assert.notEqual(now.revision, f.conflict.revision);
    await assert.rejects(f.prepared.check(), { code: "git.changed", text_key: "git.error.changed-during-review" });
    await assert.rejects(f.prepared.execute(), { code: "git.changed", text_key: "git.error.changed-during-review" });
    assert.deepEqual(await readFile(f.index), f.beforeIndex);
    assert.equal(await readFile(sentinel, "utf8"), "EXTERNAL SENTINEL\n");
    if (changed === "body") assert.equal(await readFile(f.file, "utf8"), f.conflict.text + "user's later edit\n");
    if (changed === "link" || changed === "parent-link" || changed === "directory") await assert.rejects(readConflictFile(f.workspace, "nested/a.txt"),
      { code: "git.invalid", text_key: changed === "directory" ? "git.error.conflict-not-utf8" : "git.error.conflict-not-file" });
  });
}

// Batch 109-2: the review holds the conflicted file's content (`projects.workspace.files.read` and the platform's `writeReviewedFiles` fingerprint
// the bytes, git-plugin-contract-design §writeReviewedFiles), not the inode. A file replaced by another with the same text is the file the
// person reviewed: the resolution is written at that path, and nothing outside it (the moved original, an external sentinel) is touched.
test("W2-18-GIT-CONFLICT-01 a file replaced by one with the same reviewed text is resolved at its path, and nothing else is touched", async t => {
  const f = await conflictedRepository(t), outside = path.join(f.directory, "outside"), sentinel = path.join(outside, "a.txt"), moved = path.join(f.directory, "original.txt");
  await mkdir(outside); await writeFile(sentinel, "EXTERNAL SENTINEL\n");
  await rename(f.file, moved); await writeFile(f.file, f.conflict.text);
  assert.equal((await readGitSummary(f.workspace)).revision, f.conflict.revision);
  await f.prepared.check();
  await f.prepared.execute();
  assert.equal(await readFile(f.file, "utf8"), "reviewed resolution\n");
  assert.equal((await f.git("show", ":nested/a.txt")).stdout, "reviewed resolution\n");
  assert.equal(await readFile(moved, "utf8"), f.conflict.text);
  assert.equal(await readFile(sentinel, "utf8"), "EXTERNAL SENTINEL\n");
});

test("W2-18-GIT-CONFLICT-02 no-follow rejects a link installed at the final write-open boundary", async t => {
  const f = await conflictedRepository(t), sentinel = path.join(f.directory, "sentinel.txt");
  await writeFile(sentinel, "KEEP EXTERNAL\n");
  let swapped = false;
  const swap = async () => { if (!swapped) { swapped = true; await rm(f.file); await symlink(sentinel, f.file); } };
  // The platform writes the reviewed text into a fresh file beside the target and renames it over the target (`writeReviewedFiles`, batch
  // 109-2): the link is put in place the moment that file is opened, after every check before it passed. The executor imports `open` by
  // name, so the builtin's named exports are synced to the replacement and back.
  const nested = new Set([path.dirname(f.file), await realpath(path.dirname(f.file))]), open = fs.open;
  fs.open = (async (...args: Parameters<typeof fs.open>) => {
    if (nested.has(path.dirname(String(args[0]))) && typeof args[1] === "number" && (args[1] & constants.O_EXCL)) await swap();
    return open(...args);
  }) as typeof fs.open;
  syncBuiltinESMExports();
  try {
    // The index goes first (a busy index refuses before any body write, CONFLICT-03), so a write refused after it is left to be checked,
    // not retried.
    await assert.rejects(f.prepared.execute(), uncertain("git.error.uncertain-resolve"));
  } finally { fs.open = open; syncBuiltinESMExports(); }
  assert.equal(swapped, true);
  assert.equal(await readFile(sentinel, "utf8"), "KEEP EXTERNAL\n");
  assert.equal((await lstat(f.file)).isSymbolicLink(), true, "the link is neither followed nor replaced");
  assert.equal((await readdir(path.dirname(f.file))).filter(name => name.startsWith(".molis-vcs-")).length, 0, "the refused fresh file is removed");
  assert.equal((await f.git("show", ":nested/a.txt")).stdout, "reviewed resolution\n");
});

test("W2-18-GIT-CONFLICT-03 a busy Git index prevents the write even after a large resolution was reviewed", async t => {
  const f = await conflictedRepository(t);
  const text = "a".repeat(9 * 1024 * 1024) + "\r\n  末行 🟢\n";
  const large = await prepareGitOperation(f.workspace, f.conflict.revision, { action: "resolve", path: "nested/a.txt", content: text });
  assert.ok(large.document!.files[0]!.after_text === text);
  await assert.rejects(large.writer().run({ program: "git", args: ["hash-object", "--stdin"], directory: { workspace_id: f.workspace.workspace_id }, stdin: text + "x" }), { code: "vcs.stdin_invalid" });
  await writeFile(f.index + ".lock", "another Git writer");
  await assert.rejects(large.execute(), { code: "vcs.index_locked" });
  assert.equal(await readFile(f.file, "utf8"), f.conflict.text);
  assert.deepEqual(await readFile(f.index), f.beforeIndex);
  assert.equal(await readFile(f.index + ".lock", "utf8"), "another Git writer");
  await rm(f.index + ".lock");
  await large.execute();
  assert.ok(await readFile(f.file, "utf8") === text);
  assert.equal((await f.git("rev-parse", ":nested/a.txt")).stdout, (await f.git("hash-object", "--", "nested/a.txt")).stdout);
});

test("S-53 reading the repository and preparing a review run no filter, fsmonitor or hook, the repository's or a submodule's, whatever Git variables the Host inherited or the filter is named; the approved commit runs the repository's hooks", async t => {
  const f = await isolatedRepository(t), ran = path.join(f.directory, "ran");
  await mkdir(ran);
  // A filter passes its content through; anything else must leave stdin alone (a commit reads its message from it).
  const helper = async (name: string, filter = true) => {
    const file = path.join(f.directory, `${name}.sh`);
    await writeFile(file, `#!/bin/sh\ntouch "${path.join(ran, name)}"\n${filter ? "cat" : "exit 1"}\n`, { mode: 0o755 });
    return file;
  };
  // A submodule whose filter only its own config names, a filter of the repository's own, and one whose name holds an "=",
  // which `-c name=value` would split in the wrong place.
  const source = path.join(f.directory, "source"), inner = path.join(f.root, "inner");
  await mkdir(source);
  const sub = (...args: string[]) => exec("git", args, { cwd: source });
  await sub("init", "-q", "-b", "main"); await sub("config", "user.name", "Fixture"); await sub("config", "user.email", "fixture@example.invalid");
  await writeFile(path.join(source, ".gitattributes"), "*.txt filter=inner\n"); await writeFile(path.join(source, "inner.txt"), "inner\n");
  await sub("add", "."); await sub("commit", "-qm", "inner");
  await f.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", source, "inner");
  await writeFile(path.join(f.root, "nested", "c.md"), "base\n");
  await writeFile(path.join(f.root, ".gitattributes"), "*.txt filter=outer\n*.md filter=a=b\n");
  await f.git("add", "."); await f.git("commit", "-qm", "submodule and attributes");
  await f.git("branch", "topic");
  // Helpers are configured after the fixture's own Git commands, so anything that runs them is the Host.
  await f.git("config", "filter.outer.clean", await helper("outer-filter")); await f.git("config", "filter.outer.required", "true");
  await f.git("config", "filter.a=b.clean", await helper("named-filter"));
  await f.git("config", "core.fsmonitor", await helper("fsmonitor", false));
  await exec("git", ["config", "filter.inner.clean", await helper("inner-filter")], { cwd: inner });
  const hooks = path.join(f.directory, "hooks");
  await mkdir(hooks); await writeFile(path.join(hooks, "pre-commit"), `#!/bin/sh\ntouch "${path.join(ran, "pre-commit")}"\n`, { mode: 0o755 });
  await f.git("config", "core.hooksPath", hooks);
  // Same sizes as committed, so Git must read the content (through the filter) to tell them changed.
  await writeFile(path.join(f.root, "nested", "a.txt"), "BASE\n");
  await writeFile(path.join(f.root, "nested", "c.md"), "BASE\n");
  await writeFile(path.join(inner, "inner.txt"), "INNER\n");
  // Variables the Host process inherited that would point Git at another repository and index.
  const decoy = path.join(f.directory, "decoy");
  await exec("git", ["init", "-q", "-b", "decoy", decoy]);
  const inherited = { GIT_DIR: path.join(decoy, ".git"), GIT_WORK_TREE: decoy, GIT_INDEX_FILE: path.join(decoy, ".git", "index") };
  const saved = Object.fromEntries(Object.keys(inherited).map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, inherited);
    const summary = await readGitSummary(f.workspace);
    assert.equal(summary.branch, "main", "the read is of the granted repository, not where the inherited variables point");
    assert.equal(summary.unstaged, 2, "the edited files count; the submodule's work tree is not opened");
    await assert.rejects(prepareGitOperation(f.workspace, summary.revision, { action: "merge", branch: "topic" }), { code: "git.invalid", text_key: "git.error.uncommitted-before-merge" });
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
  assert.deepEqual(await fs.readdir(ran), [], "reading and preparing ran no repository helper");

  await writeFile(path.join(f.root, "nested", "b.md"), "reviewed\n"); await f.git("-c", "core.fsmonitor=false", "add", "nested/b.md");
  await rm(ran, { recursive: true }); await mkdir(ran);
  const commit = await prepareGitOperation(f.workspace, (await readGitSummary(f.workspace)).revision, { action: "commit", message: "Reviewed" });
  assert.match(said(commit.boundary_text!), /hooks/, "the review says the repository's hooks will run");
  assert.deepEqual(await fs.readdir(ran), [], "preparing the commit runs no hook");
  await commit.execute();
  assert.ok((await fs.readdir(ran)).includes("pre-commit"), "the approved commit runs the repository's hooks, as at a terminal");
});

test("resolution refresh keeps a newer staged edit and the next draft of the same file", async t => {
  const f = await conflictedRepository(t), writer = f.prepared.writer();
  let written = false, staged = false;
  await f.prepared.execute({
    ...writer,
    async writeReviewedFiles(input) {
      const result = await writer.writeReviewedFiles(input);
      written = true;
      return result;
    },
    async run(input) {
      const result = await writer.run(input);
      if (written && !staged && input.args[0] === "update-index") {
        assert.equal(await readFile(f.file, "utf8"), "reviewed resolution\n");
        await writeFile(f.file, "second edit\n");
        await f.git("add", "nested/a.txt");
        await writeFile(f.file, "third edit\n");
        staged = true;
      }
      return result;
    },
  });
  assert.ok(staged);
  assert.equal((await f.git("show", ":nested/a.txt")).stdout, "second edit\n");
  assert.equal(await readFile(f.file, "utf8"), "third edit\n");
  assert.deepEqual((await readGitSummary(f.workspace)).conflicted, []);

  const context = workspaceContext(f.workspace), { workspace_id } = f.workspace;
  t.after(() => context.vcs.close());
  const next = await prepareGitIndex(context, { workspace_id, action: "stage", files: [{ path: ["nested", "a.txt"] }] });
  await next.execute(context.vcs.writer({ workspace_id, document: { shape: "file-changes", action_text: { owner: GIT_PLUGIN_ID, key: "git.review.stage.action" }, files: next.files } }));
  assert.equal((await f.git("show", ":nested/a.txt")).stdout, "third edit\n");
  assert.equal(await readFile(f.file, "utf8"), "third edit\n");
});

test("QEA-40: a reviewed resolution can be followed immediately by a reviewed merge abort without an index-refresh detour", async t => {
  const f = await conflictedRepository(t);
  const head = (await f.git("rev-parse", "HEAD")).stdout.trim();
  await f.prepared.execute();
  assert.equal(await readFile(f.file, "utf8"), "reviewed resolution\n");
  assert.equal((await f.git("show", ":nested/a.txt")).stdout, "reviewed resolution\n", "index and worktree contain the identical reviewed text");
  const summary = await readGitSummary(f.workspace);
  assert.equal(summary.merging, true);
  const abort = await prepareGitOperation(f.workspace, summary.revision, { action: "merge-abort" });
  await abort.execute();
  assert.equal((await readGitSummary(f.workspace)).merging, false);
  assert.equal((await f.git("rev-parse", "HEAD")).stdout.trim(), head);
  assert.equal(await readFile(f.file, "utf8"), "main\n");
});

test("QEA-40 QEA-162 S-53: resolution refresh preserves other staged blobs and runs no extra repository helpers", async t => {
  const f = await conflictedRepository(t);
  await writeFile(path.join(f.root, "other.txt"), "staged\n");
  await writeFile(path.join(f.root, "missing.txt"), "keep in index\n");
  await f.git("add", "other.txt", "missing.txt");
  const other = (await f.git("ls-files", "--stage", "other.txt", "missing.txt")).stdout;
  await writeFile(path.join(f.root, "other.txt"), "edited\n");
  await rm(path.join(f.root, "missing.txt"));
  const filterRan = path.join(f.directory, "filter-ran"), hookRan = path.join(f.directory, "hook-ran");
  const filter = path.join(f.directory, "filter.sh"), hooks = path.join(f.directory, "hooks");
  await writeFile(filter, `#!/bin/sh\nprintf 'filter\\n' >> "${filterRan}"\ncat\n`, { mode: 0o755 });
  await writeFile(path.join(f.root, ".git", "info", "attributes"), "other.txt filter=a=b\nnested/a.txt filter=a=b\n");
  await f.git("config", "filter.a=b.clean", filter);
  await f.git("config", "filter.a=b.required", "true");
  await mkdir(hooks);
  await writeFile(path.join(hooks, "post-index-change"), `#!/bin/sh\nprintf 'hook\\n' >> "${hookRan}"\n`, { mode: 0o755 });
  await f.git("config", "core.hooksPath", hooks);
  const conflict = await readConflictFile(f.workspace, "nested/a.txt");
  const prepared = await prepareGitOperation(f.workspace, conflict.revision, { action: "resolve", path: "nested/a.txt", content: "reviewed resolution\n" });
  await assert.rejects(readFile(filterRan), { code: "ENOENT" }, "preview and preparation do not execute the other file's clean filter");
  await prepared.execute();
  assert.equal((await f.git("ls-files", "--stage", "other.txt", "missing.txt")).stdout, other, "refresh cannot stage, remove or change unrelated entries");
  assert.equal(await readFile(path.join(f.root, "other.txt"), "utf8"), "edited\n");
  assert.equal((await f.git("show", ":nested/a.txt")).stdout, "reviewed resolution\n");
  await assert.rejects(readFile(filterRan), { code: "ENOENT" }, "resolution and index refresh run neither file's clean filter");
  // Batch 109-2: the resolved index replaces the live one through the platform's lock-and-rename (`publishIndex`), not a Git command, and
  // every Git command of the resolution runs on the scratch index without hooks, so no post-index-change runs at all.
  await assert.rejects(readFile(hookRan), { code: "ENOENT" }, "publishing the reviewed index invokes no repository hook");
});

test("F-hc2-21: a commit a hook refused has failed, whatever the hook did to the files; one cut off on the way surfaces EFFECT_RECONCILE_REQUIRED", { timeout: 60_000 }, async t => {
  const f = await isolatedRepository(t);
  const hooks = path.join(f.directory, "failing-hooks");
  await mkdir(hooks);
  const hook = (script: string) => writeFile(path.join(hooks, "pre-commit"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  await f.git("config", "core.hooksPath", hooks);
  await writeFile(path.join(f.root, "nested", "a.txt"), "changed\n");
  await f.git("add", "nested/a.txt");
  const commit = async () => prepareGitOperation(f.workspace, (await readGitSummary(f.workspace)).revision, { action: "commit", message: "Hook fails after dispatch" });
  await hook("echo tidied > nested/a.txt; git add nested/a.txt; echo not like this >&2; exit 1");
  await assert.rejects((await commit()).execute(), { code: "git.run_failed", text_key: "git.error.commit-refused", text_args: { why: "not like this" } });
  await hook("kill -9 $PPID");
  await assert.rejects((await commit()).execute(), uncertain("git.error.uncertain-commit"));
});

test("PR-09 / P0-09: readStatusOrDiff refuses credential files on both index and worktree sides", async t => {
  const f = await isolatedRepository(t);
  await writeFile(path.join(f.root, ".env"), "SECRET=1\n");
  await writeFile(path.join(f.root, "id_rsa"), "PRIVATE\n");
  await f.git("add", ".env");
  const ctx = workspaceContext(f.workspace);
  const indexDiff = await readStatusOrDiff(ctx, { kind: "diff", workspace_id: f.workspace.workspace_id, path: [".env"], side: "index" });
  assert.equal(indexDiff.outcome, "denied");
  const worktreeDiff = await readStatusOrDiff(ctx, { kind: "diff", workspace_id: f.workspace.workspace_id, path: ["id_rsa"], side: "worktree" });
  assert.equal(worktreeDiff.outcome, "denied");
});
