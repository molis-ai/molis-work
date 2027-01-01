import {
  CONTEXTUAL_REQUEST_BYTES, SURFACE_LANDING_AT_EVENT, type ContextualCandidate, type SurfaceFocus, type SurfaceLanding, type SurfaceLandingAt,
} from "@molis-ai/molis-work-contracts/services/contextual";
import { conversationKey, projectId } from "../side-tools/discussion/room-state.js";
import { assistantBox, discussionBox, DOCK, messageBox, type MessageBox } from "./carry-box.js";
import { nameOf, offShelf, reasonOf, several, shelvedNow, whole, type Carried } from "./carry-held.js";
import type { CarryAt, CarryClient, CarryPorts } from "./carry-loader.js";
import { filesOf, FOLDER, OWN_PLACE_EVENT, OWN_PLACES, type OwnPlace, type OwnPlaceAsked } from "./carry-source.js";
import { ASIDE, BOX, closed, filePlaces, glyph, listed, placesAtOnce, placesRow, pluginFilePlaces, pluginPlaces, type Choice, type LightPlace } from "./carry-places.js";
import { linkedPage, webLink } from "./carry-web.js";

/**
 * A drag across the workbench (119-4): what follows the pointer, what lights up under it, and what letting go does. A light place takes
 * the thing at once and can give it back; a heavy one shows it in place first and writes only when the person confirms.
 */
type Place =
  | { readonly kind: "light"; readonly element: HTMLElement; readonly place: LightPlace }
  /** `under`: what the pointer is on, a page's frame or a part of a page of the workbench's own; the question rises from there. */
  | { readonly kind: "surface"; readonly element: HTMLElement; under: Element };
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
.mw-carry-row{position:fixed;z-index:2147482000;display:grid;box-sizing:border-box;gap:8px;padding:4px;border-radius:20px;background:var(--page,var(--surface));color:var(--muted);font-size:13px}
.mw-carry-row[hidden]{display:none}
.mw-carry-row>div{display:flex;align-items:center;justify-content:center;gap:8px;min-width:0;height:56px;padding:0 10px;border-radius:16px}
.mw-carry-row>[data-carry-place]{background:var(--surface);box-shadow:inset 0 0 0 1.5px var(--line)}
.mw-carry-row svg{flex:none;width:16px;height:16px}
.mw-carry-row span{display:-webkit-box;overflow:hidden;line-height:16px;-webkit-box-orient:vertical;-webkit-line-clamp:2}
.mw-carry-row small{flex:none;font-size:12px}
.mw-carry-row [data-carry-place=box][data-refused]{display:grid;grid-template-columns:16px minmax(0,1fr);align-content:center;gap:0 8px}
.mw-carry-row [data-carry-place=box][data-refused] svg{grid-row:1/3}
.mw-carry-row [data-carry-place=box][data-refused] span{-webkit-line-clamp:1}
.mw-carry-row [data-carry-place=box] small{overflow:hidden;grid-column:2;text-overflow:ellipsis;white-space:nowrap}
.mw-carry-row [data-carry-more] span{display:none}
.mw-carry-row [data-refused]{background:none;box-shadow:none;outline:1.5px dashed var(--line-strong,var(--line));outline-offset:-1.5px}
.mw-carry-row [data-dropping]:not([data-refused]){background:var(--accent-soft,var(--surface));box-shadow:inset 0 0 0 1.5px var(--accent);color:var(--ink);font-weight:500}
:is([data-carry-own],.is-carrying :is(.mw-disc-input,.tab-item,[data-side-tool],[data-side-block]))[data-dropping]{outline:1.5px solid var(--accent);outline-offset:-1.5px}
.mw-carry-ways{position:fixed;inset:auto;margin:0;max-height:calc(100dvh - 16px);overflow-y:auto}
.mw-carry-ways [aria-disabled]{color:var(--muted)}`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, css];
}

/** A part of this page that takes what is dragged by itself: it shows what that means before anything is written. */
function ownPlace(hit: Element | null, carried: Carried, ports: CarryPorts): { readonly element: HTMLElement; readonly place: LightPlace; readonly listed: string } | null {
  const element = hit?.closest<HTMLElement>(OWN_PLACES), answers: OwnPlace[] = [], off = offShelf(carried), things = carried !== "files" && whole(carried);
  // A file off the Shelf is a file here too: the page keeps a copy of its own.
  const what: OwnPlaceAsked["what"] = carried === "files" || off ? "files" : things ? "object" : "words", text = globalThis.t.text;
  element?.dispatchEvent(new CustomEvent<OwnPlaceAsked>(OWN_PLACE_EVENT, { bubbles: true, detail: { what, answer: place => { answers.push(place); } } }));
  const found = answers[0];
  const lying = off && shelvedNow(carried);
  const refused = found?.refused ?? (lying?.every(one => one.why) ? lying[0]!.why : what === "object" && several(carried as SurfaceFocus) ? text("workbench.carry.one-only") : "");
  return element && found ? { element, listed: found.listed, place: { id: "own", title: found.title, face: "", ...(refused ? { refused } : {}), async put(_at, given) {
    if (off) {
      const all = await off(), left = all.filter(one => one.why), files = await Promise.all(all.filter(one => !one.why).map(one => one.file()));
      if (files.length) found.put({ files });
      if (left.length) {
        const names = left.map(one => one.name);
        ports.refused(text("workbench.carry.left-out", { files: globalThis.format?.list ? globalThis.format.list.text(names) : names.join(" · ") }), left[0]!.why);
      }
      return;
    }
    const files = given?.map(one => one.file);
    if (files && closed(files)) ports.refused(text("workbench.carry.folder"), "");
    else found.put(files ? { files } : { object: (carried as SurfaceFocus).object });
  } } } : null;
}

/** A way to put it into a page, and what goes in by it. */
interface Way { readonly way: ContextualCandidate; readonly focus: SurfaceFocus }
/** `why`: its text cannot go in, or nothing of it. */
interface Ways { readonly ways: readonly Way[]; readonly why?: string }
/** Room for where it goes and whose it is, beside the words. */
const MOST_WORDS = CONTEXTUAL_REQUEST_BYTES - 16 * 1024, HEAD = 200;
/** It has only its title to show for itself: an object, or a link to the web. */
const named = (focus: SurfaceFocus) => whole(focus) || !!linkedPage(focus);
/**
 * A whole object goes into a page only as a reference, and a link as a link: its title alone would pass for its words. What is text on the Shelf can go in as that
 * text too, which is what a result is usually for, so that comes first.
 */
const waysAt = async (focus: SurfaceFocus, landing: SurfaceLanding, ports: CarryPorts): Promise<Ways> => {
  const [item] = focus.granularity === "object" ? await offShelf(focus)?.() ?? [] : [];
  if (item?.why) return { ways: [], why: item.why };
  let text = "", why: string | undefined;
  if (item?.words) try { text = await item.text(); } catch (error) { why = reasonOf(error, globalThis.t.text("workbench.desktop-shelf.file-read-failed")); }
  if (new Blob([JSON.stringify(text)]).size > MOST_WORDS) { text = ""; why = globalThis.t.text("workbench.carry.too-long-page"); }
  // What goes in is `selection_text`, whole; the target only shows what kind of thing it is, so the words are not sent twice.
  const forms: SurfaceFocus[] = [...(text.trim() ? [{ ...focus, granularity: "range" as const, targets: [{ kind: "text_range" as const, text: text.trim().slice(0, HEAD) }], selection_text: text }] : []), focus];
  const ways = (await Promise.all(forms.map(async form => (await ports.api.candidates({ pane_id: "carry", focus: form, landing })).plan.candidates
    .filter(way => way.origin === "attach" && way.available && (!named(form) || way.takes === "object")).map(way => ({ way, focus: form }))))).flat();
  return { ways, ...(why ? { why } : {}) };
};
/** Its text, among the ways it can go in, with why it cannot. */
const withoutText = (why: string | undefined): Choice[] => why ? [{ title: globalThis.t.text("workbench.carry.way-in", { title: globalThis.t.text("workbench.carry.as-text"), way: why }), refused: true, run: () => undefined }] : [];
const focusOn = (element: Element | null) => { if (element instanceof HTMLElement && element.isConnected) element.focus({ preventScroll: true }); };

/** The preview and the discussion share one rail. Keep the source visible until the person actually drops the passage. */
function discussionBehind(focus: SurfaceFocus, ports: CarryPorts, changed: (place: LightPlace) => void) {
  if (focus.place !== "side" || focus.activity !== "selecting" || !focus.selection_text || whole(focus)) return null;
  const room = globalThis.molisWorkDiscussion, block = document.querySelector<HTMLElement>("[data-side-block=discussion][hidden]");
  if (!block || !room) return null;
  const { state } = room.intake, key = conversationKey(state), unavailable = globalThis.t.text("workbench.carry.nowhere");
  const here = () => block.isConnected && room === globalThis.molisWorkDiscussion && state.booted && !!state.member
    && !!state.room && !state.note && state.projectId === projectId() && conversationKey(state) === key;
  if (!here()) return null;
  return theBox(focus, ports, changed, ASIDE, () => {
    const box = discussionBox(focus, ports), ready = here();
    return {
      ...box, current: () => here() === ready,
      refuses: async () => ready ? box.refuses() : unavailable,
      async put() {
        if (!here()) return ports.refused(unavailable, "");
        // A successful hover check is cached. Ask again before leaving the source, including for a keyboard choice.
        const target = discussionBox(focus, ports), why = await target.refuses();
        if (why || !here()) return ports.refused(why || unavailable, "");
        if (block.hidden) document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "discussion", focus: false } }));
        if (!here() || !target.current() || !block.querySelector("[data-discussion-input]")?.checkVisibility()) return ports.refused(unavailable, "");
        await target.put();
      },
    };
  });
}

function begin(focus: SurfaceFocus, from: Element | null, ports: CarryPorts, picture?: Promise<File>) {
  style();
  const chip = document.createElement("div"), name = document.createElement("b"), hint = document.createElement("span");
  chip.className = "mw-carry";
  chip.setAttribute("aria-hidden", "true");
  name.textContent = nameOf(focus);
  chip.append(name, hint);
  document.body.append(chip);
  document.documentElement.classList.add("is-carrying");

  // Said when it is let go, if it is: until then it is only on its way.
  picture?.catch(() => undefined);
  const carried: Carried = picture ? "files" : focus;
  const changed = (box: LightPlace) => { if (!held) return; row.change(box); if (place?.kind === "light" && place.place.id === box.id) place = { ...place, place: box }; say(); };
  const boxes = theBox(carried, ports, changed), choose = (label: string, choices: readonly Choice[], at: { readonly x: number; readonly y: number }) => pick(label, choices, at, () => focusOn(from));
  const behind = picture ? null : discussionBehind(focus, ports, changed);
  let aside = behind;
  const row = picture ? placesRow(filePlaces(ports, boxes.places()), pluginFilePlaces(ports), ports, choose)
    : placesRow([...boxes.places(), ...(aside ? [aside.now()] : []), ...placesAtOnce(focus, ports, choose)], whole(focus) && !offShelf(focus) ? null : pluginPlaces(focus, ports), ports, choose);
  const placeAt = (x: number, y: number): Place | null => {
    const hit = document.elementFromPoint(x, y), light = row.at(hit), box = hit?.closest<HTMLElement>("[data-assistant-composer]"), dock = hit?.closest<HTMLElement>(DOCK);
    // Let go in the panel it was dragged out of, it stays where it was.
    if (light) return from && light.element.contains(from) ? null : { kind: "light", ...light };
    const own = ownPlace(hit, carried, ports);
    if (own) return { kind: "light", element: own.element, place: own.place };
    // The preview and the discussion share a panel. The tool leads to the same draft as the visible input.
    const discussion = dock ? [...dock.querySelectorAll("textarea")].find(field => field.checkVisibility()) ?? dock
      : !picture && focus.granularity === "range" && hit?.closest<HTMLElement>("[data-side-tool=discussion]");
    if (discussion) return { kind: "light", element: discussion, place: (aside ??= theBox(carried, ports, changed, ASIDE, discussionBox)).now() };
    if (box) return { kind: "light", element: box.querySelector<HTMLElement>(".mw-composer__box") ?? box, place: boxes.now() };
    const surface = hit?.closest<HTMLElement>("[data-work-surface], [data-carry-home]");
    return surface && hit ? { kind: "surface", element: surface, under: hit } : null;
  };
  let place: Place | null = null, answer: Answer | null = null, asked = 0, reached = 0, answered = 0, frame = 0, spoken = "";
  let dropped: ((answer: Answer | null) => void) | null = null, letGo = false;
  const takers = new Map<string, Promise<Ways>>();

  const ask = (element: Element, point: SurfaceLandingAt["point"], reply: SurfaceLandingAt["answer"]) =>
    element.dispatchEvent(new CustomEvent<SurfaceLandingAt>(SURFACE_LANDING_AT_EVENT, { bubbles: true, cancelable: true, detail: { point, answer: reply } }));
  const leave = () => {
    if (!place) return;
    place.element.removeAttribute("data-dropping");
    if (place.kind === "surface") { asked++; ask(place.under, null, () => undefined); }
    place = null; answer = null;
  };
  const say = () => {
    const light = place?.kind === "light" ? place.place : null, refused = !!light?.refused || !!answer && "refused" in answer;
    // Over the editor it came from the words are its own to move: the row waits until they leave it.
    row.show(place?.kind !== "surface" || !!answer && !("refused" in answer && !answer.refused));
    const words = !place ? "" : light ? light.refused ?? light.said ?? (place!.element.closest(".mw-carry-row") ? "" : light.title)
      : !answer ? "" : "refused" in answer ? answer.refused : globalThis.t.text("workbench.carry.here");
    // The box itself lights only for what it takes; a place in the row says so with its own look.
    if (light && !place!.element.closest(".mw-carry-row")) place!.element.toggleAttribute("data-dropping", !refused);
    hint.textContent = words;
    hint.hidden = !words;
    chip.toggleAttribute("data-refused", refused);
    const heard = words || light?.title || "";
    if (heard && heard !== spoken) window.molisAnnounce?.(heard);
    spoken = heard;
  };
  const question = (x: number, y: number) => {
    if (place?.kind !== "surface") return;
    const mine = ++asked;
    let heard = false;
    const settle = (next: Answer) => {
      if (mine !== asked) return;
      const shown = row.shown();
      answer = next;
      answered = mine;
      say();
      if (dropped) dropped(answer);
      // Not as it is let go: nothing goes to a place that nobody saw.
      else if (!letGo && !shown && row.shown()) over(x, y);
    };
    const pending = !ask(place.under, { x, y }, (landing, refused) => {
      heard = true;
      reached = mine;
      if (!landing) { settle({ refused: refused ?? globalThis.t.text("workbench.carry.nowhere") }); return; }
      const found: Answer = { landing: { ...landing, aimed: true } };
      // From the work area nothing goes into the object it came from, also where that is open a second time beside itself.
      if ((focus.place ?? "main") === "main" && landing.object.kind === focus.object.kind && landing.object.id === focus.object.id) { settle({ refused: globalThis.t.text("workbench.carry.nowhere") }); return; }
      if (!named(focus)) { settle(found); return; }
      if (several(focus)) { settle({ refused: globalThis.t.text("workbench.carry.one-only") }); return; }
      // A page with a place for words may take no objects: asked once for each page, and what fails is said when it is let go.
      const page = landing.plugin_id + " " + landing.object.id + " " + landing.position;
      const taken = takers.get(page) ?? waysAt(focus, found.landing, ports);
      takers.set(page, taken);
      void taken.then(({ ways, why }) => settle(ways.length ? found : { refused: why ?? globalThis.t.text("workbench.carry.nowhere") }), () => settle(found));
    });
    // Nobody took the question: this page has nowhere to put things.
    if (!pending && !heard) settle({ refused: globalThis.t.text("workbench.carry.nowhere") });
  };
  const over = (x: number, y: number) => {
    boxes.look();
    behind?.look();
    const next = placeAt(x, y);
    // The discussion in the row belongs to the entire drag. Only the visible input belongs to one hover.
    if (!behind && aside && !(next?.kind === "light" && next.place.id === ASIDE)) { aside.end(); aside = null; }
    if (next?.element !== place?.element) {
      leave();
      place = next;
      if (place?.kind === "light") place.element.setAttribute("data-dropping", "");
    } else if (place?.kind === "surface" && next?.kind === "surface") place.under = next.under;
    // The box can be for somebody else by now, or have been asked meanwhile.
    else place = next;
    question(x, y);
    say();
    // Beside the pointer, and clear of the place it is over: that says what it is.
    const above = place?.kind === "light" ? place.element.getBoundingClientRect().top - chip.offsetHeight - 8 : null;
    chip.style.transform = `translate3d(${Math.max(6, Math.min(x + 12, innerWidth - chip.offsetWidth - 6))}px,${above ?? (y + 14 + chip.offsetHeight > innerHeight - 6 ? y - chip.offsetHeight - 14 : y + 14)}px,0)`;
  };
  let held = true;
  const release = () => { if (!held) return; held = false; boxes.end(); aside?.end(); row.remove(); document.documentElement.classList.remove("is-carrying"); };
  const end = () => { cancelAnimationFrame(frame); leave(); chip.remove(); release(); };
  /** What takes seconds (a plugin that has to start first, an owner that is asked): what was let go stays in sight until it is there. */
  const putting = () => setTimeout(() => { hint.textContent = globalThis.t.text("workbench.carry.putting"); hint.hidden = false; chip.removeAttribute("data-refused"); document.body.append(chip); }, 300);

  const drop = async (x: number, y: number) => {
    cancelAnimationFrame(frame);
    letGo = true;
    over(x, y);
    const at = place;
    if (!at) { end(); return; }
    if (at.kind === "light") {
      end();
      if (at.place.refused && at.place.id !== BOX && at.place.id !== ASIDE) ports.refused(at.place.refused, "");
      else {
        const waiting = putting();
        try { await at.place.put({ x, y }, picture && [{ file: await picture }]); } catch (reason) { ports.failed(reason); }
        clearTimeout(waiting);
        chip.remove();
      }
      return;
    }
    // What was said about a point passed on the way is no answer for where it was let go. A page that says nothing takes nothing; once it has
    // said where, its owner is still being asked whether it takes such a thing. The hand is free for the next drag meanwhile.
    let last = answer;
    if (answered !== asked) {
      hint.hidden = true;
      chip.removeAttribute("data-refused");
      release();
      const waiting = putting();
      last = await new Promise<Answer | null>(resolve => { dropped = resolve; setTimeout(() => { if (reached !== asked) resolve(null); }, 1000); });
      clearTimeout(waiting);
    }
    end();
    if (!last || "refused" in last) {
      // An empty reason: the page took it by itself.
      const why = last?.refused ?? globalThis.t.text("workbench.carry.nowhere");
      if (why) ports.refused(why, "");
      return;
    }
    try {
      const { ways, why } = await waysAt(focus, last.landing, ports);
      if (!ways.length) { ports.refused(why ?? globalThis.t.text("workbench.carry.nowhere"), ""); return; }
      const put = (one: Way) => ports.put(one.focus, one.way, { element: at.element, value: last.landing });
      if (ways.length === 1 && !why) put(ways[0]!);
      else pick(globalThis.t.text("workbench.carry.ways"), [...withoutText(why), ...ways.map(one => ({ title: one.way.title, hint: one.way.hint, run: () => put(one) }))], { x, y }, () => focusOn(from));
    } catch (reason) { ports.failed(reason); }
  };

  let at: { readonly x: number; readonly y: number } | null = null;
  // What only its owner knows of it comes a moment later, and a pointer held still says nothing.
  void offShelf(focus)?.().then(() => { if (held && at && !letGo) over(at.x, at.y); }, () => undefined);
  return {
    step(step: CarryAt) {
      if (step.phase === "cancel") { end(); return; }
      if (step.phase === "drop") { void drop(step.x, step.y); return; }
      const { x, y } = at = step;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const shown = row.shown();
        over(x, y);
        // The places that have just come up may lie under a pointer that has stopped.
        if (!shown && row.shown()) over(x, y);
      });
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
    if (choice.refused) item.setAttribute("aria-disabled", "true");
    item.addEventListener("click", () => { if (choice.refused) return; chosen = true; menu.hidePopover(); choice.run(); });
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
  (items.find(item => !item.ariaDisabled) ?? items[0]!).focus();
}

/**
 * The message box as a place among the others: its receiver's, and the Assistant's beside it when that is somebody else. A page can take
 * the box over, or let it go, while something is held over it: whoever it is for by then is said, and is who gets it.
 */
function theBox(carried: Carried, ports: CarryPorts, changed: (place: LightPlace) => void, id = BOX, make: (carried: Carried, ports: CarryPorts) => MessageBox = messageBox) {
  const text = globalThis.t.text;
  let box = make(carried, ports), no = "", asking = false, over = false, told = "";
  // Beside the pointer there is room for the whole reason. Files from outside have no words there: theirs is short, and stands on the place.
  const now = (): LightPlace => ({ id, title: box.title, face: glyph("message"), put: (_at, given) => box.put(given?.map(one => one.file)),
    ...(!no ? { said: text("workbench.carry.to-receiver", { name: box.name }) } : { refused: no, ...(carried === "files" ? {} : { note: asking ? "…" : text("workbench.carry.nowhere") }) }) });
  /** Only what is news is said. */
  const tell = () => { const place = now(), words = JSON.stringify([place.title, place.refused]); if (words !== told) { told = words; changed(place); } };
  const take = () => {
    const mine = box;
    asking = box.checks;
    no = box.refused ?? (asking ? text("workbench.carry.checking") : "");
    if (asking) void box.refuses().then(why => { if (over || box !== mine) return; asking = false; no = why ?? ""; tell(); });
  };
  const look = () => { if (box.current()) return; box = make(carried, ports); take(); tell(); };
  take();
  told = JSON.stringify([box.title, no || undefined]);
  // A message box can change receiver. A discussion drop stays with the topic named when the pointer entered.
  const watch = id === ASIDE ? undefined : setInterval(look, 250);
  return {
    now, look, end() { over = true; clearInterval(watch); },
    places(): LightPlace[] {
      if (box.assistant) return [now()];
      const beside = assistantPlace(carried, ports);
      void beside.settled().then(place => { if (!over && place.refused) changed(place); });
      return [now(), beside.place];
    },
    /** Once it is known what it takes. */
    async settled(): Promise<LightPlace[]> { this.end(); no = await box.refuses() ?? ""; asking = false; return [now(), ...(box.assistant ? [] : [await assistantPlace(carried, ports).settled()])]; },
  };
}
const asidePlace = async (focus: SurfaceFocus, ports: CarryPorts) => {
  const aside = document.querySelector(DOCK)?.checkVisibility() ? theBox(focus, ports, () => undefined, ASIDE, discussionBox)
    : discussionBehind(focus, ports, () => undefined);
  return aside ? (await aside.settled()).slice(0, 1) : [];
};
const assistantPlace = (carried: Carried, ports: CarryPorts) => {
  const { title, checks, refuses, put } = assistantBox(carried, ports), place: LightPlace = { id: "assistant", title, face: glyph("sparkles"), put: (_at, given) => put(given?.map(one => one.file)) };
  return { place, async settled(): Promise<LightPlace> { const why = checks ? await refuses() : null; return why ? { ...place, refused: why, note: globalThis.t.text("workbench.carry.nowhere") } : place; } };
};

/** By a button that names the place: no list in between, and what cannot go there says why. */
const send: CarryClient["send"] = async (focus, to, target, ports) => {
  if (to === "assistant") {
    const place = await assistantPlace(focus, ports).settled();
    if (place.refused) ports.refused(place.refused, ""); else await place.put({ x: 0, y: 0 });
    return;
  }
  const { ways: [first], why } = target && !several(focus) ? await waysAt(focus, target.value, ports) : { ways: [] };
  // The page shows it in place first, and the person confirms there. A link is not what a result asked to be put there would come to.
  if (first && !why) ports.put(first.focus, first.way, target!); else ports.refused(why ?? globalThis.t.text("workbench.carry.no-page"), "");
};

const places: CarryClient["places"] = async (focus, target, ports, bar, still = () => true, left = () => undefined) => {
  const held = document.activeElement, at = "x" in bar ? null : bar.getBoundingClientRect(), point = "x" in bar ? { x: bar.x, y: bar.y + 4 } : { x: at!.left, y: at!.bottom + 4 }, back = () => focusOn(held);
  // One that cannot be asked now does not keep the others out.
  const [{ ways, why }, plugins, boxes, aside] = await Promise.all([target && !several(focus) ? waysAt(focus, target.value, ports).catch((reason): Ways => { ports.failed(reason); return { ways: [] }; }) : { ways: [] } as Ways, pluginPlaces(focus, ports), theBox(focus, ports, () => undefined).settled(), asidePlace(focus, ports)]);
  if (!still()) return;
  const light = [...boxes, ...aside, ...placesAtOnce(focus, ports, (label, choices, where) => pick(label, choices, where, back)), ...plugins];
  await offShelf(focus)?.();
  const own = !whole(focus) ? [] : [...document.querySelectorAll<HTMLElement>(OWN_PLACES)].filter(element => element.checkVisibility()).flatMap(element => ownPlace(element, focus, ports) ?? []);
  pick(globalThis.t.text("workbench.carry.where"), [
    ...listed(light, point, ports).map(choice => ({ ...choice, run: () => { left(); choice.run(); } })),
    ...(target ? withoutText(why) : []),
    ...ways.map(({ way, focus: form }) => ({ title: globalThis.t.text("workbench.carry.way-in", { title: target!.value.object.title || way.provider_title, way: way.title }), hint: way.hint, run: () => ports.put(form, way, target!) })),
    ...own.map(({ listed: title, place }) => ({ title: place.refused ? globalThis.t.text("workbench.carry.way-in", { title, way: place.refused }) : title, refused: !!place.refused, run: () => { left(); void Promise.resolve(place.put(point)).catch(ports.failed); } })),
  ], point, back);
};

/** Kept while the browser goes on saying that files are over the window, in this page or in a plugin's. */
let holding: { beat(): void } | null = null;
const files: CarryClient["files"] = (ports, dropped) => {
  style();
  /** A folder is nothing a message box can read. */
  const whole = (places: readonly LightPlace[]) => places.map((place): LightPlace => ({ ...place, put: (at, given = []) => closed(given.map(one => one.file)) ? ports.refused(globalThis.t.text("workbench.carry.folder"), "") : place.put(at, given) }));
  const choose = (label: string, choices: readonly Choice[], at: { readonly x: number; readonly y: number }) => pick(label, choices, at, () => undefined);
  if (dropped) {
    // Let go on a page that has no use for files: where else they can go.
    const given = dropped.files.map(file => ({ file })), { x, y } = dropped;
    if (closed(dropped.files)) { ports.refused(globalThis.t.text("workbench.carry.folder"), ""); return; }
    void Promise.all([pluginFilePlaces(ports), theBox("files", ports, () => undefined).settled()]).then(([found, boxes]) => choose(globalThis.t.text("workbench.carry.where"), listed([...filePlaces(ports, whole(boxes)), ...found], { x, y }, ports, given), { x, y }), ports.failed);
    return;
  }
  if (holding) { holding.beat(); return; }
  const boxes = theBox("files", ports, place => row.change(whole([place])[0]!)), row = placesRow(filePlaces(ports, whole(boxes.places())), pluginFilePlaces(ports), ports, choose), life = new AbortController();
  let lit: HTMLElement | null = null, over = 0;
  const light = (element: HTMLElement | null) => { if (lit === element) return; lit?.removeAttribute("data-dropping"); lit = element; lit?.setAttribute("data-dropping", ""); };
  const end = () => { boxes.end(); clearTimeout(over); life.abort(); light(null); row.remove(); holding = null; };
  holding = { beat() { clearTimeout(over); over = window.setTimeout(end, 1000); } };
  for (const type of ["dragover", "drop"] as const) window.addEventListener(type, event => {
    // The place first: what it says can be drawn anew just now, and with it the very words the pointer is on.
    const hit = event.target as Element, cell = row.at(hit)?.element ?? null;
    boxes.look();
    const place = row.at(cell) ?? ownPlace(hit, "files", ports);
    light(place?.element ?? null);
    if (place) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = place.place.refused ? "none" : "copy";
    }
    if (type !== "drop") return;
    const inside = new Map([...event.dataTransfer?.items ?? []].flatMap(item => { const entry = item.webkitGetAsEntry?.(); return entry?.isDirectory ? [[entry.name, entry as FileSystemDirectoryEntry]] : []; }));
    const given = filesOf(event.dataTransfer).map(file => ({ file, inside: file.type === FOLDER ? inside.get(file.name) : undefined })), at = { x: event.clientX, y: event.clientY };
    end();
    if (place && given.length) void Promise.resolve(place.place.put(at, given)).catch(ports.failed);
  }, { capture: true, signal: life.signal });
  row.show(true);
  holding.beat();
};

/** What a link stands for: the object of this project it opens (`objectLink`), or a page of the web. A page of another project's opens nothing here. */
const linked: CarryClient["linked"] = async ({ href, title }, { home, item, known }) => {
  const url = new URL(href), part = (name: string) => url.searchParams.get(name);
  if (url.origin !== location.origin) return webLink(url.href, title);
  if (url.pathname !== home) return null;
  const id = part("openItem"), plugin = part("openPlugin"), kind = part("openObject");
  if (!id || !plugin && !kind) return null;
  if (plugin) return item({ plugin, id, title });
  const owner = Object.values(await known()).find(one => one.kind === kind)?.plugin_id ?? kind!;
  return { context_id: ("link:" + kind + ":" + id).slice(0, 240), plugin_id: owner, activity: "browsing", granularity: "object", object: { kind: kind!, id, title }, targets: [{ kind: "object", role: "object", text: title }] };
};

globalThis.molisWorkCarry = { begin, places, send, files, linked };
