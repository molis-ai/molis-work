import type { HostProjects } from "./project-host-ports.js";
import { currentLocale, WEB_LOCALES } from "./web-locale.js";
import { activeLocale, localizeWebErrorMessage, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { resolveActionLibraryWords, type ActionLocaleReaders } from "./action-words.js";
import { localWebActionContext } from "./local-web-actions.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import type { CapabilitiesView, CapabilitySection } from "@molis-ai/molis-work-app-workbench";
import { functionContextActions } from "@molis-ai/molis-work-module-judgment-rules";
import type { MolisWorkLocalHost } from "./project-host.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { actionUsageActions, type ActionUsagesResult } from "./action-usage-actions.js";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { currentInstalledPluginHost } from "./installed-plugin-host.js";
import { callRowsForPage } from "./web-call-diagnostics.js";

/** Collect locale readers for installed project packages so sandboxed/pinned actions render in the active language alongside built-ins. */
export async function projectActionLocaleReaders(
  host: Partial<Pick<HostProjects, "withProject">>,
  reference?: LocalHostProjectReference,
): Promise<ReadonlyMap<string, PluginTextReader | null> & ActionLocaleReaders> {
  const scenes: PluginManifest[] = [];
  const readers = Object.assign(new Map<string, PluginTextReader | null>(), { scenes });
  if (!reference || !host.withProject) return readers;
  await host.withProject(reference, runtime => {
    const installedHost = currentInstalledPluginHost(runtime.store, runtime.project_id);
    if (!installedHost) return;
    for (const record of installedHost.records()) {
      const packaged = installedHost.releaseFor(record.plugin_id)?.packaged;
      readers.set(record.plugin_id, packaged?.localePacks ?? null);
      if (packaged?.manifest.action_scenes?.length) scenes.push(packaged.manifest);
    }
  }).catch(() => undefined);
  return readers;
}

/** Home event actions that name this capability as one of their declared offers. */
function offeredIn(directory: readonly ActionView[], selected: ActionView, providers: ReadonlyMap<ActionView, string>): { provider: string; title: string }[] {
  return directory.flatMap(view => view.provider.provider_id !== selected.provider.provider_id ? [] : (view.action.subject_offer_choices ?? [])
    .filter(choice => choice.action.capability_id === selected.capability_id)
    .map(choice => ({ provider: providers.get(view) ?? view.provider.title, title: choice.title })));
}

/** Read models are derived from the same Host clients used by actual consumers. */
export async function capabilitiesView(options: {
  section: CapabilitySection; url: URL; homeDirectory: string; host: MolisWorkLocalHost; withCatalog: LocalWebCatalogRunner;
}): Promise<CapabilitiesView> {
  const { section, url, homeDirectory, host, withCatalog } = options;
  const projectId = url.searchParams.get("project") || null;
  const project = projectId && (section === "library" || section === "history") ? await withCatalog({ homeDirectory }, catalog => catalog.getProject(projectId)) : null;
  const reference = project ? molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }) : undefined;
  // The local owner's permissions come from the native manifests; Runtime plugins add their installed grants. Never from query parameters.
  const builtinPermissions = LOCAL_OWNER_PERMISSIONS;
  const model: CapabilitiesView = { section, actions: [], query: url.searchParams.get("q") ?? "", kind: url.searchParams.get("kind") ?? "" };
  const callerFor = () => localWebActionContext(host, reference, builtinPermissions);
  if (section === "library") {
    const caller = await callerFor();
    const actions = await (reference ? host.actionClient(reference) : host.homeActionClient()).discover(caller);
    const selectedId = url.searchParams.get("action");
    const provider = url.searchParams.get("provider");
    const candidates = actions.filter(item => item.capability_id === selectedId && (provider === null || item.provider.provider_id === provider));
    const selected = candidates.length === 1 ? candidates[0] : undefined;
    const scenes = host.sceneClient(reference);
    const client = reference ? host.actionClient(reference) : host.homeActionClient();
    // Where it is used comes from the owners of saved references, through the same query MCP and Agents use.
    const reported = selected ? await client.invoke(caller, actionUsageActions.read, { action: { capability_id: selected.capability_id, provider_id: selected.provider.provider_id } })
      .catch((error: unknown) => ({ usages: [], issues: [localizeWebErrorMessage(error, "common.error.unavailable")] })) as ActionUsagesResult : undefined;
    const projectReaders = await projectActionLocaleReaders(host, reference);
    const locale = activeLocale() ?? currentLocale();
    const words = resolveActionLibraryWords(actions, { host, homeDirectory, projectReaders, locale });
    // A name copied in another language must still find the same installed action.
    const otherNames = model.query.trim() ? WEB_LOCALES.filter(tag => tag !== locale)
      .map(tag => resolveActionLibraryWords(actions, { host, homeDirectory, projectReaders, locale: tag }).titles) : [];
    return { ...model, actions, selected, library_names: otherNames, library_titles: words.titles, library_descriptions: words.descriptions, library_providers: words.providers,
      ...(selectedId && !selected ? { selection_error: readWorkbenchText("workbench.capabilities.capability-selection-unavailable") } : {}),
      ...(selected ? { offered_in: offeredIn(actions, selected, words.providers), reported_usages: reported!.usages, usage_issues: reported!.issues } : {}),
      ...(selected?.action.kind === "judgment" ? {
        scenes: await scenes.discoverScenes(caller, selected), usages: await scenes.usages(caller, selected),
      } : {}),
    };
  }
  if (section === "history") {
    model.calls = callRowsForPage(host.callLog?.list(project ? project.project_id : null) ?? [],
      { host, homeDirectory, projectReaders: await projectActionLocaleReaders(host, reference), locale: activeLocale() ?? currentLocale() });
    const caller = await callerFor();
    const client = reference ? host.actionClient(reference) : host.homeActionClient();
    model.history = (await client.invoke(caller, functionContextActions.history, {}) as { judgments: NonNullable<CapabilitiesView["history"]> }).judgments;
  }
  return model;
}
