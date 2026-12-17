import type { ScrollFollower } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { Session } from "./types.js";

type Position = { top: number; run?: string; offset?: number };

/** A saved place contains only the run identity and pixel offsets. When newer
 * rounds have shifted the page boundary, locate that run in fresh authorised
 * history. A change of conversation never reuses old messages or grants. */
export function readingPlaces(thread: HTMLElement, panel: HTMLElement, session: Session, scoped: (name: string) => string,
  follow: () => ScrollFollower | undefined, signal: AbortSignal, earlier: () => Promise<void>) {
  let key = "", restore: Position | undefined, loading: Position | undefined, frame = 0;
  const rounds = () => thread.querySelectorAll<HTMLElement>(":scope > [data-round]");
  const position = (): Position => {
    const rows = rounds(), edge = thread.getBoundingClientRect().top;
    // In a long conversation only the row at the top of the viewport matters.
    let start = 0, end = rows.length;
    while (start < end) {
      const mid = Math.floor((start + end) / 2);
      if (rows[mid]!.getBoundingClientRect().bottom <= edge) start = mid + 1;
      else end = mid;
    }
    const row = rows[start];
    return { top: thread.scrollTop, run: row?.dataset.round, offset: row && row.getBoundingClientRect().top - edge };
  };
  // Capture the actual lead, including zero when reading beside a board.
  // Otherwise opening or retiring the board can move a selected sentence.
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
    if (!thread.scrollTop && thread.scrollHeight <= thread.clientHeight) {
      const lead = parseFloat(getComputedStyle(thread, "::before").marginTop);
      // Actions after the last message can scroll out of view. Counting them towards the minimum
      // would push the sentence up when a retry row appears. Keep the messages and their padding.
      const rows = rounds(), last = rows[rows.length - 1];
      const tail = last ? Math.max(0, thread.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom
        - parseFloat(getComputedStyle(thread).paddingBottom)) : 0;
      thread.style.setProperty("--reading-lead", lead + "px");
      panel.style.setProperty("--reading-content", height - lead - tail + "px");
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
      else sessionStorage.setItem(key, JSON.stringify(position()));
    } catch { /* The browser can disable session storage. Reading in place still works. */ }
  };
  const leave = () => {
    remember();
    key = ""; restore = loading = undefined; session.unseen = false;
    cancelAnimationFrame(frame); frame = 0;
    follow()?.resume();
  };
  const land = () => {
    frame = 0;
    if (!restore || panel.hidden) return;
    const wanted = restore;
    restore = undefined;
    const owner = follow();
    const row = wanted.run && [...rounds()].find(node => node.dataset.round === wanted.run);
    const top = row && wanted.offset !== undefined
      ? thread.scrollTop + row.getBoundingClientRect().top - thread.getBoundingClientRect().top - wanted.offset
      : wanted.top;
    owner?.restore(top);
    owner?.release();
  };
  const locate = async (wanted: Position) => {
    loading = wanted;
    while (wanted.run && restore === wanted && session.view?.earlier_rounds &&
      !session.view.rounds.some(round => round.run_id === wanted.run)) {
      const before = session.view.earlier_rounds;
      await earlier();
      if (before === session.view?.earlier_rounds) break;
    }
    if (loading !== wanted) return;
    loading = undefined;
    if (restore === wanted && !panel.hidden) frame = requestAnimationFrame(land);
  };
  const reopen = () => {
    if (key && !restore && !panel.hidden && !panel.dataset.record && follow()?.state === "detached") restore = position();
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
        if (Number.isFinite(saved?.top)) restore = { top: saved.top,
          ...(typeof saved.run === "string" && Number.isFinite(saved.offset) ? { run: saved.run, offset: saved.offset } : {}) };
      } catch { /* No usable reading position. */ }
      if (restore) follow()?.release();
    }
    if (restore && !panel.hidden && !frame && loading !== restore) void locate(restore);
    return Boolean(restore);
  };
  const cancel = () => {
    if (!restore) return;
    restore = loading = undefined;
    cancelAnimationFrame(frame); frame = 0;
  };
  const read = () => { cancel(); follow()?.release(); };
  // An explicit gesture always takes precedence over a slow page read.
  for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    thread.addEventListener(type, cancel, { passive: true, signal, capture: true });
  }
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
  return { leave, show, remember, read, align, reopen };
}
