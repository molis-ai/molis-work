import type { AssistantFace, AssistantShape } from "@molis-ai/molis-work-contracts/services/assistant-identity";
import { ASSISTANT_OUTLINES, assistantEyes, assistantPictureHref, assistantTint } from "../../assistant-face.js";
import { EASE, still } from "./still.js";

type Point = readonly [number, number];
/** Enough points for the pot's rim to stay a rim while one shape becomes another. */
const POINTS = 120;
const sampled = new Map<AssistantShape, readonly Point[]>();
/** The outline as points an equal way apart, all from its top and clockwise. */
function pointsOf(shape: AssistantShape): readonly Point[] {
  const known = sampled.get(shape);
  if (known) return known;
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ASSISTANT_OUTLINES[shape].outline);
  const whole = path.getTotalLength(), points = Array.from({ length: POINTS }, (_, at): Point => { const { x, y } = path.getPointAtLength(at / POINTS * whole); return [x, y]; });
  sampled.set(shape, points);
  return points;
}
const between = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const at = ([x, y]: Point) => `${x.toFixed(1)} ${y.toFixed(1)}`;
const outline = (points: readonly Point[]) => points.reduce((path, point, index) => {
  const middle = between(point, points[(index + 1) % points.length]!);
  return path + (index ? `Q${at(point)} ${at(middle)}` : `M${at(middle)}`);
}, "") + `Q${at(points[0]!)} ${at(between(points[0]!, points[1]!))}Z`;

const MARKUP = `<svg viewBox="-104 -104 208 208"><g class="meet-breath"><g class="meet-body"><path></path></g><g class="meet-eyes"><g class="meet-lids"><rect class="is-left" x="-5.5" y="-20" width="11" height="40" rx="5.5"></rect><rect class="is-right" x="-5.5" y="-20" width="11" height="40" rx="5.5"></rect></g></g></g></svg>`;

/** The Assistant on the stage: the caret that stood up, its two eyes, and the shape that grew behind them. */
export function createFigure(stage: HTMLElement) {
  const figure = document.createElement("div"); figure.className = "meet-figure"; figure.setAttribute("aria-hidden", "true"); figure.innerHTML = MARKUP; figure.hidden = true;
  const path = figure.querySelector("path")!, eyes = figure.querySelector<SVGGElement>(".meet-eyes")!;
  let shown: readonly Point[] | undefined, frame = 0;
  const paint = (points: readonly Point[]) => { shown = points; path.setAttribute("d", outline(points)); };

  /** Its colour, and the ground that follows it; the picture instead of the shape when there is one. */
  function dress({ shape, color }: AssistantFace, picture: string | null) {
    stage.style.setProperty("--meet-tint", assistantTint(color));
    figure.style.setProperty("--meet-eye", assistantEyes(color));
    figure.style.setProperty("--meet-eyes-at", ASSISTANT_OUTLINES[shape].eyes + "px");
    figure.querySelector("img")?.remove();
    figure.classList.toggle("has-picture", !!picture);
    if (picture) { const image = document.createElement("img"); image.alt = ""; image.src = picture.startsWith("blob:") ? picture : assistantPictureHref(picture); figure.append(image); }
  }
  /** One shape becomes another, a little past it and back. A later one takes over from wherever this one is. */
  function turnInto(shape: AssistantShape) {
    cancelAnimationFrame(frame);
    const to = pointsOf(shape), from = shown;
    if (!from || still()) return paint(to);
    const began = performance.now(), step = (now: number) => {
      const t = Math.min(1, (now - began) / 760);
      if (t >= 1 || !figure.isConnected) return paint(to);
      const along = 1 - (1 - t) ** 4 * Math.cos(t * 5.2);
      paint(from.map((point, index): Point => { const end = to[index]!; return [point[0] + (end[0] - point[0]) * along, point[1] + (end[1] - point[1]) * along]; }));
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }
  /** It looks at a place on the page; from close by it hardly has to. */
  function lookAt(x: number, y: number) {
    const box = figure.getBoundingClientRect(), dx = x - box.left - box.width / 2, dy = y - box.top - box.height / 2, far = Math.hypot(dx, dy) || 1, by = Math.min(1, far / 260) * 13;
    eyes.style.setProperty("--look-x", dx / far * by + "px"); eyes.style.setProperty("--look-y", dy / far * by * .8 + "px");
  }
  /** It takes in what the person has just finished saying. */
  function nod() {
    if (still()) return;
    figure.querySelector(".meet-body")!.animate([{ transform: "none" }, { transform: "translateY(7px) scaleY(.97)" }, { transform: "none" }], { duration: 420, easing: EASE });
    figure.querySelector(".meet-lids")!.animate([{ transform: "scaleY(1)" }, { transform: "scaleY(.12)" }, { transform: "scaleY(1)" }], { duration: 260 });
  }
  const stand = () => { figure.hidden = false; figure.classList.add("has-eyes", "is-two", "is-whole"); stage.classList.add("is-tinted"); };

  /** The caret leaves the line it stood in: it dips, crosses in an arc and stands up on the way, splits into two eyes, and the shape grows behind them. */
  function born(caret: HTMLElement | null, face: AssistantFace, later: (run: () => void, after: number) => void) {
    dress(face, null); paint(pointsOf(face.shape)); figure.hidden = false;
    if (!caret || still()) { if (caret) caret.style.visibility = "hidden"; return stand(); }
    const from = caret.getBoundingClientRect(), ground = stage.getBoundingClientRect(), box = figure.getBoundingClientRect(), scale = box.width / 208;
    const wide = 11 * scale, high = 40 * scale, endX = box.left + box.width / 2 - ground.left, endY = box.top + box.height / 2 - ground.top + ASSISTANT_OUTLINES[face.shape].eyes * scale;
    const startX = from.left - ground.left + from.width / 2, startY = from.top - ground.top + from.height / 2, soft = (t: number) => t * t * (3 - 2 * t);
    const mark = document.createElement("div"); mark.className = "meet-spark"; stage.append(mark); caret.style.visibility = "hidden";
    const frames = Array.from({ length: 25 }, (_, index): Keyframe => {
      const t = index / 24, on = t < .16 ? 0 : (t - .16) / .84, went = soft(on), grown = soft(Math.min(1, Math.max(0, (on - .12) / .6)));
      const w = from.width + (wide - from.width) * grown, h = from.height + (high - from.height) * grown;
      const x = startX + (endX - startX) * went, y = startY + (endY - startY) * went - Math.sin(Math.PI * went) * 70 + (t < .16 ? Math.sin(t / .16 * Math.PI) * 9 : 0);
      return { left: `${x - w / 2}px`, top: `${y - h / 2}px`, width: `${w}px`, height: `${h}px`, borderRadius: `${grown * w / 2}px`, offset: t };
    });
    mark.animate(frames, { duration: 1050, fill: "forwards", easing: "linear" }).onfinish = () => {
      if (!mark.isConnected) return;
      figure.classList.add("has-eyes"); mark.remove();
      later(() => figure.classList.add("is-two"), 60);
      later(() => { figure.classList.add("is-whole"); stage.classList.add("is-tinted"); }, 520);
    };
  }
  /** Back to the caret in the line. */
  function gone() { cancelAnimationFrame(frame); stage.querySelectorAll(".meet-spark").forEach(mark => mark.remove()); figure.hidden = true; figure.classList.remove("has-eyes", "is-two", "is-whole"); stage.classList.remove("is-tinted"); }
  function settle() { stage.querySelectorAll(".meet-spark").forEach(mark => mark.remove()); stand(); }
  return { element: figure, dress, turnInto, lookAt, nod, born, gone, settle, bow() { if (!still()) { figure.classList.add("is-bowing"); setTimeout(() => figure.classList.remove("is-bowing"), 1900); } } };
}
export type Figure = ReturnType<typeof createFigure>;
