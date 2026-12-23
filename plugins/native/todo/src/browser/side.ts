import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { TodoPage } from "./page.js";

/** Draws one panel into `body`. What it returns runs when the panel closes, however it closes. */
export type SideDraw = (body: HTMLElement, signal: AbortSignal) => void | (() => void);

/**
 * The column at the right of the page, beside the list or the open todo and never over what the person was reading; on a narrow page it
 * takes the page's place. One panel at a time. Closing gives the focus back to what opened it, found again by `back` since the list may
 * have been drawn anew.
 */
export function installSide(page: TodoPage): void {
  const { el, host } = page, side = page.$("[data-todo-side]"), body = page.$("[data-todo-side-body]"), title = page.$("[data-todo-side-title]");
  let life: AbortController | null = null, closed: (() => void) | void, back = "";
  page.closeSide = focusBack => {
    if (!life) return;
    life.abort();
    life = null;
    closed?.();
    closed = undefined;
    side.hidden = true;
    delete el.bench.dataset.todoSideOpen;
    body.replaceChildren();
    if (focusBack) el.bench.querySelector<HTMLElement>(back)?.focus({ preventScroll: true });
  };
  page.openSide = (name, options, draw) => {
    page.closeSide();
    life = new AbortController();
    back = options.back;
    title.textContent = options.title;
    side.dataset.todoSide = name;
    side.hidden = false;
    el.bench.dataset.todoSideOpen = name;
    body.scrollTop = 0;
    closed = draw(body, AbortSignal.any([host.scope.signal, life.signal]));
  };
  host.scope.own(() => page.closeSide());
  page.$("[data-todo-side-close]").addEventListener("click", () => page.closeSide(true), { signal: host.scope.signal });
  const ime = createImeGuard();
  ime.bind(side, host.scope.signal);
  side.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || ime.isActive(event)) return;
    event.stopPropagation();
    page.closeSide(true);
  }, { signal: host.scope.signal });
}
