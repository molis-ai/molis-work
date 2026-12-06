import assert from "node:assert/strict";
import test from "node:test";
import { startProjectPlugins } from "./fixtures/plugin-callers.js";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gitActions, GIT_ACTIONS } from "@molis-ai/molis-work-plugin-git";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { gitHomeHost } from "./fixtures/git-home-host.js";

test("Git's actions keep fixed ownership and reject impersonation", { timeout: 30_000 }, async t => {
  let reads = 0;
  // A Home with the project catalog bound, as the web server binds it: Git reads and writes through the Home's platform services (109-2).
  const f = await gitHomeHost(t, { readWorkspaces: async read => { reads++; return read(); } });
  await writeFile(join(f.repo, "note.txt"), "固定🙂\n");
  f.git("add", "note.txt");
  const { host, reference, workspaceId } = f;
  const caller: ActionCallContext = { actor_id: "web-user", project_id: f.projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write", "storage:private", "workspace:read"] };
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
    assert.deepEqual(item.availability, { available: false, code: "actions.owner_mismatch", reason: "此入口使用本地用户的个人状态与成果；当前调用者尚未接通独立归属，不能借用该用户身份" });
  }
  await assert.rejects(client.invoke(foreign, gitActions.state, {}), { code: "actions.owner_mismatch" });
  assert.equal(reads, 0);
  const git = await bound.invoke(gitActions.state, {});
  assert.ok("view" in git);
  assert.equal(git.view.phase, "ready"); assert.equal(git.items.find(item => item.kind === "staged")?.path[0], "note.txt");
  const diff = await bound.invoke(gitActions.selectDiff, { workspace_id: workspaceId, path: ["note.txt"], side: "index" });
  assert.equal(diff.result.outcome, "diff"); assert.ok(diff.selected?.reference);
  const selected = await bound.invoke(gitActions.state, { workspace_id: workspaceId, part: "selection" });
  assert.deepEqual(selected.selected, diff.selected);
  assert.equal("view" in selected, false, "refreshing the pinned selection does not return worktree status");
  const published = await host.withProject(reference, runtime => runtime.processItems.query.getArtifactVersion(f.projectId, diff.selected!.reference));
  assert.equal(published?.owner_actor_id, "web-user");
  await host.closeProject(reference);
  assert.deepEqual((await bound.invoke(gitActions.state, {})).selected, diff.selected);
});
