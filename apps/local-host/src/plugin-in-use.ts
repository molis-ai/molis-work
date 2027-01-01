import type { PluginInUseBy } from "@molis-ai/molis-work-contracts/platform/plugin-trust";

// Replacing a plugin ends whatever runs in it. What somebody is in the middle of is waited for with the installation let go, so that switching it off or
// uninstalling it meanwhile is never held up by it: for a trial that is renewed (S-plugin-trial), and for the person who would rather wait.

export interface PluginInUse {
  readonly by: readonly PluginInUseBy[];
  /** Resolves as soon as one of these calls is over. */
  readonly ended: Promise<void>;
}

/** What an attempt answers that found, holding the installation, that somebody has begun something again. */
export const IN_USE = Symbol("the plugin is in use");

export interface WaitForFree {
  underWay(): Promise<PluginInUse | undefined>;
  /** Throws once the change is not to be made any more. Asked before each wait and each attempt. */
  stands(): void;
  readonly signal?: AbortSignal;
  /** Who is waited for now: told again each time that changes. */
  waiting?(by: readonly PluginInUseBy[]): void;
}

/** Makes the change once nobody is in the middle of anything with the plugin, and tries again each time one of them is done. */
export async function onceFree<T>(wait: WaitForFree, attempt: () => Promise<T | typeof IN_USE>): Promise<T> {
  const { signal } = wait;
  let leave = (): void => undefined;
  const gone = new Promise<never>((_resolve, reject) => { leave = () => { reject(signal!.reason); }; });
  gone.catch(() => { /* Heard where something is waited for. */ });
  signal?.addEventListener("abort", leave, { once: true });
  try {
    for (;;) {
      signal?.throwIfAborted();
      wait.stands();
      const use = await wait.underWay();
      if (use) {
        wait.waiting?.(use.by);
        await Promise.race([use.ended, gone]);
        continue;
      }
      const made = await attempt();
      if (made !== IN_USE) return made;
    }
  } finally { signal?.removeEventListener("abort", leave); }
}
