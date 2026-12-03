/**
 * Which Host call the Host is serving a plugin's call back in, and what to close when that call is over. Its own module so the Host's
 * adapters (`host-adapters.ts`) and the ExtensionHost (`extension-host.ts`) share it without importing each other.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** What a Host call holds open on a plugin's behalf. */
export interface ServedCall { onEnd(end: () => void): void }

export const serving = new AsyncLocalStorage<ServedCall>();

/**
 * Close `end` with the Host call the plugin made the current call back in: when that call is over, or the plugin stops before it is.
 * Only for what a plugin's call back opens and a later one closes (a database transaction run step by step, `host-adapters.ts`).
 */
export function onServedCallEnd(end: () => void): void {
  const call = serving.getStore();
  if (!call) throw new Error("Not serving a plugin's call");
  call.onEnd(end);
}
