import { sceneIdOf } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { BlueprintLibraryResult } from "@molis-ai/molis-work-contracts/services/blueprints";
import { motionCurve, motionDuration, isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import { el } from "./stage.js";
import type { ReadText, Session } from "./types.js";

type Pack = BlueprintLibraryResult["packs"][number];
/** How many ready-made setups are named under the input; the page's own row leads to the rest. */
const NAMED = 3;
const wordsOf = (ref: Pack["title"] | undefined) => !ref ? "" : "literal" in ref ? ref.literal : globalThis.say.text({ owner: "workbench", ...ref });

/** Whether the list of projects opened this project a moment ago; asked once, and the note is taken with it. */
function cameFromList(): boolean {
  try {
    const note = sessionStorage.getItem("molis-work:entering");
    if (!note) return false;
    sessionStorage.removeItem("molis-work:entering");
    const { id, at } = JSON.parse(note) as { id?: string; at?: number };
    return id === document.body.dataset.projectId && typeof at === "number" && Date.now() - at < 15_000;
  } catch { return false; }
}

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
  if (!workspace || document.body.classList.contains("arrival-page")) return () => false;
  const slot = island.closest<HTMLElement>("[data-work-line-slot]") ?? island;
  const hello = el("div", "home-hello"), name = el("h2", ""), offers = el("div", "home-offers"), why = el("p", "home-offer-why");
  hello.append(name); offers.setAttribute("role", "group"); offers.setAttribute("aria-label", say("workbench.home.start.ways")); why.setAttribute("aria-live", "polite");
  const wide = matchMedia("(min-width: 761px)");
  let on = false, queued = false, settled = false, shown = "", moving: Animation[] = [];
  let packs: Pack[] = [], packsOf = "", suggestSetup: Promise<boolean> | undefined, opening = false;
  /** The page has said what it holds at least once: before that, nothing here can tell an empty project from one not read yet. */
  let read = false;
  /** Opened from the list just now: the input is seen going to its place, as the list's own leaving was seen. A page opened any other way finds it there. */
  let entering = cameFromList();

  const page = () => workspace.querySelector<HTMLElement>('[data-work-surface="home"]');
  const starts = () => [...page()?.querySelectorAll<HTMLElement>('[data-home-group="start"] .home-start__row') ?? []];
  // Where the box fits changes with the window. What the first message is for does not.
  const emptyProject = () => {
    const home = page(), { desktopSurface, projectReadOnly } = document.body.dataset;
    return Boolean(home && !home.closest("[hidden], [data-surface-pool]") && home.querySelector("[data-empty-project]")
      && desktopSurface === "home" && projectReadOnly !== "true" && !session.curId && !session.curEvent);
  };
  /** At rest the line says nothing: the page's own help stands where it always does. */
  const rest = () => { why.replaceChildren(); };
  /** One way to begin, as a word: what it does is said once, under the row, for the one pointed at or in focus. */
  const offer = (label: string, words: string, run: () => void, mark?: Node | null) => {
    const key = el("button", "home-offer");
    key.type = "button";
    if (mark) key.append(mark);
    key.append(el("span", "", label));
    const tell = () => { why.textContent = words; }, hush = () => { if (!offers.matches(":focus-within, :hover")) rest(); };
    key.addEventListener("pointerenter", tell); key.addEventListener("focus", tell); key.addEventListener("pointerleave", hush); key.addEventListener("blur", hush);
    key.onclick = run;
    return key;
  };
  /**
   * A ready-made setup named here opens the page that sets a project up, at the look over what it would open: a round for this project with
   * that setup picked, exactly as choosing it there makes one. Nothing is opened until the person takes it on that page.
   */
  const openPack = async (pack: Pack) => {
    const project = document.body.dataset.projectId;
    if (!project || opening) return;
    opening = true;
    try {
      const id = crypto.randomUUID();
      await molisWorkRequest("/api/onboarding/context", { body: { id, project_id: project }, signal });
      await molisWorkRequest("/api/onboarding/context/" + id + "/selection", { body: { sources: [], pick: { scene_id: sceneIdOf(pack.source), answer: null } }, signal });
      location.assign("/onboarding?mode=new-project&project=" + encodeURIComponent(project) + "&journey=" + id);
    } catch (error) { opening = false; why.textContent = molisWorkRequest.text(error); }
  };
  /** The setups this computer carries for a project, read once for the project in front. Unread, the page's own row still leads to them. */
  const readPacks = () => {
    const project = document.body.dataset.projectId ?? "";
    if (!project) return false;
    if (packsOf === project) return suggestSetup;
    packsOf = project; packs = [];
    return suggestSetup = molisWorkRequest<BlueprintLibraryResult>("/projects/" + encodeURIComponent(project) + "/api/blueprints/library", { signal }).then(result => {
      if (packsOf !== project) return false;
      packs = result.packs.filter(pack => pack.source.kind === "package" && pack.place !== "personal" && !pack.in_use).slice(0, NAMED);
      ask();
      return !result.packs.some(pack => pack.in_use);
    }, () => true); // A missing list of templates does not waive review of the first task.
  };
  const paintOffers = () => {
    const rows = starts(), signature = [...rows.map(row => row.textContent), ...packs.map(pack => sceneIdOf(pack.source))].join("\n");
    if (signature === shown) return;
    shown = signature;
    // Beside setups named one by one, the page's row to that page is the way to the rest of them.
    // It ends their list as one more word, so it carries no mark of its own there.
    const last = (row: HTMLElement) => packs.length > 0 && row.dataset.homeStart === "scene";
    const own = (row: HTMLElement) => offer(last(row) ? say("workbench.home.start.more") : row.querySelector("b")?.textContent ?? "", row.querySelector("span")?.textContent ?? "", () => row.click(),
      last(row) ? null : row.querySelector("svg")?.cloneNode(true));
    // What the person brings, then the setups by name, then the page's own way to all of them.
    const [bring, ...others] = rows;
    offers.replaceChildren(...(bring ? [own(bring)] : []), ...packs.map(pack => offer(wordsOf(pack.title), wordsOf(pack.work), () => void openPack(pack))), ...others.map(own), why);
    rest();
  };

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
    if (on) moving.push(offers.animate([{ opacity: 0 }, { opacity: 1 }], timing));
  };
  const paint = () => {
    queued = false;
    if (signal.aborted) return;
    const next = wide.matches && !maximized() && panel.hidden && emptyProject()
      && !workspace.querySelector(".immersive-plugin-stage[data-split], .tab-workspace[data-exclusive]");
    // While the window is still opening, the bar's pieces are moving into place (craft-bar-in), and what is fixed inside a moving piece is
    // held to it, not to the window: the input goes to the middle once they stand, from where it then is.
    if (next && !on) {
      const settling: Animation[] = [];
      for (let piece: HTMLElement | null = slot; piece && !piece.classList.contains("workbench-bar"); piece = piece.parentElement)
        settling.push(...piece.getAnimations().filter(motion => motion.playState === "running" || motion.pending));
      if (settling.length) { void Promise.allSettled(settling.map(motion => motion.finished)).then(ask); return; }
    }
    if (next) { const title = document.body.dataset.projectTitle ?? ""; if (name.textContent !== title) name.textContent = title; }
    if (next !== on) move(() => {
      on = next;
      document.body.toggleAttribute("data-home-start", on);
      if (on) { island.append(hello, offers); shown = ""; } else for (const node of [hello, offers]) node.remove();
    }, (settled || entering) && document.visibilityState === "visible");
    // The first look, once the page was read, finds the input where it stands; from then on it is seen going.
    if (read) { settled = true; entering = false; }
    if (on) { readPacks(); paintOffers(); }
  };
  /** Many small changes of the page ask for one look, after they are all in. Not a frame's: a window nobody is looking at still has to end up right. */
  const ask = () => { if (queued) return; queued = true; queueMicrotask(paint); };

  // A system tab can park Home (or hide its pane) without changing the selected desktop surface.
  const watcher = new MutationObserver(changes => {
    if (changes.some(({ attributeName, target }) => attributeName !== "hidden" || target === panel ||
      (target instanceof HTMLElement && (target.dataset.workSurface === "home" || target.contains(page()))))) ask();
  });
  watcher.observe(document.body, { attributes: true, attributeFilter: ["data-desktop-surface", "data-assistant-max", "data-project-id", "data-project-title", "data-project-read-only"] });
  watcher.observe(panel, { attributes: true, attributeFilter: ["hidden"] });
  watcher.observe(workspace, { subtree: true, attributes: true, attributeFilter: ["data-split", "data-exclusive", "hidden"] });
  document.addEventListener("molis:home-painted", () => { read = true; ask(); }, { signal });
  wide.addEventListener("change", ask, { signal });
  signal.addEventListener("abort", () => {
    watcher.disconnect();
    for (const motion of moving) motion.cancel();
    for (const node of [hello, offers]) node.remove();
    document.body.removeAttribute("data-home-start");
  }, { once: true });
  ask();
  return () => emptyProject() && readPacks();
}
