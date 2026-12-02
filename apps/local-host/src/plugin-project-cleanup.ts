import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { namedProjectDataLabel } from "./project-deletion-words.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { hasPluginBackground } from "./plugin-background-service.js";
import { projectDeletedHooksFor, type ProjectDeletedOwner } from "./project-deleted-hooks.js";

/**
 * What the Host's start list says of a shipped plugin's data of a project: the owner's id in the deletion receipt (its
 * `project_plugin_id`). What goes is what the Manifest declares (PG-024), and no code of the plugin's clears it. Project owner
 * identity comes from the trusted catalog, never from a plugin contribution.
 */
export interface PluginProjectCleanup {
  readonly owner_id: string;
}

/** A Home plugin as the deletion sees it: who owns its data of a project, and its library when that is partitioned by project. */
export interface PluginProjectCleanupEntry {
  readonly definition: PluginDefinition;
  readonly localePacks: PluginTextReader | null;
  readonly project_data?: PluginProjectCleanup;
}

/** An owner id the start list gives is the Host's to give: one per plugin, and never for a plugin run in the sandbox. */
export function assertProjectCleanupEntries(entries: readonly Pick<PluginProjectCleanupEntry, "definition" | "project_data">[]): void {
  const owners = new Set<string>();
  for (const owner of entries.flatMap(entry => entry.project_data ? [{ ...entry.project_data, sandbox: entry.definition.execution === "sandbox" }] : [])) {
    if (owner.sandbox || !owner.owner_id || owners.has(owner.owner_id)) {
      throw new ActionError("actions.forbidden", "项目清理只接受可信且唯一的 Home 插件数据主人");
    }
    owners.add(owner.owner_id);
  }
}

/** What the deletion asks of the executor (`HomePluginExecutor`): stop the installation's background executions accepted in the project. */
export interface PluginProjectLibraries {
  stopProjectBackground(installId: string, projectId: string): Promise<void> | undefined;
}

/**
 * The wrapper lives until all activations stop; each delivery reads the currently installed record. In one turn, as the deletion needs
 * (W5-01-RPC-01): the platform stops the background executions the installation accepted in the project (PG-038). A plugin with its own library in each partition (`databases.partition`) has no step here: the library goes with the partition's
 * directory. A plugin with background work and no data of a project gets a step of its own that
 * only stops that work; the confirmation lists the work that will stop.
 */
export function registerPluginProjectCleanup(home: string, runtime: PluginRuntime, entries: readonly PluginProjectCleanupEntry[],
  libraries: PluginProjectLibraries): () => void {
  const hooks = projectDeletedHooksFor(home);
  const dispose = entries.flatMap(entry => {
    const pluginId = entry.definition.manifest.plugin_uuid, signature = entry.definition.manifest.publisher.signature;
    const stopBackground = (projectId: string) => {
      const record = runtime.list().find(item => item.plugin_id === pluginId && item.publisher_signature === signature && item.state !== "uninstalled");
      return { record, settled: record ? libraries.stopProjectBackground(record.install_id, projectId) : undefined };
    };
    const owner = cleanupOwner(entry, stopBackground);
    return owner ? [hooks.register(owner)] : [];
  });
  return () => { for (const release of dispose.reverse()) release(); };
}

type StopBackground = (projectId: string) => { record: PluginInstanceRecord | undefined; settled: Promise<void> | undefined };

function cleanupOwner(entry: PluginProjectCleanupEntry, stopBackground: StopBackground): ProjectDeletedOwner | null {
  const { manifest } = entry.definition;
  return hasPluginBackground(entry.definition) ? { id: `plugin-background:${manifest.plugin_uuid}`, ...namedProjectDataLabel("workbench.project-deletion.background", manifest, entry.localePacks), async clear(projectId) { await stopBackground(projectId).settled; } } : null;
}
