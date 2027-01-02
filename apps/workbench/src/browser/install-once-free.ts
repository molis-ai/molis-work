import type { PluginInUseBy } from "@molis-ai/molis-work-contracts/platform/plugin-trust";

interface InstallPorts<Done> {
  /** Puts it in. `now`: also where somebody is in the middle of something with the version that is there, which ends. */
  confirm(now: boolean): Promise<Done & { readonly in_use?: readonly PluginInUseBy[] }>;
  /** Answers as soon as one of those who use it is done, with who is left. `signal`: nobody waits for that any more. */
  wait(signal: AbortSignal): Promise<{ readonly in_use: readonly PluginInUseBy[] }>;
  /** Who it waits for, each time that changes. */
  waiting(by: readonly PluginInUseBy[]): void;
  /** Whether the place they pressed in is still there: with it goes the press. Asked before each step. */
  stands(): boolean;
}

/**
 * The person's one press on "put it in": it goes in once nobody is in the middle of anything with the plugin, and until then they may have it done now or
 * leave it (S-package-install-sheet). The page asks for each step itself, so that nothing goes in once it is gone or they went somewhere else. Answers null when they left it.
 */
export function installOnceFree<Done>({ confirm, wait, waiting, stands }: InstallPorts<Done>): { readonly done: Promise<Done | null>; now(): void; leave(): void } {
  let press: (name: "now" | "leave") => void = () => {}, left = false;
  const pressed = new Promise<"now" | "leave">(resolve => { press = resolve; }), over = new AbortController();
  const run = async (): Promise<Done | null> => {
    for (let now = false; ;) {
      if (left || !stands()) return null;
      const answer = await confirm(now);
      let by = answer.in_use ?? [];
      if (!by.length) return answer;
      while (by.length && !now) {
        waiting(by);
        const next = await Promise.race([pressed, wait(over.signal)]);
        if (next === "leave" || left || !stands()) return null;
        if (next === "now") now = true; else by = next.in_use;
      }
    }
  };
  return { done: run().finally(() => over.abort()), now: () => press("now"), leave: () => { left = true; press("leave"); } };
}
