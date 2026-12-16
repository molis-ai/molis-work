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

export function createLayout({ paintStrip, syncComposer, side, sideToggle, display, island, panel }: Options) {
  // From 541px up the information column stands beside the conversation column (over the card stack from 960px, inside the
  // conversation's own width below it); at a phone's width it lies over the conversation when asked for (§4「底栏第十三版」第 6 条).
  const wide = window.matchMedia ? window.matchMedia("(min-width: 541px)") : { matches: true, addEventListener() {} };

  const spacious = () => wide.matches;
  const sideOpen = () => spacious() || display.drawerOpen;
  const paintLayout = () => {
    if (!panel) return;
    panel.dataset.layout = spacious() ? "split" : "drawer";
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
  wide.addEventListener?.("change", () => { display.drawerOpen = false; paintLayout(); });
  island.querySelector<HTMLElement>(".assistant-main")?.addEventListener("pointerdown", (event) => { if (!spacious() && display.drawerOpen && !sideToggle?.contains(event.target as Node)) { display.drawerOpen = false; paintLayout(); } });
  return { spacious, paintLayout, sideOpen };
}
