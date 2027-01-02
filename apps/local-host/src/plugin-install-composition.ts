import { homedir } from "node:os";
import { type ActionCallContext, type ActionDefinition, ActionError, LOCAL_PERSON_ACTOR_ID, type ActionProviderRegistration, bindActionHandler, type InferActionInput, objectLink, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { declaresOnly, pluginErrors, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginPackageExport } from "@molis-ai/molis-work-contracts/services/kit";
import { SKILL_AUTHORED_PLUGIN_UUIDS } from "@molis-ai/molis-work-contracts/services/skills";
import { homeSlot, homeTable, hostLog } from "@molis-ai/molis-work-host-base";
import { completeContentPackagePayload } from "@molis-ai/molis-work-plugin-sdk";
import { BUILDER_PLUGIN_ID, forgetStudioInstalls, madeInStudio, recordStudioInstall } from "@molis-ai/molis-work-plugin-studio";
import { mayKnow, onSpacesChanged } from "./team-project-scope.js";
import { replaceEffects } from "./plugin-replace-effects.js";
import { pluginUsedBy } from "./plugin-studio/installed.js";
import { putsBack } from "./plugin-studio/put-back.js";
import { installIdentity, offeredCapabilities, parsePluginPackage } from "@molis-ai/molis-work-plugin-runtime";
import type { LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import { projectDirectoryWords } from "@molis-ai/molis-work-ui-host";
import { homeAgentDefinitions } from "./agent-definitions/instructions.js";
import { activeScopeSkillScenes, skillModel } from "./agent-definitions/skill-catalog-host.js";
import { holdAssetEditPermission, hostAssetEditPermission } from "./board-permission.js";
import { bundledPackagesDirectory } from "./bundled-packages.js";
import { capabilityOffered, homeInstallationDirectory, installedProjectPlugins } from "./effective-plugin-manifests.js";
import { installDependencies } from "./plugin-install-dependencies.js";
import { homeConsentLedger } from "./home-plugin-store.js";
import { homePermissionServiceNow } from "./home-side.js";
import { type HostCompleteText, textModelAvailability } from "@molis-ai/molis-work-service-models";
import { hasPackage, isPendingUninstall } from "./installed-release.js";
import { pluginCallUnderWay } from "./extension-host/extension-host.js";
import { asHostLook } from "./extension-host/host-adapters.js";
import { homeIntegrationRegistry, integrationRegistryFor } from "./integration-registry.js";
import { pluginKitHeaders, pluginsKitReport } from "./kit-actions.js";
import { skillAudienceActive } from "./plugin-scenes.js";
import { activePermissionService, agreePluginPermissions, recordReplacementConsent, unagreedPluginPermissions, closedPluginPermissions, closePluginPermissions, hasInheritablePredecessorGrants, inheritPredecessorGrants, openPluginPermissions, recordInstallConsent } from "./permission-host.js";
import { PLUGIN_INSTALL_PROVIDER_ID, PLUGIN_INSTALL_READ, pluginInstallDefinitions, pluginInstallHandlers, type SkillAuthoring } from "./plugin-install-actions.js";
import { PluginInstallService } from "./plugin-install-service.js";
import { projectCompanions } from "./plugin-registry.js";
import { settleAttempts } from "./plugin-attempts.js";
import { clearEarlier, earlierKept, rowsBehind } from "./plugin-earlier.js";
import { libraryOf, libraryStamp, rowsOf, spacesKept, tableLeft } from "./plugin-rows.js";
import { PREINSTALLED_PACKAGES } from "./preinstalled-packages.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { trialConsent } from "./plugin-trial.js";
import { closedInRoom } from "./room-reach.js";
import { readPartitionMembership } from "./project-plugin-state.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { readKeptPackage } from "./plugin-package.js";
import { controlPackageInProject, settleInProject, installationPresentationCatalog, installedHomePlugins, installedPluginsInProject, installPackageInProject, personalSpacePlugins, type ProjectPluginHost, reloadInstalledPackageInProject, repairInstalledPackage, resolveProjectInstallReference, trialOverInProjects } from "./project-plugin-ports.js";
import { scopeInstallations } from "./scope-installations.js";
import { declarationText, directoryWordResolver } from "./ui-text-provider.js";
import { draftSkill, SkillAuthoringService } from "./skill-authoring.js";
import { localSkillScan, type SkillImportPorts, SkillImportService } from "./skill-authoring.js";

// 「导出这个包」's package part (specs/archive/capability-pack/contract-design.md §4.9): the plugin install service hands out a content package
// exactly as it kept it from the install. It never re-signs, so a third party's package keeps its signer and this Home's keeps its own.

const text = { type: "string", minLength: 1, maxLength: 200 } as const;

const exportInput = { type: "object", properties: { install_id: text }, required: ["install_id"] } as const;

export const pluginPackageExport: ActionDefinition<InferActionInput<typeof exportInput>, PluginPackageExport> = {
  capability_id: "plugins.package.export", operation: "query",
  action: { audiences: ["user"], subject_kinds: [], scope: "project", kind: "query", effect: "read", permissions: [PLUGIN_INSTALL_READ],
    title: "导出插件的内容包", description: "把一个装着的内容包（只有声明、不带运行代码）原样交出：安装时本人确认并留存的那份包文本。带运行代码的插件包和读不到或内容不符的包导不出。只给本人。",
    input_schema: exportInput,
    output_schema: { type: "object", required: ["plugin_id", "filename", "media_type", "content"], properties: {
      plugin_id: text, filename: text, media_type: { const: "application/json" }, content: { type: "string" } } } },
};

/** The kept package of one installation the call reaches. */
export async function exportPluginPackage(home: string, source: ProjectPluginHost, caller: ActionCallContext, installId: string): Promise<PluginPackageExport> {
  const { installations } = await scopeInstallations(source, caller);
  const install = installations.find(row => row.record.install_id === installId);
  if (!install) throw pluginErrors.export_unavailable("Plugin installation not found", { key: "workbench.installed-plugin.not-found" }, { reason: "package_missing" });
  const { record, manifest } = install;
  // The same answer for every plugin (129-6 ⑤a): a code package, preinstalled or installed by the person, is not exported; neither is a platform part.
  // The kit's and the Skill catalog's flag follow this rule (`exportablePackage`): `keptText` refuses a package the release lists.
  if (!manifest || !declaresOnly(manifest)) throw pluginErrors.export_unavailable("Export requires a content-only package", { key: "workbench.plugin-package.error.content-only" }, { reason: "not_content_package" });
  let content: string;
  try { content = new PluginPackageStore(home).keptText(record.plugin_id, record.package_digest); }
  catch { throw pluginErrors.export_unavailable("Stored package is unreadable or does not match the installation", { key: "workbench.plugin-package.error.export-failed" }, { reason: "package_missing" }); }
  return { plugin_id: record.plugin_id,
    filename: `${record.plugin_id}.json`, media_type: "application/json", content };
}

export const pluginPackageExportHandler = (home: string, source: ProjectPluginHost) =>
  bindActionHandler(pluginPackageExport, (input, caller) => exportPluginPackage(home, source, caller, input.install_id));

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
      const row = rows.find(({ record }) => record.plugin_id === pluginId && record.state !== "uninstalled" && hasPackage(record));
      return row && packages.installed(row.record).packaged;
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
  const model = () => skillModel(home, completion);
  return {
    service: new SkillAuthoringService({ ...skillPackagePorts(home, source, install),
      // The personal pack is the Home's one installation, a member of every partition (user decision 2026-11-28): it comes off at the
      // partition's door like the project's pack, and the uninstall applies in every partition.
      uninstall: async (scope, who, caller) => {
        await install.control({ action: "uninstall", plugin_id: SKILL_AUTHORED_PLUGIN_UUIDS[scope], keep_data: false }, who, caller);
      },
      mayEdit: (skillId, caller) => hostAssetEditPermission(permissions ?? activePermissionService(home) ?? homePermissionServiceNow(home), "skill")(skillId, caller),
      holdEdit: (skillId, caller) => holdAssetEditPermission(permissions ?? activePermissionService(home) ?? homePermissionServiceNow(home), "skill")(skillId, caller),
      }),
    cases: homeAgentDefinitions(home).skillCases,
    draft: async (intent, caller) => {
      const scenes = await activeScopeSkillScenes(source, caller.project_id, caller.locale);
      return draftSkill(intent, model(), { signal: caller.signal, beforeDispatch: caller.beforeEffect, origin: caller },
        appliesTo => skillAudienceActive(appliesTo, scenes));
    },
    draftAvailability: () => textModelAvailability(model),
  };
}

const renewals = new WeakMap<object, PluginInstallService["renewTrial"]>();

/** Renewing a trial for the Host part of the plugin that made it (S-plugin-trial). Held for Host composition alone: no action, route or plugin service names it. */
export function pluginTrialRenewalOf(localHost: object): PluginInstallService["renewTrial"] {
  const renew = renewals.get(localHost);
  if (!renew) throw new ActionError("actions.service_unavailable", "Plugin installation is not composed for this Host", { text_key: "common.error.unavailable" });
  return renew;
}

/** `bundle`: the package of a plugin the app does not ship; one it ships is in every Home, and only joins the project. */
type RoomInstall = (projectId: string, manifest: PluginManifest, bundle?: unknown) => Promise<void>;
const roomInstalls = new WeakMap<object, RoomInstall>();

/** What a plugin asks for that reaches beyond a room: this computer's files and network, and every permission that leaves it. */
const outsideRoom = ({ local_access, permissions }: PluginManifest): string[] => [
  ...(local_access?.files ? [capability.localFiles] : []), ...(local_access?.network ? [capability.localNetwork] : []),
  ...permissions.map(({ permission }) => permission).filter(closedInRoom),
];

/**
 * Lets a plugin into a project of a room with nobody pressing. Only a room takes one that way (S-studio-sandbox-contained): its Home is empty,
 * temporary and nobody's. The person's own Host is never one, and there installing stays the person's act on the sheet (S-84).
 * What reaches beyond the room is refused to the plugin before it is there, whatever the person agreed to for the installed one: the room's Home
 * is empty but this computer is not, and what keeps an installed plugin out of the person's Home guards only the Home it runs in.
 */
export function pluginRoomInstallOf(host: { readonly room: true }): RoomInstall {
  const install = roomInstalls.get(host);
  if (host.room !== true || !install) throw new ActionError("actions.forbidden", "Only a room takes a package without the person", { text_key: "common.error.forbidden" });
  return install;
}

/** The install provider over the Home: its ledger, its kept packages, and the project the plugin is installed in. */
export function pluginInstallProviderFor(home: string, source: ProjectPluginHost,
  completion: HostCompleteText | null | undefined, systemSkillsDirectory: string | undefined,
  permissions: LocalPermissionService): ActionProviderRegistration {
  const service = pluginInstallServiceFor(home, source, permissions);
  if (source.localHost) renewals.set(source.localHost, input => service.renewTrial(input));
  if (source.localHost) roomInstalls.set(source.localHost, async (projectId, shipped, given) => {
    const caller = { principal: { kind: "human", entry: "workbench" }, project_id: projectId } as const;
    const bundle = given === undefined ? undefined : parsePluginPackage(given), pkg = bundle && readKeptPackage(bundle.payload), manifest = pkg?.manifest ?? shipped;
    // First: an agreement only fills in what is not decided yet, so nothing after this opens it again.
    await closePluginPermissions(permissions, manifest, projectId, caller, outsideRoom(manifest).map(permission => ({ permission, scopes: ["home", "project"] })));
    if (!bundle || !pkg) return;
    await recordInstallConsent(permissions, manifest, projectId, caller);
    await installPackageInProject(source, projectId, new PluginPackageStore(home).save(bundle, pkg));
  });
  const provider = pluginInstallProvider(service, skillImportFor(home, source, service), skillAuthoringFor(home, source, service, completion, permissions));
  // The AI kit's pack headers and a content package's export come from the install records and packages this provider owns (§4.6, §4.9).
  return { ...provider, definitions: [...provider.definitions, pluginsKitReport, pluginPackageExport],
    handlers: [...provider.handlers, bindActionHandler(pluginsKitReport, (_input, caller) => pluginKitHeaders(home, source, caller, systemSkillsDirectory)), pluginPackageExportHandler(home, source)] };
}

/** What listens for as long as a preview is held, and no longer than the Host that holds it. */
const looks = homeSlot("plugin-install-previews", () => new Set<() => void>(), { release: held => { for (const end of held) end(); } });
function heldLook(home: string, look: () => void): () => void {
  const held = homeTable(home, looks), off = onSpacesChanged(home, look), end = () => { held.delete(end); off(); };
  held.add(end);
  return end;
}

function pluginInstallServiceFor(home: string, source: ProjectPluginHost, permissions: LocalPermissionService): PluginInstallService {
  const packages = new PluginPackageStore(home);
  return new PluginInstallService({ activeSkillScenes: (projectId, locale) => activeScopeSkillScenes(source, projectId, locale), skillStates: (scope, install) => new Map([...homeAgentDefinitions(home).skills.effectiveSettings(scope).values()].filter(row => row.install_id === install).map(row => [row.skill_id, row.state])), ledger: homeConsentLedger(home), packages,
    // Which of the person's memories it asks to read is for every space at once: the sheet that only adds it here does not ask for that again.
    recordInstallConsent: async (manifest, projectId, caller, over) => over && projectId !== null ? recordReplacementConsent(permissions, over === "same" ? { ...manifest, memory: undefined } : manifest, projectId, caller) : recordInstallConsent(permissions, manifest, projectId, caller),
    closedPermissions: (manifest, projectId) => closedPluginPermissions(permissions, manifest, projectId),
    openPermissions: (manifest, projectId, caller, shown) => openPluginPermissions(permissions, manifest, projectId, caller, shown),
    unagreedPermissions: (manifest, projectId) => unagreedPluginPermissions(permissions, manifest, projectId),
    agreePermissions: (manifest, projectId, caller, named) => agreePluginPermissions(permissions, manifest, projectId, caller, named),
    closePermissions: (manifest, projectId, caller, rows) => closePluginPermissions(permissions, manifest, projectId, caller, rows),
    predecessorInfo: async (manifest, projectId) => {
      const oldUuid = manifest.supersedes!;
      const name = homeInstallationDirectory(home).get(oldUuid)?.manifest?.name ?? null;
      const can_inherit_grants = await hasInheritablePredecessorGrants(permissions, manifest, { principal: { kind: "human", entry: "workbench" }, project_id: projectId });
      return { name, can_inherit_grants };
    },
    inheritPredecessorGrants: (manifest, _projectId, caller) => inheritPredecessorGrants(permissions, manifest, caller),
    installInProject: (projectId, release, check, complete, beforeInstall, trial, undoes) => installPackageInProject(source, projectId, release, check, complete, beforeInstall, trial, undoes),
    trials: trialConsent(permissions),
    madeHere: pluginId => madeInStudio(home, pluginId) ? { href: objectLink(PERSONAL_SPACE_PROJECT_ID, { surface: BUILDER_PLUGIN_ID, params: { openRecord: pluginId } }) } : undefined,
    putsBack: async (record, locale) => {
      const back = await putsBack(home, record);
      return back && { name: projectDirectoryWords(back.manifest, directoryWordResolver(null, locale)).name, in_studio: back.in_studio };
    },
    keptData: locale => [...homeInstallationDirectory(home).values()].flatMap(({ record, manifest, ...entry }) => record?.state !== "uninstalled" || !record.retain_private_data || isPendingUninstall(record) || PREINSTALLED_PACKAGES.has(record.plugin_id)
      || !spacesKept(home, { plugin_uuid: record.plugin_id, install_id: record.install_id }).length ? []
      : [{ plugin_id: record.plugin_id, name: manifest ? projectDirectoryWords(manifest, directoryWordResolver(declarationText({ ...entry, record, manifest }, home), locale)).name : uiText.text("workbench.immersive-shell.plugin") }]),
    settled: (pluginId, digest) => { if (digest === null) forgetStudioInstalls(home, pluginId); else { recordStudioInstall(home, pluginId, digest); settleAttempts(home, { plugin_uuid: pluginId, install_id: installIdentity({ plugin_uuid: pluginId }) }, digest); } },
    effects: async (next, call) => source.localHost ? replaceEffects(home, next, call, () => pluginUsedBy(source.localHost!, next.plugin_uuid, call)) : undefined,
    access: { may: projectId => mayKnow(home, projectId), changed: look => heldLook(home, look) },
    workOf: sessionId => { const works = source.localHost?.assistantStore?.(); return (works?.ofSession(LOCAL_PERSON_ACTOR_ID, sessionId) ?? works?.carriedIn(LOCAL_PERSON_ACTOR_ID, sessionId))?.work_id; },
    underWay: pluginId => pluginCallUnderWay(home, pluginId),
    kept: projectId => {
      const library = (plugin_uuid: string) => libraryOf(home, projectId, { plugin_uuid, install_id: installIdentity({ plugin_uuid }) });
      return { ids: pluginId => rowsOf(library(pluginId)).ids, stamp: pluginId => libraryStamp(library(pluginId)), left: manifest => tableLeft(library(manifest.plugin_uuid), manifest) };
    },
    read: async (projectId, provider_id, capability_id, input, signal) => {
      const reference = await resolveProjectInstallReference(source, projectId), { localHost } = source;
      if (!reference || !localHost) throw new ActionError("actions.scope_mismatch", "An open project is required", { text_key: "workbench.project.error.open-first" });
      return asHostLook(async () => localHost.actionClient(reference).invoke(await localHost.localPersonContext(reference, signal), { capability_id, provider_id }, input));
    },
    endTrial: (projectId, record, check) => settleInProject(source, projectId, record, runtime => runtime.endTrial(record.install_id, record, check)),
    earlier: {
      kept: (record, manifest) => earlierKept(home, record, manifest),
      forget: (projectId, record, what, check) => settleInProject(source, projectId, record, runtime => runtime.forgetEarlier(record.install_id, record, what, check)),
      empty: (record, manifest, check) => clearEarlier(home, record, manifest, check),
      rows: (record, manifest, projectId) => rowsBehind(home, record, manifest, projectId),
    },
    trialOver: pluginId => trialOverInProjects(source, pluginId),
    reloadInstalled: async (projectId, pluginId, everywhere) => {
      await reloadInstalledPackageInProject(source, projectId, pluginId);
      // One project that cannot start it again does not keep the others on what they held before.
      for (const { project_id } of everywhere ? source.host.projects() : []) if (project_id !== projectId) {
        await reloadInstalledPackageInProject(source, project_id, pluginId).catch(error => hostLog.warn("plugins", "permission_reload_failed", error, { project_id, plugin_id: pluginId }));
      }
    },
    presentationCatalog: projectId => installationPresentationCatalog(source, projectId),
    assertIntegrationsFree: async manifest => (await homeIntegrationRegistry(home)).assertFree(manifest),
    integrationHolder: manifest => {
      try { integrationRegistryFor(home).assertFree(manifest); return undefined; }
      catch (error) { const holder = error instanceof ActionError ? error.details?.holder : undefined; return typeof holder === "string" ? holder : undefined; }
    },
    installed: (projectId, keptFor) => installedPluginsInProject(source, projectId, keptFor),
    dependencies: (manifest, projectId, requires, resolve, locale) => installDependencies(home, manifest, projectId, requires, resolve, locale),
    offers: (projectId, { capability_id }, pluginId) => {
      const project = source.host.projects().find(row => row.project_id === projectId);
      return project !== undefined && capabilityOffered(projectId, home, capability_id, pluginId, reference => source.host.client(project).availability(reference).available);
    },
    offeredWhenOn: (capabilityId, pluginId, locale) => {
      const entry = installedProjectPlugins(home).find(({ plugin_id, manifest }) => plugin_id !== pluginId && manifest && offeredCapabilities(manifest).has(capabilityId));
      return entry?.manifest ? { plugin_id: entry.plugin_id, name: projectDirectoryWords(entry.manifest, directoryWordResolver(declarationText(entry, home), locale)).name } : undefined;
    },
    turnsOn: async (manifest, projectId, locale) => {
      const known = installedProjectPlugins(home).flatMap(entry => entry.manifest ? [{ ...entry, manifest: entry.manifest }] : []), id = manifest.plugin_uuid;
      const companions = projectCompanions(id, [...known.filter(entry => entry.plugin_id !== id), { manifest }], "all");
      if (!companions.length) return [];
      const members = await readPartitionMembership(home, catalog => catalog.projectPluginMembership(projectId).plugins);
      const here = new Set(members.state === "known" ? members.value : []);
      // A plugin that is a member already brings nothing with it when its package is replaced.
      return here.has(id) ? [] : known.filter(entry => companions.includes(entry.plugin_id) && !here.has(entry.plugin_id))
        .map(entry => ({ plugin_id: entry.plugin_id, name: projectDirectoryWords(entry.manifest, directoryWordResolver(declarationText(entry, home), locale)).name }));
    },
    repair: (input, caller) => repairInstalledPackage(source, input, caller),
    control: (projectId, input) => controlPackageInProject(source, projectId, input),
    homeInstalled: async keptFor => installedHomePlugins(home, keptFor),
    personalSpaceInstalled: () => personalSpacePlugins(source),
    bundledDirectory: source.options.bundledPluginsDirectory ?? bundledPackagesDirectory(),
    });
}
