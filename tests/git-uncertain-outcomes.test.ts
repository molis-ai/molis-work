import assert from "node:assert/strict";
import { pageText } from "./fixtures/page-text.js";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentReviewRecoveryView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { gitActions, gitManifest, isRemoteGitOperationAction, type GitOperation, type GitRemoteOperation } from "@molis-ai/molis-work-plugin-git";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { openTestHome } from "./fixtures/test-home.js";

// Git operations that end without anybody knowing how, and the way out: the person sees how the folder and the remote stand
// and settles it, the folder is theirs again, and nothing is said to have happened or run a second time. What is known to have failed is no
// question at all. The repository, the review and its recovery are the product's; the remote is a folder beside it.

const GIT = gitManifest.plugin_uuid;
type Row = { request: { review_id: string; reference: { version: string } }; receipt?: { acknowledged?: { actor_id: string }; effect_settled: boolean } };

async function shop(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "git-uncertain-"));
  let s = await openTestHome(t, { homeDirectory: home });
  const stop = async () => { await s.close(); await s.host.close(); };
  t.after(async () => { await stop(); await rm(home, { recursive: true, force: true }); });
  const project = await s.createProject("Shop", [GIT]), api = `/projects/${encodeURIComponent(project.project_id)}/api`;
  const root = join(home, "shop"), bare = join(home, "remote.git");
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", root]); execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  for (const [key, value] of [["user.name", "F"], ["user.email", "f@example.test"], ["commit.gpgsign", "false"]] as const) git("config", key, value);
  await writeFile(join(root, "note.txt"), "one\n");
  git("add", "."); git("commit", "-q", "-m", "init"); git("remote", "add", "origin", bare); git("push", "-q", "-u", "origin", "main");
  const { workspace_id } = await setProjectDefaultFolder(s.web, project.project_id, root);
  const asPerson = async () => { const caller = { ...await s.host.localPersonContext(project.reference), locale: "zh" }; return bindActionClient(s.host.actionClient(project.reference), () => caller); };
  let actions = await asPerson();
  const hook = async (where: string, name: string, script: string) => { const file = join(where, "hooks", name); await writeFile(file, `#!/bin/sh\n${script}\n`); await chmod(file, 0o755); };
  /** Asks for an operation as the page does and approves it where the person does: how it ended, as Git's record says it. */
  const isRemoteOperation = (operation: GitOperation): operation is GitRemoteOperation => isRemoteGitOperationAction(operation.action);
  const run = async (operation: GitOperation) => {
    const { summary } = await actions.invoke(gitActions.summary, { workspace_id }), operation_id = randomUUID();
    const { review_id } = isRemoteOperation(operation)
      ? await actions.invoke(gitActions.prepareRemoteOperation, { workspace_id, operation_id, revision: summary!.revision, operation })
      : await actions.invoke(gitActions.prepareOperation, { workspace_id, operation_id, revision: summary!.revision, operation });
    const { reviews } = await s.web.get<{ reviews: Row[] }>(`${api}/agent/reviews?status=pending`);
    const { reference: { version } } = reviews.find(row => row.request.review_id === review_id)!.request;
    await s.web.post(`${api}/agent/reviews/decide`, { review_id, version, decision: "approve" }).catch(() => undefined);
    const now = async () => { const record = (await actions.invoke(gitActions.operations, { workspace_id, operation_id })).items[0]!; return { outcome: record.outcome, why: record.detail_text && "key" in record.detail_text ? record.detail_text.key : undefined }; };
    return { review_id, now, ...await now() };
  };
  const recovery = `${api}/agent/reviews/recovery`;
  /** What the platform's own card shows of it: how things stand, as the person reads it. */
  const look = async (review_id: string) => {
    const { view, html } = await s.web.get<{ view: AgentReviewRecoveryView; html: string }>(`${recovery}?review_id=${encodeURIComponent(review_id)}`);
    return { view, text: html.replace(/<[^>]*>/gu, " ").replace(/\s+/gu, " ") };
  };
  const settle = (review_id: string, action: "not-happened" | "acknowledge", view: AgentReviewRecoveryView) =>
    s.web.post<{ view: AgentReviewRecoveryView }>(recovery, { review_id, action, revision: view.observation!.revision });
  /** The way out where nobody can tell: the card says how it stands, the person goes on, and the next operation is asked and runs. */
  const goOn = async (asked: Awaited<ReturnType<typeof run>>, next: GitOperation = { action: "branch-create", name: `next-${randomUUID().slice(0, 6)}`, checkout: false }) => {
    assert.equal(asked.outcome, "unknown");
    await assert.rejects(run({ action: "branch-create", name: "held", checkout: false }), { code: "actions.conflict", text_key: "workbench.prologue.error.operation-busy" }, "until it is settled the folder is held");
    const { view, text } = await look(asked.review_id);
    assert.equal(view.can_acknowledge, true, JSON.stringify(view));
    const { view: after } = await settle(asked.review_id, "acknowledge", view);
    assert.ok(after.receipt.acknowledged?.at); assert.ok(after.receipt.effect_uncertain, "it is still not known"); assert.equal(after.receipt.effect_settled, false);
    assert.equal((await asked.now()).outcome, "unconfirmed");
    assert.equal((await run(next)).outcome, "succeeded");
    return { view, text };
  };
  /** Somebody else commits to the remote's branch. */
  const elsewhere = async (file: string) => {
    const other = join(home, `other-${randomUUID().slice(0, 6)}`);
    execFileSync("git", ["clone", "-q", bare, other]); await writeFile(join(other, file), "theirs\n");
    for (const args of [["add", "."], ["-c", "user.name=O", "-c", "user.email=o@example.test", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "theirs"], ["push", "-q", "origin", "main"]]) execFileSync("git", ["-C", other, ...args]);
  };
  /** A staging that waits for the person, and the same question asked of Git without the platform's check around it. */
  const stage = async () => (await actions.invoke(gitActions.prepareIndex, { workspace_id, operation_id: randomUUID(), action: "stage" })).review_id;
  const askDirectly = async (review_id: string) => {
    const record = (await actions.invoke(gitActions.operations, { workspace_id })).items.find(item => item.review_id === review_id)!;
    return JSON.stringify(await actions.invoke(gitActions.reconcileOperation, { workspace_id, review_id, operation_id: record.operation_id }));
  };
  const restart = async () => { await stop(); s = await openTestHome(t, { homeDirectory: home }); actions = await asPerson(); await actions.invoke(gitActions.summary, { workspace_id }); };
  const told = async () => (await s.web.get<{ notifications: { items: { channel_id: string }[] } }>(`${api}/attention`)).notifications.items.filter(one => one.channel_id === "push-failed").length;
  return { elsewhere, stage, askDirectly, home, root, bare, git, write: (name: string, text: string) => writeFile(join(root, name), text), commit: (message: string) => { git("commit", "-q", "--allow-empty", "-m", message); },
    hook: (name: string, script: string) => hook(join(root, ".git"), name, script), remoteHook: (name: string, script: string) => hook(bare, name, script), run, look, settle, goOn, restart, told };
}
/** The program that runs the hook, and in a remote's hook the push that reached it, is gone before it can say how it went. */
const DIES = "kill -9 $PPID", PUSH_DIES = 'kill -9 "$(ps -o ppid= -p $PPID | tr -d " ")"';

test("what is known to have failed says so and holds nothing: a hook's refusal, a pull that reaches nobody, a hook that commits more, a branch that switched anyway", { timeout: 240_000 }, async t => {
  const s = await shop(t);
  await s.write("note.txt", "two\n"); s.git("add", "note.txt");
  await s.hook("pre-commit", "echo reworded > note.txt; echo no >&2; exit 1");
  const refused = await s.run({ action: "commit", message: "two" });
  assert.deepEqual([refused.outcome, refused.why], ["failed", "git.error.commit-refused"]);
  s.git("checkout", "-q", "--", "note.txt"); await s.hook("pre-commit", "exit 0");
  assert.equal((await s.run({ action: "commit", message: "two" })).outcome, "succeeded", "it can be asked again at once");

  s.git("remote", "set-url", "origin", join(s.home, "nowhere.git"));
  const pulled = await s.run({ action: "pull" });
  assert.deepEqual([pulled.outcome, pulled.why], ["failed", "git.error.pull-refused"]);
  s.git("remote", "set-url", "origin", s.bare);

  // Both sides moved, and a file nobody keeps is in the way: the pull fetched, and merged nothing.
  await s.elsewhere("theirs.txt");
  s.git("fetch", "-q"); s.git("branch", "-q", "theirs", "origin/main");
  await s.write("theirs.txt", "mine, not kept yet\n");
  const inTheWay = await s.run({ action: "merge", branch: "theirs" });
  assert.deepEqual([inTheWay.outcome, inTheWay.why], ["failed", "git.error.merge-refused"]);
  await rm(join(s.root, "theirs.txt"));
  await s.hook("pre-merge-commit", "echo not yet >&2; exit 1");
  const waiting = await s.run({ action: "merge", branch: "theirs" });
  assert.deepEqual([waiting.outcome, waiting.why], ["failed", "git.error.merge-uncommitted"], "it waits for the person, who can give it up");
  assert.equal((await s.run({ action: "merge-abort" })).outcome, "succeeded");
  await rm(join(s.root, ".git", "hooks", "pre-merge-commit")); assert.equal((await s.run({ action: "pull" })).outcome, "succeeded");

  await s.hook("post-checkout", "exit 2");
  const switched = await s.run({ action: "branch-switch", name: "theirs" });
  assert.deepEqual([switched.outcome, s.git("branch", "--show-current")], ["succeeded", "theirs"]);
  await rm(join(s.root, ".git", "hooks", "post-checkout"));

  s.git("switch", "-q", "main"); await s.write("note.txt", "three\n"); await s.write("extra.txt", "extra\n"); await s.hook("pre-commit", "git add -A");
  const before = s.git("ls-remote", "origin", "refs/heads/main");
  const more = await s.run({ action: "commit-push", paths: ["note.txt"], message: "three", remote: "origin" });
  assert.deepEqual([more.outcome, more.why], ["failed", "git.error.commit-files.more"]);
  assert.equal(s.git("ls-remote", "origin", "refs/heads/main"), before);
  await s.hook("pre-commit", "exit 0");
  assert.equal((await s.run({ action: "push", remote: "origin", set_upstream: false })).outcome, "succeeded");
});

test("a push that landed as the connection was lost: the card says where the remote is, and going on takes the notification down", { timeout: 240_000 }, async t => {
  const s = await shop(t);
  s.commit("mine"); await s.remoteHook("post-receive", PUSH_DIES);
  const push = await s.run({ action: "push", remote: "origin", set_upstream: false });
  assert.equal(push.outcome, "unknown");
  for (const end = Date.now() + 30_000; await s.told() !== 1;) { assert.ok(Date.now() < end, "told once"); await new Promise(resolve => setTimeout(resolve, 100)); }
  const { view, text } = await s.goOn(push);
  assert.deepEqual([view.observation!.matches_before, view.observation!.matches_after, view.can_confirm_not_happened], [false, true, false]);
  assert.match(text, new RegExp(`origin 上的「main」 位于 ${s.git("rev-parse", "HEAD").slice(0, 8)}（即本次要推送的提交）`, "u"));
  for (const end = Date.now() + 30_000; await s.told() !== 0;) { assert.ok(Date.now() < end, "taken down"); await new Promise(resolve => setTimeout(resolve, 100)); }
});

test("a push that never left: the remote is where it was, so it can be settled as not happened, also after a restart", { timeout: 240_000 }, async t => {
  const s = await shop(t);
  s.commit("mine"); await s.hook("pre-push", DIES);
  const push = await s.run({ action: "push", remote: "origin", set_upstream: false });
  assert.equal(push.outcome, "unknown");
  await s.restart();
  const { view, text } = await s.look(push.review_id);
  assert.deepEqual([view.observation!.matches_before, view.can_confirm_not_happened, view.can_acknowledge], [true, true, true]);
  assert.match(text, /与推送前本机记录一致/u);
  assert.match(await s.askDirectly(push.review_id), /git\.standing\.remote\.unread/u, "a remote is asked only by the platform's own check");
  await s.settle(push.review_id, "not-happened", view);
  assert.equal((await push.now()).outcome, "failed");
  await s.hook("pre-push", "exit 0");
  assert.equal((await s.run({ action: "push", remote: "origin", set_upstream: false })).outcome, "succeeded");
});

test("several addresses, or a remote that does not answer: the card says what was not asked, claims nothing, and the person can still go on", { timeout: 240_000 }, async t => {
  const s = await shop(t), second = join(s.home, "second.git");
  execFileSync("git", ["init", "-q", "--bare", second]); await writeFile(join(second, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  s.git("config", "--add", "remote.origin.pushurl", s.bare); s.git("config", "--add", "remote.origin.pushurl", second);
  s.commit("mine");
  const several = await s.goOn(await s.run({ action: "push", remote: "origin", set_upstream: false }));
  assert.deepEqual([several.view.observation!.matches_before, several.view.observation!.matches_after], [false, false]);
  assert.ok(several.text.includes(pageText("zh", "git")("git.standing.remote.several", { name: "origin", count: 2 })));

  s.git("config", "--unset-all", "remote.origin.pushurl"); s.commit("more"); await s.hook("pre-push", DIES);
  const lost = await s.run({ action: "push", remote: "origin", set_upstream: false });
  await s.hook("pre-push", "exit 0"); s.git("remote", "set-url", "origin", join(s.home, "nowhere.git"));
  const unread = await s.goOn(lost);
  assert.equal(unread.view.can_confirm_not_happened, false, "a remote that was not asked proves nothing");
  const remote = pageText("zh", "git")("git.standing.remote.unread", { name: "origin", branch: "main" });
  assert.ok(unread.text.includes(remote), "show which remote and branch still need verification");
});

test("a commit and a new branch cut off on the way are each shown as they stand and let go of the folder", { timeout: 300_000 }, async t => {
  const s = await shop(t), base = s.git("rev-parse", "--short=8", "HEAD");
  await s.write("note.txt", "two\n"); s.git("add", "note.txt"); await s.hook("post-commit", DIES);
  const commit = await s.goOn(await s.run({ action: "commit", message: "two" }));
  assert.equal(commit.view.observation!.matches_after, true); assert.match(commit.text, new RegExp(`最近一次提交 \\w+ two 操作开始时的提交 ${base}`, "u"));
  await rm(join(s.root, ".git", "hooks", "post-commit"));

  await s.hook("post-checkout", DIES);
  const created = await s.run({ action: "branch-create", name: "side", checkout: true });
  assert.equal(created.outcome, "unknown");
  await rm(join(s.root, ".git", "hooks", "post-checkout")); const branch = await s.goOn(created);
  assert.equal(branch.view.observation!.matches_after, true); assert.match(branch.text, /当前分支 side/u);
});

test("a merge cut off before its commit, and a pull cut off after it, are shown as they stand and let go of the folder", { timeout: 240_000 }, async t => {
  const s = await shop(t);
  s.git("switch", "-q", "-c", "side"); s.commit("side"); s.git("switch", "-q", "main"); s.commit("main");

  await s.hook("commit-msg", DIES);
  const merge = await s.goOn(await s.run({ action: "merge", branch: "side" }), { action: "merge-abort" });
  assert.equal(merge.view.observation!.matches_after, false); assert.match(merge.text, /合并进行中，剩余 0 个冲突文件/u);
  await rm(join(s.root, ".git", "hooks", "commit-msg"));

  s.git("push", "-q", "origin", "main"); await s.elsewhere("theirs.txt"); await s.hook("post-merge", DIES);
  const pull = await s.goOn(await s.run({ action: "pull" }));
  assert.equal(pull.view.observation!.matches_after, true);
});

test("only what the person saw is settled: a folder that moved since is looked at again, and what they settled stays so after a restart", { timeout: 240_000 }, async t => {
  const s = await shop(t);
  s.commit("mine"); await s.hook("pre-push", DIES);
  const push = await s.run({ action: "push", remote: "origin", set_upstream: false }), { view } = await s.look(push.review_id);
  await s.write("note.txt", "moved\n");
  await assert.rejects(s.settle(push.review_id, "acknowledge", view), {
    status: 409, message: pageText("zh")("workbench.agent-review.acknowledge-changed"),
  });
  assert.equal((await push.now()).outcome, "unknown");
  await s.settle(push.review_id, "acknowledge", (await s.look(push.review_id)).view);
  await s.restart();
  assert.equal((await push.now()).outcome, "unconfirmed");
  await s.hook("pre-push", "exit 0"); s.git("checkout", "-q", "--", "note.txt");
  assert.equal((await s.run({ action: "push", remote: "origin", set_upstream: false })).outcome, "succeeded");
});

test("a large resolution stopped between the staging area and the file still has a way out, and a locked staging area is said on the card", { timeout: 240_000 }, async t => {
  const s = await shop(t), folder = join(s.root, "docs"), file = join(folder, "long.txt"), long = (word: string) => `${word}\n${"x".repeat(300 * 1024)}\n`;
  await mkdir(folder); await writeFile(file, long("base")); s.git("add", "."); s.git("commit", "-q", "-m", "long");
  s.git("switch", "-q", "-c", "side"); await writeFile(file, long("side")); s.git("commit", "-q", "-am", "side");
  s.git("switch", "-q", "main"); await writeFile(file, long("main")); s.git("commit", "-q", "-am", "main");
  assert.throws(() => s.git("merge", "side"), { status: 1 });
  await chmod(file, 0o444); await chmod(folder, 0o555);
  t.after(() => chmod(folder, 0o755).catch(() => undefined));
  const resolve = await s.run({ action: "resolve", path: "docs/long.txt", content: long("both") });
  assert.equal(resolve.outcome, "unknown");
  const { view, text } = await s.look(resolve.review_id);
  assert.equal(view.can_acknowledge, true, JSON.stringify(view)); assert.match(text, /合并进行中/u);
  await s.settle(resolve.review_id, "acknowledge", view);
  assert.equal((await resolve.now()).outcome, "unconfirmed");

  await chmod(folder, 0o755); await chmod(file, 0o644); s.git("reset", "-q", "--hard");
  await s.write("note.txt", "staged\n");
  const staging = await s.stage();
  await writeFile(join(s.root, ".git", "index.lock"), "");
  const locked = await s.look(staging);
  assert.ok(locked.view.observation, "how the folder stands is said although nothing can be compared"); assert.match(locked.text, /暂存区处于锁定状态/u);
  await rm(join(s.root, ".git", "index.lock"));
});
