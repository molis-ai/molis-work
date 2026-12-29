import assert from "node:assert/strict";
import { pageText } from "./fixtures/page-text.js";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { PLUGIN_INSTALL_PERMISSIONS, pluginControlActions } from "@molis-ai/molis-work-app-local-host/testing";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import type { PersonNotification, PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import { gitActions, gitManifest, isRemoteGitOperationAction, type GitOperation, type GitRemoteOperation } from "@molis-ai/molis-work-plugin-git";
import { readBranchId } from "../plugins/native/git/dist/changes.js";
import { pushProblem } from "../plugins/native/git/dist/push-notices.js";
import { projectInstallation } from "./fixtures/installed-package-host.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { openTestHome } from "./fixtures/test-home.js";

// 125-3a · 「推送没成」: a push the person approved that did not go through is told once, in Git's own words, and is taken down when the branch was
// pushed after all or is gone. The repository, the review and the event are the product's; the remote is a folder beside it.

const GIT = gitManifest.plugin_uuid;

type Told = PersonNotification & { readonly text: { readonly literal: string }; readonly detail: { readonly literal: string } };

/** A project whose folder is a repository with `main` on a remote, the person's own calls on Git's page, and their notifications. */
async function pushShop(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "git-push-notices-"));
  let s = await openTestHome(t, { homeDirectory: home });
  const stop = async () => { await s.close(); await s.host.close(); };
  t.after(async () => { await stop(); await rm(home, { recursive: true, force: true }); });
  const project = await s.createProject("Shop", [GIT]), api = `/projects/${encodeURIComponent(project.project_id)}/api`;
  const root = join(home, "shop"), bare = join(home, "remote.git"), hooks = join(root, ".git", "hooks");
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", root]); execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  for (const [key, value] of [["user.name", "F"], ["user.email", "f@example.test"], ["commit.gpgsign", "false"]] as const) git("config", key, value);
  await writeFile(join(root, "note.txt"), "one\n");
  git("add", "."); git("commit", "-q", "-m", "init"); git("remote", "add", "origin", bare); git("push", "-q", "-u", "origin", "main");
  const { workspace_id } = await setProjectDefaultFolder(s.web, project.project_id, root);
  const asPerson = async () => { const caller = { ...await s.host.localPersonContext(project.reference), locale: "zh" }; return bindActionClient(s.host.actionClient(project.reference), () => caller); };
  let actions = await asPerson();
  const commit = (message: string) => { git("commit", "-q", "--allow-empty", "-m", message); };
  /** Asks for an operation as the page does and approves it where the person does. Answers what Git's record says of it. */
  const isRemoteOperation = (operation: GitOperation): operation is GitRemoteOperation => isRemoteGitOperationAction(operation.action);
  const run = async (operation: GitOperation, meanwhile?: () => void) => {
    const { summary } = await actions.invoke(gitActions.summary, { workspace_id }), operation_id = randomUUID();
    const { review_id } = isRemoteOperation(operation)
      ? await actions.invoke(gitActions.prepareRemoteOperation, { workspace_id, operation_id, revision: summary!.revision, operation })
      : await actions.invoke(gitActions.prepareOperation, { workspace_id, operation_id, revision: summary!.revision, operation });
    const { reviews } = await s.web.get<{ reviews: { request: { review_id: string; reference: { version: string } } }[] }>(`${api}/agent/reviews?status=pending`);
    const { reference: { version } } = reviews.find(row => row.request.review_id === review_id)!.request;
    meanwhile?.();
    // An operation that does not go through answers its refusal here; how it ended is read from the record.
    await s.web.post(`${api}/agent/reviews/decide`, { review_id, version, decision: "approve" }).catch(() => undefined);
    return (await actions.invoke(gitActions.operations, { workspace_id, operation_id })).items[0]!.outcome;
  };
  const push = (meanwhile?: () => void) => run({ action: "push", remote: "origin", set_upstream: false }, meanwhile);
  /** As the workbench reads them. */
  const told = async () => (await s.web.get<{ notifications: PersonNotifications }>(`${api}/attention`)).notifications.items.filter((one): one is Told => one.channel_id === "push-failed");
  /** The Host says that an operation ended after it has answered, and what follows reads the repository: the list is asked until it is as expected. */
  const listed = async (count: number, other: (one: Told) => boolean = () => true) => {
    for (const end = Date.now() + 60_000;;) {
      const items = await told();
      if (items.length === count && items.every(other)) return items;
      assert.ok(Date.now() < end, `${count} notifications of Git, not ${JSON.stringify(items)}`);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  };
  /** Somebody else pushes to the same branch. */
  const elsewhere = () => {
    const other = join(home, `other-${randomUUID().slice(0, 6)}`);
    execFileSync("git", ["clone", "-q", bare, other]);
    execFileSync("git", ["-C", other, "-c", "user.name=O", "-c", "user.email=o@example.test", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "theirs"]);
    execFileSync("git", ["-C", other, "push", "-q", "origin", "main"]);
  };
  const hook = async (name: string, script: string) => { await writeFile(join(hooks, name), `#!/bin/sh\n${script}\n`); await chmod(join(hooks, name), 0o755); };
  /** The computer's next start: the same Home, served by another Host, and the project opened in it. */
  const restart = async () => {
    await stop();
    s = await openTestHome(t, { homeDirectory: home }); actions = await asPerson();
    await actions.invoke(gitActions.summary, { workspace_id });
  };
  /** The person switches Git off in the project and on again, with each check of their authority slow: Git has long started when the project's switch is written. */
  const offAndOn = async (whileOff: () => void) => {
    const trust = `${api}/plugin-trust`, row = async () => (await s.web.get<{ plugins: ProjectPluginInstalledView[] }>(`${trust}/overview`)).plugins.find(one => one.plugin_id === GIT)!;
    assert.equal((await s.web.post<{ state: string }>(`${trust}/installed/disable`, { plugin_id: GIT })).state, "disabled");
    whileOff();
    const { state } = await s.host.actionClient(project.reference).invoke({ ...await s.host.localPersonContext(project.reference), permissions: PLUGIN_INSTALL_PERMISSIONS,
      user_action: { source: "management", conversation_ref: "enable:slowly", message_ref: "enable:press" }, validate_authority: () => new Promise(resolve => setTimeout(resolve, 50)) },
      pluginControlActions.enable, { plugin_id: GIT, expected_installation: projectInstallation(await row()) }) as { state: string };
    assert.equal(state, "running");
  };
  return { offAndOn, home, root, bare, git, workspace_id, follow: (operation_id: string) => actions.invoke(gitActions.pushesFollow, { operation: { kind: "git-operation", operation_id } }), commit, run, push, told, listed, elsewhere, hook, restart };
}

test("a push the remote refuses is told once with the branch and why, a newer try takes its place, and a push that lands takes it down", { timeout: 180_000 }, async t => {
  const s = await pushShop(t);
  s.commit("mine"); s.elsewhere();
  assert.equal(await s.push(), "failed", "Git says it was refused: the folder is free for the next try");
  const [notice] = await s.listed(1);
  assert.deepEqual([notice!.channel_id, notice!.level, notice!.waits, notice!.unseen, notice!.text.literal], ["push-failed", "gentle", undefined, true, "「main」推送失败"]);
  assert.equal(notice!.detail.literal, "origin 上的「main」包含本机没有的新提交，请先拉取再推送。");
  assert.deepEqual([notice!.open?.surface, notice!.open?.title, readBranchId(notice!.open!.id!)], [GIT, "main", { workspace_id: s.workspace_id, branch: "main" }]);

  // The same commit, refused the same way again: that is news again, and there is still one.
  assert.equal(await s.push(), "failed");
  const [again] = await s.listed(1, one => one.notification_id !== notice!.notification_id);
  assert.equal(again!.unseen, true);

  s.git("pull", "-q", "--no-rebase", "--no-edit", "origin", "main");
  assert.equal(await s.push(), "succeeded");
  await s.listed(0);
});

test("what did not go through is told in Git's words, never in what a program printed", { timeout: 180_000 }, async t => {
  const s = await pushShop(t);
  await s.hook("pre-commit", "echo SECRET-LINE >&2; exit 1");
  await writeFile(join(s.root, "note.txt"), "fixed\n");
  await s.run({ action: "commit-push", paths: ["note.txt"], message: "fix", remote: "origin" });
  const [refused] = await s.listed(1);
  assert.deepEqual([refused!.text.literal, refused!.detail.literal], ["「main」推送失败", "提交未通过仓库检查，因此未提交也未推送。"]);

  await s.hook("pre-commit", "exit 0"); await s.hook("pre-push", "echo SECRET-LINE >&2; exit 1");
  await s.run({ action: "commit-push", paths: ["note.txt"], message: "fix", remote: "origin" });
  const [stopped] = await s.listed(1, one => one.notification_id !== refused!.notification_id);
  assert.equal(stopped!.detail.literal, pageText("zh", "git")("git.error.push.stopped"));
  assert.doesNotMatch(JSON.stringify([refused, stopped]), /SECRET-LINE/u);

  // The branch moved while the card waited: the card the person has just pressed says why nothing ran, and the Host sends no event for it.
  await s.hook("pre-push", "exit 0");
  assert.equal(await s.push(() => s.commit("in between")), "failed");
  assert.deepEqual((await s.told()).map(one => one.notification_id), [stopped!.notification_id]);
});

test("a branch pushed in a terminal, or deleted, is no longer told as not pushed: looked at after the next operation, and as Git starts", { timeout: 180_000 }, async t => {
  const s = await pushShop(t), refuse = () => s.hook("pre-push", "exit 1"), accept = () => s.hook("pre-push", "exit 0"), other = (name: string) => s.run({ action: "branch-create", name, checkout: false });
  await refuse(); s.commit("one"); await s.push();
  const [first] = await s.listed(1);
  assert.equal(await other("aside"), "succeeded");
  assert.equal((await s.listed(1))[0]!.notification_id, first!.notification_id, "nothing about the branch changed");
  await accept(); s.git("push", "-q", "origin", "main");
  assert.equal(await other("aside-2"), "succeeded");
  await s.listed(0);

  await refuse(); s.git("switch", "-q", "-c", "short"); s.commit("two"); await s.push();
  await s.listed(1);
  s.git("switch", "-q", "main"); s.git("branch", "-q", "-D", "short");
  await s.restart();
  await s.listed(0);
});

test("a branch pushed in a terminal while Git is switched off in the project is no longer told as not pushed once Git is on again", { timeout: 180_000 }, async t => {
  const s = await pushShop(t);
  await s.hook("pre-push", "exit 1"); s.commit("mine"); await s.push();
  const [notice] = await s.listed(1);
  // Still not pushed, it shows again as soon as Git is on: only what Git looks at as it starts takes it down below.
  await s.offAndOn(() => undefined);
  assert.deepEqual((await s.told()).map(one => one.notification_id), [notice!.notification_id]);
  await s.hook("pre-push", "exit 0");
  await s.offAndOn(() => s.git("push", "-q", "origin", "main"));
  await s.listed(0);
});

test("a push that lands tells nothing, and nobody has one followed as the person or for an operation that never was", { timeout: 180_000 }, async t => {
  const s = await pushShop(t);
  await assert.rejects(s.follow("made-up-operation"), { code: "actions.forbidden" });
  s.commit("fine");
  assert.equal(await s.push(), "succeeded");
  assert.equal(await s.run({ action: "branch-create", name: "aside", checkout: false }), "succeeded");
  assert.deepEqual(await s.told(), []);
});

test("a push that may have arrived is told as unconfirmed", { timeout: 180_000 }, async t => {
  const s = await pushShop(t), second = join(s.home, "second.git");
  execFileSync("git", ["init", "-q", "--bare", second]);
  await writeFile(join(second, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  s.git("config", "--add", "remote.origin.pushurl", s.bare); s.git("config", "--add", "remote.origin.pushurl", second);
  s.commit("both");
  assert.equal(await s.push(), "unknown", "one address took it, the other did not");
  const [notice] = await s.listed(1);
  assert.deepEqual([notice!.text.literal, notice!.detail.literal], ["「main」推送结果未确认", "无法确认推送结果（系统不会自动重试）。请先前往各远端仓库核对提交。"]);
  // The address that took it moved what this folder knows of the remote: that is no word of the other one.
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal((await s.listed(1))[0]!.notification_id, notice!.notification_id);
});

test("why a push was refused is sorted from what Git prints; anything else stays unconfirmed", () => {
  const tail = "error: failed to push some refs to 'https://example.test/a.git'\n";
  for (const [said, problem] of [
    [`To x\n ! [rejected]        main -> main (fetch first)\n${tail}`, "behind"], [`To x\n ! [rejected]        main -> main (non-fast-forward)\n${tail}`, "behind"],
    [`remote: fatal: permission denied by policy\nTo x\n ! [remote rejected] main -> main (protected branch hook declined)\n${tail}`, "refused"],
    ["fatal: unable to access 'https://example.test/a.git/': Could not resolve host: example.test\n", "unreachable"],
    ["ssh: connect to host example.test port 22: Connection refused\nfatal: Could not read from remote repository.\n", "unreachable"],
    ["git@example.test: Permission denied (publickey).\nfatal: Could not read from remote repository.\n", "access"],
    ["remote: Permission to a/b.git denied to c.\nfatal: unable to access 'https://example.test/a/b.git/': The requested URL returned error: 403\n", "access"],
    ["fatal: could not read Username for 'https://example.test': terminal prompts disabled\n", "access"], ["fatal: repository 'https://example.test/a.git/' not found\n", "access"],
    // Whatever the repository's own hook printed: git says nothing of the branch, so nothing was sent.
    [`my hook says no\n${tail}`, "stopped"], [`error: test failed, to rerun pass --lib\n${tail}`, "stopped"],
    [`To skip this check, run git push --no-verify\n${tail}`, "stopped"],
    [`To skip this check, run git push --no-verify\nTo x\n ! [remote rejected] main -> main (pre-receive hook declined)\n${tail}`, "refused"],
    // It has the commit and did not say so, or the hook pushed to a mirror as well.
    [`To x\n ! [remote failure]  main -> main (remote failed to report status)\n${tail}`, null],
    [`To mirror\n ! [rejected]        main -> main (fetch first)\n${tail}To x\n ! [remote failure]  main -> main (remote failed to report status)\n${tail}`, null],
    [`To mirror\n ! [rejected]        main -> main (fetch first)\n${tail}fatal: the remote end hung up unexpectedly\n`, null],
    // Cut off on the way, it may have arrived.
    [`error: RPC failed; HTTP 403\nsend-pack: unexpected disconnect while reading sideband packet\nfatal: the remote end hung up unexpectedly\n${tail}`, null],
    ["remote: permission denied\nfatal: the remote end hung up unexpectedly\n", null], ["", null],
  ] as const) assert.equal(pushProblem(said), problem, said);
});
