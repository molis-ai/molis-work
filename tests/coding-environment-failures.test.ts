import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";

for (const failure of ["binary-template", "broken-git-index"] as const) {
  test(`QEA-54 · real ${failure} remains unavailable in Coding until the actual file is repaired`, { timeout: 60_000 }, async t => {
    const { host, project, directory, workspaceId, call, requests } = await codingProductHost(t, () => cogniaModelResponse("must not run"));
    const client = host.actionClient(molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }));
    const caller: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["workspace:read", "vcs:run"] };
    const git = (...args: string[]) => execFileSync("git", args, { cwd: directory, stdio: "pipe" });
    git("init", "-b", "main"); git("config", "user.name", "Fixture"); git("config", "user.email", "fixture@example.test");
    await writeFile(join(directory, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: "node --test" } }));
    await writeFile(join(directory, ".env.example"), "LOCAL_URL=\n");
    await mkdir(join(directory, "node_modules"));
    await writeFile(join(directory, ".env"), "LOCAL_URL=fixture-private-value\n");
    git("add", "."); git("commit", "-m", "fixture");
    const path = join(directory, failure === "binary-template" ? ".env.example" : ".git/index");
    const original = await readFile(path);
    await writeFile(path, failure === "binary-template" ? "LOCAL_URL=\0binary" : "invalid index");
    const publicRead = failure === "broken-git-index"
      ? await client.invoke(caller, gitActions.inspect, { workspace_id: workspaceId, kind: "summary" })
      : await client.invoke(caller, workspaceReadActions.file, { workspace_id: workspaceId, path: [".env.example"], kind: "text" });
    assert.equal((publicRead as { outcome: string }).outcome, failure === "binary-template" ? "binary" : "error");
    type State = { sessions: unknown[]; environment_readiness: { workspace_id: string; status: string; [field: string]: unknown } };
    const state = await call<State>(project.project_id, "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/state");
    assert.equal(state.status, 200); assert.ok(Array.isArray(state.body.sessions));
    assert.equal(JSON.stringify(state.body).includes("fixture-private-value"), false);
    const unavailable = state.body.environment_readiness;
    assert.equal(unavailable.workspace_id, workspaceId); assert.equal(unavailable.status, "unavailable");
    for (const invented of ["is_git_repo", "deps_manager", "env_keys", "worktrees"]) assert.equal(Object.hasOwn(unavailable, invented), false);
    await writeFile(path, original);
    const recovered = await call<State>(project.project_id, "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/state");
    assert.equal(recovered.status, 200); assert.equal(recovered.body.environment_readiness.is_git_repo, true);
    assert.deepEqual(recovered.body.environment_readiness.env_keys, ["LOCAL_URL"]);
    assert.deepEqual(recovered.body.environment_readiness.script_names, ["test"]);
    assert.equal(requests.length, 0, "inspection and repair never execute a model or a command");
  });
}

test("QEA-54 SLIM-20-L1-ci · Coding can read scripts at the end of a large package manifest", async t => {
  const { host, project, directory, workspaceId, call, requests } = await codingProductHost(t, () => cogniaModelResponse("must not run"));
  const client = host.actionClient(molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }));
  const caller: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["workspace:read"] };
  const content = JSON.stringify({ name: "fixture", description: "x".repeat(300_000), scripts: { test: "node --test" } });
  await writeFile(join(directory, "package.json"), content);
  const file = await bindActionClient(client, () => caller).invoke(workspaceReadActions.file, { workspace_id: workspaceId, path: ["package.json"], kind: "text" });
  assert.equal(file.outcome, "text");
  assert.equal(file.text, content);
  const state = await call<{ environment_readiness: { status: string; script_names?: string[] } }>(project.project_id, "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/state");
  assert.equal(state.status, 200);
  assert.deepEqual([state.body.environment_readiness.status, state.body.environment_readiness.script_names], ["ready", ["test"]]);
  assert.equal(requests.length, 0);
});
