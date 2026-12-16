import type { ScrollFollower } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { Session } from "./types.js";

type Position = { top: number; state: ScrollFollower["state"] };

/** Only numeric positions and the reader's choice to follow, per tab. The key
 * stays with the mounted conversation even while the chooser changes project. */
export function readingPlaces(thread: HTMLElement, panel: HTMLElement, session: Session, scoped: (name: string) => string,
  follow: () => ScrollFollower | undefined, signal: AbortSignal) {
  let key = "", restore: Position | undefined, frame = 0;
  // A short transcript is bottom-aligned. Merely releasing scrollTop still lets the spare space
  // above the first sentence disappear when a reply arrives. Preserve it once, at hand-off.
  const align = (state: ScrollFollower["state"]) => {
    if (state === "following") {
      thread.style.removeProperty("--reading-lead");
      panel.style.removeProperty("--reading-extent");
      panel.style.removeProperty("--reading-content");
      return;
    }
    if (!key || panel.hidden || panel.dataset.record || panel.hasAttribute("data-max")) return;
    // Measure once against the actual containing block. The dock can change height while
    // the person is reading, and switches between absolute and fixed placement on resize.
    const height = panel.offsetHeight, extent = height + parseFloat(getComputedStyle(panel).bottom);
    const lead = !thread.scrollTop && thread.scrollHeight <= thread.clientHeight
      ? parseFloat(getComputedStyle(thread, "::before").marginTop) : 0;
    if (lead > 0) {
      thread.style.setProperty("--reading-lead", lead + "px");
      // Only the unused part can give way. A tall draft still has to leave a readable conversation.
      panel.style.setProperty("--reading-content", height - lead + "px");
    }
    // Long transcripts have no spare space, but the first/last board can still resize the sheet.
    if (extent > 0) panel.style.setProperty("--reading-extent", extent + "px");
  };
  const remember = () => {
    const owner = follow();
    if (!key || !owner || restore || panel.hidden || panel.dataset.record) return;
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
  thread.addEventListener("toggle", event => {
    const details = event.target;
    if (!(details instanceof HTMLDetailsElement) || !details.matches(".assistant-steps, .assistant-activity-fold, .assistant-activity-raw")) return;
    const body = details.firstElementChild?.nextElementSibling;
    if (details.open) body?.removeAttribute("hidden");
    else body?.setAttribute("hidden", "until-found");
  }, { signal, capture: true });
  thread.addEventListener("focusin", event => {
    if (event.target instanceof Element) event.target.closest<HTMLElement>("[data-mw-step]")?.setAttribute("data-step-focus", "");
  }, { signal });
  thread.addEventListener("focusout", event => {
    const row = event.target instanceof Element && event.target.closest("[data-mw-step]");
    if (!row) return;
    const release = () => { if (!row.contains(document.activeElement)) row.removeAttribute("data-step-focus"); };
    if (event.relatedTarget === null) queueMicrotask(release);
    else if (!(event.relatedTarget instanceof Node) || !row.contains(event.relatedTarget)) row.removeAttribute("data-step-focus");
  }, { signal });
  thread.addEventListener("click", event => {
    if (!(event.target instanceof Element)) return;
    const summary = event.target.closest("summary");
    if (summary?.parentElement) {
      if (summary.parentElement.dataset.plain === "true") { event.preventDefault(); return; }
      summary.parentElement.dataset.userToggled = "";
      summary.nextElementSibling?.removeAttribute("hidden");
    }
    if (summary || event.target.closest(".assistant-msg-more, .assistant-code-more, .assistant-attachment, [data-assistant-object]")) read();
  }, { signal, capture: true });
  signal.addEventListener("abort", leave, { once: true });
  return { leave, show, remember, read, align };
}
