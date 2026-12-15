import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { listPluginSettingsNavItems } from "./plugin-settings-catalog.js";
import { listedSettingsSections, settingsGroupLabel, settingsRowLabel } from "./platform-settings-registry.js";
import type { DynamicPluginSettingsNavItem } from "./settings-view.js";

/**
 * The one list of global settings categories: the platform's (`platform-settings-registry.ts`) and the plugins'. The independent settings page and the settings cover in the
 * workbench both draw from it, so a category never exists in one and not the other (specs/archive/page-interaction-flow).
 *
 * Host pages carry a fixed order and a group. A plugin's settings page is placed by the `order` its Manifest
 * gives the view: it joins the group of the host page it follows, or 插件 after all of them. Nothing here names
 * a plugin.
 */
interface GlobalSettingsSection {
  readonly id: string;
  readonly label: string;
  readonly icon: PluginIconName;
  readonly group: string;
  readonly kind: "host" | "plugin";
  /** A plugin page's own address parameters (BL-543), space-joined for the row the shell reads; host pages read the shell's table. */
  readonly addressQuery: string;
  readonly addressHash: string;
  readonly generation?: string;
  readonly digest?: string;
}

/** A host settings page's name in the person's language, for text that points at the page; undefined for an id that is no host page. */
export function hostSettingsSectionLabel(id: string): string | undefined {
  const section = listedSettingsSections().find(entry => entry.id === id);
  return section ? settingsRowLabel(section.id) : undefined;
}

/** Plugin pages past every host page share one group. */
const HOST_ORDER_END = 100;

function globalSettingsSections(
  shown: readonly string[] | undefined,
  dynamicPlugins: readonly DynamicPluginSettingsNavItem[] = [],
): GlobalSettingsSection[] {
  const hostSections = listedSettingsSections();
  const builtinPluginNav = listPluginSettingsNavItems(shown);
  const coveredPluginIds = new Set(builtinPluginNav.map(item => item.plugin_id));
  const coveredSectionIds = new Set([...hostSections.map(item => item.id), ...builtinPluginNav.map(item => item.section_id)]);
  const bySection = new Map<string, DynamicPluginSettingsNavItem>();
  for (const item of dynamicPlugins) {
    if (coveredPluginIds.has(item.plugin_id) || coveredSectionIds.has(item.section_id)) continue;
    const prior = bySection.get(item.section_id);
    if (!prior || (!prior.installation_generation && item.installation_generation) || (!prior.manifest_digest && item.manifest_digest)) {
      bySection.set(item.section_id, item);
    }
  }
  const dynamicNav = [...bySection.values()];
  const placed = [
    ...hostSections.map(({ id, row }) => ({ id, label: settingsRowLabel(id), icon: row.icon, group: settingsGroupLabel(id), order: row.order, kind: "host" as const, addressQuery: "", addressHash: "", generation: undefined as string | undefined, digest: undefined as string | undefined })),
    ...builtinPluginNav.map((item) => ({
      id: item.section_id,
      label: item.label,
      icon: item.icon as PluginIconName,
      order: item.order ?? Number.MAX_SAFE_INTEGER,
      group: "",
      kind: "plugin" as const,
      addressQuery: item.address.query,
      addressHash: item.address.hash,
      generation: undefined as string | undefined,
      digest: undefined as string | undefined,
    })),
    ...dynamicNav.map((item) => ({
      id: item.section_id,
      label: item.label,
      icon: (item.icon ?? "settings") as PluginIconName,
      order: item.order !== undefined && Number.isFinite(item.order) ? item.order : Number.MAX_SAFE_INTEGER,
      group: "",
      kind: "plugin" as const,
      addressQuery: item.address?.query ?? "",
      addressHash: item.address?.hash ?? "",
      generation: item.installation_generation,
      digest: item.manifest_digest,
    })),
  ].sort((left, right) => left.order - right.order);
  let group = settingsGroupLabel(hostSections[0]!.id);
  return placed.map((section) => {
    if (section.kind !== "plugin") group = section.group;
    const own = section.kind === "plugin" ? (section.order < HOST_ORDER_END ? group : uiText.text("workbench.settings-sections.plugins")) : section.group;
    return {
      id: section.id, label: section.label, icon: section.icon, group: own, kind: section.kind,
      addressQuery: section.addressQuery, addressHash: section.addressHash,
      ...(section.generation ? { generation: section.generation } : {}),
      ...(section.digest ? { digest: section.digest } : {}),
    };
  });
}

/** The same list, split where the group changes, for a navigation with group labels. */
export function groupedGlobalSettingsSections(
  shown?: readonly string[],
  dynamicPlugins: readonly DynamicPluginSettingsNavItem[] = [],
): { group: string; sections: GlobalSettingsSection[] }[] {
  const groups: { group: string; sections: GlobalSettingsSection[] }[] = [];
  for (const section of globalSettingsSections(shown, dynamicPlugins)) {
    const last = groups.at(-1);
    if (last?.group === section.group) last.sections.push(section);
    else groups.push({ group: section.group, sections: [section] });
  }
  return groups;
}
