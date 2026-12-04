/**
 * Which Host call the Host is serving a plugin's call back in, and what to close when that call is over. Its own module so the Host's
 * adapters (`host-adapters.ts`) and the ExtensionHost (`extension-host.ts`) share it without importing each other.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** What a Host call holds open on a plugin's behalf. */
export interface ServedCall {
  onEnd(end: () => void): void;
  /** How long the plugin may hold something of the Host's without a word, running synchronous code (`EXTENSION_HOST_SILENCE_MS`). */
  readonly silenceMs: number;
  /** The plugin held it too long: stop the plugin (its calls fail, what it left open closes). */
  notAnswering(): void;
}

export const serving = new AsyncLocalStorage<ServedCall>();

/**
 * Close `end` with the Host call the plugin made the current call back in: when that call is over, or the plugin stops before it is.
 * Only for what a plugin's call back opens and a later one closes (a database transaction run step by step, `host-adapters.ts`).
 */
export function onServedCallEnd(end: () => void): void {
  served().onEnd(end);
}

/**
 * Bound the plugin's synchronous silence while it holds something open of the Host's that only its synchronous code can close (a
 * database transaction run step by step: its body is synchronous by contract, so between two steps the plugin is running code that
 * nothing else interrupts, and the plugin's write connection waits on it). `step` at every word from the plugin starts the wait over;
 * `done` when it closed, after which `step` starts nothing. How long the whole lasts is not bounded: only a silence of `silenceMs`.
 */
export function watchServedSilence(): { step(): void; done(): void } {
  const call = served();
  let timer: NodeJS.Timeout | undefined, closed = false;
  const arm = () => {
    // Once closed, nothing the plugin holds waits on it: a word after that (the step that closed it, its call going on) starts no wait.
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(() => call.notAnswering(), call.silenceMs);
    timer.unref();
  };
  arm();
  return { step: arm, done: () => {
    closed = true;
    clearTimeout(timer);
    timer = undefined;
  } };
}

function served(): ServedCall {
  const call = serving.getStore();
  if (!call) throw new Error("Not serving a plugin's call");
  return call;
}
