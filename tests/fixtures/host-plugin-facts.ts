import { PAGE_REGISTRATIONS } from "./shipped-registrations.js";
import { releaseProfile } from "@molis-ai/molis-work-app-local-host";
import { pagePluginDirectory, defaultProjectPluginUuids, mergePluginDirectories } from "@molis-ai/molis-work-app-local-host/testing";
import type { PluginDirectory } from "@molis-ai/molis-work-ui-host";
import { defaultInitialProjectPluginIds } from "@molis-ai/molis-work-module-projects";

/**
 * What the Host adds to a page's view before it is drawn (W5-02 B1): the plugins the page shows, worked out by the Host's own
 * registry, and the plugin directory ending with the built-ins and the Host's marks on them (personal, companions). A test
 * that draws a page without a Host passes its view through here, so the page reads the same facts it would read from the Host.
 */
export function withHostPluginFacts<V extends {
  readonly enabled_plugins?: readonly string[]; readonly plugin_directory?: PluginDirectory;
}>(view: V): V & { shown_plugins: string[]; plugin_directory: PluginDirectory } {
  return { ...view, shown_plugins: [...(view.enabled_plugins ?? defaultInitialProjectPluginIds(PAGE_REGISTRATIONS, defaultProjectPluginUuids(releaseProfile("dev"))))],
    plugin_directory: mergePluginDirectories(view.plugin_directory ?? [], pagePluginDirectory()) };
}
