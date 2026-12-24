import { PLATFORM_SURFACE_CLIENT_PATHS } from "@molis-ai/molis-work-ui-host/platform-client-paths";
import type { SideShown } from "../side-tools/reviews.js";
import { openSide, type SideTarget } from "./open.js";

/** The memory block of the right side: the page's program is fetched when the block is first opened, from wherever that was asked. */
const root = document.querySelector<HTMLElement>("[data-side-memory]");
let show: ((target: SideTarget) => void) | undefined, loading: Promise<void> | undefined;
const load = () => loading ??= globalThis.molisMemorySide ? Promise.resolve() : new Promise<void>((resolve, reject) => {
  const script = document.createElement("script");
  script.src = PLATFORM_SURFACE_CLIENT_PATHS.memory;
  script.onload = () => resolve();
  script.onerror = () => { loading = undefined; script.remove(); reject(new Error(globalThis.t.text("common.child.view-code-not-fetched"))); };
  document.head.append(script);
});
// A memory named in a conversation opens in the block beside it.
document.addEventListener("click", event => { const named = (event.target as Element | null)?.closest?.<HTMLElement>("[data-memory-open]"); if (named) openSide({ view: "one", id: named.dataset.memoryOpen! }); });
let last: SideTarget | undefined;
if (root) document.addEventListener("molis:side-shown", event => {
  const { detail } = event as SideShown<SideTarget>;
  if (detail?.tab !== "memory" || !detail.open) return;
  last = detail.target ?? last;
  if (!last) return;
  const wanted = last;
  void load().then(() => { if (last === wanted) (show ??= globalThis.molisMemorySide!(root))(wanted); }, error => { root.textContent = molisWorkRequest.text(error); });
});
