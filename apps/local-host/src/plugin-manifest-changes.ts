import { EventEmitter } from "node:events";
import { resolveHomeDirectory } from "@molis-ai/molis-work-storage";

const changes = new EventEmitter();
// R8, P1 protocol: installation and activation share one invalidation event.
const PLUGIN_CHANGED = "plugin.changed";

/** An invalidation only. Readers re-read the committed declarations for their own scope. */
export function pluginChanged(home?: string): void {
  changes.emit(PLUGIN_CHANGED, home && resolveHomeDirectory(home));
}

export function onPluginChanged(listener: (home?: string) => void): () => void {
  changes.on(PLUGIN_CHANGED, listener);
  return () => { changes.off(PLUGIN_CHANGED, listener); };
}
