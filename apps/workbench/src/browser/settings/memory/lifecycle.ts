import type { MemoryPage } from "./page.js";
import { invalidateRead, load } from "./reading.js";

export function watchPage(page: MemoryPage) {
  const { root, state, fail } = page;
  // Changes made elsewhere (the Assistant, another tab) show without pressing reload; never under an open editor or question.
  let staleElsewhere = false;
  const listening = new AbortController();
  const reloadIfIdle = () => {
    if (!root.isConnected) {
      listening.abort();
      return;
    }
    if (
      state.busy ||
      state.reading ||
      root.querySelector("dialog[open], textarea, .memory-editor-slot:not([hidden]):not(:empty)")
    ) {
      staleElsewhere = true;
      return;
    }
    staleElsewhere = false;
    load(page).catch(fail);
  };
  document.addEventListener("molis-work:memory-changed", reloadIfIdle, { signal: listening.signal });
  // Another tab's changes send no event here: back after a while away, read once; a quick glance at another tab reads nothing.
  let hiddenAt = 0;
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      if (staleElsewhere || (hiddenAt && Date.now() - hiddenAt >= 30_000)) reloadIfIdle();
    },
    { signal: listening.signal },
  );
  root.addEventListener(
    "focusin",
    () => {
      if (staleElsewhere) reloadIfIdle();
    },
    { signal: listening.signal },
  );

  const { signal } = listening;
  document.addEventListener(
    "click",
    (event) => {
      root.querySelectorAll<HTMLDetailsElement>(".memory-more[open]").forEach((menu) => {
        if (event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
      });
    },
    { signal },
  );
  window.addEventListener("pagehide", () => invalidateRead(page), { signal });
  window.addEventListener(
    "pageshow",
    (event) => {
      if (event.persisted && root.isConnected) void load(page).catch(fail);
    },
    { signal },
  );
  const memoryObserver = new MutationObserver((_, observer) => {
    if (root.isConnected) return;
    listening.abort();
    observer.disconnect();
    invalidateRead(page);
  });
  for (let ancestor = root.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
    memoryObserver.observe(ancestor, { childList: true });
    if (ancestor.matches("[data-settings-stage-body], main")) break;
  }
}
