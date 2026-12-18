import { PROMPT_HOME_TABLES } from "@molis-ai/molis-work-service-prompts";
import { CLOUD_IM_TABLES } from "./cloud-im-cache.js";
import { TEAM_PUBLICATION_TABLES } from "./team-memory-publications.js";
import { TEAM_PAGE_DRAFT_TABLES } from "./team-page-drafts.js";
import { DUE_REGISTRY_HOME_TABLES } from "@molis-ai/molis-work-service-scheduler";
import { PERSON_SETTINGS_HOME_TABLES } from "./person-settings/index.js";
import { PERMISSIONS_HOME_TABLES } from "@molis-ai/molis-work-service-permissions";
import { HOME_SECURITY_DIRNAME, type HomeStore, type HomeStoreRegistry } from "@molis-ai/molis-work-storage";
import { KNOWLEDGE_HOME_TABLES } from "@molis-ai/molis-work-service-knowledge";
import { NATIVE_SESSION_FILE } from "./personal-native-session.js";
import { APPEARANCE_HOME_TABLES, UI_LOCALE_RELATIVE_PATH } from "@molis-ai/molis-work-service-appearance";
import { ARTIFACTS_HOME_STORE } from "@molis-ai/molis-work-module-artifacts";
import { charactersStore } from "./characters-store.js";
import { CONTEXT_LEDGER_HOME_TABLES } from "@molis-ai/molis-work-module-context-ledger";
import { MAINLINE_HOME_TABLES } from "@molis-ai/molis-work-service-mainline";
import { FUNCTIONS_HOME_TABLES } from "@molis-ai/molis-work-module-judgment-rules";
import {
  ASSET_BLOBS_DIRECTORY, ASSET_BLOBS_HOME_TABLES, EVIDENCE_HOME_TABLES, HOME_BLOCKS, OWNER_FILES_DIRECTORY, homeStoreRegistry,
  registerHomeTables, type HomeStoreDeclaration, type HomeTables,
} from "@molis-ai/molis-work-storage";
import { MEMORY_FORGETTING_HOME_STORE, MEMORY_LEDGER_HOME_TABLES } from "@molis-ai/molis-work-service-memory";
import { AGENT_DECLARATIONS_HOME_TABLES } from "./agent-definitions/agent-declarations.js";
import { RUN_HOME_STORE } from "./host-presence.js";
import { AUTOMATION_OFFERS_PATH, AUTOMATION_PREFERENCES_PATH } from "./automation-recommender/index.js";
import { CONNECTORS_HOME_TABLES } from "./connectors/store.js";
import { WEB_SEARCH_HOME_TABLES } from "./web-search-store.js";
import { NAVIGATION_PINS_HOME_TABLES } from "./navigation-pins-store.js";
import { OBSERVATION_HOLDS_HOME_TABLES, OBSERVATION_HOME_TABLES } from "@molis-ai/molis-work-service-observation";
import { BLUEPRINTS_HOME_TABLES } from "@molis-ai/molis-work-service-blueprints";
import { EVALUATION_HOME_TABLES } from "@molis-ai/molis-work-service-evaluation";
import { EXTERNAL_SESSIONS_HOME_TABLES } from "@molis-ai/molis-work-service-sessions";
import { CONTEXT_ONBOARDING_HOME_STORE, CONTEXT_ONBOARDING_HOME_TABLES } from "./context-onboarding-store.js";
import { ORIGINAL_FILES_HOME_TABLES } from "./material-original-files.js";
import { SYNC_HOME_TABLES } from "@molis-ai/molis-work-module-sync-replication";
import { PLUGIN_STUDIO_HOME_TABLES } from "@molis-ai/molis-work-plugin-studio";
import {
  AGENT_DEFINITIONS_HOME_TABLES, ASSISTANT_HOME_TABLES, CONVERSATION_ATTACHMENTS_HOME_STORE,
  CONVERSATION_ATTACHMENTS_HOME_TABLES, DISCUSSION_HOME_STORE, HOME_PLUGIN_RUNTIME_HOME_TABLES,
  homeRestoreLeftovers, OUTBOUND_MCP_HOME_TABLES, PLACEMENT_HOME_TABLES,
} from "./home-table-schemas.js";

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
  TEAM_PAGE_DRAFT_TABLES,
  TEAM_PUBLICATION_TABLES,
  PLACEMENT_HOME_TABLES,
  AGENT_DEFINITIONS_HOME_TABLES,
  PROMPT_HOME_TABLES,
  AGENT_DECLARATIONS_HOME_TABLES,
  CONNECTORS_HOME_TABLES,
  OUTBOUND_MCP_HOME_TABLES,
  WEB_SEARCH_HOME_TABLES,
  NAVIGATION_PINS_HOME_TABLES,
  PERSON_SETTINGS_HOME_TABLES,
  ORIGINAL_FILES_HOME_TABLES,
  CONVERSATION_ATTACHMENTS_HOME_TABLES,
  FUNCTIONS_HOME_TABLES,
  DUE_REGISTRY_HOME_TABLES,
  charactersStore.tables,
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
    ...owned("apps/local-host/src/installer", ...at("backups")),
    ...owned("apps/local-host", CONTEXT_ONBOARDING_HOME_STORE, CONVERSATION_ATTACHMENTS_HOME_STORE),
    ...owned("modules/artifacts", ARTIFACTS_HOME_STORE),
    // The 4 unified Home SQLite blocks: `home/home.db`, `observation/observation.db`, `search/search.db`, `sync/sync.db` (SLIM-05).
    ...owned("packages/storage", ...at(...HOME_BLOCKS, ASSET_BLOBS_DIRECTORY)),
    ...owned("horizontal/memory", MEMORY_FORGETTING_HOME_STORE),
    ...owned("packages/storage", ...at(HOME_SECURITY_DIRNAME)),
    ...owned("modules/local-collab", DISCUSSION_HOME_STORE),
    ...owned("horizontal/appearance", ...at(UI_LOCALE_RELATIVE_PATH)),
    ...owned("horizontal/agent-host", ...at("agent-runtime")),
    ...owned("apps/local-host/src/installer", ...at("runtime-config-backups", "runtime-integrations", "runtime-integration-attempts")),
    ...owned("apps/local-host", ...at("browser", "cache", "computer", OWNER_FILES_DIRECTORY, "config/onboarding.json",
      "config/project-arrival.json", AUTOMATION_PREFERENCES_PATH, AUTOMATION_OFFERS_PATH)),
    ...owned("apps/desktop", ...at("directory-access", "config/desktop.json")),
  ]);
  if (homeDirectory === undefined) return registered;
  return homeStoreRegistry([...registered.stores, ...homeRestoreLeftovers(homeDirectory).map(path => ({ path, owner: "apps/local-host" }))]);
}
let registry: HomeStoreRegistry | undefined;
