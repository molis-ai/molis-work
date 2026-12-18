import { resolveActionProviderId, type PluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { hasStoredPackage } from "./installed-release.js";
import { assertStageInstallation, installedStageIdentity, installedStagePath } from "./installed-stage-identity.js";
import { ActionError, isPlatformTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { TEXT_MODEL_API_FORMATS } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { projectPluginJudge } from "./project-action-availability.js";
import { readCatalogAccess } from "./team-catalog-access.js";
import { refusedOwner } from "./web-owner-unavailable.js";
import type { CapabilitySection, DynamicPluginSettingsNavItem, ManifestSettingsViewDescriptor, MolisWorkSettingsView, PlatformSettingsPage, WebSettingsProject } from "@molis-ai/molis-work-app-workbench";
import { findPluginSettingsNavItem, manifestSettingsViews, platformSettingsAt, pluginSettingsDataAction, renderCharacters, renderInstalledPluginBody, renderPluginFrameSurface, renderPluginSettingsContribution } from "@molis-ai/molis-work-app-workbench";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { PluginPlatform } from "./plugin-platform.js";
import { builtinPluginByManifestId } from "./plugin-registry.js";
import { hostSurfaceByManifestId } from "./host-surfaces.js";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SettingsDeclaration, SettingSource, SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import type { SettingsPageContext, SettingsPageModel, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import { bindLocalWebActions } from "./local-web-actions.js";
import { capabilitiesView } from "./web-capabilities.js";
import { currentInstalledPluginHost } from "./installed-plugin-host.js";
import { installedPluginDeclarations } from "./effective-plugin-manifests.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { runningInstallationMatches } from "./installed-stage-identity.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { molisWorkHostProjectReference, type MolisWorkLocalHost } from "./project-host.js";
import { runningProjectPluginPlatforms } from "./project-plugins.js";
import type { LocalProjectDatabase } from "./project-database.js";
import { readLocalWebBody, refuseLocalWebRequest, sendLocalWebJson as sendJson, sendLocalWebRefusal } from "./web-http.js";
import { escapeHtml, pluginTextOwner, renderSettingRow, renderSettingsSection, resolveManifestText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { openedAgentDefinitions } from "./agent-definitions/agent-definitions.js";
import { agentDisplayModel } from "./agent-definitions/display-words.js";
import { withConnectorConnections } from "./connectors/store.js";
import { listConnectorConnectionViews } from "./connectors/access.js";
import { functionsConnectionStatus } from "./judgment-rules-host.js";
import { mcpAccessPageModel } from "./mcp-action-access.js";
import { withModelChecks } from "./model-provider-checks.js";
import { modelTemplatePageData } from "./model-provider-setup.js";
import { modelAddressFromTemplate, modelKeyHint } from "./model-provider-templates.js";
import { mergePluginDirectories, pagePluginDirectory, runningPluginDirectory } from "./plugin-directory.js";
import { selectedTypeSafeConnection } from "./typesafe-connection.js";
import { callDiagnosticsView } from "./web-call-diagnostics.js";
import { connectorSettingsView } from "./web-connector-settings.js";
import { webSearchSettingsView } from "./web-search-http.js";
import { readWorkbenchText } from "./ui-error-words.js";
import { manifestWordResolver, registeredInstallationText } from "./ui-text-provider.js";
import { activeLocale, currentLocale, inLanguagePreview, readText } from "./web-locale.js";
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
const charactersSettings: SettingsPageData = ({ ctx: { serverOptions: { homeDirectory: home } } }) => ({ plugin_settings_html: renderCharacters({ route_prefix: `/projects/${PERSONAL_SPACE_PROJECT_ID}`, scope: "personal", primitives: { escape: escapeHtml },
    ...(home && inLanguagePreview() ? { agent_display_model: agentDisplayModel(openedAgentDefinitions(home)?.registrations() ?? [], currentLocale() ?? undefined, "role") } : {}) }) });

/** Every platform an open project's plugins run on now, its packages' included; starts none. */
async function projectPlatforms(store: LocalProjectDatabase, projectId: string) {
  const installed = currentInstalledPluginHost(store, projectId)?.platform;
  return [...await runningProjectPluginPlatforms(store, projectId), ...installed ? [installed] : []];
}

/** The plugins the context project runs, when it is open here; a settings page starts none to list them. */
async function projectDirectory(host: MolisWorkLocalHost, project: WebSettingsProject | null, home?: string) {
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
    const shown = templates.draft_provider ?? providers.find((provider) => provider.provider_id === selected) ?? providers[0];
    // Which key each provider holds, read in one pass over the connections rather than one open per provider and connection.
    const refs = connections.length ? withConnectorConnections(homeDirectory!, (store) =>
      new Map(connections.map((connection) => [store.require(connection.connection_id).credential_ref, connection.connection_id])), "required") : new Map<string | null, string>();
    return {
      // Each provider's last real check, so the page says "checked at …" or "never checked" rather than guessing (PF-A04).
      providers, health: withModelChecks(homeDirectory, providers, catalog.models.health()), connections,
      selected_connection_ids: Object.fromEntries(providers.map((provider) => [provider.provider_id, refs.get(provider.credential_ref) ?? ""])),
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
  readonly installation: SurfaceInstallationRef;
  assertCurrent(): void;
  readonly dataAction?: ActionDefinition;
  readonly localePacks: PluginLocaleReader | null;
  readonly hasClient: boolean;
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
    entry.source === "installed"
    && entry.record?.state !== "uninstalled"
    && entry.manifest?.runtime?.scope === "home"
    && !hostSurfaceByManifestId(entry.plugin_id)
    && Boolean(entry.manifest.settings_entries?.entries.length || entry.manifest.ui?.views?.some(view => view.slot === "settings")),
  );
}

async function discoverHomeSettingsPlugins(
  localHost: MolisWorkLocalHost,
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
  );
  return personalDynamic.filter(item => item.scope === "home");
}

/**
 * Discover running plugins' settings pages from their runtime Manifests — both custom `ui.views[slot="settings"]`
 * views for non-built-in / externally installed packages (host-02) and general `settings_entries` declarations (PEQ-05, P1-1).
 */
async function discoverDynamicSettingsPlugins(
  localHost: MolisWorkLocalHost,
  contextProject: WebSettingsProject | null,
  shownInProject: (pluginId: string, scope: "home" | "project") => boolean = () => true,
): Promise<DiscoveredDynamicSettingsPlugin[]> {
  if (!contextProject) return [];
  const projectRef = molisWorkHostProjectReference({ databasePath: contextProject.database_path, projectId: contextProject.project_id });
  try {
    await bindLocalWebActions(localHost, projectRef, LOCAL_OWNER_PERMISSIONS).discover();
    return await localHost.withProject(projectRef, runtime =>
      runningSettingsPlugins(runtime.store, runtime.project_id, shownInProject, "all"));
  } catch { return []; /* Project plugin runtime unavailable */ }
}

/** The shell already has an open project. Show its declared settings entries and external settings views without starting a plugin or reading any settings. */
export async function projectSettingForms(store: LocalProjectDatabase, projectId: string, shown: readonly string[]) {
  const visible = new Set(shown);
  const installedHost = currentInstalledPluginHost(store, projectId);
  const entries = await runningSettingsPlugins(
    store,
    projectId,
    (id, scope) => scope === "home" ? !installedHost?.switchedOffHere(id) : visible.has(id),
    "all",
  );
  return entries.map(toDynamicSettingsNavItem);
}

async function runningSettingsPlugins(store: LocalProjectDatabase, projectId: string,
  shownInProject: (id: string, scope: "home" | "project") => boolean, selection: "entries" | "all"): Promise<DiscoveredDynamicSettingsPlugin[]> {
  const found: DiscoveredDynamicSettingsPlugin[] = [];
  const locale = activeLocale() ?? currentLocale();
  const register = (
    manifest: PluginManifest | undefined,
    scope: "home" | "project",
    record: PluginInstanceRecord,
    platform: PluginPlatform,
    current: () => PluginInstanceRecord | null,
    localePacks: PluginLocaleReader | null,
    hasClient: boolean,
  ) => {
    if (!manifest) return;
    const resolve = manifestWordResolver(localePacks, locale);
    const providerId = resolveActionProviderId(record);
    const settingsViews = manifestSettingsViews(manifest, { resolveText: resolve });
    if (settingsViews.length > 0) {
      // Built-in registrations and host surfaces already serve their `slot: "settings"` views through the built-in settings catalog.
      if (!hasStoredPackage(record) && builtinPluginByManifestId(manifest.plugin_uuid) || hostSurfaceByManifestId(manifest.plugin_uuid)) return;
      // External code packages run on partition platforms whose stage route (`/projects/<id>/plugins/<uuid>`) validates `"project"` stage identity.
      const viewInstallation = installedStageIdentity("project", record);
      const assertViewCurrent = () => assertStageInstallation("project", current(), viewInstallation);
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
          installation: viewInstallation,
          assertCurrent: assertViewCurrent,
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
      if (selection === "entries" && !manifest.settings_entries?.entries.length) continue;
      registered.add(record.install_id);
      const release = hasStoredPackage(record) ? installedHost?.releaseFor(record.plugin_id) : undefined;
      const localePacks = hasStoredPackage(record)
        ? release?.packaged.localePacks ?? null
        : registeredInstallationText(record);
      const hasClient = Boolean(release?.packaged.code?.clientSha256);
      register(manifest, scope, record, platform, () => platform.runtime.get(record.install_id), localePacks, hasClient);
    }
  }
  return found;
}

function renderDynamicPluginSettingsHtml(
  plugin: DiscoveredDynamicSettingsEntries,
  values: SettingsValues,
  projectId: string | null,
): string {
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
  const escapeValue = (value: unknown) => escapeHtml(String(value ?? ""));
  const sourceLabels = {
    project: readWorkbenchText("workbench.scene.project", locale),
    personal: readWorkbenchText("workbench.scene.personal", locale),
    provider_default: readWorkbenchText("workbench.scene.provider_default", locale),
    unavailable: readWorkbenchText("workbench.scene.unavailable", locale),
  } satisfies Record<SettingSource | "unavailable", string>;
  const byKey = new Map(values.values.map(item => [item.key, item]));
  const rows = plugin.declaration.entries.map(entry => {
    const current = byKey.get(entry.key);
    const title = resolveEntryText(entry.title, entry.key);
    const summary = entry.summary ? resolveEntryText(entry.summary, "") : "";
    if (current?.state !== "ok") {
      return renderSettingRow({ name: title, hint: summary || undefined, attrs: { "data-plugin-setting-key": entry.key },
        control: `<span data-plugin-setting-value>${escapeValue(sourceLabels.unavailable)}</span>` });
    }
    const valueText = entry.schema.type === "string" ? String(current.value) : JSON.stringify(current.value);
    const defaultLayer = entry.layers[0] ?? (plugin.scope === "project" ? "project" : "personal");
    const revision = current.layer_revisions?.[defaultLayer] ?? current.revision;
    const label = `aria-label="${escapeValue(title)}"`;
    const options = entry.schema.enum;
    // HTML removes a textarea's first newline and normalizes CR to LF. Supply the first newline ourselves, and
    // retain the exact original for an unchanged value when HTML cannot represent it verbatim.
    const original = valueText.includes("\r") ? ` data-original="${escapeValue(JSON.stringify(valueText))}"` : "";
    const field = options?.length ? `<select name="value" ${label} data-format="json">${options.map(option => `<option value="${escapeValue(JSON.stringify(option))}"${JSON.stringify(current.value) === JSON.stringify(option) ? " selected" : ""}>${escapeValue(typeof option === "string" ? option : JSON.stringify(option))}</option>`).join("")}</select>`
      : entry.schema.type === "boolean" ? `<input name="value" ${label} type="checkbox"${current.value === true ? " checked" : ""}>`
      : entry.schema.type === "string" ? `<textarea name="value" ${label} rows="2"${original}>\n${escapeValue(valueText)}</textarea>`
      : `<textarea name="value" ${label} data-format="json">${escapeValue(valueText)}</textarea>`;
    return `<form data-plugin-setting-editor data-plugin-setting-key="${escapeValue(entry.key)}" data-plugin-setting-revision="${escapeValue(revision)}"
      data-plugin-setting-layer="${escapeValue(defaultLayer)}" ${label}>${renderSettingRow({
      name: title, hint: summary || undefined,
      detail: `<span data-plugin-setting-source>${escapeValue(sourceLabels[current.source])}</span><output aria-live="polite"></output>`,
      control: `${field}<button type="submit" class="mw-btn mw-btn--secondary">${escapeValue(readText("workbench.settings.apply"))}</button>`,
    })}</form>`;
  }).join("");
  return renderSettingsSection({ title: plugin.label, body: rows, className: "settings-section", attrs: {
    "data-dynamic-plugin-settings": plugin.plugin_id, "data-plugin-install-id": plugin.record.install_id,
    "data-manifest-digest": plugin.record.manifest_digest, "data-installation-generation": plugin.record.installation_generation,
    "data-plugin-scope": plugin.scope, "data-dynamic-plugin-project": projectId ?? "", "data-setting-sources": JSON.stringify(sourceLabels),
  } });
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
    ? await discoverDynamicSettingsPlugins(localHost, contextProject, await projectShownJudge(composition, serverOptions.homeDirectory, contextProject))
    : await discoverHomeSettingsPlugins(localHost, composition, serverOptions.homeDirectory, projects);
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": PAGE_CSP,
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

interface InactiveExternalSettingsPlugin {
  readonly plugin_id: string;
  readonly section_id: string;
  readonly label: string;
  readonly isHomeScoped: boolean;
  readonly record: PluginInstanceRecord | null;
  readonly supervisorState: { readonly status: string; readonly code: string | null } | null;
  readonly recoveryError: string | null;
  readonly navItem: DynamicPluginSettingsNavItem;
}

async function findInactiveExternalSettingsPlugin(
  homeDirectory: string,
  localHost: MolisWorkLocalHost,
  composition: CatalogRequestContext["composition"],
  contextProject: WebSettingsProject | null,
  slug: string,
): Promise<InactiveExternalSettingsPlugin | null> {
  const locale = activeLocale() ?? currentLocale();
  const packages = new PluginPackageStore(homeDirectory);
  const declarations = installedPluginDeclarations(homeDirectory);
  const projectParticipation = contextProject ? await composition.withCatalog({ homeDirectory }, catalog => {
    const shown = new Set(catalog.projectPluginMembershipWithRevision(contextProject.project_id).plugins);
    const disabled = new Set(catalog.disabledPartitionPlugins(contextProject.project_id));
    const removed = new Set(declarations
      .filter(entry => entry.source === "installed" && entry.manifest && catalog.wasProjectPluginRemoved(contextProject.project_id, entry.manifest.plugin_uuid))
      .map(entry => entry.manifest!.plugin_uuid));
    return { shown, disabled, removed };
  }).catch(() => null) : null;
  for (const entry of declarations) {
    if (entry.source !== "installed" || !entry.manifest || entry.record?.state === "uninstalled" || hostSurfaceByManifestId(entry.plugin_id)) continue;
    const { manifest } = entry;
    const isHomeScoped = manifest.runtime?.scope === "home";
    if (!isHomeScoped && !contextProject) continue;
    let localePacks: PluginLocaleReader | null = null;
    if (entry.record && hasStoredPackage(entry.record)) {
      try { localePacks = packages.installedDeclaration(entry.record)?.localePacks ?? null; }
      catch { localePacks = null; }
    }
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
    if (!isHomeScoped) {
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
    try {
      const body = await readLocalWebBody(request);
      const pluginId = typeof body.plugin_id === "string" ? body.plugin_id : "";
      const projectId = typeof body.project_id === "string" && body.project_id ? body.project_id : null;
      const projects = await projectSettings.settingsProjects(serverOptions.homeDirectory).catch(() => [] as WebSettingsProject[]);
      const contextProject = projectId
        ? projects.find(p => p.project_id === projectId) ?? null
        : (body.scope === "home" ? projects.find(p => p.project_id === PERSONAL_SPACE_PROJECT_ID) ?? null : null);
      const dynamicPlugins = await discoverDynamicSettingsPlugins(localHost, contextProject, await projectShownJudge(composition, serverOptions.homeDirectory, contextProject));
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
      const result = await bindLocalWebActions(localHost, projectRef, LOCAL_OWNER_PERMISSIONS, { assertCurrent: target.assertCurrent }).invoke(target.writeAction, writeInput);
      sendJson(response, 200, result);
    } catch (error) {
      sendLocalWebRefusal(response, error);
    }
    return true;
  }
  const rawSlug = url.pathname.match(/^\/settings\/([^/]+)$/)?.[1];
  let pluginSettingsSlug: string | undefined;
  try { pluginSettingsSlug = rawSlug ? decodeURIComponent(rawSlug) : undefined; } catch { return false; }
  if (!(request.method === "GET" && pluginSettingsSlug && serverOptions.homeDirectory)) return false;
  const registered = findPluginSettingsNavItem(pluginSettingsSlug);
  const pluginSettings = registered && (hostSurfaceByManifestId(registered.plugin_id) || installedPluginDeclarations(serverOptions.homeDirectory)
    .some(entry => entry.plugin_id === registered.plugin_id && entry.source === "builtin")) ? registered : null;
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
    ? await discoverDynamicSettingsPlugins(localHost, discoveryProject, await projectShownJudge(composition, serverOptions.homeDirectory, discoveryProject))
    : await discoverHomeSettingsPlugins(localHost, composition, serverOptions.homeDirectory, projects);
  if (!contextProject && dynamicPlugins.some(item => item.section_id === pluginSettingsSlug || item.plugin_id === pluginSettingsSlug)) {
    discoveryProject = projects.find(project => project.project_id === PERSONAL_SPACE_PROJECT_ID) ?? null;
  } else if (!pluginSettings && !discoveryProject) {
    const personalProject = projects.find(project => project.project_id === PERSONAL_SPACE_PROJECT_ID) ?? null;
    if (personalProject) {
      const personalDynamic = await discoverDynamicSettingsPlugins(localHost, personalProject, await projectShownJudge(composition, serverOptions.homeDirectory, personalProject));
      if (personalDynamic.some(item => item.section_id === pluginSettingsSlug || item.plugin_id === pluginSettingsSlug)) {
        discoveryProject = personalProject;
        dynamicPlugins = personalDynamic;
      }
    }
  }
  const matching = dynamicPlugins.filter(item => item.section_id === pluginSettingsSlug || item.plugin_id === pluginSettingsSlug);
  if (!pluginSettings && matching.length > 1) {
    sendLocalWebRefusal(response, new ActionError("actions.conflict", "Multiple plugin settings installations matched; choose one from the settings menu.", { text_key: "common.error.same-name-choice" }));
    return true;
  }
  const dynamicTarget = pluginSettings ? undefined : matching[0];
  const effectiveContextProject = discoveryProject ?? contextProject;
  const inactiveExternal = !pluginSettings && !dynamicTarget && serverOptions.homeDirectory
    ? await findInactiveExternalSettingsPlugin(serverOptions.homeDirectory, localHost, composition, effectiveContextProject, pluginSettingsSlug)
    : null;
  if (!pluginSettings && !dynamicTarget && !inactiveExternal) return false;
  const membership = await pluginMembership(composition, serverOptions.homeDirectory, effectiveContextProject?.project_id ?? null);
  const dynamicNavItems = dynamicPlugins.map(toDynamicSettingsNavItem);
  if (inactiveExternal && !dynamicNavItems.some(item => item.section_id === inactiveExternal.navItem.section_id)) {
    dynamicNavItems.push(inactiveExternal.navItem);
  }
  let plugin_settings_html: string;
  let sectionId: string;
  if (pluginSettings) {
    // One route for every plugin's settings page (W5-02 PR-D, PG-072): the platform's facts in one shape, and the answer of the read
    // action the page's Manifest view declares (`settings_data`). The Host knows no plugin here; the page renders inside an opaque srcdoc frame.
    const hostEntry = hostSurfaceByManifestId(pluginSettings.plugin_id);
    const builtinEntry = builtinPluginByManifestId(pluginSettings.plugin_id);
    const isHomeScoped = Boolean(hostEntry) || builtinEntry?.manifest.runtime?.scope === "home";
    const pluginKey = pluginSettings.plugin_id;
    const disabledInProject = Boolean(!isHomeScoped && contextProject && membership.plugins && !membership.plugins.includes(pluginSettings.plugin_id));
    const context: SettingsPageContext = {
      projects: disabledInProject ? [] : projects.map((project) => ({ project_id: project.project_id, name: project.display_name })),
      project: !disabledInProject && contextProject ? { project_id: contextProject.project_id, name: contextProject.display_name, href: `/projects/${encodeURIComponent(contextProject.project_id)}/` } : null,
      runtimes: pluginSettings.settings_runtimes ? await agentRuntimes() : [],
    };
    const dataAction = pluginSettingsDataAction(pluginSettings.contribution_id);
    const data = dataAction
      ? await bindLocalWebActions(localHost, undefined, LOCAL_OWNER_PERMISSIONS).invoke(dataAction, {})
      : (!disabledInProject && pluginSettings.settings_mcp_connections && serverOptions.homeDirectory
        ? settingsMcpConnections(serverOptions.homeDirectory)
        : undefined);
    const model: SettingsPageModel = { context, data, primitives: { escape: escapeHtml, text: readText } };
    const rawHtml = renderPluginSettingsContribution(pluginSettings.contribution_id, model);
    const staticFrame = disabledInProject || (!isHomeScoped && !contextProject);
    const frameRoutePrefix = !isHomeScoped && !disabledInProject && contextProject ? `/projects/${encodeURIComponent(contextProject.project_id)}` : "";
    const framed = renderPluginFrameSurface(
      rawHtml,
      pluginKey,
      pluginSettings.label,
      false,
      true,
      pluginKey,
      { contribution_id: pluginSettings.contribution_id, surface: pluginSettings.surface_id, target_slot_id: "workbench.settings" },
      pluginSettings.plugin_id,
      undefined,
      false,
      undefined,
      undefined,
      { routePrefix: frameRoutePrefix, static: staticFrame, styleFeatures: (hostEntry ?? builtinEntry)?.manifest.ui.style_features },
    );
    const disabledCard = disabledInProject && contextProject
      ? renderSettingsSection({
          attrs: {
            "data-settings-plugin-disabled": true,
            "data-plugin-id": pluginSettings.plugin_id,
            "data-project-id": contextProject.project_id,
            "data-expected-revision": membership.revision ?? "",
          },
          body: `<div class="mw-settings-section__block">
            <p class="mw-settings-section__note" role="status" data-settings-plugin-enable-status>${escapeHtml(readText("workbench.settings.plugin-not-enabled", { name: pluginSettings.label }))}</p>
            <button type="button" class="mw-btn mw-btn--secondary" data-settings-plugin-enable>${escapeHtml(readText("workbench.settings.plugin-enable", { name: pluginSettings.label }))}</button>
          </div>`,
        })
      : "";
    plugin_settings_html = framed + disabledCard;
    sectionId = pluginSettings.section_id;
  } else if (inactiveExternal) {
    const { plugin_id: pluginId, label, isHomeScoped, record, supervisorState, recoveryError } = inactiveExternal;
    const isFailed = record?.state === "crashed" || record?.state === "quarantined"
      || supervisorState?.status === "failed" || supervisorState?.status === "blocked" || Boolean(recoveryError);
    const disabledInProject = !isFailed && !isHomeScoped && Boolean(effectiveContextProject && membership.plugins && !membership.plugins.includes(pluginId));
    if (disabledInProject && effectiveContextProject) {
      plugin_settings_html = renderSettingsSection({
        attrs: {
          "data-settings-plugin-disabled": true,
          "data-plugin-id": pluginId,
          "data-project-id": effectiveContextProject.project_id,
          "data-expected-revision": membership.revision ?? "",
        },
        body: `<div class="mw-settings-section__block">
          <p class="mw-settings-section__note" role="status" data-settings-plugin-enable-status>${escapeHtml(readText("workbench.settings.plugin-not-enabled", { name: label }))}</p>
          <button type="button" class="mw-btn mw-btn--secondary" data-settings-plugin-enable>${escapeHtml(readText("workbench.settings.plugin-enable", { name: label }))}</button>
        </div>`,
      });
    } else {
      const statusAttr = isFailed
        ? (supervisorState?.status === "blocked" || record?.state === "quarantined" ? "blocked" : "failed")
        : "disabled";
      const statusLabel = statusAttr === "blocked"
        ? readText("workbench.unavailable-plugin-stage.blocked")
        : statusAttr === "failed"
          ? readText("workbench.unavailable-plugin-stage.failed-start")
          : null;
      const errorCode = supervisorState?.code ?? recoveryError ?? record?.last_error_code ?? null;
      const statusDetail = statusLabel
        ? `<p class="mw-settings-section__note" data-project-plugin-status>${escapeHtml(readText("workbench.unavailable-plugin-stage.status-status", { status: statusLabel }))}${errorCode ? ` <code>${escapeHtml(errorCode)}</code>` : ""}</p>`
        : "";
      const note = statusAttr === "disabled" && effectiveContextProject
        ? readText("workbench.settings.plugin-not-enabled", { name: label })
        : readText("workbench.unavailable-plugin-stage.check-plugin-status-then-reopen");
      const pluginsHref = effectiveContextProject
        ? `/settings/plugins?project=${encodeURIComponent(effectiveContextProject.project_id)}`
        : "/settings/plugins";
      plugin_settings_html = renderSettingsSection({
        title: readText("workbench.unavailable-plugin-stage.plugin-unavailable", { plugin: label }),
        attrs: {
          "data-settings-plugin-status": statusAttr,
          "data-plugin-id": pluginId,
        },
        body: `<div class="mw-settings-section__block" role="${isFailed ? "alert" : "status"}">
          <p class="mw-settings-section__note">${escapeHtml(note)}</p>
          ${statusDetail}
          <a class="mw-btn mw-btn--secondary" href="${escapeHtml(pluginsHref)}">${escapeHtml(readText("workbench.unavailable-plugin-stage.view-plugin-status"))}</a>
        </div>`,
      });
    }
    sectionId = inactiveExternal.section_id;
  } else if (dynamicTarget!.kind === "view") {
    const target = dynamicTarget!;
    const projectRef = effectiveContextProject
      ? molisWorkHostProjectReference({ databasePath: effectiveContextProject.database_path, projectId: effectiveContextProject.project_id })
      : undefined;
    const context: SettingsPageContext = {
      projects: projects.map((project) => ({ project_id: project.project_id, name: project.display_name })),
      project: effectiveContextProject ? { project_id: effectiveContextProject.project_id, name: effectiveContextProject.display_name, href: `/projects/${encodeURIComponent(effectiveContextProject.project_id)}/` } : null,
      runtimes: target.view.settings_runtimes ? await agentRuntimes() : [],
    };
    const data = target.dataAction
      ? await bindLocalWebActions(localHost, projectRef, LOCAL_OWNER_PERMISSIONS, { assertCurrent: target.assertCurrent }).invoke(target.dataAction, {})
      : (target.view.settings_mcp_connections && serverOptions.homeDirectory
        ? settingsMcpConnections(serverOptions.homeDirectory)
        : undefined);
    target.assertCurrent();
    const liveContribution = target.platform.supervisor.contribution(target.plugin_id);
    const liveView = liveContribution?.views?.find(item => item.descriptor.contribution_id === target.view.contribution_id);
    const matchedSurface = liveView?.descriptor.surfaces?.find(surface => surface.target_slot_id === "workbench.settings")?.surface_id
      ?? target.view.view_id;
    const model: SettingsPageModel = { context, data, primitives: { escape: escapeHtml, text: readText } };
    const rendered = liveView?.render
      ? await Promise.resolve(liveView.render({ contribution_id: target.view.contribution_id, surface: matchedSurface, model }))
      : "";
    const renderedHtml = typeof rendered === "string" ? rendered : "";
    const frameRoutePrefix = effectiveContextProject
      ? `/projects/${encodeURIComponent(effectiveContextProject.project_id)}`
      : "";
    const rawHtml = renderedHtml.trim() ? renderedHtml : renderInstalledPluginBody(target.plugin_id);
    const installed = target.hasClient
      ? { owner: target.plugin_id, page: installedStagePath(frameRoutePrefix, target.plugin_id, target.installation) }
      : undefined;
    plugin_settings_html = renderPluginFrameSurface(
      rawHtml,
      target.view.section_id,
      target.label,
      false,
      true,
      target.plugin_id,
      { contribution_id: target.view.contribution_id, surface: matchedSurface, target_slot_id: "workbench.settings" },
      target.plugin_id,
      undefined,
      false,
      installed,
      target.manifest.ui.help,
      { routePrefix: frameRoutePrefix, static: false, styleFeatures: target.manifest.ui.style_features },
    );
    sectionId = target.section_id;
  } else {
    const target = dynamicTarget!;
    const projectRef = effectiveContextProject
      ? molisWorkHostProjectReference({ databasePath: effectiveContextProject.database_path, projectId: effectiveContextProject.project_id })
      : undefined;
    const values = await bindLocalWebActions(localHost, projectRef, LOCAL_OWNER_PERMISSIONS, { assertCurrent: target.assertCurrent }).invoke(target.readAction, { keys: target.declaration.entries.map(entry => entry.key) }) as SettingsValues;
    plugin_settings_html = renderDynamicPluginSettingsHtml(target, values, effectiveContextProject?.project_id ?? null);
    sectionId = target.section_id;
  }
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": PAGE_CSP,
  });
  response.end(renderMolisWorkSettings({
    section: sectionId,
    plugin_settings_html,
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
