import { ACCOUNT_PROVIDER_ID, ACCOUNT_PERMISSIONS } from "@molis-ai/molis-work-service-account";
import { PLATFORM_PLUGIN_REGISTRATIONS } from "./plugin-registry.js";
import { CHARACTER_PLUGIN_ID } from "@molis-ai/molis-work-contracts/modules/characters";
import { CHARACTER_ACTION_PERMISSIONS } from "@molis-ai/molis-work-module-characters";
import { HOME_ACTION_PERMISSIONS, HOME_PROVIDER_ID } from "./home-actions.js";
import { CONNECTOR_ACCOUNT_PERMISSIONS, CONNECTOR_PROVIDER_ID } from "./connector-account-actions.js";
import { CONNECTOR_MANAGEMENT_READ, CONNECTOR_MANAGEMENT_WRITE } from "./connector-management-actions.js";
import { connectorRecordActions } from "./connector-record-actions.js";
import { WEB_SEARCH_MANAGE, webSearchActions } from "./web-search-actions.js";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { PLUGIN_CONSENT_PERMISSIONS, PLUGIN_CONSENT_PROVIDER_ID } from "./installed-plugin-consent-actions.js";
import { PLUGIN_INSTALL_PERMISSIONS, PLUGIN_INSTALL_PROVIDER_ID } from "./plugin-install-actions.js";
import { ASSISTANT_RULES_PROVIDER, ASSISTANT_RULE_ACTIONS, ASSISTANT_FOLLOW_UP_ACTIONS, ASSISTANT_RUNS_ACTIONS } from "./assistant/assistant-rule-actions.js";
import { assistantThreadActions } from "./assistant/assistant-thread-actions.js";
import { FUNCTIONS_PROVIDER_ID, functionsActions, functionAuthoringActions, functionContextActions } from "@molis-ai/molis-work-module-judgment-rules";
import { projectRuntimeSettingOwner, runtimeSettingsActions } from "./project-runtime-setting-actions.js";
import { materialOriginActions, materialRecentActions, partitionPluginActions, PROJECT_WORKSPACE_PROVIDER_ID, projectDirectoryActions, projectPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { PROJECT_GUIDANCE_PROVIDER_ID, PROJECT_GUIDANCE_READ_PERMISSION, PROJECT_GUIDANCE_WRITE_PERMISSION } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { MATERIALS_PROVIDER_ID, materialsActions } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { HOST_PROVIDER_ID } from "./local-host.js";
import { EXTERNAL_MCP_PERMISSION } from "./mcp-tool-actions.js";
import { NATIVE_CONTENT_PERMISSIONS } from "./native-content-permissions.js";
import { SEARCH_PERMISSIONS, SEARCH_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/search";
import { ACCEPTANCE_DECIDE_PERMISSION, ACCEPTANCE_PROVIDER_ID, ACCEPTANCE_READ_PERMISSION, ACCEPTANCE_REPORT_PERMISSION } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { MAINLINE_ARRANGE_PERMISSION, MAINLINE_CONTROL_PERMISSION, MAINLINE_PLACE_PERMISSION, MAINLINE_PROVIDER_ID, MAINLINE_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/mainline";
import { PLACEMENT_PERMISSIONS, PLACEMENT_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/placement";
import { MEMORY_PERMISSIONS, MEMORY_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/memory";
import { KNOWLEDGE_PERMISSIONS, KNOWLEDGE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/knowledge";
import { SESSIONS_PERMISSIONS, SESSIONS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/sessions";
import { ARTIFACT_ACTION_PERMISSIONS, ARTIFACTS_PROVIDER_ID } from "@molis-ai/molis-work-module-artifacts";
import { SKILLS_PROVIDER_ID, SKILLS_PERMISSIONS, skillAuthoringActions, skillImportActions, skillWorkshopActions } from "@molis-ai/molis-work-contracts/services/skills";
import { APPEARANCE_PROVIDER_ID, APPEARANCE_READ_PERMISSION, APPEARANCE_WRITE_PERMISSION } from "@molis-ai/molis-work-contracts/platform/ui";
import { PLUGIN_DATA_EXPORT_PERMISSION, PLUGIN_DATA_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/plugin";
import { KIT_AGENT_DEFINITIONS_PROVIDER_ID, KIT_AGENT_MCP_PROVIDER_ID, KIT_AGENT_TOOLS_PROVIDER_ID, KIT_MCP_ACCESS_PROVIDER_ID, KIT_PROVIDER_ID, KIT_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/kit";

/**
 * What the person carries to read their project's folders through the materials service. Not in `LOCAL_OWNER_PERMISSIONS`: before
 * Files retired, a folder read reached the person only through Files' installation grant, so no other route's cap held it, and it
 * still does not. The routes that read folders (the side panel's file source, the reader) add it to their own cap.
 */
export const MATERIALS_OWNER_PERMISSIONS: readonly string[] = ["workspace:read"];

const asks = (definitions: Iterable<{ readonly action?: { readonly permissions: readonly string[] } }>) =>
  [...definitions].flatMap(definition => definition.action?.permissions ?? []);

/**
 * What the person at this computer holds over each provider the Host registers itself, by the provider id it registers under
 * (PG-007 stage 4). A provider the Host registers with no entry here gives the person nothing, whatever permissions its actions
 * ask: holding `artifact:write` over Characters is not holding it over every Host action that asks for it.
 *
 * The Host's own native plugins hold what their manifest actions declare — a native plugin that declares a new action needs no
 * change here. A plugin the Plugin Runtime assembles is not the Host's own, whatever its `kind`: its actions reach the person only
 * through its running installation's grants (`localWebActionContext`). The Home ones carry `runtime` in the catalog and are left
 * out here; the project ones have no catalog mark yet, and their providers name an installation, which is judged by grants alone.
 */
function ownerProviders(): ReadonlyMap<string, readonly string[]> {
  const entries: Array<readonly [string, readonly string[]]> = [
    ...PLATFORM_PLUGIN_REGISTRATIONS.filter(entry => entry.manifest.kind === "native")
      .map(entry => [entry.manifest.plugin_uuid, asks(entry.manifest.actions ?? [])] as const),
    [ARTIFACTS_PROVIDER_ID, ARTIFACT_ACTION_PERMISSIONS],
    [HOME_PROVIDER_ID, HOME_ACTION_PERMISSIONS],
    [ACCOUNT_PROVIDER_ID, ACCOUNT_PERMISSIONS],
    [APPEARANCE_PROVIDER_ID, [APPEARANCE_READ_PERMISSION, APPEARANCE_WRITE_PERMISSION]],
    [CONNECTOR_PROVIDER_ID, [...CONNECTOR_ACCOUNT_PERMISSIONS, CONNECTOR_MANAGEMENT_READ, CONNECTOR_MANAGEMENT_WRITE, ...connectorRecordActions.read.action.permissions, ...webSearchActions.query.action.permissions, WEB_SEARCH_MANAGE, KIT_READ_PERMISSION]],
    [PLUGIN_CONSENT_PROVIDER_ID, PLUGIN_CONSENT_PERMISSIONS],
    // Importing Skills is installing the package the import makes: the same provider, the person's own (batch 08, 08-8).
    // Writing a Skill of one's own is the same: the package of own Skills is installed here (batch 41).
    [PLUGIN_INSTALL_PROVIDER_ID, [...PLUGIN_INSTALL_PERMISSIONS, ...asks([...Object.values(skillImportActions), skillAuthoringActions.save, skillAuthoringActions.remove, skillAuthoringActions.draft])]],
    // Known answers, trying and sources: trying and 「告诉助理怎么改」 call the text model as well.
    [SKILLS_PROVIDER_ID, [...new Set([...SKILLS_PERMISSIONS, ...asks(Object.values(skillWorkshopActions))])]],
    // The AI kit and the Host's own reporters it gathers: the person's to read (specs/capability-pack/contract-design.md §4.7).
    [KIT_PROVIDER_ID, [KIT_READ_PERMISSION]],
    // The mainline service asks the providers again as the person; a command's own action is still authorized on its own.
    [MAINLINE_PROVIDER_ID, [MAINLINE_READ_PERMISSION, MAINLINE_CONTROL_PERMISSION, MAINLINE_PLACE_PERMISSION, MAINLINE_ARRANGE_PERMISSION]],
    // Requirements and acceptance: the person reads, writes what is asked, and is the only one who accepts or returns.
    [ACCEPTANCE_PROVIDER_ID, [ACCEPTANCE_READ_PERMISSION, ACCEPTANCE_REPORT_PERMISSION, ACCEPTANCE_DECIDE_PERMISSION]],
    [KIT_AGENT_TOOLS_PROVIDER_ID, [KIT_READ_PERMISSION]],
    [KIT_AGENT_DEFINITIONS_PROVIDER_ID, [KIT_READ_PERMISSION]],
    [KIT_AGENT_MCP_PROVIDER_ID, [KIT_READ_PERMISSION]],
    [KIT_MCP_ACCESS_PROVIDER_ID, [KIT_READ_PERMISSION]],
    [PROJECT_GUIDANCE_PROVIDER_ID, [PROJECT_GUIDANCE_READ_PERMISSION, PROJECT_GUIDANCE_WRITE_PERMISSION]],
    [FUNCTIONS_PROVIDER_ID, asks([...Object.values(functionsActions), ...Object.values(functionAuthoringActions), ...Object.values(functionContextActions)])],
    [projectRuntimeSettingOwner.provider_id, asks(Object.values(runtimeSettingsActions))],
    [PROJECT_WORKSPACE_PROVIDER_ID, asks([...Object.values(projectDirectoryActions), ...Object.values(projectPluginActions), ...Object.values(partitionPluginActions), ...Object.values(materialRecentActions), ...Object.values(materialOriginActions)])],
    // The platform's materials service reads the person's own project folders, as Files did for them (Files retirement, BSH-08).
    // Held over this provider only; a route carries it in its cap only when it reads folders (`MATERIALS_OWNER_PERMISSIONS`).
    // Opening and fixing also ask what Files' open and capture asked (artifact read/write, private storage), held as Files held them.
    [MATERIALS_PROVIDER_ID, [...MATERIALS_OWNER_PERMISSIONS, ...asks([materialsActions.open, materialsActions.capture])]],
    [CHARACTER_PLUGIN_ID, CHARACTER_ACTION_PERMISSIONS],
    [ASSISTANT_RULES_PROVIDER, asks([...Object.values(ASSISTANT_RULE_ACTIONS), ...Object.values(ASSISTANT_FOLLOW_UP_ACTIONS), ...Object.values(ASSISTANT_RUNS_ACTIONS), ...Object.values(assistantThreadActions)])],
    [SEARCH_PROVIDER_ID, SEARCH_PERMISSIONS],
    [KNOWLEDGE_PROVIDER_ID, [...KNOWLEDGE_PERMISSIONS, "model:invoke"]],
    [SESSIONS_PROVIDER_ID, [...SESSIONS_PERMISSIONS, "model:invoke"]],
    [PLACEMENT_PROVIDER_ID, PLACEMENT_PERMISSIONS],
    [MEMORY_PROVIDER_ID, MEMORY_PERMISSIONS],
    // Unified plugin data sections and read-only business export (Audit #7, PEQ-09).
    [PLUGIN_DATA_PROVIDER_ID, [PLUGIN_DATA_EXPORT_PERMISSION]],
  ];
  const providers = new Map<string, readonly string[]>();
  for (const [provider, permissions] of entries) providers.set(provider, [...new Set([...providers.get(provider) ?? [], ...permissions])]);
  return providers;
}

let providers: ReadonlyMap<string, readonly string[]> | undefined;

/**
 * What the person holds over the Host-registered provider `providerId`, for an action that asks `asked`. The Host's own provider
 * (`HOST_PROVIDER_ID`, what `registerAction` uses when a definition names no provider: workspace reads, Git reviews, writer
 * folders, the Agent Host) is only ever registered by Host code, so the person holds what each of its actions asks; the route's cap
 * still narrows it. An external MCP server's tools register one provider per connection (`system.connectors#mcp:<connection>`) or
 * per plugin and server (`<plugin>#mcp:<server>`): the person holds the external MCP permission over those, and using their own connected
 * account (`connections:use`, which a connection's tools name, batch 113 P3), and nothing else.
 */
export function localOwnerPermissionsOver(providerId: string, asked: readonly string[] = []): readonly string[] {
  if (providerId === HOST_PROVIDER_ID) return asked;
  providers ??= ownerProviders();
  return providers.get(providerId) ?? (providerId.includes("#mcp:") ? [EXTERNAL_MCP_PERMISSION, PLUGIN_CONNECTIONS_PERMISSION] : []);
}

/**
 * Every permission the person may carry on a call bound for them: the cap a route narrows further. Holding one here reaches no
 * Host-registered action by itself; which provider it is held over is `localOwnerPermissionsOver`'s to say.
 *
 * Hydrated lazily on first read so importing a module in the `home-actions` / `connector-*` cycle before this file finishes
 * never triggers a TDZ `ReferenceError` on circular provider constants.
 */
const localOwnerPermissionsBacking: string[] = [];
let localOwnerPermissionsHydrated = false;
function hydrateLocalOwnerPermissions(): readonly string[] {
  if (!localOwnerPermissionsHydrated) {
    localOwnerPermissionsHydrated = true;
    providers ??= ownerProviders();
    localOwnerPermissionsBacking.push(...new Set([
      ...NATIVE_CONTENT_PERMISSIONS, EXTERNAL_MCP_PERMISSION, PLUGIN_CONNECTIONS_PERMISSION,
      ...[...providers].flatMap(([provider, held]) => provider === MATERIALS_PROVIDER_ID ? [] : held),
    ]));
  }
  return localOwnerPermissionsBacking;
}
export const LOCAL_OWNER_PERMISSIONS: readonly string[] = new Proxy(localOwnerPermissionsBacking, {
  get(target, property, receiver) { hydrateLocalOwnerPermissions(); return Reflect.get(target, property, receiver); },
  has(target, property) { hydrateLocalOwnerPermissions(); return Reflect.has(target, property); },
  ownKeys(target) { hydrateLocalOwnerPermissions(); return Reflect.ownKeys(target); },
  getOwnPropertyDescriptor(target, property) { hydrateLocalOwnerPermissions(); return Reflect.getOwnPropertyDescriptor(target, property); },
});
