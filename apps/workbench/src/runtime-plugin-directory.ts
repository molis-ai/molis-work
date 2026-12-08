import type { PluginDirectory, PluginDirectoryEntry } from "@molis-ai/molis-work-ui-host";
import { pluginDirectoryFor } from "./plugin-catalog.js";

/**
 * The plugins a page deals with, whoever published them: what the Host's Runtimes run here, then what this build ships that none of them
 * runs (`pluginDirectoryFor`). A page asks it for "the plugin that does this" instead of looking one up in the build's own catalog, so an
 * installed package is found by the declaration a built-in is found by, under the same name, order and key.
 */
export class RuntimePluginDirectory {
  readonly entries: PluginDirectory;

  constructor(running?: PluginDirectory) { this.entries = pluginDirectoryFor(running); }

  /**
   * The plugin a page may point at for a platform service: the first, in the directory's order, whose Manifest declares it uses it (a
   * service block such as `image_generation`, or a permission such as `sources:pull_connector`; `PluginDirectoryEntry.uses`).
   */
  using(service: string): PluginDirectoryEntry | undefined {
    return this.entries.find(entry => entry.uses?.includes(service));
  }
}
