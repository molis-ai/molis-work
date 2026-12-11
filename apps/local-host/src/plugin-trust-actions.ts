import { SKILL_AUTHORED_PLUGIN_UUIDS } from "@molis-ai/molis-work-contracts/services/skills";
import { homeAgentDefinitions } from "./agent-definitions/builtin-registrations.js";
import { activeScopeSkillScenes } from "./agent-definitions/skill-catalog-host.js";
import { sceneAfterRestart, skillAudienceActive } from './memory/memory-plugin-scene.js';
import { homedir } from "node:os";
import { bindActionHandler, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { completeContentPackagePayload } from "@molis-ai/molis-work-plugin-sdk";
import { pluginKitHeaders, pluginsKitReport } from "./kit-actions.js";
import { pluginPackageExport, pluginPackageExportHandler } from "./plugin-package-export.js";
import { homeIntegrationRegistry } from "./integration-registry.js";
import { HomeConsentLedger } from "./home-plugin-store.js";
import { controlPackageInProject, installationPresentationCatalog, installedHomePlugins, installedPluginsInProject, installPackageInProject, personalSpacePlugins, reloadInstalledPackageInProject, repairInstalledPackage, type ProjectPluginHost } from "./project-plugin-ports.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { hasStoredPackage } from "./installed-release.js";
import { PLUGIN_INSTALL_PROVIDER_ID, pluginInstallDefinitions, pluginInstallHandlers } from "./plugin-install-actions.js";
import { PluginInstallService } from "./plugin-install-service.js";
import { SkillImportService, localSkillScan, type SkillImportPorts } from "./skill-import.js";
import { SkillAuthoringService, draftSkill } from "./skill-authoring.js";
import { hostAssetEditPermission } from "./board-permission.js";
import { homePermissionServiceNow } from "./home-side.js";
import { resolveModelPrompt } from "./agent-definitions/instructions.js";
import { SKILL_DRAFT } from "./agent-definitions/system-prompts.js";
import { hostTextForCommit, textModelAvailability, type HostCompleteText } from "./host-complete-text.js";
import { observeHostTextUsage } from "./host-text-observation.js";
import type { SkillAuthoring } from "./plugin-install-actions.js";
import { bundledPackagesDirectory } from "./bundled-packages.js";
import { activePermissionService, hasInheritablePredecessorGrants, inheritPredecessorGrants, recordInstallConsent } from "./permission-host.js";
import { builtinPluginByManifestId } from "./plugin-registry.js";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";

const LOCAL_PUBLISHER_ID = "molis-home";
/** The Host's own provider of installing a plugin from a package, and of importing Skills as one; it grants nothing to a plugin. */
export function pluginInstallProvider(service: PluginInstallService, imports?: SkillImportService, authoring?: SkillAuthoring): ActionProviderRegistration {
  const definitions = pluginInstallDefinitions(imports, authoring), handlers = pluginInstallHandlers(service, imports, authoring);
  return { provider: { provider_id: PLUGIN_INSTALL_PROVIDER_ID, title: "插件的安装", title_text: { owner: "workbench", key: "workbench.provider.plugin-install" }, kind: "system" }, definitions, handlers };
}

/** Read the selected local Skills and install the confirmed content package in this Home. */
export function skillImportFor(home: string, source: ProjectPluginHost, install: PluginInstallService, userHome = homedir()): SkillImportService {
  return new SkillImportService({ ...skillPackagePorts(home, source, install), scan: localSkillScan(userHome) });
}

/** What making and installing a package of Skills needs of this Home: shared by importing Skills and by writing one's own. */
function skillPackagePorts(home: string, source: ProjectPluginHost, install: PluginInstallService): Omit<SkillImportPorts, "scan"> {
  const packages = new PluginPackageStore(home);
  return { install,
    retainedOf: pluginId => packages.releasesOf(pluginId),
    preview: (input, who, caller) => install.preview({ bundle: { payload: completeContentPackagePayload(input, { publisher_id: LOCAL_PUBLISHER_ID }) } }, who, caller),
    installed: async (pluginId, scope, projectId) => {
      const rows = scope === "home" ? installedHomePlugins(home) : await installedPluginsInProject(source, projectId);
      const row = rows.find(({ record }) => record.plugin_id === pluginId && record.state !== "uninstalled" && hasStoredPackage(record));
      return row && packages.load(pluginId, row.record.package_digest).packaged;
    },
    activeScenes: (scope, projectId, locale) => activeScopeSkillScenes(source, scope === "home" ? null : projectId, locale) };
}

/**
 * Writing Skills of one's own over the Home (batch 41): the same package ports as an import, taking the package off through the
 * install service, and the configured text model for a draft (`completion`: the Host's injected one, `null` for none, absent for the
 * person's configured model).
 */
export function skillAuthoringFor(home: string, source: ProjectPluginHost, install: PluginInstallService,
  completion?: HostCompleteText | null, permissions?: UnifiedPermissionService): SkillAuthoring {
  const model = () => hostTextForCommit(home, completion);
  return {
    service: new SkillAuthoringService({ ...skillPackagePorts(home, source, install),
      // The personal pack is the Home's one installation, a member of every partition (user decision 2026-11-28): it comes off at the
      // partition's door like the project's pack, and the uninstall applies in every partition.
      uninstall: async (scope, who, caller) => {
        await install.control({ action: "uninstall", plugin_id: SKILL_AUTHORED_PLUGIN_UUIDS[scope], keep_data: false }, who, caller);
      },
      mayEdit: (skillId, caller) => hostAssetEditPermission(permissions ?? activePermissionService(home) ?? homePermissionServiceNow(home), "skill")(skillId, caller),
      }),
    cases: homeAgentDefinitions(home).skillCases,
    draft: async (intent, caller) => {
      const scenes = await activeScopeSkillScenes(source, caller.project_id, caller.locale);
      return draftSkill(intent, model(), { signal: caller.signal, beforeDispatch: caller.beforeEffect, onReceipt: observeHostTextUsage(home, caller, SKILL_DRAFT.prompt_id) },
        prompt => resolveModelPrompt(home, prompt, "system.skills"), appliesTo => skillAudienceActive(appliesTo, scenes));
    },
    draftAvailability: () => textModelAvailability(model, "起草技能"),
  };
}

/** The install provider over the Home: its ledger, its kept packages, and the project the plugin is installed in. */
export function pluginInstallProviderFor(home: string, source: ProjectPluginHost,
  completion: HostCompleteText | null | undefined, systemSkillsDirectory: string | undefined,
  permissions: UnifiedPermissionService): ActionProviderRegistration {
  const service = pluginInstallServiceFor(home, source, permissions);
  const provider = pluginInstallProvider(service, skillImportFor(home, source, service), skillAuthoringFor(home, source, service, completion, permissions));
  // The AI kit's pack headers and a content package's export come from the install records and packages this provider owns (§4.6, §4.9).
  return { ...provider, definitions: [...provider.definitions, pluginsKitReport, pluginPackageExport],
    handlers: [...provider.handlers, bindActionHandler(pluginsKitReport, (_input, caller) => pluginKitHeaders(home, source, caller, systemSkillsDirectory)), pluginPackageExportHandler(home, source)] };
}

function pluginInstallServiceFor(home: string, source: ProjectPluginHost, permissions: UnifiedPermissionService): PluginInstallService {
  const packages = new PluginPackageStore(home);
  return new PluginInstallService({ sceneAfterRestart: scene => sceneAfterRestart(home, scene), activeSkillScenes: (projectId, locale) => activeScopeSkillScenes(source, projectId, locale), skillStates: (scope, install) => new Map([...homeAgentDefinitions(home).skills.effectiveSettings(scope).values()].filter(row => row.install_id === install).map(row => [row.skill_id, row.state])), ledger: new HomeConsentLedger(home), packages,
    recordInstallConsent: (manifest, projectId, caller) => recordInstallConsent(permissions, manifest, projectId, caller),
    predecessorInfo: async (manifest, projectId) => {
      const oldUuid = manifest.supersedes!;
      const installed = await installedPluginsInProject(source, projectId, oldUuid);
      const match = installed.find(({ record }) => record.plugin_id === oldUuid);
      let name: string | null = match?.manifest?.name ?? builtinPluginByManifestId(oldUuid)?.manifest.name ?? null;
      if (!name) {
        const stored = packages.record(oldUuid);
        if (stored?.package_digest) {
          try { name = packages.load(oldUuid, stored.package_digest).packaged.manifest.name; } catch { /* ignore unreadable old package */ }
        }
      }
      const can_inherit_grants = await hasInheritablePredecessorGrants(permissions, manifest, { principal: { kind: "human", entry: "workbench" }, project_id: projectId });
      return { name, can_inherit_grants };
    },
    inheritPredecessorGrants: (manifest, _projectId, caller) => inheritPredecessorGrants(permissions, manifest, caller),
    installInProject: (projectId, release, check, complete) => installPackageInProject(source, projectId, release, check, complete),
    reloadInstalled: (projectId, pluginId) => reloadInstalledPackageInProject(source, projectId, pluginId),
    presentationCatalog: projectId => installationPresentationCatalog(source, projectId),
    assertIntegrationsFree: async manifest => (await homeIntegrationRegistry(home)).assertFree(manifest),
    installed: (projectId, keptFor) => installedPluginsInProject(source, projectId, keptFor),
    offers: (projectId, reference) => {
      const project = source.host.projects().find(row => row.project_id === projectId);
      return project !== undefined && source.host.client(project).availability(reference).available;
    },
    repair: (input, caller) => repairInstalledPackage(source, input, caller),
    control: (projectId, input) => controlPackageInProject(source, projectId, input),
    homeInstalled: async keptFor => installedHomePlugins(home, keptFor),
    personalSpaceInstalled: () => personalSpacePlugins(source),
    bundledDirectory: source.options.bundledPluginsDirectory ?? bundledPackagesDirectory(),
    });
}
