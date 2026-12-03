/**
 * Handles a Host service gives a plugin that outlive the call they were given in. A function the Host hands a plugin in a call is
 * dropped when that call is over (`extension-host.ts`); a background run or a kept job is the activation's, and the plugin cancels it
 * from a later call. So a service marks such a handle with the promise its life ends with, and its functions are dropped when that
 * promise settles (or the plugin stops), not when the call that made it ends.
 */
const lifetimes = new WeakMap<object, PromiseLike<unknown>>();

/** Mark `handle`: its functions stay callable until `until` settles. */
export function outlivesCall<T extends object>(handle: T, until: PromiseLike<unknown>): T {
  lifetimes.set(handle, until);
  return handle;
}

/** The promise a marked handle's life ends with; none for any other value. */
export const handleLifetime = (value: object): PromiseLike<unknown> | undefined => lifetimes.get(value);
