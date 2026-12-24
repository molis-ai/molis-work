import type { OpenWindows } from "./drafts.js";

/**
 * This window among the open ones of the same browser: a lock held for as long as its page is there, which the browser lets go of
 * however the page ends. Where the browser has no locks no other window is known to be open, and what they wrote is shared.
 */
export function openWindows(): OpenWindows {
  const prefix = "molis-assistant-window:", id = crypto.randomUUID(), kept = "molis.assistant.tab", tab = sessionStorage.getItem(kept) ?? crypto.randomUUID(), locks = navigator.locks as LockManager | undefined;
  let release: (() => void) | undefined;
  const hold = () => { void locks?.request(prefix + id, () => new Promise<void>(resolve => { release = resolve; })).catch(() => undefined); };
  hold();
  sessionStorage.setItem(kept, tab);
  // The page that follows in this window takes over what this one leaves. A page brought back is open again.
  window.addEventListener("pagehide", () => release?.());
  window.addEventListener("pageshow", event => { if (event.persisted) hold(); });
  return {
    id, tab,
    async others() {
      const held = (await locks?.query())?.held ?? [];
      return new Set(held.flatMap(({ name }) => name?.startsWith(prefix) && name !== prefix + id ? [name.slice(prefix.length)] : []));
    },
  };
}
