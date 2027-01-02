import type {
  TextRef,
  UiIconDeclaration,
  UiViewCreateEntry,
  UiViewDeclaration,
  UiViewGroup,
  UiViewRail,
  UiViewSlot,
  UiViewIntakeEntries,
} from "@molis-ai/molis-work-contracts/platform/ui";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import type { PluginDirectory, PluginDirectoryEntry } from "./text-sources.js";

/**
 * Where the shell should place one Plugin view. The Host owns the regions and
 * their order; a Plugin only states which region it belongs to.
 */
export interface UiPlacedView {
  plugin_id: string;
  plugin_title: string;
  view_id: string;
  slot: UiViewSlot;
  title: string;
  contribution_id: string;
  icon: string | null;
  icon_svg_data_uri?: string;
  accepts_objects: boolean;
  context_binding?: "focused-object";
  side_width?: "half";
  keys?: string;
  order: number;
  /** The rail group a navigator or island view is listed in; null is 更多. */
  group: UiViewGroup | null;
  /** A navigator view's place in the rail apart from its group (`core` backbone, `extend`), and whether the Dock keeps it by default. */
  rail?: UiViewRail;
  pinned_default?: true;
  creates?: UiViewCreateEntry;
}

/** What the registry reads of a Manifest: who it is and where its views are placed. */
export interface UiViewRegistryManifest {
  readonly plugin_id: string;
  readonly name: string;
  /** A Manifest's own views; the directory's also carry what the Host placed on them from the plugin's intakes. */
  readonly ui: {
    readonly icon?: UiIconDeclaration;
    readonly icon_svg_data_uri?: string;
    readonly views?: readonly (Omit<UiViewDeclaration, "title_text" | "icon" | "toolbar_actions"> & {
      readonly title_text?: TextRef;
      readonly icon?: UiIconDeclaration;
      readonly icon_svg_data_uri?: string;
      readonly toolbar_actions?: readonly unknown[];
    } & UiViewIntakeEntries)[];
  };
}

export interface UiViewRegistryInput<Manifest extends UiViewRegistryManifest = UiViewRegistryManifest> {
  manifest: Manifest;
  /** Only enabled Plugins are placed. A disabled Plugin leaves no gap behind. */
  enabled: boolean;
}

type RegisteredView<Manifest extends UiViewRegistryManifest> = UiPlacedView & { readonly manifest: Manifest };

function detachedView({ manifest: _manifest, ...view }: RegisteredView<UiViewRegistryManifest>): UiPlacedView {
  return view;
}

function defaultContributionId(manifest: UiViewRegistryManifest, viewId: string): string {
  return `${manifest.plugin_id}.${viewId}`;
}

/**
 * Derives the shell's navigation and work surfaces from Manifests.
 *
 * This replaces hand-written per-plugin branches: adding a Plugin means adding
 * a Manifest, not editing the shell.
 */
export class UiViewRegistry<Manifest extends UiViewRegistryManifest = UiViewRegistryManifest> {
  readonly #views: RegisteredView<Manifest>[];

  constructor(entries: readonly UiViewRegistryInput<Manifest>[]) {
    const views: RegisteredView<Manifest>[] = [];
    for (const entry of entries) {
      if (!entry.enabled) continue;
      const manifest = entry.manifest;
      for (const view of manifest.ui.views ?? []) {
        const viewIcon = typeof view.icon === "string" ? view.icon : null;
        const viewSvg = view.icon_svg_data_uri;
        const icon = viewIcon ?? (viewSvg ? null : typeof manifest.ui.icon === "string" ? manifest.ui.icon : null);
        const iconSvgDataUri = viewIcon ? undefined : (viewSvg ?? manifest.ui.icon_svg_data_uri);
        views.push({
          manifest,
          plugin_id: manifest.plugin_id,
          plugin_title: manifest.name,
          view_id: view.view_id,
          slot: view.slot,
          title: view.title,
          contribution_id: view.contribution_id ?? defaultContributionId(manifest, view.view_id),
          icon,
          ...(iconSvgDataUri ? { icon_svg_data_uri: iconSvgDataUri } : {}),
          accepts_objects: view.accepts_objects === true,
          ...(view.slot === "side" && view.keys ? { keys: view.keys } : {}),
          ...(view.context_binding ? { context_binding: view.context_binding } : {}),
          ...(view.side_width ? { side_width: view.side_width } : {}),
          order: view.order ?? 100,
          group: view.group ?? null,
          ...(view.rail ? { rail: view.rail } : {}),
          ...(view.pinned_default === true ? { pinned_default: true as const } : {}),
          ...(view.creates ? { creates: { ...view.creates } } : {}),
        });
      }
    }
    // Compare the same keys for every pair. Mixing per-plugin and cross-plugin orders creates cycles.
    this.#views = views.sort((left, right) =>
      left.order - right.order
      || compareCodeUnits(left.title, right.title)
      || compareCodeUnits(left.plugin_title, right.plugin_title)
      || compareCodeUnits(left.view_id, right.view_id)
      || compareCodeUnits(left.plugin_id, right.plugin_id));
  }

  /** Views for one region, already in the order the shell should render them. */
  slot(slot: UiViewSlot): UiPlacedView[] {
    return this.#views.filter(view => view.slot === slot).map(detachedView);
  }

  /** The same placement order, with the original input for consumers that also own a directory key. */
  placements(slot: UiViewSlot): { manifest: Manifest; view: UiPlacedView }[] {
    return this.#views.filter(view => view.slot === slot).map(({ manifest, ...view }) => ({ manifest, view }));
  }

  views(): UiPlacedView[] {
    return this.#views.map(detachedView);
  }

  view(pluginId: string, viewId: string): UiPlacedView | null {
    const found = this.#views.find((item) => item.plugin_id === pluginId && item.view_id === viewId);
    return found ? detachedView(found) : null;
  }
}

/** One view a directory entry places in a slot, with its plugin's UUID. */
export interface PlacedDirectoryView {
  readonly id: string;
  readonly entry: PluginDirectoryEntry;
  readonly view: UiPlacedView;
}

export type DirectoryRegistry = UiViewRegistry<PluginDirectoryEntry>;

export function directoryEntryEnabled(entry: PluginDirectoryEntry, active: ReadonlySet<string>): boolean {
  return active.has(entry.plugin_id);
}

/**
 * Every plugin view follows the same UUID selection from its partition.
 */
export function directoryRegistry(directory: PluginDirectory, enabled: readonly string[]): DirectoryRegistry {
  const active = new Set(enabled);
  return new UiViewRegistry(directory.map(entry => ({ manifest: entry, enabled: directoryEntryEnabled(entry, active) })));
}

/**
 * The directory's views in one slot, in the order the Manifests declare (ties as `UiViewRegistry` breaks them). A plugin is placed only when
 * the partition selects its UUID. The shell's rail and the Host's
 * project home both place plugins by this one rule.
 */
export function placedDirectoryViews(registry: DirectoryRegistry, slot: "navigator" | "island" | "side" | "stage"): PlacedDirectoryView[] {
  return registry.placements(slot).map(({ manifest, view }) => ({ id: manifest.plugin_id, entry: manifest, view }));
}

/** Creation entries follow the enabled navigation views in declaration order, then the islands. */
export function creatableKinds(enabled: readonly string[], directory: PluginDirectory) {
  const registry = directoryRegistry(directory, enabled);
  return [...registry.slot("navigator"), ...registry.slot("island")]
    .flatMap(({ plugin_id, creates }) => creates ? [{ plugin_id, ...creates }] : []);
}

/** Enabled plugins that declare a stage view and no navigator or island view: they open at their stage, after the rail's views. */
export function stageOnlyDirectoryViews(registry: DirectoryRegistry): PlacedDirectoryView[] {
  const placed = new Set([...placedDirectoryViews(registry, "navigator"), ...placedDirectoryViews(registry, "island")].map(item => item.id));
  const seen = new Set<string>();
  return placedDirectoryViews(registry, "stage").filter(item => {
    if (placed.has(item.id) || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}
