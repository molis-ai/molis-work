import type { BrowserPageEntry } from "@molis-ai/molis-work-contracts/services/browser";
import { markSideBusy } from "../../shell/side-busy.js";
import { watchFrontConversations } from "./front.js";

const OWN = null;
type Page = BrowserPageEntry["conversation_id"];
const cellOf = (page: Page) => page ?? "";

export const pageName = (entry: Pick<BrowserPageEntry, "conversation_id" | "conversation_title">): string =>
  entry.conversation_id === OWN
    ? globalThis.t.text("workbench.side-panel-browser.my-page")
    : entry.conversation_title || globalThis.t.text("workbench.side-panel-browser.unnamed-conversation");

function standing(entry: BrowserPageEntry): { mark: "ai" | "you" | ""; words: string } {
  if (entry.control === "assistant") return { mark: "ai", words: globalThis.t.text("workbench.side-panel-browser.ai-in-use") };
  if (entry.control === "taken-over") return { mark: "you", words: globalThis.t.text("workbench.side-panel-browser.you-have-it") };
  if (entry.away) return { mark: "", words: globalThis.t.text("workbench.side-panel-browser.put-away") };
  return { mark: "", words: entry.half_filled ? globalThis.t.text("workbench.side-panel-browser.half-filled") : "" };
}

interface PagesHost {
  root: HTMLElement;
  projectId: string;
  /** The panel shows this page from now on. `arrived`: the person went to it, or to the conversation it is of; else the conversation they are in has just come to have it. */
  show(page: Page, arrived: boolean): void;
  /** The pages are others, or stand otherwise. */
  listed(): void;
  /** The person is at something in the panel: writing an address, or on the page itself. */
  inUse(): boolean;
}
/** Where the page on show stands, for the line under it. */
export interface PagePlace { readonly name: string; readonly own: boolean; /** It is not the page this place would be on by itself. */ readonly elsewhere: boolean }

/**
 * Which of the project's pages the panel shows. By itself it is the one of the conversation in front, once that has one, and else the person's
 * own; another they pick stays until they go to another conversation, go back, or close the panel. A page that comes by itself waits until the
 * person is done in the panel, so what they are writing goes where they began it. Picking is by sight: the page steps back among the others,
 * each as it looks now.
 */
export function bindPages({ root, projectId, show, listed, inUse }: PagesHost) {
  const key = document.querySelector<HTMLButtonElement>("[data-browser-pages-open]"), grid = root.querySelector<HTMLElement>("[data-browser-pages]");
  let pages: readonly BrowserPageEntry[] = [], front: readonly string[] = [], picked: Page | undefined, now: Page = OWN;
  /** The order they were in when the person opened the list: it does not move under the pointer. */
  let order: Page[] = [];
  /** Another page has come while the person was at this one. */
  let waits = false;
  const blank: BrowserPageEntry = { conversation_id: OWN, conversation_title: "", url: "", title: "", control: "person", away: false, half_filled: false, seen_at: 0 };
  const entryOf = (page: Page) => pages.find((entry) => entry.conversation_id === page) ?? (page === OWN ? blank : undefined);
  const home = (): Page => {
    for (const session of front) {
      const entry = pages.find(({ conversation_id, session_id }) => conversation_id === session || session_id === session);
      if (entry) return entry.conversation_id;
    }
    return OWN;
  };
  const open = () => grid?.hidden === false;
  const pictureOf = (entry: BrowserPageEntry) => `/projects/${encodeURIComponent(projectId)}/api/browser/glance?at=${entry.seen_at}${entry.conversation_id === OWN ? "" : `&conversation=${encodeURIComponent(entry.conversation_id)}`}`;

  const drawCell = (entry: BrowserPageEntry, at: number) => {
    const id = cellOf(entry.conversation_id);
    let cell = [...grid!.children].find((node): node is HTMLButtonElement => (node as HTMLElement).dataset.browserPage === id);
    if (!cell) {
      cell = document.createElement("button");
      cell.type = "button";
      cell.className = "side-browser-page";
      cell.dataset.browserPage = id;
      cell.style.setProperty("--n", String(at));
      cell.innerHTML = '<span class="side-browser-page__look"><img alt="" hidden></span><b></b><small></small>';
      const picture = cell.querySelector("img")!;
      // Nothing to see yet, or none that could be read: the empty frame says so.
      picture.addEventListener("load", () => { picture.hidden = false; });
      picture.addEventListener("error", () => { picture.hidden = true; });
    }
    if (grid!.children[at] !== cell) grid!.insertBefore(cell, grid!.children[at] ?? null);
    const { mark, words } = standing(entry), small = cell.querySelector("small")!, picture = cell.querySelector("img")!, src = entry.url ? pictureOf(entry) : "";
    cell.toggleAttribute("data-away", entry.away);
    if (entry.conversation_id === now) cell.setAttribute("aria-current", "true"); else cell.removeAttribute("aria-current");
    cell.querySelector("b")!.textContent = pageName(entry);
    cell.title = [pageName(entry), entry.title || entry.url].filter(Boolean).join(" · ");
    small.textContent = words;
    small.dataset.mark = mark;
    if (picture.dataset.of !== src) { picture.dataset.of = src; if (src) picture.src = src; else { picture.removeAttribute("src"); picture.hidden = true; } }
  };
  const draw = () => {
    const entry = entryOf(now), alone = pages.every(({ conversation_id }) => conversation_id === OWN) && now === OWN;
    if (key && entry) {
      const name = pageName(entry);
      key.hidden = alone;
      key.querySelector("span")!.textContent = name;
      key.setAttribute("aria-label", globalThis.t.text("workbench.side-panel-browser.switch-page", { name }));
      key.setAttribute("aria-expanded", String(open()));
    }
    if (!grid || !open()) return;
    if (alone) { fold(true); return; }
    const all = [home(), OWN, ...pages.map(({ conversation_id }) => conversation_id)].filter((page, at, list) => list.indexOf(page) === at && entryOf(page));
    order = [...order.filter((page) => all.includes(page)), ...all.filter((page) => !order.includes(page))];
    for (const node of [...grid.children]) if (!order.some((page) => cellOf(page) === (node as HTMLElement).dataset.browserPage)) node.remove();
    order.forEach((page, at) => drawCell(entryOf(page)!, at));
  };
  const fold = (back: boolean) => {
    if (!grid || grid.hidden) return;
    const held = grid.contains(document.activeElement);
    grid.hidden = true;
    grid.replaceChildren();
    root.removeAttribute("data-choosing");
    draw();
    if (back && held) key?.focus();
  };
  const unfold = () => {
    if (!grid) return;
    order = [];
    grid.hidden = false;
    root.setAttribute("data-choosing", "");
    draw();
    grid.querySelector<HTMLElement>("[aria-current]")?.focus({ preventScroll: true });
  };
  /** Turns to the page the panel should be on now. */
  const settle = (arrived: boolean) => {
    if (picked !== undefined && !entryOf(picked)) picked = undefined;
    const to = picked === undefined ? home() : picked;
    waits = to !== now && !arrived && inUse() && entryOf(now) !== undefined;
    if (to !== now && !waits) { now = to; show(to, arrived); }
    draw();
    // The same page may be this place's own now, or no longer.
    listed();
  };
  const pick = (page: Page) => { picked = page === home() ? undefined : page; fold(true); settle(true); };

  key?.addEventListener("click", () => (open() ? fold(true) : unfold()));
  grid?.addEventListener("click", (event) => {
    const cell = (event.target as Element).closest<HTMLElement>("[data-browser-page]");
    if (cell) pick(cell.dataset.browserPage || OWN);
  });
  grid?.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    fold(true);
  });
  draw();
  return {
    /** From now on it goes along with the conversation in front. */
    follow: () => watchFrontConversations((conversations) => { front = conversations; picked = undefined; settle(true); }),
    heard(next: readonly BrowserPageEntry[]) {
      pages = next;
      markSideBusy("browser", next.some(({ control }) => control === "assistant") ? "running" : null);
      settle(false);
    },
    /** The person may have left the panel: a page that waited for that comes now. */
    left() { if (waits) settle(false); },
    /** The panel was closed: opened again, it is on the conversation in front. */
    closed() { fold(false); picked = undefined; settle(true); },
    pick,
    /** The person's own page: where an address they open goes, whatever AI is doing on another. */
    own: () => pick(OWN),
    back: () => pick(home()),
    get now() { return now; },
    get place(): PagePlace { return { name: pageName(entryOf(now) ?? blank), own: now === OWN, elsewhere: now !== home() }; },
    /** The session whose rounds use the page on show; null on the person's own, which none may. */
    get session(): string | null { return now === OWN ? null : entryOf(now)?.session_id ?? now; },
  };
}
