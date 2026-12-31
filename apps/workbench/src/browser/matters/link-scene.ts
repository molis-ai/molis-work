import { type MatterSceneView, renderMatterScene, renderSceneSays } from "../../matters-parts.js";
import { setLetters } from "@molis-ai/molis-work-plugin-sdk/browser";
import { still } from "./fly.js";
import { asOrdered, type Linked, otherOf } from "./relations.js";

/**
 * Two matters that bear on each other, on the matters page (122-3, specs/work-mainline/contract-design.md §11). At rest, hairlines run from their two
 * rows into the words at the end of the later one. Pressed, the two names walk to the front, everything else steps back, and across from them
 * stands what it is about and what the person can do; answered, they stand in their order and walk back into the page. Nothing of it
 * leaves the column the matters have. Who asked for less motion sees each end at once. What an assistant read in the two stands across from each,
 * and each one's threads go to its own words; while it reads, one bundle goes down the page to the matter it is at.
 */
export interface LinkScenePorts {
  /** What the page draws now, or the one that was opened; undefined once it no longer stands. */
  linked(): Linked | undefined;
  view(linked: Linked, on: string): MatterSceneView;
  /** The person's answer. It is false when it was not taken, which has been said by then. */
  order(linked: Linked, first: string): Promise<boolean>;
  unset(linked: Linked): Promise<boolean>;
  pass(linked: Linked): Promise<boolean>;
  /** Of two things that are used together, the other one goes into the matter that is looked at as well. */
  join(linked: Linked, on: string): Promise<boolean>;
  /** `on`: the one of the two that is looked at. */
  thing(linked: Linked, on: string): void;
  /** Gone again: another one may be drawn. */
  gone(linked: Linked | undefined): void;
  /** Another one is asked for, and comes to the front next. */
  asked(): boolean;
  /** It no longer stands while the person looks at it. */
  over(): void;
}

const NARROW = 760, TRAVEL_MS = 700, LOOK_MS = 420, REST_MS = 90, STAYS_MS = 1900, CALM_MS = 450, THREADS = 11, NAME_SIZE = 28, THING_SIZE = 22, BAR = 116;
const EASE = "cubic-bezier(.22,1,.36,1)", ROWS = ".mt-face :is(.mt-stop,.mt-item)", HEADS = ".mt-group>h2";
/** Each matter keeps its own bundle of threads, whichever of the two stands first. The third goes on from the first of them, or down the page. */
type Side = 0 | 1 | 2;
const SIDES = [0, 1, 2] as const, ON: Side = 2;
interface Point { x: number; y: number }
interface Source { x: number; y: number; h: number; size: number; color: string }
const near = (value: number) => Math.round(value * 10) / 10;

/** The threads of both, drawn from where their names end to what they come together in. `open` runs from the page at rest to the two at the front. */
function createThreads(): { readonly svg: SVGSVGElement; draw(side: Side, from: Point, to: Point, weight: number, open: number, atLeft: boolean, lean?: number): void; down(from: Point, lane: number, to: Point, weight: number): void } {
  const holder = document.createElement("div"), id = "mt-threads";
  holder.innerHTML = `<svg class="mt-threads" aria-hidden="true"><defs>${SIDES.map(side => `<linearGradient id="${id}-${side}" gradientUnits="userSpaceOnUse"><stop stop-color="currentColor" stop-opacity="0"/><stop offset=".16" stop-color="currentColor" stop-opacity=".7"/><stop offset=".84" stop-color="currentColor"/><stop offset="1" stop-color="currentColor" stop-opacity=".1"/></linearGradient>`).join("")}</defs>`
    + [...SIDES].reverse().map(side => `<g data-side="${side}" stroke="url(#${id}-${side})">${Array.from({ length: THREADS }, (_, at) => `<path stroke-width="${at % 4 === 1 ? 1 : .6}" opacity="${(.45 + .5 * Math.cos(at * 1.1) ** 2).toFixed(2)}"/>`).join("")}</g>`).join("") + "</svg>";
  const svg = holder.firstElementChild as SVGSVGElement;
  return { svg, down(from, lane, to, weight) {
    const group = svg.querySelector(`[data-side="${ON}"]`)!, fade = svg.querySelector(`#${id}-${ON}`)!, y = Math.max(to.y, from.y + 1), run = y - from.y, xy = (x: number, y_: number) => `${near(x)} ${near(y_)}`;
    group.setAttribute("opacity", String(near(100 * weight) / 100));
    for (const [name, value] of Object.entries({ x1: from.x, y1: from.y - 20, x2: from.x, y2: y + .01 })) fade.setAttribute(name, String(value));
    [...group.children].forEach((thread, at) => {
      const off = at / (THREADS - 1) - .5, x = lane + off * 34 + Math.sin(at * 1.9 + y * .012) * 13;
      (thread as SVGPathElement).style.display = "";
      thread.setAttribute("d", run < 6 ? `M${xy(from.x, from.y + off * 2)}H${near(from.x + 46)}`
        : `M${xy(from.x, from.y + off * 2)}C${xy(lane - 50, from.y + off * 5)} ${xy(x, from.y + Math.min(30, run * .3))} ${xy(x, from.y + run * .5)}S${xy(x - 6, y + off * 2)} ${xy(to.x, y + off * 2)}`);
    });
  }, draw(side, from, to, weight, open, atLeft, lean = 0) {
    const group = svg.querySelector(`[data-side="${side}"]`)!, fade = svg.querySelector(`#${id}-${side}`)!, far = to.x - from.x, fall = to.y - from.y, wide = 3 + open * (atLeft ? 15 : Math.min(15, far * .1)), sign = side === 1 ? -1 : 1;
    // They leave a name close together, open up and cross once, and come together again. At rest they keep to their own row until they are near the words, so no other row has them over it.
    const turn = Math.max(.52, 1 - Math.max(74, Math.abs(fall) * .5) / Math.max(far, 1)) * (1 - open) + .52 * open;
    group.setAttribute("opacity", String(near(100 * weight * (.3 + .62 * open)) / 100));
    for (const [name, value] of Object.entries(atLeft ? { x1: from.x, y1: from.y, x2: from.x, y2: to.y + .01 } : { x1: from.x, y1: 0, x2: to.x, y2: 0 })) fade.setAttribute(name, String(value));
    [...group.children].forEach((thread, at) => {
      const off = at / (THREADS - 1) - .5, wave = Math.sin(at * 1.7 + side * 2) * wide * .35, xy = (x: number, y: number) => `${near(x)} ${near(y)}`, out = 15 + off * 13 + wave * .3;
      const middle = from.y + fall / 2 + lean * open - off * wide * 1.5 * sign + wave;
      thread.setAttribute("d", atLeft
        ? `M${xy(from.x, from.y + off * 2)}C${xy(from.x - out, from.y + 2)} ${xy(from.x - out, from.y + 14)} ${xy(from.x - 17 + off * 9, from.y + fall / 2)}S${xy(to.x - out + off * 6, to.y)} ${xy(to.x, to.y + off * 2)}`
        : `M${xy(from.x, from.y + off * 1.6)}C${xy(from.x + far * .2, from.y + off * wide * 2.4 + wave)} ${xy(from.x + far * turn * (.84 - .15 * open), from.y + fall * .12 * open + off * wide * 2 * sign + wave)} ${xy(from.x + far * turn, middle)}S${xy(from.x + far * (turn + (1 - turn) * .57), to.y - off * wide * .9)} ${xy(to.x, to.y + off * 2.4)}`);
      (thread as SVGPathElement).style.display = open < .05 && at % 2 ? "none" : "";
    });
  } };
}

/** The rows step back from the two that come to the front, and are fainter the further they stand. Where the two take the whole page (`alone`), nothing else shows. */
function recede(page: HTMLElement, at: { x: number; top: number; bottom: number; alone: boolean }, box: (node: Element) => DOMRect): void {
  const rows = [...page.querySelectorAll<HTMLElement>(ROWS)], pair = rows.flatMap((row, index) => row.dataset.mtPair ? [index] : []), top = pair[0] ?? 0, end = pair.at(-1) ?? top;
  const boxes = rows.map(box), up = top > 0 ? at.top - 34 - boxes[top - 1]!.bottom : 0, down = end < rows.length - 1 ? at.bottom + 34 - boxes[end + 1]!.top : 0;
  const name = page.querySelector(".mt-face .mt-item-name"), across = name ? at.x - box(name).left : 0;
  rows.forEach((row, index) => {
    const away = index < top ? top - index : index - end;
    row.style.transform = away > 0 ? `translate(${across}px,${index < top ? up : down}px)` : "";
    row.style.opacity = String(at.alone || away <= 0 ? 0 : Math.max(.07, .34 - (away - 1) * .075));
  });
  for (const head of page.querySelectorAll<HTMLElement>(HEADS)) head.style.opacity = "0";
}
const restore = (page: HTMLElement) => { for (const row of page.querySelectorAll<HTMLElement>(`${ROWS},${HEADS}`)) { row.style.transform = ""; row.style.opacity = ""; } };

/** Where words end, on their last line, as far as they are seen. */
function endOf(words: Element, box: (node: Range | Element) => DOMRect): Point {
  const range = document.createRange(); range.selectNodeContents(words);
  const origin = box(words), whole = words.getBoundingClientRect(), last = [...range.getClientRects()].filter(one => one.width).at(-1) ?? whole;
  return { x: Math.min(last.right, whole.right) - whole.left + origin.left, y: last.top + last.height / 2 - whole.top + origin.top };
}
/** Where a name is written in a row, whatever says it there. */
export function written(root: Element, name: string): Range | undefined {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const at = node.textContent!.indexOf(name);
    if (at < 0 || !node.parentElement?.checkVisibility()) continue;
    const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + name.length);
    return range;
  }
  return undefined;
}

export function createLinkScene(ports: LinkScenePorts) {
  const layer = document.createElement("div"), scene = document.createElement("section"), threads = createThreads();
  layer.className = "mt-links"; scene.className = "mt-scene"; scene.hidden = true; scene.tabIndex = -1; layer.append(threads.svg, scene);
  let page: HTMLElement | null = null, phase: "rest" | "open" | "leaving" = "rest", on = "", shown: Linked | undefined, settling: string | undefined, busy = false, visit = 0, leaving = 0, stays = 0, rest = 0, calm = 0, calmed = 0, at = { x: 0, top: 0, bottom: 0, alone: false };
  /** How strong the threads of each are, and how far the two have come to the front. */
  const now = { 0: 0, 1: 0, 2: 0, open: 0, x: 0, y: 0 }; let reading: string | undefined, saysDrawn = "", from = { ...now }, to = { ...now }, began = 0, lasts = 1, until = 0, frame = 0;

  const box = (node: Range | Element): DOMRect => { const its = node.getBoundingClientRect(), page_ = page!.getBoundingClientRect(); return new DOMRect(its.left - page_.left, its.top - page_.top, its.width, its.height); };
  const row = (id: string) => page?.querySelector<HTMLElement>(`.mt-face [data-mt-pair][data-mt-matter="${CSS.escape(id)}"]`) ?? null;
  const both = ({ a, b }: Pick<Linked, "a" | "b">) => row(a) && row(b);
  const words = (): HTMLElement | null => [...page?.querySelectorAll<HTMLElement>(".mt-face .mt-link") ?? []].find(one => one.checkVisibility()) ?? null;
  /** Where that relation is pressed on the page: in a row of its own, or else in what is in one of its matters. */
  const pressed = (id: string): HTMLElement | undefined => { const all = [...page?.querySelectorAll<HTMLElement>(`.mt-face :is([data-mt-link="${CSS.escape(id)}"],[data-mt-link-undo="${CSS.escape(id)}"])`) ?? []].filter(one => one.checkVisibility()); return all.find(one => one.closest(".mt-link")) ?? all[0]; };
  const names = () => [...scene.querySelectorAll<HTMLElement>(".mt-scene-name")];
  const nameOf = (id: string) => names().find(one => one.dataset.mtSceneOf === id), wordOf = (id: string) => nameOf(id)?.querySelector<HTMLElement>(".mt-scene-word");
  const thing = () => scene.querySelector<HTMLElement>(".mt-scene-thing span,.mt-scene-title") ?? scene.querySelector<HTMLElement>(".mt-scene-side>p");
  /** The words it has across from it, in what an assistant read. */
  const readOf = (id: string) => scene.querySelector<HTMLElement>(`.mt-scene-reads>[data-of="${CSS.escape(id)}"]>strong`);
  const matterRow = (id: string) => page?.querySelector<HTMLElement>(`.mt-face [data-mt-matter="${CSS.escape(id)}"]`) ?? null;
  /** Where the name in a row ends. */
  const tailOf = (its: Element): Point => { const name = its.querySelector(".mt-title [data-mt-refs]>span,.mt-title,[data-mt-text],.mt-item-name>span") ?? its, at = endOf(name, box); return { x: at.x + 14, y: at.y }; };
  const sideOf = (id: string): Side => shown && id > otherOf(shown, id) ? 1 : 0;

  /** Where a row's threads begin: after its last word, or under it where its words, or what the person is asked there, take the room. */
  function start(id: string, end: Point): Point {
    const its = row(id)!, own = its.contains(words()), title = its.querySelector(".mt-title [data-mt-refs]>span") ?? its.querySelector(".mt-title"), line = its.querySelector(".mt-ref-line"), said = title ? [title] : [...its.querySelectorAll(".mt-row>*,.mt-item-name>*")].filter(one => !one.matches("em,.mt-row>small,[data-tight]") && one.textContent!.trim());
    const ends = said.map(one => endOf(one, box)), tail = { x: Math.max(...ends.map(one => one.x), ...(line ? [box(line).right] : [])) + 14, y: ends[0]?.y ?? end.y };
    if (own) return { x: Math.min(tail.x, end.x - 18), y: tail.y };
    const below = title ? [...its.querySelectorAll(".mt-body,.mt-source,.mt-acts,.mt-after,.mt-ways,.mt-inline,.mt-day,.mt-inside")] : [], lane = end.x - 110;
    const full = below.some(part => [...part.querySelectorAll("p,li,span,b,button,input,textarea,label,small,dd,dt")].some(one => one.checkVisibility() && endOf(one, box).x > lane));
    if (tail.x <= end.x - 56 && !full) return tail;
    return { x: end.x - 84, y: (full ? Math.max(...below.map(part => box(part).bottom)) : box(title ?? its.querySelector(".mt-row,.mt-item-head") ?? its).bottom) + 4 };
  }
  function paint(): void {
    const { svg } = threads, narrow = (page?.clientWidth ?? 0) < NARROW, said = words(), ready = page && shown && both(shown) && (phase !== "rest" || said && !narrow && !said.querySelector("[data-mt-link-undo]"));
    const first = phase === "rest" && !narrow && (reading !== undefined || now[ON] > .01) ? page?.querySelector(".mt-face [data-mt-matter]") : null;
    svg.style.display = ready || first ? "" : "none";
    for (const side of SIDES) if (first ? side !== ON : side === ON && phase === "rest") svg.querySelector(`[data-side="${side}"]`)!.setAttribute("opacity", "0");
    if (first) {
      svg.style.clipPath = `inset(${box(page!.querySelector(".mt-scroll")!).top}px 0 0 0)`;
      const face = box(page!.querySelector(".mt-face")!), from = tailOf(first);
      threads.down(from, Math.max(from.x + 90, face.right - parseFloat(getComputedStyle(page!.querySelector(".mt-face")!).paddingRight) - 210), { x: now.x, y: from.y + now.y }, now[ON]);
      return;
    }
    if (!ready) return;
    if (phase === "rest") {
      const its = box(said!), end = { x: its.left - 12, y: its.top + its.height / 2 };
      svg.style.clipPath = `inset(${box(page!.querySelector(".mt-scroll")!).top}px 0 0 0)`;
      for (const id of [shown!.a, shown!.b]) threads.draw(sideOf(id), start(id, end), end, now[sideOf(id)], now.open, false);
      return;
    }
    svg.style.clipPath = "";
    const endAt = (node: HTMLElement): Point => { const about = box(node); return { x: about.left - (narrow ? 8 : 14), y: narrow && node !== thing() ? about.top + 15 : about.top + (node.classList.contains("mt-scene-title") || node !== thing() ? Math.min(about.height, 31) : about.height) / 2 }; };
    const pair = names().map(one => { const id = one.dataset.mtSceneOf!; return { id, word: wordOf(id)!, end: endAt(readOf(id) ?? thing()!), own: readOf(id) !== null }; });
    const from = ({ word, end }: typeof pair[number]): Point => {
      const its = box(word), tail = endOf(word.querySelector(".mt-scene-letters:last-child>i:last-child") ?? word, box);
      if (narrow) return { x: its.left - 8, y: its.top + its.height / 2 };
      // On their way up they pass a line that stands over the last one: then they leave from beside it.
      const past = end.y < tail.y && its.height > NAME_SIZE * 2 ? its.right : tail.x;
      return { x: past + 12, y: past > tail.x ? its.top + its.height / 2 : tail.y };
    };
    // Two that say different things bend towards each other on their way and part again.
    const apart = pair[0]?.own && pair[1] && seen()!.relation.kind !== "order" ? (from(pair[1]).y - from(pair[0]).y) * .33 : 0;
    pair.forEach((one, at) => threads.draw(sideOf(one.id), from(one), one.end, now[sideOf(one.id)], now.open, narrow, at ? -apart : apart));
    const [leads, follows] = [pair.find(({ id }) => id === shown!.a), pair.find(({ id }) => id === shown!.b)];
    if (leads?.own && follows) threads.draw(ON, from(leads), follows.end, narrow ? 0 : now[ON], now.open, narrow);
    else svg.querySelector(`[data-side="${ON}"]`)!.setAttribute("opacity", "0");
  }
  /** Follows whatever moves under it until it stands. */
  function step(time: number): void {
    // A frame may carry a time from before it was asked for.
    const part = Math.min(1, Math.max(0, time - began) / lasts), eased = 1 - (1 - part) ** 4;
    for (const key of [...SIDES, "open", "x", "y"] as const) now[key] = from[key] + (to[key] - from[key]) * eased;
    paint();
    frame = page && (part < 1 || time < until || page.getAnimations({ subtree: true }).some(one => one.playState === "running" && one.effect?.getTiming().iterations !== Infinity)) ? requestAnimationFrame(step) : 0;
  }
  function draw(target: Partial<typeof to> = {}, ms = TRAVEL_MS): void {
    from = { ...now }; to = { ...to, ...weights(), ...target }; began = performance.now(); lasts = still() ? 1 : ms; until = began + lasts + 80;
    frame ||= requestAnimationFrame(step);
  }
  function weights(): Partial<typeof to> {
    const linked = seen();
    if (phase === "rest" && reading !== undefined) return { 0: 0, 1: 0, 2: .6 };
    if (!linked) return { 0: 0, 1: 0, 2: 0 };
    // It says that one goes first, and nobody has settled it: what the first one says goes on into the other.
    if (phase === "open" && linked.relation.read && linked.relation.kind === "order" && !linked.passed) return { [sideOf(linked.a)]: .3, [sideOf(linked.b)]: on === linked.b ? .6 : .22, 2: .95 };
    const order = linked.relation.kind === "order" && !linked.passed, aimed = page?.hasAttribute("data-aim") ? 1.6 : 1;
    const weight = (id: string) => phase === "open" ? order ? id === linked.a ? 1 : .16 : id === on ? 1 : .3 : (order ? id === linked.a ? .8 : .4 : .6) * aimed;
    return { ...Object.fromEntries([linked.a, linked.b].map(id => [sideOf(id), linked.passed && phase === "open" ? .8 : weight(id)])), 2: 0 };
  }
  const seen = (): Linked | undefined => shown && settling !== undefined ? asOrdered(shown, settling) : shown;

  /** What stands at the front, changed only where it is another. The keyboard stays where it was. */
  function fill(): void {
    const linked = seen()!, view = ports.view(linked, on), held = document.activeElement, focus = held instanceof HTMLElement && scene.contains(held) ? held : undefined;
    const shape = view.reads ? "reads" : view.title === undefined ? "" : "title", other = scene.dataset.shape !== shape;
    scene.setAttribute("aria-label", view.label); scene.dataset.shape = shape;
    const drawn = document.createElement("div"); drawn.innerHTML = renderMatterScene(view);
    if (names().length !== view.names.length || view.names.some(({ id, name }) => nameOf(id)?.dataset.name !== name)) {
      scene.replaceChildren(...drawn.childNodes);
      for (const { id, name } of view.names) { const its = nameOf(id)!; its.dataset.name = name; its.style.setProperty("--n", String(setLetters(wordOf(id)!, name, { word: "mt-scene-letters", letter: "mt-scene-letter" }))); }
    } else {
      for (const { id, mark, on: looked } of view.names) { const its = nameOf(id)!, fresh = drawn.querySelector(`[data-mt-scene-of="${CSS.escape(id)}"]`)!; its.querySelector("small")!.textContent = mark; its.setAttribute("aria-pressed", String(looked)); its.tabIndex = looked ? 0 : -1; its.setAttribute("aria-label", fresh.getAttribute("aria-label")!); }
      if (names()[0]?.dataset.mtSceneOf !== view.names[0]?.id) scene.prepend(...view.names.map(({ id }) => nameOf(id)!));
      const side = scene.querySelector(".mt-scene-side")!, fresh = drawn.querySelector(".mt-scene-side")!;
      if (other) { side.replaceChildren(...fresh.cloneNode(true).childNodes); saysDrawn = renderSceneSays(view.says); settles(); }
      const choices = () => [...side.querySelectorAll<HTMLElement>(".mt-scene-acts [data-mt-scene]")].map(one => one.dataset.mtScene).join(), stood = choices();
      for (const part of ["p", ".mt-scene-acts", ...view.reads ? [".mt-scene-reads"] : [], ...view.title === undefined ? [] : [".mt-scene-title"]]) { const its = side.querySelector(`:scope>${part}`)!, other = fresh.querySelector(`:scope>${part}`)!; if (its.innerHTML !== other.innerHTML) its.innerHTML = other.innerHTML; }
      const says = renderSceneSays(view.says); if (says !== saysDrawn) side.querySelector(".mt-scene-says")!.innerHTML = says;
      if (choices() !== stood) settles();
    }
    saysDrawn = renderSceneSays(view.says);
    for (const one of scene.querySelectorAll<HTMLElement>(".mt-scene-reads>div")) one.toggleAttribute("data-on", one.dataset.of === on);
    for (const one of scene.querySelectorAll<HTMLElement>(".mt-scene-says>div")) { const its = !one.dataset.of || one.dataset.of === on; one.toggleAttribute("data-on", its); one.setAttribute("aria-hidden", String(!its)); }
    // What was pressed may be gone: then the keyboard is at the name, never at another choice.
    if (focus && document.activeElement !== focus) (focus.isConnected ? focus : focus.dataset.mtScene && scene.querySelector<HTMLElement>(`.mt-scene-acts [data-mt-scene="${CSS.escape(focus.dataset.mtScene)}"]`) || nameOf(on))?.focus({ preventScroll: true });
  }
  /** Other choices stand where the last press was: a second one on its way was not meant for them. */
  function settles(): void {
    calm = performance.now() + CALM_MS; scene.toggleAttribute("data-calm", true);
    clearTimeout(calmed); calmed = window.setTimeout(() => scene.removeAttribute("data-calm"), CALM_MS);
  }
  function layout(): void {
    const wide = page!.clientWidth, narrow = wide < NARROW, face = box(page!.querySelector(".mt-face")!), head = box(page!.querySelector(".mt-head")!), inset = getComputedStyle(page!.querySelector(".mt-face")!);
    const x = face.left + parseFloat(inset.paddingLeft) + (narrow ? 34 : 38), end = face.right - parseFloat(inset.paddingRight), room = end - x;
    scene.toggleAttribute("data-wide", !narrow);
    const { style } = page!;
    style.setProperty("--mt-scene-x", `${x}px`); style.setProperty("--mt-scene-end", `${wide - end}px`);
    style.setProperty("--mt-scene-names", `${narrow ? room : Math.round(room * .42)}px`); style.setProperty("--mt-scene-side", `${narrow ? room : Math.round(room * .47)}px`);
    style.setProperty("--mt-scene-head", `${head.top + 30 + (head.height - 38) / 2}px`); style.setProperty("--mt-scene-top", `${head.bottom}px`);
    // A name that takes two lines opens up from the start of each.
    for (const one of names()) { let line = -1, first = 0; [...one.querySelectorAll<HTMLElement>(".mt-scene-letter")].forEach((letter, index) => { if (letter.offsetTop + (letter.offsetParent as HTMLElement).offsetTop > line + 4) { line = letter.offsetTop + (letter.offsetParent as HTMLElement).offsetTop; first = index; } letter.style.setProperty("--i", String(index - first)); }); }
    at = { x, top: 0, bottom: 0, alone: true };
    page!.toggleAttribute("data-linked-alone", true);
    if (narrow) { for (const one of [...names(), scene.querySelector<HTMLElement>(".mt-scene-side")!]) one.style.top = ""; return; }
    if (scene.dataset.shape === "reads") { alongside(head); return; }
    const heights = names().map(one => one.offsetHeight), gap = 26, whole = heights.reduce((sum, one) => sum + one, gap), middle = Math.max(head.bottom + 34 + whole / 2, head.bottom + (page!.clientHeight - BAR - head.bottom) * .45);
    let top = middle - whole / 2;
    names().forEach((one, index) => { one.style.top = `${top}px`; top += heights[index]! + gap; });
    const side = scene.querySelector<HTMLElement>(".mt-scene-side")!, about = thing()!, its = Math.max(head.bottom + 12, middle - (box(about).top - box(side).top) - about.offsetHeight / 2);
    side.style.top = `${its}px`;
    const foot = Math.max(its + side.offsetHeight, middle + whole / 2) + 24, alone = foot > page!.clientHeight;
    scene.style.setProperty("--mt-scene-foot", `${foot}px`); page!.toggleAttribute("data-linked-alone", alone);
    // What came of the two sentences stands where they stood, with nothing else beside it either.
    at = { x, top: middle - whole / 2, bottom: middle + whole / 2, alone: alone || scene.dataset.shape === "title" };
  }
  /** Each name on one line with the words across from it. They take the page: nothing else of it shows. */
  function alongside(head: DOMRect): void {
    const side = scene.querySelector<HTMLElement>(".mt-scene-side")!, [first, last] = names() as [HTMLElement, HTMLElement], [upper] = side.querySelectorAll<HTMLElement>(".mt-scene-reads>div");
    // The second pair begins below whatever the first one takes, on either side.
    upper!.style.minHeight = `${Math.max(0, first.offsetHeight - 12)}px`;
    const tall = side.offsetHeight, its = Math.max(head.bottom + 16, head.bottom + (page!.clientHeight - BAR - head.bottom - tall) * .42);
    side.style.top = `${its}px`;
    for (const one of [first, last]) one.style.top = `${box(readOf(one.dataset.mtSceneOf!)!).top - 3.5}px`;
    const foot = Math.max(its + tall, last.offsetTop + last.offsetHeight) + 24;
    scene.style.setProperty("--mt-scene-foot", `${foot}px`); page!.toggleAttribute("data-linked-alone", foot > page!.clientHeight);
    at = { x: at.x, top: first.offsetTop, bottom: last.offsetTop + last.offsetHeight, alone: true };
  }
  /** Changes without being seen to move. */
  function atOnce<T>(change: () => T): T { page!.toggleAttribute("data-at-once", true); const value = change(); void page!.offsetWidth; page!.toggleAttribute("data-at-once", false); return value; }
  const front = (open: boolean) => { page!.toggleAttribute("data-linked-open", open); page!.querySelector<HTMLElement>(".mt-canvas")!.inert = open; };

  /** Where the two names, and what they are about, are written on the page. */
  function sources(): Map<string, Source> {
    const found = new Map<string, Source>(), linked = seen()!, view = ports.view(linked, on);
    const put = (key: string, root: Element | null, name: string | undefined) => { const range = root && name ? written(root, name) : undefined; if (!range) return; const its = box(range), style = getComputedStyle(range.startContainer.parentElement!); found.set(key, { x: its.left, y: its.top, h: its.height, size: parseFloat(style.fontSize), color: style.color }); };
    for (const { id, name } of view.names) put(id, row(id), name);
    put("", words(), view.thing);
    return found;
  }
  /** One name goes from where it is written to where it stands; what is written nowhere comes up in its place. */
  function travel(places: Map<string, Source>, back = false): void {
    if (still()) return;
    for (const [key, node, size] of [...names().map(one => [one.dataset.mtSceneOf!, one.querySelector<HTMLElement>(".mt-scene-word")!, NAME_SIZE] as const), ["", scene.querySelector<HTMLElement>(".mt-scene-thing"), THING_SIZE] as const]) {
      if (!node) continue;
      const its = box(node), place = places.get(key), scale = (place?.size ?? size) / size, half = (key ? NAME_SIZE * 1.35 : THING_SIZE * 1.4) / 2;
      const there: Keyframe = place ? { transform: `translate(${place.x - its.left}px,${place.y + place.h / 2 - its.top - half * scale}px) scale(${scale})`, color: place.color } : { opacity: 0 };
      node.animate(back ? [{}, there] : [there, {}], { duration: TRAVEL_MS, easing: EASE, fill: back ? "forwards" : "backwards" });
    }
  }

  function open(): void {
    const linked = ports.linked();
    if (!page || phase === "open" || !linked) return;
    // With one of them not on the page there is nothing to come from: that is said, and the page draws what it can.
    if (!both(linked)) { ports.over(); ports.gone(linked); return; }
    if (phase === "leaving") gone();
    shown = linked; settling = undefined; on = linked.relation.kind === "affected" && !linked.relation.read ? linked.b : linked.a;
    const places = sources();
    phase = "open"; page.removeAttribute("data-aim"); scene.hidden = false; scene.replaceChildren(); fill(); layout(); front(true); recede(page, at, box);
    scene.toggleAttribute("data-enter", true); setTimeout(() => scene.removeAttribute("data-enter"), TRAVEL_MS + 200);
    travel(places); draw({ open: 1 }); settles();
    nameOf(on)?.focus({ preventScroll: true });
  }
  function gone(): void {
    for (const timer of [leaving, stays, rest, calmed]) clearTimeout(timer);
    visit += 1; busy = false; phase = "rest"; shown = settling = undefined; scene.hidden = true; for (const its of ["data-leave", "data-calm", "aria-busy"]) scene.removeAttribute(its); scene.replaceChildren(); now.open = 0; to.open = 0;
    if (page) { page.removeAttribute("data-linked-alone"); atOnce(() => { front(false); restore(page!); }); }
  }
  /** The page has its rows to itself again, and draws whatever it draws at rest. */
  function leave(): void { const was = shown; gone(); ports.gone(was); if (page && phase === "rest") { shown = ports.linked(); refit(); } }
  /** Everything walks back to where the page has it now. */
  function close(focus = true): void {
    clearTimeout(stays); clearTimeout(rest);
    if (phase !== "open" || !page || !shown) return;
    const was = shown.relation.relation_id, pair = [row(shown.a), row(shown.b)].filter(one => one !== null), held = page;
    const back = () => { if (focus && page === held && (document.activeElement === document.body || scene.contains(document.activeElement))) (pressed(was) ?? words()?.querySelector("button") ?? words() ?? held.querySelector<HTMLElement>('[data-mt-face][aria-pressed="true"]'))?.focus({ preventScroll: true }); };
    if (pair.length < 2) { leave(); back(); return; }
    const places = atOnce(() => { front(false); restore(held); const found = sources(); front(true); recede(held, at, box); return found; });
    phase = "leaving"; scene.toggleAttribute("data-leave", true); front(false); restore(held); for (const one of pair) one.style.opacity = "0";
    travel(places, true); draw({ open: 0 });
    leaving = window.setTimeout(() => { leave(); back(); }, still() ? 0 : TRAVEL_MS - 180);
  }
  function look(id: string): void {
    if (phase !== "open" || on === id || seen()?.relation.state === "linked") return;
    on = id; fill(); draw({}, LOOK_MS);
    if (!still()) wordOf(id)?.animate([{ filter: "blur(2.5px)" }, { filter: "blur(0)" }], { duration: LOOK_MS, easing: EASE });
  }
  /** Draws them as they stand after an answer, each going to its place from where it was. */
  function rearrange(change: () => void): void {
    const was = new Map(names().map(one => [one.dataset.mtSceneOf!, box(one).top]));
    change(); fill(); atOnce(() => { restore(page!); layout(); recede(page!, at, box); });
    if (!still()) for (const one of names()) { const apart = (was.get(one.dataset.mtSceneOf!) ?? box(one).top) - box(one).top; if (Math.abs(apart) > 1) one.animate([{ transform: `translateY(${apart}px)` }, {}], { duration: TRAVEL_MS, easing: EASE }); }
    draw();
  }
  async function answer(run: () => Promise<boolean>, then: (taken: boolean) => void): Promise<void> {
    if (busy) return;
    // Closed and opened again meanwhile, it is another look: what comes of this one is on the page by then.
    const mine = visit; let taken = false;
    busy = true; scene.setAttribute("aria-busy", "true");
    try { taken = await run(); } finally { if (mine === visit) { busy = false; scene.removeAttribute("aria-busy"); } }
    if (mine === visit && phase === "open") then(taken);
  }
  /** The one that goes first moves up at once; when it is taken they stay a moment, to be read, and walk back. */
  function order(first: string, walksBack: boolean): void {
    const linked = shown;
    if (!linked || busy) return;
    const stands = performance.now() + STAYS_MS;
    rearrange(() => { settling = first; on = first; });
    void answer(() => ports.order(linked, first), taken => {
      const next = ports.linked();
      if (!taken || !next) { rearrange(() => { settling = undefined; shown = next ?? shown; }); if (!next) close(); return; }
      settling = undefined; shown = next; fill();
      if (walksBack) stays = window.setTimeout(close, Math.max(0, stands - performance.now()));
    });
  }
  function act(what: string): void {
    const linked = shown;
    clearTimeout(stays);
    if (!linked || what !== "close" && (busy || performance.now() < calm)) return;
    if (what === "close") close();
    else if (what === "choose") order(on, true);
    else if (what === "swap") order(otherOf(seen()!, seen()!.a), false);
    else if (what === "thing") ports.thing(linked, on);
    else if (what === "pass" || what === "join") void answer(() => what === "join" ? ports.join(linked, on) : ports.pass(linked), taken => {
      const next = ports.linked();
      if (!taken) return;
      // What came of it is said before it goes: how long what was read is settled for, or where the thing is now.
      if (next?.passed && (next.relation.read || next.relation.habit)) { rearrange(() => { shown = next; }); stays = window.setTimeout(close, STAYS_MS + 700); } else close();
    });
    else if (what === "unset") void answer(() => ports.unset(linked), taken => {
      if (!taken) return;
      const next = ports.linked();
      // What it was asked for may be over by now: then there is nothing left to settle.
      if (next?.relation.relation_id === linked.relation.relation_id) rearrange(() => { shown = next; on = next.a; }); else close();
    });
  }
  scene.addEventListener("click", event => {
    const target = event.target as Element, name = target.closest<HTMLElement>("[data-mt-scene-of]"), what = target.closest<HTMLElement>("[data-mt-scene]")?.dataset.mtScene;
    if (name) { clearTimeout(stays); look(name.dataset.mtSceneOf!); } else if (what) act(what); else if (target === scene) close();
  });
  scene.addEventListener("pointerover", event => {
    const name = (event.target as Element).closest<HTMLElement>("[data-mt-scene-of]"); clearTimeout(rest);
    if (name && event.pointerType === "mouse") rest = window.setTimeout(() => look(name.dataset.mtSceneOf!), REST_MS);
  });
  scene.addEventListener("focusin", event => { const name = (event.target as Element).closest<HTMLElement>("[data-mt-scene-of]"); if (name) look(name.dataset.mtSceneOf!); });
  scene.addEventListener("keydown", event => {
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    clearTimeout(stays);
    const name = (event.target as Element).closest<HTMLElement>("[data-mt-scene-of]");
    if (event.key === "Enter" && (event.repeat || performance.now() < calm)) { /* still the press before, held down or made twice: it chooses nothing here */ }
    else if (event.key === "Escape") close();
    else if (name && (event.key === "ArrowDown" || event.key === "ArrowUp")) names().find(one => one !== name)?.focus({ preventScroll: true });
    // It goes on to the button, which says what it will do.
    else if (name && event.key === "Enter") scene.querySelector<HTMLElement>(".mt-scene-acts button")?.focus({ preventScroll: true });
    else return;
    event.preventDefault(); event.stopPropagation();
  });
  const sized = new ResizeObserver(() => refit());
  /** It has another size, or was drawn anew: everything stands where it belongs at once. */
  function refit(): void {
    if (!page) return;
    if (phase === "open") { atOnce(() => { front(true); restore(page!); layout(); recede(page!, at, box); }); paint(); }
    else if (phase === "leaving") for (const its of page.querySelectorAll<HTMLElement>(".mt-face [data-mt-pair]")) its.style.opacity = "0";
    else {
      // The threads run past the rows from the first of the two to the later one: those keep that room free.
      const face = page.querySelector<HTMLElement>(".mt-face"), said = words(), rows = [...page.querySelectorAll<HTMLElement>(ROWS)], ends = rows.flatMap((one, index) => one.dataset.mtPair ? [index] : []);
      rows.forEach((one, index) => one.toggleAttribute("data-lane", ends.length > 1 && index >= ends[0]! && index < ends[1]!));
      if (face && said) face.style.setProperty("--mt-lane", `${said.offsetWidth + 56}px`);
      // What is left of a note there may be too little to read.
      const notes = [...page.querySelectorAll<HTMLElement>(".mt-face [data-mt-pair] .mt-item-name>small")], tight = notes.map(one => one.clientWidth < 48); notes.forEach((one, index) => one.toggleAttribute("data-tight", tight[index]));
      draw({}, 240);
    }
  }
  /** The matter an assistant is reading now: its row is told apart, and the threads go down to it. */
  function follow(): void {
    if (!page) return;
    page.toggleAttribute("data-mt-reading", reading !== undefined);
    for (const one of page.querySelectorAll<HTMLElement>(".mt-face [data-mt-matter]")) one.toggleAttribute("data-mt-read", one.dataset.mtMatter === reading);
    const its = reading === undefined ? null : matterRow(reading), first = page.querySelector(".mt-face [data-mt-matter]");
    // One that is on no row of the page leaves the threads where they are.
    if (reading !== undefined && !its) return;
    if (!its || !first) { draw({}, LOOK_MS); return; }
    const goal = tailOf(its), begin = tailOf(first), target = { x: goal.x, y: goal.y - begin.y };
    if (now[ON] < .01) { now.x = begin.x; now.y = 0; }
    draw(target, TRAVEL_MS);
  }
  const scrolled = () => paint();
  /** Only while the pointer rests on the words: the keyboard has its ring, and a finger rests on nothing. */
  const aimed = (event: PointerEvent) => {
    const link = phase === "rest" && event.type !== "pointerleave" && event.pointerType === "mouse" && (event.target as Element).closest?.(".mt-link[data-mt-link]");
    if (!!link !== page!.hasAttribute("data-aim")) { page!.toggleAttribute("data-aim", !!link); draw({}, LOOK_MS); }
  };
  const listen = (root: HTMLElement, how: "addEventListener" | "removeEventListener") => { root[how]("scroll", scrolled, true); for (const type of ["pointerover", "pointerleave"] as const) root[how](type, aimed as EventListener); };

  return {
    open, close, isOpen: () => phase !== "rest",
    /** The page was drawn: `root` is where. What is at the front stays there for as long as it stands. */
    painted(root: HTMLElement): void {
      if (root !== page) {
        if (page) { gone(); sized.disconnect(); listen(page, "removeEventListener"); }
        page = root; sized.observe(root); listen(root, "addEventListener");
      }
      if (layer.parentNode !== root) root.append(layer);
      if (phase === "open" && !busy) {
        const next = ports.linked();
        if (!next || next.relation.relation_id !== shown?.relation.relation_id || !both(next)) { if (ports.asked()) leave(); else { ports.over(); close(); } return; }
        else if (JSON.stringify(next) !== JSON.stringify(shown)) { shown = next; if (![next.a, next.b].includes(on)) on = next.a; fill(); }
      } else if (phase === "rest") shown = ports.linked();
      refit();
      if (reading !== undefined) follow();
    },
    reads(id: string | undefined): void { if (id === reading) return; reading = id; follow(); },
    left(): void { if (page) { gone(); sized.disconnect(); listen(page, "removeEventListener"); page = null; } },
  };
}
export type LinkScene = ReturnType<typeof createLinkScene>;
