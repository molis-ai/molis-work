import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { esc, readText } from "./common.js";

/**
 * The page's own right-hand panel, one at a time: a question, or the form to write one. It sits over the page's right edge as the workbench's
 * side blocks do, and Escape or its close button puts it away and gives the focus back to what opened it.
 */
const sideControllers = new WeakMap<Element, AbortController>();

export function openSide(root: HTMLElement, title: string, action = ""): { readonly body: HTMLElement; readonly signal: AbortSignal; close(): void } {
  const existing = root.querySelector("[data-ev-side]");
  if (existing) { sideControllers.get(existing)?.abort(); existing.remove(); }
  const back = document.activeElement as HTMLElement | null;
  const controller = new AbortController();
  const side = document.createElement("aside");
  side.className = "ev-side";
  side.dataset.evSide = "";
  side.setAttribute("aria-label", title);
  sideControllers.set(side, controller);
  side.innerHTML = `<header class="ev-side__head"><h2>${esc(title)}</h2>${action}<button type="button" class="ev-icon" data-ev-side-close aria-label="${esc(readText("workbench.settings-evaluation.close"))}">${icon("x")}</button></header>
    <div class="ev-side__body" data-ev-side-body></div>`;
  const close = () => { controller.abort(); side.remove(); back?.isConnected && back.focus(); };
  side.addEventListener("click", event => { if ((event.target as Element).closest("[data-ev-side-close]")) close(); });
  side.addEventListener("keydown", event => { if (event.key === "Escape" && !(event.target as Element).closest("[data-ev-menu]")) { event.stopPropagation(); close(); } });
  root.append(side);
  side.querySelector<HTMLElement>("[data-ev-side-close]")?.focus();
  return { body: side.querySelector<HTMLElement>("[data-ev-side-body]")!, signal: controller.signal, close };
}
