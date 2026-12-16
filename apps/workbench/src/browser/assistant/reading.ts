import type { ScrollFollower } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { Session } from "./types.js";

type Position = { top: number; state: ScrollFollower["state"] };

/** Only numeric positions and the reader's choice to follow, per tab. The key
 * stays with the mounted conversation even while the chooser changes project. */
export function readingPlaces(thread: HTMLElement, panel: HTMLElement, session: Session, scoped: (name: string) => string,
  follow: () => ScrollFollower | undefined, signal: AbortSignal) {
  let key = "", restore: Position | undefined, frame = 0;
  const remember = () => {
    const owner = follow();
    if (!key || !owner || restore || panel.hidden) return;
    const state = owner.state;
    try {
      if (state === "following") sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify({ state, top: thread.scrollTop }));
    } catch { /* The browser can disable session storage. Reading in place still works. */ }
  };
  const leave = () => {
    remember();
    key = ""; restore = undefined; session.unseen = false;
    cancelAnimationFrame(frame); frame = 0;
    follow()?.resume();
  };
  const land = () => {
    frame = 0;
    if (!restore || panel.hidden) return;
    const wanted = restore;
    restore = undefined;
    const owner = follow();
    if (wanted.state === "detached") { owner?.restore(wanted.top); owner?.release(); }
    else owner?.pin();
  };
  const show = () => {
    const next = session.curId && session.view?.work.work_id === session.curId
      ? scoped("reading:" + encodeURIComponent(JSON.stringify([session.curId, session.curEvent]))) : "";
    if (next !== key) {
      leave();
      key = next;
      if (!key) return;
      try {
        const saved = JSON.parse(sessionStorage.getItem(key) || "null");
        if (saved?.state === "detached" && Number.isFinite(saved.top)) restore = saved;
      } catch { /* No usable reading position. */ }
      if (restore) follow()?.release();
    }
    if (restore && !panel.hidden && !frame) frame = requestAnimationFrame(land);
    return Boolean(restore);
  };
  const read = () => { restore = undefined; follow()?.release(); };
  thread.addEventListener("scroll", remember, { passive: true, signal });
  window.addEventListener("pagehide", remember, { signal });
  thread.addEventListener("beforematch", event => {
    if (!(event.target instanceof Element)) return;
    read();
    for (let node = event.target.closest("details"); node; node = node.parentElement?.closest("details") ?? null) {
      node.open = true; node.dataset.userToggled = "";
    }
  }, { signal, capture: true });
  thread.addEventListener("click", event => {
    if (!(event.target instanceof Element)) return;
    const summary = event.target.closest("summary");
    if (summary?.parentElement) summary.parentElement.dataset.userToggled = "";
    if (summary || event.target.closest(".assistant-msg-more, .assistant-code-more, .assistant-attachment, [data-assistant-object]")) read();
  }, { signal, capture: true });
  signal.addEventListener("abort", leave, { once: true });
  return { leave, show, remember, read };
}
