import type { StagePageModel, StagePagePrimitives } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml, icon, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderHint } from "@molis-ai/molis-work-design-system";
// The built-in plugins and the platform's framed surfaces (the studio, 47-1 C) are drawn by the same rules.
import { WORKBENCH_SURFACE_CATALOG } from "./host-surfaces.js";
import { declaredStageContributionId } from "./declared-stages.js";
import type { MolisWorkWebView } from "./page-view.js";
import { createRendererHelpers, type RendererLocale } from "./renderer-helpers.js";
import { createArtifactReferenceRenderer, mountContributionsOf, renderWorkbenchContribution } from "./ui-composition.js";
import { creatableKinds, pluginDirectoryFor } from "./plugin-catalog.js";
import { shownPagePlugins } from "./page-plugin-visibility.js";

/**
 * Every declared stage receives the shared model and its own `stage_data` answer. The same model whoever draws the stage: the shell from the catalog, or the
 * Host from the running instance (W5-06).
 */
export function createWorkbenchStageRenderers(ports: {
  readText: RendererLocale["readText"];
  dateTimeLocale: RendererLocale["dateTimeLocale"];
  currentLocale: RendererLocale["currentLocale"];
  listJoin: RendererLocale["listJoin"];
  settingsContextHref: (path: string, project: { project_id: string } | null) => string;
  helpers: ReturnType<typeof createRendererHelpers>;
}) {
  const { readText, dateTimeLocale, currentLocale, listJoin } = ports;
  const { prefixLocalLinks, formatDate, renderList } = ports.helpers;
  const primitives: StagePagePrimitives = {
    escape: escapeHtml, text: readText, icon,
    formatDate(value) {
      if (!value) return "";
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return value;
      return new Intl.DateTimeFormat(dateTimeLocale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
    },
  };
  const sharedStageModel = (projectPluginId: string, view?: Partial<MolisWorkWebView>, owner?: string): StagePageModel => {
    const directory = pluginDirectoryFor(view?.plugin_directory);
    const pluginId = owner ?? projectPluginId;
    return {
      route_prefix: view?.route_prefix ?? "", shown_plugins: view?.shown_plugins ?? view?.enabled_plugins ?? [],
      ...(view?.stage_data && pluginId in view.stage_data ? { data: view.stage_data[pluginId] } : {}),
      ...(view?.stage_request?.[pluginId] ? { request: view.stage_request[pluginId] } : {}), primitives,
      context: { project: view?.project ?? null, demo: view?.demo ?? false, cli_availability: view?.cli_availability ?? {} },
      drawing: { mount: mountContributionsOf(pluginId), currentLocale, listJoin, formatDocumentDate: formatDate, renderList, prefixLocalLinks,
        renderReference: createArtifactReferenceRenderer({ escape: escapeHtml, icon, text: readText }),
        creatableKinds: creatableKinds(view ? shownPagePlugins(view) : [], directory),
        settingsContextHref: ports.settingsContextHref,
        renderHint: options => renderHint({ ...options, iconName: options.iconName as PluginIconName | undefined }) },
    };
  };
  const declaredStageModel = (projectPluginId: string, view: MolisWorkWebView, owner?: string): StagePageModel => sharedStageModel(projectPluginId, view, owner);

  function stageFragmentModel(projectPluginId: string, context: Pick<MolisWorkWebView, "route_prefix" | "shown_plugins" | "project" | "demo" | "plugin_directory">,
    data: unknown, object?: StagePageModel["object"], owner?: string): StagePageModel {
    return { ...sharedStageModel(projectPluginId, context, owner), data, ...(object ? { object } : {}) };
  }

  function declaredPageSurface(pluginId: string, surface: string, view: MolisWorkWebView, data: unknown,
    request: Readonly<Record<string, string>> = {}): string {
    if (view.plugin_stage_views) {
      const source = view.plugin_stage_views[`project:${pluginId}`];
      return source?.render({ contribution_id: source.descriptor.contribution_id, surface,
        model: { ...sharedStageModel(pluginId, view), data, request } }) ?? "";
    }
    const entry = WORKBENCH_SURFACE_CATALOG.find(item => item.manifest.plugin_uuid === pluginId);
    const contributionId = entry && declaredStageContributionId(entry);
    return entry && contributionId ? renderWorkbenchContribution(contributionId, surface,
      { ...sharedStageModel(entry.project_plugin_id, view, entry.manifest.plugin_uuid), data, request }) : "";
  }

  return {
    declaredPageSurface,
    declaredStageModel,
    stageFragmentModel,
  };
}
