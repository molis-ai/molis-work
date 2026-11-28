import assert from "node:assert/strict";
import test from "node:test";
import { ensureProjectRoot } from "./fixtures/goals-board.js";
import { startProjectPlugins } from "./fixtures/plugin-callers.js";
import { mkdtemp, writeFile, rm, realpath } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitActions, GIT_ACTIONS } from "@molis-ai/molis-work-plugin-git";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { MolisWorkLocalHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { directoriesOf } from "./fixtures/catalog-host.js";

test("Git's actions keep fixed ownership and reject impersonation", { timeout: 30_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "git-host-actions-"));
  await writeFile(join(home, "note.txt"), "固定🙂\n");
  execFileSync("git", ["init", "-q", home]);
  execFileSync("git", ["-C", home, "add", "note.txt"]);
  const workspace = { workspace_id: "fixture", canonical_path: await realpath(home), display_name: "Fixture", realpath_verified: true };
  let reads = 0;
  // No Home: the project's plugins are started here as the workbench starts them.
  const host = new MolisWorkLocalHost({ completeText: null,
    workspacesFor: async () => { reads++; return [workspace]; },
    directoriesFor: directoriesOf([workspace]),
  });
  const reference = molisWorkHostProjectReference({ databasePath: join(home, "project.sqlite"), projectId: "project" });
  const caller: ActionCallContext = { actor_id: "web-user", project_id: "project", audience: "user", permissions: ["artifact:read", "artifact:write", "storage:private", "workspace:read"] };
  const client = host.actionClient(reference), bound = bindActionClient(client, () => caller);
  try {
    // The project's plugins start as the workbench starts them on opening the project; this Host has no Home, so no Goals is among them.
    await ensureProjectRoot(host, reference);
    await startProjectPlugins(host, reference);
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
    assert.equal(git.view.phase, "ready"); assert.equal(git.view.staged[0]?.path[0], "note.txt");
    const diff = await bound.invoke(gitActions.selectDiff, { workspace_id: "fixture", path: ["note.txt"], side: "index" });
    assert.equal(diff.result.outcome, "diff"); assert.ok(diff.selected?.reference);
    const published = await host.withProject(reference, runtime => runtime.processItems.query.getArtifactVersion("project", diff.selected!.reference));
    assert.equal(published?.owner_actor_id, "web-user");
    await host.closeProject(reference);
    assert.deepEqual((await bound.invoke(gitActions.state, {})).selected, diff.selected);
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});
