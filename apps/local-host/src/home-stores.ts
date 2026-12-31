import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_LIBRARIES_DIRECTORY } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { CONTEXT_LEDGER_HOME_TABLES, type ContextLedgerDatabase } from "@molis-ai/molis-work-module-context-ledger";
import { FUNCTIONS_HOME_TABLES } from "@molis-ai/molis-work-module-judgment-rules";
import { matchesPartitionPattern, PARTITION_PATTERN, partitionOfRelativePath } from "@molis-ai/molis-work-module-projects";
import { SHELF_PLUGIN_ID } from "@molis-ai/molis-work-module-shelf/surface";
import { SYNC_HOME_TABLES } from "@molis-ai/molis-work-module-sync-replication";
import { PLUGIN_STUDIO_HOME_TABLES } from "@molis-ai/molis-work-plugin-studio";
import { MCP_PROGRAMS_HOME_STORE } from "@molis-ai/molis-work-service-agent-host";
import { APPEARANCE_HOME_TABLES, UI_LOCALE_RELATIVE_PATH } from "@molis-ai/molis-work-service-appearance";
import { BLUEPRINTS_HOME_TABLES } from "@molis-ai/molis-work-service-blueprints";
import { EVALUATION_HOME_TABLES } from "@molis-ai/molis-work-service-evaluation";
import { KNOWLEDGE_HOME_TABLES } from "@molis-ai/molis-work-service-knowledge";
import { MAINLINE_HOME_TABLES } from "@molis-ai/molis-work-service-mainline";
import { MEMORY_LEDGER_HOME_TABLES } from "@molis-ai/molis-work-service-memory";
import { OBSERVATION_HOLDS_HOME_TABLES, OBSERVATION_HOME_TABLES } from "@molis-ai/molis-work-service-observation";
import { PERMISSIONS_HOME_TABLES } from "@molis-ai/molis-work-service-permissions";
import { PLACEMENT_HOME_TABLES } from "@molis-ai/molis-work-service-placement";
import { PROMPT_HOME_TABLES } from "@molis-ai/molis-work-service-prompts";
import { DUE_REGISTRY_HOME_TABLES } from "@molis-ai/molis-work-service-scheduler";
import { NOTIFICATION_HOME_TABLES } from "@molis-ai/molis-work-service-notifications";
import { EXTERNAL_SESSIONS_HOME_TABLES } from "@molis-ai/molis-work-service-sessions";
import {
  ASSET_BLOBS_DIRECTORY, ASSET_BLOBS_HOME_TABLES, EVIDENCE_HOME_TABLES, HOME_BLOCKS, HOME_SECURITY_DIRNAME,
  OWNER_FILES_DIRECTORY, homeStoreRegistry, homeTransaction, registerHomeTables,
  type HomeDatabaseResult, type HomeStore, type HomeStoreDeclaration, type HomeStoreRegistry, type HomeTables,
  type openHomeSqliteDatabase,
} from "@molis-ai/molis-work-storage";
import { AGENT_DECLARATIONS_HOME_TABLES } from "./agent-definitions/skill-settings.js";
import { AGENT_WORKS_HOME_TABLES } from "./agent-works-store.js";
import { PAGE_LETTERS_HOME_TABLES } from "./page-letters-tables.js";
import { ASSISTANT_HOME_TABLES, CHANGE_UNDOS_HOME_TABLES } from "@molis-ai/molis-work-service-assistant";
import { AUTOMATION_OFFERS_PATH, AUTOMATION_PREFERENCES_PATH } from "./automation-recommender/index.js";
import { charactersOwner } from "./character-runs.js";
import { CLOUD_IM_TABLES } from "./cloud-im-client.js";
import { CONTEXT_ONBOARDING_HOME_STORE, CONTEXT_ONBOARDING_HOME_TABLES } from "./context-onboarding-store.js";
import {
  AGENT_DEFINITIONS_HOME_TABLES, DISCUSSION_HOME_STORE, HOME_PLUGIN_RUNTIME_HOME_TABLES, homeRestoreLeftovers,
} from "./home-plugin-store.js";
import { CONNECTORS_HOME_TABLES, OUTBOUND_MCP_HOME_TABLES, WEB_SEARCH_HOME_TABLES } from "@molis-ai/molis-work-service-connectors";
import { RUN_HOME_STORE } from "./host-endpoint.js";
import { CONVERSATION_ATTACHMENTS_HOME_STORE, CONVERSATION_ATTACHMENTS_HOME_TABLES, ORIGINAL_FILES_HOME_TABLES } from "@molis-ai/molis-work-service-materials";
import { MODEL_SETTINGS_HOME_TABLES } from "@molis-ai/molis-work-service-models";
import { NAVIGATION_PINS_HOME_TABLES } from "./navigation-pins-store.js";
import { RECENT_DELETIONS_HOME_TABLES } from "./recent-deletions.js";
import { PERSON_SETTINGS_HOME_TABLES } from "./person-settings/index.js";
import { NATIVE_SESSION_FILE } from "./personal-auth.js";
import { TEAM_PAGE_DRAFT_TABLES, TEAM_PUBLICATION_TABLES } from "./team-page-drafts.js";

const owned = (owner: string, ...stores: readonly HomeStoreDeclaration[]): HomeStore[] => stores.map(store => ({ ...store, owner }));

/**
 * Every platform package's tables in the Home's 4 unified SQLite blocks (`SLIM-05`: `home`, `observation`, `search`, `sync`).
 * Plugins' tables never go here (each plugin keeps its own WAL library in `<partition>/libraries/<plugin_uuid>.db`).
 * Registered when this module loads: `openHomeDatabase` / `openHomeBlockDatabase` initializes tables idempotently, and project
 * deletion runs each owner's `forgetProject` from here.
 */
export const HOME_DATABASE_TABLES: readonly HomeTables[] = [
  // `home` block (`<Home>/home/home.db`)
  PERMISSIONS_HOME_TABLES,
  MAINLINE_HOME_TABLES,
  CONTEXT_ONBOARDING_HOME_TABLES,
  PLUGIN_STUDIO_HOME_TABLES,
  KNOWLEDGE_HOME_TABLES,
  EVIDENCE_HOME_TABLES,
  ASSET_BLOBS_HOME_TABLES,
  CLOUD_IM_TABLES,
  APPEARANCE_HOME_TABLES,
  CONTEXT_LEDGER_HOME_TABLES,
  HOME_PLUGIN_RUNTIME_HOME_TABLES,
  ASSISTANT_HOME_TABLES,
  AGENT_WORKS_HOME_TABLES,
  CHANGE_UNDOS_HOME_TABLES,
  RECENT_DELETIONS_HOME_TABLES,
  PAGE_LETTERS_HOME_TABLES,
  TEAM_PAGE_DRAFT_TABLES,
  TEAM_PUBLICATION_TABLES,
  PLACEMENT_HOME_TABLES,
  AGENT_DEFINITIONS_HOME_TABLES,
  PROMPT_HOME_TABLES,
  AGENT_DECLARATIONS_HOME_TABLES,
  CONNECTORS_HOME_TABLES,
  OUTBOUND_MCP_HOME_TABLES,
  WEB_SEARCH_HOME_TABLES,
  MODEL_SETTINGS_HOME_TABLES,
  NAVIGATION_PINS_HOME_TABLES,
  PERSON_SETTINGS_HOME_TABLES,
  ORIGINAL_FILES_HOME_TABLES,
  CONVERSATION_ATTACHMENTS_HOME_TABLES,
  FUNCTIONS_HOME_TABLES,
  DUE_REGISTRY_HOME_TABLES,
  NOTIFICATION_HOME_TABLES,
  charactersOwner.tables,
  BLUEPRINTS_HOME_TABLES,
  EXTERNAL_SESSIONS_HOME_TABLES,
  MEMORY_LEDGER_HOME_TABLES,
  // `observation` block (`<Home>/observation/observation.db`)
  OBSERVATION_HOLDS_HOME_TABLES,
  OBSERVATION_HOME_TABLES,
  EVALUATION_HOME_TABLES,
  // `sync` block (`<Home>/sync/sync.db`)
  SYNC_HOME_TABLES,
];
for (const tables of HOME_DATABASE_TABLES) registerHomeTables(tables);
const at = (...paths: string[]): HomeStoreDeclaration[] => paths.map(path => ({ path }));

/**
 * Every store of a Home (W4-11, docs/system/HOME-DATA.md): the 4 unified Home blocks (`home`, `observation`, `search`, `sync`)
 * plus plain files, directories, partition roots, and the shared discussion store. `uninstall --purge-user-data` removes all of them.
 */
export function homeStores(homeDirectory?: string): HomeStoreRegistry {
  const registered = registry ??= homeStoreRegistry([
    ...owned("apps/local-host", ...at("projects", "logs")),
    ...owned("modules/projects", ...at("outputs")),
    ...owned("apps/local-host", RUN_HOME_STORE),
    ...owned("apps/local-host", ...at("spaces", "storage-space.json", "plugin-packages", NATIVE_SESSION_FILE)),
    ...owned("horizontal/installer", ...at("backups")),
    ...owned("apps/local-host", CONTEXT_ONBOARDING_HOME_STORE),
    ...owned("horizontal/materials", CONVERSATION_ATTACHMENTS_HOME_STORE),
    // The 4 unified Home SQLite blocks: `home/home.db`, `observation/observation.db`, `search/search.db`, `sync/sync.db` (SLIM-05).
    ...owned("packages/storage", ...at(...HOME_BLOCKS, ASSET_BLOBS_DIRECTORY)),
    ...owned("packages/storage", ...at(HOME_SECURITY_DIRNAME)),
    ...owned("modules/local-collab", DISCUSSION_HOME_STORE),
    ...owned("horizontal/appearance", ...at(UI_LOCALE_RELATIVE_PATH)),
    ...owned("horizontal/agent-host", ...at("agent-runtime"), MCP_PROGRAMS_HOME_STORE),
    ...owned("horizontal/installer", ...at("runtime-config-backups", "runtime-integrations", "runtime-integration-attempts")),
    ...owned("apps/local-host", ...at("browser", "cache", "computer", OWNER_FILES_DIRECTORY, "config/onboarding.json",
      "config/project-arrival.json", AUTOMATION_PREFERENCES_PATH, AUTOMATION_OFFERS_PATH)),
    ...owned("apps/desktop", ...at("directory-access", "config/desktop.json")),
  ]);
  if (homeDirectory === undefined) return registered;
  return homeStoreRegistry([...registered.stores, ...homeRestoreLeftovers(homeDirectory).map(path => ({ path, owner: "apps/local-host" }))]);
}
let registry: HomeStoreRegistry | undefined;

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
 * aside lets it be created again).
 */
export type UnavailableReason = "store_too_new" | "structure_mismatch";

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
  home: { kind: "home" },
  observation: { kind: "home" },
  search: { kind: "home" },
};

const HOME_BLOCK: UnavailableBlock = { kind: "home" };

/** The Home's stores by path pattern (`*` one directory name, `<partition>` any partition's root), and the part each one stops. */
function storeBlocks(): readonly (readonly [string, UnavailableBlock])[] {
  return [
    [join("projects", "catalog.db"), { kind: "projects" }],
    [`${PARTITION_PATTERN}/molis-work.db`, { kind: "project" }],
    ...HOME_BLOCKS.map(block => [join(block, `${block}.db`), PLATFORM_LIBRARY_BLOCKS[block] ?? HOME_BLOCK] as const),
    ...homeStores().stores.filter(store => store.library !== undefined)
      .map(store => [join(store.path, store.library!.file ?? `${store.path}.db`), PLATFORM_LIBRARY_BLOCKS[store.path] ?? HOME_BLOCK] as const),
    [AUTOMATION_PREFERENCES_PATH, { kind: "projects" }],
    [AUTOMATION_OFFERS_PATH, { kind: "projects" }],
    [join("config", "onboarding.json"), HOME_BLOCK],
    [join("config", "project-arrival.json"), { kind: "projects" }],
    [UI_LOCALE_RELATIVE_PATH, { kind: "setting", page: "appearance" }],
    [join("computer", "records", "*", "record.json"), { kind: "setting", page: "assistant" }],
    [join(OWNER_FILES_DIRECTORY, SHELF_PLUGIN_ID, "catalog.json"), { kind: "shelf" }],
    [join(HOME_SECURITY_DIRNAME, "secrets.json"), HOME_BLOCK],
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
  return {
    block, project_id: block.kind === "project" || block.kind === "plugin" ? partitionOfRelativePath(refusal.path) : null,
    reason: refusal.newer ? "store_too_new" : REASON_OF_CODE[refusal.code] ?? "structure_mismatch", diagnostic_id: diagnosticId(refusal.path),
  };
}

export const isPluginTableRefusal = (code: string): boolean => Object.hasOwn(REASON_OF_CODE, code);

/**
 * Why a plugin stopped over its own tables, when their schema shape or version is the reason: the plugin's stage then draws the card instead of a restart.
 * `library` is the file the tables are in (a project's library), or null for a Home plugin's. A refusal of any other kind gets nothing, and
 * the stage says what it always said.
 */
export function describePluginTablesRefusal(home: string, pluginId: string, library: string | null,
  refusal: { readonly code: string; readonly details?: Readonly<Record<string, unknown>> }): UnavailableOwner | undefined {
  if (!isPluginTableRefusal(refusal.code)) return undefined;
  let reason = REASON_OF_CODE[refusal.code];
  if (!reason) return undefined;
  if (fromNewerVersion(refusal.details)) reason = "store_too_new";
  let path = `${library ?? "home"}#${pluginId}`;
  try { if (library) path = `${relative(realpathSync(home), realpathSync(library))}#${pluginId}`; }
  catch { /* A library whose path cannot be resolved is named by what was given; the refusal itself still says what is wrong. */ }
  return { block: { kind: "plugin", plugin_id: pluginId }, project_id: library ? partitionOfRelativePath(path) : null, reason, diagnostic_id: diagnosticId(path) };
}

/** Adapt the Home SQLite handle to the Context Ledger, joining an existing transaction when already inside one. */
export function ledgerDatabase(db: ReturnType<typeof openHomeSqliteDatabase>): ContextLedgerDatabase {
  const run = <T>(operation: () => T): T =>
    db.isTransaction ? operation() : homeTransaction(db, operation as () => HomeDatabaseResult<T>, "Context ledger");
  return {
    exec: sql => db.exec(sql),
    prepare: sql => {
      const statement = db.prepare(sql);
      return {
        run: (...values) => statement.run(...values as Parameters<typeof statement.run>),
        get: (...values) => statement.get(...values as Parameters<typeof statement.get>),
        all: (...values) => statement.all(...values as Parameters<typeof statement.all>),
      };
    },
    transaction: <T>(operation: () => T) => Object.assign(() => run(operation), { immediate: () => run(operation) }),
  };
}
