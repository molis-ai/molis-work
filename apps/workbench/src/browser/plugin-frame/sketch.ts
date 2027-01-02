import type { FrameScope } from "./types.js";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/**
 * What a page in a frame looks like, as the page itself says it: its boxes, words and lines, and the parts a person could mean. The shell cannot
 * look into the frame, and a picture taken in there cannot be read back in every browser, so it draws its own from this (`mark-layer.ts`).
 */
export interface PageSketch { readonly width: number; readonly height: number; readonly shapes: readonly SketchShape[]; readonly parts: readonly SketchPart[] }
type Box = readonly [x: number, y: number, width: number, height: number];
type SketchShape =
  | { readonly kind: "box"; readonly box: Box; readonly clip: Box; readonly radius: number; readonly fill: string; readonly stroke: string; readonly line: number }
  | { readonly kind: "text"; readonly box: Box; readonly clip: Box; readonly text: string; readonly font: string; readonly color: string }
  /** Runs of points, x and y in turn. */
  | { readonly kind: "line"; readonly runs: readonly (readonly number[])[]; readonly clip: Box; readonly fill: string; readonly stroke: string; readonly line: number };
export interface SketchPart { readonly box: Box; readonly name: string; readonly path: string; readonly words: string; readonly element: string }

export const SKETCH_REQUEST = "molis-work:sketch";
const MOST = { shapes: 6000, parts: 2000, name: 40, words: 400, path: 400, runs: 200, points: 480 };

// ── in the frame ──
const SMALLEST = 10;
const plain = (text: string | null | undefined): string => (text ?? "").replace(/\s+/gu, " ").trim();
const boxOf = ({ x, y, width, height }: DOMRectReadOnly): Box => [x, y, width, height];
const meet = (a: Box, b: Box): Box => { const x = Math.max(a[0], b[0]), y = Math.max(a[1], b[1]); return [x, y, Math.min(a[0] + a[2], b[0] + b[2]) - x, Math.min(a[1] + a[3], b[1] + b[3]) - y]; };
const shows = (box: Box): boolean => box[2] > 0 && box[3] > 0;
const clear = (color: string): boolean => color === "transparent" || /^rgba\(.*, 0\)$/u.test(color);

/** The lines a run of text stands on: a word belongs to the line it is drawn on. */
function textLines(node: Text): { text: string; box: DOMRect }[] {
  const range = document.createRange();
  range.selectNodeContents(node);
  const rects = range.getClientRects();
  if (rects.length < 2) return rects[0] ? [{ text: plain(node.data), box: rects[0] }] : [];
  const lines: { text: string; box: DOMRect }[] = [];
  for (const { index, segment } of new Intl.Segmenter(undefined, { granularity: "word" }).segment(node.data)) {
    range.setStart(node, index); range.setEnd(node, index + segment.length);
    const box = range.getBoundingClientRect(), last = lines.at(-1);
    if (!box.width) continue;
    if (last && Math.abs(last.box.top - box.top) < 2) { last.text += segment; last.box = new DOMRect(last.box.x, last.box.y, box.right - last.box.x, last.box.height); } else lines.push({ text: segment, box });
  }
  return lines;
}

/** An outline followed point by point; where it jumps, another run begins. */
function runsOf(shape: SVGGeometryElement): number[][] {
  const length = shape.getTotalLength(), matrix = shape.getScreenCTM();
  if (!length || !matrix) return [];
  const steps = Math.min(MOST.points, Math.max(8, Math.ceil(length * Math.hypot(matrix.a, matrix.b) / 2))), runs: number[][] = [];
  let before: DOMPoint | null = null;
  for (let step = 0; step <= steps; step++) {
    const point = shape.getPointAtLength(length * step / steps), { x, y } = point.matrixTransform(matrix);
    if (!before || Math.hypot(point.x - before.x, point.y - before.y) > length / steps * 1.5) runs.push([]);
    runs.at(-1)!.push(x, y);
    before = point;
  }
  return runs;
}

const nameOf = (element: Element, words: string): string => plain(element.getAttribute("aria-label")) || plain(element.querySelector("h1,h2,h3,h4,legend,caption")?.textContent) || words
  || plain(element.getAttribute("placeholder")) || plain(element.getAttribute("title")) || element.localName;
/** Where the element stands, by the names its own page gives, so that whoever wrote the page finds it there. */
function pathOf(element: Element): string {
  const steps: string[] = [];
  for (let node: Element | null = element; node && !node.matches("body, [data-ui-client-root]") && steps.length < 5; node = node.parentElement)
    steps.unshift(node.localName + (node.id ? `#${node.id}` : "") + [...node.classList].map(name => `.${name}`).join("") + [...node.attributes].flatMap(({ name }) => name.startsWith("data-") ? [`[${name}]`] : []).join(""));
  return cutWithEllipsis(steps.join(" > "), MOST.path);
}
/** What a field shows; a password shows nothing. */
const fieldText = (field: Element): string => field instanceof HTMLSelectElement ? field.selectedOptions[0]?.text ?? ""
  : field instanceof HTMLTextAreaElement ? field.value || field.placeholder
  : field instanceof HTMLInputElement ? /^(?:password|checkbox|radio|range|color|file|hidden)$/u.test(field.type) ? "" : field.value || field.placeholder : "";

function sketchPage(): PageSketch {
  const shapes: SketchShape[] = [], parts: { box: Box; name: string; path: string; words: string; element: string }[] = [], page: Box = [0, 0, innerWidth, innerHeight];
  /** Over everything else, and drawn after it: only what is in the last of these can be pressed. */
  const raised: Element[] = [];
  /** Draws what is there and answers the words in it. */
  const walk = (element: Element, within: Box): string => {
    if (shapes.length >= MOST.shapes || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return "";
    const style = getComputedStyle(element), box = boxOf(element.getBoundingClientRect()), seen = meet(box, within);
    if (element instanceof SVGGeometryElement) {
      const paint = (value: string) => value === "none" ? "" : value.startsWith("url(") ? style.color : value, fill = paint(style.fill), stroke = paint(style.stroke);
      if (shows(seen) || stroke && shows(meet([box[0] - 1, box[1] - 1, box[2] + 2, box[3] + 2], within))) shapes.push({ kind: "line", runs: runsOf(element), clip: within, fill, stroke, line: parseFloat(style.strokeWidth) || 1 });
      return "";
    }
    const line = parseFloat(style.borderTopWidth) || 0, media = element.matches("img,video,canvas,iframe,object");
    const fill = clear(style.backgroundColor) ? "" : style.backgroundColor, stroke = line ? style.borderTopColor : media ? style.color : "";
    const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`, written = media ? plain(element.getAttribute("alt")) : fieldText(element);
    const part = element !== document.body && !element.matches("[data-ui-client-root]") && parts.length < MOST.parts && seen[2] >= SMALLEST && seen[3] >= SMALLEST
      && (style.display !== "inline" || element.matches("a,button,input,label")) && !element.closest("svg svg, svg *") ? { box: seen, name: "", path: pathOf(element), words: "", element: element.localName } : null;
    if (shows(seen)) {
      if (fill || stroke) shapes.push({ kind: "box", box, clip: within, radius: parseFloat(style.borderTopLeftRadius) || 0, fill, stroke, line: line || 1 });
      if (part) parts.push(part);
      if (written) shapes.push({ kind: "text", box: [box[0] + parseFloat(style.paddingLeft) + line, box[1], box[2], box[3]], clip: seen, text: written, font, color: style.color });
    }
    const clips = style.overflowX !== "visible" || style.overflowY !== "visible", inside = clips ? seen : within;
    let words = written;
    if (!media && (!clips || shows(seen))) for (const child of element.childNodes) {
      if (child instanceof Text) for (const { text, box: at } of child.data.trim() ? textLines(child) : []) {
        if (shapes.length >= MOST.shapes || !shows(meet(boxOf(at), inside))) continue;
        words += ` ${text}`;
        shapes.push({ kind: "text", box: boxOf(at), clip: inside, text, font, color: element.namespaceURI?.endsWith("svg") ? style.fill : style.color });
      }
      else if (child instanceof Element) { if (child.matches(":modal, :popover-open")) raised.push(child); else words += ` ${walk(child, inside)}`; }
    }
    words = plain(words);
    if (part) Object.assign(part, { name: cutWithEllipsis(nameOf(element, words), MOST.name), words: cutWithEllipsis(words, MOST.words) });
    return words;
  };
  walk(document.body, page);
  for (let next = raised.shift(); next; next = raised.shift()) { if (next.matches(":modal")) parts.length = 0; walk(next, page); }
  return { width: innerWidth, height: innerHeight, shapes, parts };
}

/** The frame's own answer when the shell asks what it looks like. Only the window that holds the frame is answered. */
export function answerSketches(scope: FrameScope): void {
  scope.listen(window, "message", event => {
    const { data, source, ports: [port], isTrusted } = event as MessageEvent<{ type?: unknown } | null>;
    if (isTrusted && source === window.parent && data?.type === SKETCH_REQUEST && port) port.postMessage(sketchPage());
  });
}

// ── in the shell ──
const number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && Math.abs(value) < 1e6;
const isBox = (value: unknown): value is Box => Array.isArray(value) && value.length === 4 && value.every(number);
const word = (value: unknown, most: number): value is string => typeof value === "string" && value.length <= most;
const list = (value: unknown, most: number): value is Record<string, unknown>[] => Array.isArray(value) && value.length <= most && value.every(one => one !== null && typeof one === "object");
const isShape = (one: Record<string, unknown>): boolean => isBox(one.clip) && (one.kind === "text"
  ? isBox(one.box) && word(one.text, 100000) && word(one.font, 1000) && word(one.color, 200)
  : word(one.fill, 200) && word(one.stroke, 200) && number(one.line) && (one.kind === "box" ? isBox(one.box) && number(one.radius)
    : one.kind === "line" && list(one.runs, MOST.points + 1) && one.runs.every(run => Array.isArray(run) && run.length <= 2 * MOST.points + 2 && run.every(number))));
/** The page's code can answer anything: what does not read as a sketch is none. */
function readSketch(value: unknown): PageSketch | null {
  const { width, height, shapes, parts } = (value ?? {}) as Record<string, unknown>;
  return number(width) && number(height) && width > 0 && height > 0 && list(shapes, MOST.shapes + MOST.runs) && shapes.every(isShape)
    && list(parts, MOST.parts) && parts.every(one => isBox(one.box) && word(one.name, MOST.name) && word(one.path, MOST.path) && word(one.words, MOST.words)) ? value as PageSketch : null;
}

const ANSWER_MS = 4000;
/** What the page in `frame` looks like now; null when it does not say. A page that is only just coming up is asked again until it hears. */
export function askSketch(frame: HTMLIFrameElement, signal: AbortSignal): Promise<PageSketch | null> {
  const over = new AbortController();
  return new Promise<PageSketch | null>(resolve => {
    const ask = () => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = ({ data }) => resolve(readSketch(data));
      over.signal.addEventListener("abort", () => port1.close(), { once: true });
      frame.contentWindow?.postMessage({ type: SKETCH_REQUEST }, "*", [port2]);
    };
    const asking = setInterval(ask, 500), timer = setTimeout(() => resolve(null), ANSWER_MS);
    over.signal.addEventListener("abort", () => { clearInterval(asking); clearTimeout(timer); }, { once: true });
    signal.addEventListener("abort", () => resolve(null), { once: true });
    ask();
  }).finally(() => over.abort());
}

const WIDEST = 1800;
/** The page as a picture, on `ground`, with what `over` draws on it last; both in the page's own units. */
export async function drawSketch({ width, height, shapes }: PageSketch, ground: string, over: (paper: CanvasRenderingContext2D) => void): Promise<Blob> {
  const scale = Math.min(2, WIDEST / width), canvas = document.createElement("canvas"), paper = canvas.getContext("2d")!;
  canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
  paper.scale(scale, scale);
  paper.fillStyle = ground;
  paper.fillRect(0, 0, width, height);
  for (const shape of shapes) {
    paper.save();
    paper.beginPath(); paper.rect(...shape.clip as [number, number, number, number]); paper.clip();
    if (shape.kind === "text") {
      Object.assign(paper, { font: shape.font, fillStyle: shape.color, textBaseline: "middle" });
      paper.fillText(shape.text, shape.box[0], shape.box[1] + shape.box[3] / 2);
    } else {
      paper.beginPath();
      if (shape.kind === "box") paper.roundRect(...shape.box as [number, number, number, number], Math.max(0, Math.min(shape.radius, shape.box[2] / 2, shape.box[3] / 2)));
      else for (const run of shape.runs) for (let at = 0; at < run.length; at += 2) if (at) paper.lineTo(run[at]!, run[at + 1]!); else paper.moveTo(run[0]!, run[1]!);
      if (shape.fill) { paper.fillStyle = shape.fill; paper.fill("evenodd"); }
      if (shape.stroke) { paper.strokeStyle = shape.stroke; paper.lineWidth = shape.line; paper.stroke(); }
    }
    paper.restore();
  }
  over(paper);
  const blob = await new Promise<Blob | null>(resolve => { canvas.toBlob(resolve, "image/png"); });
  if (!blob) throw new Error("The picture could not be made");
  return blob;
}
