import type { ProjectPluginId } from "@molis-ai/molis-work-contracts/modules/projects";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiContributionDescriptor } from "@molis-ai/molis-work-contracts/platform/ui";
import { pluginTextOwner, resolveManifestText, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { registeredIconNames } from "@molis-ai/molis-work-design-system";
import { viewContributionId } from "./declared-stages.js";
import { builtinPluginDirectory, settingsEntries } from "./plugin-catalog.js";
import type { PluginDirectory } from "./plugin-directory.js";
import type { DynamicPluginSettingsNavItem } from "./settings-view.js";
import { SHIPPED_WORKBENCH_PARTS } from "./host-surfaces.js";
import { isHostGlobalSettingsSection } from "./platform-settings-registry.js";
import { listWorkbenchUiContributions, WORKBENCH_UI_SLOTS } from "./ui-composition.js";

interface PluginSettingsNavItem {
  readonly section_id: string;
  readonly contribution_id: string;
  readonly surface_id: string;
  readonly plugin_id: string;
  readonly project_plugin_id: string;
  readonly label: string;
  readonly icon: PluginIconName;
  /** Whether this settings view requests the Host's Agent Runtime list. */
  readonly settings_runtimes: boolean;
  readonly settings_mcp_connections: boolean;
  /** The extra address parameters this page reads (BL-543), as the space-joined lists the settings row renders. */
  readonly address: { readonly query: string; readonly hash: string };
  /** Where the Manifest places the view among settings pages; host pages hold 10–90 (settings-sections.ts). */
  readonly order?: number;
}

/**
 * The icon each settings page's Manifest view names (W5-06 2b), by contribution, whether or not a project shows the plugin:
 * a page is also found by its own URL. A name the Host does not know is left out, and the page shows `settings`. Both the
 * catalog and the icon set are fixed when the package is built, so the map is made once, on first use.
 */
let settingsIcons: ReadonlyMap<string, PluginIconName> | undefined;
function declaredSettingsIcons(): ReadonlyMap<string, PluginIconName> {
  if (settingsIcons) return settingsIcons;
  const known = new Set<string>(registeredIconNames());
  settingsIcons = new Map(settingsEntries(builtinPluginDirectory().map((entry) => entry.plugin_id))
    .flatMap((view) => view.icon && known.has(view.icon) ? [[view.contribution_id, view.icon as PluginIconName] as const] : []));
  return settingsIcons;
}

export interface ManifestSettingsViewDescriptor {
  readonly section_id: string;
  readonly view_id: string;
  readonly contribution_id: string;
  readonly plugin_id: string;
  readonly label: string;
  readonly icon: PluginIconName;
  readonly order?: number;
  readonly settings_runtimes: boolean;
  readonly settings_mcp_connections: boolean;
  readonly settings_data_action?: ActionDefinition;
  readonly address: { readonly query: string; readonly hash: string };
}

/**
 * Derives settings view descriptors directly from any plugin's runtime Manifest (`ui.views` with `slot: "settings"`),
 * shared across built-in registrations and externally installed packages (host-02).
 */
export function manifestSettingsViews(
  manifest: PluginManifest,
  options?: { readonly resolveText?: Parameters<typeof resolveManifestText>[3] },
): ManifestSettingsViewDescriptor[] {
  const views = (manifest.ui?.views ?? []).filter(view => view.slot === "settings");
  if (!views.length) return [];
  const known = new Set<string>(registeredIconNames());
  const owner = pluginTextOwner(manifest);
  const multiple = views.length > 1;
  return views.flatMap(view => {
    const section_id = multiple ? `${manifest.plugin_uuid}~${view.view_id}` : manifest.plugin_uuid;
    if (isHostGlobalSettingsSection(section_id)) return [];
    const contribution_id = viewContributionId(manifest, view);
    const label = view.title_text !== undefined
      ? resolveManifestText(owner, view.title, view.title_text, options?.resolveText)
      : view.title;
    const icon: PluginIconName = typeof view.icon === "string" && known.has(view.icon)
      ? view.icon as PluginIconName
      : "settings";
    const declaredAction = view.settings_data?.action;
    const settings_data_action = declaredAction
      ? manifest.actions?.find(item => item.capability_id === declaredAction)
      : undefined;
    const address = {
      query: (view.settings_address?.query ?? []).join(" "),
      hash: (view.settings_address?.hash ?? []).join(" "),
    };
    return [{
      section_id,
      view_id: view.view_id,
      contribution_id,
      plugin_id: manifest.plugin_uuid,
      label,
      icon,
      ...(Number.isFinite(view.order) ? { order: view.order } : {}),
      settings_runtimes: view.settings_runtimes === true,
      settings_mcp_connections: view.settings_mcp_connections === true,
      ...(settings_data_action ? { settings_data_action } : {}),
      address,
    }];
  });
}

/**
 * A settings page's declared inputs, keyed by its view's contribution: its own read action and whether it needs the runtime list.
 * The SDK checks both declarations. The Host does not infer either dependency from the plugin's name or from the other input.
 */
let settingsInputs: ReadonlyMap<string, { action?: ActionDefinition; runtimes: boolean; mcp: boolean; address: { query: string; hash: string } }> | undefined;
function declaredSettingsInputs(): NonNullable<typeof settingsInputs> {
  settingsInputs ??= new Map(SHIPPED_WORKBENCH_PARTS.flatMap(entry =>
    manifestSettingsViews(entry.manifest).map(view => [
      view.contribution_id,
      { action: view.settings_data_action, runtimes: view.settings_runtimes, mcp: view.settings_mcp_connections, address: view.address },
    ] as const),
  ));
  return settingsInputs;
}

/** The Manifest's own user-facing read query; its result becomes `SettingsPageModel.data`. */
export function pluginSettingsDataAction(contributionId: string): ActionDefinition | undefined {
  return declaredSettingsInputs().get(contributionId)?.action;
}

export function pluginSettingsNavItemsFrom(
  contributions: readonly UiContributionDescriptor[],
): PluginSettingsNavItem[] {
  const icons = declaredSettingsIcons();
  return contributions
    .filter((item) => (
      item.kind === "settings-page"
      && item.surfaces?.some((surface) => surface.target_slot_id === WORKBENCH_UI_SLOTS.settings.slot_id)
    ))
    .map((item) => {
      const section_id = item.navigation_id || item.plugin_id.split(".").at(-1) || item.plugin_id;
      const surface_id = item.surfaces?.find((surface) => surface.target_slot_id === WORKBENCH_UI_SLOTS.settings.slot_id)?.surface_id ?? "settings";
      const project_plugin_id = SHIPPED_WORKBENCH_PARTS.find((entry) => entry.manifest.plugin_uuid === item.plugin_id)?.project_plugin_id ?? section_id;
      return {
        section_id,
        contribution_id: item.contribution_id,
        surface_id,
        plugin_id: item.plugin_id,
        project_plugin_id,
        label: item.label,
        icon: icons.get(item.contribution_id) ?? "settings",
        settings_mcp_connections: declaredSettingsInputs().get(item.contribution_id)?.mcp ?? false,
        settings_runtimes: declaredSettingsInputs().get(item.contribution_id)?.runtimes ?? false,
        address: declaredSettingsInputs().get(item.contribution_id)?.address ?? { query: "", hash: "" },
      };
    })
    .filter((item) => !isHostGlobalSettingsSection(item.section_id));
}

/** The settings pages of the plugins the context shows (`shown`, as the Host works it out: the ones the partition has). */
export function listPluginSettingsNavItems(shown: readonly string[] = []): PluginSettingsNavItem[] {
  const scope = [...new Set(shown)] as ProjectPluginId[];
  const placed = settingsEntries(scope);
  const allowed = new Set(placed.map((entry) => entry.contribution_id));
  const order = new Map(placed.map((entry, index) => [entry.contribution_id, index]));
  const views = new Map(placed.map((entry) => [entry.contribution_id, entry]));
  return pluginSettingsNavItemsFrom(listWorkbenchUiContributions())
    .filter((item) => allowed.has(item.contribution_id))
    .sort((left, right) => (order.get(left.contribution_id) ?? Number.MAX_SAFE_INTEGER) - (order.get(right.contribution_id) ?? Number.MAX_SAFE_INTEGER))
    .map((item) => {
      const view = views.get(item.contribution_id);
      return { ...item, ...(Number.isFinite(view?.order) ? { order: view!.order } : {}) };
    });
}

/** Runtime `slot: "settings"` nav items projected from a page's `PluginDirectory` for non-built-in / installed plugins (host-02). */
export function directorySettingsNavItems(
  shown: readonly string[] = [],
  directory: PluginDirectory = builtinPluginDirectory(),
): DynamicPluginSettingsNavItem[] {
  const scope = [...new Set(shown)] as ProjectPluginId[];
  const placed = settingsEntries(scope, directory);
  const known = new Set<string>(registeredIconNames());
  const builtinIds = new Set(SHIPPED_WORKBENCH_PARTS.map(entry => entry.manifest.plugin_uuid));
  const counts = new Map<string, number>();
  for (const view of placed) {
    if (builtinIds.has(view.plugin_id)) continue;
    counts.set(view.plugin_id, (counts.get(view.plugin_id) ?? 0) + 1);
  }
  return placed.flatMap(view => {
    if (builtinIds.has(view.plugin_id)) return [];
    const section_id = (counts.get(view.plugin_id) ?? 0) > 1 ? `${view.plugin_id}~${view.view_id}` : view.plugin_id;
    if (isHostGlobalSettingsSection(section_id)) return [];
    const icon: PluginIconName = typeof view.icon === "string" && known.has(view.icon) ? view.icon as PluginIconName : "settings";
    return [{
      section_id,
      plugin_id: view.plugin_id,
      label: view.title,
      icon,
      ...(Number.isFinite(view.order) ? { order: view.order } : {}),
    }];
  });
}

export function findPluginSettingsNavItem(sectionId: string): PluginSettingsNavItem | null {
  // Route discovery precedes project selection. Navigation filtering must not
  // make a registered project's settings page unreachable by its own URL.
  return pluginSettingsNavItemsFrom(listWorkbenchUiContributions()).find((item) => item.section_id === sectionId) ?? null;
}
