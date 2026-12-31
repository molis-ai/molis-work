import { type AwaySceneView, renderAwayMark, renderAwaySays, renderAwayScene } from "../../matters-parts.js";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { setLetters } from "@molis-ai/molis-work-plugin-sdk/browser";
import { still } from "./fly.js";
import { written } from "./link-scene.js";

/**
 * Choosing whose matters are on the personal space's line (122-3 ⑤): the projects walk to the front, the page steps back, and across from the one looked
 * at stands what it has now and what joining it means. From each that is joined a bundle of hairlines runs into the one line at the left. Drawn like two
 * matters that bear on each other (`link-scene.ts`), and as those it leaves nothing outside the column the matters have.
 */
export interface AwayScenePorts {
  view(on: string): AwaySceneView;
  /** False when it was not taken, which has been said by then. */
  join(id: string, on: boolean): Promise<boolean>;
  settings(): void;
}

const NARROW = 760, TRAVEL_MS = 700, LEAVES_MS = 420, REST_MS = 90, CALM_MS = 450, THREADS = 9, BAR = 116, EASE = "cubic-bezier(.22,1,.36,1)";
const PARTS = ".mt-face :is(.mt-stop,.mt-item,.mt-group>h2,.mt-away,.mt-away-note,.mt-none),.mt-empty,.mt-away";
const SVG = "http://www.w3.org/2000/svg";
let made = 0;

export function createAwayScene(ports: AwayScenePorts) {
  const layer = document.createElement("div"), scene = document.createElement("section"), svg = document.createElementNS(SVG, "svg"), fade = `mt-away-${++made}`;
  layer.className = "mt-links"; scene.className = "mt-scene"; scene.dataset.away = ""; scene.setAttribute("aria-label", t.text("workbench.matters.away-open")); scene.hidden = true; scene.tabIndex = -1;
  svg.setAttribute("class", "mt-threads"); svg.setAttribute("aria-hidden", "true"); svg.dataset.away = "";
  svg.innerHTML = `<defs><linearGradient id="${fade}" gradientUnits="userSpaceOnUse" x1="0" x2="0"><stop stop-color="currentColor" stop-opacity=".78"/><stop offset=".62" stop-color="currentColor" stop-opacity=".6"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>`;
  layer.append(svg, scene);
  let page: HTMLElement | null = null, phase: "rest" | "open" | "leaving" = "rest", on = "", busy = false, leaving = 0, rest = 0, calm = 0, calmed = 0, calmOf = "", was: ReadonlySet<string> = new Set(), at = { rail: 0, top: 0, foot: 0 };

  const box = (node: Range | Element): DOMRect => { const its = node.getBoundingClientRect(), from = page!.getBoundingClientRect(); return new DOMRect(its.left - from.left, its.top - from.top, its.width, its.height); };
  const names = () => [...scene.querySelectorAll<HTMLElement>(".mt-scene-name")], nameOf = (id: string) => names().find(one => one.dataset.mtSceneOf === id);
  const parts = () => [...page!.querySelectorAll<HTMLElement>(PARTS)];
  const atOnce = (change: () => void) => { page!.toggleAttribute("data-at-once", true); change(); void page!.offsetWidth; page!.toggleAttribute("data-at-once", false); };
  const front = (open: boolean) => { page!.toggleAttribute("data-linked-open", open); page!.toggleAttribute("data-away-open", open); page!.querySelector<HTMLElement>(".mt-canvas")!.inert = open; for (const part of parts()) part.style.opacity = open ? "0" : ""; };
  /** A press made twice, or held down, is one press: for a moment nothing more is taken about that project, or about any where the names have just come. */
  const rests = (id = "") => {
    calm = performance.now() + CALM_MS; calmOf = id;
    scene.toggleAttribute("data-calm", true);
    clearTimeout(calmed); calmed = window.setTimeout(() => { calm = 0; scene.removeAttribute("data-calm"); }, CALM_MS);
  }, resting = () => performance.now() < calm && (!calmOf || calmOf === on);

  /** A bundle from the left of each name that is joined, down into where the line stands. */
  function paint(): void {
    svg.toggleAttribute("hidden", phase === "rest"); if (phase === "rest" || !page) return;
    const fades = svg.querySelector("linearGradient")!; fades.setAttribute("y1", String(at.top)); fades.setAttribute("y2", String(at.foot));
    const kept = new Set<Element>();
    names().forEach((name, order) => {
      const id = name.dataset.mtSceneOf!, word = box(name.querySelector(".mt-scene-word")!), x = word.left - 10, y = word.top + 19;
      let bundle = [...svg.querySelectorAll<SVGGElement>("g")].find(one => one.dataset.of === id);
      if (!bundle) {
        bundle = document.createElementNS(SVG, "g"); bundle.dataset.of = id; bundle.setAttribute("stroke", `url(#${fade})`);
        for (let index = 0; index < THREADS; index++) { const thread = document.createElementNS(SVG, "path"); thread.setAttribute("pathLength", "1"); thread.setAttribute("stroke-width", index % 4 === 1 ? "1" : ".6"); thread.setAttribute("opacity", (.45 + .5 * Math.cos(index * 1.1) ** 2).toFixed(2)); bundle.append(thread); }
        svg.append(bundle); void bundle.getBoundingClientRect();
      }
      kept.add(bundle);
      const round = (n: number) => Math.round(n * 10) / 10;
      [...bundle.children].forEach((thread, index) => {
        const off = index / (THREADS - 1) - .5, sway = Math.sin(index * 1.7 + order) * 5, low = Math.min(Math.max(at.foot - 40, y + 20), y + 74 + off * 14), foot = Math.max(at.foot, y + 60);
        thread.setAttribute("d", `M${round(x)} ${round(y + off * 2)}C${round(x - 12 - off * 4)} ${round(y + 1 + off * 5)} ${round(at.rail + off * 13 + sway * .5)} ${round(y + 10)} ${round(at.rail + off * 9)} ${round(low)}S${round(at.rail + off * 2.4 - sway * .3)} ${round((low + foot) / 2)} ${round(at.rail + off * 1.4)} ${round(foot)}`);
      });
      bundle.toggleAttribute("data-on", name.hasAttribute("data-joined"));
    });
    for (const bundle of svg.querySelectorAll("g")) if (!kept.has(bundle)) bundle.remove();
  }

  function fill(): void {
    let view = ports.view(on);
    if (!view.names.some(one => one.id === on)) { on = view.names.find(one => !one.joined)?.id ?? view.names[0]?.id ?? ""; view = ports.view(on); }
    const held = scene.contains(document.activeElement) ? document.activeElement as HTMLElement : null, wasOn = held?.closest<HTMLElement>("[data-mt-scene-of]")?.dataset.mtSceneOf, inActs = Boolean(held?.closest(".mt-scene-acts"));
    const previous = names();
    if (!scene.firstChild || previous.length !== view.names.length || view.names.some(({ id, name }, index) =>
      previous[index]?.dataset.mtSceneOf !== id || previous[index]?.dataset.name !== name)) {
      scene.innerHTML = renderAwayScene(view);
      for (const { id, name } of view.names) { const its = nameOf(id)!; its.dataset.name = name; its.style.setProperty("--n", String(setLetters(its.querySelector(".mt-scene-word")!, name, { word: "mt-scene-letters", letter: "mt-scene-letter" }))); }
    } else {
      for (const one of view.names) { const its = nameOf(one.id)!; its.setAttribute("aria-pressed", String(one.on)); its.tabIndex = one.on ? 0 : -1; its.setAttribute("aria-label", `${one.name} · ${one.mark}`); its.toggleAttribute("data-joined", one.joined);
        const mark = its.querySelector("small")!, words = renderAwayMark(one); if (mark.dataset.drawn !== words) { mark.innerHTML = words; mark.dataset.drawn = words; } }
      const says = scene.querySelector<HTMLElement>(".mt-scene-says")!, words = renderAwaySays(view.says); if (says.dataset.drawn !== words) { says.innerHTML = words; says.dataset.drawn = words; void says.offsetWidth; }
      const acts = scene.querySelector<HTMLElement>(".mt-scene-acts")!; if (acts.dataset.drawn !== view.actions) { acts.innerHTML = view.actions; acts.dataset.drawn = view.actions; }
    }
    for (const one of scene.querySelectorAll<HTMLElement>(".mt-scene-says>*")) one.toggleAttribute("data-on", one.dataset.of === on);
    if (held && !held.isConnected) (inActs ? scene.querySelector<HTMLElement>(".mt-scene-acts button") : nameOf(wasOn ?? on))?.focus({ preventScroll: true });
  }

  function layout(): void {
    const wide = page!.clientWidth, narrow = wide < NARROW, sheet = page!.querySelector<HTMLElement>(".mt-face,.mt-empty")!, its = box(sheet), inset = getComputedStyle(sheet), head = box(page!.querySelector(".mt-head")!);
    const left = its.left + parseFloat(inset.paddingLeft), x = left + (narrow ? 34 : 38), end = its.right - parseFloat(inset.paddingRight), room = end - x;
    scene.toggleAttribute("data-spread", !narrow);
    for (const [name, value] of [["--mt-scene-x", x], ["--mt-scene-end", wide - end], ["--mt-scene-names", narrow ? room : Math.round(room * .36)], ["--mt-scene-side", narrow ? room : Math.round(room * .53)], ["--mt-scene-head", head.top + 30 + (head.height - 38) / 2], ["--mt-scene-top", head.bottom]] as const) page!.style.setProperty(name, `${value}px`);
    for (const name of names()) { let line = -1, first = 0; [...name.querySelectorAll<HTMLElement>(".mt-scene-letter")].forEach((letter, index) => { const top = letter.offsetTop + (letter.offsetParent as HTMLElement).offsetTop; if (top > line + 4) { line = top; first = index; } letter.style.setProperty("--i", String(index - first)); }); }
    const list = scene.querySelector<HTMLElement>(".mt-scene-names")!, side = scene.querySelector<HTMLElement>(".mt-scene-side")!.offsetHeight, tall = narrow ? list.offsetHeight + side : Math.max(list.offsetHeight, side), room_ = page!.clientHeight - BAR - head.bottom;
    // In the upper half of what is free, and from its top once they fill it.
    scene.style.setProperty("--mt-away-top", `${Math.round(head.bottom + Math.max(20, room_ * .42 - tall / 2))}px`);
    const block = box(list); at = { rail: narrow ? left + 4 : left + 10, top: Math.max(head.bottom, block.top), foot: narrow ? block.bottom + 26 : page!.clientHeight - BAR };
  }
  function refit(): void { if (!page || phase !== "open") return; atOnce(() => { front(true); layout(); }); paint(); }

  function open(): void {
    if (!page || phase === "open" || !page.querySelector(".mt-face,.mt-empty")) return;
    clearTimeout(leaving); phase = "open"; on = ""; rests();
    was = new Set([...page.querySelectorAll<HTMLElement>(".mt-face [data-mt-key]")].map(one => one.dataset.mtKey!));
    const foot = page.querySelector(".mt-away>span");
    scene.innerHTML = ""; scene.hidden = false; scene.removeAttribute("data-leave"); fill();
    // The names the page's last line already says walk up from there.
    const from = new Map(names().flatMap(name => { const range = foot && written(foot, name.querySelector(".mt-scene-word")!.textContent!); return range ? [[name.dataset.mtSceneOf!, box(range)] as const] : []; }));
    layout(); front(true); paint();
    if (!still()) {
      scene.toggleAttribute("data-enter", true); window.setTimeout(() => scene.removeAttribute("data-enter"), 1000);
      names().forEach((name, index) => { const word = name.querySelector<HTMLElement>(".mt-scene-word")!, its = box(word), there = from.get(name.dataset.mtSceneOf!);
        word.animate([there ? { transform: `translate(${there.left - its.left}px,${there.top - its.top}px) scale(${13 / 28})` } : { opacity: 0, transform: "translateX(-14px)" }, {}], { duration: TRAVEL_MS, delay: there ? 0 : 60 + Math.min(index, 8) * 60, easing: EASE, fill: "backwards" }); });
    }
    (nameOf(on) ?? scene).focus({ preventScroll: true });
  }
  function gone(): void { clearTimeout(leaving); clearTimeout(calmed); scene.removeAttribute("data-calm"); if (phase !== "rest" && page) front(false); phase = "rest"; scene.hidden = true; scene.innerHTML = ""; svg.removeAttribute("data-leave"); for (const bundle of svg.querySelectorAll("g")) bundle.remove(); paint(); }
  function close(): void {
    if (phase !== "open" || !page) return;
    const back = scene.contains(document.activeElement); phase = "leaving";
    scene.toggleAttribute("data-leave", true); svg.toggleAttribute("data-leave", true); front(false);
    // What came with the projects just joined comes in one after another.
    if (!still()) [...page.querySelectorAll<HTMLElement>(".mt-face [data-mt-key]")].filter(one => !was.has(one.dataset.mtKey!)).slice(0, 12).forEach((one, index) =>
      one.animate([{ opacity: 0, transform: "translateX(-12px)" }, {}], { duration: TRAVEL_MS, delay: 120 + 70 * index, easing: EASE, fill: "backwards" }));
    if (back) page.querySelector<HTMLElement>("[data-mt-away]")?.focus({ preventScroll: true });
    leaving = window.setTimeout(gone, still() ? 0 : LEAVES_MS);
  }
  function choose(id: string): void { if (phase !== "open" || on === id) return; on = id; fill(); paint(); }
  async function join(to: boolean): Promise<void> {
    if (busy) return;
    busy = true; const id = on; scene.toggleAttribute("aria-busy", true);
    try { if (await ports.join(id, to) && phase === "open") { fill(); layout(); paint(); rests(id); nameOf(on)?.focus({ preventScroll: true }); } } finally { busy = false; scene.removeAttribute("aria-busy"); }
  }

  scene.addEventListener("click", event => {
    const target = event.target as Element, name = target.closest<HTMLElement>("[data-mt-scene-of]"), what = target.closest<HTMLElement>("[data-mt-scene]")?.dataset.mtScene;
    if (name) { choose(name.dataset.mtSceneOf!); if (!scene.hasAttribute("data-spread")) scene.querySelector(".mt-scene-side")?.scrollIntoView({ block: "nearest", behavior: still() ? "auto" : "smooth" }); }
    else if (what === "close") close();
    // The second press of the two that opened it lands on whatever has come under it.
    else if (resting()) return;
    else if (target === scene || target.matches(".mt-scene-names")) close();
    else if (what === "join" || what === "leave") void join(what === "join");
    else if (what === "settings") ports.settings();
  });
  scene.addEventListener("pointerover", event => {
    const name = (event.target as Element).closest<HTMLElement>("[data-mt-scene-of]"); clearTimeout(rest);
    if (name && event.pointerType === "mouse") rest = window.setTimeout(() => choose(name.dataset.mtSceneOf!), REST_MS);
  });
  scene.addEventListener("focusin", event => { const name = (event.target as Element).closest<HTMLElement>("[data-mt-scene-of]"); if (name) choose(name.dataset.mtSceneOf!); });
  scene.addEventListener("keydown", event => {
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    const name = (event.target as Element).closest<HTMLElement>("[data-mt-scene-of]"), all = names(), step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (event.key === "Enter" && (event.repeat || resting())) { /* still the press before, held down or made twice: it joins nothing here */ }
    else if (event.key === "Escape") close();
    else if (name && step) { const next = all[(all.indexOf(name) + step + all.length) % all.length]; next?.focus(); }
    // It goes on to the button, which says what it will do.
    else if (name && event.key === "Enter") scene.querySelector<HTMLElement>(".mt-scene-acts button")?.focus({ preventScroll: true });
    else return;
    event.preventDefault(); event.stopPropagation();
  });
  scene.addEventListener("scroll", paint);
  const sized = new ResizeObserver(refit);

  return {
    open, close, isOpen: () => phase === "open",
    /** The page was drawn: `root` is where. What is known of the projects may have changed as well. */
    painted(root: HTMLElement): void {
      if (root !== page) { if (page) { gone(); sized.disconnect(); } page = root; sized.observe(root); }
      if (layer.parentNode !== root) root.append(layer);
      if (phase === "open") { fill(); refit(); }
    },
    left(): void { if (page) { gone(); sized.disconnect(); page = null; } },
  };
}
export type AwayScene = ReturnType<typeof createAwayScene>;
