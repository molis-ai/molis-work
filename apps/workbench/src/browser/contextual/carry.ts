import {
  SURFACE_LANDING_AT_EVENT, type ContextualCandidate, type SurfaceFocus, type SurfaceLanding, type SurfaceLandingAt,
} from "@molis-ai/molis-work-contracts/services/contextual";
import { assistantBox, discussionBox, DOCK, messageBox, type MessageBox } from "./carry-box.js";
import type { CarryAt, CarryClient, CarryPorts } from "./carry-loader.js";
import { filesOf, FOLDER, OWN_PLACE_EVENT, OWN_PLACES, type OwnPlace, type OwnPlaceAsked } from "./carry-source.js";
import { ASIDE, BOX, closed, filePlaces, glyph, listed, placesAtOnce, placesRow, pluginFilePlaces, pluginPlaces, whole, type Choice, type LightPlace } from "./carry-places.js";
import { webLink } from "./carry-web.js";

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
.mw-carry-row [data-carry-place=box]:has(small){display:grid;grid-template-columns:16px minmax(0,1fr);align-content:center;gap:0 8px}
.mw-carry-row [data-carry-place=box]:has(small) svg{grid-row:1/3}
.mw-carry-row [data-carry-place=box]:has(small) span{-webkit-line-clamp:1}
.mw-carry-row [data-carry-place=box] small{overflow:hidden;grid-column:2;text-overflow:ellipsis;white-space:nowrap}
.mw-carry-row [data-carry-more] span{display:none}
.mw-carry-row [data-refused]{background:none;box-shadow:none;outline:1.5px dashed var(--line-strong,var(--line));outline-offset:-1.5px}
.mw-carry-row [data-dropping]:not([data-refused]){background:var(--accent-soft,var(--surface));box-shadow:inset 0 0 0 1.5px var(--accent);color:var(--ink);font-weight:500}
:is([data-carry-own],.is-carrying :is(.mw-disc-dock-input,.tab-item,[data-side-plugin],[data-side-block]))[data-dropping]{outline:1.5px solid var(--accent);outline-offset:-1.5px}
.mw-carry-ways{position:fixed;inset:auto;margin:0;max-height:calc(100dvh - 16px);overflow-y:auto}
.mw-carry-ways [aria-disabled]{color:var(--muted)}`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, css];
}

/** A part of this page that takes what is dragged by itself: it shows what that means before anything is written. */
function ownPlace(hit: Element | null, what: OwnPlaceAsked["what"], ports: CarryPorts, object?: SurfaceFocus["object"]): { readonly element: HTMLElement; readonly place: LightPlace; readonly listed: string } | null {
  const element = hit?.closest<HTMLElement>(OWN_PLACES), answers: OwnPlace[] = [];
  element?.dispatchEvent(new CustomEvent<OwnPlaceAsked>(OWN_PLACE_EVENT, { bubbles: true, detail: { what, answer: place => { answers.push(place); } } }));
  const found = answers[0];
  return element && found ? { element, listed: found.listed, place: { id: "own", title: found.title, face: "", ...(found.refused ? { refused: found.refused } : {}), put(_at, given) {
    const files = given?.map(one => one.file);
    if (files && closed(files)) ports.refused(globalThis.t.text("workbench.carry.folder"), "");
    else found.put(files ? { files } : { object: object! });
  } } } : null;
}

/** A whole object goes into a page only as a reference: its title alone would pass for its words. */
const waysAt = async (focus: SurfaceFocus, landing: SurfaceLanding, ports: CarryPorts) =>
  (await ports.api.candidates({ pane_id: "carry", focus, landing })).plan.candidates.filter(item => item.origin === "attach" && item.available && (focus.granularity !== "object" || item.takes === "object"));
const focusOn = (element: Element | null) => { if (element instanceof HTMLElement && element.isConnected) element.focus({ preventScroll: true }); };

function begin(focus: SurfaceFocus, from: Element | null, ports: CarryPorts, picture?: Promise<File>) {
  style();
  const chip = document.createElement("div"), name = document.createElement("b"), hint = document.createElement("span");
  chip.className = "mw-carry";
  chip.setAttribute("aria-hidden", "true");
  name.textContent = (focus.selection_text ?? focus.targets.map(target => target.text).join(" ")).replace(/\s+/g, " ").trim() || focus.object.title || "";
  chip.append(name, hint);
  document.body.append(chip);
  document.documentElement.classList.add("is-carrying");

  // Said when it is let go, if it is: until then it is only on its way.
  picture?.catch(() => undefined);
  const carried = picture ? "files" : focus;
  const changed = (box: LightPlace) => { row.change(box); if (place?.kind === "light" && place.place.id === box.id) place = { ...place, place: box }; say(); };
  const boxes = theBox(carried, ports, changed), choose = (label: string, choices: readonly Choice[], at: { readonly x: number; readonly y: number }) => pick(label, choices, at, () => focusOn(from));
  const row = picture ? placesRow(filePlaces(ports, boxes.places()), pluginFilePlaces(ports), ports, choose)
    : placesRow([...boxes.places(), ...placesAtOnce(focus, ports, choose)], whole(focus) ? null : pluginPlaces(focus, ports), ports, choose);
  let aside: ReturnType<typeof theBox> | null = null;
  const placeAt = (x: number, y: number): Place | null => {
    const hit = document.elementFromPoint(x, y), light = row.at(hit), box = hit?.closest<HTMLElement>("[data-assistant-composer]"), dock = hit?.closest<HTMLElement>(DOCK);
    // Let go in the panel it was dragged out of, it stays where it was.
    if (light) return from && light.element.contains(from) ? null : { kind: "light", ...light };
    const own = ownPlace(hit, picture ? "files" : whole(focus) ? "object" : "words", ports, focus.object);
    if (own) return { kind: "light", element: own.element, place: own.place };
    if (dock) return { kind: "light", element: [...dock.querySelectorAll("textarea")].find(field => field.checkVisibility()) ?? dock, place: (aside ??= theBox(carried, ports, changed, ASIDE, discussionBox)).now() };
    if (box) return { kind: "light", element: box.querySelector<HTMLElement>(".mw-composer__box") ?? box, place: boxes.now() };
    const surface = hit?.closest<HTMLElement>("[data-work-surface], [data-carry-home]");
    return surface && hit ? { kind: "surface", element: surface, under: hit } : null;
  };
  let place: Place | null = null, answer: Answer | null = null, asked = 0, reached = 0, answered = 0, frame = 0, spoken = "";
  let dropped: ((answer: Answer | null) => void) | null = null, letGo = false;
  const takers = new Map<string, Promise<boolean>>();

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
      if (focus.granularity !== "object") { settle(found); return; }
      // A page with a place for words may take no objects: asked once for each page, and what fails is said when it is let go.
      const page = landing.plugin_id + " " + landing.object.id + " " + landing.position;
      const taken = takers.get(page) ?? waysAt(focus, found.landing, ports).then(ways => ways.length > 0, () => true);
      takers.set(page, taken);
      void taken.then(yes => settle(yes ? found : { refused: globalThis.t.text("workbench.carry.nowhere") }));
    });
    // Nobody took the question: this page has nowhere to put things.
    if (!pending && !heard) settle({ refused: globalThis.t.text("workbench.carry.nowhere") });
  };
  const over = (x: number, y: number) => {
    boxes.look();
    aside?.look();
    const next = placeAt(x, y);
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
      frame = requestAnimationFrame(() => {
        const shown = row.shown();
        over(at.x, at.y);
        // The places that have just come up may lie under a pointer that has stopped.
        if (!shown && row.shown()) over(at.x, at.y);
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
function theBox(carried: SurfaceFocus | "files", ports: CarryPorts, changed: (place: LightPlace) => void, id = BOX, make: (carried: SurfaceFocus | "files", ports: CarryPorts) => MessageBox = messageBox) {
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
  // A pointer held still says nothing, and the box can turn meanwhile.
  const watch = setInterval(look, 250);
  return {
    now, look, end() { over = true; clearInterval(watch); },
    places: (): LightPlace[] => [now(), ...(box.assistant ? [] : [assistantPlace(carried, ports)])],
    /** Once it is known what it takes. */
    async settled() { this.end(); no = await box.refuses() ?? ""; asking = false; return this.places(); },
  };
}
const asidePlace = async (focus: SurfaceFocus, ports: CarryPorts) => document.querySelector(DOCK)?.checkVisibility() ? (await theBox(focus, ports, () => undefined, ASIDE, discussionBox).settled()).slice(0, 1) : [];
const assistantPlace = (carried: SurfaceFocus | "files", ports: CarryPorts): LightPlace => {
  const { title, put } = assistantBox(carried, ports);
  return { id: "assistant", title, face: glyph("sparkles"), put: (_at, given) => put(given?.map(one => one.file)) };
};

const places: CarryClient["places"] = async (focus, target, ports, bar, still = () => true, left = () => undefined) => {
  const held = document.activeElement, at = bar.getBoundingClientRect(), point = { x: at.left, y: at.bottom + 4 }, back = () => focusOn(held);
  const [ways, plugins, boxes, aside] = await Promise.all([target ? waysAt(focus, target.value, ports) : [], pluginPlaces(focus, ports), theBox(focus, ports, () => undefined).settled(), asidePlace(focus, ports)]);
  if (!still()) return;
  const light = [...boxes, ...aside, ...placesAtOnce(focus, ports, (label, choices, where) => pick(label, choices, where, back)), ...plugins];
  const own = !whole(focus) ? [] : [...document.querySelectorAll<HTMLElement>(OWN_PLACES)].filter(element => element.checkVisibility()).flatMap(element => ownPlace(element, "object", ports, focus.object) ?? []);
  pick(globalThis.t.text("workbench.carry.where"), [
    ...listed(light, point, ports).map(choice => ({ ...choice, run: () => { left(); choice.run(); } })),
    ...ways.map(way => ({ title: globalThis.t.text("workbench.carry.way-in", { title: target!.value.object.title || way.provider_title, way: way.title }), hint: way.hint, run: () => ports.put(focus, way, target!) })),
    ...own.map(({ listed: title, place }) => ({ title, run: () => { left(); void place.put(point); } })),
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

globalThis.molisWorkCarry = { begin, places, files, linked };
