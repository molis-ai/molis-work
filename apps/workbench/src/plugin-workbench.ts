import { readFileSync } from "node:fs";
import type { HostSurfaceRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import {
  declaresOwner,
  ownedContribution,
  type OwnedUiContribution,
  type UiContribution,
  type PluginFrameStyleFeature,
} from "@molis-ai/molis-work-contracts/platform/ui";
import { PLATFORM_SURFACES } from "@molis-ai/molis-work-ui-host";
import { HOST_FRAMED_SURFACES, WORKBENCH_SURFACE_CATALOG } from "./host-surfaces.js";
import { drawCatalogText } from "./plugin-text.js";
import {
  CHART_STYLES,
  CODING_BASICS_STYLES,
  COMPOSER_STYLES,
  COMPOSITION_STYLES,
  TASK_BOARD_STYLES,
  CONTEXT_TOOLBAR_STYLES,
  FILE_LIST_STYLES,
  INPUT_RECEIPTS_STYLES,
  INTERACTION_STYLES,
  KEEP_EDITS_STYLES,
  LIST_STAGE_STYLES,
  NOTICE_STYLES,
  PRESENTATION_FORM_STYLES,
  RESTING_STATE_STYLES,
  SETTINGS_DOCUMENT_STYLES,
  SOURCE_LADDER_STYLES,
  SUBTASK_CONVERSATION_STYLES,
} from "@molis-ai/molis-work-design-system";
import { ARTIFACT_EMBED_STYLES } from "./artifact-ui.js";
import { TREE_DOCUMENT_STYLES } from "./styles/base.js";
import { COMPANION_PANEL_STYLES } from "./styles/companion-panels.js";
import { DETAIL_READING_STYLES } from "./styles/detail-reading.js";
import { FOCUS_SECTION_STYLES } from "./styles/focus-sections.js";
import { MORE_STYLES } from "./styles/workbench.js";
import { PLACEMENT_LINKED_STYLES } from "./styles/placement.js";
import { SURFACE_LANGUAGE_STYLES } from "./styles/surface-language.js";

export interface BuiltinPluginWorkbenchPack extends Omit<HostSurfaceRegistration["workbench"], "order" | "contributions"> {
  readonly plugin_uuid: string;
  /** The contributions as the platform registers them: each owned by the plugin its catalog entry's Manifest names (PG-098), never by what the contribution says. */
  readonly contributions: readonly OwnedUiContribution[];
}


/**
 * Derive the registered UI and assets from the same entries used by the Host catalog. The shipped list (the default) carries the built-in
 * plugins and the platform's own framed surfaces (the studio, 47-1 C): drawn and served like a plugin's page, listed nowhere a plugin is.
 */
export function pluginWorkbenchPacks(catalog: readonly HostSurfaceRegistration[] = WORKBENCH_SURFACE_CATALOG): BuiltinPluginWorkbenchPack[] {
  return [...catalog].sort((a, b) => a.workbench.order - b.workbench.order).map(entry => {
    const { manifest, workbench: { contributions, stylesheet, clientFactory } } = entry;
    const platform = HOST_FRAMED_SURFACES.includes(entry);
    const pack = platform ? { platformClient: entry.workbench.platformClient } : { clientFactory };
    return { ...pack, stylesheet, plugin_uuid: manifest.plugin_uuid, contributions: contributions.map(contribution => {
      if (declaresOwner(contribution.descriptor)) {
        throw new Error(`${manifest.plugin_uuid}: contribution ${contribution.descriptor.contribution_id} names its own plugin_id; the platform fills it from the Manifest, so remove plugin_id`);
      }
      if (!platform) return { descriptor: { ...contribution.descriptor, plugin_id: manifest.plugin_uuid } };
      const owned = ownedContribution(contribution as UiContribution, manifest.plugin_uuid);
      return { ...owned, render: request => drawCatalogText(manifest, () => owned.render!(request)) };
    }) };
  });
}
export const BUILTIN_PLUGIN_WORKBENCH: readonly BuiltinPluginWorkbenchPack[] = pluginWorkbenchPacks();

/** A framed plugin's own raw stylesheet (`/assets/molis-work-plugins/<id>.css`), or null when it declares none. */
export function pluginOnDemandStylesheet(id: string, packs: readonly BuiltinPluginWorkbenchPack[] = BUILTIN_PLUGIN_WORKBENCH): string | null {
  const pack = packs.find(candidate => candidate.plugin_uuid === id);
  return pack?.stylesheet || null;
}

/**
 * Declarative specialized feature sheets opted in by any framed plugin via `manifest.ui.style_features` (PEQ, 102-1, 113-B1).
 * Core SDK UI primitives (`mw-label`, `mw-number`, `mw-severity-grid`, `mw-calendar`, `mw-sidebar`/`mw-frame`, `mw-diff`, `.tok-*`)
 * and inactive-window `RESTING_STATE_STYLES` (decision 63 ①) live in `molis-work-plugin-base.css` for all plugin frames by default;
 * `"resting-state"` also remains served as a feature sheet for standalone pages such as the design catalog. No plugin IDs are hardcoded here.
 */
// R8, directory data: each contract feature names its platform stylesheet.
const FRAME_STYLE_FEATURES: Readonly<Record<PluginFrameStyleFeature, string>> = {
  "artifact-embed": `${ARTIFACT_EMBED_STYLES}${PLACEMENT_LINKED_STYLES}`,
  charts: CHART_STYLES,
  "command-and-review": `${CODING_BASICS_STYLES}${FILE_LIST_STYLES}`,
  "companion-panels": COMPANION_PANEL_STYLES,
  composer: COMPOSER_STYLES,
  composition: COMPOSITION_STYLES,
  "context-toolbar": CONTEXT_TOOLBAR_STYLES,
  "detail-reading": DETAIL_READING_STYLES,
  "document-dialogs": MORE_STYLES + "\n" + SURFACE_LANGUAGE_STYLES,
  "focus-sections": FOCUS_SECTION_STYLES,
  "input-receipts": INPUT_RECEIPTS_STYLES,
  interaction: INTERACTION_STYLES,
  "keep-edits": KEEP_EDITS_STYLES,
  "list-stage": LIST_STAGE_STYLES,
  notices: NOTICE_STYLES,
  "presentation-form": PRESENTATION_FORM_STYLES,
  "resting-state": RESTING_STATE_STYLES,
  "settings-document": SETTINGS_DOCUMENT_STYLES,
  "source-ladder": SOURCE_LADDER_STYLES,
  "subtask-conversation": SUBTASK_CONVERSATION_STYLES,
  "task-board": TASK_BOARD_STYLES,
  "tree-document": TREE_DOCUMENT_STYLES,
};

const FEATURE_SHEET_PREFIX = "feature-";

/**
 * Full stylesheet served at `/assets/molis-work-plugins/<id>.css` for opaque plugin frames (102-1, 113-B1).
 * A feature address serves a platform sheet. A bundle address serves that bundle's own CSS.
 */
export function pluginFrameServedStylesheet(id: string, packs: readonly BuiltinPluginWorkbenchPack[] = BUILTIN_PLUGIN_WORKBENCH): string | null {
  if (id.startsWith(FEATURE_SHEET_PREFIX)) {
    const feature = id.slice(FEATURE_SHEET_PREFIX.length);
    if (Object.hasOwn(FRAME_STYLE_FEATURES, feature)) return FRAME_STYLE_FEATURES[feature as PluginFrameStyleFeature];
    return null;
  }
  return pluginOnDemandStylesheet(id, packs);
}

/** The sheet a plugin's frame links: strictly its own stylesheet, never another plugin's (C-10 frame isolation). */
function framedStyles(pack: BuiltinPluginWorkbenchPack, packs: readonly BuiltinPluginWorkbenchPack[]): string[] {
  return pluginFrameServedStylesheet(pack.plugin_uuid, packs) !== null ? [pack.plugin_uuid] : [];
}

/** The links a plugin's settings page needs beside the host's own settings sheet: the sheets its frame would link (PG-070). */
export function pluginSettingsStyleLinks(contributionId: string, packs: readonly BuiltinPluginWorkbenchPack[] = BUILTIN_PLUGIN_WORKBENCH): string {
  const pack = packs.find(candidate => candidate.contributions.some(contribution => contribution.descriptor.contribution_id === contributionId));
  if (!pack) return "";
  return framedStyles(pack, packs).map(id => `<link rel="stylesheet" href="/assets/molis-work-plugins/${encodeURIComponent(id)}.css">`).join("");
}

/** A surface's client: the bundle that carries its factory and its own stylesheet (C-10 frame isolation). */
export interface PluginSurfaceClient { readonly id: string; readonly plugin_id: string; readonly bundle: string; readonly assets: readonly string[]; readonly styles: readonly string[]; readonly module?: boolean }

/** Every surface with a client, each pointing at the one bundle that serves it. */
export function pluginSurfaceClients(packs: readonly BuiltinPluginWorkbenchPack[] = BUILTIN_PLUGIN_WORKBENCH): PluginSurfaceClient[] {
  return packs.flatMap((pack) => {
    if (!pack.clientFactory && !pack.platformClient) return [];
    return [{
      id: pack.plugin_uuid,
      plugin_id: pack.plugin_uuid,
      bundle: pack.plugin_uuid,
      assets: [],
      styles: framedStyles(pack, packs),
      module: Boolean(pack.clientFactory),
    }];
  });
}

/** The shell mounts these trusted factories on first show. Manifest clients enter through their frame packs. */
const HOST_SURFACE_CLIENTS = PLATFORM_SURFACES.filter(surface => surface.mount === "deferred")
  .map(({ id }) => ({ id, bundle: id, assets: [] }));

/** Every surface the deferred loader mounts on first show: the plugins' and the Host's own. */
export function deferredSurfaceClients(): (Pick<PluginSurfaceClient, "id" | "bundle" | "assets"> & Partial<Pick<PluginSurfaceClient, "plugin_id" | "styles">>)[] {
  return [...pluginSurfaceClients(), ...HOST_SURFACE_CLIENTS];
}

const register = readFileSync(new URL("../dist/plugin-register.js", import.meta.url), "utf8").trim();

/** Fixed-build client assets derived from the same registration as styles and UI: one per bundle. */
export function pluginWorkbenchClientAsset(id: string, packs: readonly BuiltinPluginWorkbenchPack[] = BUILTIN_PLUGIN_WORKBENCH): string | null {
  const pack = packs.find(pack => pack.plugin_uuid === id);
  if (pack?.clientFactory) return readFileSync(pack.clientFactory, "utf8");
  return pack?.platformClient ? `;${register}(${JSON.stringify(id)}, ${pack.platformClient});` : null;
}
