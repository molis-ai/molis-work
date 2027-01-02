import fs from "node:fs";
import { manifestSettingsViews, type checksAddress, type DynamicPluginSettingsNavItem, type ManifestSettingsViewDescriptor, type MolisWorkSettingsView, type SettingsEditor, type WebSettingsProject } from "@molis-ai/molis-work-app-workbench";
import { ActionError, isPlatformTextKey, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SettingSource, SettingsDeclaration, SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import type { SettingsPageModel, TextRef, UiPageData } from "@molis-ai/molis-work-contracts/platform/ui";
import { resolveActionProviderId, type PluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { pluginTextOwner, resolveManifestText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginTextForOwner } from "@molis-ai/molis-work-ui-host";
import { webEffectControl } from "./authorization-settings-control.js";
import { listConnectorConnectionViews } from "@molis-ai/molis-work-service-connectors";
import { installedPluginDeclarations } from "./effective-plugin-manifests.js";
import { activeLocale, hostLog, readText, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { storeRefusal } from "./home-stores.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { hostSurfaceByManifestId } from "./host-surfaces.js";
import { currentInstalledPluginHost } from "./installed-plugin-host.js";
import { hasPackage } from "./installed-release.js";
import { assertStageInstallation, installedStageIdentity, installedStagePath, runningInstallationMatches } from "./installed-stage-identity.js";
import { bindLocalWebActions, LOCAL_OWNER_PERMISSIONS } from "./local-web-actions.js";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import { runningPluginDirectory } from "./plugin-directory.js";
import { pluginsHeldBack } from "./plugin-install-records.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import type { PluginPlatform } from "./plugin-platform.js";
import { pluginSettingsContext } from "./plugin-local-tools-service.js";
import { projectPluginJudge } from "./project-plugin-state.js";
import type { LocalProjectDatabase } from "./project-database-schema.js";
import type { HostPersonEntry, HostProjects } from "./project-host-ports.js";
import { runtimePanelView } from "./project-plugin-stages.js";
import { runningProjectPluginPlatforms } from "./project-plugin-state.js";
import { declarationText, installationText, manifestWordResolver, projectTextPacks } from "./ui-text-provider.js";
import type { CatalogRequestContext } from "./web-catalog.js";
import type { LocalWebComposition } from "./web-composition.js";
import { readLocalWebBody, refuseLocalWebRequest, sendLocalWebJson as sendJson, sendLocalWebRefusal } from "./web-http.js";
import { currentLocale } from "./web-locale.js";

export interface DiscoveredDynamicSettingsEntries extends DynamicPluginSettingsNavItem {
  readonly kind: "entries";
  readonly manifest: PluginManifest;
  readonly declaration: SettingsDeclaration;
  readonly scope: "home" | "project";
  readonly record: PluginInstanceRecord;
  assertCurrent(): void;
  readonly readAction: ActionDefinition;
  readonly writeAction: ActionDefinition;
  readonly localePacks: PluginLocaleReader | null;
}

export interface DiscoveredDynamicSettingsView extends DynamicPluginSettingsNavItem {
  readonly kind: "view";
  readonly manifest: PluginManifest;
  readonly view: ManifestSettingsViewDescriptor;
  readonly scope: "home" | "project";
  readonly record: PluginInstanceRecord;
  readonly platform: PluginPlatform;
  readonly dataAction?: ActionDefinition;
  readonly localePacks: PluginLocaleReader | null;
  readonly hasClient: () => boolean;
}

export type DiscoveredDynamicSettingsPlugin = DiscoveredDynamicSettingsEntries | DiscoveredDynamicSettingsView;

export interface InactiveSettingsPlugin {
  readonly preview?: { manifest: PluginManifest; view: ManifestSettingsViewDescriptor; words: PluginLocaleReader | null };
  readonly plugin_id: string;
  readonly section_id: string;
  readonly label: string;
  readonly isHomeScoped: boolean;
  readonly record: PluginInstanceRecord | null;
  readonly supervisorState: { readonly status: string; readonly code: string | null } | null;
  readonly recoveryError: string | null;
  readonly navItem: DynamicPluginSettingsNavItem;
  /** Its page has a place for the platform's list of the person's checks. */
  readonly settings_checks: boolean;
}

export const toDynamicSettingsNavItem = ({ kind, section_id, plugin_id, label, icon, order, address, record }: DiscoveredDynamicSettingsPlugin): DynamicPluginSettingsNavItem => ({
  kind, section_id, plugin_id, label,
  ...(icon ? { icon } : {}),
  ...(order !== undefined ? { order } : {}),
  ...(address ? { address } : {}),
  installation_generation: record.installation_generation,
  manifest_digest: record.manifest_digest,
});

/** Every platform an open project's plugins run on now, its packages' included; starts none. */
async function projectPlatforms(store: LocalProjectDatabase, projectId: string) {
  const installed = currentInstalledPluginHost(store, projectId)?.platform;
  return [...await runningProjectPluginPlatforms(store, projectId), ...installed ? [installed] : []];
}

/** The plugins the context project runs, when it is open here; a settings page starts none to list them. */
export async function projectDirectory(host: HostProjects, project: WebSettingsProject | null, home?: string) {
  if (!project || !fs.existsSync(project.database_path)) return [];
  return host.withProject(molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }), async runtime => {
    const entries = (await projectPlatforms(runtime.store, runtime.project_id)).flatMap(platform => runningPluginDirectory(platform.supervisor, home));
    return [...new Map(entries.map(entry => [entry.plugin_id, entry] as const)).values()];
  }).catch(error => {
    if (storeRefusal(error)) {
      hostLog.warn("settings", "project_directory_unavailable", error);
      return [];
    }
    throw error;
  });
}

export function settingsMcpConnections(homeDirectory: string) {
  return {
    mcp_connections: listConnectorConnectionViews(homeDirectory)
      .filter(item => item.state === "connected" && (item.service_id === "mcp-bearer" || (item.auth_method === "mcp" && item.agent_available !== false)))
      .map(item => ({ connection_id: item.connection_id, display_name: item.display_name, ...(item.mcp_endpoint ? { mcp_endpoint: item.mcp_endpoint } : {}) })),
  };
}

/** Whether a project plugin is enabled in the project the settings were opened from (the same judge the project's actions use). */
export async function projectShownJudge(composition: LocalWebComposition, homeDirectory: string | undefined, project: WebSettingsProject | null): Promise<(pluginId: string) => boolean> {
  if (!project || !homeDirectory) return () => true;
  return composition.withCatalog({ homeDirectory }, catalog => {
    const judge = projectPluginJudge(catalog, project.project_id);
    return (pluginId: string) => judge(pluginId) !== false;
  });
}

/** A project's plugins as the settings show them; without a project, none. */
export async function pluginMembership(composition: LocalWebComposition, homeDirectory: string | undefined, projectId: string | null): Promise<{
  plugins: readonly string[] | undefined; shown: readonly string[]; revision?: string;
}> {
  if (!projectId || !homeDirectory) return { plugins: undefined, shown: [] };
  return composition.withCatalog({ homeDirectory }, catalog => {
    const { plugins, revision } = catalog.projectPluginMembershipWithRevision(projectId);
    return { plugins, shown: plugins, revision };
  });
}

function hasInstalledHomeSettingsPlugin(homeDirectory: string | undefined): boolean {
  if (!homeDirectory) return false;
  return installedPluginDeclarations(homeDirectory).some(entry =>
    entry.record?.state !== "uninstalled"
    && entry.manifest?.runtime?.scope === "home"
    && !hostSurfaceByManifestId(entry.plugin_id)
    && Boolean(entry.manifest.settings_entries?.entries.length || entry.manifest.ui?.views?.some(view => view.slot === "settings")),
  );
}

export async function discoverHomeSettingsPlugins(
  localHost: HostPersonEntry,
  composition: LocalWebComposition,
  homeDirectory: string | undefined,
  projects: readonly WebSettingsProject[],
): Promise<DiscoveredDynamicSettingsPlugin[]> {
  if (!hasInstalledHomeSettingsPlugin(homeDirectory)) return [];
  const personalProject = projects.find(project => project.project_id === PERSONAL_SPACE_PROJECT_ID) ?? null;
  if (!personalProject) return [];
  const personalDynamic = await discoverDynamicSettingsPlugins(localHost, personalProject, await projectShownJudge(composition, homeDirectory, personalProject), homeDirectory);
  return personalDynamic.filter(item => item.scope === "home");
}

/** Discover running plugins' settings pages from their runtime Manifests — both custom settings views and `settings_entries`. */
export async function discoverDynamicSettingsPlugins(
  localHost: HostPersonEntry,
  contextProject: WebSettingsProject | null,
  shownInProject: (pluginId: string, scope: "home" | "project") => boolean,
  homeDirectory: string | undefined,
): Promise<DiscoveredDynamicSettingsPlugin[]> {
  if (!contextProject) return [];
  const projectRef = molisWorkHostProjectReference({ databasePath: contextProject.database_path, projectId: contextProject.project_id });
  await bindLocalWebActions(localHost, projectRef, LOCAL_OWNER_PERMISSIONS).discover();
  return localHost.withProject(projectRef, runtime => runningSettingsPlugins(runtime.store, runtime.project_id, shownInProject, homeDirectory));
}

/** The shell already has an open project. Show its declared settings entries and settings views without starting a plugin or reading any settings. */
export async function projectSettingForms(store: LocalProjectDatabase, projectId: string, shown: readonly string[], homeDirectory: string | undefined) {
  const visible = new Set(shown);
  const installedHost = currentInstalledPluginHost(store, projectId);
  const entries = await runningSettingsPlugins(
    store, projectId, (id, scope) => scope === "home" ? !installedHost?.switchedOffHere(id) : visible.has(id), homeDirectory,
  );
  return entries.map(toDynamicSettingsNavItem);
}

async function runningSettingsPlugins(store: LocalProjectDatabase, projectId: string,
  shownInProject: (id: string, scope: "home" | "project") => boolean, homeDirectory: string | undefined): Promise<DiscoveredDynamicSettingsPlugin[]> {
  const found: DiscoveredDynamicSettingsPlugin[] = [];
  const locale = activeLocale() ?? currentLocale();
  const register = (
    manifest: PluginManifest | undefined, scope: "home" | "project", record: PluginInstanceRecord, platform: PluginPlatform,
    current: () => PluginInstanceRecord | null, localePacks: PluginLocaleReader | null, hasClient: () => boolean,
  ) => {
    if (!manifest) return;
    const resolve = manifestWordResolver(localePacks, locale);
    const providerId = resolveActionProviderId(record);
    const settingsViews = manifestSettingsViews(manifest, { resolveText: resolve });
    if (settingsViews.length > 0) {
      if (hostSurfaceByManifestId(manifest.plugin_uuid)) return;
      for (const view of settingsViews) {
        const dataAction = view.settings_data_action ? { ...view.settings_data_action, provider_id: providerId } : undefined;
        found.push({
          kind: "view", section_id: view.section_id, plugin_id: manifest.plugin_uuid, label: view.label, icon: view.icon,
          ...(view.order !== undefined ? { order: view.order } : {}), address: view.address,
          manifest, view, scope, record, platform, ...(dataAction ? { dataAction } : {}), localePacks, hasClient,
        });
      }
      return;
    }
    if (!manifest.settings_entries?.entries.length) return;
    const readAction = manifest.actions?.find(a => a.capability_id === manifest.settings_entries!.read.capability_id);
    const writeAction = manifest.actions?.find(a => a.capability_id === manifest.settings_entries!.write.capability_id);
    if (!readAction || !writeAction || readAction.action.scope !== scope || writeAction.action.scope !== scope) return;
    const installation = installedStageIdentity(scope, record);
    const assertCurrent = () => assertStageInstallation(scope, current(), installation);
    const label = manifest.name_text !== undefined ? resolveManifestText(pluginTextOwner(manifest), manifest.name, manifest.name_text, resolve) : manifest.name;
    found.push({
      kind: "entries", section_id: manifest.plugin_uuid + "~" + scope + "~" + record.install_id, plugin_id: manifest.plugin_uuid,
      label: label + " · " + readText(scope === "home" ? "workbench.settings-assistant.personal" : "workbench.settings-assistant.current-project"),
      manifest, declaration: manifest.settings_entries, scope, record, assertCurrent,
      readAction: { ...readAction, provider_id: providerId }, writeAction: { ...writeAction, provider_id: providerId }, localePacks,
    });
  };
  const installedHost = currentInstalledPluginHost(store, projectId), registered = new Set<string>();
  for (const platform of await projectPlatforms(store, projectId)) {
    for (const record of platform.runtime.list()) {
      if (record.state !== "running" || platform.supervisor.state(record.plugin_id)?.status !== "running" || registered.has(record.install_id)) continue;
      const source = platform.supervisor.activeInstance(record.plugin_id)?.source?.();
      if (!source || !runningInstallationMatches(record, source)) continue;
      const manifest = source.manifest;
      const scope: "home" | "project" = manifest.runtime?.scope === "home" ? "home" : "project";
      if (!shownInProject(record.plugin_id, scope)) continue;
      registered.add(record.install_id);
      const localePacks = installationText(record, homeDirectory);
      const hasClient = () => hasPackage(record) && Boolean(installedHost?.releaseFor(record.plugin_id)?.packaged.code?.clientSha256);
      register(manifest, scope, record, platform, () => platform.runtime.get(record.install_id), localePacks, hasClient);
    }
  }
  return found;
}

export function settingsEditor(plugin: DiscoveredDynamicSettingsEntries, values: SettingsValues, projectId: string | null): SettingsEditor {
  const locale = activeLocale() ?? currentLocale();
  const resolve = manifestWordResolver(plugin.localePacks, locale);
  const resolveEntryText = (ref: TextRef, fallback: string): string => {
    if ("literal" in ref) return ref.literal;
    if (isPlatformTextKey(ref.key)) return readWorkbenchText(ref.key, locale, ref.args);
    return resolve ? resolve({ owner: plugin.plugin_id, key: ref.key, ...(ref.args ? { args: ref.args } : {}) }, ref.fallback ?? fallback) : (ref.fallback ?? fallback);
  };
  const sourceLabels = {
    project: readWorkbenchText("workbench.scene.project", locale),
    personal: readWorkbenchText("workbench.scene.personal", locale),
    provider_default: readWorkbenchText("workbench.scene.provider_default", locale),
    unavailable: readWorkbenchText("workbench.scene.unavailable", locale),
  } satisfies Record<SettingSource | "unavailable", string>;
  const byKey = new Map(values.values.map(item => [item.key, item]));
  const common = pluginTextForOwner("workbench");
  if (!common) throw new ActionError("actions.unavailable", "Settings language unavailable", { text_key: "common.error.unavailable" });
  return {
    words: projectTextPacks(common, locale, true, true).map(pack => ({
      ...pack,
      messages: Object.fromEntries(Object.entries(pack.messages).filter(([key]) => key.startsWith("common.request-client.") || key.startsWith("common.recovery."))),
    })),
    identity: {
      plugin_id: plugin.plugin_id, scope: plugin.scope, project_id: projectId,
      plugin_install_id: plugin.record.install_id, installation_generation: plugin.record.installation_generation, manifest_digest: plugin.record.manifest_digest,
    },
    form: {
      title: plugin.label, sources: sourceLabels, apply: readText("workbench.settings.apply"),
      saved: readText("workbench.settings.plugin-value-saved"), invalid: readText("workbench.settings.plugin-value-invalid"),
      rows: plugin.declaration.entries.map(entry => {
        const current = byKey.get(entry.key);
        const row = { key: entry.key, title: resolveEntryText(entry.title, entry.key), hint: entry.summary && resolveEntryText(entry.summary, "") };
        if (current?.state !== "ok") return row;
        const layer = entry.layers[0] ?? (plugin.scope === "project" ? "project" : "personal");
        const type = "type" in entry.schema ? entry.schema.type : undefined;
        return {
          ...row,
          field: { layer, options: entry.schema.enum, value: current.value, source: current.source, kind: type === "string" || type === "boolean" ? type : "json", revision: current.layer_revisions?.[layer] ?? current.revision },
        };
      }),
    },
  };
}

export async function findInactiveSettingsPlugin(
  homeDirectory: string,
  localHost: HostProjects,
  composition: CatalogRequestContext["composition"],
  contextProject: WebSettingsProject | null,
  slug: string,
): Promise<InactiveSettingsPlugin | null> {
  const locale = activeLocale() ?? currentLocale();
  const declarations = installedPluginDeclarations(homeDirectory);
  const projectParticipation = contextProject ? await composition.withCatalog({ homeDirectory }, catalog => ({
    shown: new Set(catalog.projectPluginMembershipWithRevision(contextProject.project_id).plugins),
    disabled: new Set(catalog.disabledPartitionPlugins(contextProject.project_id)),
    removed: new Set(catalog.projectPluginRemovals(contextProject.project_id)),
  })).catch(() => null) : null;
  for (const entry of declarations) {
    if (!entry.manifest || entry.record?.state === "uninstalled" || hostSurfaceByManifestId(entry.plugin_id)) continue;
    const { manifest } = entry;
    const isHomeScoped = manifest.runtime?.scope === "home";
    if (!isHomeScoped && !contextProject && !manifest.ui.views?.some(view => view.settings_overview)) continue;
    const localePacks = declarationText(entry, homeDirectory);
    const resolve = manifestWordResolver(localePacks, locale);
    const scope: "home" | "project" = isHomeScoped ? "home" : "project";
    const settingsViews = manifestSettingsViews(manifest, { resolveText: resolve });
    let matched: { section_id: string; label: string; navItem: DynamicPluginSettingsNavItem; settings_checks: boolean } | null = null;
    if (settingsViews.length > 0) {
      const view = settingsViews.find(item => item.section_id === slug) ?? (manifest.plugin_uuid === slug ? settingsViews[0] : undefined);
      if (view) {
        matched = {
          section_id: view.section_id, label: view.label, settings_checks: view.settings_checks,
          navItem: { kind: "view", section_id: view.section_id, plugin_id: manifest.plugin_uuid, label: view.label, icon: view.icon, ...(view.order !== undefined ? { order: view.order } : {}), address: view.address },
        };
      }
    } else if (manifest.settings_entries?.entries.length) {
      const sectionId = entry.record ? `${manifest.plugin_uuid}~${scope}~${entry.record.install_id}` : manifest.plugin_uuid;
      if (manifest.plugin_uuid === slug || sectionId === slug) {
        const name = manifest.name_text !== undefined ? resolveManifestText(pluginTextOwner(manifest), manifest.name, manifest.name_text, resolve) : manifest.name;
        const navLabel = name + " · " + readText(scope === "home" ? "workbench.settings-assistant.personal" : "workbench.settings-assistant.current-project");
        matched = { section_id: sectionId, label: name, settings_checks: false, navItem: { kind: "entries", section_id: sectionId, plugin_id: manifest.plugin_uuid, label: navLabel } };
      }
    }
    if (!matched) continue;
    const runtimeStatus = contextProject ? await localHost.withProject(
      molisWorkHostProjectReference({ databasePath: contextProject.database_path, projectId: contextProject.project_id }),
      async runtime => {
        const installed = currentInstalledPluginHost(runtime.store, runtime.project_id);
        const recoveryError = installed?.recoveryErrors.code(manifest.plugin_uuid) ?? null;
        let projectRecord: PluginInstanceRecord | null = null;
        let supervisorState: { readonly status: string; readonly code: string | null } | null = null;
        for (const platform of await projectPlatforms(runtime.store, runtime.project_id)) {
          projectRecord ??= platform.runtime.list().find(row => row.plugin_id === manifest.plugin_uuid) ?? null;
          supervisorState ??= platform.supervisor.state(manifest.plugin_uuid);
        }
        return { projectRecord, supervisorState, recoveryError };
      },
    ).catch(() => null) : null;
    const overview = settingsViews.find(view => view.section_id === matched.section_id);
    const preview = overview && manifest.ui.views?.some(view => view.view_id === overview.view_id && view.settings_overview) ? { manifest, view: overview, words: localePacks } : undefined;
    if (!isHomeScoped && !contextProject && !preview) continue;
    if (!isHomeScoped && contextProject) {
      if (runtimeStatus?.projectRecord?.state === "uninstalled") continue;
      const inThisProject = Boolean(runtimeStatus?.recoveryError || runtimeStatus?.supervisorState
        || projectParticipation?.shown.has(manifest.plugin_uuid) || projectParticipation?.disabled.has(manifest.plugin_uuid) || projectParticipation?.removed.has(manifest.plugin_uuid));
      if (!inThisProject) continue;
    }
    return {
      plugin_id: manifest.plugin_uuid, section_id: matched.section_id, preview, label: matched.label, isHomeScoped,
      record: runtimeStatus?.projectRecord ?? entry.record ?? null, supervisorState: runtimeStatus?.supervisorState ?? null,
      recoveryError: runtimeStatus?.recoveryError ?? null, navItem: matched.navItem, settings_checks: matched.settings_checks,
    };
  }
  return null;
}

export async function handlePluginEntriesWrite(ctx: CatalogRequestContext): Promise<boolean> {
  const { request, response, serverOptions, localHost, composition } = ctx;
  const homeDirectory = serverOptions.homeDirectory!;
  if (pluginPageRequest(request)) { refuseLocalWebRequest(response); return true; }
  const control = webEffectControl(request, response, localHost, serverOptions.assertAccountCurrent);
  try {
    control.assertCurrent();
    const body = await readLocalWebBody(request);
    control.assertCurrent();
    const pluginId = typeof body.plugin_id === "string" ? body.plugin_id : "";
    const projectId = typeof body.project_id === "string" && body.project_id ? body.project_id : null;
    const projects = await composition.projectSettings.settingsProjects(homeDirectory);
    control.assertCurrent();
    const contextProject = projectId
      ? projects.find(p => p.project_id === projectId) ?? null
      : (body.scope === "home" ? projects.find(p => p.project_id === PERSONAL_SPACE_PROJECT_ID) ?? null : null);
    const dynamicPlugins = await discoverDynamicSettingsPlugins(localHost, contextProject, await projectShownJudge(composition, homeDirectory, contextProject), homeDirectory);
    control.assertCurrent();
    const target = dynamicPlugins.find((item): item is DiscoveredDynamicSettingsEntries => item.kind === "entries" && item.plugin_id === pluginId && item.scope === body.scope
      && item.record.install_id === body.plugin_install_id && item.record.installation_generation === body.installation_generation && item.record.manifest_digest === body.manifest_digest);
    if (!target || projectId && !contextProject) throw new ActionError("actions.provider_changed", "Plugin settings changed", { text_key: "workbench.web.error.plugin-settings-changed" });
    const projectRef = contextProject ? molisWorkHostProjectReference({ databasePath: contextProject.database_path, projectId: contextProject.project_id }) : undefined;
    const writeInput = { key: body.key, layer: body.layer, change: body.change, expected_revision: body.expected_revision, request_id: body.request_id, ...(body.recovery !== undefined ? { recovery: body.recovery } : {}) };
    const result = await bindLocalWebActions(localHost, projectRef, LOCAL_OWNER_PERMISSIONS, {
      signal: control.signal,
      assertCurrent: () => { control.assertCurrent(); target.assertCurrent(); },
    }).invoke(target.writeAction, writeInput);
    sendJson(response, 200, result);
  } catch (error) {
    sendLocalWebRefusal(response, error);
  } finally {
    control.dispose();
  }
  return true;
}

export async function buildPluginSettingsContent(input: {
  ctx: CatalogRequestContext;
  projects: readonly WebSettingsProject[];
  contextProject: WebSettingsProject | null;
  effectiveContextProject: WebSettingsProject | null;
  membership: { plugins: readonly string[] | undefined; shown: readonly string[]; revision?: string };
  platformPage: ReturnType<typeof hostSurfaceByManifestId>;
  platformSettings: ManifestSettingsViewDescriptor | undefined;
  inactive: InactiveSettingsPlugin | null;
  dynamicTarget: DiscoveredDynamicSettingsPlugin | undefined;
  /** Where the address opens the platform's checks. */
  checksAt: ReturnType<typeof checksAddress>;
}): Promise<{ sectionId: string; settings_frame?: MolisWorkSettingsView["settings_frame"]; settings_notice?: MolisWorkSettingsView["settings_notice"]; settings_checks?: MolisWorkSettingsView["settings_checks"] }> {
  const { ctx: { localHost, serverOptions, agentRuntimes }, projects, contextProject, effectiveContextProject, membership, platformPage, platformSettings, inactive, dynamicTarget } = input;
  if (platformSettings && platformPage) {
    const dataAction = platformSettings.settings_data_action;
    const model: Omit<SettingsPageModel, "primitives"> = {
      context: {
        projects: projects.map(project => ({ project_id: project.project_id, name: project.display_name })),
        project: contextProject ? { project_id: contextProject.project_id, name: contextProject.display_name, href: `/projects/${encodeURIComponent(contextProject.project_id)}/` } : null,
        runtimes: platformSettings.settings_runtimes ? await agentRuntimes() : [],
      },
      data: dataAction ? await bindLocalWebActions(localHost, undefined, LOCAL_OWNER_PERMISSIONS).invoke(dataAction, {}) : undefined,
    };
    const pluginKey = platformSettings.plugin_id;
    return {
      sectionId: platformSettings.section_id,
      settings_frame: {
        surface: { id: pluginKey, title: platformSettings.label, hidden: false, pluginId: pluginKey, mount: { contribution_id: platformSettings.contribution_id, surface: platformSettings.view_id, target_slot_id: "workbench.settings" }, settings: { routePrefix: "", styleFeatures: platformPage.manifest.ui.style_features } },
        platform: model,
      },
    };
  }
  if (inactive) {
    const { plugin_id: pluginId, label, isHomeScoped, record, supervisorState, recoveryError } = inactive;
    const isFailed = record?.state === "crashed" || record?.state === "quarantined" || supervisorState?.status === "failed" || supervisorState?.status === "blocked" || Boolean(recoveryError);
    const disabledInProject = !isFailed && !isHomeScoped && Boolean(effectiveContextProject && membership.plugins && !membership.plugins.includes(pluginId));
    let settings_frame: MolisWorkSettingsView["settings_frame"];
    let settings_notice: MolisWorkSettingsView["settings_notice"];
    if (!isFailed && inactive.preview && (disabledInProject || !effectiveContextProject)) {
      const { manifest, view, words } = inactive.preview;
      const settings = pluginSettingsContext(manifest, view, words, disabledInProject ? [] : projects, null, view.settings_runtimes ? await agentRuntimes() : []);
      settings_frame = {
        surface: { id: view.section_id, title: label, hidden: false, pluginId, mount: { contribution_id: view.contribution_id, surface: view.view_id, target_slot_id: "workbench.settings" }, settings: { routePrefix: "", static: true, styleFeatures: manifest.ui.style_features } },
        source: { initial: { settings } },
      };
    }
    if (disabledInProject && effectiveContextProject) {
      settings_notice = { plugin_id: pluginId, label, state: "enable", project_id: effectiveContextProject.project_id, revision: membership.revision ?? "" };
    } else if (!settings_frame) {
      const onTrial = serverOptions.homeDirectory && effectiveContextProject && pluginsHeldBack(serverOptions.homeDirectory, effectiveContextProject.project_id).has(pluginId);
      const state = onTrial ? "trial" : isFailed ? (supervisorState?.status === "blocked" || record?.state === "quarantined" ? "blocked" : "failed") : "disabled";
      settings_notice = { plugin_id: pluginId, label, state, code: supervisorState?.code ?? recoveryError ?? record?.last_error_code };
    }
    // The checks of a folder go on whoever works there, so the platform's list of them stays where it is while the plugin that gives it a place is off.
    const checks = inactive.settings_checks && effectiveContextProject ? { settings_checks: { prefix: `/projects/${encodeURIComponent(effectiveContextProject.project_id)}`, ...input.checksAt } } : {};
    return { sectionId: inactive.section_id, settings_frame, settings_notice, ...checks };
  }
  const target = dynamicTarget!;
  const projectRef = effectiveContextProject ? molisWorkHostProjectReference({ databasePath: effectiveContextProject.database_path, projectId: effectiveContextProject.project_id }) : undefined;
  if (target.kind === "view") {
    const panel = runtimePanelView(target.platform, { manifest: target.manifest }, "settings", target.view.view_id);
    if (!panel || panel.owner.install_id !== target.record.install_id || panel.owner.packaged && !target.hasClient()) {
      throw new ActionError("actions.provider_changed", "Settings page unavailable", { text_key: "workbench.web.error.plugin-settings-changed" });
    }
    const { owner, mount } = panel;
    owner.assertCurrent();
    const settings = pluginSettingsContext(target.manifest, target.view, target.localePacks, projects, effectiveContextProject, target.view.settings_runtimes ? await agentRuntimes() : []);
    const data = target.dataAction
      ? await bindLocalWebActions(localHost, projectRef, LOCAL_OWNER_PERMISSIONS, { assertCurrent: owner.assertCurrent }).invoke(target.dataAction, {})
      : target.view.settings_mcp_connections && effectiveContextProject ? settingsMcpConnections(serverOptions.homeDirectory!) : undefined;
    owner.assertCurrent();
    const prefix = effectiveContextProject ? "/projects/" + encodeURIComponent(effectiveContextProject.project_id) : "";
    const installed = owner.packaged ? { owner: target.plugin_id, page: installedStagePath(prefix, target.plugin_id, owner.installation) + "&settings=" + encodeURIComponent(target.view.view_id) } : undefined;
    return {
      sectionId: target.section_id,
      ...(target.view.settings_checks && effectiveContextProject ? { settings_checks: { prefix, ...input.checksAt } } : {}),
      settings_frame: {
        surface: { id: target.section_id, title: target.label, hidden: false, pluginId: target.plugin_id, mount, producer: owner.producer, installed, help: target.manifest.ui.help, settings: { routePrefix: prefix, styleFeatures: target.manifest.ui.style_features } },
        source: { initial: { settings, data: data as UiPageData["data"] } },
      },
    };
  }
  const values = await bindLocalWebActions(localHost, projectRef, LOCAL_OWNER_PERMISSIONS, { assertCurrent: target.assertCurrent }).invoke(target.readAction, { keys: target.declaration.entries.map(entry => entry.key) }) as SettingsValues;
  target.assertCurrent();
  return {
    sectionId: target.section_id,
    settings_frame: {
      surface: { id: target.section_id, title: target.label, hidden: false, pluginId: target.plugin_id, mount: { contribution_id: target.section_id, surface: "entries", target_slot_id: "workbench.settings" }, settings: { routePrefix: "", static: true } },
      source: { editor: settingsEditor(target, values, effectiveContextProject?.project_id ?? null) },
    },
  };
}
