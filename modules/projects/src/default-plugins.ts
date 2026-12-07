import { readFileSync } from "node:fs";
import type { ProjectPluginId } from "@molis-ai/molis-work-contracts/modules/projects";

interface DefaultProjectPluginsPreset {
  readonly initial_plugin_uuids?: readonly string[];
}

function loadDefaultInitialPluginUuids(): readonly string[] {
  const raw = JSON.parse(
    readFileSync(new URL("../presets/default-project-plugins.json", import.meta.url), "utf8"),
  ) as DefaultProjectPluginsPreset;
  if (!Array.isArray(raw.initial_plugin_uuids)) return [];
  return raw.initial_plugin_uuids.filter((uuid): uuid is string => typeof uuid === "string" && uuid.length > 0);
}

/**
 * Product setup preset: the plugin UUIDs turned on when a new project or personal space starts (Decision 66 / D-01).
 * Kept as data in `modules/projects/presets/default-project-plugins.json` rather than a built-in-only compile-time
 * `default_enabled` registration flag; stored as ordinary membership and freely removable afterwards.
 */
export const DEFAULT_INITIAL_PROJECT_PLUGIN_UUIDS: readonly string[] = Object.freeze(loadDefaultInitialPluginUuids());

export interface DefaultProjectPluginCatalogEntry {
  readonly project_plugin_id: ProjectPluginId;
  readonly manifest: { readonly plugin_uuid: string };
}

/** Resolves the preset UUIDs to their catalog `project_plugin_id`s in preset order. */
export function defaultInitialProjectPluginIds(
  catalog: readonly DefaultProjectPluginCatalogEntry[],
): ProjectPluginId[] {
  const byUuid = new Map(catalog.map(entry => [entry.manifest.plugin_uuid, entry.project_plugin_id]));
  const result: ProjectPluginId[] = [];
  for (const uuid of DEFAULT_INITIAL_PROJECT_PLUGIN_UUIDS) {
    const id = byUuid.get(uuid);
    if (id !== undefined && !result.includes(id)) result.push(id);
  }
  return result;
}
