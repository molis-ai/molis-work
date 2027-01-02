import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalHost, registerProjectCapabilities } from "@molis-ai/molis-work-app-local-host/testing";
import { workspaceReadActions, type WorkspaceFileQuery, type WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";

// 115-10: the code a plan names may stand in a worktree of a folder, and it was the AI that named it: whoever looks at the plan is shown no more than the AI may read.

test("a file the AI named is read as the AI may read it, and one in a worktree only by a plugin and where the folder's own file may be", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-worktree-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, "repo"), tree = join(root, "trees", "writer-1");
  for (const at of [folder, tree]) {
    await mkdir(join(at, "src"), { recursive: true });
    await writeFile(join(at, "src", "a.ts"), at === folder ? "folder\n" : "worktree\n");
    await writeFile(join(at, ".env"), "TOKEN=do-not-show\n");
  }
  const asked: string[] = [], refused = new Set<string>();
  const host = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => undefined } });
  const [provider] = registerProjectCapabilities(host as never, {
    workspacesFor: async () => [{ workspace_id: "work", canonical_path: folder, realpath_verified: true, display_name: "repo" }],
    worktreesOf: (_project, { workspace_id }) => workspace_id === "work" ? [{ worktree_id: "writer-1", canonical_path: tree }] : [],
    checkWorkspacePath: ({ resourcePath }) => { asked.push(resourcePath); return refused.has(resourcePath) ? { verdict: "deny" } as never : undefined; },
  });
  const handler = provider!.handlers.find(one => one.capability_id === workspaceReadActions.file.capability_id)!;
  const person = { actor_id: "owner", project_id: "project-a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["workspace:read"] } as unknown as ActionExecutionContext;
  const plugin = { ...person, host_plugin: { plugin_id: "fixture" } } as unknown as ActionExecutionContext;
  const read = async (caller: ActionExecutionContext, more: Partial<WorkspaceFileQuery>) => await handler.handle(caller, { workspace_id: "work", path: ["src", "a.ts"], kind: "text", ...more }) as WorkspaceFileResult;
  const textOf = (found: WorkspaceFileResult) => found.outcome === "text" ? found.text : found.outcome;

  // The person opens their own key file; the same file named by the AI is not shown to them for it.
  assert.equal(textOf(await read(person, { path: [".env"] })), "TOKEN=do-not-show\n");
  await assert.rejects(read(person, { path: [".env"], named_by: "model" }), { code: "actions.forbidden" });
  assert.equal(textOf(await read(person, { named_by: "model" })), "folder\n");

  await assert.rejects(read(person, { worktree_id: "writer-1", named_by: "model" }), { code: "actions.forbidden" }, "no page names a worktree by itself");
  assert.equal(textOf(await read(plugin, { worktree_id: "writer-1", named_by: "model" })), "worktree\n");
  await assert.rejects(read(plugin, { worktree_id: "writer-1", path: [".env"], named_by: "model" }), { code: "actions.forbidden" });
  for (const more of [{ worktree_id: "writer-2" }, { worktree_id: "writer-1", workspace_id: "elsewhere" }]) assert.equal((await read(plugin, { ...more, named_by: "model" })).outcome, "denied");
  // What the person refused of the folder holds for its worktree.
  assert.ok(asked.includes(join(folder, "src", "a.ts")) && !asked.some(path => path.startsWith(tree)));
  refused.add(join(folder, "src", "a.ts"));
  await assert.rejects(read(plugin, { worktree_id: "writer-1", named_by: "model" }), { code: "actions.forbidden" });
});
