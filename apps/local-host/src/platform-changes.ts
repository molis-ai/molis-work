import { homeListeners } from "./home-tables.js";
import type { PlatformShellTopic } from "@molis-ai/molis-work-contracts/platform/shell-events";

/**
 * That Home-wide state the shell itself shows may have changed: the Home's appearance, its sync status, a connection authorization
 * a page is waiting for. The owner says so here; the Host that holds the Home's page bus passes it to `GET /api/events` as one
 * `platform` frame, and each page reads that state again with its own authority (nothing is polled). The word carries only its topic.
 */
type Listener = (topic: PlatformShellTopic) => void;
/** One Home, however its path is spelled. */
const LISTENERS = homeListeners<Listener>("platform-changes");

/** `topic` may have changed in `home`. Said synchronously after the owner's own write; the bus does the rest. */
export function platformChanged(home: string, topic: PlatformShellTopic): void {
  for (const listener of LISTENERS.of(home)) {
    try { listener(topic); } catch { /* one listener's fault stays its own; the write stands */ }
  }
}

/** Hear `home`'s platform changes; the returned function stops it. */
export const onPlatformChange = (home: string, listener: Listener): (() => void) => LISTENERS.add(home, listener);
