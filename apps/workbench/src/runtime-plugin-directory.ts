import type { PluginDirectory, PluginDirectoryEntry } from "@molis-ai/molis-work-ui-host";
import { pluginDirectoryFor } from "./plugin-catalog.js";

/** Every settings link is resolved against the Host directory of this request. */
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
