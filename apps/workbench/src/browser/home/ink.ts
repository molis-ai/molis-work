import type { HomeInkStroke, HomePieceContent } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { followPen, inkPath, inkPoint } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as e } from "@molis-ai/molis-work-plugin-sdk/ui";

// Drawing by hand on the home: strokes kept as points and drawn as lines, so a drawing takes the skin's colors and any size.

export type InkContent = Extract<HomePieceContent, { kind: "ink" }>;
export interface InkPen { tone: HomeInkStroke["tone"]; size: number; erasing: boolean }
/** The sheet's own measure. A cell is drawn at whatever width it has; the points stay the same. */
const SHEET = { view_width: 640, view_height: 250 };
export const EMPTY_INK: InkContent = { kind: "ink", ...SHEET, strokes: [] };
/** The stroke nearest to a point, among those within `reach` of it: a thin line on a small screen is narrower than a fingertip. */
export function strokeNear(strokes: readonly HomeInkStroke[], x: number, y: number, reach: number): number {
  let best = -1, least = Infinity;
  strokes.forEach(({ points, size }, index) => {
    for (let i = 0; i < points.length; i += 2) {
      const [ax, ay] = [points[i]!, points[i + 1]!], bx = points[i + 2] ?? ax, by = points[i + 3] ?? ay, across = bx - ax, down = by - ay, long = across * across + down * down;
      const along = long ? Math.min(1, Math.max(0, ((x - ax) * across + (y - ay) * down) / long)) : 0;
      const away = Math.max(0, Math.hypot(x - ax - along * across, y - ay - along * down) - size / 2);
      // The later of two lies on top.
      if (away <= reach && away <= least) { best = index; least = away; }
    }
  });
  return best;
}
/** How far from a line, in the page's own pixels, a press still rubs it out. */
const REACH_PX = 12;

/** `live` is the block the person is drawing in; elsewhere it is a picture with a name. */
export const inkHtml = (ink: InkContent, label: string, live?: string): string =>
  `<svg class="home-ink${live ? " is-live" : ""}" viewBox="0 0 ${Number(ink.view_width)} ${Number(ink.view_height)}" role="img" aria-label="${e(label)}"${live ? ` data-home-ink="${e(live)}"` : ""}>${
    ink.strokes.map((stroke, index) => `<path d="${inkPath(stroke.points)}" data-tone="${e(stroke.tone)}" stroke-width="${Number(stroke.size)}" data-home-stroke="${index}"/>`).join("")}</svg>`;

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
      const hit = strokeNear(ink.strokes, ...inkPoint(sheet, event), REACH_PX / sheet.getBoundingClientRect().width * ink.view_width);
      if (hit >= 0) port.change(id, ink.strokes.filter((_, index) => index !== hit));
      return;
    }
    mine?.abort();
    const held = mine = new AbortController(), line = sheet.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "path");
    line.dataset.tone = pen.tone; line.setAttribute("stroke-width", String(pen.size));
    // Whatever draws the page again meanwhile leaves this sheet as it is (`reconcileSurfaceRows`).
    sheet.toggleAttribute("data-home-inking", true);
    followPen(sheet, event, line, AbortSignal.any([bound.signal, held.signal]), points => {
      line.remove(); sheet.removeAttribute("data-home-inking"); if (mine === held) mine = null;
      if (points) port.change(id, [...port.ink(id).strokes, { tone: pen.tone, size: pen.size, points }]);
    });
  }, { signal: bound.signal });
  return { drawing: () => mine !== null, stop() { mine?.abort(); bound.abort(); } };
}
