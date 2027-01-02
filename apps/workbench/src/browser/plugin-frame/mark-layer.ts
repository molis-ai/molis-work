import type { UiEmbedMark, UiEmbedMarkWay } from "@molis-ai/molis-work-contracts/platform/ui";
import { inkPath, inkSheet } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml, icon, renderButton, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { askSketch, drawSketch, type PageSketch, type SketchPart } from "./sketch.js";

const INK = "#e5484d";
/** The smallest part the point is in: what a person means by pressing there. */
const partAt = (parts: readonly SketchPart[], x: number, y: number): number => {
  let best = -1, least = Infinity;
  parts.forEach(({ box: [left, top, width, height] }, index) => { if (x >= left && y >= top && x <= left + width && y <= top + height && width * height <= least) { best = index; least = width * height; } });
  return best;
};

/**
 * The shell's own layer over a view embedded in a page, for the person to show something on it: they press the part they mean, or draw. While it lies
 * there the view gets no press. It says who gets what is shown, and nothing leaves the view until the person has pressed or finished a drawing.
 * Null when they leave it, or when the view goes.
 */
export async function markLayer(over: HTMLElement, frame: HTMLIFrameElement, way: UiEmbedMarkWay, receiver: string, signal: AbortSignal): Promise<UiEmbedMark | null> {
  const life = new AbortController(), until = AbortSignal.any([signal, life.signal]), layer = document.createElement("div");
  const prior = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  layer.className = "mw-pointing"; layer.dataset.way = way; layer.tabIndex = 0;
  const words = uiText.text(way === "part" ? "workbench.plugin-frame.mark.part" : "workbench.plugin-frame.mark.drawing", { plugin: receiver });
  layer.setAttribute("role", "group"); layer.setAttribute("aria-label", words);
  const press = (act: string, label: string, options: { variant?: "primary"; disabled?: boolean } = {}) => renderButton({ variant: "ghost", size: "sm", ...options, label, attrs: { "data-mark": act } });
  layer.innerHTML = `<svg viewBox="0 0 ${frame.clientWidth} ${frame.clientHeight}" preserveAspectRatio="none" aria-hidden="true"></svg><span class="mw-pointing__part" hidden><b role="status"></b></span>`
    + `<div class="mw-pointing__bar">${icon(way === "part" ? "pin" : "edit")}<span>${escapeHtml(words)}</span>${way === "part" ? "" : press("undo", uiText.text("workbench.plugin-frame.mark.undo"), { disabled: true })}${press("leave", uiText.text("workbench.plugin-frame.mark.leave"))}${way === "part" ? "" : press("done", uiText.text("workbench.plugin-frame.mark.done"), { variant: "primary", disabled: true })}</div>`;
  over.append(layer);
  layer.focus({ preventScroll: true });
  try {
    return await new Promise<UiEmbedMark | null>((resolve, reject) => {
      const sheet = layer.querySelector("svg")!, button = (act: string) => layer.querySelector<HTMLButtonElement>(`[data-mark="${act}"]`)!;
      const unseen = () => { throw new Error(uiText.text("workbench.plugin-frame.mark.unseen")); };
      signal.addEventListener("abort", () => resolve(null), { once: true });
      button("leave").addEventListener("click", () => resolve(null), { signal: until });
      layer.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); resolve(null); } }, { signal: until });
      if (way === "part") void pickPart(layer, frame, until, unseen).then(resolve, reject);
      else {
        const ink = inkSheet(sheet, until, () => { for (const act of ["undo", "done"]) button(act).disabled = !ink.strokes.length; });
        button("undo").addEventListener("click", () => ink.undo(), { signal: until });
        button("done").addEventListener("click", () => {
          layer.inert = true;
          void askSketch(frame, until).then(async sketch => {
            try {
              resolve({ kind: "drawing", picture: await drawSketch(sketch ?? unseen(), getComputedStyle(over).backgroundColor, paper => {
                const { width, height } = sheet.viewBox.baseVal;
                paper.scale(sketch!.width / width, sketch!.height / height);
                Object.assign(paper, { strokeStyle: INK, lineWidth: 4, lineCap: "round", lineJoin: "round" });
                for (const stroke of ink.strokes) paper.stroke(new Path2D(inkPath(stroke)));
              }) });
            } catch { unseen(); }
          }).catch(reject);
        }, { signal: until });
      }
    });
  } finally {
    life.abort();
    const on = document.activeElement;
    const hadFocus = layer.contains(on) || (layer.inert && (!on || on === document.body));
    layer.remove();
    if (hadFocus && prior?.isConnected) prior.focus({ preventScroll: true });
  }
}

/** The part under the pointer is outlined and named; the arrow keys go from part to part, Enter takes the one that is outlined. */
function pickPart(layer: HTMLElement, frame: HTMLIFrameElement, signal: AbortSignal, unseen: () => never): Promise<UiEmbedMark | null> {
  const outline = layer.querySelector<HTMLElement>(".mw-pointing__part")!, name = outline.querySelector("b")!;
  let sketch: PageSketch = { width: 1, height: 1, shapes: [], parts: [] }, at = -1, pointer: MouseEvent | null = null;
  const look = (next: number) => {
    if (at === next) return;
    at = next;
    const part = sketch.parts[at];
    outline.hidden = !part;
    if (!part) return;
    const { clientWidth: width, clientHeight: height } = frame, [x, y, across, down] = part.box, [wide, high] = [width / sketch.width, height / sketch.height];
    outline.style.cssText = `left:${x * wide}px;top:${y * high}px;width:${across * wide}px;height:${down * high}px`;
    name.textContent = part.name;
    // Beside the part's top edge, and inside it where the view ends above.
    outline.toggleAttribute("data-top", y * high < 24);
  };
  const under = (event: MouseEvent) => { const box = frame.getBoundingClientRect(); return partAt(sketch.parts, (event.clientX - box.left) / box.width * sketch.width, (event.clientY - box.top) / box.height * sketch.height); };
  const onBar = (event: Event) => (event.target as Element).closest(".mw-pointing__bar") !== null;
  return new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => resolve(null), { once: true });
    // Asked as the layer comes up, and again when the view is laid out at another size: its parts lie elsewhere then.
    const read = () => askSketch(frame, signal).then(next => { if (signal.aborted) return; sketch = next ?? unseen(); look(-1); if (pointer) look(under(pointer)); }).catch(reject);
    const watch = new ResizeObserver(() => { void read(); });
    watch.observe(frame);
    signal.addEventListener("abort", () => watch.disconnect(), { once: true });
    const take = () => { const part = sketch.parts[at]; if (part) resolve({ kind: "part", name: part.name, path: part.path, words: part.words, element: part.element, nth: sketch.parts.slice(0, at + 1).filter(({ element }) => element === part.element).length }); };
    layer.addEventListener("pointermove", event => { pointer = onBar(event) ? null : event; look(pointer ? under(pointer) : -1); }, { signal });
    layer.addEventListener("click", event => { if (!event.isTrusted || onBar(event)) return; look(under(event)); take(); }, { signal });
    layer.addEventListener("keydown", event => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
      if (step && sketch.parts.length) { event.preventDefault(); look((Math.max(at, step < 0 ? 0 : -1) + step + sketch.parts.length) % sketch.parts.length); }
      else if (event.key === "Enter" && event.target === layer && event.isTrusted) { event.preventDefault(); take(); }
    }, { signal });
  });
}
