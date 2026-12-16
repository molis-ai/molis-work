import { AGENT_REVIEW_CLIENT_FACTORY_SCRIPT } from "./scripts/client/agent-review.js";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readFileSync } from "node:fs";
import { UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { WORKBENCH_SURFACE_CATALOG } from "./host-surfaces.js";
import { pluginSurfaceClients } from "./plugin-workbench.js";
import type { UiClientMount, UiHelpDeclaration, UiPageData } from "@molis-ai/molis-work-contracts/platform/ui";
import { CONTEXT_TOOLBAR_CLIENT_SCRIPT, COPY_FEEDBACK_CLIENT_SCRIPT, CRAFT_FINISH_CLIENT_SCRIPT, FEEDBACK_CLIENT_SCRIPT, MICRO_INTERACTION_CLIENT_SCRIPT, ON_DEMAND_HELP_CLIENT_SCRIPT, REFLOW_CLIENT_SCRIPT, SCROLL_FOLLOW_CLIENT_SCRIPT, SHOW_MORE_CLIENT_SCRIPT, STREAM_TEXT_CLIENT_SCRIPT, DROP_ZONE_CLIENT_SCRIPT, COMPOSER_LOADER_CLIENT_SCRIPT, FIELD_FIT_CLIENT_SCRIPT, FLOATING_DETAILS_CLIENT_SCRIPT, INPUT_RECEIPTS_CLIENT_SCRIPT, INTERACTION_CLIENT_SCRIPT_TYPED_DATES, MEDIA_ZOOM_CLIENT_SCRIPT, OVERFLOW_FADE_CLIENT_SCRIPT, ROVING_FOCUS_CLIENT_SCRIPT, SELECT_MENU_CLIENT_SCRIPT, STATE_RING_CLIENT_SCRIPT, TIP_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";

/** Only declared inputs live in a dormant mount. The frame obtains its data when opened. */
export interface FramePageSource {
  readonly request?: UiPageData["request"];
  readonly query?: boolean;
}

/**
 * The sheets a framed plugin brings (PG-070) are linked at the head of its page, so they come in the frame after the workbench sheet
 * its document already links and before any rule of the page itself. The frame's policy allows sheets from /assets/.
 */
function framePayload(content: string | FramePageSource, bundle: string, features: readonly string[], markRoot: boolean): string {
  const client = pluginSurfaceClients().find(client => client.id === bundle);
  const sheets = client?.styles ?? [bundle];
  const styles = [...features.map(name => "feature-" + name), ...sheets];
  if (typeof content !== "string") {
    return `<script type="application/json" data-plugin-initial>${JSON.stringify({ ...content, styles, module: client?.module }).replaceAll("<", "\\u003c")}</script>`;
  }
  const links = styles.map(name => `<link rel="stylesheet" href="/assets/molis-work-plugins/${encodeURIComponent(name)}.css">`).join("");
  const html = markRoot ? content.replace(/^(\s*<[a-z][a-z0-9-]*)\b/u, "$1 data-ui-client-root") : content;
  return `<script type="application/json" data-plugin-document>${JSON.stringify(links + html).replaceAll("<", "\\u003c")}</script>`;
}

/** Package data stays inert in the shell. Only the authorized frame receives the page's own initial data. */
export function renderPluginFrameSurface(content: string | FramePageSource, id: string, title: string, hidden = true, settings = false, bundle = id, mount?: UiClientMount, pluginId?: string, producer?: string, integrated = false, installed?: { readonly owner: string; readonly page: string }, help?: UiHelpDeclaration, settingsFrame?: { readonly routePrefix?: string; readonly styleFeatures?: readonly string[]; readonly static?: boolean }): string {
  const directory = mount?.target_slot_id === "workbench.directory";
  const settingsSlot = mount?.target_slot_id === "workbench.settings";
  const metadata = mount
    ? ` data-plugin-client="${escapeHtml(bundle)}" data-plugin-owner="${escapeHtml(pluginId ?? "")}" data-plugin-contribution="${escapeHtml(mount.contribution_id)}" data-plugin-surface="${escapeHtml(mount.surface)}" data-plugin-slot="${escapeHtml(mount.target_slot_id)}"${producer ? ` data-plugin-producer="${escapeHtml(producer)}"` : ""}`
    : !installed
      ? ` data-plugin-client="${escapeHtml(bundle)}"${pluginId ? ` data-plugin-owner="${escapeHtml(pluginId)}"` : ""}`
      : "";
  const stageId = installed && !directory ? ` id="installed-plugin-stage-${escapeHtml(id)}"` : "";
  const installedSource = installed ? `${stageId} data-installed-plugin="${escapeHtml(installed.owner)}" data-plugin-page-source="${escapeHtml(installed.page)}"` : "";
  const settingsAttrs = settingsSlot
    ? `${settingsFrame?.routePrefix !== undefined ? ` data-settings-route-prefix="${escapeHtml(settingsFrame.routePrefix)}"` : ""}${settingsFrame?.static ? ' data-plugin-static="true"' : ""}`
    : "";
  const resolvedHelp = help ?? (!directory && !settingsSlot && !installed ? WORKBENCH_SURFACE_CATALOG.find(entry => entry.manifest.plugin_uuid === pluginId)?.manifest.ui.help : undefined);
  const helpNode = resolvedHelp ? `<script type="application/json" data-plugin-help>${JSON.stringify(resolvedHelp).replaceAll("<", "\\u003c")}</script>` : "";
  const payload = framePayload(content, bundle, settingsFrame?.styleFeatures ?? [], Boolean(mount && !integrated));
  const surfaceAttr = directory ? `data-directory-panel="${escapeHtml(id)}"` : settingsSlot ? `data-settings-surface="${escapeHtml(id)}"` : `data-work-surface="${escapeHtml(id)}"`;
  const styleAttr = directory ? ' style="position:relative;height:100%;overflow:hidden"' : "";
  return `<section class="${directory ? "desktop-directory-panel" : "desktop-work-surface"} plugin-stage-shell" ${surfaceAttr} data-work-surface-label="${escapeHtml(title)}"${metadata}${installedSource}${settingsAttrs}${integrated ? " data-plugin-integrated" : ""}${styleAttr}${!settingsSlot && settings ? ` data-settings-page="${escapeHtml(id)}"` : ""}${settingsSlot ? "" : " data-deferred-surface"}${hidden ? " hidden" : ""}>${payload}${helpNode}</section>`;
}

let client: string | undefined;

/** Shared UI factories keep their existing owner; only the new bridge is built from typed browser modules. */
export function renderPluginFrameClientScript(): string {
  client ??= readFileSync(new URL("./plugin-frame-client.js", import.meta.url), "utf8");
  return `${client.trim()}({
    reviews: (${AGENT_REVIEW_CLIENT_FACTORY_SCRIPT}), lifecycle: (${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT}),
    toolbar: (${CONTEXT_TOOLBAR_CLIENT_SCRIPT}), interaction: (${INTERACTION_CLIENT_SCRIPT_TYPED_DATES}), receipts: (${INPUT_RECEIPTS_CLIENT_SCRIPT}),
    installControls() {
      ${MICRO_INTERACTION_CLIENT_SCRIPT}${COPY_FEEDBACK_CLIENT_SCRIPT}${FEEDBACK_CLIENT_SCRIPT}${CRAFT_FINISH_CLIENT_SCRIPT}${REFLOW_CLIENT_SCRIPT}${SCROLL_FOLLOW_CLIENT_SCRIPT}${SHOW_MORE_CLIENT_SCRIPT}${STREAM_TEXT_CLIENT_SCRIPT}${STATE_RING_CLIENT_SCRIPT}${SELECT_MENU_CLIENT_SCRIPT}${MEDIA_ZOOM_CLIENT_SCRIPT}${DROP_ZONE_CLIENT_SCRIPT}${COMPOSER_LOADER_CLIENT_SCRIPT}${OVERFLOW_FADE_CLIENT_SCRIPT}${FIELD_FIT_CLIENT_SCRIPT}${ROVING_FOCUS_CLIENT_SCRIPT}${FLOATING_DETAILS_CLIENT_SCRIPT}${TIP_CLIENT_SCRIPT}${ON_DEMAND_HELP_CLIENT_SCRIPT}
    }
  });`;
}
