import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, DEMO_PROJECT_ID, recordInstallConsent, workspaceRefFor } from "@molis-ai/molis-work-app-local-host/testing";
import { projectDirectoryActions, projectSettingsCapabilities, type ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { gitActions, gitManifest } from "@molis-ai/molis-work-plugin-git";
import { goalPluginActions } from "@molis-ai/molis-work-plugin-goals/contract";
import type { SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import type { HostCapabilityDescriptor } from "@molis-ai/molis-work-contracts/platform/app-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";

// The project's Runtime pick (BL-372) is registered for every project, whether or not the Host knows folders.
const runtimeEntries = [projectSettingsCapabilities.runtime];
// The Host's read of a project folder, registered only when the Host knows the folders. The repository read beside it is the Git plugin's
// own action since batch 109-2 (`git.inspect`), offered in a project that has Git.
const workspaceEntries = [workspaceReadActions.file];
// The project's inputs and output (specs/shared-sources-and-surfaces §3), answered from the Home catalog for every project;
// the browsing folder is page state and has no action any more (SSC-05).
const directoryEntries = Object.values(projectDirectoryActions);
// Git's and the separate worktrees' former Host side: actions of the Git plugin since batch 109-2, never typed entries nor the Host's.
const gitHostActions = [gitActions.prepareIndex, gitActions.prepareOperation, gitActions.prepareRemoteOperation, gitActions.operations, gitActions.results,
  gitActions.writersList, gitActions.writersPrepare, gitActions.integrationRead, gitActions.integrationPrepare];
const keys = (entries: readonly HostCapabilityDescriptor[]) => entries.filter(entry => !entry.action)
  .map(({ capability_id, operation }) => `${capability_id}:${operation}`).sort();

test("W3-07-9-01: the assembled Host registers no typed entry and exposes Goals through actions", async () => {
  const home = await mkdtemp(join(tmpdir(), "typed-registry-inventory-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const project = await catalog.createProject({ display_name: "Inventory", actor_id: LOCAL_PERSON_ACTOR_ID });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: LOCAL_PERSON_ACTOR_ID });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("git"), actor_id: LOCAL_PERSON_ACTOR_ID });
  catalog.close();
  const ref = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const host: MolisWorkLocalHost = new MolisWorkLocalHost({ homeDirectory: home, completeText: null,
    workspacesFor: projectId => withCatalog({ homeDirectory: home }, item => item.listWorkspaceDirectory(projectId)),
    workspaceFor: projectId => withCatalog({ homeDirectory: home }, item => workspaceRefFor(item, projectId)) });
  const withCatalog = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  try {
    // The person turned Git on, as its plugin switch records it (batch 113 P3): Git runs commands, which pass only on the stored allow that
    // switch writes. The catalog was written directly above; this is that press.
    await recordInstallConsent(host.permissions!.service, gitManifest, ref.project_id, { principal: { kind: "human", entry: "workbench" }, project_id: ref.project_id });
    await host.withProject(ref, () => undefined);
    assert.deepEqual(keys([...workspaceEntries, ...directoryEntries]), [], "the workspace and directory entries all carry action metadata");
    assert.deepEqual(keys(host.status().capabilities), [], "the Agent Host's were the last typed entries (R8 batch 4)");
    for (const definition of gitHostActions) {
      assert.ok(definition.action, `${definition.capability_id} is declared as an action`);
      assert.ok(!host.status().capabilities.some(row => row.capability_id === definition.capability_id), `${definition.capability_id} is the Git plugin's, not the Host's`);
    }
    const user = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const },
      // Git's reads run git on its vcs:run, so git.inspect names vcs:run and the person's call carries it as Git's enable gave it (#2627, 统筹 12-05).
      project_id: ref.project_id, permissions: ["goals:read", "goals:write", "projects:settings", "workspace:read", "vcs:run"] };
    const workspaceDirectory = await host.actionClient(ref).discover(user);
    for (const definition of [...workspaceEntries, gitActions.inspect, ...directoryEntries]) {
      assert.ok(workspaceDirectory.some(row => row.capability_id === definition.capability_id && row.availability.available), definition.capability_id);
    }
    const settings = workspaceDirectory.filter(row => row.capability_id.startsWith("projects.settings."));
    assert.deepEqual(settings.map(row => row.capability_id).sort(),
      [...runtimeEntries.map(row => row.capability_id), "projects.settings.read", "projects.settings.write"].sort());
    const readSettings = settings.find(row => row.capability_id === "projects.settings.read")!;
    const { values } = await host.actionClient(ref).invoke(user, readSettings, { keys: ["projects.runtime"] }) as SettingsValues;
    assert.deepEqual(values.map(row => row.key), ["projects.runtime"]);
    await assert.rejects(host.actionClient(ref).invoke(user, readSettings, { keys: ["projects.browsing-workspace"] }),
      { code: "host.setting_invalid" }, "no project setting says where a panel browses (SSC-05)");
    // A change of the project's folders is made and read back through the actions, as the browsing choice once was.
    const folder = join(home, "output");
    await mkdir(folder);
    const { revision } = await host.actionClient(ref).invoke(user, projectDirectoryActions.get, {}) as ProjectDirectories;
    await host.actionClient(ref).invoke(user, projectDirectoryActions.setDefault, { workspace_path: folder, expected_revision: revision });
    const read = await host.actionClient(ref).invoke(user, projectDirectoryActions.get, {}) as ProjectDirectories;
    assert.equal(read.directories.find(row => row.default)?.canonical_path, await realpath(folder));
    const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const },
      project_id: ref.project_id, permissions: ["goals:read", "goals:write"] };
    const directory = await host.actionClient(ref).discover(caller);
    for (const definition of Object.values(goalPluginActions)) {
      assert.ok(directory.some(entry => entry.capability_id === definition.capability_id), definition.capability_id);
      assert.ok(!host.status().capabilities.some(entry => !entry.action && entry.capability_id === definition.capability_id), definition.capability_id);
    }
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("W3-07-9-01: absent workspace wiring registers neither workspace read and does not change the typed inventory", async () => {
  const home = await mkdtemp(join(tmpdir(), "typed-registry-no-workspace-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const ref = molisWorkHostProjectReference({ databasePath: join(home, "unopened-project.db"), projectId: DEMO_PROJECT_ID });
  try {
    assert.deepEqual(keys(host.status().capabilities), [], "no typed entry either way");
    for (const definition of runtimeEntries) assert.ok(host.status().capabilities.find(entry => entry.capability_id === definition.capability_id)?.action, definition.capability_id);
    for (const definition of workspaceEntries) {
      assert.ok(!host.status().capabilities.some(entry => entry.capability_id === definition.capability_id), definition.capability_id);
      const availability = host.client(ref).availability(definition);
      assert.equal(availability.available, false, definition.capability_id);
      assert.equal(!availability.available && availability.code, "actions.dependency_missing", definition.capability_id);
    }
    // Without the Home catalog nothing answers the project's folders: they are unavailable, never an empty answer.
    for (const definition of directoryEntries) assert.equal(host.client(ref).availability(definition).available, false, definition.capability_id);
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});
