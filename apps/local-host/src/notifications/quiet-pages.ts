import { pluginTabTitles } from "@molis-ai/molis-work-app-workbench";
import type { NotificationSettings } from "@molis-ai/molis-work-contracts/services/notifications";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { effectivePageDirectory } from "../plugin-directory.js";
import type { LocalWebCatalogRunner } from "../web-project-settings.js";

/** The project's first page. It is a fixed entry of the workbench rail, not a plugin, so no project lists it. */
const PROJECT_HOME_PAGE = "home";

/**
 * The pages a quiet time can name, by the ids the workbench rail reports (PG-036). A page is available when the plugin
 * declares a rail or island entry and is a member of at least one partition in the current catalog. The project home is always included.
 */
export function installedPagesPort(withCatalog: LocalWebCatalogRunner, homeDirectory: string): () => Promise<readonly string[]> {
  return () => withCatalog({ homeDirectory }, catalog => {
    const pages = new Set<string>([PROJECT_HOME_PAGE]);
    for (const project of catalog.listPartitions()) {
      const members = new Set(catalog.projectPluginMembership(project.project_id).plugins);
      for (const entry of effectivePageDirectory(project.project_id, homeDirectory)) {
        if (members.has(entry.plugin_id) && entry.ui.views.some(view => view.slot === "navigator" || view.slot === "island")) pages.add(entry.plugin_id);
      }
    }
    return [...pages];
  });
}

/**
 * The same as the person picks them: each page id from `installedPagesPort` with the name the workbench rail
 * shows for it. A quiet time applies across projects, so names come from the whole Home’s directory.
 */
export function pageChoices(pages: readonly string[], homeDirectory: string): NotificationSettings["pages"] {
  const titles = pluginTabTitles(effectivePageDirectory(undefined, homeDirectory));
  return pages.map(page => ({ page_id: page, label: page === PROJECT_HOME_PAGE ? t.text("workbench.project-home.project-home") : titles[page] ?? t.text("workbench.immersive-shell.plugin") }));
}
