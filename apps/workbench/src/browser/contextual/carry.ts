import {
  SURFACE_LANDING_AT_EVENT, type ContextualCandidate, type SurfaceFocus, type SurfaceLanding, type SurfaceLandingAt,
} from "@molis-ai/molis-work-contracts/services/contextual";
import { messageBox, type MessageBox } from "./carry-box.js";
import type { CarryAt, CarryClient, CarryPorts } from "./carry-loader.js";

/**
 * A drag across the workbench (119-4): what follows the pointer, what lights up under it, and what letting go does. A light place takes
 * the thing at once and can give it back; a heavy one shows it in place first and writes only when the person confirms.
 */
type Place =
  | { readonly kind: "box"; readonly element: HTMLElement }
  /** `under`: what the pointer is on, a page's frame or a part of a page of the workbench's own; the question rises from there. */
  | { readonly kind: "surface"; readonly element: HTMLElement; under: Element };
/** `later`: what is to be said on it instead, once that is known. */
interface Choice { readonly title: string; readonly hint?: string; readonly later?: Promise<string | null>; run(): void }
type Answer = { readonly landing: SurfaceLanding } | { readonly refused: string };

let styled = false;
function style() {
  if (styled) return;
  styled = true;
  const css = new CSSStyleSheet();
  css.replaceSync(`.mw-carry{position:fixed;left:0;top:0;z-index:2147483000;max-width:260px;padding:6px 10px;border:1px solid var(--line-strong,var(--line));border-radius:8px;background:var(--surface);color:var(--ink);font-size:13px;line-height:18px;box-shadow:var(--shadow-pop,none);pointer-events:none}
.mw-carry b{display:block;overflow:hidden;font-weight:500;text-overflow:ellipsis;white-space:nowrap}
.mw-carry span{display:block;color:var(--muted);font-size:12px}
.mw-carry[data-refused] span{color:var(--danger,var(--red))}
.is-carrying,.is-carrying *{cursor:grabbing!important;user-select:none;-webkit-user-select:none}
.is-carrying .tab-drag-ghost{visibility:hidden}
.mw-carry-ways{position:fixed;inset:auto;margin:0}`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, css];
}

function placeAt(x: number, y: number): Place | null {
  const hit = document.elementFromPoint(x, y);
  const composer = hit?.closest<HTMLElement>("[data-assistant-composer]");
  if (composer) return { kind: "box", element: composer.querySelector<HTMLElement>(".mw-composer__box") ?? composer };
  const surface = hit?.closest<HTMLElement>("[data-work-surface]");
  return surface && hit ? { kind: "surface", element: surface, under: hit } : null;
}

const waysAt = async (focus: SurfaceFocus, landing: SurfaceLanding, ports: CarryPorts) =>
  (await ports.candidates(focus, landing)).plan.candidates.filter(item => item.origin === "attach" && item.available);
const focusOn = (element: Element | null) => { if (element instanceof HTMLElement && element.isConnected) element.focus({ preventScroll: true }); };

function begin(focus: SurfaceFocus, from: Element | null, ports: CarryPorts) {
  style();
  const chip = document.createElement("div"), name = document.createElement("b"), hint = document.createElement("span");
  chip.className = "mw-carry";
  chip.setAttribute("aria-hidden", "true");
  name.textContent = (focus.selection_text ?? focus.targets.map(target => target.text).join(" ")).replace(/\s+/g, " ").trim() || focus.object.title || "";
  chip.append(name, hint);
  document.body.append(chip);
  document.documentElement.classList.add("is-carrying");

  let place: Place | null = null, answer: Answer | null = null, asked = 0, answered = 0, frame = 0, spoken = "";
  // Who the message box is for as the drag comes over it, and why it takes nothing of this, once that is known.
  let box: MessageBox | null = null, no = "", checking = false;
  let dropped: ((answer: Answer | null) => void) | null = null;

  const ask = (element: Element, point: SurfaceLandingAt["point"], reply: SurfaceLandingAt["answer"]) =>
    element.dispatchEvent(new CustomEvent<SurfaceLandingAt>(SURFACE_LANDING_AT_EVENT, { bubbles: true, cancelable: true, detail: { point, answer: reply } }));
  const leave = () => {
    if (!place) return;
    place.element.removeAttribute("data-dropping");
    if (place.kind === "surface") { asked++; ask(place.under, null, () => undefined); }
    place = null; answer = null; box = null;
  };
  /** Taken again when the box turns to somebody else under the drag. */
  const aim = (element: HTMLElement) => {
    const now = box = messageBox(focus, ports);
    no = ""; checking = now.checks;
    element.toggleAttribute("data-dropping", !checking);
    void now.refuses().then(why => {
      if (box !== now) return;
      no = why ?? ""; checking = false;
      element.toggleAttribute("data-dropping", !no);
      say();
    });
  };
  const say = () => {
    const refused = place?.kind === "box" ? !!no : !!answer && "refused" in answer, words = !place ? "" : place.kind === "box" ? checking ? globalThis.t.text("workbench.carry.checking") : no || globalThis.t.text("workbench.carry.to-receiver", { name: box!.name })
      : !answer ? "" : "refused" in answer ? answer.refused : globalThis.t.text("workbench.carry.here");
    hint.textContent = words;
    hint.hidden = !words;
    chip.toggleAttribute("data-refused", refused);
    if (words && words !== spoken) window.molisAnnounce?.(words);
    spoken = words;
  };
  const question = (x: number, y: number) => {
    if (place?.kind !== "surface") return;
    const mine = ++asked;
    let heard = false;
    const settle = (next: Answer) => {
      if (mine !== asked) return;
      answer = next;
      answered = mine;
      say();
      dropped?.(answer);
    };
    // A whole object goes into a page as a reference, which no page takes yet: its title alone would pass for its words.
    if (focus.granularity === "object") { settle({ refused: globalThis.t.text("workbench.carry.nowhere") }); return; }
    const pending = !ask(place.under, { x, y }, (landing, refused) => { heard = true; settle(landing ? { landing: { ...landing, aimed: true } } : { refused: refused ?? globalThis.t.text("workbench.carry.nowhere") }); });
    // Nobody took the question: this page has nowhere to put things.
    if (!pending && !heard) settle({ refused: globalThis.t.text("workbench.carry.nowhere") });
  };
  const over = (x: number, y: number) => {
    chip.style.transform = `translate3d(${Math.max(6, Math.min(x + 12, innerWidth - chip.offsetWidth - 6))}px,${y + 14 + chip.offsetHeight > innerHeight - 6 ? y - chip.offsetHeight - 14 : y + 14}px,0)`;
    const next = placeAt(x, y);
    if (next?.element !== place?.element) {
      leave();
      place = next;
      if (place?.kind === "box") aim(place.element);
    } else if (place?.kind === "surface" && next?.kind === "surface") place.under = next.under;
    else if (place?.kind === "box" && !box!.current()) aim(place.element);
    question(x, y);
    say();
  };
  // A pointer held still says nothing, and the box can turn to somebody else meanwhile.
  const watch = setInterval(() => { if (place?.kind === "box" && !box!.current()) { aim(place.element); say(); } }, 250);
  const end = () => {
    clearInterval(watch);
    cancelAnimationFrame(frame);
    leave();
    chip.remove();
    document.documentElement.classList.remove("is-carrying");
  };

  const drop = async (x: number, y: number) => {
    cancelAnimationFrame(frame);
    over(x, y);
    const at = place;
    if (!at) { end(); return; }
    if (at.kind === "box") {
      const to = box!;
      end();
      await to.put();
      return;
    }
    // What was said about a point passed on the way is no answer for where it was let go.
    const last = answered === asked ? answer : await new Promise<Answer | null>(resolve => { dropped = resolve; setTimeout(() => resolve(null), 1000); });
    end();
    if (!last || "refused" in last) {
      // An empty reason: the page took it by itself.
      const why = last?.refused ?? globalThis.t.text("workbench.carry.nowhere");
      if (why) ports.refused(why, "");
      return;
    }
    try {
      const ways = await waysAt(focus, last.landing, ports);
      if (!ways.length) { ports.refused(globalThis.t.text("workbench.carry.nowhere"), ""); return; }
      const put = (way: ContextualCandidate) => ports.put(focus, way, { element: at.element, value: last.landing });
      if (ways.length === 1) put(ways[0]!);
      else pick(globalThis.t.text("workbench.carry.ways"), ways.map(way => ({ title: way.title, hint: way.hint, run: () => put(way) })), { x, y }, () => focusOn(from));
    } catch (reason) { ports.failed(reason); }
  };

  return {
    step(at: CarryAt) {
      if (at.phase === "cancel") { end(); return; }
      if (at.phase === "drop") { void drop(at.x, at.y); return; }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => over(at.x, at.y));
    },
  };
}

/** What can be done with it where it was let go, or where it can go at all: a menu at the point. */
function pick(label: string, choices: readonly Choice[], at: { readonly x: number; readonly y: number }, back: () => void) {
  style();
  const menu = document.createElement("div");
  let chosen = false;
  menu.className = "mw-menu mw-carry-ways";
  menu.popover = "auto";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", label);
  for (const choice of choices) {
    const item = document.createElement("button");
    item.type = "button"; item.className = "mw-menu__item"; item.textContent = choice.title; item.title = choice.hint ?? "";
    item.setAttribute("role", "menuitem");
    void choice.later?.then(words => { if (words) item.textContent = words; });
    item.addEventListener("click", () => { chosen = true; menu.hidePopover(); choice.run(); });
    menu.append(item);
  }
  const items = [...menu.querySelectorAll("button")];
  menu.addEventListener("keydown", event => {
    const now = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? now + 1 : event.key === "ArrowUp" ? now - 1 : event.key === "Home" ? 0 : event.key === "End" ? -1 : null;
    if (next === null) return;
    event.preventDefault();
    items[(next + items.length) % items.length]!.focus();
  });
  menu.addEventListener("toggle", event => {
    if ((event as ToggleEvent).newState !== "closed") return;
    menu.remove();
    if (!chosen) back();
  });
  document.body.append(menu);
  menu.showPopover();
  menu.style.left = Math.max(8, Math.min(at.x, innerWidth - menu.offsetWidth - 8)) + "px";
  menu.style.top = Math.max(8, Math.min(at.y, innerHeight - menu.offsetHeight - 8)) + "px";
  items[0]!.focus();
}

const toBox: CarryClient["toBox"] = (focus, ports) => messageBox(focus, ports).put();

const places: CarryClient["places"] = async (focus, target, ports, bar, still, left) => {
  const held = document.activeElement, ways = target ? await waysAt(focus, target.value, ports) : [];
  if (!still()) return;
  const at = bar.getBoundingClientRect(), box = messageBox(focus, ports), title = globalThis.t.text("workbench.carry.box-of", { name: box.name });
  pick(globalThis.t.text("workbench.carry.where"), [
    { title, later: box.refuses().then(way => way && globalThis.t.text("workbench.carry.way-in", { title, way })), run: () => { left(); void box.put(); } },
    ...ways.map(way => ({ title: globalThis.t.text("workbench.carry.way-in", { title: target!.value.object.title || way.provider_title, way: way.title }), hint: way.hint, run: () => ports.put(focus, way, target!) })),
  ], { x: at.left, y: at.bottom + 4 }, () => focusOn(held));
};

globalThis.molisWorkCarry = { begin, places, toBox };
