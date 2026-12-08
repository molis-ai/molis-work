import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, molisWorkHostProjectReference, runningPluginPlatform } from "@molis-ai/molis-work-app-local-host";
import { homeProbePlugin, probePlugin } from "./fixtures/probe-plugin.js";

// BL-588, S-75 ⑥ (RAC-996): in the resident Host, what runs in its process without `host` trust is the Host's test fixtures, as the very objects it
// was given, and nothing else: another definition is refused by the project's Runtime. Batch 113-4 ① removed HomePluginHost; Shelf is a
// fixed platform part (`ShelfPart`) with no plugin install surface.

const denied = (error: unknown) => error instanceof ActionError && error.code === "plugin.in_process_denied";

test("RAC-996 S-75 the project's Runtime runs the Host's fixtures and refuses other unadmitted code in the process", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "in-process-host-"));
  const project = await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "进程内", actor_id: "owner" }));
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const given = probePlugin("inproc"), other = probePlugin("outsider"), otherHome = homeProbePlugin("outsider-home");
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { project: [given.project] } });
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });

  await host.shelf!.ready();
  assert.equal("runtime" in host.shelf!, false, "the fixed platform Shelf mount exposes no plugin install runtime");
  await host.localPersonContext(reference); // looking at the project's actions starts its Runtime
  const projectPlatform = await host.withProject(reference, runtime => runningPluginPlatform(runtime.store, runtime.project_id, given.id));
  assert.ok(projectPlatform, "the project's platform is running");
  assert.equal(projectPlatform.supervisor.state(given.id)?.status, "running", "the project's fixture runs");

  for (const definition of [other.project, otherHome.definition]) {
    assert.throws(() => projectPlatform.runtime.install({ definition, deployment: "local", grants: [] }), denied, "project: a definition the Host was not given");
    assert.deepEqual(projectPlatform.runtime.list().filter(record => record.plugin_id === definition.manifest.plugin_uuid), [], "project: nothing of it was installed");
  }
  // Being the same plugin by name is not being the fixture: a copy of a fixture's definition is another object.
  assert.throws(() => projectPlatform.runtime.install({ definition: { ...given.project }, deployment: "local", grants: [] }), denied);
});
