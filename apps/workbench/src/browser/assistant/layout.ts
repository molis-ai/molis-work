import type { Display } from "./types.js";

interface Options {
  paintStrip: () => void;
  syncComposer: () => void;
  side: HTMLElement;
  sideToggle: HTMLElement | null;
  display: Display;
  island: HTMLElement;
  panel: HTMLElement;
}

/** The gap between two sheets, and what the information needs to stand beside the conversation. */
const GAP = 10, SIDE_MAX = 304, SIDE_MIN = 200;

/**
 * The conversation stands on the input, as wide as it, and what is known about it beside it where there is room: never over the
 * right column's blocks, which keep their place (docs/design/whole-product). Elsewhere the information lies over the
 * conversation when asked for.
 */
export function createLayout({ paintStrip, syncComposer, side, sideToggle, display, island, panel }: Options) {
  let beside = false;
  const spacious = () => beside;
  const sideOpen = () => beside || display.drawerOpen;
  const paintLayout = () => {
    if (!panel) return;
    const box = island.getBoundingClientRect(), phone = window.innerWidth <= 760;
    const blocks = document.body.dataset.sideOpen === "true" && !phone ? document.getElementById("side-panel") : null;
    const end = (blocks?.getBoundingClientRect().left ?? window.innerWidth) - GAP;
    const room = blocks || phone ? 0 : Math.min(SIDE_MAX, Math.floor(end - box.right - GAP));
    const was = beside;
    beside = room >= SIDE_MIN;
    if (was !== beside) display.drawerOpen = false;
    const width = Math.min(box.width, end - box.left);
    panel.style.setProperty("--assistant-side-w", `${room}px`);
    panel.style.setProperty("--assistant-w", `${Math.round(beside ? width + GAP + room : width)}px`);
    panel.dataset.layout = beside ? "split" : "drawer";
    panel.dataset.side = sideOpen() ? "open" : "closed";
    sideToggle?.setAttribute("aria-expanded", String(sideOpen()));
    island.toggleAttribute("data-side-shown", !panel.hidden && sideOpen());
    paintStrip(); syncComposer();
  };
  sideToggle?.addEventListener("click", () => {
    display.drawerOpen = !display.drawerOpen;
    paintLayout();
    if (sideOpen()) side?.querySelector<HTMLElement>("[role=tab][aria-selected=true], button")?.focus();
  });
  // The window, the input and the right column change what there is room for; only an open conversation shows it.
  const changed = () => { if (!panel.hidden) paintLayout(); };
  window.addEventListener("resize", changed, { passive: true });
  document.addEventListener("molis:side-shown", changed);
  island.querySelector<HTMLElement>(".assistant-main")?.addEventListener("pointerdown", (event) => { if (!beside && display.drawerOpen && !sideToggle?.contains(event.target as Node)) { display.drawerOpen = false; paintLayout(); } });
  return { spacious, paintLayout, sideOpen };
}
