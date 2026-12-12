import { matchDeclaredPageRoute, type DeclaredPageRouteMatch } from "@molis-ai/molis-work-plugin-sdk";
import { directoryEntryEnabled, type PluginDirectory, type PluginDirectoryEntry } from "@molis-ai/molis-work-ui-host";
import { runningPluginDirectory } from "./plugin-directory.js";
import { captureRuntimeStageOwner, type RuntimeStageOwner } from "./project-plugin-stages.js";
import { projectPluginPlatform, projectPluginPlatforms, type ProjectPluginState } from "./project-plugins.js";

export interface ProjectPageRoute extends DeclaredPageRouteMatch {
  readonly owner: RuntimeStageOwner;
  readonly directoryEntry: PluginDirectoryEntry;
}

/** The same per-partition installations supply the shell's entries, declared URLs and side tabs. */
export function partitionUiDirectory(state: ProjectPluginState, home?: string): PluginDirectory {
  return projectPluginPlatforms(state).flatMap(platform => runningPluginDirectory(platform.supervisor, home));
}

export function matchPageRoute(url: URL, state: ProjectPluginState, directory: PluginDirectory, shown: readonly string[]): ProjectPageRoute | null {
  const enabled = new Set(shown);
  for (const entry of directory) {
    if (!directoryEntryEnabled(entry, enabled)) continue;
    const platform = projectPluginPlatform(state, entry.plugin_id);
    const manifest = platform?.supervisor.manifest(entry.plugin_id);
    if (!manifest?.ui.page_routes?.length || manifest.plugin_uuid !== entry.plugin_id) continue;
    const match = matchDeclaredPageRoute([manifest], url.pathname, url.searchParams);
    if (!match) continue;
    const owner = captureRuntimeStageOwner(platform, "project", { project_plugin_id: entry.id, manifest });
    if (owner) return { ...match, owner, directoryEntry: entry };
  }
  return null;
}
