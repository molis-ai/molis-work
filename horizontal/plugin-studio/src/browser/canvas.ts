import { esc, press, t } from "./page.js";

type Point = readonly [number, number];
const SIZE = { width: 1200, height: 720 };

/** Smooth through the middles, so a stroke drawn by hand reads as one. */
function path(points: readonly Point[]): string {
  const [first, ...rest] = points;
  if (!first) return "";
  if (rest.length < 2) return `M${first.join(" ")}${rest.length ? `L${rest[0]!.join(" ")}` : "h1"}`;
  return `M${first.join(" ")}${rest.slice(0, -1).map((point, index) => { const next = rest[index + 1]!; return `Q${point.join(" ")} ${(point[0] + next[0]) / 2} ${(point[1] + next[1]) / 2}`; }).join("")}L${rest.at(-1)!.join(" ")}`;
}

/** The drawing as a picture on white paper, so that whoever looks at it sees the strokes in either appearance. */
async function pictureOf(strokes: readonly (readonly Point[])[]): Promise<File> {
  const canvas = document.createElement("canvas"), paper = canvas.getContext("2d")!;
  Object.assign(canvas, SIZE);
  Object.assign(paper, { fillStyle: "#ffffff", strokeStyle: "#1a1a1a", lineWidth: 5, lineCap: "round", lineJoin: "round" });
  paper.fillRect(0, 0, SIZE.width, SIZE.height);
  for (const stroke of strokes) paper.stroke(new Path2D(path(stroke)));
  const blob = await new Promise<Blob | null>(resolve => { canvas.toBlob(resolve, "image/png"); });
  if (!blob) throw new Error("The drawing could not be saved");
  return new File([blob], "drawing.png", { type: "image/png" });
}

/** A sheet to draw on: roughly is enough. `done` gets it as a picture; null when the person does without. */
export function drawingPad(root: HTMLElement, signal: AbortSignal, done: (picture: File | null) => Promise<void>): void {
  const strokes: Point[][] = [];
  root.innerHTML = `<div class="as-pad as-arrive" role="group" aria-label="${esc(t("plugin-builder.page.draw.name"))}"><svg viewBox="0 0 ${SIZE.width} ${SIZE.height}" preserveAspectRatio="none" role="img" aria-label="${esc(t("plugin-builder.page.draw.paper"))}"></svg><p class="as-pad__hint">${esc(t("plugin-builder.page.draw.hint"))}</p>`
    + `<div class="as-buttons">${press("pad-show", t("plugin-builder.page.draw.show"), { variant: "primary", disabled: true })}${press("pad-undo", t("plugin-builder.page.draw.undo"), { disabled: true })}${press("pad-leave", t("plugin-builder.page.draw.leave"))}</div></div>`;
  const paper = root.querySelector("svg")!, hint = root.querySelector<HTMLElement>(".as-pad__hint")!, button = (act: string) => root.querySelector<HTMLButtonElement>(`[data-act="${act}"]`)!;
  const settle = () => { const none = !strokes.length; hint.hidden = !none; button("pad-show").disabled = none; button("pad-undo").disabled = none; };
  paper.addEventListener("pointerdown", event => {
    if (event.button) return;
    event.preventDefault();
    const box = paper.getBoundingClientRect(), at = (one: PointerEvent): Point => [Math.round((one.clientX - box.left) / box.width * SIZE.width), Math.round((one.clientY - box.top) / box.height * SIZE.height)];
    const stroke: Point[] = [at(event)], ink = document.createElementNS("http://www.w3.org/2000/svg", "path"), over = new AbortController(), listening = { signal: AbortSignal.any([signal, over.signal]) };
    paper.append(ink);
    paper.setPointerCapture(event.pointerId);
    const draw = (one: PointerEvent) => { for (const step of one.getCoalescedEvents?.() ?? [one]) stroke.push(at(step)); ink.setAttribute("d", path(stroke)); };
    ink.setAttribute("d", path(stroke));
    paper.addEventListener("pointermove", draw, listening);
    for (const end of ["pointerup", "pointercancel"] as const) paper.addEventListener(end, () => { over.abort(); strokes.push(stroke); settle(); }, listening);
  }, { signal });
  button("pad-undo").addEventListener("click", event => { event.stopPropagation(); strokes.pop(); paper.lastElementChild?.remove(); settle(); }, { signal });
  button("pad-leave").addEventListener("click", event => { event.stopPropagation(); void done(null); }, { signal });
  button("pad-show").addEventListener("click", event => {
    event.stopPropagation();
    const show = button("pad-show");
    show.disabled = true;
    void pictureOf(strokes).then(done).finally(() => { settle(); });
  }, { signal });
}
