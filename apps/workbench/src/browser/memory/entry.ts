import { mountMemoryPage } from "./page.js";
import { mountMemorySide } from "./side.js";
import type { SideTarget } from "./open.js";
import { watchElsewhere } from "./store.js";

interface MemoryHost { readonly root: HTMLElement; readonly mountPluginClient?: (root: HTMLElement) => { signal: AbortSignal } | null }
declare global {
  /** Draws the block on the right; the shell's loader brings this program when it is first asked for (`memory/loader.ts`). */
  var molisMemorySide: ((root: HTMLElement) => (target: SideTarget) => void) | undefined;
}
globalThis.molisWorkbenchPluginFactories ||= {};
globalThis.molisWorkbenchPluginFactories.memory = (host: MemoryHost) => {
  const page = host.root.querySelector<HTMLElement>("[data-memory-page]");
  if (page) mountMemoryPage(page, host.mountPluginClient?.(host.root)?.signal);
};
globalThis.molisMemorySide = mountMemorySide;
watchElsewhere();
