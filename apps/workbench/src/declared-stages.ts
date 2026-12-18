import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { stageOpeningView, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { HostSurfaceRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { StagePagePresentation, UiStageProjection, UiPageContribution, UiRenderRequest, UiSurfaceDescriptor, UiViewDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MolisWorkWebView } from "./page-view.js";
import { HOST_FRAMED_SURFACES, WORKBENCH_SURFACE_CATALOG } from "./host-surfaces.js";
import { renderWorkbenchContribution, WORKBENCH_UI_SLOTS } from "./ui-composition.js";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { drawCatalogText } from "./plugin-text.js";
import { renderPlatformFrameSurface, renderPluginFrameSurface } from "./plugin-frame.js";

export { stageOpeningView };

/** The contribution a Manifest view names, or its existing plugin-and-view default. Kept inside the workbench package. */
export function viewContributionId(manifest: PluginManifest, view: UiViewDeclaration): string {
  return view.contribution_id ?? `${manifest.plugin_uuid}.${view.view_id}`;
}

/**
 * The read action a plugin's stage is drawn from: the Manifest's own action its stage-opening view names (`stage_data`, T-133). The SDK
 * has checked it is a query for the person that only reads; the Host calls it by this definition and knows no plugin by name for it.
 */
export function stageDataAction(manifest: PluginManifest): ActionDefinition | undefined {
  const declared = stageOpeningView(manifest)?.stage_data?.action;
  return declared ? manifest.actions?.find(item => item.capability_id === declared) : undefined;
}

/** One object's read is declared independently of the stage read, but belongs to the same Manifest. */
export function stageObjectAction(manifest: PluginManifest): ActionDefinition | undefined {
  const declared = stageOpeningView(manifest)?.stage_data?.object_action;
  return declared ? manifest.actions?.find(item => item.capability_id === declared) : undefined;
}

/** Each declared main surface gets its own page. The page opens its overlays inside its frame. */
export function stageSurfaceDescriptors(manifest: PluginManifest, contribution: UiPageContribution): readonly UiSurfaceDescriptor[] {
  const names = stageOpeningView(manifest)?.stage_surfaces ?? ["workbench"];
  const declared = contribution.descriptor.surfaces ?? [];
  return names.map(name => {
    const found = declared.find(surface => surface.surface_id === name && surface.target_slot_id === "workbench.main" && surface.format === "declarative-html");
    if (!found) throw new Error(`Stage main surface is not declared by ${contribution.descriptor.contribution_id}: ${name}`);
    return found;
  });
}

/** The request parameters the stage-opening view names in `stage_data.input` (T-116): the only part of a request its stage is given. */
export function stageDataInput(manifest: PluginManifest): readonly string[] | undefined {
  return stageOpeningView(manifest)?.stage_data?.input;
}

/** The contribution that draws a plugin's stage; a host path that draws the stage itself reports this id. */
export function stageContributionId(manifest: PluginManifest): string | undefined {
  const view = stageOpeningView(manifest);
  return view ? viewContributionId(manifest, view) : undefined;
}

/**
 * The contribution that draws a plugin's stage in the main slot: the view that opens the stage names it, and its `workbench`
 * surface declares the main slot. Undefined when the plugin has no such view or surface, so it has no declared stage.
 */
export function declaredStageContributionId(entry: HostSurfaceRegistration): string | undefined {
  const contributionId = stageContributionId(entry.manifest);
  const contribution = entry.workbench.contributions.find(item => item.descriptor.contribution_id === contributionId);
  const surface = contribution?.descriptor.surfaces?.find(item => item.surface_id === "workbench");
  return surface?.target_slot_id === WORKBENCH_UI_SLOTS.main.slot_id ? contributionId : undefined;
}

type StageRoute = Pick<MolisWorkWebView, "page_owner" | "stage_request" | "stage_data">;

export interface DeclaredStageOptions extends StageRoute {
  /** The plugins this project shows. */
  enabled: readonly string[];
  /** A project page also frames the platform's own surfaces (the plugin studio, 47-1 C); they are nobody's to show or hide. */
  hostSurfaces?: boolean;
  /** Exact contribution/surface pairs already drawn by a Host path. */
  rendered: ReadonlyArray<Pick<UiRenderRequest, "contribution_id" | "surface">>;
  unavailable?: readonly string[];
}

/** A successful page owner's main content and its finite presentation, ready for the shell's existing anchors. */
export interface RenderedStagePage {
  readonly owner: string;
  readonly html: string;
  readonly parts: StagePagePresentation;
}

/** A route owner may name its opened item. No plugin-supplied attribute names, scripts or shell controls are accepted. */
function routePresentation(data: unknown): StagePagePresentation | undefined {
  if (!data || typeof data !== "object" || !("presentation" in data)) return;
  const { presentation } = data as UiStageProjection;
  if (!presentation || typeof presentation !== "object") return;
  const { address_item: item, collection } = presentation;
  return {
    title: typeof presentation.title === "string" ? presentation.title : undefined,
    open_stage: presentation.open_stage === true,
    ...(collection === "current" || collection === "archive" || collection === "trash" ? { collection } : {}),
    ...(typeof item?.item_id === "string" && item.item_id ? { address_item: {
      item_id: item.item_id,
      ...(typeof item.title === "string" ? { title: item.title } : {}),
      ...(typeof item.view === "string" ? { view: item.view } : {}),
    } } : {}),
  };
}

/** Place the main surfaces and optional directories. A panel opens within its owner’s main frame. */
export function renderStagePage(manifest: PluginManifest, contribution: UiPageContribution, options: StageRoute & {
  readonly rendered?: DeclaredStageOptions["rendered"];
  readonly hasClient?: boolean;
  readonly producer?: string;
  readonly projection?: string;
  readonly title?: string;
}) {
  const owner = manifest.plugin_uuid, { contribution_id } = contribution.descriptor;
  const selected = stageSurfaceDescriptors(manifest, contribution);
  if (!selected.some(surface => surface.surface_id === "workbench")) throw new Error(`Stage main surface is not declared by ${contribution_id}`);
  if (!options.hasClient && !options.projection) throw new Error(`No browser client for ${contribution_id}`);
  const prior = new Set((options.rendered ?? []).filter(item => item.contribution_id === contribution_id).map(item => item.surface));
  const surfaces: Array<Pick<UiRenderRequest, "contribution_id" | "surface">> = [];
  const main: string[] = [];
  const title = options.title ?? drawCatalogText(manifest, resolve => pluginNameWords(manifest, resolve).name);
  let page: RenderedStagePage | undefined;
  for (const descriptor of selected) {
    const surface = descriptor.surface_id;
    if (prior.has(surface)) continue;
    prior.add(surface);
    const mount = { contribution_id, surface, target_slot_id: descriptor.target_slot_id };
    const installed = options.projection ? { owner, page: options.projection } : undefined;
    const html = renderPluginFrameSurface({
      id: surface === "workbench" ? owner : `${owner}:${surface}`, title, pluginId: owner,
      mount, producer: options.producer, installed, help: manifest.ui.help,
    }, {
      request: options.stage_request?.[owner], query: Boolean(stageDataAction(manifest)),
      assets: surface === "workbench" ? stageOpeningView(manifest)?.stage_data?.frame_assets : undefined,
    });
    surfaces.push({ contribution_id, surface });
    const parts = surface === "workbench" && options.page_owner === owner ? routePresentation(options.stage_data?.[owner]) : undefined;
    if (parts) page = { owner, html, parts };
    else main.push(html);
  }
  return { html: main.join(""), surfaces, page };
}

/** Platform surfaces are owned by the workbench itself. Only this list can use the shell's drawing service. */
function platformStage(entry: HostSurfaceRegistration, contribution: UiPageContribution, rendered: DeclaredStageOptions["rendered"]) {
  const owner = entry.manifest.plugin_uuid, { contribution_id } = contribution.descriptor;
  const surfaces: Array<Pick<UiRenderRequest, "contribution_id" | "surface">> = [];
  const main: string[] = [];
  for (const descriptor of stageSurfaceDescriptors(entry.manifest, contribution)) {
    const surface = descriptor.surface_id;
    if (rendered.some(item => item.contribution_id === contribution_id && item.surface === surface)) continue;
    surfaces.push({ contribution_id, surface });
    const body = renderWorkbenchContribution(contribution_id, surface, { primitives: { text: uiText } });
    if (!body.trim()) continue;
    main.push(renderPlatformFrameSurface({
      id: owner, pluginId: owner, help: entry.manifest.ui.help,
      title: drawCatalogText(entry.manifest, resolve => pluginNameWords(entry.manifest, resolve).name),
    }, body));
  }
  return { html: main.join(""), surfaces, page: undefined };
}

/** Compose the platform's panes and catalog-only previews. A live project supplies its own bound frames. */
export function renderDeclaredStages(options: DeclaredStageOptions) {
  const shown = new Set(options.enabled), refused = new Set(options.unavailable);
  let page: RenderedStagePage | undefined;
  const surfaces: Array<Pick<UiRenderRequest, "contribution_id" | "surface">> = [];
  const html = WORKBENCH_SURFACE_CATALOG.flatMap(entry => {
    const id = entry.manifest.plugin_uuid, platform = HOST_FRAMED_SURFACES.includes(entry);
    if (refused.has(id) || !(platform ? options.hostSurfaces : shown.has(id))) return [];
    const contributionId = declaredStageContributionId(entry);
    if (!contributionId) return [];
    const contribution = entry.workbench.contributions.find(item => item.descriptor.contribution_id === contributionId)!;
    const result = platform ? platformStage(entry, contribution, options.rendered)
      : renderStagePage(entry.manifest, contribution, { ...options, hasClient: Boolean(entry.workbench.clientFactory) });
    if (result.page) page = result.page;
    surfaces.push(...result.surfaces);
    return result.html ? [result.html] : [];
  });
  return { html, surfaces, ...(page ? { page } : {}) };
}
