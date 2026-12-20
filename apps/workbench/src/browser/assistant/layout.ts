import type { Display } from "./types.js";

interface Options {
  signal: AbortSignal;
  changed: () => void;
  paintStrip: () => void;
  syncComposer: () => void;
  side: HTMLElement;
  sideToggle: HTMLElement | null;
  display: Display;
  island: HTMLElement;
  panel: HTMLElement;
}

/** The gap between two sheets, and what the information needs to stand beside the conversation. */
const GAP = 10, SIDE_MAX = 304, SIDE_MIN = 240;

/**
 * The conversation stands on the input, as wide as it, and what is known about it beside it where there is room: never over the
 * right column's blocks, which keep their place (docs/design/whole-product). Elsewhere the information lies over the
 * conversation when asked for.
 */
export function createLayout({ signal, changed, paintStrip, syncComposer, side, sideToggle, display, island, panel }: Options) {
  const expandMenu = island.querySelector<HTMLElement>("[data-assistant-expand-menu]");
  let beside = false, fullWidth = false, folded = false, maximized = false, previousDrawer = false;
  const spacious = () => beside;
  const sideOpen = () => beside ? !maximized || !folded : display.drawerOpen;
  const paintLayout = () => {
    if (!panel) return;
    const box = island.getBoundingClientRect(), phone = window.innerWidth <= 760;
    const blocks = document.body.dataset.sideOpen === "true" && !phone ? document.getElementById("side-panel") : null;
    const end = (blocks?.getBoundingClientRect().left ?? window.innerWidth) - GAP;
    const was = beside, wasFull = fullWidth, wasMax = maximized;
    maximized = panel.hasAttribute("data-max");
    const room = maximized ? Math.min(SIDE_MAX, Math.round(window.innerWidth * .23))
      : blocks || phone ? 0 : Math.min(SIDE_MAX, Math.floor(end - box.right - GAP));
    // The floating list preference belongs to the floating sheet alone.
    fullWidth = !maximized && room >= SIDE_MAX;
    beside = maximized ? window.innerWidth >= 940 : room >= SIDE_MIN;
    if (!wasMax && maximized) previousDrawer = display.drawerOpen;
    if (was !== beside || wasMax !== maximized) display.drawerOpen = wasMax && !maximized && !beside && previousDrawer;
    if (expandMenu) expandMenu.hidden = maximized || beside;
    const width = Math.min(box.width, end - box.left);
    panel.style.setProperty("--assistant-side-w", `${room}px`);
    panel.style.setProperty("--assistant-w", `${Math.round(beside ? width + GAP + room : width)}px`);
    panel.dataset.layout = beside ? "split" : "drawer";
    panel.dataset.side = sideOpen() ? "open" : "closed";
    sideToggle?.setAttribute("aria-expanded", String(sideOpen()));
    if (maximized) document.querySelector("[data-assistant-info-toggle]")?.setAttribute("aria-expanded", String(sideOpen()));
    island.toggleAttribute("data-side-shown", !panel.hidden && sideOpen());
    lift();
    paintStrip(); syncComposer();
    if (was !== beside || wasFull !== fullWidth || wasMax !== maximized) changed();
  };
  // On a phone the right column is a sheet over the page's foot, where the conversation opens too: while both are, the sheet stands above it.
  const lift = () => {
    const both = !maximized && window.innerWidth <= 760 && !panel.hidden && document.body.dataset.sideOpen === "true";
    document.body.toggleAttribute("data-side-lifted", both);
    if (both) document.body.style.setProperty("--side-lift", `${Math.round(window.innerHeight - island.getBoundingClientRect().top + panel.offsetHeight + GAP * 2)}px`);
  };
  const liftObserver = new ResizeObserver(lift);
  if (panel) liftObserver.observe(panel);
  const setSide = (open: boolean) => {
    if (maximized && beside) folded = !open;
    else display.drawerOpen = open;
    paintLayout();
  };
  sideToggle?.addEventListener("click", () => {
    setSide(!sideOpen());
    if (sideOpen()) side?.querySelector<HTMLElement>("[role=tab][aria-selected=true], button")?.focus();
  }, { signal });
  // The window, the input and the right column change what there is room for; only an open conversation shows it.
  const refresh = () => { if (panel && !panel.hidden) paintLayout(); };
  window.addEventListener("resize", refresh, { passive: true, signal });
  document.addEventListener("molis:side-shown", refresh, { signal });
  // The person widens or narrows the right column: the conversation's room follows.
  const column = document.getElementById("side-panel");
  const sizeObserver = new ResizeObserver(refresh);
  sizeObserver.observe(island);
  if (column) sizeObserver.observe(column);
  signal.addEventListener("abort", () => {
    liftObserver.disconnect();
    sizeObserver.disconnect();
  }, { once: true });
  // Wait for the click to land. Folding the drawer on pointerdown moves the head's buttons out from under the pointer.
  island.querySelector<HTMLElement>(".assistant-main")?.addEventListener("click", (event) => {
    if (beside || !display.drawerOpen || sideToggle?.contains(event.target as Node)) return;
    display.drawerOpen = false;
    paintLayout();
  }, { capture: true, signal });
  return { spacious, canRestoreList: () => fullWidth, paintLayout, sideOpen, setSide };
}
