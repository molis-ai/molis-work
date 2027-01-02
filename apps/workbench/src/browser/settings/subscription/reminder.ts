import { pageSessionScope } from "../../../account-cache-key.js";
import { lifecycle, lifecycleNotice, observeNotice } from "./cloud.js";

/** Only a foreground session entering a space or returning to it requests the current reminder. */
export function cloudReminder(signal: AbortSignal) {
  const scope = () => pageSessionScope(document.querySelector<HTMLMetaElement>('meta[name="molis-work-page-session"]')?.content);
  const initial = scope();
  let space: string | undefined, generation = 0;
  let remove: (() => void) | undefined;
  const clear = () => {
    generation++;
    space = undefined;
    remove?.();
    remove = undefined;
  };
  signal.addEventListener("abort", clear, { once: true });
  document.addEventListener("visibilitychange", () => { if (document.hidden) clear(); }, { signal });
  return (id?: string) => {
    if (id === space) return;
    clear();
    if (!initial || !id || document.hidden || signal.aborted || initial !== scope()) return;
    space = id;
    const turn = generation;
    const current = () => turn === generation && !signal.aborted && scope() === initial && !globalThis.molisWorkAccountTransition?.preparing;
    void lifecycle(id, signal).then(cloud => {
      if (!cloud?.noticeId || cloud.acknowledged || !current() || document.hidden) return;
      const text = lifecycleNotice(cloud);
      if (!text) return;
      const card = document.createElement("aside");
      card.setAttribute("role", "status");
      card.dataset.subscriptionReminder = "";
      card.style.cssText = "position:fixed;right:12px;bottom:12px;z-index:95;box-sizing:border-box;width:min(360px,calc(100vw - 24px));padding:14px;border-radius:14px;background:var(--popover);box-shadow:var(--lift-3);color:var(--ink);font:13px/1.6 var(--font);overflow-wrap:anywhere";
      const message = document.createElement("div");
      message.textContent = text;
      const close = document.createElement("button");
      close.type = "button";
      close.className = "mw-btn mw-btn--secondary mw-btn--sm";
      close.textContent = globalThis.t.text("common.control.close");
      close.style.marginTop = "8px";
      card.append(message, close);
      document.body.append(card);
      const stop = observeNotice(message, id, cloud.noticeId, current);
      const release = globalThis.molisWorkAccountTransition?.page(card, async () => {}, clear, clear);
      remove = () => { stop(); release?.(); card.remove(); };
      close.addEventListener("click", () => { remove?.(); remove = undefined; });
    });
  };
}
