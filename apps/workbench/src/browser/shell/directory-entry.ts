import { readClientPluginDirectory, readClientPluginTitles } from "../../client-directory.js";
import { mountDirectoryList } from "./directory.js";
import type { Shell } from "./initialization.js";
import type { DirectoryPublishing } from "../publishing/ports.js";
import type { DirectoryPlace } from "./ports.js";

/** The directory on this page: what is in front and where a row leads are the workspace's, names and marks the Host's directory's. */
export const mountDirectory = (page: Pick<Shell, "route" | "treePane" | "workspace" | "tabWorkspace" | "navigation" | "immersiveNavigation">, publishing: () => DirectoryPublishing | null) => {
  const entries = () => readClientPluginDirectory(document);
  const place = (surface: string): DirectoryPlace => {
    const entry = entries().find((one) => one.id === surface);
    return { surface, name: readClientPluginTitles(document)[surface] ?? surface, icon: entry?.icon };
  };
  // The person's own plugins of this space, by the group their view declares, in the plugin panel's order.
  const personal = () =>
    [...document.querySelectorAll<HTMLElement>('[data-plugin-tile][data-rail-group="personal"]:not(.is-available) [data-work-surface-open]')].map((tile) =>
      place(tile.dataset.workSurfaceOpen!),
    );
  return mountDirectoryList({
    route: page.route,
    open: () => page.workspace.dataset.directory !== "closed" && page.treePane.dataset.desktopDirectory === "root",
    places: () => ({
      home: { surface: "home", name: page.tabWorkspace?.homeName() ?? "", icon: "home" },
      personal: personal(),
      groups: (page.tabWorkspace?.shownPlugins() ?? []).filter((surface) => surface !== "home").map(place),
    }),
    front: () => page.tabWorkspace?.front() ?? { plugin: null, item: null },
    drag: (event, node, entry) => page.tabWorkspace?.dragFromDirectory?.(event, node, entry),
    openPlace: (surface, beside) => (beside ? page.tabWorkspace?.openBeside(surface) : page.navigation.openSurfaceEntry(surface)),
    openRow(plugin, row, how) {
      const workspace = page.tabWorkspace;
      if (!workspace) return;
      if (row.collection) workspace.openPlugin(plugin, row.id);
      else if (how === "beside") workspace.openBeside(plugin, row.id, row.title);
      else if (how === "behind") workspace.openBehind?.(plugin, row.id, row.title);
      else workspace.openItem(plugin, row.id, row.title);
    },
    chosen: () => page.immersiveNavigation?.hideDirectory(),
  }, publishing);
};
