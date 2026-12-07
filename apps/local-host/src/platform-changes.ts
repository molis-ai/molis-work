import { realpathSync } from "node:fs";
import type { PlatformShellTopic } from "@molis-ai/molis-work-contracts/platform/shell-events";

/**
 * That Home-wide state the shell itself shows may have changed: the Home's appearance, its sync status, a connection authorization
 * a page is waiting for. The owner says so here; the Host that holds the Home's page bus passes it to `GET /api/events` as one
 * `platform` frame, and each page reads that state again with its own authority (nothing is polled). The word carries only its topic.
 */
type Listener = (topic: PlatformShellTopic) => void;
const LISTENERS = new Map<string, Set<Listener>>();
const KEYS = new Map<string, string>();

/** One Home, however its path is spelled: the page bus is keyed by the real path too (`pluginPagesFor`). */
function homeKey(home: string): string {
  const known = KEYS.get(home);
  if (known !== undefined) return known;
  try { const key = realpathSync(home); KEYS.set(home, key); return key; } catch { return home; }
}

/** `topic` may have changed in `home`. Said synchronously after the owner's own write; the bus does the rest. */
export function platformChanged(home: string, topic: PlatformShellTopic): void {
  for (const listener of LISTENERS.get(homeKey(home)) ?? []) {
    try { listener(topic); } catch { /* one listener's fault stays its own; the write stands */ }
  }
}

/** Hear `home`'s platform changes; the returned function stops it. */
export function onPlatformChange(home: string, listener: Listener): () => void {
  const key = homeKey(home), listeners = LISTENERS.get(key) ?? new Set<Listener>();
  LISTENERS.set(key, listeners);
  listeners.add(listener);
  return () => { listeners.delete(listener); if (!listeners.size && LISTENERS.get(key) === listeners) LISTENERS.delete(key); };
}
