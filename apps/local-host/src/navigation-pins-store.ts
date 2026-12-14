import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { openExistingHomeBlockDatabase, openHomeBlockDatabase, type HomeTables } from "@molis-ai/molis-work-storage";
import { directoryRegistry, placedDirectoryViews, type PluginDirectory } from "@molis-ai/molis-work-ui-host";

const PIN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

const NAVIGATION_PINS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS navigation_pins (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    plugin_ids_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`;

export const NAVIGATION_PINS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: NAVIGATION_PINS_SCHEMA,
};

const hasTable = (db: ReturnType<typeof openHomeBlockDatabase>, name: string): boolean =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));

/** Valid navigation pin identifier (plain key / plugin UUID). Built-in and external plugins share this exact rule. */
export function isValidNavigationPinId(value: unknown): value is string {
  return typeof value === "string" && PIN_ID_PATTERN.test(value);
}

/** Deduplicate and keep valid pin identifiers in the person's exact chosen order. */
export function normalizeNavigationPins(ids: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const id of ids) {
    if (!isValidNavigationPinId(id) || seen.has(id)) continue;
    seen.add(id);
    normalized.push(id);
  }
  return normalized;
}

/**
 * Initial seed order for a brand-new Home before the person customizes navigation pins: derived strictly from the
 * directory's navigator declarations (ordered identically by ui-host, zero hardcoded plugin names or built-in runtime privilege).
 */
export function defaultNavigationPinSeed(directory: PluginDirectory): string[] {
  const registry = directoryRegistry(directory, directory.map(entry => entry.plugin_id));
  const seen = new Set<string>();
  const seed: string[] = [];
  for (const { id, view } of placedDirectoryViews(registry, "navigator")) {
    if (view.rail !== "core" || seen.has(id)) continue;
    seen.add(id);
    seed.push(id);
  }
  return seed;
}

/**
 * The person's persisted navigation pins for this Home, or `null` when this Home has never saved a choice yet.
 * Reading never creates the Home database. An explicit empty list `[]` is preserved verbatim (never reverted to seed).
 */
export function readStoredNavigationPins(home: string): string[] | null {
  const db = openExistingHomeBlockDatabase(home, NAVIGATION_PINS_HOME_TABLES);
  if (!db) return null;
  try {
    if (!hasTable(db, "navigation_pins")) return null;
    const row = db.prepare("SELECT plugin_ids_json FROM navigation_pins WHERE id = 1").get() as { plugin_ids_json?: string } | undefined;
    if (!row || typeof row.plugin_ids_json !== "string") return null;
    try {
      const parsed: unknown = JSON.parse(row.plugin_ids_json);
      return Array.isArray(parsed) ? normalizeNavigationPins(parsed) : null;
    } catch {
      return null;
    }
  } finally {
    db.close();
  }
}

/** Effective navigation pins for this Home: the person's saved list once set (even empty), else the fresh-Home initial seed. */
export function readNavigationPins(home: string | undefined, seed: () => readonly string[]): string[] {
  if (!home) return normalizeNavigationPins(seed());
  const stored = readStoredNavigationPins(home);
  return stored !== null ? stored : normalizeNavigationPins(seed());
}

/** Seeds initial navigation pins on a fresh Home once; never overwrites an existing user choice (including empty `[]`). */
export function seedNavigationPinsIfAbsent(home: string, seed: readonly string[], at = new Date().toISOString()): string[] {
  const normalized = normalizeNavigationPins(seed);
  const db = openHomeBlockDatabase(home, NAVIGATION_PINS_HOME_TABLES);
  try {
    db.prepare("INSERT OR IGNORE INTO navigation_pins (id, plugin_ids_json, updated_at) VALUES (1, ?, ?)")
      .run(JSON.stringify(normalized), at);
    const row = db.prepare("SELECT plugin_ids_json FROM navigation_pins WHERE id = 1").get() as { plugin_ids_json?: string } | undefined;
    if (row && typeof row.plugin_ids_json === "string") {
      try {
        const parsed: unknown = JSON.parse(row.plugin_ids_json);
        if (Array.isArray(parsed)) return normalizeNavigationPins(parsed);
      } catch {
        /* Fall back to normalized seed if row JSON is corrupted. */
      }
    }
    return normalized;
  } finally {
    db.close();
  }
}

/** Persists the person's exact ordered list of pinned navigation plugins (built-in and external plugins alike, or `[]`). */
export function writeNavigationPins(home: string, pluginIds: readonly string[], at = new Date().toISOString()): string[] {
  const normalized = normalizeNavigationPins(pluginIds);
  const db = openHomeBlockDatabase(home, NAVIGATION_PINS_HOME_TABLES);
  try {
    db.prepare(`INSERT INTO navigation_pins (id, plugin_ids_json, updated_at) VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET plugin_ids_json = excluded.plugin_ids_json, updated_at = excluded.updated_at`)
      .run(JSON.stringify(normalized), at);
    return normalized;
  } finally {
    db.close();
  }
}

/** Pins a plugin (built-in or external) into the Home's navigation pin list, preserving existing order. */
export function pinNavigationPlugin(home: string, pluginId: string, seed: () => readonly string[], at = new Date().toISOString()): string[] {
  if (!isValidNavigationPinId(pluginId)) throw new ActionError("actions.input_invalid", "Invalid navigation pin id", { text_key: "common.error.invalid" });
  const current = readNavigationPins(home, seed);
  if (current.includes(pluginId)) return writeNavigationPins(home, current, at);
  return writeNavigationPins(home, [...current, pluginId], at);
}

/** Unpins any plugin (including fresh-Home seeded defaults) from the Home's navigation pin list. */
export function unpinNavigationPlugin(home: string, pluginId: string, seed: () => readonly string[], at = new Date().toISOString()): string[] {
  const current = readNavigationPins(home, seed);
  return writeNavigationPins(home, current.filter(id => id !== pluginId), at);
}

/** Replaces the Home's navigation pin order with the exact ordered list chosen by the person. */
export function reorderNavigationPins(home: string, pluginIds: readonly string[], at = new Date().toISOString()): string[] {
  if (!Array.isArray(pluginIds) || pluginIds.some(id => !isValidNavigationPinId(id))) {
    throw new ActionError("actions.input_invalid", "Invalid navigation pin list", { text_key: "common.error.invalid" });
  }
  return writeNavigationPins(home, pluginIds, at);
}
