import { managedSpaceOf, modelSettingActions, modelSettingOwner, localManagedSettingsView, readManagedPreferences, managedSettingsView, withModelChecks, modelTemplatePageData, modelAddressFromTemplate, modelKeyHint, modelTemplateIdForAddress, typeSafeSetup, judgmentModelOptions, judgmentModelStatus, imageModelStatus, savedDefaultModel, selectConfiguredTextModel } from "@molis-ai/molis-work-service-models";
import type { IncomingMessage, ServerResponse } from "node:http";
import { checksAddress, manifestSettingsViews, platformSettingsAt, type CapabilitySection, type DynamicPluginSettingsNavItem, type MolisWorkSettingsView, type PlatformSettingsPage, type WebSettingsProject } from "@molis-ai/molis-work-app-workbench";
import type { SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import { DEFAULT_MODEL_SETTING, IMAGE_MODEL_SETTING, TEXT_MODEL_API_FORMATS } from "@molis-ai/molis-work-contracts/services/models";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { WebSearchSettingsView } from "@molis-ai/molis-work-contracts/services/web-search";
import { inLanguagePreview } from "@molis-ai/molis-work-host-base";
import { openedAgentDefinitions } from "./agent-definitions/agent-definitions.js";
import { agentDisplayModel } from "./agent-definitions/display-words.js";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { hostSurfaceByManifestId } from "./host-surfaces.js";
import { homeIntegrationRegistry } from "./integration-registry.js";
import {
  connectorAuthorizationStatus, connectorDirectory, connectorManagementActions, connectorMcpProviderId, listConnectorConnectionViews,
  modelKeyPage, readConnectorAuthorizationPresentation, withConnectorConnections,
} from "@molis-ai/molis-work-service-connectors";
import { bindLocalWebActions, LOCAL_OWNER_PERMISSIONS } from "./local-web-actions.js";
import { installedPagesPort, notificationSettings, pageChoices } from "./notifications/http.js";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import { pluginSlotRows } from "./plugin-connection-slots-http.js";
import { mergePluginDirectories, pagePluginDirectory } from "./plugin-directory.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import { readCatalogAccess } from "./team-spaces.js";
import { withFunctionsService } from "./judgment-rules-host.js";
import type { CatalogRequestContext } from "./web-catalog.js";
import { responseAbortSignal } from "./web-entry-actions.js";
import { readLocalWebBody, sendLocalWebJson as sendJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import { currentLocale } from "./web-locale.js";
import { callDiagnosticsView, capabilitiesView, mcpAccessPageModel } from "./web-mcp-action-settings.js";
import {
  buildPluginSettingsContent, discoverDynamicSettingsPlugins, discoverHomeSettingsPlugins, findInactiveSettingsPlugin,
  handlePluginEntriesWrite, pluginMembership, projectDirectory, projectShownJudge, settingsMcpConnections, toDynamicSettingsNavItem,
} from "./web-plugin-settings.js";
import { refusedOwner } from "./web-project-settings.js";
import { webSearchActions } from "./web-search-actions.js";

/** Settings asks the same management action as the Assistant, under the local person's own authority. */
export async function connectorSettingsView(host: HostPersonEntry, home: string | undefined, url: URL, project?: LocalHostProjectReference): Promise<Pick<MolisWorkSettingsView, "connectors" | "connector_connections" | "connector_setup" | "plugin_slots">> {
  const request = home && url.searchParams.has("setup") ? connectorAuthorizationStatus(home, url.searchParams.get("setup")!) : null;
  const { connections } = home ? await bindLocalWebActions(host, undefined, LOCAL_OWNER_PERMISSIONS).invoke(connectorManagementActions.list, {}) : { connections: [] };
  const accounts = connections.map(row => row.source === "project_mcp" ? {
    connection_id: row.connection_id, service_id: row.service_id, display_name: row.display_name, account_label: null,
    auth_method: "mcp", source: "external", enabled: row.enabled, state: row.state === "connected" ? "connected" : "disconnected",
    project_id: row.project_id, revision: row.revision, status: row.status,
  } as const : row);
  const registry = home ? await homeIntegrationRegistry(home) : undefined;
  const connectors = (registry ? connectorDirectory(registry) : []).map(card => ({ ...card, mark_uri: registry?.connectionService(card.connector_id)?.markUri }));
  return {
    connectors,
    ...(home ? { plugin_slots: await pluginSlotRows(host, project, home) } : {}),
    connector_connections: accounts,
    ...(url.searchParams.has("setup") ? {
      connector_setup: request ? {
        ...request,
        ...(["prepared", "pending", "failed"].includes(request.status) ? { presentation: readConnectorAuthorizationPresentation(home!, request.id) } : {}),
      } : null,
    } : {}),
  };
}

const WEB_SEARCH_DEFAULT_PATH = "/api/settings/web-search/default";

export async function webSearchSettingsView(host: HostPersonEntry): Promise<WebSearchSettingsView | undefined> {
  return await bindLocalWebActions(host, undefined, LOCAL_OWNER_PERMISSIONS).invoke(webSearchActions.sources, {}) as WebSearchSettingsView;
}

export async function handleWebSearchSettingsHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: HostPersonEntry, accountCurrent?: () => void): Promise<boolean> {
  if (url.pathname !== WEB_SEARCH_DEFAULT_PATH) return false;
  if (request.method !== "POST") { writeLocalJson(response, 405, { error: "Method not allowed" }); return true; }
  if ([...url.searchParams.keys()].length) { sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Unexpected web search parameters", { text_key: "common.error.invalid" })); return true; }
  try {
    const { assertCurrent } = authorizationSettingsControl(request, response, host, accountCurrent);
    assertCurrent();
    const body = await readLocalWebBody(request, 1_024);
    if (Object.keys(body).join() !== "source_id") { sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid web search source request", { text_key: "common.error.invalid" })); return true; }
    const actions = bindLocalWebActions(host, undefined, LOCAL_OWNER_PERMISSIONS, { assertCurrent, signal: responseAbortSignal(response) });
    sendJson(response, 200, await actions.invoke(webSearchActions.set_default, body));
  } catch (error) { sendLocalWebRefusal(response, error); }
  return true;
}

interface SettingsPageRequest {
  readonly ctx: CatalogRequestContext;
  readonly projects: readonly WebSettingsProject[];
  readonly contextProject: WebSettingsProject | null;
}
type SettingsPageData = (page: SettingsPageRequest) => Partial<MolisWorkSettingsView> | Promise<Partial<MolisWorkSettingsView>>;

const charactersSettings: SettingsPageData = ({ ctx: { serverOptions: { homeDirectory: home } } }) => ({
  characters: {
    route_prefix: `/projects/${PERSONAL_SPACE_PROJECT_ID}`, scope: "personal",
    ...(home && inLanguagePreview() ? { agent_display_model: agentDisplayModel(openedAgentDefinitions(home)?.registrations() ?? [], currentLocale() ?? undefined, "role") } : {}),
  },
});

/** What the Host reads for each platform settings page, beside what every settings page has. */
export const PLATFORM_SETTINGS_DATA: Readonly<Partial<Record<PlatformSettingsPage, SettingsPageData>>> = {
  subscription: () => ({}),
  usage: ({ ctx: { serverOptions: { homeDirectory: home } } }) => {
    const registrations = home ? openedAgentDefinitions(home)?.registrations() ?? [] : [];
    const words = Object.values(agentDisplayModel(registrations, currentLocale() ?? undefined));
    return {
      usage_names: {
        plugin: pagePluginDirectory(home).map(item => [item.plugin_id, item.name] as const),
        mcp: home ? settingsMcpConnections(home).mcp_connections.map(item => [connectorMcpProviderId(item.connection_id), item.display_name] as const) : [],
        role: words.flatMap(owner => Object.entries(owner.roles).map(([key, row]) => [key, row.name] as const)),
        prompt: words.flatMap(owner => Object.entries(owner.prompts).map(([key, row]) => [key, row.title] as const)),
        skill: registrations.flatMap(owner => (owner.methods ?? []).map(method => [owner.owner_id + "/" + method.skill_id, method.name] as const)),
      },
    };
  },
  evaluation: async ({ ctx: { localHost, url, composition, serverOptions: { homeDirectory } } }) => {
    localHost.mountEvaluation();
    const draft = url.searchParams.get("draft");
    if (homeDirectory && managedSpaceOf(homeDirectory).spaceKind === "team") return { evaluation_models: [] };
    const models = await composition.withCatalog({ homeDirectory }, catalog => {
      const first = homeDirectory ? selectConfiguredTextModel(homeDirectory, catalog.models) : undefined;
      return catalog.models.list()
        .filter(provider => provider.enabled && TEXT_MODEL_API_FORMATS.includes(provider.api_format) && (provider.auth_mode === "none" || Boolean(provider.credential_ref)))
        .flatMap(provider => provider.models.filter(model => model.enabled).map(model => ({
          provider_id: provider.provider_id, provider_name: provider.display_name, model_id: model.model_id,
          ...(provider.provider_id === first?.provider.provider_id && model.model_id === first.model.model_id ? { default: true } : {}),
        })));
    });
    return { evaluation_models: models, ...(draft ? { evaluation_draft: draft } : {}) };
  },
  notifications: async ({ ctx: { composition, serverOptions: { homeDirectory: home } } }) => home
    ? { notifications: notificationSettings(home, pageChoices(await installedPagesPort(composition.withCatalog, home)(), home)) } : {},
  authorizations: ({ ctx: { url } }) => url.searchParams.get("view") === "project-rules" ? { show_project_approval_rules: true } : {},
  characters: charactersSettings,
  projects: async ({ ctx: { serverOptions: { homeDirectory } } }) => {
    const access = homeDirectory ? await readCatalogAccess(homeDirectory) : undefined;
    return { can_create_project: access?.allows("createProject") ?? false,
      ...(access?.status && { team_projects: { pluginCount: access.status.projectTemplate.plugins.length, teamId: access.status.teamId, role: access.status.role, grants: access.status.projectAccess, readOnly: access.status.readOnly } }) };
  },
  connectors: async ({ ctx: { localHost, serverOptions: { homeDirectory, localWorkbench }, url }, contextProject }) => ({
    local_connections: localWorkbench === true,
    plugin_directory: mergePluginDirectories(await projectDirectory(localHost, contextProject, homeDirectory), pagePluginDirectory(homeDirectory)),
    ...await connectorSettingsView(localHost, homeDirectory, url, contextProject
      ? molisWorkHostProjectReference({ databasePath: contextProject.database_path, projectId: contextProject.project_id }) : undefined),
    ...homeDirectory ? { web_search: await webSearchSettingsView(localHost) } : {},
  }),
  diagnostics: async ({ ctx: { localHost, url, composition, webService, serverOptions: { homeDirectory } } }) => ({
    ...callDiagnosticsView(localHost.callLog, url, { host: localHost, ...(homeDirectory ? { homeDirectory } : {}) }),
    periodic_tasks: composition.periodicTasks.list(),
    web_service: await webService.detect(),
  }),
  models: async ({ ctx: { serverOptions: { homeDirectory }, localHost, url, composition } }) => {
    if (homeDirectory && managedSpaceOf(homeDirectory).spaceKind === "team") {
      const managed = await managedSettingsView(homeDirectory, { mode: "nonblocking" });
      return { model_settings: { managed, providers: [], health: [], connections: [], templates: [], selected_provider_id: null } };
    }
    const read = await composition.withCatalog({ homeDirectory }, catalog => {
      const connections = homeDirectory ? listConnectorConnectionViews(homeDirectory, "model-api") : [];
      const providers = catalog.models.list(), templates = modelTemplatePageData(url.searchParams);
      const selected = url.searchParams.get("provider");
      const shown = templates.draft_provider ?? providers.find(provider => provider.provider_id === selected);
      const { refs, revisions, pluginKeys } = connections.length ? withConnectorConnections(homeDirectory!, store => {
        const refs = new Map<string | null, string>(), revisions = new Map<string, string>(), pluginKeys: string[] = [];
        for (const connection of connections) {
          const row = store.require(connection.connection_id);
          if (row.credential_ref) refs.set(row.credential_ref, connection.connection_id);
          if (store.pluginBindings(connection.connection_id).length) pluginKeys.push(connection.connection_id);
          revisions.set(connection.connection_id, row.updated_at);
        }
        return { refs, revisions, pluginKeys };
      }, "required") : { refs: new Map<string | null, string>(), revisions: new Map<string, string>(), pluginKeys: [] };
      return { showingProvider: Boolean(shown), preferences: homeDirectory ? readManagedPreferences(homeDirectory, catalog.models) : undefined, model_settings: {
        providers, health: withModelChecks(homeDirectory, providers, catalog.models.health()), connections,
        provider_template_ids: Object.fromEntries(providers.map(p => [p.provider_id, modelTemplateIdForAddress(p.base_url)])),
        selected_connection_ids: Object.fromEntries(providers.map(provider => [provider.provider_id, refs.get(provider.credential_ref) ?? ""])),
        connection_updated_at: Object.fromEntries(revisions), plugin_key_ids: pluginKeys,
        selected_provider_id: selected,
        ...(shown ? {
          key_hint: modelKeyHint(shown.base_url, templates.draft_template_id),
          key_page: modelKeyPage(modelTemplateIdForAddress(shown.base_url)),
          address_from_template: modelAddressFromTemplate(shown.base_url, templates.draft_template_id),
        } : {}),
        ...templates,
      }};
    });
    const managed = !homeDirectory ? undefined : read.showingProvider
      ? localManagedSettingsView(homeDirectory, { preferences: read.preferences })
      : await managedSettingsView(homeDirectory, { preferences: read.preferences, mode: "nonblocking" });
    // Capture the lower bound before reading the two effective models. A
    // receipt older than the list must never replace it, even for equal labels.
    const revisions = homeDirectory && !read.showingProvider
      ? (await bindLocalWebActions(localHost, undefined, []).invoke<unknown, SettingsValues>(
          { ...modelSettingActions.read, provider_id: modelSettingOwner.provider_id }, { keys: [DEFAULT_MODEL_SETTING, IMAGE_MODEL_SETTING] },
        )).values : [];
    return { model_settings: { ...read.model_settings, ...(managed ? { managed } : {}), ...(homeDirectory ? {
      choice_revisions: {
        default: revisions.find(row => row.key === DEFAULT_MODEL_SETTING)?.revision,
        image: revisions.find(row => row.key === IMAGE_MODEL_SETTING)?.revision,
      },
      default_model: savedDefaultModel(homeDirectory),
      image_model: imageModelStatus(homeDirectory),
      judgment: { status: judgmentModelStatus(homeDirectory), options: judgmentModelOptions(homeDirectory), typesafe: typeSafeSetup(homeDirectory),
        namesakes: withFunctionsService(homeDirectory, service => service.namesakes()) },
    } : {}) } };
  },
  prompts: ({ ctx: { serverOptions: { homeDirectory } } }) => homeDirectory && inLanguagePreview()
    ? { agent_display_model: agentDisplayModel(openedAgentDefinitions(homeDirectory)?.registrations() ?? [], currentLocale() ?? undefined) } : {},
  runtimes: async ({ ctx: { serverOptions: { homeDirectory }, localHost, url, runtimeIntegrations, composition }, projects }) => ({
    runtimes: await runtimeIntegrations.detectAll(),
    ...homeDirectory ? { mcp_access: await mcpAccessPageModel({ home: homeDirectory, host: localHost, url, clients: runtimeIntegrations.clientDescriptors(), projects: [...projects], withCatalog: composition.withCatalog }) } : {},
  }),
};

// Only these page bodies need neither the project list nor the project they were opened from.
const PROJECT_INDEPENDENT_EMBEDS: ReadonlySet<PlatformSettingsPage> = new Set([
  "models", "subscription", "appearance", "sync", "notifications", "prompts", "kit",
]);

/** The settings and capability pages: one GET route, the page the address names, with the facts of the project it was opened from. */
export async function handleSettingsPage(ctx: CatalogRequestContext): Promise<boolean> {
  const { request, response, url, serverOptions, controlToken, localHost, composition } = ctx;
  const { PAGE_CSP, projectSettings } = composition;
  const { renderMolisWorkSettings } = composition.workbenchRenderer;
  const opened = request.method === "GET" ? platformSettingsAt(url.pathname) : null;
  if (!opened) return false;
  const { page: section } = opened;
  const embedded = url.searchParams.get("embed") === "1";
  const capabilitySection: CapabilitySection | undefined = section === "library" || section === "history" ? section : undefined;
  const skipProjects = embedded && PROJECT_INDEPENDENT_EMBEDS.has(section);
  const projects = skipProjects ? [] : await projectSettings.settingsProjects(serverOptions.homeDirectory).catch((error: unknown) => {
    if (refusedOwner(serverOptions.homeDirectory, error)?.block.kind === "projects") return [];
    throw error;
  });
  const contextProjectId = url.searchParams.get("project");
  const contextProject = contextProjectId ? projects.find(project => project.project_id === contextProjectId) ?? null : null;
  const personProjects = projects.filter(project => project.project_id !== PERSONAL_SPACE_PROJECT_ID);
  if (capabilitySection && contextProjectId && !contextProject) {
    sendLocalWebRefusal(response, new ActionError("actions.missing", "Selected catalog project missing", { text_key: "workbench.web.error.catalog-project" }));
    return true;
  }
  const capabilities = capabilitySection && serverOptions.homeDirectory ? await capabilitiesView({
    section: capabilitySection, url, homeDirectory: serverOptions.homeDirectory, host: localHost, withCatalog: composition.withCatalog,
  }) : undefined;
  const page = await PLATFORM_SETTINGS_DATA[section]?.({ ctx, projects, contextProject }) ?? {};
  const membership = embedded ? { plugins: [], shown: [] }
    : await pluginMembership(composition, serverOptions.homeDirectory, contextProject?.project_id ?? null);
  const dynamicPlugins = embedded ? [] : contextProject
    ? await discoverDynamicSettingsPlugins(localHost, contextProject, await projectShownJudge(composition, serverOptions.homeDirectory, contextProject), serverOptions.homeDirectory)
    : await discoverHomeSettingsPlugins(localHost, composition, serverOptions.homeDirectory, projects);
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": PAGE_CSP, "x-content-type-options": "nosniff", "referrer-policy": "same-origin" });
  response.end(renderMolisWorkSettings({
    section, capabilities,
    panel_only: embedded && (section === "models" || section === "subscription"),
    ...(dynamicPlugins.length ? { dynamic_plugin_settings: dynamicPlugins.map(toDynamicSettingsNavItem) } : {}),
    context_project: contextProject, enabled_plugins: membership.plugins, shown_plugins: membership.shown, runtimes: [],
    projects, diagnostics: composition.installationDiagnostics(personProjects.length), ...page,
  }, controlToken));
  return true;
}

/** One route for every plugin's settings page (built-in UI contributions AND dynamically discovered `settings_entries` plugins). */
export async function handlePluginSettingsPage(ctx: CatalogRequestContext): Promise<boolean> {
  const { request, response, url, serverOptions, controlToken, localHost, composition } = ctx;
  const { PAGE_CSP, projectSettings } = composition;
  const { renderMolisWorkSettings } = composition.workbenchRenderer;
  if (request.method === "POST" && url.pathname === "/api/settings/plugin-entries/write" && serverOptions.homeDirectory) {
    return handlePluginEntriesWrite(ctx);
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
  const contextProject = contextProjectId ? projects.find(project => project.project_id === contextProjectId) ?? null : null;
  const personProjects = projects.filter(project => project.project_id !== PERSONAL_SPACE_PROJECT_ID);
  let discoveryProject = contextProject;
  let dynamicPlugins = discoveryProject
    ? await discoverDynamicSettingsPlugins(localHost, discoveryProject, await projectShownJudge(composition, serverOptions.homeDirectory, discoveryProject), serverOptions.homeDirectory)
    : await discoverHomeSettingsPlugins(localHost, composition, serverOptions.homeDirectory, projects);
  const matches = (item: DynamicPluginSettingsNavItem) => item.section_id === pluginSettingsSlug || item.plugin_id === pluginSettingsSlug;
  const overview = !contextProject && !platformSettings && !dynamicPlugins.some(matches)
    ? await findInactiveSettingsPlugin(serverOptions.homeDirectory, localHost, composition, null, pluginSettingsSlug) : null;
  if (!contextProject && dynamicPlugins.some(matches)) {
    discoveryProject = projects.find(project => project.project_id === PERSONAL_SPACE_PROJECT_ID) ?? null;
  } else if (!platformSettings && !discoveryProject && !overview?.preview) {
    const personalProject = projects.find(project => project.project_id === PERSONAL_SPACE_PROJECT_ID) ?? null;
    if (personalProject) {
      const personalDynamic = await discoverDynamicSettingsPlugins(localHost, personalProject, await projectShownJudge(composition, serverOptions.homeDirectory, personalProject), serverOptions.homeDirectory);
      if (personalDynamic.some(matches)) { discoveryProject = personalProject; dynamicPlugins = personalDynamic; }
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
    ? await findInactiveSettingsPlugin(serverOptions.homeDirectory, localHost, composition, effectiveContextProject, pluginSettingsSlug) : overview;
  if (!platformSettings && !dynamicTarget && !inactive) return false;
  const membership = await pluginMembership(composition, serverOptions.homeDirectory, effectiveContextProject?.project_id ?? null);
  const dynamicNavItems = dynamicPlugins.map(toDynamicSettingsNavItem);
  if (inactive && !dynamicNavItems.some(item => item.section_id === inactive.navItem.section_id)) dynamicNavItems.push(inactive.navItem);
  const { sectionId, settings_frame, settings_notice, settings_checks } = await buildPluginSettingsContent({
    ctx, projects, contextProject, effectiveContextProject, membership, platformPage, platformSettings, inactive, dynamicTarget,
    checksAt: checksAddress(url.searchParams),
  });
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": PAGE_CSP, "x-content-type-options": "nosniff", "referrer-policy": "same-origin" });
  response.end(renderMolisWorkSettings({
    section: sectionId, settings_frame, settings_notice, ...(settings_checks ? { settings_checks } : {}),
    ...(dynamicNavItems.length ? { dynamic_plugin_settings: dynamicNavItems } : {}),
    context_project: effectiveContextProject, enabled_plugins: membership.plugins, shown_plugins: membership.shown, runtimes: [],
    projects, diagnostics: composition.installationDiagnostics(personProjects.length),
  }, controlToken));
  return true;
}
