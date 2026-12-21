import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostProjects } from "./project-host-ports.js";
import { watchPluginManifests } from "./effective-plugin-manifests.js";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createMolisWorkLocalHost } from "./project-host.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { PartitionPrivateStorage } from "./partition-private-storage.js";
import { installDatabaseOf, pluginInstallRecords } from "./plugin-install-records.js";
import { partitionInstanceInstallRecords } from "./plugin-platform.js";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { writeProjectRoot } from "@molis-ai/molis-work-module-projects";
import { PLUGIN_DEVELOPMENT_ACTOR_ID, refuseUnusableDevelopmentLanguage, runPluginDevelopment } from "./plugin-development.js";
import { refusePayloadIdentity } from "./management-reference.js";
import { bindProjectArtifacts } from "./declared-types.js";
import type { PluginDevelopmentInput, PluginDevelopmentResult } from "@molis-ai/molis-work-contracts/platform/tooling";
import { pluginHomeFor } from "./home-side.js";
import { installHostUiText } from "./ui-text-provider.js";

/**
 * The Hosts made for the developer door (BL-588, S-75 ⑥) have no Home, or only the validated development state's own Home; each is closed when its run ends. The door runs
 * the developer's own source in the Host's process, so it takes only a Host made for that, never an ordinary Host or the Host of a person's Home.
 */
const developmentHosts = new WeakMap<HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostProjects, string | null>();

/** A Host for `developInPrivateHost` alone: no Home, nothing of the person's, the caller closes it. */
export function createPrivateDevelopmentHost(): HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostProjects {
  const host = createMolisWorkLocalHost();
  developmentHosts.set(host, null);
  return host;
}

/**
 * Why the development door refused the state directory it was given: an ordinary nonempty directory (it may be a person's own folder,
 * so nothing is written into it), or a development marker this version does not read. Neither is the plugin's Manifest.
 */
const developmentErrors = defineErrorCodes("host", {
  plugin_development_directory_occupied: "invalid",
  plugin_development_directory_unsupported: "invalid",
});

/**
 * Development data is explicitly separate from the user's catalog and existing projects. The development Home never has a catalog, so
 * nothing in it was ever switched off: its Host counts every shipped plugin as a member, for the plugin under development to call.
 */
export async function runLocalPluginDevelopment(input: {
  directory: string;
  /** Where the run keeps its Home and library between runs; left out, a new temporary directory. */
  state_directory?: string;
  /** Left out, every permission the Manifest declares. */
  grants?: string[];
  /** The language the run renders in (`--locale`); left out, the plugin's default. */
  locale?: string;
}): Promise<PluginDevelopmentResult> {
  const directory = resolve(input.state_directory ?? await mkdtemp(join(tmpdir(), "molis-plugin-dev-")));
  const markerName = ".molis-work-plugin-development.json";
  const marker = { kind: "molis-work-plugin-development", schema_version: 1 };
  // A state directory that is already there is judged before the plugin directory is read: a nonempty ordinary directory or an unsupported
  // marker is refused without opening the plugin's code or manifest. A missing state directory is still created only after the language check,
  // so a wrong `--locale` leaves nothing behind.
  const existingNames = await readdir(directory).catch(error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
  if (existingNames !== null) {
    if (existingNames.includes(markerName)) {
      let existing: unknown;
      try {
        existing = JSON.parse(await readFile(join(directory, markerName), "utf8"));
      } catch {
        throw developmentErrors.plugin_development_directory_unsupported("Unsupported plugin development directory", { key: "workbench.local.error.development-unsupported" }, { state_directory: directory });
      }
      if (!existing || typeof existing !== "object" || Array.isArray(existing)
        || (existing as Record<string, unknown>).kind !== marker.kind
        || (existing as Record<string, unknown>).schema_version !== marker.schema_version) {
        throw developmentErrors.plugin_development_directory_unsupported("Unsupported plugin development directory", { key: "workbench.local.error.development-unsupported" }, { state_directory: directory });
      }
    } else if (existingNames.length) {
      throw developmentErrors.plugin_development_directory_occupied("Development directory is occupied", { key: "workbench.local.error.development-occupied" }, { state_directory: directory });
    }
  }
  // An existing state directory is opened before the language check too: a Home that already holds unadopted files is refused
  // (memory.unavailable) before the plugin directory is read. A new or empty directory is still made only after that check, so a wrong
  // --locale leaves no marker behind.
  let host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostProjects;
  const homeDirectory = join(directory, "home");
  if (existingNames?.includes(markerName)) {
    host = createMolisWorkLocalHost({ homeDirectory, membersWithoutCatalog: "every shipped plugin" });
    developmentHosts.set(host, homeDirectory);
    try { await refuseUnusableDevelopmentLanguage(input.directory, input.locale); }
    catch (error) { await host.close(); throw error; }
  } else {
    await refuseUnusableDevelopmentLanguage(input.directory, input.locale);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, markerName), JSON.stringify(marker) + "\n", { flag: "wx" });
    host = createMolisWorkLocalHost({ homeDirectory, membersWithoutCatalog: "every shipped plugin" });
    developmentHosts.set(host, homeDirectory);
  }
  const projectId = "plugin-development";
  try {
    const reference = molisWorkHostProjectReference({ databasePath: join(directory, "development.db"), projectId });
    return await developInPrivateHost(host, reference, { directory: input.directory, project_id: projectId,
      ...(input.grants === undefined ? {} : { grants: input.grants }), ...(input.locale === undefined ? {} : { locale: input.locale }) });
  } finally { await host.close(); }
}


/** Host function for the isolated developer door; it is never a plugin capability. */
export async function developInPrivateHost(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostProjects, reference: LocalHostProjectReference, input: PluginDevelopmentInput): Promise<PluginDevelopmentResult> {
  if (!developmentHosts.has(host)) throw new ActionError("actions.forbidden", "Plugin development requires an isolated development host", { text_key: "workbench.local.error.development-isolated" });
  // The plugin's `t` reads the process's text context; this door has no web server to have installed it.
  installHostUiText();
  const request = structuredClone(input);
  if (request.project_id !== reference.project_id.trim()) throw new ActionError("actions.scope_mismatch", "Development project is not open", { text_key: "common.error.forbidden" });
  refusePayloadIdentity(request, ["audit_actor_id"]);
  return host.withProject(reference, async runtime => {
    if (request.project_id !== runtime.project_id) throw new ActionError("actions.scope_mismatch", "Development project is not open", { text_key: "common.error.forbidden" });
    // The development project has no catalog to give it a root row, so it is made here; any plugin initializes its own tables when started.
    writeProjectRoot(runtime.store.db, runtime.project_id, new Date().toISOString());
    const devHome = developmentHosts.get(host) ?? null;
    const privateStorage = new PartitionPrivateStorage({
      homeDirectory: devHome,
      partitionRoot: runtime.store.path && runtime.store.path !== ":memory:" ? dirname(runtime.store.path) : null,
    });
    // The run's installation is kept where the project's are (the state's Home install table, or the store beside a Home-less library);
    // that it runs is this run's alone, as an instance's is, so the durable row says installed while the run's own reads say running.
    const installs = installDatabaseOf(runtime.store.db);
    const repository = installs ? partitionInstanceInstallRecords(installs) : pluginInstallRecords(runtime.store.db);
    try {
      return await runPluginDevelopment(request, { project_id: runtime.project_id, actor_id: PLUGIN_DEVELOPMENT_ACTOR_ID,
        ...(devHome ? { home: pluginHomeFor(devHome) } : {}),
        projectLibrary: typeof runtime.store.db.name === "string" ? { db: runtime.store.db, path: runtime.store.db.name } : null,
        actions: { registry: host.actionRegistry(reference), client: { ...host.actionClient(reference), ...host.syncActionClient(reference) }, scenes: host.sceneClient(reference), project_id: runtime.project_id },
        artifacts: runtime.artifacts, processItems: runtime.processItems, ui: new UiHost(),
        repository, bindInstallation: (view, grants) => {
          // The run's plugin counts as enabled in its project, while it is installed or running, as a supervisor's would (113 P 0a, C-09).
          const leaveDirectory = watchPluginManifests(view, runtime.project_id, devHome ?? undefined);
          const releaseArtifacts = bindProjectArtifacts(runtime.store.db, view);
          const inEffect = (pluginId: string) => view.effectiveManifests().find(manifest => manifest.plugin_uuid === pluginId);
          const releaseEnabled = host.runsPluginsBeside(runtime.project_id, { enabledPluginIds: () => view.effectiveManifests().map(manifest => manifest.plugin_uuid),
            manifest: inEffect, grantsOf: pluginId => inEffect(pluginId) ? grants() : undefined });
          return () => { releaseEnabled(); releaseArtifacts(); leaveDirectory(); };
        },
        privateStorageFor: (context, manifest) => privateStorage.forPlugin(context, manifest),
        deleteInstallationData: id => privateStorage.deleteInstallationData(id) });
    } finally { privateStorage.close(); }
  });
}
