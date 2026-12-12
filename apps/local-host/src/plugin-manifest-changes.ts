import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import { resolveHomeDirectory } from "@molis-ai/molis-work-storage";

const changes = new EventEmitter();
// R8, P1 protocol: installation and activation share one invalidation event.
const PLUGIN_CHANGED = "plugin.changed";

const rounds = new AsyncLocalStorage<{ home: string; changed: boolean; open: boolean }>();
// Readers can run between starts, before the round sends its one notification.
export let pluginManifestRevision = 0;

/** Only changes made by this round are grouped. Other starts, even in the same Home, stay immediate. */
export async function inPluginChangeRound<T>(home: string, run: () => Promise<T>): Promise<T> {
  const round = { home: resolveHomeDirectory(home), changed: false, open: true };
  try { return await rounds.run(round, run); }
  finally {
    // A callback started by a plugin can outlive the round whose async context it inherited.
    round.open = false;
    if (round.changed) changes.emit(PLUGIN_CHANGED, round.home);
  }
}

/** An invalidation only. Readers re-read the committed declarations for their own scope. */
export function pluginChanged(home?: string): void {
  pluginManifestRevision++;
  const key = home && resolveHomeDirectory(home), round = rounds.getStore();
  if (round?.open && round.home === key) round.changed = true;
  else changes.emit(PLUGIN_CHANGED, key);
}

export function onPluginChanged(listener: (home?: string) => void): () => void {
  changes.on(PLUGIN_CHANGED, listener);
  return () => { changes.off(PLUGIN_CHANGED, listener); };
}
