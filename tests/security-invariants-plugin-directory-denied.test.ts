// S-workspace-credential-read / S-git-plugin-command-scope: what the person refused a plugin in one folder is refused at every entry that
// opens the folder for it. The permission service answers once; no entry keeps only a part of the answer (reading a file was refused while
// Git still read the same folder). Real Host, the shipped Git plugin, a real repository. A plugin's own reviews: `security-invariants-review-kinds.test.ts`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pluginVcsFor, vcsDerivedNamespace } from "@molis-ai/molis-work-app-local-host/testing";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { gitActions, gitManifest } from "@molis-ai/molis-work-plugin-git";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { gitHomeHost } from "./fixtures/git-home-host.js";

test("a folder the person refused Git is refused to its reads and its staging, and only to Git", async t => {
  const f = await gitHomeHost(t);
  await writeFile(join(f.repo, "README.md"), "changed\n");
  const client = f.host.actionClient(f.reference), service = f.host.permissions!.service;
  const person = { ...f.person, permissions: ["workspace:read", "artifact:read", "artifact:write", "storage:private", "vcs:run"] };
  const inspect = () => client.invoke(person, gitActions.inspect, { workspace_id: f.workspaceId, kind: "status" });
  const stage = (operation_id: string) => client.invoke(person, gitActions.prepareIndex, { workspace_id: f.workspaceId, action: "stage", operation_id, files: [{ path: ["README.md"] }] });
  const reviews = () => f.agent.agentHost.reviews.list(f.projectId).length;

  assert.equal((await inspect() as { outcome: string }).outcome, "status");
  const raised = reviews();
  await stage(randomUUID());
  assert.equal(reviews(), raised + 1, "Git raises its review while it may read the folder");
  const decider = { principal: f.person.principal, project_id: f.projectId };
  const { grantId } = await service.recordGrant(decider, {
    scope: { kind: "partition", partitionId: f.projectId }, subjectKey: pluginSubjectKey(builtinPluginUuid("git")),
    capability: capability.dirRead(f.workspaceId), origin: "explicit_grant", effect: "deny",
  });
  const before = reviews();
  assert.equal((await inspect() as { outcome: string }).outcome, "denied", "Git says the folder is not its to read");
  await assert.rejects(stage(randomUUID()), { kind: "forbidden" });
  assert.equal(reviews(), before, "no review is raised for a folder Git may not read");
  const read = await client.invoke(person, workspaceReadActions.file, { workspace_id: f.workspaceId, path: ["README.md"], kind: "text" }) as { outcome: string };
  assert.equal(read.outcome, "text", "the person still reads their own folder");

  await service.revoke(decider, grantId);
  assert.equal((await inspect() as { outcome: string }).outcome, "status", "allowed again, Git reads again");
});

// The worktree Git makes lies beside the folder, so what the person allowed or refused about the folder is the answer for it too.
test("C-03 a file of a worktree beside the folder is read while the person allows the folder, never a credential file, and not once refused", async t => {
  const f = await gitHomeHost(t), service = f.host.permissions!.service, git = builtinPluginUuid("git");
  const tree = join(vcsDerivedNamespace(f.repo, "i"), "tree");
  await mkdir(dirname(tree), { recursive: true });
  f.git("worktree", "add", "-q", "-b", "side", tree);
  await writeFile(join(tree, "README.md"), "in the worktree\n");
  await writeFile(join(tree, ".env"), "SECRET\n");
  const context = { install_id: "i", plugin_id: git, installation_generation: "1", grants: ["vcs:run"], requireGrant: () => {} } as Partial<PluginStartContext> as PluginStartContext;
  const vcs = pluginVcsFor({ home: f.home, manifest: gitManifest, context, project_id: f.projectId, assertActive: () => {},
    storedAllows: () => ({ whileAllowed: () => () => {}, end() {}, close() {} }) })!;
  t.after(() => vcs.dispose());
  const read = (path: string) => runInPluginAction({ install_id: "i", installation_generation: "1",
    caller: { ...f.person, permissions: ["vcs:run"], signal: new AbortController().signal, beforeEffect: async () => {} } as ActionExecutionContext,
    definition: createActionDefinition("probe.read", "query", { title: "read", description: "read", scope: "project", audiences: ["user"], permissions: ["vcs:run"], subject_kinds: [],
      input_schema: { type: "object" }, output_schema: { type: "object" } }) }, () => vcs.client.readFile({ directory: { workspace_id: f.workspaceId, derived: "tree" }, path }));

  assert.equal((await read("README.md")).text, "in the worktree\n");
  await assert.rejects(read(".env"), (error: { code?: string; details?: { floor?: string } }) => error.code === "actions.forbidden" && error.details?.floor === "C-03");
  await service.recordGrant({ principal: f.person.principal, project_id: f.projectId }, {
    scope: { kind: "partition", partitionId: f.projectId }, subjectKey: pluginSubjectKey(git), capability: capability.dirRead(f.workspaceId), origin: "explicit_grant", effect: "deny",
  });
  await assert.rejects(read("README.md"), { code: "vcs.directory_denied" });
});
