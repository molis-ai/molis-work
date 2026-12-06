import type { SpaceSyncPolicy } from '@molis-ai/molis-work-contracts/modules/sync-replication';

export type SyncSelection = SpaceSyncPolicy['selections'][number];
export interface SyncSelectionCollection {
  readonly selection: SyncSelection;
  readonly dependencies: readonly SyncSelection[];
}

/** Shared by the bundled consent dialog and inline settings. Roots with missing or circular dependencies cannot be selected. */
export function syncSelectionGraph(collections: readonly SyncSelectionCollection[]) {
  const key = (item: SyncSelection) => JSON.stringify([
    item.plugin_id, item.publisher_id, item.publisher_signature, item.collection_id, item.schema_version,
  ]);
  const known = new Map(collections.map(row => [key(row.selection), row]));
  const closures = new Map<string, ReadonlySet<string> | null>();
  const visiting = new Set<string>();
  const visit = (id: string): ReadonlySet<string> | null => {
    if (closures.has(id)) return closures.get(id) ?? null;
    const row = known.get(id);
    if (!row || visiting.has(id)) return null;
    visiting.add(id);
    const result = new Set([id]);
    for (const dependency of row.dependencies ?? []) {
      const required = visit(key(dependency));
      if (!required) {
        visiting.delete(id);
        closures.set(id, null);
        return null;
      }
      for (const entry of required) result.add(entry);
    }
    visiting.delete(id);
    closures.set(id, result);
    return result;
  };
  const expand = (roots: readonly SyncSelection[]) => {
    const selected = new Set<string>();
    for (const root of roots) for (const id of visit(key(root)) ?? []) selected.add(id);
    return selected;
  };
  const exclude = (selected: ReadonlySet<string>, removed: string) => {
    const excluded = new Set([removed]);
    const dependents = new Map<string, string[]>();
    for (const [id, row] of known) {
      for (const dependency of row.dependencies ?? []) {
        const required = key(dependency);
        const list = dependents.get(required) ?? [];
        list.push(id);
        dependents.set(required, list);
      }
    }
    // A Set iterator also visits new entries, including dependents of dependents.
    for (const id of excluded) for (const dependent of dependents.get(id) ?? []) excluded.add(dependent);
    return new Set([...selected].filter(id => !excluded.has(id)));
  };
  return { key, expand, exclude };
}
