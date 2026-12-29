import { PLATFORM_SURFACE_CLIENT_PATHS } from "@molis-ai/molis-work-ui-host/platform-client-paths";
import type { MemoryKeptHere } from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryNotedAbout } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { SideShown } from "../side-tools/reviews.js";
import { carrierOf, conversationPath, openSide, type RoundTarget, type SideTarget } from "./open.js";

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
// A memory named in a conversation opens in the block beside it.
document.addEventListener("click", event => { const named = (event.target as Element | null)?.closest?.<HTMLElement>("[data-memory-open]"); if (named) openSide({ view: "one", id: named.dataset.memoryOpen! }); });
/** Each answer a plugin put the line under, with the latest it was asked for. */
const lines = new WeakMap<HTMLElement, { asked: number; about: MemoryNotedAbout; draw?: ReturnType<NonNullable<typeof globalThis.molisMemoryNotedLine>> }>();
const noted = async (slot: HTMLElement, about: MemoryNotedAbout): Promise<void> => {
  const line = lines.get(slot) ?? { asked: 0, about }, mine = ++line.asked;
  line.about = about; lines.set(slot, line);
  const read = await molisWorkRequest<MemoryKeptHere>(conversationPath(about.session, "kept", about.since));
  // Most answers leave nothing in memory: the program that draws the line is fetched for one that did.
  if (!line.draw && !read.kept.length) return;
  await load();
  if (line.asked === mine) (line.draw ??= globalThis.molisMemoryNotedLine!(slot, () => noted(slot, line.about)))(about, read);
};
// Not read just now: what stands under the answer stays as it was, and it is asked again the next time the answer is drawn.
window.molisMemoryNoted = (slot, about) => { void noted(slot, about).catch(() => undefined); };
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
  const tell = (words: string, role: "status" | "alert") => { const line = document.createElement("p"); line.className = "memory-hint"; line.setAttribute("role", role); line.textContent = words;
    const body = document.createElement("div"); body.className = "memory-side__body"; body.append(line); root.replaceChildren(body); };
  if (!globalThis.molisMemorySide) tell(globalThis.t.text("workbench.memory-page.reading"), "status");
  void load().then(() => { if (last === wanted) (show ??= globalThis.molisMemorySide!(root))(wanted, along); }, error => { if (last === wanted) tell(molisWorkRequest.text(error), "alert"); });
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
