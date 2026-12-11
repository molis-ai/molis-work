import type { HostSurfaceRegistration, PluginWorkbenchRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import {
  declaresOwner,
  ownedContribution,
  type OwnedUiContribution,
  type PluginFrameStyleFeature,
  type UiRecordRowDeclaration,
} from "@molis-ai/molis-work-contracts/platform/ui";
import { PLATFORM_SURFACES, type PlatformSurface } from "@molis-ai/molis-work-ui-host";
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
  /** Specialized platform feature sheets declared in `manifest.ui.style_features`. */
  readonly styleFeatures?: readonly PluginFrameStyleFeature[];
  /** Derived from `manifest.ui.search_row`. */
  readonly searchRow?: PluginSearchRow;
  /** Derived from `manifest.ui.record_row`. */
  readonly recordRow?: PluginSearchRow;
}

const SHIPPED_REGISTRATIONS: ReadonlySet<HostSurfaceRegistration> = new Set(WORKBENCH_SURFACE_CATALOG);

/**
 * Derive the registered UI and assets from the same entries used by the Host catalog. The shipped list (the default) carries the built-in
 * plugins and the platform's own framed surfaces (the studio, 47-1 C): drawn and served like a plugin's page, listed nowhere a plugin is.
 */

export function pluginWorkbenchPacks(catalog: readonly HostSurfaceRegistration[] = WORKBENCH_SURFACE_CATALOG): BuiltinPluginWorkbenchPack[] {
  const owners = new Map(catalog.map(entry => [entry.project_plugin_id, entry.manifest]));
  // Only a shipped registration (a built-in plugin or a platform surface) can enter the Host's bound packaged text scope.
  const shipped = new Set(catalog.filter(entry => SHIPPED_REGISTRATIONS.has(entry)).map(entry => entry.project_plugin_id));
  return catalog.flatMap(entry => entry.workbench ? [{ project_plugin_id: entry.project_plugin_id, ...entry.workbench }] : [])
    .sort((a, b) => a.order - b.order)
    .map((registered) => {
      const { order: _order, ...rest } = registered;
      const manifest = owners.get(registered.project_plugin_id)!;
      const searchRow = toSearchRow(manifest.ui.search_row);
      const recordRow = toSearchRow(manifest.ui.record_row);
      const styleFeatures = manifest.ui.style_features?.length ? manifest.ui.style_features : undefined;
      return {
        ...rest,
        ...(styleFeatures ? { styleFeatures } : {}),
        ...(searchRow ? { searchRow } : {}),
        ...(recordRow ? { recordRow } : {}),
      };
    })
    .map(pack => ({ ...pack, plugin_uuid: owners.get(pack.project_plugin_id)!.plugin_uuid, contributions: pack.contributions.map(contribution => {
      // The platform fills the owner from the Manifest; a contribution that writes one is refused, as the Runtime and `ui:register` refuse it, never overwritten.
      if (declaresOwner(contribution.descriptor)) {
        throw new Error(`${pack.project_plugin_id}: contribution ${contribution.descriptor.contribution_id} names its own plugin_id; the platform fills it from the Manifest, so remove plugin_id`);
      }
      const manifest = owners.get(pack.project_plugin_id)!;
      const owned = ownedContribution(contribution, manifest.plugin_uuid);
      return shipped.has(pack.project_plugin_id) ? { ...owned, render: request => drawCatalogText(manifest, () => owned.render(request)) } : owned;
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

/** The sheet a plugin's frame links: strictly its own stylesheet, never another plugin's (C-10 frame isolation). */
function framedStyles(pack: BuiltinPluginWorkbenchPack, packs: readonly BuiltinPluginWorkbenchPack[]): string[] {
  return pluginFrameServedStylesheet(pack.project_plugin_id, packs) !== null ? [pack.project_plugin_id] : [];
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

/** A surface's client: the bundle that carries its factory and its own stylesheet (C-10 frame isolation). */
export interface PluginSurfaceClient { readonly id: string; readonly plugin_id: string; readonly bundle: string; readonly assets: readonly string[]; readonly styles: readonly string[]; readonly factory: string; readonly searchRow?: PluginSearchRow; readonly recordRow?: PluginSearchRow; readonly pageRoutes?: readonly string[]; readonly fragmentRoutes?: readonly string[] }

const catalogEntryOf = (catalog: readonly HostSurfaceRegistration[], projectPluginId: string): HostSurfaceRegistration | undefined =>
  catalog.find(entry => entry.project_plugin_id === projectPluginId);

export function pluginFrameRoutes(routes: readonly import("@molis-ai/molis-work-contracts/platform/ui").UiPageRouteDeclaration[] = []) {
  const pageRoutes = routes.filter(route => !route.kind || route.kind === "page").map(route => route.path);
  const fragmentRoutes = routes.filter(route => route.kind === "fragment" || route.kind === "refresh_document").map(route => route.path);
  return { ...(pageRoutes.length ? { pageRoutes } : {}), ...(fragmentRoutes.length ? { fragmentRoutes } : {}) };
}

/** Every surface with a client, each pointing at the one bundle that serves it. */
export function pluginSurfaceClients(packs: readonly BuiltinPluginWorkbenchPack[] = BUILTIN_PLUGIN_WORKBENCH, catalog: readonly HostSurfaceRegistration[] = WORKBENCH_SURFACE_CATALOG): PluginSurfaceClient[] {
  return packs.flatMap((pack) => {
    if (!pack.clientFactory) return [];
    const entry = catalogEntryOf(catalog, pack.project_plugin_id);
    return [{
      id: pack.project_plugin_id,
      plugin_id: entry?.manifest.plugin_uuid ?? "",
      bundle: pack.project_plugin_id,
      assets: [],
      styles: framedStyles(pack, packs),
      factory: pack.clientFactory,
      searchRow: pack.searchRow,
      recordRow: pack.recordRow,
      ...pluginFrameRoutes(entry?.manifest.ui.page_routes),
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
