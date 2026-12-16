import type { PluginDirectory, PluginDirectoryEntry } from "./plugin-directory-words.js";
import { UiViewRegistry, type UiPlacedView } from "./view-registry.js";

/** One view a directory entry places in a slot, with its plugin's UUID. */
export interface PlacedDirectoryView {
  readonly id: string;
  readonly entry: PluginDirectoryEntry;
  readonly view: UiPlacedView;
}

export type DirectoryRegistry = UiViewRegistry<PluginDirectoryEntry>;

export function directoryEntryEnabled(entry: PluginDirectoryEntry, active: ReadonlySet<string>): boolean {
  return active.has(entry.plugin_id);
}

/**
 * Every plugin view follows the same UUID selection from its partition.
 */
export function directoryRegistry(directory: PluginDirectory, enabled: readonly string[]): DirectoryRegistry {
  const active = new Set(enabled);
  return new UiViewRegistry(directory.map(entry => ({ manifest: entry, enabled: directoryEntryEnabled(entry, active) })));
}

/**
 * The directory's views in one slot, in the order the Manifests declare (ties as `UiViewRegistry` breaks them). A plugin is placed only when
 * the partition selects its UUID. The shell's rail and the Host's
 * project home both place plugins by this one rule.
 */
export function placedDirectoryViews(registry: DirectoryRegistry, slot: "navigator" | "island" | "side" | "stage"): PlacedDirectoryView[] {
  return registry.placements(slot).map(({ manifest, view }) => ({ id: manifest.plugin_id, entry: manifest, view }));
}

/** Creation entries follow the enabled navigation views in declaration order, then the islands. */
export function creatableKinds(enabled: readonly string[], directory: PluginDirectory) {
  const registry = directoryRegistry(directory, enabled);
  return [...registry.slot("navigator"), ...registry.slot("island")]
    .flatMap(({ plugin_id, creates }) => creates ? [{ plugin_id, ...creates }] : []);
}

/** Enabled plugins that declare a stage view and no navigator or island view: they open at their stage, after the rail's views. */
export function stageOnlyDirectoryViews(registry: DirectoryRegistry): PlacedDirectoryView[] {
  const placed = new Set([...placedDirectoryViews(registry, "navigator"), ...placedDirectoryViews(registry, "island")].map(item => item.id));
  const seen = new Set<string>();
  return placedDirectoryViews(registry, "stage").filter(item => {
    if (placed.has(item.id) || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}
