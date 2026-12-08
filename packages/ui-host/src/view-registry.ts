import type {
  TextRef,
  UiIconDeclaration,
  UiViewCreateEntry,
  UiViewDeclaration,
  UiViewGroup,
  UiViewRail,
  UiViewSlot,
  UiViewStartEntry,
  UiViewIntakeEntries,
} from "@molis-ai/molis-work-contracts/platform/ui";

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
  order: number;
  /** The rail group a navigator or island view is listed in; null is 更多. */
  group: UiViewGroup | null;
  /** A navigator view's place in the rail apart from its group (`core` backbone, `extend`), and whether the Dock keeps it by default. */
  rail?: UiViewRail;
  pinned_default?: true;
  creates?: UiViewCreateEntry;
  start?: UiViewStartEntry;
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
          ...(view.context_binding ? { context_binding: view.context_binding } : {}),
          order: view.order ?? 100,
          group: view.group ?? null,
          ...(view.rail ? { rail: view.rail } : {}),
          ...(view.pinned_default === true ? { pinned_default: true as const } : {}),
          ...(view.creates ? { creates: { ...view.creates } } : {}),
          ...(view.start ? { start: { ...view.start } } : {}),
        });
      }
    }
    // Views of one `order`: one plugin's keep their view ids' order (copies of one plugin keep the order they came in); different plugins'
    // are told apart by what they declare, the view's title, then the plugin's name and the view's id. A plugin's identity is a UUID,
    // which says nothing a person reads, so it only settles two plugins alike in every one of those.
    this.#views = views.sort((left, right) =>
      left.order - right.order
      || (left.plugin_id === right.plugin_id ? compareText(left.view_id, right.view_id)
        : compareText(left.title, right.title)
          || compareText(left.plugin_title, right.plugin_title)
          || compareText(left.view_id, right.view_id)
          || compareText(left.plugin_id, right.plugin_id)));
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

/** The same order on every machine: by UTF-16 code units, never by the runtime's locale. */
function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
