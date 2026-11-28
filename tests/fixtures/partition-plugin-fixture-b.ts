import assert from "node:assert/strict";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { runningPluginPlatform, type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginDefinition, PluginOwnerFilesClient, PluginOwnerFilesWriter, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { homeProbe, serveHomeRuntime } from "./home-runtime.js";
import { ownerFilesProbe } from "./plugin-owner-files.js";

/**
 * A Host fixture plugin's instance in one partition (batch 109-3: a Host's `pluginFixtures.project` run in every partition, in its main-library
 * group instance, installed once in the Home's one install table). Opens the partition's plugins if they are not running yet, and gives the
 * installation `grants` (stopped, granted, started again) the way the person's settings do. Without `grants` the installation keeps its own.
 */
export async function grantPartitionFixture(host: MolisWorkLocalHost, space: { project_id: string; reference: LocalHostProjectReference }, pluginId: string,
  grants?: readonly string[]) {
  const platform = await host.withProject(space.reference, runtime => runningPluginPlatform(runtime.store, space.project_id, pluginId), { activatePlugins: true });
  assert.ok(platform, `${pluginId} runs in ${space.project_id}`);
  const installId = platform.supervisor.state(pluginId)?.install_id;
  assert.ok(installId, `${pluginId} is installed in ${space.project_id}`);
  if (grants) {
    await platform.runtime.stop(installId);
    platform.runtime.grant(installId, [...grants]);
    assert.equal((await platform.supervisor.restart(pluginId)).status, "running");
  }
  return { platform, install: platform.runtime.get(installId) };
}

type StoppingProbe = { definition: PluginDefinition; stopped: unknown[]; behavior: object };

/**
 * `homeProbe`'s real stop hook, for its instance in a partition: the hook still loses its storage authority, and a partition's runtime says so
 * as its activation context does (`plugin.grant_denied`), where the retired Home executor said `actions.forbidden`. Replaces the probe's own.
 */
export function inPartition<Probe extends StoppingProbe>(probe: Probe): Probe {
  probe.definition.stop = async context => {
    let refusal: unknown;
    try { context.services!.storage!.set("after-stop", "refused"); } catch (error) { refusal = error; }
    assert.ok(refusal instanceof Error && "code" in refusal, "the real stop hook must lose its storage authority");
    assert.equal(refusal.code, "plugin.grant_denied");
    // A probe built over `homeProbe` (a job probe) has a `behavior` of its own, without the stop step.
    probe.stopped.push(refusal); await (probe.behavior as { stop?(context: PluginStartContext): Promise<void> }).stop?.(context);
  };
  return probe;
}

/** `homeProbe` for a partition (`inPartition`). */
export const partitionProbe = (name?: string, version?: string) => inPartition(homeProbe(name, version));

/**
 * A probe made a per-partition plugin: a library of its own in each partition (`databases.partition`), which is what gives an ordinary plugin
 * its own files there (batch 108, §4.2③; only a per-partition instance or a Home platform surface may declare `owner_files`). Returns it.
 */
export function withPartitionLibrary<Probe extends { definition: PluginDefinition; owner_files?: { store_name: string } }>(probe: Probe, permissions: { read: string; write: string }): Probe {
  const { manifest } = probe.definition, store = `${manifest.name.toLowerCase().replace(/[^a-z0-9-]/gu, "")}-lib`;
  probe.definition.manifest = { ...manifest, databases: { ...manifest.databases, partition: { store_name: store, version: 1,
    schema: "CREATE TABLE probe_rows (row_id TEXT PRIMARY KEY);", read_permission: permissions.read, write_permission: permissions.write } } };
  return probe;
}

/** `ownerFilesProbe(name, "project")` as a per-partition plugin (`withPartitionLibrary`). */
export const partitionOwnerFilesProbe = (name = "ownerprobe") => {
  const probe = ownerFilesProbe(name, "project");
  return withPartitionLibrary(probe, probe);
};

/**
 * `ownerFileActions` for a per-partition owner-files probe (`partitionOwnerFilesProbe`): a project of its own, the probe granted there, its read
 * and write actions called as the person in that project, and `root`, where that partition keeps this installation's files
 * (`<partition root>/plugin-files/<install id>/<store>`).
 */
export async function partitionOwnerFiles(f: { home: string; host: MolisWorkLocalHost; project(title: string): Promise<{ project_id: string; reference: LocalHostProjectReference }> },
  probe: ReturnType<typeof ownerFilesProbe>, title = "Owner files") {
  const space = await f.project(title), granted = await grantPartitionFixture(f.host, space, probe.id, probe.permissions);
  const action = f.host.actionClient(space.reference), caller = probe.caller(space.project_id);
  const run = {
    read(read: (client: PluginOwnerFilesClient) => unknown) { probe.behavior.read = read; return action.invoke(caller, probe.readAction, {}); },
    write(write: (writer: PluginOwnerFilesWriter) => unknown) { probe.behavior.write = client => client.write(write); return action.invoke(caller, probe.writeAction, {}); },
  };
  const root = join(partitionRoot(f.home, space.project_id), "plugin-files", granted.install.install_id, probe.owner_files.store_name);
  return { space, ...granted, run, root };
}

/**
 * `serveHomeRuntime` with these fixtures in every partition (`pluginFixtures.project`) and one project to work in: `request` is sent in that
 * project (`/projects/<id>` before the path), `homeRequest` at the Home's own paths, and `grant` gives a probe's installation there its grants.
 */
export async function servePartition(t: TestContext, definitions: PluginDefinition[], options: NonNullable<ConstructorParameters<typeof MolisWorkLocalHost>[0]> = {},
  title = "Plugin page", plugins: readonly string[] = []) {
  const served = await serveHomeRuntime(t, { ...options, pluginFixtures: { project: definitions } });
  const space = await served.project(title, plugins), prefix = `/projects/${space.project_id}`;
  const request: typeof served.request = (path, input) => served.request(prefix + path, input);
  return { ...served, space, prefix, request, homeRequest: served.request,
    grant: (probe: { id: string; permissions: readonly string[] }, grants: readonly string[] = probe.permissions) => grantPartitionFixture(served.host, space, probe.id, grants) };
}
