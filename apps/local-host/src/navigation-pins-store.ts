import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_STATEMENT_SQLITE_VERSION } from "@molis-ai/molis-work-plugin-runtime";
import { atomicWriteFileSync, openExistingHomeBlockDatabase, openHomeBlockDatabase, type HomeTables } from "@molis-ai/molis-work-storage";
import { directoryRegistry, placedDirectoryViews, type PluginDirectory } from "@molis-ai/molis-work-ui-host";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { RUN_DIRECTORY } from "./host-endpoint.js";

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

/**
 * Developer mode is a switch of the Host process, not of the person's settings: it is on when the Host was started with
 * `MOLIS_WORK_DEVELOPER_MODE=1`. The user decided (2026-10-09) that this is the only way to turn it on; there is no Settings
 * toggle. Its only effect is opening the component board (`/__ui/catalog`, D0292); the plugin list, plugin behavior and
 * authorization are the same in either mode.
 */
export function developerMode(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.MOLIS_WORK_DEVELOPER_MODE === "1";
}

/**
 * How far the person has been told about missed runs skipped on their own (scheduled-runs.ts, seven days from `due_at`), owner by
 * owner: the panel says once how many were skipped, and 「知道了」 moves the mark of each owner that answered that summary to the moment
 * it was made. An owner that did not answer (its project was closed, it timed out) keeps its mark, so what ran out there meanwhile is
 * still said once. Owners count only what is expired and not told since (`RunsWindow.expired_after`), so the same summary is not said
 * again after a restart. One instant per owner in `run/expired-seen.json`; a missing or unreadable file means nothing was told yet.
 */
const EXPIRED_SEEN_FILE = "expired-seen.json";
const EXPIRED_SEEN_SCHEMA_VERSION = 1;

export type ExpiredSeen = Readonly<Record<string, string>>;

/** One owner of runs: the project its provider runs in (null: the Home) and the provider. */
export const expiredOwnerKey = (scopeProjectId: string | null, providerId: string) => `${scopeProjectId ?? ""}\u0000${providerId}`;

const isInstant = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));

export function expiredSeen(homeDirectory: string): ExpiredSeen {
  try {
    const record = JSON.parse(readFileSync(join(homeDirectory, RUN_DIRECTORY, EXPIRED_SEEN_FILE), "utf8")) as { schema_version?: unknown; seen?: unknown } | null;
    if (record?.schema_version !== EXPIRED_SEEN_SCHEMA_VERSION || !record.seen || typeof record.seen !== "object" || Array.isArray(record.seen)) return {};
    return Object.fromEntries(Object.entries(record.seen).filter((entry): entry is [string, string] => isInstant(entry[1])));
  } catch { return {}; /* nothing told yet, or a torn file: counted again once */ }
}

/**
 * The person has read the summary made at `through`, which these owners answered: their marks move there, never back and never past
 * `now`. Returns the marks kept.
 */
export function markExpiredSeen(homeDirectory: string, through: string, owners: readonly string[], now: Date): ExpiredSeen {
  const at = Math.min(Date.parse(through), now.getTime()), seen: Record<string, string> = { ...expiredSeen(homeDirectory) };
  for (const owner of owners) {
    const previous = seen[owner];
    if (previous === undefined || Date.parse(previous) < at) seen[owner] = new Date(at).toISOString();
  }
  mkdirSync(join(homeDirectory, RUN_DIRECTORY), { recursive: true, mode: 0o700 });
  atomicWriteFileSync(join(homeDirectory, RUN_DIRECTORY, EXPIRED_SEEN_FILE), `${JSON.stringify({ schema_version: EXPIRED_SEEN_SCHEMA_VERSION, seen })}\n`, { mode: 0o600 });
  return seen;
}

/**
 * What the Host says at start when the SQLite that comes with its Node is not the one the plugin statement check was read
 * against (SQLD-06, specs/sqlite-driver-switch §2.1). `null` when it is the same one, so a Host on the locked Node says nothing.
 *
 * This only says it. `pluginStatementGuard` keeps refusing every statement of a Host on another SQLite, whatever is printed here.
 * The Node version named is the one in the root `.nvmrc` (the repository's pin; the sentence itself does not point at it); tests/sqlite-version-notice.test.ts reads both.
 */
export function sqliteVersionNotice(running: string | undefined = process.versions.sqlite, node: string = process.version): string | null {
  if (running === PLUGIN_STATEMENT_SQLITE_VERSION) return null;
  return `提示：当前 Node（${node}）自带的 SQLite 是 ${running ?? "未知版本"}，插件语句检查审过的是 ${PLUGIN_STATEMENT_SQLITE_VERSION}。`
    + "项目库用的就是这份 SQLite，版本不符时项目库里的插件语句都会被拒绝，数据不受影响。"
    + "请用 Node 24.15.0 运行。";
}

/**
 * The notice for the Host's own Node, with its entry in the Host log (area `host`, keys only) for whoever reads the log file.
 * Returns the sentence for the launcher to print beside its other start lines, or `null` when there is nothing to say.
 */
export function reportSqliteVersion(running: string | undefined = process.versions.sqlite, node: string = process.version): string | null {
  const notice = sqliteVersionNotice(running, node);
  if (notice) hostLog.warn("host", "sqlite_version_unreviewed", undefined, { sqlite: running ?? null, reviewed: PLUGIN_STATEMENT_SQLITE_VERSION, node });
  return notice;
}
