import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, stat, realpath, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { readCommits, readStatusOrDiff, type WorkspaceGitQuery } from "@molis-ai/molis-work-plugin-git";
import type { ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { testReadContext, testVcs } from "./fixtures/test-vcs.js";
const exec = promisify(execFile);

// The repository read moved from the Host into the Git plugin (batch 109-2); each read here runs over a stand-in executor whose
// project folders are the ones the call names, as the platform answers a project's folders.
async function readWorkspaceGit(query: Extract<WorkspaceGitQuery, { kind: "status" | "diff" }>, workspaces: readonly ProjectWorkspaceRef[]) {
  const folders = Object.fromEntries(workspaces.map(workspace => [workspace.workspace_id, workspace.canonical_path])), vcs = testVcs({ folders });
  try { return await readStatusOrDiff(testReadContext(vcs, folders), query); } finally { vcs.close(); }
}

test("Git diffs freeze executable mode even when file text is unchanged, and respect core.filemode", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "git-read-mode-")));
  const git = (...args: string[]) => exec("git", args, { cwd: root });
  const workspaces = [{ workspace_id: "w", canonical_path: root, realpath_verified: true }] as ProjectWorkspaceRef[];
  const read = (side: "index" | "worktree") => readWorkspaceGit({ workspace_id: "w", kind: "diff", path: ["script"], side }, workspaces);
  try {
    await git("init", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
    await git("config", "core.filemode", "true");
    await writeFile(path.join(root, "script"), "echo hello\n", { mode: 0o644 }); await git("add", "."); await git("commit", "-m", "base");
    await chmod(path.join(root, "script"), 0o755);
    const working = await read("worktree"); assert.equal(working.outcome, "diff");
    if (working.outcome !== "diff") return;
    assert.equal(working.before, working.after); assert.equal(working.before_mode, "100644"); assert.equal(working.after_mode, "100755");
    await git("add", "script"); const staged = await read("index"); assert.equal(staged.outcome, "diff");
    if (staged.outcome !== "diff") return;
    assert.equal(staged.before_mode, "100644"); assert.equal(staged.after_mode, "100755");
    await chmod(path.join(root, "script"), 0o644);
    const unstaged = await read("worktree"); assert.equal(unstaged.outcome, "diff");
    if (unstaged.outcome !== "diff") return;
    assert.equal(unstaged.before_mode, "100755"); assert.equal(unstaged.after_mode, "100644");
    await git("config", "core.filemode", "false"); await writeFile(path.join(root, "script"), "echo changed\n");
    const ignored = await read("worktree"); assert.equal(ignored.outcome, "diff");
    if (ignored.outcome === "diff") assert.equal(ignored.after_mode, "100755", "ignored disk chmod must not be presented as a Git mode change");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Git reads distinguish HEAD/index/worktree, preserve exact text and never refresh the index or run hooks", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "git-read-")));
  const git = (...args: string[]) => exec("git", args, { cwd: root });
  const workspaces = [{ workspace_id: "w", canonical_path: root, realpath_verified: true }] as ProjectWorkspaceRef[];
  const diff = (name: string, side: "index" | "worktree") => readWorkspaceGit({ workspace_id: "w", kind: "diff", path: [name], side }, workspaces);
  try {
    await git("init", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
    const name = ":(glob)*.txt";
    await writeFile(path.join(root, name), "\uFEFF旧版🙂\r\n"); await writeFile(path.join(root, "old.txt"), "rename body\n");
    await writeFile(path.join(root, "deleted.txt"), "gone\n");
    await git("add", "."); await git("commit", "-m", "base");
    await writeFile(path.join(root, name), "\uFEFF暂存🌲\r\n"); await git("--literal-pathspecs", "add", "--", name);
    await writeFile(path.join(root, name), "\uFEFF工作区🌳\r\n");
    await git("mv", "old.txt", "新 文件.txt"); await git("rm", "deleted.txt");
    const marker = path.join(root, "hook-ran");
    await writeFile(path.join(root, "monitor.sh"), '#!/bin/sh\ntouch "'+marker+'"\n', { mode: 0o755 });
    await git("config", "core.fsmonitor", path.join(root, "monitor.sh"));
    await writeFile(path.join(root, ".gitattributes"), "*.txt filter=fixture\n");
    await git("config", "filter.fixture.clean", path.join(root, "monitor.sh"));
    await git("config", "filter.fixture.required", "true");
    const indexPath = path.join(root, ".git", "index"), indexBefore = await readFile(indexPath), mtime = (await stat(indexPath)).mtimeMs;
    const status = await readWorkspaceGit({ kind: "status", workspace_id: "w" }, workspaces);
    assert.equal(status.outcome, "status"); if (status.outcome !== "status") return;
    assert.match(status.porcelain, /MM :\(glob\)\*\.txt/); assert.match(status.head_commit!, /^[a-f0-9]{40,64}$/);
    const staged = await diff(name, "index"), working = await diff(name, "worktree");
    assert.equal(staged.outcome, "diff"); assert.equal(working.outcome, "diff");
    if (staged.outcome !== "diff" || working.outcome !== "diff") return;
    assert.equal(staged.before, "\uFEFF旧版🙂\r\n"); assert.equal(staged.after, "\uFEFF暂存🌲\r\n");
    assert.equal(working.before, staged.after); assert.equal(working.after, "\uFEFF工作区🌳\r\n");
    assert.notEqual(staged.revision, working.revision);
    const rename = await diff("新 文件.txt", "index"); assert.equal(rename.outcome, "diff");
    if (rename.outcome === "diff") { assert.deepEqual(rename.previous_path, ["old.txt"]); assert.equal(rename.before, rename.after); }
    const removed = await diff("deleted.txt", "index"); assert.equal(removed.outcome, "diff");
    if (removed.outcome === "diff") { assert.equal(removed.before_exists, true); assert.equal(removed.after_exists, false); }
    assert.deepEqual(await readFile(indexPath), indexBefore); assert.equal((await stat(indexPath)).mtimeMs, mtime);
    await assert.rejects(stat(marker), { code: "ENOENT" });
    await mkdir(path.join(root, "nested"));
    // A subfolder of a repository is no repository of its own: the executor never looks above it (GIT_CEILING_DIRECTORIES, batch 109-2), so
    // the parent is never read and the answer is the calm "not a repository" rather than a refusal of the folder.
    assert.equal((await readWorkspaceGit({ workspace_id: "nested", kind: "status" }, [{ ...workspaces[0]!, workspace_id: "nested", canonical_path: path.join(root, "nested") }])).outcome, "not-a-repository");
    assert.equal((await readWorkspaceGit({ workspace_id: "w", kind: "status" }, [])).outcome, "denied");
    await writeFile(path.join(root, "binary"), Buffer.from([0, 255])); assert.equal((await diff("binary", "worktree")).outcome, "binary");
    const longText = "x".repeat(256 * 1024) + "尾";
    await writeFile(path.join(root, "large"), longText);
    const largeDiff = await diff("large", "worktree");
    assert.equal(largeDiff.outcome, "diff");
    assert.equal(largeDiff.after, longText);
    await symlink("/etc/hosts", path.join(root, "link")); assert.equal((await diff("link", "worktree")).outcome, "denied");
    assert.equal((await diff("missing", "index")).outcome, "missing");
    // A path climbing out of the folder is a malformed request, refused with the path contract's own code (batch 109-2: the plugin reads
    // through the platform's action contracts, which raise it).
    await assert.rejects(diff("../escape", "worktree"), { code: "work.workspace.invalid_path" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Git reads support unborn/detached heads and report merge conflicts without inventing a normal diff", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "git-read-states-")));
  const git = (...args: string[]) => exec("git", args, { cwd: root });
  const workspaces = [{ workspace_id: "w", canonical_path: root, realpath_verified: true }] as ProjectWorkspaceRef[];
  const read = (side: "index" | "worktree") => readWorkspaceGit({ workspace_id: "w", kind: "diff", path: ["note"], side }, workspaces);
  try {
    assert.equal((await readWorkspaceGit({ workspace_id: "w", kind: "status" }, workspaces)).outcome, "not-a-repository");
    await git("init", "-b", "main"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
    await writeFile(path.join(root, "note"), "base\n"); await git("add", "note");
    const unborn = await read("index"); assert.equal(unborn.outcome, "diff"); if (unborn.outcome === "diff") assert.equal(unborn.before_exists, false);
    await git("commit", "-m", "base"); await git("checkout", "-b", "other");
    await writeFile(path.join(root, "note"), "other\n"); await git("commit", "-am", "other"); await git("checkout", "main");
    await writeFile(path.join(root, "note"), "main\n"); await git("commit", "-am", "main");
    await assert.rejects(git("merge", "other"), { code: 1 }); assert.equal((await read("worktree")).outcome, "conflict");
    await git("merge", "--abort"); await git("checkout", "--detach");
    const detached = await readWorkspaceGit({ workspace_id: "w", kind: "status" }, workspaces);
    assert.equal(detached.outcome, "status"); if (detached.outcome === "status") { assert.match(detached.porcelain, /HEAD \(no branch\)/); assert.ok(detached.head_commit); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

// 134-5: what a round's branch gained while the round ran. A separate worktree's branch grows round by round, so the count starts at the commit
// it stood at when the round began, never at the commit the worktree was made from.
test("Git counts what a branch gained since a commit of its own, in the folder and in a separate worktree, and says nothing it cannot", async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "git-read-commits-"))), tree = root + "-tree", folders = { w: root };
  const git = (cwd: string, ...args: string[]) => exec("git", args, { cwd }), at = async (cwd: string) => (await git(cwd, "rev-parse", "HEAD")).stdout.trim();
  const commit = async (cwd: string, subject: string) => { await writeFile(path.join(cwd, "a.txt"), subject); await git(cwd, "add", "."); await git(cwd, "commit", "-m", subject); return at(cwd); };
  const read = async (more: { branch?: string; since?: string; as_of?: string } = {}) => { const vcs = testVcs({ folders }); try { return await readCommits(testReadContext(vcs, folders), { workspace_id: "w", kind: "commits", ...more }); } finally { vcs.close(); } };
  try {
    await git(root, "init", "-b", "main"); await git(root, "config", "user.name", "Fixture"); await git(root, "config", "user.email", "fixture@example.invalid");
    assert.deepEqual(await read(), { outcome: "commits", branch: "main", head_commit: null }, "a branch with no commit yet");
    const base = await commit(root, "base");
    assert.deepEqual(await read({ since: base }), { outcome: "commits", branch: "main", head_commit: base, gained: { count: 0, commits: [] } });
    // Two rounds in a separate worktree, one commit each: each gained one.
    await git(root, "worktree", "add", "-b", "molis/tree", tree);
    const first = await commit(tree, "第一轮: 修 <草稿>"), second = await commit(tree, "第二轮");
    assert.deepEqual(await read({ branch: "molis/tree", since: first }), { outcome: "commits", branch: "molis/tree", head_commit: second, gained: { count: 1, commits: [{ commit: second, subject: "第二轮" }] } });
    assert.deepEqual((await read({ branch: "molis/tree", since: base })).gained, { count: 2, commits: [{ commit: second, subject: "第二轮" }, { commit: first, subject: "第一轮: 修 <草稿>" }] });
    assert.equal((await read()).head_commit, base, "the folder itself did not move");
    // As it stood at a moment, by when its commits were made: for a round looked at only after it had committed.
    const made = async (when: string, ...args: string[]) => { await exec("git", args, { cwd: root, env: { ...process.env, GIT_COMMITTER_DATE: when } }); return at(root); };
    await git(root, "checkout", "-b", "dated", base);
    const early = await made("2031-01-01T10:00:00Z", "commit", "--allow-empty", "-m", "early");
    const late = await made("2031-01-01T10:00:05Z", "commit", "--allow-empty", "-m", "late"), latest = await made("2031-01-01T10:00:09Z", "commit", "--allow-empty", "-m", "latest");
    assert.deepEqual([(await read({ as_of: "2031-01-01T10:00:00.500Z" })).head_commit, (await read({ as_of: "2031-01-01T10:00:10Z" })).head_commit, (await read({ as_of: "2001-01-01T00:00:00Z" })).head_commit], [early, latest, null]);
    // And what it had gained by then: nothing of what came after.
    assert.deepEqual([(await read({ since: early, as_of: "2031-01-01T10:00:06Z" })).gained, (await read({ since: early, as_of: "2031-01-01T10:00:01Z" })).gained], [{ count: 1, commits: [{ commit: late, subject: "late" }] }, { count: 0, commits: [] }]);
    await git(root, "checkout", "main");
    // More than are named: all are counted, the newest are told.
    for (let n = 0; n < 22; n++) await git(root, "commit", "--allow-empty", "-m", "n" + n);
    const many = (await read({ since: base })).gained!;
    assert.deepEqual([many.count, many.commits.length, many.commits[0]!.subject], [22, 20, "n21"]);
    // A merge brings what the other side made, and none of what was there before the round, however the two lines meet.
    const start = await at(root); await git(root, "checkout", "-b", "side", base);
    const one = await commit(root, "side one"), two = await commit(root, "side two"); await git(root, "checkout", "main"); await git(root, "merge", "--no-ff", "-X", "ours", "-m", "merge side", "side");
    const merged = await at(root), gained = (await read({ since: start })).gained!;
    assert.deepEqual([gained.count, gained.commits.map(row => row.commit)], [3, [merged, two, one]]);
    // Both sides moved since: which of them is new past the merge is not on record, so the rest is only counted.
    const both = (await read({ since: base })).gained!;
    assert.deepEqual([both.count, both.commits.map(row => row.commit)], [25, [merged]]);
    // A history written anew, or a commit of another line, is not a number.
    const before = await at(root); await git(root, "commit", "--amend", "--allow-empty", "-m", "rewritten");
    assert.equal((await read({ since: before })).gained, undefined);
    assert.equal((await read({ since: second })).gained, undefined);
    assert.equal((await read({ since: "f".repeat(40) })).gained, undefined, "a commit that is gone");
    await git(root, "checkout", "--detach");
    assert.equal((await read()).branch, null);
    assert.deepEqual(await read({ branch: "gone", since: base }), { outcome: "commits", branch: "gone", head_commit: null });
  } finally { await rm(root, { recursive: true, force: true }); await rm(tree, { recursive: true, force: true }); }
});
