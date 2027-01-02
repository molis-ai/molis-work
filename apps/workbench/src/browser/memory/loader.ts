import { PLATFORM_SURFACE_CLIENT_PATHS } from "@molis-ai/molis-work-ui-host/platform-client-paths";
import type { SideShown } from "../side-tools/reviews.js";
import { carrierOf, openSide, type RoundTarget, type SideTarget } from "./open.js";

/** The memory block of the right side: the page's program is fetched when the block is first opened, from wherever that was asked. */
const root = document.querySelector<HTMLElement>("[data-side-memory]");
let show: ReturnType<NonNullable<typeof globalThis.molisMemorySide>> | undefined, loading: Promise<void> | undefined;
const load = () => loading ??= globalThis.molisMemorySide ? Promise.resolve() : new Promise<void>((resolve, reject) => {
  const script = document.createElement("script");
  script.src = PLATFORM_SURFACE_CLIENT_PATHS.memory;
  script.onload = () => resolve();
  script.onerror = () => { loading = undefined; script.remove(); reject(new Error(globalThis.t.text("common.child.view-code-not-fetched"))); };
  document.head.append(script);
});
function retryLoad(place: HTMLElement, error: unknown, retry: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "mw-btn mw-btn--secondary mw-btn--sm";
  button.textContent = globalThis.t.text("workbench.memory-page.read-again");
  button.onclick = retry;
  const message = document.createElement("span");
  message.setAttribute("role", "alert");
  message.textContent = molisWorkRequest.text(error);
  place.replaceChildren(message, " ", button);
}
/** Opened in a conversation, the memories an answer was given are drawn where its line stands (`looked.ts`). */
globalThis.molisLookedMemories = (place, about, signal, opened) => {
  place.textContent = globalThis.t.text("workbench.memory-page.reading");
  void load().then(() => { if (!signal.aborted) globalThis.molisMemoryLooked!(place, about, signal, opened); }, error => {
    if (!signal.aborted) retryLoad(place, error, () => globalThis.molisLookedMemories!(place, about, signal, opened));
  });
};
globalThis.molisPastFound = (place, looked, openItem, signal) => {
  place.textContent = globalThis.t.text("workbench.memory-page.reading");
  void load().then(() => { if (!signal.aborted) globalThis.molisMemoryPast!(place, looked, openItem, signal); }, error => { place.textContent = molisWorkRequest.text(error); });
};
// A memory named in a conversation opens in the block beside it.
document.addEventListener("click", event => { const named = (event.target as Element | null)?.closest?.<HTMLElement>("[data-memory-open]"); if (named) openSide({ view: "one", id: named.dataset.memoryOpen! }); });
let last: SideTarget | undefined;
const KEPT = "molis-memory-side", VIEWS = new Set(["one", "card", "category", "tidied", "round"]);
const remembered = (): SideTarget => {
  try { const kept = JSON.parse(sessionStorage.getItem(KEPT) ?? "null") as SideTarget | null; if (kept && VIEWS.has(kept.view)) return kept; } catch { /* Not ours, or unreadable. */ }
  return { view: "tidied" };
};
const shown = (root: HTMLElement, target?: SideTarget | null, along = false) => {
  // Opened again by a reload it shows what it showed; only where to look is kept, never a memory's words.
  last = target ?? last ?? remembered();
  try { sessionStorage.setItem(KEPT, JSON.stringify(last)); } catch { /* A full or closed store: the next reload starts from what was tidied. */ }
  const wanted = last;
  if (!globalThis.molisMemorySide) root.textContent = globalThis.t.text("workbench.memory-page.reading");
  void load().then(() => { if (last === wanted) (show ??= globalThis.molisMemorySide!(root))(wanted, along); }, error => { if (last === wanted) retryLoad(root, error, () => shown(root, wanted, along)); });
};
/** What a conversation did with memories goes along with the conversation in front; anything else shown here is not about one. */
const follow = (root: HTMLElement, next: RoundTarget) => { if (last?.view === "round" && carrierOf(last) === carrierOf(next)) shown(root, next, true); };
if (root) {
  document.addEventListener("molis:side-shown", event => {
    const { detail } = event as SideShown<SideTarget>;
    if (detail?.tab !== "memory" || !detail.open) return;
    if (detail.follow) { if (detail.target?.view === "round") follow(root, detail.target); } else shown(root, detail.target);
  });
  // A reload may have put the block back before this script ran: nobody says so again.
  if (root.checkVisibility()) shown(root);
}
