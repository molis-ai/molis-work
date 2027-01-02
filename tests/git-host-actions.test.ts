import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { callerPlugin, startPlugin, startProjectPlugins } from "./fixtures/plugin-callers.js";
import { existsSync } from "node:fs";
import { rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LocalHost, LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { gitActions, GIT_ACTIONS } from "@molis-ai/molis-work-plugin-git";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { currentPluginInvocation } from "@molis-ai/molis-work-plugin-runtime";
import { gitHomeHost } from "./fixtures/git-home-host.js";
import { holdServicesAsGranted } from "./fixtures/home-runtime.js";

test("Git distinguishes a moved repository from an unmade output and follows a restored folder", { timeout: 60_000 }, async t => {
  const f = await gitHomeHost(t);
  const read = async (project: Pick<typeof f, "reference" | "person">) => {
    const caller = { ...project.person, permissions: gitActions.state.action.permissions };
    const page = bindActionClient(f.host.actionClient(project.reference), () => caller);
    return (await page.invoke(gitActions.state, {})).view;
  };
  const empty = await f.project("unmade", { output: false });
  await startProjectPlugins(f.host, empty.reference);
  const unmade = await read(empty);
  assert.equal(unmade.phase, "not-a-repository");
  assert.equal(unmade.reason, "directory_not_created");
  assert.ok(unmade.recovery);
  await assert.rejects(stat(empty.output.canonical_path), { code: "ENOENT" });

  await startProjectPlugins(f.host, f.reference);
  const moved = join(f.root, "moved");
  await rename(f.repo, moved);
  const missing = await read(f);
  assert.equal(missing.phase, "unavailable");
  assert.equal(missing.reason, undefined);
  assert.ok(missing.recovery);
  assert.notEqual(missing.recovery, unmade.recovery);
  await assert.rejects(stat(f.repo), { code: "ENOENT" });
  await rename(moved, f.repo);
  assert.equal((await read(f)).phase, "ready");
});

test("Git's actions keep fixed ownership and reject impersonation", { timeout: 30_000 }, async t => {
  let reads = 0;
  // A Home with the project catalog bound, as the web server binds it: Git reads and writes through the Home's platform services (109-2).
  const f = await gitHomeHost(t, { readWorkspaces: async read => { reads++; return read(); } });
  await writeFile(join(f.repo, "note.txt"), "固定🙂\n");
  f.git("add", "note.txt");
  const { host, reference, workspaceId } = f;
  const caller: ActionCallContext = { actor_id: "web-user", project_id: f.projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write", "storage:private", "workspace:read", "vcs:run", "connections:use", "actions:invoke"] };
  const client = host.actionClient(reference), bound = bindActionClient(client, () => caller);
  // The project's plugins start as the workbench starts them on opening the project.
  await startProjectPlugins(host, reference);
  reads = 0;
  const directory = await client.discover(caller);
  // Since batch 109-2 no Git action waits on a Host-registered review backend: staging, commit, branch, push and PR are reviewed
  // through the platform's `reviews` service Git declares (git-plugin-contract-design §1), so every action the person may call is
  // available once Git runs, and the writer and integration actions are not in a person's directory at all.
  for (const definition of GIT_ACTIONS) assert.equal(directory.find(row => row.capability_id === definition.capability_id)?.availability.available,
    definition.action.audiences.includes("user") ? true : undefined, definition.capability_id);
  assert.equal(reads, 0, "registration must not perform business reads");
  const stateOf = async (id: string) => (await client.discover(caller)).find(row => row.capability_id === id)!.availability;
  assert.equal((await stateOf(gitActions.summary.capability_id)).available, true, "reading where the repository stands needs no review backend");
  assert.equal((await stateOf(gitActions.state.capability_id)).available, true, "read-only Git needs no review backend");
  const foreign = { ...caller, actor_id: "runtime:foreign", audience: "mcp" as const };
  const foreignDirectory = await client.discover(foreign);
  // The side panel's file source is for the local person only (specs/archive/side-panel): an external client never sees it.
  for (const definition of GIT_ACTIONS.filter(definition => !definition.action.audiences.includes("mcp"))) {
    assert.equal(foreignDirectory.some(row => row.capability_id === definition.capability_id), false, definition.capability_id);
  }
  for (const definition of GIT_ACTIONS.filter(definition => definition.action.audiences.includes("mcp"))) {
    const item = foreignDirectory.find(row => row.capability_id === definition.capability_id)!;
    const wrongOwner = item.availability;
    assert.ok(!wrongOwner.available);
    const { reason: wrongOwnerReason, ...wrongOwnerRefusal } = wrongOwner;
    assert.ok(typeof wrongOwnerReason === "string" && wrongOwnerReason.length > 0);
    assert.deepEqual(wrongOwnerRefusal, { available: false, code: "actions.owner_mismatch", text_key: "common.error.owner-only" });
  }
  await assert.rejects(client.invoke(foreign, gitActions.state, {}), { code: "actions.owner_mismatch" });
  assert.equal(reads, 0);
  const git = await bound.invoke(gitActions.state, {});
  assert.equal(git.view.phase, "ready"); assert.equal(git.items.find(item => item.kind === "staged")?.path[0], "note.txt");
  const diff = await bound.invoke(gitActions.selectDiff, { workspace_id: workspaceId, path: ["note.txt"], side: "index" });
  assert.equal(diff.result.outcome, "diff"); assert.ok(diff.selected?.reference);
  const published = await host.withProject(reference, runtime => runtime.processItems.query.getArtifactVersion(f.projectId, diff.selected!.reference));
  assert.equal(published?.owner_actor_id, "web-user");
  await host.closeProject(reference);
  assert.deepEqual((await bound.invoke(gitActions.state, {})).selected, diff.selected);
});

// Asked of Git again, everything else in the Host waits until Git's own process answers. The page waited longer for that than for git itself.
test("what Git's page reads, and what it prepares for approval, is answered without asking Git again and again what it depends on", { timeout: 60_000 }, async t => {
  // Which of Git's running actions asked, and what for. From before the Home opens: its plugins keep the client they are started with.
  const asked: { readonly by: string; readonly about: string }[] = [], client = LocalHost.prototype.client;
  t.mock.method(LocalHost.prototype, "client", function (this: LocalHost<unknown>, project: Parameters<typeof client>[0]): ReturnType<typeof client> {
    const own = client.call(this, project);
    return { ...own, availability: (capability, options) => {
      const running = currentPluginInvocation();
      if (options?.consumer === "plugin" && running && "definition" in running) asked.push({ by: running.definition.capability_id, about: capability.capability_id });
      return own.availability(capability, options);
    } };
  });
  const f = await gitHomeHost(t), { host, reference, workspaceId: workspace_id } = f;
  await writeFile(join(f.repo, "README.md"), "changed\n");
  await startProjectPlugins(host, reference);
  const caller: ActionCallContext = { actor_id: "web-user", project_id: f.projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write", "storage:private", "workspace:read", "vcs:run"] };
  const page = bindActionClient(host.actionClient(reference), () => caller);

  assert.deepEqual((await page.invoke(gitActions.state, {})).items.map(item => [item.kind, item.path]), [["changes", ["README.md"]]]);
  assert.equal((await page.invoke(gitActions.summary, { workspace_id })).summary?.branch, "main");
  assert.deepEqual((await page.invoke(gitActions.operations, { workspace_id })).items, []);
  assert.deepEqual((await page.invoke(gitActions.results, { workspace_id })).items, []);
  assert.equal((await page.invoke(gitActions.selectDiff, { workspace_id, path: ["README.md"], side: "worktree" })).result.outcome, "diff");
  assert.equal((await page.invoke(gitActions.conflict, { workspace_id, path: "README.md" })).outcome, "error", "nothing is in conflict here");
  assert.ok(JSON.stringify(await page.invoke(gitActions.directoryList, { limit: 20 })).includes("README.md"));
  // A folder has one review waiting at a time: each is taken back before the next is asked for.
  const takeBack = async ({ review_id }: { review_id: string }) => assert.equal((await page.invoke(gitActions.withdrawOperation, { review_id })).withdrawn, true);
  await takeBack(await page.invoke(gitActions.prepareIndex, { workspace_id, action: "stage", operation_id: randomUUID() }));
  f.git("init", "-q", "--bare", join(f.root, "remote.git")); f.git("remote", "add", "origin", join(f.root, "remote.git"));
  // The repository read every caller shares still names what it needs: this count sees it, so nothing counted for the others is nothing asked.
  const read = await page.invoke(gitActions.inspect, { workspace_id, kind: "summary" });
  assert.ok(read.outcome === "summary");
  assert.ok(asked.some(({ by, about }) => by === gitActions.inspect.capability_id && about === projectDirectoryActions.get.capability_id), "the count sees an action that names its dependencies");
  const { revision } = read;
  await takeBack(await page.invoke(gitActions.prepareOperation, { workspace_id, operation_id: randomUUID(), revision, operation: { action: "branch-create", name: "next", checkout: false } }));
  await takeBack(await page.invoke(gitActions.prepareRemoteOperation, { workspace_id, operation_id: randomUUID(), revision, operation: { action: "push", remote: "origin", set_upstream: true } }));
  for (const read of [gitActions.state, gitActions.summary, gitActions.operations, gitActions.results, gitActions.selectDiff, gitActions.conflict, gitActions.directoryList,
    gitActions.prepareIndex, gitActions.prepareOperation, gitActions.prepareRemoteOperation]) {
    assert.deepEqual(asked.filter(({ by }) => by === read.capability_id), [], read.capability_id);
    // Without it the comparison with the owner would run in Git's own process, with the same wait.
    assert.equal(read.action.owner_only, true, read.capability_id);
  }

  // And a folder that is not the project's is still refused.
  for (const read of [() => page.invoke(gitActions.summary, { workspace_id: "gone" }), () => page.invoke(gitActions.operations, { workspace_id: "gone" }),
    () => page.invoke(gitActions.selectDiff, { workspace_id: "gone", path: ["README.md"], side: "worktree" }), () => page.invoke(gitActions.prepareIndex, { workspace_id: "gone", action: "stage", operation_id: randomUUID() }),
    () => page.invoke(gitActions.prepareOperation, { workspace_id: "gone", operation_id: randomUUID(), revision, operation: { action: "merge-abort" } }),
    () => page.invoke(gitActions.prepareRemoteOperation, { workspace_id: "gone", operation_id: randomUUID(), revision, operation: { action: "pull" } })]) await assert.rejects(read(), { code: "git.workspace_unavailable" });
});

// What an approved Git operation produced is kept beside its review, since a receipt only says whether it happened; since batch 109-2
// that is the Git plugin's own storage, no longer a Home file (`git-operation-details.json`). Operations in different workspaces run at the
// same time when a person approves them together, and each keeps its own description: none overwrites another's. Git writes only in a
// project's output (SSC-15), so each workspace is the output of a project of its own, all in one Home.
test("Git operations approved together in several workspaces each keep what they produced", { timeout: 60_000 }, async t => {
  const NAMES = ["second", "third", "fourth", "fifth", "sixth"];
  const GRANTS = ["artifact:read", "storage:private", "workspace:read", "vcs:run"];
  t.mock.method(globalThis, "fetch", async () => { throw new Error("this test sends nothing"); });
  const f = await gitHomeHost(t);
  const projects = [f, ...await Promise.all(NAMES.map(name => f.project(name)))];
  const plugin = callerPlugin("details", Object.fromEntries(GRANTS.map(grant => [grant, false])));
  for (const [index, { reference }] of projects.entries()) {
    const store = new LocalProjectDatabase(join(f.root, `plugins-${index}.sqlite`));
    t.after(() => store.close());
    await startPlugin(f.host, reference, store, plugin, { grants: GRANTS, dependencies: f.host.client(reference) });
    // The person's agreement to vcs:run, kept in the permission service as their enable records it (batch 113 P3).
    await holdServicesAsGranted(f.host, reference.project_id, plugin.id, GRANTS);
  }
  const reviews = f.agent.agentHost.reviews;
  const prepared = [];
  for (const { projectId, workspaceId: workspace_id } of projects) {
    const actions = plugin.actions(projectId);
    const summary = await actions.invoke(gitActions.inspect, { workspace_id, kind: "summary" });
    assert.ok(summary.outcome === "summary", "the fixture repository reads");
    const asked = await actions.invoke(gitActions.prepareOperation, { workspace_id, operation_id: `operation-${workspace_id}`, revision: summary.revision,
      operation: { action: "branch-create", name: "fixture-branch", checkout: false } });
    prepared.push({ projectId, ...asked });
  }
  // The person approves all of them at once: the operations run, and save what they produced, at the same time.
  const receipts = await Promise.all(prepared.map(({ review_id }) => reviews.respond({ review_id, version: reviews.get(review_id)!.reference.version, decision: "approve", actor_id: "web-user" })));
  assert.deepEqual(receipts.map(receipt => [receipt.status, receipt.effect_settled, receipt.effect_error]), projects.map(() => ["approved", true, null]));
  for (const { projectId, workspaceId: workspace_id, git } of projects) {
    const records = await plugin.actions(projectId).invoke(gitActions.operations, { workspace_id });
    // Git keeps its own words for what it produced, as the key and its arguments (drawn in the viewer's language).
    assert.deepEqual(records.items.map(record => [record.operation_id, record.outcome, record.detail_text && "key" in record.detail_text ? record.detail_text.key : null]),
      [[`operation-${workspace_id}`, "succeeded", "git.host.done-create"]], `${workspace_id} keeps what its operation produced`);
    assert.match(JSON.stringify(records.items[0]!.detail_text), /fixture-branch/u, `${workspace_id} names its own branch`);
    assert.match(git("branch", "--list", "fixture-branch"), /fixture-branch/u, `${workspace_id} has the branch`);
  }
  const { projectId, workspaceId: workspace_id } = f, actions = plugin.actions(projectId);
  const summary = await actions.invoke(gitActions.inspect, { workspace_id, kind: "summary" });
  assert.ok(summary.outcome === "summary");
  const ask = (operation_id: string) => actions.invoke(gitActions.prepareOperation, { workspace_id, operation_id, revision: summary.revision,
    operation: { action: "branch-create", name: operation_id, checkout: false } });
  const second = await ask("operation-next");
  const firstPage = await actions.invoke(gitActions.operations, { workspace_id, page_size: 1 });
  assert.deepEqual(firstPage.items.map(row => row.review_id), [second.review_id]);
  assert.ok(firstPage.next_cursor);
  // A folder holds one open review at a time: the person turns the second down before a newer one is asked for.
  await reviews.respond({ review_id: second.review_id, version: reviews.get(second.review_id)!.reference.version, decision: "reject", actor_id: "web-user" });
  await ask("operation-newest");
  const tail = await actions.invoke(gitActions.operations, { workspace_id, page_size: 1, cursor: firstPage.next_cursor });
  assert.deepEqual(tail.items.map(row => row.operation_id), [`operation-${workspace_id}`]);
  assert.equal(tail.next_cursor, null);
  const byId = await actions.invoke(gitActions.operations, { workspace_id, operation_id: `operation-${workspace_id}` });
  assert.deepEqual(byId.items, tail.items, "a stored draft can recover its receipt independently of the first page");
  assert.equal(existsSync(join(f.home, "git-operation-details.json")), false, "what a Git operation produced is the Git plugin's, not a Home file");
});
