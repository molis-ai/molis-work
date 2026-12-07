import { pluginRouteBase, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { HostSurfaceRegistration, PluginWorkbenchRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import {
  declaresOwner,
  ownedContribution,
  type OwnedUiContribution,
  type PluginFrameStyleFeature,
  type UiRecordRowDeclaration,
} from "@molis-ai/molis-work-contracts/platform/ui";
import { PLATFORM_SURFACES, type PlatformSurface } from "@molis-ai/molis-work-ui-host";
import { BUILTIN_PLUGIN_CATALOG } from "./builtin-plugins.js";
import { WORKBENCH_SURFACE_CATALOG } from "./host-surfaces.js";
import { drawCatalogText } from "./plugin-text.js";
import {
  CODING_BASICS_STYLES,
  COMPOSER_STYLES,
  CONTEXT_TOOLBAR_STYLES,
  FILE_LIST_STYLES,
  INPUT_RECEIPTS_STYLES,
  INTERACTION_STYLES,
  KEEP_EDITS_STYLES,
  PRESENTATION_FORM_STYLES,
  SETTINGS_DOCUMENT_STYLES,
  SOURCE_LADDER_STYLES,
} from "@molis-ai/molis-work-design-system";
import { ARTIFACT_EMBED_STYLES } from "./artifact-ui.js";
import { TREE_DOCUMENT_STYLES } from "./styles/base.js";
import { COMPANION_PANEL_STYLES } from "./styles/companion-panels.js";
import { DETAIL_READING_STYLES } from "./styles/detail-reading.js";
import { FOCUS_SECTION_STYLES } from "./styles/focus-sections.js";
import { MORE_STYLES } from "./styles/workbench.js";
import { PLACEMENT_LINKED_STYLES } from "./styles/placement.js";
import { SURFACE_LANGUAGE_STYLES } from "./styles/surface-language.js";

/** Row selector & dataset key consumed by the plugin frame bridge (derived from `manifest.ui.search_row` / `record_row`). */
export interface PluginSearchRow { readonly selector: string; readonly idDataset: string }

function toSearchRow(row: UiRecordRowDeclaration | undefined): PluginSearchRow | undefined {
  return row ? { selector: row.selector, idDataset: row.id_dataset } : undefined;
}

export interface BuiltinPluginWorkbenchPack extends Omit<PluginWorkbenchRegistration, "order" | "contributions"> {
  readonly project_plugin_id: string;
  readonly plugin_uuid?: string;
  /** The contributions as the platform registers them: each owned by the plugin its catalog entry's Manifest names (PG-098), never by what the contribution says. */
  readonly contributions: readonly OwnedUiContribution[];
  /** Embedded companion bundle URLs derived solely from `manifest.ui.embedded_plugins`. */
  readonly clientAssets?: readonly string[];
  /** Embedded companion stylesheet ids derived solely from `manifest.ui.embedded_plugins`. */
  readonly stylesheetUses?: readonly string[];
  /** Specialized platform feature sheets declared in `manifest.ui.style_features`. */
  readonly styleFeatures?: readonly PluginFrameStyleFeature[];
  /** Derived from `manifest.ui.search_row`. */
  readonly searchRow?: PluginSearchRow;
  /** Derived from `manifest.ui.record_row`. */
  readonly recordRow?: PluginSearchRow;
}

type Registered = PluginWorkbenchRegistration & { readonly project_plugin_id: string };

/** Where a plugin's client bundle is served; a page loads it before it mounts the client. */
const bundleUrl = (id: string): string => `/assets/molis-work-plugins/${encodeURIComponent(id)}.js`;

/**
 * Embeddable companion plugins declared in `manifest.ui.embedded_plugins` whose views opt in with `embeddable: true`:
 * each companion ships a bundle of its own, which the page loads beside this plugin's; its factory reaches the caller as
 * `host.clients[<plugin_uuid>]` and mounts on the ports this plugin gives it, as the plugin it belongs to.
 */
function embeddedClients(manifest: PluginManifest, catalog: readonly HostSurfaceRegistration[]): readonly HostSurfaceRegistration[] {
  const ids = manifest.ui.embedded_plugins;
  if (!ids?.length) return [];
  return ids.flatMap(uuid => {
    const target = catalog.find(entry => entry.manifest.plugin_uuid === uuid);
    if (!target || !target.manifest.ui.views?.some(view => view.embeddable === true)) return [];
    return [target];
  });
}

function withUsedClients(user: Registered, factory: string, embedded: readonly HostSurfaceRegistration[]): string {
  const used = embedded.map(target => {
    if (!target.workbench?.clientFactory) throw new Error(`${user.project_plugin_id} embeds ${target.project_plugin_id}, which has no clientFactory`);
    const bundleKey = JSON.stringify(target.project_plugin_id), plugin = JSON.stringify(target.manifest.plugin_uuid), base = JSON.stringify(pluginRouteBase(target.manifest.plugin_uuid));
    return `${plugin}: ports => globalThis.molisWorkbenchPluginFactories[${bundleKey}]({ ...host, ...ports, pluginId: ${plugin}, pluginRoute: path => host.route(${base} + path) })`;
  });
  return `(host) => (${factory})({ ...host, clients: { ${used.join(", ")} } })`;
}

/**
 * Derive the registered UI and assets from the same entries used by the Host catalog. The shipped catalog's packs also carry the
 * platform's own framed surfaces (the studio, 47-1 C): drawn and served like a plugin's page, listed nowhere a plugin is.
 */
export function pluginWorkbenchPacks(catalog: readonly HostSurfaceRegistration[] = BUILTIN_PLUGIN_CATALOG): BuiltinPluginWorkbenchPack[] {
  const shipped = catalog === BUILTIN_PLUGIN_CATALOG || catalog === WORKBENCH_SURFACE_CATALOG;
  if (shipped) catalog = WORKBENCH_SURFACE_CATALOG;
  const owners = new Map(catalog.map(entry => [entry.project_plugin_id, entry.manifest]));
  return catalog.flatMap(entry => entry.workbench ? [{ project_plugin_id: entry.project_plugin_id, ...entry.workbench }] : [])
    .sort((a, b) => a.order - b.order)
    .map((registered) => {
      const { order: _order, ...rest } = registered;
      const manifest = owners.get(registered.project_plugin_id)!;
      const embedded = embeddedClients(manifest, catalog);
      const embeddedIds = embedded.map(target => target.project_plugin_id);
      const searchRow = toSearchRow(manifest.ui.search_row);
      const recordRow = toSearchRow(manifest.ui.record_row);
      const styleFeatures = manifest.ui.style_features?.length ? manifest.ui.style_features : undefined;
      const pack = {
        ...rest,
        ...(embeddedIds.length > 0 ? { stylesheetUses: embeddedIds } : {}),
        ...(styleFeatures ? { styleFeatures } : {}),
        ...(searchRow ? { searchRow } : {}),
        ...(recordRow ? { recordRow } : {}),
      };
      const factory = registered.clientFactory;
      if (factory === undefined) return pack;
      const assets = embeddedIds.map(bundleUrl);
      return {
        ...pack,
        ...(assets.length > 0 ? { clientAssets: assets } : {}),
        clientFactory: embedded.length > 0 ? withUsedClients(registered, factory, embedded) : factory,
      };
    })
    .map(pack => ({ ...pack, plugin_uuid: owners.get(pack.project_plugin_id)!.plugin_uuid, contributions: pack.contributions.map(contribution => {
      // The platform fills the owner from the Manifest; a contribution that writes one is refused, as the Runtime and `ui:register` refuse it, never overwritten.
      if (declaresOwner(contribution.descriptor)) {
        throw new Error(`${pack.project_plugin_id} 的贡献 ${contribution.descriptor.contribution_id} 自己写了插件身份；插件身份由平台按 Manifest 填写，请删掉 plugin_id`);
      }
      const manifest = owners.get(pack.project_plugin_id)!;
      const owned = ownedContribution(contribution, manifest.plugin_uuid);
      // Only the canonical catalog can enter the Host's bound packaged text scope.
      return shipped ? { ...owned, render: request => drawCatalogText(manifest, () => owned.render(request)) } : owned;
    }) }));
}
export const BUILTIN_PLUGIN_WORKBENCH: readonly BuiltinPluginWorkbenchPack[] = pluginWorkbenchPacks();

/** A framed plugin's own raw stylesheet (`/assets/molis-work-plugins/<id>.css`), or null when it declares none. */
export function pluginOnDemandStylesheet(id: string, packs: readonly BuiltinPluginWorkbenchPack[] = BUILTIN_PLUGIN_WORKBENCH): string | null {
  const pack = packs.find(candidate => candidate.project_plugin_id === id);
  return pack?.stylesheet || null;
}

/**
 * Declarative specialized feature sheets opted in by any framed plugin via `manifest.ui.style_features` (PEQ, 102-1, 113-B1).
 * Core SDK UI primitives (`mw-label`, `mw-number`, `mw-severity-grid`, `mw-calendar`, `mw-sidebar`/`mw-frame`, `mw-diff`, `.tok-*`)
 * live in `molis-work-plugin-base.css` for all plugins; no plugin IDs are hardcoded here.
 */
const FRAME_STYLE_FEATURES: Readonly<Record<PluginFrameStyleFeature, string>> = {
  "artifact-embed": `${ARTIFACT_EMBED_STYLES}${PLACEMENT_LINKED_STYLES}`,
  "coding-basics": `${CODING_BASICS_STYLES}${FILE_LIST_STYLES}`,
  "coding-companions": COMPANION_PANEL_STYLES,
  composer: COMPOSER_STYLES,
  "context-toolbar": CONTEXT_TOOLBAR_STYLES,
  "detail-reading": DETAIL_READING_STYLES,
  "document-dialogs": MORE_STYLES + "\n" + SURFACE_LANGUAGE_STYLES,
  "focus-sections": FOCUS_SECTION_STYLES,
  "input-receipts": INPUT_RECEIPTS_STYLES,
  interaction: INTERACTION_STYLES,
  "keep-edits": KEEP_EDITS_STYLES,
  "presentation-form": PRESENTATION_FORM_STYLES,
  "settings-document": SETTINGS_DOCUMENT_STYLES,
  "source-ladder": SOURCE_LADDER_STYLES,
  "tree-document": TREE_DOCUMENT_STYLES,
};

const FEATURE_SHEET_PREFIX = "feature-";

/**
 * Full stylesheet served at `/assets/molis-work-plugins/<id>.css` for opaque plugin frames (102-1, 113-B1).
 * Built-in plugins receive their `manifest.ui.style_features` prepended to their own `stylesheet`;
 * installed and Plugin Studio plugins declaring `manifest.ui.style_features` fetch `/assets/molis-work-plugins/feature-<name>.css` directly.
 * Zero plugin CSS is ever injected into `molis-work-workbench.css` or `molis-work-settings.css`.
 */
export function pluginFrameServedStylesheet(id: string, packs: readonly BuiltinPluginWorkbenchPack[] = BUILTIN_PLUGIN_WORKBENCH): string | null {
  if (id.startsWith(FEATURE_SHEET_PREFIX)) {
    const feature = id.slice(FEATURE_SHEET_PREFIX.length);
    if (Object.hasOwn(FRAME_STYLE_FEATURES, feature)) return FRAME_STYLE_FEATURES[feature as PluginFrameStyleFeature];
    return null;
  }
  const pack = packs.find(candidate => candidate.project_plugin_id === id);
  if (!pack) return null;
  const extra = (pack.styleFeatures ?? []).map(feature => FRAME_STYLE_FEATURES[feature] ?? "").join("");
  const own = pack.stylesheet ?? "";
  if (!own && !extra) return null;
  return `${extra}${own}`;
}

/** The sheets a plugin's frame links: its own, then those of the embedded companion plugins it declares in `manifest.ui.embedded_plugins`. */
function framedStyles(pack: BuiltinPluginWorkbenchPack, packs: readonly BuiltinPluginWorkbenchPack[]): string[] {
  return [...new Set([pack.project_plugin_id, ...(pack.stylesheetUses ?? [])])].filter(id => pluginFrameServedStylesheet(id, packs) !== null);
}

/** The links a plugin's settings page needs beside the host's own settings sheet: the sheets its frame would link (PG-070). */
export function pluginSettingsStyleLinks(contributionId: string, packs: readonly BuiltinPluginWorkbenchPack[] = BUILTIN_PLUGIN_WORKBENCH): string {
  const pack = packs.find(candidate => candidate.contributions.some(contribution => contribution.descriptor.contribution_id === contributionId));
  if (!pack) return "";
  return framedStyles(pack, packs).map(id => `<link rel="stylesheet" href="/assets/molis-work-plugins/${encodeURIComponent(id)}.css">`).join("");
}

export function pluginSearchRows(packs: readonly BuiltinPluginWorkbenchPack[] = BUILTIN_PLUGIN_WORKBENCH): Array<[string, string, string]> {
  return packs.flatMap((pack) => pack.searchRow
    ? [[pack.project_plugin_id, pack.searchRow.selector, pack.searchRow.idDataset] as [string, string, string]]
    : []);
}

/** The rows a record opens from on a plugin's page where they differ from its search row; the page falls back to that. */
export function pluginRecordRows(packs: readonly BuiltinPluginWorkbenchPack[] = BUILTIN_PLUGIN_WORKBENCH): Array<[string, string, string]> {
  return packs.flatMap((pack) => pack.recordRow
    ? [[pack.project_plugin_id, pack.recordRow.selector, pack.recordRow.idDataset] as [string, string, string]]
    : []);
}

/** A surface's client: the bundle that carries its factory and what it prepares first (the bundles of the clients it embeds among them). */
export interface PluginSurfaceClient { readonly id: string; readonly plugin_id: string; readonly bundle: string; readonly assets: readonly string[]; readonly styles: readonly string[]; readonly factory: string; readonly searchRow?: PluginSearchRow; readonly recordRow?: PluginSearchRow; readonly pageRoutes?: readonly string[]; readonly fragmentRoutes?: readonly string[] }

const catalogEntryOf = (catalog: readonly HostSurfaceRegistration[], projectPluginId: string): HostSurfaceRegistration | undefined =>
  catalog.find(entry => entry.project_plugin_id === projectPluginId);

/** Every surface with a client, each pointing at the one bundle that serves it. */
export function pluginSurfaceClients(packs: readonly BuiltinPluginWorkbenchPack[] = BUILTIN_PLUGIN_WORKBENCH, catalog: readonly HostSurfaceRegistration[] = WORKBENCH_SURFACE_CATALOG): PluginSurfaceClient[] {
  return packs.flatMap((pack) => {
    if (!pack.clientFactory) return [];
    const entry = catalogEntryOf(catalog, pack.project_plugin_id);
    const routes = entry?.manifest.ui.page_routes ?? [];
    const pageRoutes = routes.filter(r => !r.kind || r.kind === "page").map(r => r.path);
    const fragmentRoutes = routes.filter(r => r.kind === "fragment" || r.kind === "refresh_document").map(r => r.path);
    return [{
      id: pack.project_plugin_id,
      plugin_id: entry?.manifest.plugin_uuid ?? "",
      bundle: pack.project_plugin_id,
      assets: pack.clientAssets ?? [],
      styles: framedStyles(pack, packs),
      factory: pack.clientFactory,
      searchRow: pack.searchRow,
      recordRow: pack.recordRow,
      ...(pageRoutes.length ? { pageRoutes } : {}),
      ...(fragmentRoutes.length ? { fragmentRoutes } : {}),
    }];
  });
}

/** The platform's own pages mounted on first show beside the plugins' (`on_show`; 角色 is a settings page with a loader of its own). */
const HOST_SURFACE_CLIENTS: readonly Pick<PluginSurfaceClient, "id" | "bundle" | "assets">[] = PLATFORM_SURFACES.flatMap((surface: PlatformSurface) =>
  surface.client?.on_show ? [{ id: surface.id, bundle: surface.id, assets: [] }] : []);

/** Every surface the deferred loader mounts on first show: the plugins' and the Host's own. */
export function deferredSurfaceClients(): (Pick<PluginSurfaceClient, "id" | "bundle" | "assets"> & Partial<Pick<PluginSurfaceClient, "plugin_id" | "styles" | "searchRow" | "recordRow" | "pageRoutes" | "fragmentRoutes">>)[] {
  return [...pluginSurfaceClients(), ...HOST_SURFACE_CLIENTS];
}

/** Fixed-build client assets derived from the same registration as styles and UI: one per bundle. */
export function pluginWorkbenchClientAsset(id: string): string | null {
  const pack = BUILTIN_PLUGIN_WORKBENCH.find(pack => pack.project_plugin_id === id);
  return pack?.clientFactory ? `globalThis.molisWorkbenchPluginFactories ||= {}; globalThis.molisWorkbenchPluginFactories[${JSON.stringify(id)}] = ${pack.clientFactory};` : null;
}
