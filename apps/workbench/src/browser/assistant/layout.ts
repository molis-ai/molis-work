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
  const sideP = document.querySelector<HTMLElement>("[data-side-panel]"), sideB = sideP?.querySelector<HTMLElement>(":scope>[data-side-browser]"), root = document.body;
  const markShared = () => root.toggleAttribute("data-side-shared", root.dataset.sideOpen == "true" && !root.hasAttribute("data-side-solo") && !!sideB
    && !sideP!.hidden && !sideP!.inert && !sideB.hidden && !island.closest<HTMLElement>(".workbench-bar")!.hasAttribute("data-dock-hidden") && !!panel && !panel.hidden);
  if ("MutationObserver" in window) { const o = new MutationObserver(markShared); for (const n of [root, sideP, sideB, island.closest<HTMLElement>(".workbench-bar"), panel]) if (n) o.observe(n, { attributes: true, attributeFilter: ["data-side-open", "data-side-solo", "hidden", "inert", "data-dock-hidden"] }); }
  markShared();

  return { spacious, paintLayout, sideOpen };
}
