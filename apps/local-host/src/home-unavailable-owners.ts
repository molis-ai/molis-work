import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_LIBRARIES_DIRECTORY } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { AUTOMATION_OFFERS_PATH, AUTOMATION_PREFERENCES_PATH } from "@molis-ai/molis-work-service-automation-recommender";
import { UI_LOCALE_RELATIVE_PATH } from "@molis-ai/molis-work-service-appearance";
import { HOME_SECURITY_DIRNAME, OWNER_FILES_DIRECTORY } from "@molis-ai/molis-work-storage";
import { SHELF_PLUGIN_ID } from "@molis-ai/molis-work-module-shelf/surface";
import { matchesPartitionPattern, PARTITION_PATTERN, partitionOfRelativePath } from "@molis-ai/molis-work-module-projects";
import { homeStores } from "./home-stores.js";
import { hostLog } from "./host-log.js";

/**
 * Where a person meets a store when it cannot be used: the part of the product that stops with it, and nothing else. `project` and `plugin`
 * blocks name the project by the path; `home` is for a store every part depends on (the secrets file).
 */
export type UnavailableBlock =
  | { readonly kind: "projects" }
  | { readonly kind: "project" }
  | { readonly kind: "plugin"; readonly plugin_id: string }
  | { readonly kind: "setting"; readonly page: string }
  | { readonly kind: "shelf" }
  | { readonly kind: "home" };

/**
 * Why a part of the product cannot be used. A Home store from a newer version is `store_too_new`, which no reload or moving aside on this
 * version mends; one at an older version or another shape is `structure_mismatch` (zero migration: refused, never converted, and moving it
 * aside lets it be created again). The `upgrade_*` reasons come from a plugin's own tables, which its own steps change.
 */
export type UnavailableReason = "upgrade_failed" | "upgrade_activation_failed" | "store_too_new" | "structure_mismatch";

/** What the page says about a store an open refused: the part that stops, why, and the number to quote. */
export interface UnavailableOwner {
  readonly block: UnavailableBlock;
  /** The project the store belongs to, for a `project` or `plugin` block whose path is a project's; null otherwise. */
  readonly project_id: string | null;
  readonly reason: UnavailableReason;
  readonly diagnostic_id: string;
}

const REASON_OF_CODE: Readonly<Record<string, UnavailableReason>> = {
  "storage.schema_version_mismatch": "structure_mismatch",
  "storage.schema_structure_mismatch": "structure_mismatch",
};

/** A store refusal as the explanation needs it: what refused, which store (relative to the Home), and whether it came from a newer version. */
export interface StoreRefusal { readonly code: string; readonly path: string; readonly newer?: boolean }

/** Whether a refusal's details say the store is from a newer version: the platform's `found`/`expected`, or a plugin's recorded/declared. */
function fromNewerVersion(details: Readonly<Record<string, unknown>> | undefined): boolean {
  const { found, expected, recorded_version: recorded, declared_version: declared } = details ?? {};
  return (typeof found === "number" && typeof expected === "number" && found > expected)
    || (typeof recorded === "number" && typeof declared === "number" && recorded > declared);
}

/** The refusal an open raised for a store of this Home, by its code and the path it names (relative to the Home, never absolute). */
export function storeRefusal(error: unknown): StoreRefusal | undefined {
  if (!(error instanceof ActionError) || !(error.code in REASON_OF_CODE)) return undefined;
  const details = error.details as Readonly<Record<string, unknown>> | undefined, path = details?.path;
  return typeof path === "string" && path.length > 0 ? { code: error.code, path, newer: fromNewerVersion(details) } : undefined;
}

/** The number a person can quote and the log can be searched by. It is a digest, so it carries neither the path nor anything in the store. */
export function diagnosticId(relativePath: string): string {
  return `D-${createHash("sha256").update(relativePath).digest("hex").slice(0, 8).toUpperCase()}`;
}

/**
 * Which part each platform library stops with. One that is not here stops the whole Home's explanation, which is what it means for a store
 * the platform keeps for everyone: plugin runtime records, placement, originals. A page named here is a row of the settings directory.
 */
const PLATFORM_LIBRARY_BLOCKS: Readonly<Record<string, UnavailableBlock>> = {
  sync: { kind: "setting", page: "sync" },
  assistant: { kind: "setting", page: "assistant" },
  "agent-definitions": { kind: "setting", page: "kit" },
  "agent-declarations": { kind: "setting", page: "kit" },
  connectors: { kind: "setting", page: "connections" },
  functions: { kind: "setting", page: "kit" },
  characters: { kind: "setting", page: "characters" },
  memory: { kind: "setting", page: "memory" },
};

const HOME: UnavailableBlock = { kind: "home" };

/** The Home's stores by path pattern (`*` one directory name, `<partition>` any partition's root), and the part each one stops. */
function storeBlocks(): readonly (readonly [string, UnavailableBlock])[] {
  return [
    [join("projects", "catalog.db"), { kind: "projects" }],
    [`${PARTITION_PATTERN}/molis-work.db`, { kind: "project" }],
    ...homeStores().stores.filter(store => store.library !== undefined)
      .map(store => [join(store.path, store.library!.file ?? `${store.path}.db`), PLATFORM_LIBRARY_BLOCKS[store.path] ?? HOME] as const),
    [AUTOMATION_PREFERENCES_PATH, { kind: "projects" }],
    [AUTOMATION_OFFERS_PATH, { kind: "projects" }],
    [join("config", "mcp-tools.json"), { kind: "setting", page: "runtimes" }],
    [join("config", "onboarding.json"), HOME],
    [join("config", "project-arrival.json"), { kind: "projects" }],
    [UI_LOCALE_RELATIVE_PATH, { kind: "setting", page: "appearance" }],
    [join("browser", "sites.json"), { kind: "setting", page: "assistant" }],
    [join("computer", "settings.json"), { kind: "setting", page: "assistant" }],
    [join("computer", "records", "*", "record.json"), { kind: "setting", page: "assistant" }],
    [join(OWNER_FILES_DIRECTORY, SHELF_PLUGIN_ID, "catalog.json"), { kind: "shelf" }],
    [join(HOME_SECURITY_DIRNAME, "secrets.json"), HOME],
    [join("runtime-integrations", "*.json"), { kind: "setting", page: "runtimes" }],
  ];
}

/** A plugin's own library, in the Home (`libraries/<plugin_uuid>.db`) or in a partition: the plugin is the part that stops. */
function pluginLibraryBlock(path: string): UnavailableBlock | undefined {
  const inHome = matchesPartitionPattern(`${PLUGIN_LIBRARIES_DIRECTORY}/*`, path), inPartition = matchesPartitionPattern(`${PARTITION_PATTERN}/${PLUGIN_LIBRARIES_DIRECTORY}/*`, path);
  return (inHome || inPartition) && path.endsWith(".db") ? { kind: "plugin", plugin_id: basename(path, ".db") } : undefined;
}

/**
 * Only asked when an open has refused a store, so a Home that works pays nothing for it. It matches the path by string: no directory is
 * listed and no store is opened. A path that is none of this Home's stores gets no explanation: the caller lets its error through as it is
 * (RAC-403).
 */
export function describeUnavailable(refusal: StoreRefusal): UnavailableOwner | undefined {
  const block = pluginLibraryBlock(refusal.path) ?? storeBlocks().find(([pattern]) => matchesPartitionPattern(pattern, refusal.path))?.[1];
  if (!block) return undefined;
  return { block, project_id: block.kind === "project" || block.kind === "plugin" ? partitionOfRelativePath(refusal.path) : null,
    reason: refusal.newer ? "store_too_new" : REASON_OF_CODE[refusal.code] ?? "structure_mismatch", diagnostic_id: diagnosticId(refusal.path) };
}

/** A plugin's own tables, refused by the plugin's own version and upgrade checks (`packages/plugin-runtime`). */
const PLUGIN_TABLE_REASON: Readonly<Record<string, UnavailableReason>> = {
  "plugin.project_database.upgrade_failed": "upgrade_failed",
  "plugin.project_database.upgrade_out_of_scope": "upgrade_failed",
  "plugin.project_database.upgrade_nondeterministic": "upgrade_failed",
  "plugin.upgrade_validation_failed": "upgrade_failed",
  "plugin.home_database.version_mismatch": "upgrade_failed",
  "plugin.project_database.version_mismatch": "upgrade_failed",
  "plugin.project_database.store_too_new": "store_too_new",
  "plugin.upgrade_activation_failed": "upgrade_activation_failed",
};

export const isPluginTableRefusal = (code: string): boolean => Object.hasOwn(PLUGIN_TABLE_REASON, code) || Object.hasOwn(REASON_OF_CODE, code);

/**
 * Why a plugin stopped over its own tables, when their version is the reason: the plugin's stage then draws the card instead of a restart.
 * `library` is the file the tables are in (a project's library), or null for a Home plugin's. A refusal of any other kind gets nothing, and
 * the stage says what it always said.
 */
export function describePluginTablesRefusal(home: string, pluginId: string, library: string | null,
  refusal: { readonly code: string; readonly details?: Readonly<Record<string, unknown>> }): UnavailableOwner | undefined {
  if (!isPluginTableRefusal(refusal.code)) return undefined;
  let reason = Object.hasOwn(PLUGIN_TABLE_REASON, refusal.code) ? PLUGIN_TABLE_REASON[refusal.code] : REASON_OF_CODE[refusal.code];
  if (!reason) return undefined;
  if (fromNewerVersion(refusal.details)) reason = "store_too_new";
  let path = `${library ?? "home"}#${pluginId}`;
  try { if (library) path = `${relative(realpathSync(home), realpathSync(library))}#${pluginId}`; }
  catch { /* A library whose path cannot be resolved is named by what was given; the refusal itself still says what is wrong. */ }
  return { block: { kind: "plugin", plugin_id: pluginId }, project_id: library ? partitionOfRelativePath(path) : null, reason, diagnostic_id: diagnosticId(path) };
}

export function logInstalledUpgradeRefusal(home: string, pluginId: string, library: string | null, code: string): void {
  const refusal = describePluginTablesRefusal(home, pluginId, library, { code });
  if (refusal) hostLog.warn("host", "installed_plugin_upgrade_failed", undefined, { diagnostic_id: refusal.diagnostic_id, owner: pluginId });
}
