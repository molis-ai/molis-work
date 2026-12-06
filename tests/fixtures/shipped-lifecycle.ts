// The lifecycle a shipped plugin goes through on Plugin Runtime (W6-02, RAC-1030–RAC-1034 and RAC-1090 on), one walk for every
// plugin the product ships: each in a one-off Home with the product's Host and web server. What the person wrote stays through
// removal from the project and adding back, through a revoked permission and its return, and through an upgrade; uninstalled,
// nothing of it is left to call, after a restart too. The upgrade a shipped plugin gets is a newer build of its package: the Home's
// installation record was written by an older build, and the next start moves the same installation onto this build.
// The tests that use it say which plugins they walk and which they leave to someone else.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, projectActionAvailability, runningPluginPlatform, runningProjectPlatform } from "@molis-ai/molis-work-app-local-host";
import { BUILTIN_PLUGIN_CATALOG } from "@molis-ai/molis-work-app-workbench";
import { sceneConfigurationActions } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import { SqlitePluginRuntimeRepository, pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { isLocalHostHttpError, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { serveTestHost, type TestHostServer, type TestProject } from "./test-home.js";

export type Web = TestHostServer["web"];
/** One action of the plugin, called as the person in the project: for a plugin with no routes of its own (Jelly since batch 112-2). */
export type Call = <Output = unknown>(capability_id: string, version: number, input: unknown) => Promise<Output>;
/** One shipped plugin: where its supervisor runs it, and how the person writes one thing in it and reads back what is there. */
export interface Shipped {
  /** The key the project's plugin list gives it (`/api/settings/projects/<id>/plugins`). */
  readonly key: string;
  readonly plugin_id: string;
  readonly scope: "home" | "project";
  /** A project does not start with it (it is neither personal nor on by default): the person adds it when making the project. */
  readonly joins?: true;
  /**
   * A project plugin that is not personal: taking it out of the project stops the project's installation (`disabled`) and adding it
   * back runs it again, where a personal plugin's installation keeps running whoever may reach it (apps/local-host/src/project-plugin-enablement.ts).
   */
  readonly stops_when_removed?: true;
  /** Another plugin's key whose removal takes this one out of the project (it needs that one, or that one embeds it); adding this back brings it too. */
  readonly removed_by?: string;
  /**
   * A held service the plugin's `write` uses (running a command or a tool, sending out): the walk turns it off in the permission service
   * and sees the plugin still start, that write refused and nothing written. Without one the walk takes back `storage:private`, a
   * scope-default write that no longer stops it (batch 113 P3).
   */
  readonly revoke?: string;
  /** What `titles` answers after `write("first")`; `["first"]` unless the plugin names what it keeps otherwise. */
  readonly kept?: readonly string[];
  write(web: Web, routes: string, title: string, call: Call): Promise<unknown>;
  titles(web: Web, routes: string, call: Call): Promise<string[]>;
}

/**
 * A plugin that keeps a library in each partition (`databases.partition`) runs as its own instance in each partition (batch 107): its
 * installation is the Home's, and its running state is that instance's. Taken out of a project, the instance there stops and the
 * installation stays as it was installed.
 */
export const partitioned = (pluginId: string) => !!BUILTIN_PLUGIN_CATALOG.find(item => item.manifest.plugin_uuid === pluginId)?.manifest.databases?.partition;

/** What the person's own list shows of a thing: its title. */
export const titlesOf = (items: ReadonlyArray<{ title: string }>) => items.map(item => item.title);

type HostOptions = NonNullable<ConstructorParameters<typeof MolisWorkLocalHost>[0]>;
/** The product's Host over the product's web server, as tests/fixtures/test-home.ts makes it, here opened again on the same Home. */
export async function serve(home: string, host: Partial<HostOptions> = {}) {
  const local: MolisWorkLocalHost = new MolisWorkLocalHost({ homeDirectory: home, completeText: null,
    workspacesFor: projectId => withCatalog({ homeDirectory: home }, catalog => catalog.listWorkspaceDirectory(projectId)),
    actionAvailability: projectActionAvailability((options, operation) => withCatalog(options, operation), home), ...host });
  const withCatalog = local.configurePersonalPlanning(home, local.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  const served = await serveTestHost(null, { home, host: local });
  return { ...served, host: local, async shut() { await served.close(); await local.close(); } };
}
export type Served = Awaited<ReturnType<typeof serve>>;

/** What a request answered: 200, or the refusal's status and code. */
export async function answer(request: Promise<unknown>): Promise<number | string> {
  try { await request; return 200; } catch (error) {
    if (isLocalHostHttpError(error)) return error.code ? `${error.status} ${error.code}` : error.status;
    // An action refused as it was called (`Call`): the status the Host's edge gives its kind, and its code.
    const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
    if (typeof code === "string" && code.startsWith("actions.")) return `${actionHttpStatus(error)} ${code}`;
    throw error;
  }
}

/** The actions the build declares for the plugin, as the person's directory in a project names them; a scene declaration brings its three configuration actions too. */
export function declared(pluginId: string): string[] {
  const entry = BUILTIN_PLUGIN_CATALOG.find(item => item.manifest.plugin_uuid === pluginId);
  assert.ok(entry, pluginId);
  const actions = (entry.manifest.actions ?? []).filter(action => action.action.audiences.includes("user")).map(action => `${action.capability_id}@${action.version}`);
  const scenes = (entry.manifest.action_scenes ?? []).flatMap(scene => Object.values(sceneConfigurationActions(scene)).map(action => `${action.capability_id}@${action.version}`));
  return [...actions, ...scenes].sort();
}

/** Where the plugin is, for one Host: its routes in the project, the person's directory, and its installation. */
export function viewOf(served: Served, project: TestProject, plugin: Pick<Shipped, "key" | "plugin_id" | "scope">) {
  const routes = `/projects/${encodeURIComponent(project.project_id)}/api/plugins/${plugin.plugin_id}`;
  const platform = async () => plugin.scope === "home" ? await served.host.homePlugins!.ready()
    : await served.host.withProject(project.reference, runtime => runningProjectPlatform(runtime.store, project.project_id));
  /** The platform the plugin runs on in the project: its own instance there when it is partitioned, else the one above. */
  const own = async () => partitioned(plugin.plugin_id)
    ? await served.host.withProject(project.reference, (runtime: { store: Parameters<typeof runningPluginPlatform>[0] }) => runningPluginPlatform(runtime.store, project.project_id, plugin.plugin_id)) : await platform();
  const call: Call = async <Output,>(capability_id: string, version: number, input: unknown) =>
    await served.host.actionClient(project.reference).invoke(await served.host.localPersonContext(project.reference), { capability_id, version }, input) as Output;
  return {
    routes,
    call,
    platform: async () => { const running = await own(); assert.ok(running, `${plugin.key}: the ${plugin.scope} platform runs`); return running; },
    /** The plugin's actions the person may call in the project now: those of the half the walk follows, or of the scope asked for. */
    async callable(scope?: "home" | "project") {
      const views = await served.host.actionClient(project.reference).discover(await served.host.localPersonContext(project.reference));
      return views.filter(view => view.provider.plugin_id === plugin.plugin_id && view.availability.available && (scope === undefined || view.action.scope === scope))
        .map(view => `${view.capability_id}@${view.version}`).sort();
    },
    async installation() {
      // The running state is the instance's in the partition (batch 109-3, its main-library group instance or its own); while none runs
      // there (taken out of the project), the installation is what the Home's one install table records.
      const record = (await own())?.runtime.list().find(item => item.plugin_id === plugin.plugin_id)
        ?? (await platform())?.runtime.list().find(item => item.plugin_id === plugin.plugin_id);
      return record ? { install_id: record.install_id, state: record.state, manifest_digest: record.manifest_digest, execution: record.execution, grants: [...record.grants] } : null;
    },
  };
}

/** The walk of one shipped plugin from a new project to its uninstall and a restart after it. */
export async function walk(plugin: Shipped, host: Partial<HostOptions> = {}) {
  const home = await mkdtemp(join(tmpdir(), `shipped-lifecycle-${plugin.key}-`));
  const build = pluginManifestDigest(BUILTIN_PLUGIN_CATALOG.find(item => item.manifest.plugin_uuid === plugin.plugin_id)!.manifest);
  const kept = plugin.kept ?? ["first"];
  let served = await serve(home, host);
  let walkFailure: { error: unknown } | undefined;
  try {
    const project = await served.createProject("Lifecycle", plugin.joins ? [plugin.key] : []);
    const settings = `/api/settings/projects/${encodeURIComponent(project.project_id)}/plugins`;
    let at = viewOf(served, project, plugin);

    // Shipped: in every project from the start (or added as the person made it), run by its supervisor with the Host build's trust.
    // What the person may call: the actions it declares for them, but those that need a model (this Home has none).
    const callable = await at.callable();
    assert.ok(callable.length > 0 && callable.every(action => declared(plugin.plugin_id).includes(action)), `${plugin.key}: its own actions, for the person`);
    await plugin.write(served.web, at.routes, "first", at.call);
    assert.deepEqual(await plugin.titles(served.web, at.routes, at.call), kept);
    const first = await at.installation();
    assert.ok(first);
    assert.deepEqual({ state: first.state, manifest_digest: first.manifest_digest, execution: first.execution }, { state: "running", manifest_digest: build, execution: "host" });

    // Taken out of the project: its routes and actions there are refused; a personal plugin's installation keeps running, a project plugin's stops.
    assert.equal(await answer(served.web.delete(settings, { plugin_id: plugin.removed_by ?? plugin.key, expected_revision: await projectPluginRevision(served.web, project.project_id) })), 200);
    assert.equal(await answer(plugin.titles(served.web, at.routes, at.call)), "403 actions.plugin_disabled", `${plugin.key}: removed from the project`);
    assert.deepEqual(await at.callable(), [], `${plugin.key}: nothing of it to call in the project`);
    assert.equal((await at.installation())?.state, partitioned(plugin.plugin_id) ? "installed" : plugin.stops_when_removed ? "disabled" : "running", `${plugin.key}: its installation after removal`);
    // Added back: what was written is there, in the same installation.
    assert.equal(await answer(served.web.post(settings, { plugin_id: plugin.key, expected_revision: await projectPluginRevision(served.web, project.project_id) })), 200);
    assert.deepEqual(await plugin.titles(served.web, at.routes, at.call), kept, `${plugin.key}: added back, with its data`);
    assert.deepEqual(await at.callable(), callable);
    assert.deepEqual(await at.installation(), first, `${plugin.key}: the same installation, running`);

    // A permission taken back. A held service the person turns off in the permission service (batch 113 P3): nothing is checked at the
    // start any more, so the plugin still starts and answers with its data; the call that would use the service is refused where it is used
    // and writes nothing (统筹 12-05 approved, under the user's 12-05 「改测仍存在的拒绝」). Without a held service, the walk narrows the
    // Runtime's own grant of `storage:private`, a scope-default write: it still starts with its data.
    if (plugin.revoke) {
      const service = served.host.permissions!.service;
      const toggle = (enabled: boolean) => service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: project.project_id },
        { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: `plugin:${plugin.plugin_id}`, capability: capability.service(plugin.revoke!), enabled });
      await toggle(false);
      assert.deepEqual(await plugin.titles(served.web, at.routes, at.call), kept, `${plugin.key}: with ${plugin.revoke} off it still starts, with its data`);
      assert.equal(await answer(plugin.write(served.web, at.routes, "refused", at.call)), "400 plugin.grant_denied", `${plugin.key}: using ${plugin.revoke} is refused`);
      assert.deepEqual(await plugin.titles(served.web, at.routes, at.call), kept, `${plugin.key}: the refused call wrote nothing`);
      await toggle(true);
    } else {
      const running = await at.platform();
      await running.runtime.stop(first.install_id);
      running.runtime.grant(first.install_id, first.grants.filter(permission => permission !== "storage:private"));
      await running.runtime.start(first.install_id);
      assert.equal((await at.installation())?.state, "running", `${plugin.key}: its private storage narrowed, it starts on its scope's default`);
      await running.runtime.stop(first.install_id);
      running.runtime.grant(first.install_id, first.grants);
      await running.runtime.start(first.install_id);
    }
    assert.deepEqual(await plugin.titles(served.web, at.routes, at.call), kept, `${plugin.key}: the permission given back`);

    // Upgrade: the Home last ran an older build of the plugin. The next start moves the same installation onto this build.
    await served.shut();
    // One install table, the Home's (batch 109-3): no project library keeps installations.
    const db = new DatabaseSync(homeSqlitePath(home, "plugin-runtime"));
    try {
      const records = new SqlitePluginRuntimeRepository(db), stored = records.get(first.install_id);
      assert.ok(stored);
      records.save({ ...stored, manifest_digest: "sha256:an-older-build" });
    } finally { db.close(); }
    served = await serve(home, host);
    at = viewOf(served, project, plugin);
    assert.deepEqual(await plugin.titles(served.web, at.routes, at.call), kept, `${plugin.key}: the upgrade keeps its data`);
    assert.deepEqual(await at.installation(), { ...first, state: "running", manifest_digest: build }, `${plugin.key}: the same installation, at this build`);
    assert.deepEqual(await at.callable(), callable);

    // Uninstalled: no route, no action, the record says so.
    const upgraded = await at.platform();
    await upgraded.runtime.stop(first.install_id);
    await upgraded.runtime.uninstall(first.install_id, { retain_private_data: false });
    assert.equal((await at.installation())?.state, "uninstalled");
    const uninstalledRoute = "404 actions.missing";
    assert.equal(await answer(plugin.titles(served.web, at.routes, at.call)), uninstalledRoute, `${plugin.key}: uninstalled, its route says so`);
    assert.deepEqual(await at.callable(), []);

    // Neither supervisor installs it again on the next start (W3-06-F-06 for the Home's, BL-755 for a project's).
    await served.shut();
    served = await serve(home, host);
    at = viewOf(served, project, plugin);
    assert.equal(await answer(plugin.titles(served.web, at.routes, at.call)), uninstalledRoute, `${plugin.key}: not there after a restart`);
    // The directory asks the project's platform for the plugin it expects; that also starts the platform a fresh start has not opened yet.
    assert.deepEqual(await at.callable(), []);
    assert.equal((await at.installation())?.state, "uninstalled", `${plugin.key}: still uninstalled after a restart`);
  } catch (error) {
    walkFailure = { error };
    throw error;
  } finally {
    try { await served.shut(); }
    catch (error) {
      if (walkFailure) throw new AggregateError([walkFailure.error, error], "Plugin lifecycle and Host close both failed");
      throw error;
    }
    await rm(home, { recursive: true, force: true });
  }
}
