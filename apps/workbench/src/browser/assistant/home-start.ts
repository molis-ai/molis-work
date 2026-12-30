import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { motionCurve, motionDuration, isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import { el } from "./stage.js";
import type { ReadText, Session } from "./types.js";

interface Options {
  island: HTMLElement; panel: HTMLElement; session: Session; signal: AbortSignal; say: ReadText;
  /** The conversation has the whole window: its own first page stands there instead. */
  maximized(): boolean;
}

/**
 * An empty project's first page: the bar's input stands in the middle of it, the project's name over it on the line its words begin
 * at, and the page's own ways to begin under it as words. It is the same input as in the bar and in the maximized conversation;
 * only its place changes here. It stands there while the page shows its start (project-home-render.ts) and nothing else is in the
 * way, and goes back to the bar, seen going there, with the first thing said or put on the page.
 *
 * The page keeps writing its start: with two pages side by side, a narrow window or the conversation open, the input stays in the
 * bar and those rows are the page. Here they are read from the page, so a way to begin has one owner and one way through.
 */
export function createHomeStart({ island, panel, session, signal, say, maximized }: Options) {
  const workspace = island.closest<HTMLElement>("[data-workspace]");
  if (!workspace || document.body.classList.contains("arrival-page")) return { paint() {} };
  const slot = island.closest<HTMLElement>("[data-work-line-slot]") ?? island;
  const hello = el("div", "home-hello"), name = el("h2", ""), offers = el("div", "home-offers"), why = el("p", "home-offer-why");
  const about = el("button", "home-offer-about", say("workbench.home.start.about")); about.type = "button";
  hello.append(name); offers.setAttribute("role", "group"); offers.setAttribute("aria-label", say("workbench.home.start.ways")); why.setAttribute("aria-live", "polite");
  const wide = matchMedia("(min-width: 761px)");
  let on = false, queued = false, settled = false, shown = "", moving: Animation[] = [];

  const page = () => workspace.querySelector<HTMLElement>('[data-work-surface="home"]');
  const starts = () => [...page()?.querySelectorAll<HTMLElement>('[data-home-group="start"] .home-start__row') ?? []];
  /** Nothing is on the page and nothing has been said: it is a project's own page, alone in front. */
  const standing = () => {
    const home = page(), body = document.body;
    return Boolean(home && !home.hidden && wide.matches && starts().length && body.dataset.desktopSurface === "home" && body.dataset.projectId !== PERSONAL_SPACE_PROJECT_ID
      && !maximized() && panel.hidden && !session.curId && !session.curEvent
      && !workspace.querySelector(".immersive-plugin-stage[data-split], .tab-workspace[data-exclusive]"));
  };
  const rest = () => { why.replaceChildren(about); };
  const paintOffers = () => {
    const rows = starts(), signature = rows.map(row => row.textContent).join("\n");
    if (signature === shown) return;
    shown = signature;
    offers.replaceChildren(...rows.map(row => {
      const key = el("button", "home-offer"), mark = row.querySelector("svg"), words = row.querySelector("span")?.textContent ?? "";
      key.type = "button";
      if (mark) key.append(mark.cloneNode(true));
      key.append(el("span", "", row.querySelector("b")?.textContent ?? ""));
      // What it does is said once, under the row, for the one pointed at or in focus.
      const tell = () => { why.textContent = words; }, hush = () => { if (!offers.matches(":focus-within, :hover")) rest(); };
      key.addEventListener("pointerenter", tell); key.addEventListener("focus", tell); key.addEventListener("pointerleave", hush); key.addEventListener("blur", hush);
      key.onclick = () => row.click();
      return key;
    }));
    rest();
  };
  about.onclick = () => page()?.querySelector<HTMLElement>(".home-page-actions [data-mw-help-trigger]")?.click();

  /** Runs a change of place, then carries the input from where it was seen. The layout itself is already final. */
  const move = (change: () => void, carried: boolean) => {
    const seen = slot.getBoundingClientRect(), title = carried ? (on ? name : page()?.querySelector<HTMLElement>("h1")) ?? null : null, titled = title?.getBoundingClientRect();
    for (const motion of moving) motion.cancel();
    moving = [];
    change();
    if (!carried || !slot.animate || isCraftStill()) return;
    const timing = { duration: motionDuration(), easing: motionCurve() };
    // Held at the width it was seen at, the input is where the layout now puts that width: it eases from where it was to there.
    slot.style.width = `${seen.width}px`;
    const held = slot.getBoundingClientRect();
    slot.style.removeProperty("width");
    const next = slot.getBoundingClientRect(), x = seen.left - held.left, y = on ? seen.top - held.top : seen.bottom - held.bottom;
    if (Math.abs(x) >= 1 || Math.abs(y) >= 1 || Math.abs(seen.width - next.width) >= 1)
      moving.push(slot.animate([{ translate: `${x}px ${y}px`, width: `${seen.width}px` }, { translate: "0 0", width: `${next.width}px` }], timing));
    // The name is the same name: it walks between the page's own heading and its place over the input.
    const lands = (on ? name : page()?.querySelector<HTMLElement>("h1")) ?? null, landed = lands?.getBoundingClientRect();
    if (lands && titled && landed?.height) moving.push(lands.animate([{ translate: `${titled.left - landed.left}px ${titled.top - landed.top}px` }, { translate: "0 0" }], timing));
    if (on) for (const node of [offers, why]) moving.push(node.animate([{ opacity: 0 }, { opacity: 1 }], timing));
  };
  const paint = () => {
    queued = false;
    if (signal.aborted) return;
    const next = standing();
    if (next) { const title = document.body.dataset.projectTitle ?? ""; if (name.textContent !== title) name.textContent = title; }
    if (next !== on) move(() => {
      on = next;
      document.body.toggleAttribute("data-home-start", on);
      if (on) { island.append(hello, offers, why); shown = ""; } else for (const node of [hello, offers, why]) node.remove();
    }, settled && document.visibilityState === "visible");
    // The first look finds the input where it stands; from then on it is seen going.
    settled = true;
    if (on) paintOffers();
  };
  /** Many small changes of the page ask for one look, after they are all in. Not a frame's: a window nobody is looking at still has to end up right. */
  const ask = () => { if (queued) return; queued = true; queueMicrotask(paint); };

  const watcher = new MutationObserver(ask);
  watcher.observe(document.body, { attributes: true, attributeFilter: ["data-desktop-surface", "data-assistant-max", "data-project-id", "data-project-title"] });
  watcher.observe(panel, { attributes: true, attributeFilter: ["hidden"] });
  watcher.observe(workspace, { subtree: true, attributes: true, attributeFilter: ["data-split", "data-exclusive"] });
  document.addEventListener("molis:home-painted", ask, { signal });
  wide.addEventListener("change", ask, { signal });
  signal.addEventListener("abort", () => {
    watcher.disconnect();
    for (const motion of moving) motion.cancel();
    for (const node of [hello, offers, why]) node.remove();
    document.body.removeAttribute("data-home-start");
  }, { once: true });
  ask();
  return { paint: ask };
}
