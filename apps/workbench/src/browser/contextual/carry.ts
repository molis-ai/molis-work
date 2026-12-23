import {
  SURFACE_LANDING_AT_EVENT, type ContextualCandidate, type SurfaceFocus, type SurfaceLanding, type SurfaceLandingAt,
} from "@molis-ai/molis-work-contracts/services/contextual";
import { inHand } from "./api.js";
import type { CarryAt, CarryClient, CarryPorts } from "./carry-loader.js";

/**
 * A drag across the workbench (119-4): what follows the pointer, what lights up under it, and what letting go does. A light place takes
 * the thing at once and can give it back; a heavy one shows it in place first and writes only when the person confirms.
 */
type Place =
  | { readonly kind: "assistant"; readonly element: HTMLElement }
  /** `under`: what the pointer is on, a page's frame or a part of a page of the workbench's own; the question rises from there. */
  | { readonly kind: "surface"; readonly element: HTMLElement; under: Element };
interface Choice { readonly title: string; readonly hint?: string; run(): void }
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
.is-carrying-native iframe:not([data-carry-home],[data-carry-home] *){pointer-events:none!important}
.is-carrying,.is-carrying *{cursor:grabbing!important;user-select:none;-webkit-user-select:none}
.is-carrying .tab-drag-ghost{visibility:hidden}
.mw-carry-ways{position:fixed;inset:auto;margin:0}`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, css];
}

function placeAt(x: number, y: number): Place | null {
  const hit = document.elementFromPoint(x, y);
  const composer = hit?.closest<HTMLElement>("[data-assistant-composer]");
  if (composer) return { kind: "assistant", element: composer.querySelector<HTMLElement>(".mw-composer__box") ?? composer };
  const surface = hit?.closest<HTMLElement>("[data-work-surface]");
  return surface && hit ? { kind: "surface", element: surface, under: hit } : null;
}

const waysAt = async (focus: SurfaceFocus, landing: SurfaceLanding, ports: CarryPorts) =>
  (await ports.candidates(focus, landing)).plan.candidates.filter(item => item.origin === "attach" && item.available);
const focusOn = (element: Element | null) => { if (element instanceof HTMLElement && element.isConnected) element.focus({ preventScroll: true }); };

function begin(focus: SurfaceFocus, from: Element | null, ports: CarryPorts, native = false) {
  style();
  const chip = document.createElement("div"), name = document.createElement("b"), hint = document.createElement("span");
  chip.className = "mw-carry";
  chip.setAttribute("aria-hidden", "true");
  name.textContent = (focus.selection_text ?? focus.targets.map(target => target.text).join(" ")).replace(/\s+/g, " ").trim() || focus.object.title || "";
  chip.append(name, hint);
  document.body.append(chip);
  const carrying = native ? "is-carrying-native" : "is-carrying", life = new AbortController();
  document.documentElement.classList.add(carrying);
  chip.hidden = native;

  let place: Place | null = null, answer: Answer | null = null, asked = 0, frame = 0, spoken = "";
  let dropped: ((answer: Answer | null) => void) | null = null;

  const ask = (element: Element, point: SurfaceLandingAt["point"], reply: SurfaceLandingAt["answer"]) =>
    element.dispatchEvent(new CustomEvent<SurfaceLandingAt>(SURFACE_LANDING_AT_EVENT, { bubbles: true, cancelable: true, detail: { point, answer: reply } }));
  const leave = () => {
    if (!place) return;
    place.element.removeAttribute("data-dropping");
    if (place.kind === "surface") { asked++; ask(place.under, null, () => undefined); }
    place = null; answer = null;
  };
  const say = () => {
    const refused = !!answer && "refused" in answer, words = !place ? "" : place.kind === "assistant" ? globalThis.t.text("workbench.carry.to-assistant")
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
    const settle = (next: Answer) => {
      if (mine !== asked) return;
      answer = next;
      say();
      dropped?.(answer);
    };
    // A whole object goes into a page as a reference, which no page takes yet: its title alone would pass for its words.
    if (focus.granularity === "object") { settle({ refused: globalThis.t.text("workbench.carry.nowhere") }); return; }
    const pending = !ask(place.under, { x, y }, (landing, refused) => settle(landing ? { landing: { ...landing, aimed: true } } : { refused: refused || globalThis.t.text("workbench.carry.nowhere") }));
    // Nobody took the question: this page has nowhere to put things.
    if (!pending && mine === asked && !answer) settle({ refused: globalThis.t.text("workbench.carry.nowhere") });
  };
  /** Back over the editor it came from, which moves its own words. */
  const home = (x: number, y: number) => native && !!from?.contains(document.elementFromPoint(x, y));
  const over = (x: number, y: number) => {
    chip.hidden = home(x, y);
    if (chip.hidden) { leave(); return; }
    chip.style.transform = `translate3d(${Math.max(6, Math.min(x + 12, innerWidth - chip.offsetWidth - 6))}px,${y + 14 + chip.offsetHeight > innerHeight - 6 ? y - chip.offsetHeight - 14 : y + 14}px,0)`;
    const next = placeAt(x, y);
    if (next?.element !== place?.element) {
      leave();
      place = next;
      if (place?.kind === "assistant") place.element.setAttribute("data-dropping", "");
    } else if (place?.kind === "surface" && next?.kind === "surface") place.under = next.under;
    question(x, y);
    say();
  };
  const end = () => {
    life.abort();
    cancelAnimationFrame(frame);
    leave();
    chip.remove();
    from?.removeAttribute("data-carry-home");
    document.documentElement.classList.remove(carrying);
  };

  let let_go = false;
  const drop = async (x: number, y: number) => {
    let_go = true;
    cancelAnimationFrame(frame);
    over(x, y);
    const at = place;
    if (!at) { end(); return; }
    if (at.kind === "assistant") {
      end();
      toAssistant(focus, ports);
      return;
    }
    const last = answer ?? await new Promise<Answer | null>(resolve => { dropped = resolve; setTimeout(() => resolve(null), 1000); });
    end();
    if (!last || "refused" in last) { ports.refused(last?.refused ?? globalThis.t.text("workbench.carry.nowhere"), ""); return; }
    try {
      const ways = await waysAt(focus, last.landing, ports);
      if (!ways.length) { ports.refused(globalThis.t.text("workbench.carry.nowhere"), ""); return; }
      const put = (way: ContextualCandidate) => ports.put(focus, way, { element: at.element, value: last.landing });
      if (ways.length === 1) put(ways[0]!);
      else pick(globalThis.t.text("workbench.carry.ways"), ways.map(way => ({ title: way.title, hint: way.hint, run: () => put(way) })), { x, y }, () => focusOn(from));
    } catch (reason) { ports.failed(reason); }
  };

  const step = (at: CarryAt) => {
    // The browser ends its own drag after the drop, which may still be waiting for the page's answer.
    if (let_go) return;
    if (at.phase === "cancel") { end(); return; }
    if (at.phase === "drop") { void drop(at.x, at.y); return; }
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => over(at.x, at.y));
  };
  if (native) {
    // Other pages would take the browser's drag as plain words: it stays with the workbench until it is back where it came from.
    from?.setAttribute("data-carry-home", "");
    for (const [type, phase] of [["dragover", "move"], ["drop", "drop"]] as const) window.addEventListener(type, event => {
      const { clientX: x, clientY: y } = event;
      if (home(x, y)) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      step({ phase, x, y });
    }, { capture: true, signal: life.signal });
  }
  return { step };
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

const toAssistant: CarryClient["toAssistant"] = (focus, ports) => {
  const { new: _new, ...said } = inHand(focus), { object: { kind, id, title }, granularity } = focus;
  // A whole object goes as itself: its owner is asked for its text when the message is sent.
  const given = granularity === "object" ? { source: said.source, materials: [{ title: title || id, subject: { kind, id } }] } : said;
  document.dispatchEvent(new CustomEvent("molis:assistant-open", { cancelable: true, detail: { ...given, open: false, placed: (undo: () => void) => {
    // The box makes room for what came first: the line that says so then stands clear of it.
    const box = document.querySelector("[data-assistant-island]");
    requestAnimationFrame(() => void Promise.allSettled((box?.getAnimations({ subtree: true }) ?? []).map(one => one.finished)).then(() => ports.said(globalThis.t.text("workbench.carry.in-assistant"), undo, "[data-assistant-island]")));
  } } }));
};

const places: CarryClient["places"] = async (focus, target, ports, bar, still, left) => {
  const held = document.activeElement, ways = target ? await waysAt(focus, target.value, ports) : [];
  if (!still()) return;
  const at = bar.getBoundingClientRect();
  pick(globalThis.t.text("workbench.carry.where"), [
    { title: globalThis.t.text("workbench.carry.assistant"), run: () => { left(); toAssistant(focus, ports); } },
    ...ways.map(way => ({ title: globalThis.t.text("workbench.carry.way-in", { title: target!.value.object.title || way.provider_title, way: way.title }), hint: way.hint, run: () => ports.put(focus, way, target!) })),
  ], { x: at.left, y: at.bottom + 4 }, () => focusOn(held));
};

globalThis.molisWorkCarry = { begin, places, toAssistant };
