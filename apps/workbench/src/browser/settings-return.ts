import { motionCurve, motionDuration } from "@molis-ai/molis-work-plugin-sdk/browser";
import {
  RETURN_TRIP_RULES, createReturnOwner, leaveReturnWindow, needOfAddress, placeOf, returnFrom, returnLanding, returnLink, returnNeed, startReturnWindow,
  type ReturnNeed, type ReturnPlace, type ReturnStatus, type ReturnTrip,
} from "./return-trips.js";

const uiText = globalThis.t;

/**
 * The `settings-return` owner (specs/draft-and-return/spec.md §2.2): this window's return trips, in the outer document only. It is set
 * up first in the client (browser/shell/initialization.ts), before any frame mounts, so a frame host's claim is answered from the start.
 *
 * - The window number (§2.2): the `pagehide` mark is read and removed at once; a new tab, a copied tab and a sign-in landing page
 *   (`returnLanding`) get a new number and lose the copied trips.
 * - `open`: the settings directory calls it after it opened the settings for `molis-work:open-settings-path`. Only a request that
 *   carries the frame host's `return_id` and a page's `from` opens a trip the page claims; a link inside the settings opens none.
 * - `saved`: a settings page saved what a trip may need; the trip is read back from its owner, and when met on the page it was opened
 *   for (and not met when it opened) the person goes back. Elsewhere in the settings the bar says it is set up.
 * - `molis-work:place-changed`: the settings closed or changed into another cover, not by this owner: the trip is read and settled.
 *   Only after `start`: until then the changes are the document's own start (a reload, a language switch), judged once by `boot`.
 * - Going back: close the cover (as `closeCover` steps back), then the surface's own open when the place is not the one in front, or
 *   the Assistant on the Work; then settle, so a page that claims finds itself shown.
 */

/** The parts of the tab workspace (browser/shell/tab-workspace.ts) the owner uses; every one may be missing. */
export interface SettingsReturnWorkspace {
  exclusive?(): string | null;
  coverPlace?(kind: string | null): string | null | undefined;
  pluginTitle?(surface: string): string | undefined;
  closeCover?(): boolean;
  setExclusive?(kind: string | null): void;
  returnToTab?(id: string, surface: string): boolean;
  shownPlugin?(): string | null | undefined;
  state?(): { focusedPaneId?: string } | null | undefined;
  openItem?(surface: string, id: string): void;
  openPlugin?(surface: string): void;
}

export interface SettingsReturnHost {
  projectId: string;
  prefix: string;
  tabWorkspace(): SettingsReturnWorkspace | null | undefined;
  showToast?(text: string): void;
  setDirectory?(name: string, push: boolean, focus: boolean): void;
}

export interface SettingsReturn {
  /** The settings were opened for this request onto "<kind> <section>"; `wasOpen` when they were already showing. */
  open(detail: unknown, cover: string, wasOpen: boolean): void;
  /** A trip a page asked for that could not open: its wait ends at once. */
  refuse(id: unknown): void;
  /** An ordinary settings link in this document: where it sits is where the person came from. */
  link(anchor: Element, href: string, cover: string, wasOpen: boolean): void;
  /** A settings page saved what a trip may need; `known` when its answer already says the need is met, so it is not read again. */
  saved(kind: ReturnNeed["kind"], known?: boolean): Promise<void>;
  /**
   * The document's start is done: the settings the boot address asks for (`?settings=`, `?settingsPath=`, as after switching the
   * language) are open by now, so the trips are judged against the cover as it is. The settings directory calls it once, detached
   * from this object (a timer callback), so it uses no `this`.
   */
  start(): void;
  paint(): void;
}

type Detail = Record<string, unknown> & { answer?: unknown };
const detailOf = (event: Event): Detail | null => {
  const detail = (event as CustomEvent<unknown>).detail;
  return detail && typeof detail === "object" ? detail as Detail : null;
};
const announce = (id: string, status: ReturnStatus | "ended" | "refused") => document.dispatchEvent(new CustomEvent("molis-work:return-settled", { detail: { return_id: id, status } }));
/** A trip a page asked for that did not open (no settings, no trips in this document): its `go()` is refused at once. */
const refuse = (id: unknown) => { if (typeof id === "string" && id.length <= 64) announce(id, "refused"); };
/** Said on the bar and in the toast when the place the person came from was closed. */
const GONE = "workbench.settings-return.source-closed";
const IDLE: SettingsReturn = { open: detail => refuse((detail as Detail | null)?.return_id), refuse, link() {}, saved: async () => {}, start() {}, paint() {} };

function sessionStore(): Storage | null {
  try { return sessionStorage; } catch { return null; }
}

/** Reads a need back from its owner, as the person, through the routes the settings already use (§3.4). */
async function readNeed(need: ReturnNeed, fallback: string): Promise<boolean> {
  type Read = { health?: { status?: string }[]; connections?: { state?: string }[]; status?: string };
  const path = need.kind === "model" ? "/api/settings/models" : need.kind === "connection" ? "/api/settings/connectors/connections?service_id=" + encodeURIComponent(need.service_id)
    : need.kind === "setup" ? "/api/settings/connectors/authorizations/" + encodeURIComponent(need.authorization_id) : "";
  if (!path) return false;
  const read = await molisWorkRequest<Read>(path, { fallback });
  return need.kind === "model" ? (read.health || []).some(entry => entry?.status === "ready")
    : need.kind === "connection" ? (read.connections || []).some(row => row?.state === "connected") : read?.status === "connected";
}

/** The layout's answer for a place (`molis-work:layout-holds`, tab-workspace-places.ts); undefined when nobody answered. */
function holds(place: ReturnPlace): boolean | undefined {
  const detail: Detail = { pane: place.pane, surface: place.surface };
  document.dispatchEvent(new CustomEvent("molis-work:layout-holds", { detail }));
  return typeof detail.answer === "boolean" ? detail.answer : undefined;
}

const placeOfTrip = (trip: ReturnTrip) => trip.from.kind === "assistant" ? null : trip.from.place ?? null;
type BarState = "waiting" | "look" | "ready" | "gone";
const setText = (node: Element | null | undefined, text: string) => { if (node && node.textContent !== text) node.textContent = text; };

/** One control next to the workbench input. Keep the outgoing words during the slide, but end interaction immediately. */
function paintReturnBar(bar: HTMLElement, trip: ReturnTrip | null, name: string | null, ready: boolean) {
  if (!trip) {
    delete bar.dataset.settingsReturnBar;
    bar.inert = true;
    return;
  }
  const place = placeOfTrip(trip);
  const state: BarState = place !== null && holds(place) === false ? "gone" : ready ? "ready" : trip.met_at_open || trip.need.kind === "none" ? "look" : "waiting";
  const back = bar.querySelector<HTMLButtonElement>("[data-return-bar-back]")!;
  const stay = bar.querySelector<HTMLButtonElement>("[data-return-bar-stay]")!;
  const label = state === "gone" ? uiText.text("workbench.settings-return.close-settings")
    : name ? uiText.text("workbench.settings-return.name", { name })
    : state === "waiting" ? uiText.text("workbench.settings-return.go-back-now") : uiText.text("workbench.settings-return.go-back");
  const hint = state === "gone" ? uiText.text(GONE) : state === "ready" ? uiText.text("workbench.settings-return.ready")
    : state === "look" ? uiText.text("workbench.settings-return.back-instruction")
    : (trip.need.kind === "model" ? uiText.text("workbench.settings-return.waiting-model") : uiText.text("workbench.settings-return.waiting-connection"))
      + (trip.carry?.draft_key ? uiText.text("workbench.settings-return.what-wrote-kept") : "");
  const cancel = state === "waiting" ? uiText.text("workbench.settings-return.cancel-auto") : uiText.text("workbench.settings-return.stay");
  bar.dataset.settingsReturnBar = trip.id;
  bar.dataset.returnBarState = state;
  back.querySelector("use")?.setAttribute("href", state === "gone" ? "#icon-x" : "#icon-back");
  back.setAttribute("aria-label", label);
  back.setAttribute("aria-description", hint);
  back.dataset.returnShort = state === "gone" ? label : uiText.text("workbench.settings-return.go-back");
  back.dataset.craftTip = label + " · " + hint;
  setText(back.querySelector("[data-slot=button-label]"), label);
  stay.hidden = state === "gone";
  stay.setAttribute("aria-label", cancel);
  setText(stay.querySelector(".mw-sr-only"), cancel);
  bar.inert = false;
  setText(bar.querySelector("[data-return-bar-body]"), hint);
}

/** Lay out the row once. Only the two backgrounds stretch; the text, caret and keys keep their own shape. */
function slideReturn(bar: HTMLElement, change: () => void) {
  const slot = bar.parentElement;
  const dock = slot?.querySelector<HTMLElement>("[data-assistant-island]");
  const input = dock?.querySelector<HTMLElement>(".work-line-paper");
  const chip = bar.querySelector<HTMLElement>(".mw-return-bar__paper");
  if (!slot || !dock || !input || !chip || document.documentElement.hasAttribute("data-craft-still") || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    change();
    return;
  }
  const moving = slot.querySelectorAll<HTMLElement>("[data-work-state], .assistant-composer .mw-composer__text, [data-work-keys]");
  const from = input.getBoundingClientRect().width, shown = chip.getBoundingClientRect().width;
  const left = Array.from(moving, node => node.getBoundingClientRect().left);
  const timing = { id: "settings-return", duration: motionDuration(), easing: motionCurve() };
  change();
  // Reversing partway through a slide starts from the visible edges, including after a fast dismissal.
  for (const node of [bar, chip, dock, input, ...moving]) {
    for (const animation of node.getAnimations()) if (animation.id === timing.id) animation.cancel();
  }
  const to = input.getBoundingClientRect().width, width = bar.getBoundingClientRect().width;
  if (!from || !to || !width) return;
  const shift = Array.from(moving, (node, i) => left[i] - node.getBoundingClientRect().left);
  // Lend the real capsule's current colour and focus ring to the moving layer for this slide only.
  const { backgroundColor, boxShadow } = getComputedStyle(dock);
  if (bar.inert) bar.animate([{ visibility: "visible" }, { visibility: "visible" }], timing);
  chip.animate([{ transform: `scaleX(${shown / width})` }, { transform: `scaleX(${bar.inert ? 0 : 1})` }], timing);
  dock.animate({ backgroundColor: ["transparent", "transparent"], boxShadow: ["none", "none"] }, timing);
  input.animate([{ backgroundColor, boxShadow, transform: `scaleX(${from / to})` }, { backgroundColor, boxShadow, transform: "none" }], timing);
  moving.forEach((node, i) => {
    const x = shift[i];
    if (Math.abs(x) < .5) return;
    const crop = node.matches(".mw-composer__text") && x > 0;
    node.animate([
      { translate: x + "px", ...(crop ? { clipPath: `inset(0 ${x}px 0 0)` } : {}) },
      { translate: "none", ...(crop ? { clipPath: "inset(0)" } : {}) },
    ], timing);
  });
}

export function createSettingsReturn(host: SettingsReturnHost): SettingsReturn {
  const project = host.projectId || "", prefix = host.prefix || "";
  if (!project || window.top !== window) return IDLE;
  const storage = sessionStore();
  if (!storage) return IDLE;
  const windowId = startReturnWindow(storage, Date.now(), returnLanding(location.search, location.origin), () => crypto.randomUUID());
  const workspace = () => host.tabWorkspace() || null;
  const coverKind = () => workspace()?.exclusive?.() || null;
  const fallback = uiText.text("workbench.settings-return.try-again"), read = (need: ReturnNeed) => readNeed(need, fallback);
  const ready = new Set<string>();
  const owner = createReturnOwner({
    storage, window: windowId, project, now: () => Date.now(), newId: () => crypto.randomUUID(),
    setTimer: (run, ms) => setTimeout(run, ms), clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>), read, holds,
    settled: (id: string, status: ReturnStatus | "ended") => {
      ready.delete(id);
      announce(id, status);
    },
    changed: () => paint(),
  });
  /** Without a name the button and the toast use their generic wording. */
  const nameOf = (trip: ReturnTrip) => {
    if (trip.from.kind === "assistant") return uiText.text("workbench.settings-return.assistant");
    const place = placeOfTrip(trip);
    return (place && workspace()?.pluginTitle?.(place.surface)) || null;
  };
  const sectionOf = (trip: ReturnTrip) => trip.cover.split(" ")[1] || "";
  const shownSection = () => (workspace()?.coverPlace?.(coverKind()) || "").split(" ")[0];
  // `started`: the document's start is done (`start`); the covers its start restores and closes before that are not the person's doing.
  let closing = false, started = false;
  const closeSettings = () => {
    closing = true;
    try {
      if (!workspace()?.closeCover?.()) { host.setDirectory?.("root", true, false); workspace()?.setExclusive?.(null); }
    } finally { closing = false; }
  };
  /** Where the person lands: here (the place is in front once the cover is off, or the surface's own open moved it), or gone. */
  const travel = (trip: ReturnTrip): "here" | "gone" => {
    if (coverKind()) closeSettings();
    if (trip.from.kind === "assistant") {
      document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: trip.from.work_id } }));
      return "here";
    }
    const place = placeOfTrip(trip);
    if (!place) return "here";
    const tabs = workspace();
    if (tabs?.returnToTab?.(place.pane, place.surface)) return "here";
    if (tabs?.shownPlugin?.() === place.surface && tabs?.state?.()?.focusedPaneId === place.pane) return "here";
    const object = trip.carry?.object?.id;
    if (!returnLink(prefix, place.surface, object) || (holds(place) === false && !object)) return "gone";
    if (object) tabs?.openItem?.(place.surface, object); else tabs?.openPlugin?.(place.surface);
    return "here";
  };
  const back = async (trip: ReturnTrip | null, met?: boolean) => {
    if (!trip || trip.outcome) return;
    const status: ReturnStatus = met === true || await owner.met(trip.need) ? "ready" : "not_ready";
    // Closing the chip, replacing the trip or leaving this cover while readNeed was pending wins.
    if (owner.current(coverKind())?.id !== trip.id) return;
    const landed = travel(trip);
    owner.settle(trip.id, status);
    const name = nameOf(trip), model = trip.need.kind === "model";
    if (landed === "gone") host.showToast?.(uiText.text(GONE));
    else if (status === "ready" && trip.need.kind !== "none") host.showToast?.(model ? (name ? uiText.text("workbench.settings-return.model-connected-back-name", { name }) : uiText.text("workbench.settings-return.model-ready"))
      : name ? uiText.text("workbench.settings-return.connected-back-name", { name }) : uiText.text("workbench.settings-return.connected"));
  };
  const bar = document.querySelector<HTMLElement>("[data-work-line-slot] [data-return-bar]");
  function paint() {
    if (!bar) return;
    const trip = owner.current(coverKind());
    const update = () => paintReturnBar(bar, trip, trip && nameOf(trip), Boolean(trip && ready.has(trip.id)));
    if (trip ? bar.inert : !bar.inert) slideReturn(bar, update);
    else update();
    document.body.toggleAttribute("data-settings-has-return", !!trip && bar.dataset.returnBarState !== "gone");
  }
  bar?.querySelector("[data-return-bar-back]")?.addEventListener("click", () => {
    const trip = owner.current(coverKind());
    if (trip && trip.id === bar.dataset.settingsReturnBar) void back(trip);
  });
  bar?.querySelector("[data-return-bar-stay]")?.addEventListener("click", () => {
    const trip = owner.current(coverKind());
    if (!trip || trip.id !== bar.dataset.settingsReturnBar) return;
    // End this wait without touching the settings form or interrupting a provider save.
    ready.delete(trip.id);
    owner.drop(trip.id, true);
    // An open conversation hides the clock. Keep keyboard focus in the same line.
    const line = bar.closest("[data-work-line-slot]");
    const state = line?.querySelector<HTMLButtonElement>("[data-work-state]");
    const target = state?.checkVisibility() ? state : line?.querySelector<HTMLButtonElement>("[data-dialog-open]");
    target?.focus({ preventScroll: true });
  });
  const claim = (event: Event) => {
    const detail = detailOf(event);
    if (detail) detail.answer = owner.claim(detail);
  };
  document.addEventListener("molis-work:return-claim", claim);
  document.addEventListener("molis-work:place-changed", event => {
    const detail = detailOf(event), previous = detail?.previous && typeof detail.previous === "object" ? detail.previous as Detail : null;
    const cover = detail?.cover ?? null, before = previous?.cover ?? null;
    if (started && !closing && cover !== before) for (const trip of owner.list()) if (!trip.outcome && trip.cover.split(" ")[0] === before) void owner.check(trip.id);
    paint();
  });
  // Installed before the first client scope. Its pagehide cleanup must not cancel
  // the trips that this document is handing to the next one on reload.
  addEventListener("pagehide", event => {
    if (!event.persisted) document.removeEventListener("molis-work:return-claim", claim);
    leaveReturnWindow(storage, windowId, Date.now());
  });
  addEventListener("pageshow", event => {
    if (!event.persisted) return;
    try { storage.removeItem(RETURN_TRIP_RULES.keys.handoff); } catch { return; }
    owner.reload();
    paint();
  });
  return {
    start() {
      if (started) return;
      started = true;
      void owner.boot(coverKind()).then(paint);
    },
    open(detail, cover, wasOpen) {
      const asked = detail && typeof detail === "object" ? detail as Detail : {};
      const id = typeof asked.return_id === "string" ? asked.return_id : null;
      if (wasOpen && !id) return;
      const from = returnFrom(asked.from) || { kind: "under-cover" as const, place: null };
      const need = returnNeed(asked.need) || needOfAddress(String(asked.href || ""), location.origin, prefix);
      const claim = id !== null && from.kind === "page";
      const opened = owner.open({ ...(id ? { id } : {}), from, need, claim, ...(claim ? { carry: asked.carry } : {}), cover });
      if (!opened && id) refuse(id);
      paint();
    },
    refuse,
    link(anchor, href, cover, wasOpen) {
      if (wasOpen) return;
      const surface = anchor.closest<HTMLElement>("[data-work-surface]")?.dataset.workSurface || "";
      owner.open({ from: { kind: "under-cover", place: placeOf(anchor, surface) }, need: needOfAddress(href, location.origin, prefix), claim: false, cover });
      paint();
    },
    async saved(kind, known) {
      const trip = owner.current(coverKind());
      if (!trip || trip.need.kind !== kind || !(known === true || await owner.met(trip.need))) return;
      const current = owner.current(coverKind());
      if (current?.id !== trip.id) return;
      if (!current.met_at_open && sectionOf(current) === shownSection()) await back(current, true);
      else { ready.add(trip.id); paint(); }
    },
    paint,
  };
}
