import { isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ScrollFollower } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { createSideKit } from "./side-kit.js";
import { surfaceWaitWords } from "./process.js";
import { clip } from "./stage.js";
import { TERMINAL_WIDTH } from "./terminal.js";
import type { Display, ReadText, Session } from "./types.js";

interface LayoutOptions {
  /** What stands in the side column needs more room than the information does: the terminal. */
  wide: () => boolean;
  /** The conversation in front, "" for a new one. `begun`: the first message has just made it out of that new one. `tasks` stays undefined until its board has been read. */
  conversation: () => { id: string; begun: boolean; tasks: boolean | undefined };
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
const sideMost = (wide: boolean) => wide ? TERMINAL_WIDTH : SIDE_MAX;

/**
 * The conversation stands on the input, as wide as it, and what is known about it beside it where there is room: never over the
 * right column's blocks, which keep their place. Elsewhere the information lies over the conversation when asked for.
 */
export function createLayout({ wide, conversation, signal, changed, paintStrip, syncComposer, side, sideToggle, display, island, panel }: LayoutOptions) {
  const expandMenu = island.querySelector<HTMLElement>("[data-assistant-expand-menu]");
  const pair = island.querySelector<HTMLButtonElement>("[data-assistant-pair]");
  const workspace = document.querySelector<HTMLElement>(".immersive-workspace[data-workspace]");
  const stage = workspace?.querySelector<HTMLElement>(".immersive-plugin-stage");
  // Opening a side preview can suspend the two columns without changing the person's choice.
  const pairRequested = () => panel.hasAttribute("data-pair-requested");
  let beside = false, fullWidth = false, maximized = false, previousDrawer = false;
  const spacious = () => beside;
  // Maximized, the column opens by itself only where the conversation came with tasks. What arrives while the person reads
  // moves nothing, and their own choice for this conversation wins until the page goes.
  const sides = new Map<string, boolean>();
  const besideWords = () => {
    const { id, begun, tasks } = conversation();
    if (begun && !sides.has(id) && sides.has("")) { sides.set(id, sides.get("")!); sides.delete(""); }
    const known = sides.get(id);
    if (known === undefined && tasks !== undefined && id) sides.set(id, tasks);
    return known ?? tasks ?? false;
  };
  const sideOpen = () => beside ? !maximized || besideWords() : display.drawerOpen;
  const lift = () => {
    const both = !maximized && window.innerWidth <= 760 && !panel.hidden && document.body.dataset.sideOpen === "true";
    document.body.toggleAttribute("data-side-lifted", both);
    if (both) document.body.style.setProperty("--side-lift", `${Math.round(window.innerHeight - island.getBoundingClientRect().top + panel.offsetHeight + GAP * 2)}px`);
  };
  let sideWidth = 0;
  /** Only whether the column stands: nothing is measured, drawn or mounted again. */
  const paintSide = () => {
    const open = sideOpen();
    panel.dataset.side = open ? "open" : "closed";
    sideToggle?.setAttribute("aria-expanded", String(open));
    if (maximized) document.querySelector("[data-assistant-info-toggle]")?.setAttribute("aria-expanded", String(open));
    island.toggleAttribute("data-side-shown", !panel.hidden && open);
    // The input stands beside the column too, outside this panel.
    if (maximized) document.body.style.setProperty("--talk-side", beside && open ? `${sideWidth}px` : "0px"); else document.body.style.removeProperty("--talk-side");
  };
  const paintLayout = () => {
    if (!panel) return;
    const phone = window.innerWidth <= 760;
    const blocks = document.body.dataset.sideOpen === "true" && !phone ? document.getElementById("side-panel") : null;
    const end = (blocks?.getBoundingClientRect().left ?? window.innerWidth) - GAP;
    const was = beside, wasFull = fullWidth, wasMax = maximized;
    maximized = panel.hasAttribute("data-max");
    // Give the live page the space normally used for the information column. Its contents remain in the drawer.
    const canPair = Boolean(stage && pair && !maximized && !blocks && window.innerWidth >= 980
      && workspace?.dataset.directory !== "open" && !stage.hasAttribute("data-split") && !document.body.classList.contains("arrival-page"));
    const paired = pairRequested() && canPair && !panel.hidden;
    if (pair) { pair.hidden = !canPair; pair.setAttribute("aria-pressed", String(paired)); }
    panel.toggleAttribute("data-paired", paired);
    document.body.toggleAttribute("data-assistant-paired", paired);
    const box = island.getBoundingClientRect();
    const room = maximized ? Math.min(sideMost(wide()), Math.round(window.innerWidth * (wide() ? .34 : .23)))
      : paired || blocks || phone ? 0 : Math.min(sideMost(wide()), Math.floor(end - box.right - GAP));
    fullWidth = !maximized && room >= SIDE_MAX;
    beside = maximized ? window.innerWidth >= 940 : room >= SIDE_MIN;
    if (!wasMax && maximized) previousDrawer = display.drawerOpen;
    if (was !== beside || wasMax !== maximized) display.drawerOpen = wasMax && !maximized && !beside && previousDrawer;
    if (expandMenu) expandMenu.hidden = maximized || beside;
    const width = Math.min(box.width, end - box.left);
    panel.style.setProperty("--assistant-side-w", `${room}px`);
    panel.style.setProperty("--assistant-w", `${Math.round(beside ? width + GAP + room : width)}px`);
    panel.dataset.layout = beside ? "split" : "drawer";
    sideWidth = room;
    paintSide();
    lift();
    paintStrip(); syncComposer();
    if (was !== beside || wasFull !== fullWidth || wasMax !== maximized) changed();
  };
  const liftObserver = new ResizeObserver(lift);
  if (panel) liftObserver.observe(panel);
  const setSide = (open: boolean) => {
    if (maximized && beside) sides.set(conversation().id, open);
    else display.drawerOpen = open;
    paintLayout();
  };
  sideToggle?.addEventListener("click", () => {
    setSide(!sideOpen());
    if (!sideOpen()) return;
    side?.querySelector<HTMLElement>("[role=tab][aria-selected=true], button")?.focus();
  }, { signal });
  const refresh = () => { if (panel && !panel.hidden) paintLayout(); };
  const pairWithPage = (enabled: boolean) => { panel.toggleAttribute("data-pair-requested", enabled); refresh(); };
  pair?.addEventListener("click", () => pairWithPage(!pairRequested()), { signal });
  const frameChanges = new MutationObserver(refresh);
  if (workspace) frameChanges.observe(workspace, { attributes: true, attributeFilter: ["data-directory"] });
  if (stage) frameChanges.observe(stage, { attributes: true, attributeFilter: ["data-split"] });
  window.addEventListener("resize", refresh, { passive: true, signal });
  document.addEventListener("molis:side-shown", refresh, { signal });
  const column = document.getElementById("side-panel");
  const sizeObserver = new ResizeObserver(refresh);
  sizeObserver.observe(island);
  if (column) sizeObserver.observe(column);
  signal.addEventListener("abort", () => {
    liftObserver.disconnect();
    frameChanges.disconnect();
    panel.removeAttribute("data-pair-requested");
    document.body.removeAttribute("data-assistant-paired");
    sizeObserver.disconnect();
  }, { once: true });
  island.addEventListener("click", (event) => {
    const target = event.target as Element;
    if (beside || !display.drawerOpen || sideToggle?.contains(target) || (maximized ? side.contains(target) : !target.closest(".assistant-main"))) return;
    display.drawerOpen = false;
    paintLayout();
  }, { capture: true, signal });
  return { spacious, canRestoreList: () => fullWidth, paintLayout, paintSide, sideOpen, setSide, pairWithPage };
}

interface Options {
  /** The person is taken to something in the conversation: the panel makes room for a waiting card before the way there is measured. */
  arrive: (node: HTMLElement) => void;
  kit: ReturnType<typeof createSideKit>;
  readText: ReadText;
  when: (iso: string) => string;
  conversation: { scrollOwner(): ScrollFollower | undefined };
  thread: HTMLElement;
  island: HTMLElement;
  getWork: () => AssistantWork | null;
  display: Display;
  session: Session;
  isLive: (state: string) => boolean;
  panel: HTMLElement;
  layout: ReturnType<typeof createLayout>;
  WAITING: Set<string>;
  workLabel: (work: AssistantWork) => string;
  ringState: (state: string) => string;
}

export function createStrip({
  arrive, kit, readText, when, conversation, thread, island, getWork, display, session, isLive, panel, layout,
  WAITING, workLabel, ringState,
}: Options) {
  /** The person has what its latest round needs next: it goes on by itself once they give it back. */
  const heldByPerson = (work: AssistantWork | null) => {
    const wait = work && session.view?.work.work_id === work.work_id ? session.view.rounds.at(-1)?.surface_wait : undefined;
    return wait?.for === "person" ? wait : undefined;
  };
  const nowLine = (work: AssistantWork | null) => {
    if (!work) return readText("workbench.assistant-strip.starts-first-message-choose-who-does-where-lives");
    const held = heldByPerson(work);
    if (held) return held.surface === "browser" ? readText("workbench.assistant-strip.have-browser-hand-back-side-panel-assistant-will") : surfaceWaitWords(held);
    if (work.pending_control) return "";
    const view = session.view && session.view.work.work_id === work.work_id ? session.view : null;
    const rounds = view?.rounds ?? [];
    const last = rounds[rounds.length - 1];
    const reviews = [...view?.reviews ?? [], ...view?.delegated_reviews ?? []];
    if (reviews.length) return reviews[0].summary + (reviews.length > 1 ? " · +" + (reviews.length - 1) : "");
    const question = [...last?.awaiting_input ?? [], ...view?.delegated_questions ?? []].find(item => item.answerable !== false);
    if (question) return clip(question.prompt, 80);
    if (work.state === "running") { const live = last && [...last.activity].reverse().find((item) => item.state === "started"); return live ? kit.activityLine(live) : readText("workbench.assistant-strip.working"); }
    const ready = (view?.cards ?? []).filter((card) => card.status === "ready" || card.status === "needs-input").length;
    if (ready) return ready + " " + readText("workbench.assistant-strip.actions-waiting");
    if (work.state === "paused") return readText("workbench.assistant-strip.paused-click-continue-go");
    if (work.state === "needs-check") return readText("workbench.assistant-strip.operation-s-outcome-unconfirmed-check-first");
    if (work.state === "unreadable") return readText("workbench.assistant-strip.state-unreadable");
    if ((work.state === "failed" || work.state === "stopped") && last && last.stop_reason && last.stop_reason_code !== "person") return last.stop_reason;
    if (work.state === "completed" && last && last.ended_at) return readText("workbench.assistant-strip.finished") + " " + when(last.ended_at);
    return "";
  };
  const jumpTo = (target: string | HTMLElement) => {
    const node = typeof target === "string" ? thread.querySelector<HTMLElement>(target) : target;
    if (!node) return;
    if (!layout.spacious() && display.drawerOpen) { display.drawerOpen = false; layout.paintLayout(); }
    const still = isCraftStill();
    conversation.scrollOwner()?.release(); arrive(node); thread.scrollTo({ top: node.getBoundingClientRect().top - thread.getBoundingClientRect().top + thread.scrollTop - 16, behavior: still ? "auto" : "smooth" });
    node.removeAttribute("data-flash"); void node.offsetWidth; node.setAttribute("data-flash", "");
    setTimeout(() => node.removeAttribute("data-flash"), 700);
    (node.querySelector<HTMLElement>('.assistant-card-actions button:not([disabled]), [data-ix-action]:not([disabled]), [data-ix-focus]')
      || node.querySelector<HTMLElement>("button:not([disabled]):not(.assistant-code-copy):not(.assistant-code-more), input, select, textarea"))?.focus({ preventScroll: true });
  };
  const waitsOn = (work: AssistantWork | null) => Boolean(work && session.view && session.view.work.work_id === work.work_id && session.view.next_html && (WAITING.has(work.state) || session.view.has_waiting_step));
  const strip = island.querySelector<HTMLElement>("[data-assistant-strip]");
  function paintStrip() {
    if (!strip || !panel) return;
    const work = session.view && session.view.work.work_id === session.curId ? session.view.work : getWork();
    display.stepRow?.paint();
    const state = work ? work.state : "idle", next = waitsOn(work);
    const liveChildren = work && session.view && session.view.delegated ? session.view.delegated.filter((child) => isLive(child.state)).length : 0;
    strip.hidden = !work || panel.hidden || layout.sideOpen() || !(next || work.pending_control || state === "paused"
      || !!heldByPerson(work) || (liveChildren && !isLive(state)));
    const stateNode = strip.querySelector<HTMLElement>("[data-assistant-strip-state]")!, nowNode = strip.querySelector<HTMLElement>("[data-assistant-strip-now]")!;
    if (strip.hidden) {
      if (nowNode.textContent) { nowNode.textContent = ""; nowNode.removeAttribute("title"); }
      return;
    }
    strip.dataset.tone = WAITING.has(state) ? "waiting" : state === "running" ? "running" : "";
    stateNode.textContent = workLabel(work!); stateNode.dataset.state = state; stateNode.dataset.mwState = ringState(state);
    nowNode.textContent = nowLine(work); nowNode.title = nowNode.textContent;
  }
  return { paintStrip, waitsOn, jumpTo, nowLine };
}
