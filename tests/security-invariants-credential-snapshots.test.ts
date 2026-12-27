import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { FILE_SNAPSHOT_SCHEMA_VERSION, FILE_SNAPSHOT_TYPE } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { materialsActions } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { runningPluginPlatform } from "@molis-ai/molis-work-app-local-host/testing";
import { DIFF_PLUGIN_ID, diffActions, type DiffSource, type DiffView } from "@molis-ai/molis-work-plugin-diff";
import { person } from "./fixtures/home-runtime.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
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

test("S-workspace-credential-read C-03 listConsumable hides person-only credential snapshots from everyone except the person acting directly", { timeout: 60_000 }, async t => {
  const LISTER_ID = testPluginUuid("com.example.credential-snapshot-lister");
  const LIST_CAP = "fixture.snapshots.list";
  const lister: PluginDefinition = {
    manifest: {
      plugin_uuid: LISTER_ID,
      name: "Snapshot lister",
      publisher: { publisher_id: "fixture" },
      entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
      permissions: [{ permission: "artifact:read", reason: "List consumable snapshots" }],
      capabilities: { provides: [] },
      artifacts: { produces: [], consumes: [] },
      process_items: { produces: [], consumes: [{ artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION }] },
      ui: { contributions: [] },
      actions: [{
        capability_id: LIST_CAP,
        operation: "query",
        action: {
          local_id: "snapshots.list",
          title: "List snapshots",
          description: "Return consumable snapshot version UUIDs.",
          scope: "project",
          kind: "query",
          effect: "read",
          audiences: ["user", "agent", "workflow", "mcp"],
          permissions: [],
          subject_kinds: [],
          input_schema: { type: "object", properties: {} },
          output_schema: { type: "array", items: { type: "string" } },
        },
      }],
    },
    async start(context) {
      return {
        actions: [{
          capability_id: LIST_CAP,
          version: 1,
          handle: () => context.services!.artifacts!.listConsumable().map(item => item.version_uuid),
        }],
      };
    },
  };

  const f = await openTestHome(t, { host: { pluginFixtures: { project: [lister] } } });
  const project = await f.createProject("Listable", []);
  const root = await realpath(await mkdtemp(join(tmpdir(), "credential-snapshots-list-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const keys = join(root, ".ssh"), work = join(root, "work");
  await mkdir(keys); await mkdir(work);
  const { workspace_id: output } = await setProjectDefaultFolder(f.web, project.project_id, work);
  const { workspace_id: linked } = await addProjectFolder(f.web, project.project_id, keys);
  assert.equal((await fetch(`${f.origin}/projects/${project.project_id}/`, { headers: { origin: f.origin, "x-molis-work-control-token": f.controlToken } })).status, 200);
  const owner = await f.host.withProject(project.reference, opened => opened);
  assert.ok(await runningPluginPlatform(owner.store, project.project_id, LISTER_ID));

  const actions = f.host.actionClient(project.reference);
  const me = person(["artifact:read", "artifact:write", "storage:private", "workspace:read"], project.project_id);
  const capture = async (workspace_id: string, folder: string, name: string, text: string) => {
    await writeFile(join(folder, name), text);
    const result = await actions.invoke(me, materialsActions.capture, {
      workspace_id, path: [name], fingerprint: createHash("sha256").update(text).digest("hex"),
    }) as { ref: { pin: { version: { version_uuid: string } } } };
    return result.ref.pin.version.version_uuid;
  };
  const listed = (caller: ActionCallContext) => actions.invoke(caller, { capability_id: LIST_CAP }, {}) as Promise<string[]>;
  const others: [string, ActionCallContext][] = [
    ["the Assistant", { ...me, audience: "agent", principal: { kind: "assistant" } }],
    ["a workflow", { ...me, audience: "workflow", principal: { kind: "workflow", workflow_id: "w" } }],
    ["an outside client", { ...me, audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:outside" } }],
  ];

  const ordinaryUuid = await capture(output, work, "notes.txt", "ordinary note\n");
  const credentialUuid = await capture(linked, keys, "deploy", "SECRET_DEPLOY_KEY\n");
  for (const when of ["linked", "no longer linked"]) {
    if (when === "no longer linked") await changeProjectDirectories(f.web, project.project_id, "remove", { workspace_id: linked });
    assert.deepEqual((await listed(me)).sort(), [ordinaryUuid, credentialUuid].sort(), `${when}: the person sees both snapshots in listConsumable`);
    for (const [who, caller] of others) {
      assert.deepEqual(await listed(caller), [ordinaryUuid], `${when}: ${who} sees only the ordinary snapshot and never the credential snapshot`);
    }
  }
});
