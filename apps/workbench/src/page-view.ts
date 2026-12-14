import type { UiContribution, UiLocalePack, UiRenderRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { WebProjectNavigation } from "./settings-navigation.js";
import type { UnavailablePluginStage } from "./unavailable-plugin-stage.js";
import type { PluginDirectory } from "./plugin-directory.js";
/** A prepared contribution and its original producer, valid only while the Host composes this page. */
export interface PreparedStageView extends UiContribution {
  readonly producer?: string;
  readonly textPacks?: () => readonly UiLocalePack[];
  readonly drawText?: <T>(draw: () => T) => T;
}

export interface MolisWorkWebView {
  /** Matched Manifest owner and its successful presentation; scoped to this one page request. */
  page_owner?: string;
  page_stage?: import("./declared-stages.js").RenderedStagePage;
  cli_availability?: Record<string, boolean>;
  /** Presentation-only: an embedded pane requests this plugin, never execution authority. */
  pane_plugin?: string;
  /** Presentation-only main plugin requested by this page's URL; resolved against current offered surfaces by the shell. */
  initial_plugin?: string;
  enabled_plugins?: import("@molis-ai/molis-work-contracts/modules/projects").ProjectPluginId[];
  /** The plugins the page shows (the ones the partition has), as the Host works it out (W5-02 B1). */
  shown_plugins?: readonly string[];
  /** Ordered user-pinned navigation plugin IDs stored per Home (seeded once on a fresh Home; freely unpinnable/reorderable). */
  pinned_plugins?: readonly string[];
  /** The Catalog observation used to draw the project's plugin picker. */
  project_plugin_revision?: string;
  can_manage_project_plugins?: boolean;
  team_composer_drafts?: true;
  /**
   * Directory panels supplied by Plugins the Host is running, keyed by project
   * plugin id. Absent means the shell renders what it always rendered.
   */
  plugin_panels?: Readonly<Record<string, string>>;
  plugin_stages?: readonly string[];
  /** Host-owned failures render as static text, without activating a plugin page. */
  unavailable_plugin_stages?: readonly UnavailablePluginStage[];
  /** Request-local views retain the actual running owner selected before its single data read. */
  plugin_stage_views?: Readonly<Record<string, PreparedStageView | null>>;
  plugin_stage_surfaces?: ReadonlyArray<Pick<UiRenderRequest, "contribution_id" | "surface">>;
  plugin_overlays?: readonly string[];
  /**
   * The declarations of the plugins the Host's Runtimes run in this project, read from their Manifests for this page: built-in
   * and installed at run time alike (W5-06 余项 2). Absent means a page drawn with no Runtime, which reads the built-in catalog's.
   */
  plugin_directory?: PluginDirectory;
  /** The settings forms offered by active plugins in this project, alongside custom settings views. */
  dynamic_plugin_settings?: readonly import("./settings-view.js").DynamicPluginSettingsNavItem[];
  project: WebProjectNavigation | null;
  projects: WebProjectNavigation[];
  /** Empty only for in-process test fixtures; normal Web URLs are project-scoped. */
  route_prefix: string;
  demo: boolean;
  /**
   * The answers of the plugins' declared stage reads (`stage_data`), by plugin UUID, read per request as the person (T-133). A
   * plugin that is not shown, declares none, or is not there to answer has no key; its stage is drawn without `data`.
   */
  stage_data?: Readonly<Record<string, unknown>>;
  /**
   * The request parameters each shown plugin's stage names in its `stage_data.input`, by plugin UUID (T-116): those its own
   * `page_routes` declare and the request carried, as strings, and nothing else of the request. A stage that names none has no key.
   */
  stage_request?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}
