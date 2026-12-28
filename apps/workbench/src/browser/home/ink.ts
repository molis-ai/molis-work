import type { HomeInkStroke, HomePieceContent } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { escapeHtml as e } from "@molis-ai/molis-work-plugin-sdk/ui";

// Drawing by hand on the home: strokes kept as points and drawn as lines, so a drawing takes the skin's colors and any size.

export type InkContent = Extract<HomePieceContent, { kind: "ink" }>;
export interface InkPen { tone: HomeInkStroke["tone"]; size: number; erasing: boolean }
/** The sheet's own measure. A cell is drawn at whatever width it has; the points stay the same. */
const SHEET = { view_width: 640, view_height: 250 };
export const EMPTY_INK: InkContent = { kind: "ink", ...SHEET, strokes: [] };
/** Points nearer than this say nothing a line does not. */
const STEP = 1.6;

const at = (value: number) => Math.round(value * 10) / 10;
/** A line through the points, rounded where it turns. One point is a dot. */
export function strokePath({ points }: Pick<HomeInkStroke, "points">): string {
  const [x = 0, y = 0] = points;
  if (points.length < 4) return `M${at(x)} ${at(y)}l.01 0`;
  let path = `M${at(x)} ${at(y)}`;
  for (let i = 2; i < points.length - 2; i += 2) path += `Q${at(points[i]!)} ${at(points[i + 1]!)} ${at((points[i]! + points[i + 2]!) / 2)} ${at((points[i + 1]! + points[i + 3]!) / 2)}`;
  return `${path}L${at(points.at(-2)!)} ${at(points.at(-1)!)}`;
}

/** `live` is the block the person is drawing in; elsewhere it is a picture with a name. */
export const inkHtml = (ink: InkContent, label: string, live?: string): string =>
  `<svg class="home-ink${live ? " is-live" : ""}" viewBox="0 0 ${Number(ink.view_width)} ${Number(ink.view_height)}" role="img" aria-label="${e(label)}"${live ? ` data-home-ink="${e(live)}"` : ""}>${
    ink.strokes.map((stroke, index) => `<path d="${strokePath(stroke)}" data-tone="${e(stroke.tone)}" stroke-width="${Number(stroke.size)}" data-home-stroke="${index}"/>`).join("")}</svg>`;

/** Draws with the pen in whichever sheet is live, now and later. A stroke reaches the page once, when the pen is lifted. */
export function bindInk(groups: HTMLElement, port: { pen(): InkPen; ink(id: string): InkContent; change(id: string, strokes: HomeInkStroke[]): void }): { drawing(): boolean; stop(): void } {
  const bound = new AbortController();
  let mine: AbortController | null = null;
  groups.addEventListener("pointerdown", event => {
    const sheet = event.target instanceof Element ? event.target.closest<SVGSVGElement>("svg[data-home-ink]") : null, id = sheet?.dataset.homeInk;
    if (!sheet || !id || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    const pen = port.pen(), ink = port.ink(id);
    if (pen.erasing) {
      const hit = (event.target as Element).closest<SVGPathElement>("[data-home-stroke]");
      if (hit) port.change(id, ink.strokes.filter((_, index) => index !== Number(hit.dataset.homeStroke)));
      return;
    }
    mine?.abort();
    const held = mine = new AbortController(), until = AbortSignal.any([bound.signal, held.signal]);
    const box = sheet.getBoundingClientRect(), clamp = (value: number, most: number) => at(Math.min(Math.max(value, 0), most));
    const pointAt = (from: PointerEvent) => [clamp((from.clientX - box.left) / box.width * ink.view_width, ink.view_width), clamp((from.clientY - box.top) / box.height * ink.view_height, ink.view_height)] as const;
    const stroke: HomeInkStroke = { tone: pen.tone, size: pen.size, points: [...pointAt(event)] };
    const line = sheet.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "path");
    line.dataset.tone = stroke.tone; line.setAttribute("stroke-width", String(stroke.size)); line.setAttribute("d", strokePath(stroke));
    // Whatever draws the page again meanwhile leaves this sheet as it is (`reconcileSurfaceRows`).
    sheet.append(line); sheet.toggleAttribute("data-home-inking", true);
    sheet.setPointerCapture(event.pointerId);
    const end = () => { held.abort(); line.remove(); sheet.removeAttribute("data-home-inking"); if (mine === held) mine = null; };
    const lift = () => { end(); port.change(id, [...port.ink(id).strokes, stroke]); };
    sheet.addEventListener("pointermove", move => {
      if (move.pointerId !== event.pointerId) return;
      const between = move.getCoalescedEvents?.() ?? [];
      for (const step of between.length ? between : [move]) {
        const [x, y] = pointAt(step);
        if (Math.hypot(x - stroke.points.at(-2)!, y - stroke.points.at(-1)!) >= STEP) stroke.points.push(x, y);
      }
      line.setAttribute("d", strokePath(stroke));
    }, { signal: until });
    sheet.addEventListener("pointerup", lift, { signal: until });
    // The pen was taken from the sheet before it was lifted: what is drawn so far stands.
    sheet.addEventListener("lostpointercapture", lift, { signal: until });
    sheet.addEventListener("pointercancel", end, { signal: until });
  }, { signal: bound.signal });
  return { drawing: () => mine !== null, stop() { mine?.abort(); bound.abort(); } };
}
