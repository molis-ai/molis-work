// S-workspace-credential-read / S-git-plugin-command-scope: what the person refused a plugin in one folder is refused at every entry that
// opens the folder for it. The permission service answers once; no entry keeps only a part of the answer (reading a file was refused while
// Git still read the same folder). Real Host, the shipped Git plugin, a real repository. A plugin's own reviews: `security-invariants-review-kinds.test.ts`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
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
