import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { resolveActionProviderId, type PluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { hasPackage } from "./installed-release.js";
import { assertStageInstallation, installedStageIdentity, installedStagePath } from "./installed-stage-identity.js";
import { ActionError, isPlatformTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { TEXT_MODEL_API_FORMATS } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { projectPluginJudge } from "./project-action-availability.js";
import { readCatalogAccess } from "./team-catalog-access.js";
import { refusedOwner } from "./web-owner-unavailable.js";
import type { CapabilitySection, DynamicPluginSettingsNavItem, ManifestSettingsViewDescriptor, MolisWorkSettingsView, PlatformSettingsPage, SettingsEditor, WebSettingsProject } from "@molis-ai/molis-work-app-workbench";
import { manifestSettingsViews, platformSettingsAt } from "@molis-ai/molis-work-app-workbench";
import type { PluginPlatform } from "./plugin-platform.js";
import { runtimePanelView } from "./project-plugin-stages.js";
import { pluginSettingsContext } from "./plugin-settings-context.js";
import { hostSurfaceByManifestId } from "./host-surfaces.js";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SettingsDeclaration, SettingSource, SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import type { SettingsPageModel, TextRef, UiPageData } from "@molis-ai/molis-work-contracts/platform/ui";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import { bindLocalWebActions } from "./local-web-actions.js";
import { capabilitiesView } from "./web-capabilities.js";
import { currentInstalledPluginHost } from "./installed-plugin-host.js";
import { installedPluginDeclarations } from "./effective-plugin-manifests.js";
import { runningInstallationMatches } from "./installed-stage-identity.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { runningProjectPluginPlatforms } from "./project-plugin-state.js";
import type { LocalProjectDatabase } from "./project-database.js";
import { webEffectControl } from "./authorization-settings-control.js";
import { readLocalWebBody, refuseLocalWebRequest, sendLocalWebJson as sendJson, sendLocalWebRefusal } from "./web-http.js";
import { pluginTextOwner, resolveManifestText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { openedAgentDefinitions } from "./agent-definitions/agent-definitions.js";
import { agentDisplayModel } from "./agent-definitions/display-words.js";
import { withConnectorConnections } from "./connectors/store.js";
import { listConnectorConnectionViews } from "./connectors/access.js";
import { functionsConnectionStatus } from "./judgment-rules-host.js";
import { mcpAccessPageModel } from "./mcp-action-access.js";
import { connectorMcpProviderId } from "./local-provider-permissions.js";
import { withModelChecks } from "./model-provider-checks.js";
import { modelTemplatePageData } from "./model-provider-setup.js";
import { modelAddressFromTemplate, modelKeyHint, modelTemplateIdForAddress } from "./model-provider-templates.js";
import { mergePluginDirectories, pagePluginDirectory, runningPluginDirectory } from "./plugin-directory.js";
import { selectedTypeSafeConnection } from "./typesafe-connection.js";
import { callDiagnosticsView } from "./web-call-diagnostics.js";
import { connectorSettingsView } from "./web-connector-settings.js";
import { webSearchSettingsView } from "./web-search-http.js";
import { readWorkbenchText, activeLocale, inLanguagePreview, readText } from "@molis-ai/molis-work-host-base";
import { pluginTextForOwner } from "@molis-ai/molis-work-ui-host";
import { declarationText, installationText, projectTextPacks, manifestWordResolver } from "./ui-text-provider.js";
import { currentLocale } from "./web-locale.js";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import type { LocalWebComposition } from "./web-composition.js";
import type { CatalogRequestContext } from "./web-catalog-routes.js";

/** What a platform settings page is asked with: the request, and the project its settings were opened from. */
interface SettingsPageRequest {
  readonly ctx: CatalogRequestContext;
  readonly projects: readonly WebSettingsProject[];
  readonly contextProject: WebSettingsProject | null;
}
type SettingsPageData = (page: SettingsPageRequest) => Partial<MolisWorkSettingsView> | Promise<Partial<MolisWorkSettingsView>>;

/**
 * Settings › 角色 (docs/design/role-scope, plan C): the person's default and their own roles, read in the personal space where every
 * Characters action already answers; a project's default and members are in that project's settings. System and plugin roles are
 * listed here too.
 */
const charactersSettings: SettingsPageData = ({ ctx: { serverOptions: { homeDirectory: home } } }) => ({ characters: {
    route_prefix: `/projects/${PERSONAL_SPACE_PROJECT_ID}`, scope: "personal",
    ...(home && inLanguagePreview() ? { agent_display_model: agentDisplayModel(openedAgentDefinitions(home)?.registrations() ?? [], currentLocale() ?? undefined, "role") } : {}) } });

/** Every platform an open project's plugins run on now, its packages' included; starts none. */
async function projectPlatforms(store: LocalProjectDatabase, projectId: string) {
  const installed = currentInstalledPluginHost(store, projectId)?.platform;
  return [...await runningProjectPluginPlatforms(store, projectId), ...installed ? [installed] : []];
}

/** The plugins the context project runs, when it is open here; a settings page starts none to list them. */
async function projectDirectory(host: HostProjects, project: WebSettingsProject | null, home?: string) {
  if (!project) return [];
  return host.withProject(molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }), async runtime => {
    // Every platform the project's plugins run on: its main library group and each per-partition instance (batch 109-3), and its packages'.
    const entries = (await projectPlatforms(runtime.store, runtime.project_id)).flatMap(platform => runningPluginDirectory(platform.supervisor, home));
    return [...new Map(entries.map(entry => [entry.plugin_id, entry] as const)).values()];
  }).catch(() => []);   // a project that cannot be read now adds no plugin; the Home's and the market's stay
}

/**
 * What the Host reads for each platform settings page, beside what every settings page has (`PLATFORM_SETTINGS_REGISTRY` in the workbench
 * lists the pages). A page that needs nothing of its own has no entry; the settings route asks the opened page's and no other's.
 */
export const PLATFORM_SETTINGS_DATA: Readonly<Partial<Record<PlatformSettingsPage, SettingsPageData>>> = {
  usage: ({ ctx: { serverOptions: { homeDirectory: home } } }) => {
    const registrations = home ? openedAgentDefinitions(home)?.registrations() ?? [] : [];
    const words = Object.values(agentDisplayModel(registrations, currentLocale() ?? undefined));
    return { usage_names: {
      plugin: pagePluginDirectory(home).map(item => [item.plugin_id, item.name] as const),
      mcp: home ? settingsMcpConnections(home).mcp_connections.map(item => [connectorMcpProviderId(item.connection_id), item.display_name] as const) : [],
      role: words.flatMap(owner => Object.entries(owner.roles).map(([key, row]) => [key, row.name] as const)),
      prompt: words.flatMap(owner => Object.entries(owner.prompts).map(([key, row]) => [key, row.title] as const)),
      skill: registrations.flatMap(owner => (owner.methods ?? []).map(method => [owner.owner_id + "/" + method.skill_id, method.name] as const)),
    } };
  },
  // 评测 mounts the evaluation the first time its page opens (BLIND-26), and opens on the reply it was asked to make a question of.
  evaluation: async ({ ctx: { localHost, url, composition, serverOptions: { homeDirectory } } }) => {
    localHost.mountEvaluation();
    const draft = url.searchParams.get("draft");
    // The text models a round can be done with: an enabled text provider that has a key or needs none. The one the Assistant uses when none is
    // named (`resolveConfiguration`) is marked; a round started on 「默认模型」 names none and gets that one.
    const models = await composition.withCatalog({ homeDirectory }, catalog => {
      const first = catalog.models.resolveConfiguration();
      return catalog.models.list()
        .filter(provider => provider.enabled && TEXT_MODEL_API_FORMATS.includes(provider.api_format) && (provider.auth_mode === "none" || Boolean(provider.credential_ref)))
        .flatMap(provider => provider.models.filter(model => model.enabled).map(model => ({ provider_id: provider.provider_id, provider_name: provider.display_name, model_id: model.model_id,
          ...(provider.provider_id === first?.provider.provider_id && model.model_id === first.model.model_id ? { default: true } : {}) })));
    });
    return { evaluation_models: models, ...(draft ? { evaluation_draft: draft } : {}) };
  },
  authorizations: ({ ctx: { url } }) => url.searchParams.get("view") === "project-rules" ? { show_project_approval_rules: true } : {},
  characters: charactersSettings,
  projects: async ({ctx: {serverOptions: {homeDirectory}}}) => ({
    can_create_project: !!homeDirectory && (await readCatalogAccess(homeDirectory)).allows("createProject"),
  }),
  connectors: async ({ ctx: { localHost, serverOptions: { homeDirectory }, url }, contextProject }) => ({
    plugin_directory: mergePluginDirectories(await projectDirectory(localHost, contextProject, homeDirectory), pagePluginDirectory(homeDirectory)),
    ...await connectorSettingsView(localHost, homeDirectory, url, contextProject
      ? molisWorkHostProjectReference({ databasePath: contextProject.database_path, projectId: contextProject.project_id }) : undefined),
    ...(homeDirectory ? { functions_settings: {
      settings: functionsConnectionStatus(homeDirectory),
      connections: listConnectorConnectionViews(homeDirectory, "model-api"),
      selected_connection_id: selectedTypeSafeConnection(homeDirectory)?.connection_id,
    } } : {}),
    // 网页搜索 is one section of 服务连接.
    ...homeDirectory ? { web_search: await webSearchSettingsView(localHost) } : {},
  }),
  diagnostics: ({ ctx: { localHost, url, composition, serverOptions: { homeDirectory } } }) => ({
    ...callDiagnosticsView(localHost.callLog, url, { host: localHost, ...(homeDirectory ? { homeDirectory } : {}) }), periodic_tasks: composition.periodicTasks.list() }),
  models: async ({ ctx: { serverOptions: { homeDirectory }, url, composition } }) => ({ model_settings: await composition.withCatalog({ homeDirectory }, catalog => {
    const connections = homeDirectory ? listConnectorConnectionViews(homeDirectory, "model-api") : [];
    const providers = catalog.models.list(), templates = modelTemplatePageData(url.searchParams);
    const selected = url.searchParams.get("provider");
    const shown = templates.draft_provider ?? providers.find((provider) => provider.provider_id === selected);
    // Which key each provider holds and its revision, read in one pass over the connections rather than one open per provider and connection.
    const { refs, revisions } = connections.length ? withConnectorConnections(homeDirectory!, (store) => {
      const refs = new Map<string | null, string>(), revisions = new Map<string, string>();
      for (const connection of connections) {
        const row = store.require(connection.connection_id);
        refs.set(row.credential_ref, connection.connection_id);
        revisions.set(connection.connection_id, row.updated_at);
      }
      return { refs, revisions };
    }, "required") : { refs: new Map<string | null, string>(), revisions: new Map<string, string>() };
    return {
      // Each provider's last real check, so the page says "checked at …" or "never checked" rather than guessing (PF-A04).
      providers, health: withModelChecks(homeDirectory, providers, catalog.models.health()), connections,
      provider_template_ids: Object.fromEntries(providers.map(p => [p.provider_id, modelTemplateIdForAddress(p.base_url)])),
      selected_connection_ids: Object.fromEntries(providers.map((provider) => [provider.provider_id, refs.get(provider.credential_ref) ?? ""])),
      connection_updated_at: Object.fromEntries(revisions),
      selected_provider_id: selected,
      ...(shown ? {
        key_hint: modelKeyHint(shown.base_url, templates.draft_template_id),
        address_from_template: modelAddressFromTemplate(shown.base_url, templates.draft_template_id),
      } : {}),
      ...templates,
    };
  }) }),
  prompts: ({ ctx: { serverOptions: { homeDirectory } } }) => homeDirectory && inLanguagePreview()
    ? { agent_display_model: agentDisplayModel(openedAgentDefinitions(homeDirectory)?.registrations() ?? [], currentLocale() ?? undefined) } : {},
  // 外部 AI 工具: the tools on this machine, and what each may use of Molis Work (the former 对外接入).
  runtimes: async ({ ctx: { serverOptions: { homeDirectory }, localHost, url, runtimeIntegrations, composition }, projects }) => ({ runtimes: await runtimeIntegrations.detectAll(),
    ...homeDirectory ? { mcp_access: await mcpAccessPageModel({ home: homeDirectory, host: localHost, url, clients: runtimeIntegrations.clientDescriptors(), projects: [...projects], withCatalog: composition.withCatalog }) } : {} }),
};

interface DiscoveredDynamicSettingsEntries extends DynamicPluginSettingsNavItem {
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

interface DiscoveredDynamicSettingsView extends DynamicPluginSettingsNavItem {
  readonly kind: "view";
  readonly manifest: PluginManifest;
  readonly view: ManifestSettingsViewDescriptor;
  readonly scope: "home" | "project";
  readonly record: PluginInstanceRecord;
  readonly platform: PluginPlatform;
  readonly dataAction?: ActionDefinition;
  readonly localePacks: PluginLocaleReader | null;
  /** Whether its package ships a page script; asked only of the settings page that opens (a preinstalled package's is hashed on first ask). */
  readonly hasClient: () => boolean;
}

type DiscoveredDynamicSettingsPlugin = DiscoveredDynamicSettingsEntries | DiscoveredDynamicSettingsView;

const toDynamicSettingsNavItem = ({ kind, section_id, plugin_id, label, icon, order, address, record }: DiscoveredDynamicSettingsPlugin): DynamicPluginSettingsNavItem => ({
  kind,
  section_id,
  plugin_id,
  label,
  ...(icon ? { icon } : {}),
  ...(order !== undefined ? { order } : {}),
  ...(address ? { address } : {}),
  installation_generation: record.installation_generation,
  manifest_digest: record.manifest_digest,
});

function hasInstalledHomeSettingsPlugin(homeDirectory: string | undefined): boolean {
  if (!homeDirectory) return false;
  return installedPluginDeclarations(homeDirectory).some(entry =>
    entry.record?.state !== "uninstalled"
    && entry.manifest?.runtime?.scope === "home"
    && !hostSurfaceByManifestId(entry.plugin_id)
    && Boolean(entry.manifest.settings_entries?.entries.length || entry.manifest.ui?.views?.some(view => view.slot === "settings")),
  );
}

async function discoverHomeSettingsPlugins(
  localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects,
  composition: LocalWebComposition,
  homeDirectory: string | undefined,
  projects: readonly WebSettingsProject[],
): Promise<DiscoveredDynamicSettingsPlugin[]> {
  if (!hasInstalledHomeSettingsPlugin(homeDirectory)) return [];
  const personalProject = projects.find(project => project.project_id === PERSONAL_SPACE_PROJECT_ID) ?? null;
  if (!personalProject) return [];
  const personalDynamic = await discoverDynamicSettingsPlugins(
    localHost,
    personalProject,
    await projectShownJudge(composition, homeDirectory, personalProject),
    homeDirectory,
  );
  return personalDynamic.filter(item => item.scope === "home");
}

/**
 * Discover running plugins' settings pages from their runtime Manifests — both custom `ui.views[slot="settings"]`
 * views (host-02) and general `settings_entries` declarations (PEQ-05, P1-1).
 */
async function discoverDynamicSettingsPlugins(
  localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects,
  contextProject: WebSettingsProject | null,
  shownInProject: (pluginId: string, scope: "home" | "project") => boolean,
  homeDirectory: string | undefined,
): Promise<DiscoveredDynamicSettingsPlugin[]> {
  if (!contextProject) return [];
  const projectRef = molisWorkHostProjectReference({ databasePath: contextProject.database_path, projectId: contextProject.project_id });
  // A project with no running settings plugin lists none; a project that cannot be read is a failure, never an empty list (RB-P1-06).
  await bindLocalWebActions(localHost, projectRef, LOCAL_OWNER_PERMISSIONS).discover();
  return await localHost.withProject(projectRef, runtime =>
    runningSettingsPlugins(runtime.store, runtime.project_id, shownInProject, homeDirectory));
}

/** The shell already has an open project. Show its declared settings entries and settings views without starting a plugin or reading any settings. */
export async function projectSettingForms(store: LocalProjectDatabase, projectId: string, shown: readonly string[], homeDirectory: string | undefined) {
  const visible = new Set(shown);
  const installedHost = currentInstalledPluginHost(store, projectId);
  const entries = await runningSettingsPlugins(
    store,
    projectId,
    (id, scope) => scope === "home" ? !installedHost?.switchedOffHere(id) : visible.has(id),
    homeDirectory,
  );
  return entries.map(toDynamicSettingsNavItem);
}

async function runningSettingsPlugins(store: LocalProjectDatabase, projectId: string,
  shownInProject: (id: string, scope: "home" | "project") => boolean, homeDirectory: string | undefined): Promise<DiscoveredDynamicSettingsPlugin[]> {
  const found: DiscoveredDynamicSettingsPlugin[] = [];
  const locale = activeLocale() ?? currentLocale();
  const register = (
    manifest: PluginManifest | undefined,
    scope: "home" | "project",
    record: PluginInstanceRecord,
    platform: PluginPlatform,
    current: () => PluginInstanceRecord | null,
    localePacks: PluginLocaleReader | null,
    hasClient: () => boolean,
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
          kind: "view",
          section_id: view.section_id,
          plugin_id: manifest.plugin_uuid,
          label: view.label,
          icon: view.icon,
          ...(view.order !== undefined ? { order: view.order } : {}),
          address: view.address,
          manifest,
          view,
          scope,
          record,
          platform,
          ...(dataAction ? { dataAction } : {}),
          localePacks,
          hasClient,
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
    const label = manifest.name_text !== undefined
      ? resolveManifestText(pluginTextOwner(manifest), manifest.name, manifest.name_text, resolve)
      : manifest.name;
    found.push({
      kind: "entries",
      section_id: manifest.plugin_uuid + "~" + scope + "~" + record.install_id,
      plugin_id: manifest.plugin_uuid,
      label: label + " · " + readText(scope === "home" ? "workbench.settings-assistant.personal" : "workbench.settings-assistant.current-project"),
      manifest,
      declaration: manifest.settings_entries,
      scope,
      record,
      assertCurrent,
      readAction: { ...readAction, provider_id: providerId },
      writeAction: { ...writeAction, provider_id: providerId },
      localePacks,
    });
  };
  const installedHost = currentInstalledPluginHost(store, projectId), registered = new Set<string>();
  // Each platform the project runs plugins on (batch 109-3: a plugin with its own partition library runs on a per-partition instance).
  for (const platform of await projectPlatforms(store, projectId)) {
    for (const record of platform.runtime.list()) {
      // Only plugins actively running on this project's platform (S-94: never leak another project's installation).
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

function settingsEditor(
  plugin: DiscoveredDynamicSettingsEntries,
  values: SettingsValues,
  projectId: string | null,
): SettingsEditor {
  const locale = activeLocale() ?? currentLocale();
  const resolve = manifestWordResolver(plugin.localePacks, locale);
  const resolveEntryText = (ref: TextRef, fallback: string): string => {
    if ("literal" in ref) return ref.literal;
    if (isPlatformTextKey(ref.key)) {
      return readWorkbenchText(ref.key, locale, ref.args);
    }
    return resolve
      ? resolve({ owner: plugin.plugin_id, key: ref.key, ...(ref.args ? { args: ref.args } : {}) }, ref.fallback ?? fallback)
      : (ref.fallback ?? fallback);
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
    words: projectTextPacks(common, locale, true, true).map(pack => ({ ...pack,
      messages: Object.fromEntries(Object.entries(pack.messages).filter(([key]) => key.startsWith("common.request-client.") || key.startsWith("common.recovery."))) })),
    identity: {
      plugin_id: plugin.plugin_id, scope: plugin.scope, project_id: projectId,
      plugin_install_id: plugin.record.install_id, installation_generation: plugin.record.installation_generation,
      manifest_digest: plugin.record.manifest_digest,
    },
    form: {
      title: plugin.label, sources: sourceLabels, apply: readText("workbench.settings.apply"),
      saved: readText("workbench.settings.plugin-value-saved"), invalid: readText("workbench.settings.plugin-value-invalid"),
      rows: plugin.declaration.entries.map(entry => {
        const current = byKey.get(entry.key);
        const row = { key: entry.key, title: resolveEntryText(entry.title, entry.key),
          hint: entry.summary && resolveEntryText(entry.summary, "") };
        if (current?.state !== "ok") return row;
        const layer = entry.layers[0] ?? (plugin.scope === "project" ? "project" : "personal");
        const type = "type" in entry.schema ? entry.schema.type : undefined;
        const options = entry.schema.enum;
        return { ...row, field: { layer, options, value: current.value, source: current.source,
          kind: type === "string" || type === "boolean" ? type : "json",
          revision: current.layer_revisions?.[layer] ?? current.revision } };
      }),
    },
  };
}

/** Whether a project plugin is enabled in the project the settings were opened from (the same judge the project's actions use). */
async function projectShownJudge(composition: LocalWebComposition, homeDirectory: string | undefined, project: WebSettingsProject | null): Promise<(pluginId: string) => boolean> {
  if (!project || !homeDirectory) return () => true;
  return composition.withCatalog({ homeDirectory }, catalog => {
    const judge = projectPluginJudge(catalog, project.project_id);
    return (pluginId: string) => judge(pluginId) !== false;
  });
}

/** A project's plugins as the settings show them; what they show is the Host's to say (W5-02 B1): without a project, none. */
async function pluginMembership(composition: LocalWebComposition, homeDirectory: string | undefined, projectId: string | null): Promise<{
  plugins: readonly string[] | undefined; shown: readonly string[]; revision?: string;
}> {
  if (!projectId || !homeDirectory) return { plugins: undefined, shown: [] };
  return composition.withCatalog({ homeDirectory }, (catalog) => {
    const { plugins, revision } = catalog.projectPluginMembershipWithRevision(projectId);
    return { plugins, shown: plugins, revision };
  });
}

/** The settings and capability pages: one GET route, the page the address names, with the facts of the project it was opened from. */
export async function handleSettingsPage(ctx: CatalogRequestContext): Promise<boolean> {
  const { request, response, url, serverOptions, webService, controlToken, localHost, composition } = ctx;
  const { PAGE_CSP, projectSettings } = composition;
  const { renderMolisWorkSettings } = composition.workbenchRenderer;
  const opened = request.method === "GET" ? platformSettingsAt(url.pathname) : null;
  if (!opened) return false;
  const { page: section } = opened;
  const capabilitySection: CapabilitySection | undefined = section === "library" || section === "history" ? section : undefined;
  // A page that is not the project list still opens while the catalog is refused for its version (U3 §2.4), with no project to pick;
  // a page whose own facts are in the catalog (the models) meets the same refusal and gets its card.
  const projects = await projectSettings.settingsProjects(serverOptions.homeDirectory).catch((error: unknown) => {
    if (refusedOwner(serverOptions.homeDirectory, error)?.block.kind === "projects") return [];
    throw error;
  });
  const contextProjectId = url.searchParams.get("project");
  const contextProject = contextProjectId
    ? projects.find((project) => project.project_id === contextProjectId) ?? null
    : null;
  // The view keeps every partition (a page opened from the personal space resolves and labels it); the installation counts the
  // person's projects only (S-personal-partition-reserved).
  const personProjects = projects.filter((project) => project.project_id !== PERSONAL_SPACE_PROJECT_ID);
  if (capabilitySection && contextProjectId && !contextProject) {
    sendLocalWebRefusal(response, new ActionError("actions.missing", "Selected catalog project missing", { text_key: "workbench.web.error.catalog-project" }));
    return true;
  }
  const capabilities = capabilitySection && serverOptions.homeDirectory ? await capabilitiesView({ section: capabilitySection, url,
    homeDirectory: serverOptions.homeDirectory, host: localHost, withCatalog: composition.withCatalog }) : undefined;
  const page = await PLATFORM_SETTINGS_DATA[section]?.({ ctx, projects, contextProject }) ?? {};
  const membership = await pluginMembership(composition, serverOptions.homeDirectory, contextProject?.project_id ?? null);
  const dynamicPlugins = contextProject
    ? await discoverDynamicSettingsPlugins(localHost, contextProject, await projectShownJudge(composition, serverOptions.homeDirectory, contextProject), serverOptions.homeDirectory)
    : await discoverHomeSettingsPlugins(localHost, composition, serverOptions.homeDirectory, projects);
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": PAGE_CSP,
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
  });
  response.end(renderMolisWorkSettings({
    section,
    capabilities,
    ...(dynamicPlugins.length ? { dynamic_plugin_settings: dynamicPlugins.map(toDynamicSettingsNavItem) } : {}),
    context_project: contextProject,
    enabled_plugins: membership.plugins,
    shown_plugins: membership.shown,
    runtimes: [],
    projects,
    web_service: await webService.detect(),
    diagnostics: composition.installationDiagnostics(personProjects.length),
    ...page,
  }, controlToken));
  return true;
}

function settingsMcpConnections(homeDirectory: string) {
  return {
    mcp_connections: listConnectorConnectionViews(homeDirectory)
      .filter(item => item.state === "connected" && (item.service_id === "mcp-bearer" || (item.auth_method === "mcp" && item.agent_available !== false)))
      .map(item => ({ connection_id: item.connection_id, display_name: item.display_name, ...(item.mcp_endpoint ? { mcp_endpoint: item.mcp_endpoint } : {}) })),
  };
}

interface InactiveSettingsPlugin {
  readonly preview?: { manifest: PluginManifest; view: ManifestSettingsViewDescriptor; words: PluginLocaleReader | null };
  readonly plugin_id: string;
  readonly section_id: string;
  readonly label: string;
  readonly isHomeScoped: boolean;
  readonly record: PluginInstanceRecord | null;
  readonly supervisorState: { readonly status: string; readonly code: string | null } | null;
  readonly recoveryError: string | null;
  readonly navItem: DynamicPluginSettingsNavItem;
}

async function findInactiveSettingsPlugin(
  homeDirectory: string,
  localHost: HostProjects,
  composition: CatalogRequestContext["composition"],
  contextProject: WebSettingsProject | null,
  slug: string,
): Promise<InactiveSettingsPlugin | null> {
  const locale = activeLocale() ?? currentLocale();
  const declarations = installedPluginDeclarations(homeDirectory);
  const projectParticipation = contextProject ? await composition.withCatalog({ homeDirectory }, catalog => {
    const shown = new Set(catalog.projectPluginMembershipWithRevision(contextProject.project_id).plugins);
    const disabled = new Set(catalog.disabledPartitionPlugins(contextProject.project_id));
    const removed = new Set(catalog.projectPluginRemovals(contextProject.project_id));
    return { shown, disabled, removed };
  }).catch(() => null) : null;
  for (const entry of declarations) {
    if (!entry.manifest || entry.record?.state === "uninstalled" || hostSurfaceByManifestId(entry.plugin_id)) continue;
    const { manifest } = entry;
    const isHomeScoped = manifest.runtime?.scope === "home";
    if (!isHomeScoped && !contextProject && !manifest.ui.views?.some(view => view.settings_overview)) continue;
    const localePacks = declarationText(entry, homeDirectory);
    const resolve = manifestWordResolver(localePacks, locale);
    const scope: "home" | "project" = isHomeScoped ? "home" : "project";
    const settingsViews = manifestSettingsViews(manifest, { resolveText: resolve });
    let matched: { section_id: string; label: string; navItem: DynamicPluginSettingsNavItem } | null = null;
    if (settingsViews.length > 0) {
      const view = settingsViews.find(item => item.section_id === slug)
        ?? (manifest.plugin_uuid === slug ? settingsViews[0] : undefined);
      if (view) {
        matched = {
          section_id: view.section_id,
          label: view.label,
          navItem: {
            kind: "view",
            section_id: view.section_id,
            plugin_id: manifest.plugin_uuid,
            label: view.label,
            icon: view.icon,
            ...(view.order !== undefined ? { order: view.order } : {}),
            address: view.address,
          },
        };
      }
    } else if (manifest.settings_entries?.entries.length) {
      const sectionId = entry.record ? `${manifest.plugin_uuid}~${scope}~${entry.record.install_id}` : manifest.plugin_uuid;
      if (manifest.plugin_uuid === slug || sectionId === slug) {
        const name = manifest.name_text !== undefined
          ? resolveManifestText(pluginTextOwner(manifest), manifest.name, manifest.name_text, resolve)
          : manifest.name;
        const navLabel = name + " · " + readText(scope === "home" ? "workbench.settings-assistant.personal" : "workbench.settings-assistant.current-project");
        matched = {
          section_id: sectionId,
          label: name,
          navItem: { kind: "entries", section_id: sectionId, plugin_id: manifest.plugin_uuid, label: navLabel },
        };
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
    const preview = overview && manifest.ui.views?.some(view => view.view_id === overview.view_id && view.settings_overview)
      ? { manifest, view: overview, words: localePacks } : undefined;
    if (!isHomeScoped && !contextProject && !preview) continue;
    if (!isHomeScoped && contextProject) {
      // S-94: a project-scoped external plugin never leaks into another project where it has neither partition membership/history nor local runtime status.
      // Note: `platform.runtime.list()` reads Home-wide package installations, so `projectRecord` alone does not prove membership in `contextProject`.
      if (runtimeStatus?.projectRecord?.state === "uninstalled") continue;
      const inThisProject = Boolean(
        runtimeStatus?.recoveryError
        || runtimeStatus?.supervisorState
        || projectParticipation?.shown.has(manifest.plugin_uuid)
        || projectParticipation?.disabled.has(manifest.plugin_uuid)
        || projectParticipation?.removed.has(manifest.plugin_uuid),
      );
      if (!inThisProject) continue;
    }
    return {
      plugin_id: manifest.plugin_uuid,
      section_id: matched.section_id,
      preview,
      label: matched.label,
      isHomeScoped,
      record: runtimeStatus?.projectRecord ?? entry.record ?? null,
      supervisorState: runtimeStatus?.supervisorState ?? null,
      recoveryError: runtimeStatus?.recoveryError ?? null,
      navItem: matched.navItem,
    };
  }
  return null;
}

/** One route for every plugin's settings page (built-in UI contributions AND dynamically discovered `settings_entries` plugins). */
export async function handlePluginSettingsPage(ctx: CatalogRequestContext): Promise<boolean> {
  const { request, response, url, serverOptions, webService, controlToken, localHost, composition, agentRuntimes } = ctx;
  const { PAGE_CSP, projectSettings } = composition;
  const { renderMolisWorkSettings } = composition.workbenchRenderer;
  if (request.method === "POST" && url.pathname === "/api/settings/plugin-entries/write" && serverOptions.homeDirectory) {
    if (pluginPageRequest(request)) { refuseLocalWebRequest(response); return true; }
    const control = webEffectControl(request, response, localHost, serverOptions.assertAccountCurrent);
    try {
      control.assertCurrent();
      const body = await readLocalWebBody(request);
      control.assertCurrent();
      const pluginId = typeof body.plugin_id === "string" ? body.plugin_id : "";
      const projectId = typeof body.project_id === "string" && body.project_id ? body.project_id : null;
      // The projects that cannot be read refuse the write as they are: never an empty list that reads as "settings changed" (RB-P1-06).
      const projects = await projectSettings.settingsProjects(serverOptions.homeDirectory);
      control.assertCurrent();
      const contextProject = projectId
        ? projects.find(p => p.project_id === projectId) ?? null
        : (body.scope === "home" ? projects.find(p => p.project_id === PERSONAL_SPACE_PROJECT_ID) ?? null : null);
      const dynamicPlugins = await discoverDynamicSettingsPlugins(localHost, contextProject, await projectShownJudge(composition, serverOptions.homeDirectory, contextProject), serverOptions.homeDirectory);
      control.assertCurrent();
      const target = dynamicPlugins.find((item): item is DiscoveredDynamicSettingsEntries => item.kind === "entries" && item.plugin_id === pluginId && item.scope === body.scope
        && item.record.install_id === body.plugin_install_id && item.record.installation_generation === body.installation_generation && item.record.manifest_digest === body.manifest_digest);
      if (!target || projectId && !contextProject) throw new ActionError("actions.provider_changed", "Plugin settings changed", { text_key: "workbench.web.error.plugin-settings-changed" });
      const projectRef = contextProject
        ? molisWorkHostProjectReference({ databasePath: contextProject.database_path, projectId: contextProject.project_id })
        : undefined;
      const writeInput = {
        key: body.key, layer: body.layer, change: body.change, expected_revision: body.expected_revision, request_id: body.request_id,
        ...(body.recovery !== undefined ? { recovery: body.recovery } : {}),
      };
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
  const rawSlug = url.pathname.match(/^\/settings\/([^/]+)$/)?.[1];
  let pluginSettingsSlug: string | undefined;
  try { pluginSettingsSlug = rawSlug ? decodeURIComponent(rawSlug) : undefined; } catch { return false; }
  if (!(request.method === "GET" && pluginSettingsSlug && serverOptions.homeDirectory)) return false;
  const platformPage = hostSurfaceByManifestId(pluginSettingsSlug);
  const platformSettings = platformPage && manifestSettingsViews(platformPage.manifest).find(view => view.section_id === pluginSettingsSlug);
  const projects = await projectSettings.settingsProjects(serverOptions.homeDirectory).catch((error: unknown) => {
    if (refusedOwner(serverOptions.homeDirectory, error)?.block.kind === "projects") return [];
    throw error;
  });
  const contextProjectId = url.searchParams.get("project");
  const contextProject = contextProjectId
    ? projects.find((project) => project.project_id === contextProjectId) ?? null
    : null;
  // The view keeps every partition (a page opened from the personal space resolves and labels it); the installation counts the
  // person's projects only (S-personal-partition-reserved).
  const personProjects = projects.filter((project) => project.project_id !== PERSONAL_SPACE_PROJECT_ID);
  let discoveryProject = contextProject;
  let dynamicPlugins = discoveryProject
    ? await discoverDynamicSettingsPlugins(localHost, discoveryProject, await projectShownJudge(composition, serverOptions.homeDirectory, discoveryProject), serverOptions.homeDirectory)
    : await discoverHomeSettingsPlugins(localHost, composition, serverOptions.homeDirectory, projects);
  const matches = (item: DynamicPluginSettingsNavItem) => item.section_id === pluginSettingsSlug || item.plugin_id === pluginSettingsSlug;
  // A declared overview opens without starting a partition or asking it for a grant.
  const overview = !contextProject && !platformSettings && !dynamicPlugins.some(matches)
    ? await findInactiveSettingsPlugin(serverOptions.homeDirectory, localHost, composition, null, pluginSettingsSlug)
    : null;
  if (!contextProject && dynamicPlugins.some(matches)) {
    discoveryProject = projects.find(project => project.project_id === PERSONAL_SPACE_PROJECT_ID) ?? null;
  } else if (!platformSettings && !discoveryProject && !overview?.preview) {
    const personalProject = projects.find(project => project.project_id === PERSONAL_SPACE_PROJECT_ID) ?? null;
    if (personalProject) {
      const personalDynamic = await discoverDynamicSettingsPlugins(localHost, personalProject, await projectShownJudge(composition, serverOptions.homeDirectory, personalProject), serverOptions.homeDirectory);
      if (personalDynamic.some(matches)) {
        discoveryProject = personalProject;
        dynamicPlugins = personalDynamic;
      }
    }
  }
  const matching = dynamicPlugins.filter(matches);
  if (!platformSettings && matching.length > 1) {
    sendLocalWebRefusal(response, new ActionError("actions.conflict", "Multiple plugin settings installations matched; choose one from the settings menu.", { text_key: "common.error.same-name-choice" }));
    return true;
  }
  const dynamicTarget = platformSettings ? undefined : matching[0];
  const effectiveContextProject = discoveryProject ?? contextProject;
  const inactive = platformSettings || dynamicTarget ? null : effectiveContextProject
    ? await findInactiveSettingsPlugin(serverOptions.homeDirectory, localHost, composition, effectiveContextProject, pluginSettingsSlug)
    : overview;
  if (!platformSettings && !dynamicTarget && !inactive) return false;
  const membership = await pluginMembership(composition, serverOptions.homeDirectory, effectiveContextProject?.project_id ?? null);
  const dynamicNavItems = dynamicPlugins.map(toDynamicSettingsNavItem);
  if (inactive && !dynamicNavItems.some(item => item.section_id === inactive.navItem.section_id)) {
    dynamicNavItems.push(inactive.navItem);
  }
  let settings_frame: MolisWorkSettingsView["settings_frame"];
  let settings_notice: MolisWorkSettingsView["settings_notice"];
  let sectionId: string;
  if (platformSettings && platformPage) {
    const dataAction = platformSettings.settings_data_action;
    const model: Omit<SettingsPageModel, "primitives"> = {
      context: { projects: projects.map(project => ({ project_id: project.project_id, name: project.display_name })),
        project: contextProject ? { project_id: contextProject.project_id, name: contextProject.display_name, href: `/projects/${encodeURIComponent(contextProject.project_id)}/` } : null,
        runtimes: platformSettings.settings_runtimes ? await agentRuntimes() : [] },
      data: dataAction ? await bindLocalWebActions(localHost, undefined, LOCAL_OWNER_PERMISSIONS).invoke(dataAction, {}) : undefined,
    };
    const pluginKey = platformSettings.plugin_id;
    settings_frame = { surface: {
      id: pluginKey, title: platformSettings.label, hidden: false, pluginId: pluginKey,
      mount: { contribution_id: platformSettings.contribution_id, surface: platformSettings.view_id, target_slot_id: "workbench.settings" },
      settings: { routePrefix: "", styleFeatures: platformPage.manifest.ui.style_features },
    }, platform: model };
    sectionId = platformSettings.section_id;
  } else if (inactive) {
    const { plugin_id: pluginId, label, isHomeScoped, record, supervisorState, recoveryError } = inactive;
    const isFailed = record?.state === "crashed" || record?.state === "quarantined"
      || supervisorState?.status === "failed" || supervisorState?.status === "blocked" || Boolean(recoveryError);
    const disabledInProject = !isFailed && !isHomeScoped && Boolean(effectiveContextProject && membership.plugins && !membership.plugins.includes(pluginId));
    if (!isFailed && inactive.preview && (disabledInProject || !effectiveContextProject)) {
      const { manifest, view, words } = inactive.preview;
      const settings = pluginSettingsContext(manifest, view, words, disabledInProject ? [] : projects, null,
        view.settings_runtimes ? await agentRuntimes() : []);
      settings_frame = { surface: {
        id: view.section_id, title: label, hidden: false, pluginId,
        mount: { contribution_id: view.contribution_id, surface: view.view_id, target_slot_id: "workbench.settings" },
        settings: { routePrefix: "", static: true, styleFeatures: manifest.ui.style_features },
      }, source: { initial: { settings } } };
    }
    if (disabledInProject && effectiveContextProject) {
      settings_notice = { plugin_id: pluginId, label, state: "enable", project_id: effectiveContextProject.project_id, revision: membership.revision ?? "" };
    } else if (!settings_frame) {
      const state = isFailed
        ? (supervisorState?.status === "blocked" || record?.state === "quarantined" ? "blocked" : "failed")
        : "disabled";
      settings_notice = { plugin_id: pluginId, label, state, code: supervisorState?.code ?? recoveryError ?? record?.last_error_code };
    }
    sectionId = inactive.section_id;
  } else if (dynamicTarget!.kind === "view") {
    const target = dynamicTarget!;
    const projectRef = effectiveContextProject
      ? molisWorkHostProjectReference({ databasePath: effectiveContextProject.database_path, projectId: effectiveContextProject.project_id })
      : undefined;
    const panel = runtimePanelView(target.platform, { manifest: target.manifest }, "settings", target.view.view_id);
    if (!panel || panel.owner.install_id !== target.record.install_id || panel.owner.packaged && !target.hasClient())
      throw new ActionError("actions.provider_changed", "Settings page unavailable", { text_key: "workbench.web.error.plugin-settings-changed" });
    const { owner, mount } = panel;
    owner.assertCurrent();
    const settings = pluginSettingsContext(target.manifest, target.view, target.localePacks, projects, effectiveContextProject,
      target.view.settings_runtimes ? await agentRuntimes() : []);
    const data = target.dataAction
      ? await bindLocalWebActions(localHost, projectRef, LOCAL_OWNER_PERMISSIONS, { assertCurrent: owner.assertCurrent }).invoke(target.dataAction, {})
      : target.view.settings_mcp_connections && effectiveContextProject ? settingsMcpConnections(serverOptions.homeDirectory) : undefined;
    owner.assertCurrent();
    const prefix = effectiveContextProject ? "/projects/" + encodeURIComponent(effectiveContextProject.project_id) : "";
    const installed = owner.packaged ? { owner: target.plugin_id,
      page: installedStagePath(prefix, target.plugin_id, owner.installation) + "&settings=" + encodeURIComponent(target.view.view_id) } : undefined;
    settings_frame = { surface: {
      id: target.section_id, title: target.label, hidden: false, pluginId: target.plugin_id,
      mount, producer: owner.producer, installed, help: target.manifest.ui.help,
      settings: { routePrefix: prefix, styleFeatures: target.manifest.ui.style_features },
    }, source: { initial: { settings, data: data as UiPageData["data"] } } };
    sectionId = target.section_id;
  } else {
    const target = dynamicTarget!;
    const projectRef = effectiveContextProject
      ? molisWorkHostProjectReference({ databasePath: effectiveContextProject.database_path, projectId: effectiveContextProject.project_id })
      : undefined;
    const values = await bindLocalWebActions(localHost, projectRef, LOCAL_OWNER_PERMISSIONS, { assertCurrent: target.assertCurrent }).invoke(target.readAction, { keys: target.declaration.entries.map(entry => entry.key) }) as SettingsValues;
    target.assertCurrent();
    settings_frame = { surface: {
      id: target.section_id, title: target.label, hidden: false, pluginId: target.plugin_id,
      mount: { contribution_id: target.section_id, surface: "entries", target_slot_id: "workbench.settings" },
      settings: { routePrefix: "", static: true },
    }, source: { editor: settingsEditor(target, values, effectiveContextProject?.project_id ?? null) } };
    sectionId = target.section_id;
  }
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": PAGE_CSP,
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
  });
  response.end(renderMolisWorkSettings({
    section: sectionId,
    settings_frame, settings_notice,
    ...(dynamicNavItems.length ? { dynamic_plugin_settings: dynamicNavItems } : {}),
    context_project: effectiveContextProject,
    enabled_plugins: membership.plugins,
    shown_plugins: membership.shown,
    runtimes: [],
    projects,
    web_service: await webService.detect(),
    diagnostics: composition.installationDiagnostics(personProjects.length),
  }, controlToken));
  return true;
}
