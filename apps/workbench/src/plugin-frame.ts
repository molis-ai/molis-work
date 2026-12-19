import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readFileSync } from "node:fs";
import { WORKBENCH_SURFACE_CATALOG } from "./host-surfaces.js";
import { pluginSurfaceClients } from "./plugin-workbench.js";
import type { UiClientMount, UiHelpDeclaration, UiPageData } from "@molis-ai/molis-work-contracts/platform/ui";

/** Only declared inputs live in a dormant mount. The frame obtains its data when opened. */
export interface FramePageSource {
  readonly request?: UiPageData["request"];
  readonly query?: boolean;
  /** Settings are requested explicitly by opening their URL and are scoped to its current installation. */
  readonly initial?: UiPageData;
  readonly editor?: import("./settings-editor.js").SettingsEditor;
  readonly assets?: Readonly<Record<string, string>>;
}

export interface FrameSurface {
  readonly id: string;
  readonly title: string;
  readonly hidden?: boolean;
  readonly pluginId?: string;
  readonly bundle?: string;
  readonly mount?: UiClientMount;
  readonly producer?: string;
  readonly installed?: { readonly owner: string; readonly page: string };
  /**
   * The page's script and stylesheet are its package's, named by the page the Host hands out for it (`/plugins/<id>`): no registered bundle
   * or sheet of the same id is linked. `installed` is such a page too.
   */
  readonly packaged?: boolean;
  readonly help?: UiHelpDeclaration;
  readonly settings?: { readonly routePrefix: string; readonly styleFeatures?: readonly string[]; readonly static?: boolean };
}

/** Plugins only ever receive an empty client root and their declared page data. */
export function renderPluginFrameSurface(surface: FrameSurface, source: FramePageSource = {}): string {
  return frameSurface(surface, source);
}

/** Only the workbench’s own framed tools and settings have markup in the parent. */
export function renderPlatformFrameSurface(surface: FrameSurface, markup: string): string {
  return frameSurface(surface, {}, markup);
}

function frameSurface({ id, title, hidden = true, pluginId, bundle = pluginId ?? id, mount, producer, installed, packaged, help, settings }: FrameSurface,
  source: FramePageSource, platformMarkup?: string): string {
  // A package's page brings its own files (`client.mjs`, `client.css`) through the page the Host hands out; only a registered bundle has its own here.
  const client = installed || packaged ? undefined : pluginSurfaceClients().find(client => client.id === bundle);
  const styles = source.editor ? [] : [...(settings?.styleFeatures ?? []).map(name => "feature-" + name), ...(client?.styles ?? [])];
  const settingsSlot = mount?.target_slot_id === "workbench.settings";
  const metadata = mount
    ? ` data-plugin-client="${escapeHtml(bundle)}" data-plugin-owner="${escapeHtml(pluginId ?? "")}" data-plugin-contribution="${escapeHtml(mount.contribution_id)}" data-plugin-surface="${escapeHtml(mount.surface)}" data-plugin-slot="${escapeHtml(mount.target_slot_id)}"${producer ? ` data-plugin-producer="${escapeHtml(producer)}"` : ""}`
    : !installed
      ? ` data-plugin-client="${escapeHtml(bundle)}"${pluginId ? ` data-plugin-owner="${escapeHtml(pluginId)}"` : ""}`
      : "";
  const stageId = installed ? ` id="installed-plugin-stage-${escapeHtml(id)}"` : "";
  const installedSource = installed ? `${stageId} data-installed-plugin="${escapeHtml(installed.owner)}" data-plugin-page-source="${escapeHtml(installed.page)}"` : "";
  const settingsAttrs = settings
    ? ` data-settings-route-prefix="${escapeHtml(settings.routePrefix)}"${settings.static ? ' data-plugin-static="true"' : ""}${source.editor ? " data-settings-editor" : ""}` : "";
  const resolvedHelp = help ?? (!settingsSlot && !installed ? WORKBENCH_SURFACE_CATALOG.find(entry => entry.manifest.plugin_uuid === pluginId)?.manifest.ui.help : undefined);
  const helpNode = resolvedHelp ? `<script type="application/json" data-plugin-help>${JSON.stringify(resolvedHelp).replaceAll("<", "\\u003c")}</script>` : "";
  const markup = mount && platformMarkup !== undefined ? `<div data-ui-client-root>${platformMarkup}</div>` : platformMarkup;
  const payload = markup === undefined
    ? `<script type="application/json" data-plugin-initial>${JSON.stringify({ ...source, styles, module: client?.module }).replaceAll("<", "\\u003c")}</script>`
    : `<script type="application/json" data-platform-content>${JSON.stringify({ markup, styles }).replaceAll("<", "\\u003c")}</script>`;
  const surfaceAttr = settingsSlot ? `data-settings-surface="${escapeHtml(id)}"` : `data-work-surface="${escapeHtml(id)}"`;
  return `<section class="desktop-work-surface plugin-stage-shell" ${surfaceAttr} data-work-surface-label="${escapeHtml(title)}"${metadata}${installedSource}${settingsAttrs}${settingsSlot ? "" : " data-deferred-surface"}${hidden ? " hidden" : ""}>${payload}${helpNode}</section>`;
}

let client: string | undefined;

/** The frame program already includes its shared controls and lifecycle. */
export function renderPluginFrameClientScript(): string {
  return client ??= readFileSync(new URL("./plugin-frame-client.js", import.meta.url), "utf8");
}
