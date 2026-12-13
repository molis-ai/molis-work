import type { ProjectPluginId } from "@molis-ai/molis-work-contracts/modules/projects";
import { directoryRegistry as registryFor, placedDirectoryViews, stageOnlyDirectoryViews, type DirectoryRegistry, type PlacedDirectoryView, type UiPlacedView } from "@molis-ai/molis-work-ui-host";
import { browserSiteDeclarations, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiViewGroup, UiViewRail } from "@molis-ai/molis-work-contracts/platform/ui";
import type { BuiltinPluginEntry } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { BUILTIN_PLUGIN_CATALOG } from "./builtin-plugins.js";
import { HOST_FRAMED_SURFACES, SHIPPED_WORKBENCH_PARTS } from "./host-surfaces.js";
export type { BuiltinPluginEntry } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { PLATFORM_NAVIGATION, platformNavigationLabel } from "./platform-surfaces.js";
import { projectDirectoryWords } from "@molis-ai/molis-work-ui-host";
import { sanitizePluginDirectory, type PluginDirectory, type PluginDirectoryEntry } from "./plugin-directory.js";
import { drawCatalogText } from "./plugin-text.js";
export { BUILTIN_PLUGIN_CATALOG } from "./builtin-plugins.js";

export interface PluginMarketCard {
  readonly id: ProjectPluginId;
  readonly surface: string;
  readonly label: string;
  readonly glyph: string;
  readonly icon_svg_data_uri?: string;
  readonly copy: string;
  /** Websites the Plugin says it uses in the side panel browser (its `surface:browser` declaration), shown before adding. */
  readonly sites: readonly string[];
}

/** The shell keys of the plugins that are a way to extend the workbench (a navigator view with `rail: "extend"`), kept out of the list of tools. */
export function extendPluginIds(directory: PluginDirectory = builtinPluginDirectory()): ReadonlySet<string> {
  return new Set(directory.filter(entry => entry.ui.views.some(view => view.slot === "navigator" && view.rail === "extend")).map(entry => entry.plugin_id));
}

export interface RailEntry {
  id: ProjectPluginId;
  surface: string;
  label: string;
  glyph: string;
  icon_svg_data_uri?: string;
  /** The rail group the plugin's view names (W5-06 2b); null is 更多. */
  group: UiViewGroup | null;
  /** The view's place in the rail apart from its group: `core` (initial pinned seed) or `extend` (a way to extend the workbench); null is an ordinary tool. */
  rail: UiViewRail | null;
  /** True only for the platform's own non-plugin navigation pages (`artifacts`, `sessions`), which are not project plugin members. */
  platform?: true;
}

/** A kind a person can make new from a Goal, as the plugin's view declares it (`creates`). */
export interface PluginCreatableKind {
  /** The plugin (its Manifest `plugin_id`) whose words translate `title`: the text is its own, whoever published it. */
  readonly plugin_id: string;
  /** The plugin's create station, which `placement.create` calls. */
  readonly station: string;
  /** The kind's name; a new one is called 未命名 followed by it. */
  readonly title: string;
  readonly label?: string;
}

function entryFor(projectPluginId: ProjectPluginId): BuiltinPluginEntry | undefined {
  return BUILTIN_PLUGIN_CATALOG.find((entry) => entry.manifest.plugin_uuid === projectPluginId);
}

function buildDirectory(words: (manifest: PluginManifest) => Pick<PluginDirectoryEntry, "name" | "summary" | "uses" | "ui">): PluginDirectory {
  return BUILTIN_PLUGIN_CATALOG.map(entry => ({ plugin_id: entry.manifest.plugin_uuid, ...words(entry.manifest) }));
}

/**
 * The platform's own framed surfaces (the studio, 47-1 C) as directory entries, read only for what names, marks and colours
 * their tab; they are never in the rail, the market, settings or a project's plugin list.
 */
export function hostSurfaceDirectory(): PluginDirectory {
  return HOST_FRAMED_SURFACES.map(entry => ({ plugin_id: entry.manifest.plugin_uuid,
    ...drawCatalogText(entry.manifest, resolve => projectDirectoryWords(entry.manifest, resolve)) }));
}

function hostSurfacePlacement(): PluginDirectory {
  return HOST_FRAMED_SURFACES.map(entry => ({ plugin_id: entry.manifest.plugin_uuid, ...projectDirectoryWords(entry.manifest) }));
}

/** The tab entries of the platform's own surfaces, from their own declarations (the same rule a plugin's tab follows). */
const hostSurfaceTabs = (surfaces: PluginDirectory): RailEntry[] =>
  navigationEntries(surfaces.map(entry => entry.plugin_id), surfaces).filter(entry => surfaces.some(surface => surface.plugin_id === entry.id));

/**
 * The platform's own surfaces' navigation entries in the page's language: their name, glyph and place as their declarations give them.
 */
export function hostSurfaceEntries(): RailEntry[] {
  return hostSurfaceTabs(hostSurfaceDirectory());
}

/**
 * The built-in catalog as a directory: what the market lists, and what a page drawn with no Runtime (the spec board, a fixture)
 * is drawn from. A page drawn by the Host is drawn from `pluginDirectoryFor` instead.
 */
export function builtinPluginDirectory(): PluginDirectory {
  return buildDirectory(manifest => drawCatalogText(manifest, resolve => projectDirectoryWords(manifest, resolve)));
}

/**
 * The directory a page is drawn with (W5-06 余项 2): the declarations of the plugins the Host's Runtimes run, and the market's for a
 * built-in none runs in this project (it stays one to add). Without a Host-supplied directory, fixtures use the built-in catalog. What a
 * Runtime supplied is text from the plugin's publisher: it is sanitized here, the one place the shell takes it in.
 */
export function pluginDirectoryFor(running?: PluginDirectory): PluginDirectory {
  return running ? sanitizePluginDirectory(running) : builtinPluginDirectory();
}

function railEntry({ id, entry, view }: PlacedDirectoryView): RailEntry {
  return { id: entry.plugin_id, surface: id, label: view.slot === "stage" ? entry.name : view.title, glyph: view.icon ?? "package",
    ...(view.icon_svg_data_uri ? { icon_svg_data_uri: view.icon_svg_data_uri } : {}),
    // The group the view declares (W5-06 2b); `personal` is the 计划与整理 group, a view's own placement, not a mark of the person's plugins.
    group: view.group ?? null,
    rail: view.rail ?? null };
}

function railFrom(registry: DirectoryRegistry): RailEntry[] {
  const placed = placedDirectoryViews(registry, "navigator");
  const orders = placed.map(({ view }) => view.order);
  const entries = placed.map(railEntry);
  // The platform's own pages take their declared place among the plugins' (one registration, platform-surfaces.ts).
  for (const { id, glyph, group, order } of PLATFORM_NAVIGATION) {
    // After the plugins' views of the same order: a page of the platform's never takes a place by comparing identities.
    const at = orders.findIndex(item => item > order);
    const pos = at < 0 ? entries.length : at;
    orders.splice(pos, 0, order);
    entries.splice(pos, 0, { id, surface: id, label: platformNavigationLabel(id), glyph, group, rail: null, platform: true });
  }

  // Installed plugins with only a stage open there; a directory or island view already represents its plugin (ui-host's one rule).
  entries.push(...stageOnlyDirectoryViews(registry).map(railEntry));
  return entries;
}

/** Platform navigation and the enabled Plugins' views, in their declared order. Platform entries are never project members. */
export function railEntries(enabled: readonly ProjectPluginId[], directory: PluginDirectory = builtinPluginDirectory()): RailEntry[] {
  return railFrom(registryFor(directory, enabled));
}

/** Personal island entries above the project card. */
export function islandEntries(enabled: readonly ProjectPluginId[], directory: PluginDirectory = builtinPluginDirectory()): RailEntry[] {
  return placedDirectoryViews(registryFor(directory, enabled), "island").map(railEntry);
}

function navigationEntries(enabled: readonly ProjectPluginId[], directory: PluginDirectory): RailEntry[] {
  const registry = registryFor(directory, enabled);
  return [...railFrom(registry), ...placedDirectoryViews(registry, "island").map(railEntry)];
}

function launchViews(enabled: readonly ProjectPluginId[], directory: PluginDirectory): PlacedDirectoryView[] {
  const registry = registryFor(directory, enabled);
  return [...placedDirectoryViews(registry, "navigator"), ...placedDirectoryViews(registry, "island")];
}

/**
 * What can be made new from a Goal with the enabled plugins (their views' `creates`; W5-06 2b, BL-387): the directory views by
 * their `order`, then the islands. Not the rail's order, which puts the islands first.
 */
export function creatableKinds(enabled: readonly ProjectPluginId[], directory: PluginDirectory = builtinPluginDirectory()): PluginCreatableKind[] {
  return launchViews(enabled, directory)
    .flatMap(({ entry, view }) => {
      const create = entry.ui.views.find(item => item.view_id === view.view_id)?.creates;
      return create ? [{ plugin_id: entry.plugin_id, ...create }] : [];
    });
}

/**
 * Where opening a plugin lands (specs/context-program §21.6, W2'-2): `?openPlugin=`, a search hit's `open.surface` and an
 * opener's plugin name say which plugin, never where. A plugin whose UI has a work-area surface (main or directory) opens
 * there, as it always has, even when it also has a side view; one whose only place is a side view opens that tab of the
 * side panel. The answer is the side tab (`plugin:<plugin>/<view>`) of each plugin that opens in the panel.
 */
interface PlacedPluginDeclarations {
  readonly manifest: { readonly plugin_uuid: string; readonly ui: { readonly views?: readonly { readonly view_id: string; readonly slot: string; readonly opens_items?: boolean }[] } };
  readonly workbench?: { readonly contributions: readonly { readonly descriptor: { readonly surfaces?: readonly { readonly target_slot_id: string }[] } }[] };
}
/**
 * Whether a plugin has a place in the work area: its Manifest declares a `navigator` or `stage` view (every built-in with a main or
 * directory surface does, and a plugin installed at run time has only its Manifest), or a built-in's client registration has such a
 * surface.
 */
function hasWorkAreaPlace(entry: PlacedPluginDeclarations): boolean {
  return entry.manifest.ui.views?.some((view) => view.slot === "navigator" || view.slot === "stage") === true
    || (entry.workbench?.contributions ?? []).flatMap((contribution) => contribution.descriptor.surfaces ?? [])
      .some((surface) => surface.target_slot_id === "workbench.main" || surface.target_slot_id === "workbench.directory");
}

export function sideOpenedPlugins(entries: readonly PlacedPluginDeclarations[] = SHIPPED_WORKBENCH_PARTS): Record<string, string> {
  const placed: Record<string, string> = {};
  for (const entry of entries) {
    if (hasWorkAreaPlace(entry)) continue;
    const side = entry.manifest.ui.views?.find((view) => view.slot === "side");
    if (side) placed[entry.manifest.plugin_uuid] = `plugin:${entry.manifest.plugin_uuid}/${side.view_id}`;
  }
  return placed;
}

/**
 * Where an open that names an item lands (context-program §21.6): a plugin that also has a work-area place, and declares a side
 * view with \`opens_items\`, takes such an open there first. Plugins whose only place is the side are in \`sideOpenedPlugins\`.
 */
export function sideOpenedItemPlugins(entries: readonly PlacedPluginDeclarations[] = SHIPPED_WORKBENCH_PARTS): Record<string, string> {
  const sideOnly = sideOpenedPlugins(entries), placed: Record<string, string> = {};
  for (const entry of entries) {
    if (Object.hasOwn(sideOnly, entry.manifest.plugin_uuid)) continue;
    const side = entry.manifest.ui.views?.find((view) => view.slot === "side" && view.opens_items === true);
    if (side) placed[entry.manifest.plugin_uuid] = `plugin:${entry.manifest.plugin_uuid}/${side.view_id}`;
  }
  return placed;
}

/**
 * The runtime directory as the two rules above read it: what each Manifest declares there, and for a built-in its client
 * registration's surfaces. A plugin installed at run time is placed by its Manifest alone, as a built-in one would be.
 */
function directoryPlacements(directory: PluginDirectory): PlacedPluginDeclarations[] {
  return directory.map((entry) => {
    const builtin = SHIPPED_WORKBENCH_PARTS.find((candidate) => candidate.manifest.plugin_uuid === entry.plugin_id);
    return { manifest: { plugin_uuid: entry.plugin_id, ui: { views: entry.ui.views } }, ...(builtin ? { workbench: builtin.workbench } : {}) };
  });
}

/** Where opening each plugin of the runtime directory lands in the side panel: the page's tab workspace reads these, not the built-in catalog. */
export function sidePlaces(directory: PluginDirectory): { readonly side: Record<string, string>; readonly items: Record<string, string> } {
  // The platform's own surfaces (Shelf, 44B) are in no plugin directory, but a link that names one still opens it where it is declared.
  const surfaces = hostSurfacePlacement().filter(surface => !directory.some(entry => entry.plugin_id === surface.plugin_id));
  const placements = directoryPlacements([...directory, ...surfaces]);
  return { side: sideOpenedPlugins(placements), items: sideOpenedItemPlugins(placements) };
}

/** Side panel tabs the enabled plugins declare (`slot: "side"`), in Manifest order; the Host serves each one's document. */
export function sideEntries(enabled: readonly ProjectPluginId[], directory: PluginDirectory = builtinPluginDirectory()): UiPlacedView[] {
  return registryFor(directory, enabled).slot("side");
}

/** Settings pages for the enabled set, in Manifest order. */
export function settingsEntries(enabled: readonly ProjectPluginId[], directory: PluginDirectory = builtinPluginDirectory()): UiPlacedView[] {
  // The platform's own surfaces (Shelf, 44B) are in no plugin directory and in every project: their settings pages always count, after
  // the plugins' (never placed among them by comparing identities).
  const surfaces = hostSurfaceDirectory().filter(surface => !directory.some(entry => entry.plugin_id === surface.plugin_id));
  return [...registryFor(directory, enabled).slot("settings"), ...registryFor(surfaces, surfaces.map(surface => surface.plugin_id)).slot("settings")];
}

export function manifestFor(projectPluginId: ProjectPluginId): PluginManifest | undefined {
  return entryFor(projectPluginId)?.manifest;
}

function declaredSitesFor(entry: PluginDirectory[number], builtinManifest: PluginManifest | undefined): readonly string[] {
  const runtimeSites = (entry as { readonly browser_sites?: unknown; readonly sites?: unknown }).browser_sites
    ?? (entry as { readonly sites?: unknown }).sites;
  if (Array.isArray(runtimeSites)) {
    const clean: string[] = [];
    for (const item of runtimeSites) {
      if (typeof item !== "string") continue;
      try {
        const parsed = new URL(item);
        if ((parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.origin === item && !clean.includes(item)) clean.push(item);
      } catch { /* ignore malformed origin */ }
    }
    return clean;
  }
  return builtinManifest ? browserSiteDeclarations(builtinManifest) : [];
}

/**
 * The market's cards, drawn from the page's directory (W5-02 B1).
 */
export function pluginMarketCards(directory: PluginDirectory = builtinPluginDirectory()): readonly PluginMarketCard[] {
  const builtinById = new Map(BUILTIN_PLUGIN_CATALOG.map(entry => [entry.manifest.plugin_uuid, entry.manifest]));
  return directory.flatMap((listed) => {
    if (!listed.summary) return [];
    // A plugin whose page lives only in settings (角色) is part of the settings, not something a project adds or
    // removes: it stays out of the market (decision 2026-10-01, specs/post-merge-review §9).
    const nav = listed.ui.views.find((view) => view.slot === "navigator" || view.slot === "island")
      ?? listed.ui.views.find((view) => view.slot === "stage");
    if (!nav) return [];
    const svgIcon = !nav.icon ? (nav.icon_svg_data_uri ?? (!listed.ui.icon ? listed.ui.icon_svg_data_uri : undefined)) : undefined;
    const builtinManifest = builtinById.get(listed.plugin_id);
    return [{
      id: listed.plugin_id,
      surface: listed.plugin_id,
      label: nav.slot === "stage" ? listed.name : nav.title,
      glyph: nav.icon ?? listed.ui.icon ?? "package",
      ...(svgIcon ? { icon_svg_data_uri: svgIcon } : {}),
      copy: listed.summary,
      sites: declaredSitesFor(listed, builtinManifest),
    }];
  });
}

/** One sentence per plugin (the market summary) for the page heading's description line, keyed by work surface; a plugin of `directory` that opens in the side panel has none (`sidePlaces`). */
export function pluginStageSummaries(directory: PluginDirectory = builtinPluginDirectory()): Record<string, { readonly plugin_id: string; readonly summary: string }> {
  const { side } = sidePlaces(directory);
  return Object.fromEntries(directory.flatMap(entry => entry.summary && !Object.hasOwn(side, entry.plugin_id)
    ? [[entry.plugin_id, { plugin_id: entry.plugin_id, summary: entry.summary }]] : []));
}

/** The rail and island titles of a directory's plugins; the Host passes its own (`builtinMarketDirectory`), a page drawn without one uses the catalog's. */
export function pluginTabTitles(market: PluginDirectory = builtinPluginDirectory()): Record<string, string> {
  const enabled = market.map((entry) => entry.plugin_id);
  const hosted = hostSurfaceDirectory().filter(surface => !enabled.includes(surface.plugin_id));
  return Object.fromEntries([
    ...[...market, ...hosted].map(entry => [entry.plugin_id, entry.name]),
    ...[...navigationEntries(enabled, market), ...hostSurfaceTabs(hosted)].map(entry => [entry.surface, entry.label]),
  ]);
}
