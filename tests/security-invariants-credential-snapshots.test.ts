import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { materialsActions } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { runningPluginPlatform } from "@molis-ai/molis-work-app-local-host";
import { DIFF_PLUGIN_ID, diffActions, type DiffSource, type DiffView } from "@molis-ai/molis-work-plugin-diff";
import { person } from "./fixtures/home-runtime.js";
import { addProjectFolder, changeProjectDirectories, setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { openTestHome } from "./fixtures/test-home.js";

/** What a snapshot of a credential file holds, once the person hands it to a plugin (S-workspace-credential-read, C-03). */
test("S-workspace-credential-read C-03 the person compares a credential file's snapshots in Diff; no one else reads them through it", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t);
  const project = await f.createProject("Compared", [DIFF_PLUGIN_ID]);
  const root = await realpath(await mkdtemp(join(tmpdir(), "credential-snapshots-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  // `~/.ssh` linked as a folder: neither the path inside it nor the text says that the file is on the list.
  const keys = join(root, ".ssh"), work = join(root, "work");
  await mkdir(keys); await mkdir(work);
  const { workspace_id: output } = await setProjectDefaultFolder(f.web, project.project_id, work);
  const { workspace_id: linked } = await addProjectFolder(f.web, project.project_id, keys);
  assert.equal((await fetch(`${f.origin}/projects/${project.project_id}/`, { headers: { origin: f.origin, "x-molis-work-control-token": f.controlToken } })).status, 200);
  const owner = await f.host.withProject(project.reference, opened => opened);
  assert.ok(await runningPluginPlatform(owner.store, project.project_id, DIFF_PLUGIN_ID));

  const actions = f.host.actionClient(project.reference), me = person(["artifact:read", "artifact:write", "storage:private", "workspace:read"], project.project_id);
  const pin = async (workspace_id: string, folder: string, name: string, text: string, port: string) => {
    await writeFile(join(folder, name), text);
    await actions.invoke(me, materialsActions.capture, { workspace_id, path: [name], fingerprint: createHash("sha256").update(text).digest("hex"), port });
  };
  const state = (caller: ActionCallContext, input: object = {}) => actions.invoke(caller, diffActions.state, input) as Promise<{ view: DiffView; sources: DiffSource[] }>;
  const snapshots = ({ sources }: { sources: DiffSource[] }) => sources.find(source => source.group === "snapshots")!;
  const texts = ({ view }: { view: DiffView }) => view.rows.filter(row => row.kind !== "equal").map(row => row.text);
  const others: [string, ActionCallContext][] = [
    ["the Assistant", { ...me, audience: "agent", principal: { kind: "assistant" } }],
    ["a workflow", { ...me, audience: "workflow", principal: { kind: "workflow", workflow_id: "w" } }],
    ["an outside client", { ...me, audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:outside" } }],
  ];

  await pin(output, work, "notes.txt", "old note\n", "before");
  await pin(output, work, "notes.txt", "new note\n", "after");
  for (const [who, caller] of [["the person", me] as const, ...others]) assert.deepEqual(texts(await state(caller)), ["old note", "new note"], `${who} compares ordinary snapshots`);

  await pin(linked, keys, "deploy", "OLD_KEY\n", "before");
  await pin(linked, keys, "deploy", "NEW_KEY\n", "after");
  for (const when of ["linked", "no longer linked"]) {
    if (when === "no longer linked") await changeProjectDirectories(f.web, project.project_id, "remove", { workspace_id: linked });
    const mine = await state(me);
    assert.deepEqual([texts(mine), snapshots(mine).ready], [["OLD_KEY", "NEW_KEY"], true], `${when}: the person compares as before`);
    for (const [who, caller] of others) {
      for (const input of [{}, { group: "snapshots" }]) {
        await assert.rejects(state(caller, input), error => (error as { details?: { floor?: string } }).details?.floor === "C-03" && !/_KEY/.test(JSON.stringify(error)), `${when}: ${who}`);
      }
      // Asking for another kind of input still works, and says nothing of what is kept from them.
      const other = await state(caller, { group: "change-set" });
      assert.deepEqual([other.view.group, snapshots(other).ready, snapshots(other).pinned], ["change-set", false, []], `${when}: ${who}`);
    }
  }
});
