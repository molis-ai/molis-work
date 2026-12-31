import type { ProjectPluginId } from "@molis-ai/molis-work-contracts/modules/projects";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiContributionDescriptor } from "@molis-ai/molis-work-contracts/platform/ui";
import { pluginTextOwner, resolveManifestText, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { registeredIconNames } from "@molis-ai/molis-work-design-system";
import { viewContributionId } from "./declared-stages.js";
import { settingsEntries } from "./plugin-catalog.js";
import type { PluginDirectory } from "./plugin-directory.js";
import type { DynamicPluginSettingsNavItem } from "./settings-view.js";
import { HOSTED_SURFACES } from "./host-surfaces.js";
import { isHostGlobalSettingsSection } from "./platform-settings-registry.js";
import { listWorkbenchUiContributions, WORKBENCH_UI_SLOTS } from "./ui-composition.js";

interface PluginSettingsNavItem {
  readonly section_id: string;
  readonly contribution_id: string;
  readonly surface_id: string;
  readonly plugin_id: string;
  readonly label: string;
  readonly icon: PluginIconName;
  /** Whether this settings view requests the Host's Agent Runtime list. */
  readonly settings_runtimes: boolean;
  readonly settings_mcp_connections: boolean;
  readonly settings_checks: boolean;
  /** The extra address parameters this page reads (BL-543), as the space-joined lists the settings row renders. */
  readonly address: { readonly query: string; readonly hash: string };
  /** Where the Manifest places the view among settings pages; host pages hold 10–90 (settings-sections.ts). */
  readonly order?: number;
}

/** What a settings address may say of the platform's checks: the folder to begin with, and the check to open. */
const CHECKS_PARAMS = ["checks_folder", "checks_open"] as const;
/** The same, read off an address. */
export function checksAddress(query: URLSearchParams): { readonly folder?: string; readonly open?: string } {
  const [folder, open] = CHECKS_PARAMS.map(name => query.get(name)?.slice(0, 200));
  return { ...(folder ? { folder } : {}), ...(open ? { open } : {}) };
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
  readonly settings_checks: boolean;
  readonly settings_data_action?: ActionDefinition;
  readonly address: { readonly query: string; readonly hash: string };
}

/**
 * Derives settings view descriptors directly from any plugin's runtime Manifest (`ui.views` with `slot: "settings"`),
 * shared across installations (host-02).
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
      // The platform's own part of the page (`settings_checks`) reads where to begin.
      query: [...(view.settings_checks ? CHECKS_PARAMS : []), ...view.settings_address?.query ?? []].join(" "),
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
      settings_checks: view.settings_checks === true,
      ...(settings_data_action ? { settings_data_action } : {}),
      address,
    }];
  });
}

/** The directory reads view declarations independently of runtime activation. */
let declaredViews: ReadonlyMap<string, ManifestSettingsViewDescriptor> | undefined;
function settingsByContribution(): ReadonlyMap<string, ManifestSettingsViewDescriptor> {
  declaredViews ??= new Map(HOSTED_SURFACES.flatMap(entry =>
    manifestSettingsViews(entry.manifest).map(view => [view.contribution_id, view] as const)));
  return declaredViews;
}

export function pluginSettingsNavItemsFrom(
  contributions: readonly UiContributionDescriptor[],
): PluginSettingsNavItem[] {
  const declarations = settingsByContribution();
  return contributions
    .filter((item) => (
      item.kind === "settings-page"
      && item.surfaces?.some((surface) => surface.target_slot_id === WORKBENCH_UI_SLOTS.settings.slot_id)
    ))
    .map((item) => {
      const view = declarations.get(item.contribution_id);
      const section_id = view?.section_id ?? item.plugin_id;
      const surface_id = item.surfaces?.find((surface) => surface.target_slot_id === WORKBENCH_UI_SLOTS.settings.slot_id)?.surface_id ?? "settings";
      return {
        section_id,
        contribution_id: item.contribution_id,
        surface_id,
        plugin_id: item.plugin_id,
        label: item.label,
        icon: view?.icon ?? "settings",
        settings_mcp_connections: view?.settings_mcp_connections ?? false,
        settings_checks: view?.settings_checks ?? false,
        settings_runtimes: view?.settings_runtimes ?? false,
        address: view?.address ?? { query: "", hash: "" },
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

/** Project every settings view using the same directory and placement order as the stage. */
export function directorySettingsNavItems(
  shown: readonly string[] = [],
  directory: PluginDirectory = [],
): DynamicPluginSettingsNavItem[] {
  const scope = [...new Set(shown)] as ProjectPluginId[];
  const placed = settingsEntries(scope, directory);
  const known = new Set<string>(registeredIconNames());
  const counts = new Map<string, number>();
  for (const view of placed) {
    counts.set(view.plugin_id, (counts.get(view.plugin_id) ?? 0) + 1);
  }
  return placed.flatMap(view => {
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
