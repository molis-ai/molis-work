import { AGENT_REVIEW_CLIENT_FACTORY_SCRIPT } from "./scripts/client/agent-review.js";
import { CONTEXT_PANE_FACTORY_SCRIPT } from "./scripts/client/context-actions.js";
import { CONTEXTUAL_SURFACES_SCRIPT } from "./scripts/client/contextual-surfaces.js";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readFileSync } from "node:fs";
import { UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { WORKBENCH_SURFACE_CATALOG } from "./host-surfaces.js";
import { pluginSurfaceClients } from "./plugin-workbench.js";
import { INSTALLED_PLUGIN_BUNDLE } from "./installed-plugin/client-asset.js";
import type { UiClientMount, UiHelpDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import { COPY_FEEDBACK_CLIENT_SCRIPT, CRAFT_FINISH_CLIENT_SCRIPT, FEEDBACK_CLIENT_SCRIPT, MICRO_INTERACTION_CLIENT_SCRIPT, ON_DEMAND_HELP_CLIENT_SCRIPT, REFLOW_CLIENT_SCRIPT, SCROLL_FOLLOW_CLIENT_SCRIPT, SHOW_MORE_CLIENT_SCRIPT, STREAM_TEXT_CLIENT_SCRIPT, DROP_ZONE_CLIENT_SCRIPT, COMPOSER_LOADER_CLIENT_SCRIPT, FIELD_FIT_CLIENT_SCRIPT, FLOATING_DETAILS_CLIENT_SCRIPT, INPUT_RECEIPTS_CLIENT_SCRIPT, INTERACTION_CLIENT_SCRIPT_TYPED_DATES, MEDIA_ZOOM_CLIENT_SCRIPT, OVERFLOW_FADE_CLIENT_SCRIPT, ROVING_FOCUS_CLIENT_SCRIPT, SELECT_MENU_CLIENT_SCRIPT, STATE_RING_CLIENT_SCRIPT, TIP_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";

/**
 * The sheets a framed plugin brings (PG-070) are linked at the head of its page, so they come in the frame after the workbench sheet
 * its document already links and before any rule of the page itself. The frame's policy allows sheets from /assets/.
 */
function sheetLinks(bundle: string): string {
  // An installed package's page is the platform's: its one sheet (installed-plugin/client-asset.ts).
  const styles = bundle === INSTALLED_PLUGIN_BUNDLE ? [INSTALLED_PLUGIN_BUNDLE] : pluginSurfaceClients().find((client) => client.id === bundle)?.styles ?? [];
  return styles.map((name) => `<link rel="stylesheet" href="/assets/molis-work-plugins/${encodeURIComponent(name)}.css">`).join("");
}

/** HTML from a plugin remains inert data until placed in its opaque frame, including closing-script sequences. */
export function renderPluginFrameSurface(html: string, id: string, title: string, hidden = true, settings = false, bundle = id, mount?: UiClientMount, pluginId?: string, producer?: string, integrated = false, installed?: { readonly owner: string; readonly page: string }, help?: UiHelpDeclaration, settingsFrame?: { readonly routePrefix?: string; readonly styleFeatures?: readonly string[]; readonly static?: boolean }): string {
  const directory = mount?.target_slot_id === "workbench.directory";
  const settingsSlot = mount?.target_slot_id === "workbench.settings";
  const metadata = mount
    ? ` data-plugin-client="${escapeHtml(bundle)}" data-plugin-owner="${escapeHtml(pluginId ?? "")}" data-plugin-contribution="${escapeHtml(mount.contribution_id)}" data-plugin-surface="${escapeHtml(mount.surface)}" data-plugin-slot="${escapeHtml(mount.target_slot_id)}"${producer ? ` data-plugin-producer="${escapeHtml(producer)}"` : ""}`
    : !installed
      ? ` data-plugin-client="${escapeHtml(bundle)}"${pluginId ? ` data-plugin-owner="${escapeHtml(pluginId)}"` : ""}`
      : "";
  const installedSource = installed ? ` id="installed-plugin-stage-${escapeHtml(id)}" data-installed-plugin="${escapeHtml(installed.owner)}" data-plugin-page-source="${escapeHtml(installed.page)}"` : "";
  const settingsAttrs = settingsSlot
    ? `${settingsFrame?.routePrefix !== undefined ? ` data-settings-route-prefix="${escapeHtml(settingsFrame.routePrefix)}"` : ""}${settingsFrame?.static ? ' data-plugin-static="true"' : ""}`
    : "";
  const resolvedHelp = help ?? (!directory && !settingsSlot && !installed ? WORKBENCH_SURFACE_CATALOG.find(entry => entry.project_plugin_id === bundle || (pluginId && entry.manifest.plugin_uuid === pluginId))?.manifest.ui.help : undefined);
  const helpNode = resolvedHelp ? `<script type="application/json" data-plugin-help>${JSON.stringify(resolvedHelp).replaceAll("<", "\\u003c")}</script>` : "";
  const features = (settingsFrame?.styleFeatures ?? []).map(feature => `<link rel="stylesheet" href="/assets/molis-work-plugins/feature-${encodeURIComponent(feature)}.css">`).join("");
  const content = mount && !integrated ? html.replace(/^(\s*<[a-z][a-z0-9-]*)\b/u, "$1 data-ui-client-root") : html;
  const surfaceAttr = directory ? `data-directory-panel="${escapeHtml(id)}"` : settingsSlot ? `data-settings-surface="${escapeHtml(id)}"` : `data-work-surface="${escapeHtml(id)}"`;
  const styleAttr = directory ? ' style="position:relative;height:100%;overflow:hidden"' : "";
  return `<section class="${directory ? "desktop-directory-panel" : "desktop-work-surface"} plugin-stage-shell" ${surfaceAttr} data-work-surface-label="${escapeHtml(title)}"${metadata}${installedSource}${settingsAttrs}${integrated ? " data-plugin-integrated" : ""}${styleAttr}${!settingsSlot && settings ? ` data-settings-page="${escapeHtml(id)}"` : ""}${settingsSlot ? "" : " data-deferred-surface"}${hidden ? " hidden" : ""}><script type="application/json" data-plugin-document>${JSON.stringify(features + sheetLinks(bundle) + content).replaceAll("<", "\\u003c")}</script>${helpNode}</section>`;
}

let client: string | undefined;

/** Shared UI factories keep their existing owner; only the new bridge is built from typed browser modules. */
export function renderPluginFrameClientScript(): string {
  client ??= readFileSync(new URL("./plugin-frame-client.js", import.meta.url), "utf8");
  return `globalThis.molisFrameReviews = (${AGENT_REVIEW_CLIENT_FACTORY_SCRIPT});
${CONTEXTUAL_SURFACES_SCRIPT};
globalThis.molisFrameUi = () => {
    ${MICRO_INTERACTION_CLIENT_SCRIPT}${COPY_FEEDBACK_CLIENT_SCRIPT}${FEEDBACK_CLIENT_SCRIPT}${CRAFT_FINISH_CLIENT_SCRIPT}${REFLOW_CLIENT_SCRIPT}${SCROLL_FOLLOW_CLIENT_SCRIPT}${SHOW_MORE_CLIENT_SCRIPT}${STREAM_TEXT_CLIENT_SCRIPT}${STATE_RING_CLIENT_SCRIPT}${SELECT_MENU_CLIENT_SCRIPT}${MEDIA_ZOOM_CLIENT_SCRIPT}${DROP_ZONE_CLIENT_SCRIPT}${COMPOSER_LOADER_CLIENT_SCRIPT}${OVERFLOW_FADE_CLIENT_SCRIPT}${FIELD_FIT_CLIENT_SCRIPT}${ROVING_FOCUS_CLIENT_SCRIPT}${FLOATING_DETAILS_CLIENT_SCRIPT}${TIP_CLIENT_SCRIPT}${ON_DEMAND_HELP_CLIENT_SCRIPT}
    return {surfaceFocus:(${CONTEXT_PANE_FACTORY_SCRIPT}),mountPluginClient:(${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT})(), interaction:(${INTERACTION_CLIENT_SCRIPT_TYPED_DATES}), receipts:(${INPUT_RECEIPTS_CLIENT_SCRIPT})(globalThis.t.text)};
  };
${client}`;
}
