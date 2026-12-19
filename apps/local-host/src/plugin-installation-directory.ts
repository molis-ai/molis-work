import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstallationClient, PluginInstanceRecord, PluginManifest, PluginRuntimeRepository, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertCapturedPluginActionCurrent, currentPluginInvocation, readInstalledManifest } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { installedManifestMatches } from "./installed-stage-identity.js";
import { installDatabaseOf, pluginInstallRecords } from "./plugin-install-records.js";
import { pluginInstalledProjects } from "./plugin-installed-projects.js";
import { PLUGINS_READ_PERMISSION } from "./plugin-service-permissions.js";
import { preinstalledEntryOf } from "./preinstalled-packages.js";

/** What the Runtime's repository can answer for the scope it is in; `projects()` is added where the Host knows the Home. */
export type InstallationDirectoryClient = Pick<PluginInstallationClient, "list" | "get">;
type ManifestReader = (pluginId: string) => PluginManifest | undefined;
const readers = new WeakMap<object, Set<ManifestReader>>();

/** Platforms sharing one project library contribute names; the Runtime repository remains the installation owner. */
export function openPluginInstallationDirectory(db: PluginRuntimeDatabase, records: PluginRuntimeRepository, manifest: ManifestReader) {
  const sources = readers.get(db) ?? new Set<ManifestReader>(); readers.set(db, sources); sources.add(manifest);
  let active = true;
  const view = (record: PluginInstanceRecord) => {
    const declared = declaredManifest(db, record);
    return { install_id: record.install_id, installation_generation: record.installation_generation, plugin_id: record.plugin_id,
      publisher_id: record.publisher_id, name: declared?.name ?? record.plugin_id, state: record.state };
  };
  const current = () => { if (!active) throw new ActionError("actions.forbidden", "Plugin installation directory is closed", { text_key: "common.error.forbidden" }); };
  const client: InstallationDirectoryClient = Object.freeze({
    list: () => { current(); return records.list().filter(record => record.state !== "uninstalled").map(view); },
    get: (installId: string) => { current(); const record = records.get(installId); return record ? view(record) : null; },
  });
  return { client, dispose() { active = false; sources.delete(manifest); if (!sources.size) readers.delete(db); } };
}

/**
 * The Manifest an installation was installed with: the release's list's for a row running a listed package (its UUID, package digest and
 * Manifest digest are the list's, so the stored copy is the same Manifest), else a running platform's, else its stored installation manifest.
 */
function declaredManifest(given: PluginRuntimeDatabase, record: PluginInstanceRecord): PluginManifest | undefined {
  const listed = preinstalledEntryOf(record)?.manifest;
  if (installedManifestMatches(record, listed)) return listed;
  // A partition keeps no installation of its own: its installations, and their manifests, are in the Home install table (batch 109).
  const db = installDatabaseOf(given) ?? given;
  for (const read of readers.get(db) ?? []) { const candidate = read(record.plugin_id); if (installedManifestMatches(record, candidate)) return candidate; }
  const stored = readInstalledManifest(db, record) ?? undefined;
  return installedManifestMatches(record, stored) ? stored : undefined;
}

/** Every installation of a project that has not been uninstalled, each with the Manifest it was installed with (undefined when that cannot be read). */
export function installedPluginEntries(db: PluginRuntimeDatabase, keptFor?: string): Array<{ record: PluginInstanceRecord; manifest: PluginManifest | undefined }> {
  return pluginInstallRecords(db).list().flatMap(record => record.state !== "uninstalled"
    ? [{ record, manifest: declaredManifest(db, record) }]
    : record.plugin_id === keptFor && record.retain_private_data ? [{ record, manifest: undefined }] : []);
}

/** A project's installation and its Manifest, for a check that needs what it declares; `null` when it is not installed there. */
export function installedPluginManifest(db: PluginRuntimeDatabase, install_id: string): { record: PluginInstanceRecord; manifest: PluginManifest } | null {
  const record = pluginInstallRecords(db).get(install_id);
  const manifest = record && record.state !== "uninstalled" ? declaredManifest(db, record) : undefined;
  return record && manifest ? { record, manifest } : null;
}

/** Read only the installation in the scope of this request. */
export async function installedPluginManifestFor<Reference>(install_id: string, plugin_id: string,
  home: { installation(id: string): PluginInstanceRecord | null; manifestOf(id: string): PluginManifest | undefined } | undefined,
  inProject: (reference: Reference) => Promise<{ record: PluginInstanceRecord; manifest: PluginManifest } | null>, reference: Reference | null | undefined) {
  if (reference === null) return null;
  let record: PluginInstanceRecord | null | undefined, manifest: PluginManifest | undefined;
  if (reference === undefined) {
    record = home?.installation(install_id);
    if (record?.plugin_id === plugin_id) manifest = home?.manifestOf(plugin_id);
  } else {
    const installed = await inProject(reference);
    record = installed?.record;
    manifest = installed?.manifest;
  }
  return record?.install_id === install_id && record.plugin_id === plugin_id && record.state !== "uninstalled"
    && installedManifestMatches(record, manifest) ? manifest : null;
}

/**
 * `homeDirectory` is given to a Home activation only (`projectId` null): it is what `projects()` reads, the projects of that Home in which
 * this plugin (`manifest.plugin_uuid`, never an argument) is installed or kept. A project activation is refused that call.
 */
export function pluginInstallationsFor(manifest: PluginManifest, context: PluginStartContext, projectId: string | null,
  source: InstallationDirectoryClient | undefined, assertActive: () => void, homeDirectory?: string): PluginInstallationClient | undefined {
  if (!source) return undefined;
  const check = () => {
    assertActive(); context.requireGrant(PLUGINS_READ_PERMISSION);
    const scope = currentPluginInvocation();
    assertCapturedPluginActionCurrent(scope, context);
    // A Home instance's call carries the project it was made from: only a project instance is held to its own.
    if (projectId !== null && scope && scope.caller.project_id !== projectId) throw new ActionError("actions.forbidden", "Installation query belongs to another project", { text_key: "common.error.forbidden" });
  };
  return Object.freeze({
    list: () => { check(); return source.list(); },
    get: (id: string) => { check(); return source.get(id); },
    projects: () => {
      check();
      if (projectId !== null || homeDirectory === undefined) throw new ActionError("actions.forbidden", "Only the Home instance can list the plugin's projects", { text_key: "common.error.forbidden" });
      return pluginInstalledProjects(homeDirectory, manifest.plugin_uuid);
    },
  });
}
