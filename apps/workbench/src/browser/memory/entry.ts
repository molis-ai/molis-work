import { mountMemoryPage } from "./page.js";
import { mountNoted } from "./noted.js";
import { mountMemorySide } from "./side.js";
import type { SideTarget } from "./open.js";
import { watchElsewhere } from "./store.js";

interface MemoryHost { readonly root: HTMLElement; readonly mountPluginClient?: (root: HTMLElement) => { signal: AbortSignal } | null }
declare global {
  /** Draws the block on the right; the shell's loader brings this program when it is first asked for (`memory/loader.ts`). */
  var molisMemorySide: ((root: HTMLElement) => (target: SideTarget, along?: boolean) => void) | undefined;
  /** Draws 「已记录…」 under a plugin's latest answer, brought the same way once something was kept there. */
  var molisMemoryNotedLine: typeof mountNoted | undefined;
}
// The page and the block beside it each ask for this program, whichever is opened first. The second time it is here already: there is one
// reading of the memories, and what is changed in one is changed in the other.
if (!globalThis.molisMemorySide) {
  globalThis.molisWorkbenchPluginFactories ||= {};
  globalThis.molisWorkbenchPluginFactories.memory = (host: MemoryHost) => {
    const page = host.root.querySelector<HTMLElement>("[data-memory-page]");
    if (page) mountMemoryPage(page, host.mountPluginClient?.(host.root)?.signal);
  };
  globalThis.molisMemorySide = mountMemorySide;
  globalThis.molisMemoryNotedLine = mountNoted;
  watchElsewhere();
}
