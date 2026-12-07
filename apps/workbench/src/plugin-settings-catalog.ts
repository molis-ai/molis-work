import type { ProjectPluginId } from "@molis-ai/molis-work-contracts/modules/projects";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiContributionDescriptor } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { registeredIconNames } from "@molis-ai/molis-work-design-system";
import { viewContributionId } from "./declared-stages.js";
import { builtinPluginDirectory, settingsEntries } from "./plugin-catalog.js";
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
  settingsIcons = new Map(settingsEntries(builtinPluginDirectory().map((entry) => entry.id))
    .flatMap((view) => view.icon && known.has(view.icon) ? [[view.contribution_id, view.icon as PluginIconName] as const] : []));
  return settingsIcons;
}

/**
 * A settings page's declared inputs, keyed by its view's contribution: its own read action and whether it needs the runtime list.
 * The SDK checks both declarations. The Host does not infer either dependency from the plugin's name or from the other input.
 */
let settingsInputs: ReadonlyMap<string, { action?: ActionDefinition; runtimes: boolean; address: { query: string; hash: string } }> | undefined;
function declaredSettingsInputs(): NonNullable<typeof settingsInputs> {
  settingsInputs ??= new Map(SHIPPED_WORKBENCH_PARTS.flatMap(entry => (entry.manifest.ui?.views ?? []).flatMap(view => {
    if (view.slot !== "settings") return [];
    const declared = view.settings_data?.action;
    const action = declared ? entry.manifest.actions?.find(item => item.capability_id === declared) : undefined;
    // The SDK checks the declaration; the row hands the lists to the shell as the space-joined strings its filter uses.
    const address = { query: (view.settings_address?.query ?? []).join(" "), hash: (view.settings_address?.hash ?? []).join(" ") };
    return [[viewContributionId(entry.manifest, view), { action, runtimes: view.settings_runtimes === true, address }] as const];
  })));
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

export function findPluginSettingsNavItem(sectionId: string): PluginSettingsNavItem | null {
  // Route discovery precedes project selection. Navigation filtering must not
  // make a registered project's settings page unreachable by its own URL.
  return pluginSettingsNavItemsFrom(listWorkbenchUiContributions()).find((item) => item.section_id === sectionId) ?? null;
}
