/// <reference lib="dom" />

// Drawing by hand: a stroke is its points, x and y in turn, in the units of the sheet's view box, so a drawing takes any size.

/** Points nearer than this say nothing a line does not. */
const STEP = 1.6;
const at = (value: number) => Math.round(value * 10) / 10;

/** A line through the points, rounded where it turns. One point is a dot. */
export function inkPath(points: readonly number[]): string {
  const [x = 0, y = 0] = points;
  if (points.length < 4) return `M${at(x)} ${at(y)}l.01 0`;
  let path = `M${at(x)} ${at(y)}`;
  for (let i = 2; i < points.length - 2; i += 2) path += `Q${at(points[i]!)} ${at(points[i + 1]!)} ${at((points[i]! + points[i + 2]!) / 2)} ${at((points[i + 1]! + points[i + 3]!) / 2)}`;
  return `${path}L${at(points.at(-2)!)} ${at(points.at(-1)!)}`;
}

/** Where on the sheet the pointer is, kept inside it. */
export function inkPoint(sheet: SVGSVGElement, { clientX, clientY }: PointerEvent): [x: number, y: number] {
  const box = sheet.getBoundingClientRect(), { width, height } = sheet.viewBox.baseVal, within = (value: number, most: number) => at(Math.min(Math.max(value, 0), most));
  return [within((clientX - box.left) / box.width * width, width), within((clientY - box.top) / box.height * height, height)];
}

/** Follows the pen from the press that began a stroke, drawing it as `line`; `ended` gets its points once the pen is lifted, null when the browser took it away. */
export function followPen(sheet: SVGSVGElement, pressed: PointerEvent, line: SVGPathElement, signal: AbortSignal, ended: (points: number[] | null) => void): void {
  const points: number[] = inkPoint(sheet, pressed), over = new AbortController(), until = { signal: AbortSignal.any([signal, over.signal]) };
  const end = (drawn: number[] | null) => { over.abort(); ended(drawn); }, lift = () => end(points);
  line.setAttribute("d", inkPath(points));
  sheet.append(line);
  sheet.setPointerCapture(pressed.pointerId);
  sheet.addEventListener("pointermove", move => {
    if (move.pointerId !== pressed.pointerId) return;
    const between = move.getCoalescedEvents?.() ?? [];
    for (const step of between.length ? between : [move]) {
      const [x, y] = inkPoint(sheet, step);
      if (Math.hypot(x - points.at(-2)!, y - points.at(-1)!) >= STEP) points.push(x, y);
    }
    line.setAttribute("d", inkPath(points));
  }, until);
  sheet.addEventListener("pointerup", lift, until);
  // The pen was taken from the sheet before it was lifted: what is drawn so far stands.
  sheet.addEventListener("lostpointercapture", lift, until);
  sheet.addEventListener("pointercancel", () => end(null), until);
}

/** A sheet to draw on with one pen. `changed` is told of each stroke once it ends or is taken back. */
export function inkSheet(sheet: SVGSVGElement, signal: AbortSignal, changed: () => void): { readonly strokes: readonly (readonly number[])[]; undo(): void } {
  const strokes: number[][] = [], lines: SVGPathElement[] = [];
  sheet.addEventListener("pointerdown", event => {
    if (event.button || !event.isPrimary) return;
    event.preventDefault();
    const line = sheet.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "path");
    followPen(sheet, event, line, signal, points => { if (!points) { line.remove(); return; } strokes.push(points); lines.push(line); changed(); });
  }, { signal });
  return { strokes, undo() { if (strokes.pop()) { lines.pop()!.remove(); changed(); } } };
}
