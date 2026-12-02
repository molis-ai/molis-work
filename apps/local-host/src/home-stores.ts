import { DUE_REGISTRY_HOME_STORE } from "@molis-ai/molis-work-service-scheduler";
import { EVIDENCE_HOME_STORE } from "@molis-ai/molis-work-service-evidence";
import { PERSON_SETTINGS_HOME_STORE } from "@molis-ai/molis-work-service-person-settings";
import { PERMISSIONS_HOME_TABLES } from "@molis-ai/molis-work-service-permissions";
import { MCP_CLIENT_CREDENTIAL_DIRECTORY } from "./mcp-client-credentials.js";
import { dirname } from "node:path";
import { HOME_SECURITY_DIRNAME, type HomeStore, type HomeStoreRegistry } from "@molis-ai/molis-work-storage";
import { homeRestoreLeftovers } from "./home-backup.js";
import { NATIVE_SESSION_FILE } from "./personal-native-session.js";
import { APPEARANCE_STATE_PATH, UI_LOCALE_RELATIVE_PATH } from "@molis-ai/molis-work-service-appearance";
import { pluginSyncDatabaseDeclaration } from './plugin-sync-database.js';
import { ARTIFACTS_HOME_STORE } from "@molis-ai/molis-work-module-artifacts";
import { shippedParts } from "./plugin-registry.js";
import { CHARACTERS_HOME_STORE } from "@molis-ai/molis-work-module-characters";
import { MAINLINE_HOME_STORE } from "@molis-ai/molis-work-service-mainline";
import { HOME_PAGES_HOME_STORE } from "@molis-ai/molis-work-service-home";
import { FUNCTIONS_HOME_STORE } from "@molis-ai/molis-work-module-judgment-rules";
import { HOME_DATABASE_STORE, KNOWLEDGE_CARDS_HOME_STORE, OWNER_FILES_DIRECTORY, MEMORY_FORGETTING_HOME_STORE, MEMORY_LEDGER_HOME_STORE, TEXT_SEARCH_HOME_STORE,
  homeStoreRegistry, registerHomeTables, type HomeStoreDeclaration, type HomeTables } from "@molis-ai/molis-work-storage";
import { AGENT_DEFINITIONS_HOME_STORE } from "./agent-definitions/agent-definitions.js";
import { AGENT_DECLARATIONS_HOME_STORE } from "./agent-definitions/agent-declarations.js";
import { RUN_HOME_STORE } from "./host-presence.js";
import { UPGRADE_DIRECTORY } from "./home-upgrade-ledger.js";
import { ASSISTANT_HOME_STORE } from "./assistant/assistant-store.js";
import { AUTOMATION_OFFERS_PATH, AUTOMATION_PREFERENCES_PATH } from "@molis-ai/molis-work-service-automation-recommender";
import { CONNECTOR_TOOLS_HOME_STORE } from "./connector-tool-download.js";
import { CONNECTORS_HOME_STORE } from "./connectors-store.js";
import { WEB_SEARCH_HOME_STORE } from "./web-search-store.js";
import { OBSERVATION_HOME_STORE } from "@molis-ai/molis-work-service-observation";
import { BLUEPRINTS_HOME_STORE } from "@molis-ai/molis-work-service-blueprints";
import { EVALUATION_HOME_STORE } from "@molis-ai/molis-work-service-evaluation";
import { EXTERNAL_SESSIONS_HOME_STORE } from "@molis-ai/molis-work-service-sessions";
import { CONTEXT_ONBOARDING_HOME_STORE } from "./context-onboarding-store.js";
import { HOME_PLUGIN_RUNTIME_HOME_STORE } from "./home-plugin-store.js";
import { INSTALLED_LIBRARIES_HOME_STORE, installedLibrarySnapshots } from "./installed-plugin-libraries.js";
import { ORIGINAL_FILES_HOME_STORE } from "./material-original-files.js";
import { CONVERSATION_ATTACHMENTS_HOME_STORE } from "./material-attachments.js";
import { DIRECTORY_GRANTS_HOME_STORE } from "./plugin-directory-store.js";
import { DISCUSSION_HOME_STORE } from "./im-server.js";
import { PLACEMENT_HOME_STORE } from "./placement-actions.js";
import { PERSONAL_SPACE_DIRECTORY } from "@molis-ai/molis-work-module-projects";
import { SYNC_HOME_STORE } from "@molis-ai/molis-work-module-sync-replication";
import { PLUGIN_STUDIO_HOME_TABLES } from "@molis-ai/molis-work-plugin-studio";

const owned = (owner: string, ...stores: readonly HomeStoreDeclaration[]): HomeStore[] => stores.map(store => ({ ...store, owner }));

/**
 * Every platform package's tables in `home.db` (113-4 ②), each the constant its owning package exports; plugins' tables never go here
 * (each plugin keeps its own library in its partition). A package adds its line in the PR that makes its tables. Registered when this module
 * loads, before any request reaches a package: `openHomeDatabase` refuses tables not listed here, and a backup or restore knows them even in
 * a process that never opened `home.db`.
 */
const HOME_DATABASE_TABLES: readonly HomeTables[] = [PERMISSIONS_HOME_TABLES, PLUGIN_STUDIO_HOME_TABLES];
for (const tables of HOME_DATABASE_TABLES) registerHomeTables(tables);
const at = (...paths: string[]): HomeStoreDeclaration[] => paths.map(path => ({ path }));

/**
 * Every store of a Home (W4-11, docs/system/HOME-DATA.md): the Host's own, those of the modules and services it composes,
 * and the shipped plugins' (each declared by its plugin and carried by its catalog entry, and the library its Manifest
 * declares, `databases.home`). `uninstall --purge-user-data` removes all of them (decision #20); a plugin may be given a library only if the
 * library is registered here as its own. Built on first use: the stores are declared in modules that may import this one.
 */
export function homeStores(homeDirectory?: string): HomeStoreRegistry {
  const registered = registry ??= homeStoreRegistry([
    ...owned("apps/local-host", ...at("projects", "logs")),
    // The personal space's partition root (specs/unified-partition-plugins §4.1, `partitionRoot`): kept like a project's, made at Home initialization.
    ...owned("apps/local-host", ...at(PERSONAL_SPACE_DIRECTORY)),
    // Each project's default output directory, `outputs/<project_id>/` (specs/shared-sources-and-surfaces §3): the person's own files, made
    // the first time something writes or runs there. A snapshot carries none of it and a restore leaves it as it is (SSC-23); purge clears it.
    ...owned("modules/projects", ...at("outputs")),
    ...owned("apps/local-host", ...at(UPGRADE_DIRECTORY)),
    // The running Host's own address file and presence record (resident-runtime-design §3, §6): about this run, not data to carry.
    ...owned("apps/local-host", RUN_HOME_STORE),
    ...owned("apps/local-host", ...at("spaces", "storage-space.json", "plugin-packages", NATIVE_SESSION_FILE)),
    ...owned("modules/sync-replication", SYNC_HOME_STORE),
    ...owned("apps/local-host/src/installer", ...at("backups")),
    ...owned("apps/local-host", HOME_PLUGIN_RUNTIME_HOME_STORE, INSTALLED_LIBRARIES_HOME_STORE, ASSISTANT_HOME_STORE, PLACEMENT_HOME_STORE, AGENT_DEFINITIONS_HOME_STORE, AGENT_DECLARATIONS_HOME_STORE,
      CONNECTORS_HOME_STORE, WEB_SEARCH_HOME_STORE, CONNECTOR_TOOLS_HOME_STORE, CONTEXT_ONBOARDING_HOME_STORE,
      ORIGINAL_FILES_HOME_STORE, CONVERSATION_ATTACHMENTS_HOME_STORE, DIRECTORY_GRANTS_HOME_STORE),
    ...owned("modules/functions", FUNCTIONS_HOME_STORE),
    ...owned("horizontal/scheduler", DUE_REGISTRY_HOME_STORE),
    ...owned("horizontal/evidence", EVIDENCE_HOME_STORE),
    ...owned("horizontal/person-settings", PERSON_SETTINGS_HOME_STORE),
    ...owned("modules/artifacts", ARTIFACTS_HOME_STORE),
    ...owned("modules/characters", CHARACTERS_HOME_STORE),
    // `home.db`: the platform packages' Home-wide tables, one library (113-4 ②); its structure is the registered tables' (home-backup.ts).
    ...owned("packages/storage", ...at(HOME_DATABASE_STORE)),
    ...owned("packages/storage", MEMORY_LEDGER_HOME_STORE,
      MEMORY_FORGETTING_HOME_STORE, TEXT_SEARCH_HOME_STORE,
      KNOWLEDGE_CARDS_HOME_STORE, ...at(HOME_SECURITY_DIRNAME)),
    ...owned("server", DISCUSSION_HOME_STORE),
    ...shippedParts().flatMap(entry => {
      const declared = entry.manifest.databases?.home;
      const library = declared && pluginSyncDatabaseDeclaration(entry.manifest, declared);
      return [
        ...entry.home_store ? [{ ...entry.home_store, owner: entry.manifest.plugin_uuid }] : [],
        ...library ? [{ path: library.store_name, owner: entry.manifest.plugin_uuid,
          // The plugin's steps go with its library: the upgrade process runs them through the plugin's checks (platform-upgrade-stores.ts).
          library: { baseline: { version: library.version, schema: library.schema, ...library.upgrades ? { upgrades: library.upgrades } : {} } } }] : [],
      ];
    }),
    ...owned("horizontal/appearance", ...at(dirname(APPEARANCE_STATE_PATH), UI_LOCALE_RELATIVE_PATH)),
    ...owned("horizontal/agent-host", ...at("agent-runtime")),
    ...owned("horizontal/automation-recommender", ...at(AUTOMATION_PREFERENCES_PATH, AUTOMATION_OFFERS_PATH)),
    ...owned("horizontal/observation", OBSERVATION_HOME_STORE),
    // Each person's work items of each project (specs/work-mainline §6): names, references and the arrangement only.
    ...owned("horizontal/mainline", MAINLINE_HOME_STORE),
    // Generated project home pages, versions, verified SHA-256 blobs and approval receipts (Batch 37).
    ...owned("horizontal/home", HOME_PAGES_HOME_STORE),
    ...owned("horizontal/blueprints", BLUEPRINTS_HOME_STORE),
    ...owned("horizontal/evaluation", EVALUATION_HOME_STORE),
    ...owned("horizontal/sessions", EXTERNAL_SESSIONS_HOME_STORE),
    ...owned("apps/local-host/src/installer", ...at("runtime-config-backups", "runtime-integrations", "runtime-integration-attempts")),
    ...owned("apps/local-host", ...at("browser", "plugin-builder", "cache", "computer", OWNER_FILES_DIRECTORY, "config/onboarding.json",
      "config/project-arrival.json", "config/mcp-tools.json", "config/external-mcp-tools.json", "config/connector-mcp-tools.json", "config/external-mcp-actions.json", "config/connector-mcp-actions.json", "config/plugin-publisher.json")),
    ...owned("apps/local-host", ...at(MCP_CLIENT_CREDENTIAL_DIRECTORY)),
    // The desktop's two switches of 设置 › 运行 (resident-runtime-design §5): the person's, read and written only by the desktop.
    ...owned("apps/desktop", ...at("directory-access", "config/desktop.json")),
  ]);
  if (homeDirectory === undefined) return registered;
  // A Home also holds the libraries installed plugins made (named by their ledger) and what a restore set aside or staged.
  return homeStoreRegistry([...registered.stores, ...installedLibrarySnapshots(homeDirectory, registered).map(row => ({ path: row.store_name, owner: row.plugin_id })),
    ...homeRestoreLeftovers(homeDirectory).map(path => ({ path, owner: "apps/local-host" }))]);
}
let registry: HomeStoreRegistry | undefined;
