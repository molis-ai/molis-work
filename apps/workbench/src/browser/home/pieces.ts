import type { HomeBlock, HomePieceContent } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { escapeHtml as e, renderButton, say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { inkHtml, type InkPen } from "./ink.js";

// What the person puts on the home themself: a picture and a drawing, and the tools for each beside it.

const word = (key: string): string => say.text({ owner: "workbench", key });

export interface PieceView {
  /** Where a picture of the person's is read from. */
  picture(asset: string): string;
  pen: InkPen;
}

/** The caption stands under the picture and is its text for whoever cannot see it, so it is read out once. */
export function pictureHtml(picture: Extract<HomePieceContent, { kind: "picture" }>, view: PieceView): string {
  const { pixel_width: width, pixel_height: height, alt } = picture;
  return `<figure class="home-picture"><img src="${e(view.picture(picture.asset))}" alt="${e(alt)}" width="${Number(width)}" height="${Number(height)}" loading="lazy" decoding="async">${
    alt ? `<figcaption aria-hidden="true">${e(alt)}</figcaption>` : ""}</figure>`;
}
export { inkHtml };

const PENS = [["ink", "workbench.home.pen.ink"], ["accent", "workbench.home.pen.accent"], ["amber", "workbench.home.pen.amber"], ["red", "workbench.home.pen.red"]] as const;
const SIZES = [[3, "workbench.home.pen.thin"], [7, "workbench.home.pen.thick"]] as const;
const FIRST_TONE = PENS[0][0], FIRST_SIZE = SIZES[0][0];
export const newPen = (): InkPen => ({ tone: FIRST_TONE, size: FIRST_SIZE, erasing: false });

const act = (label: string, name: string) => renderButton({ label, variant: "ghost", size: "sm", attrs: { "data-home-control": name } });
const press = (label: string, name: string, on: boolean) =>
  `<button type="button" class="mw-toggle${on ? " is-current" : ""}" data-home-control="${e(name)}" aria-pressed="${on}">${e(label)}</button>`;

/** The tools of what is in the block, over its look and size. */
export function pieceTools(block: Extract<HomeBlock, { kind: "piece" }>, piece: HomePieceContent | undefined, view: PieceView): string {
  const of = encodeURIComponent(block.id);
  if (piece?.kind === "picture") {
    return `<div class="home-cell__fields"><input class="mw-input home-cell__caption" data-home-cell-caption="${e(block.id)}" value="${e(piece.alt)}" aria-label="${e(word("workbench.home.picture.caption"))}" placeholder="${e(word("workbench.home.picture.caption-hint"))}">${
      act(word("workbench.home.picture.replace"), "own:replace:" + of)}</div>`;
  }
  if (piece?.kind !== "ink") return "";
  const { pen } = view;
  return `<div class="home-pens" role="toolbar" aria-label="${e(word("workbench.home.pen.title"))}">${PENS.map(([tone, label]) =>
    `<button type="button" class="home-pens__tone" data-tone="${tone}" data-home-control="own:tone:${tone}" aria-pressed="${!pen.erasing && pen.tone === tone}" aria-label="${e(word(label))}"></button>`).join("")}<span class="mw-toggle-group" role="group">${
    SIZES.map(([size, label]) => press(word(label), "own:size:" + size, !pen.erasing && pen.size === size)).join("")}${press(word("workbench.home.pen.erase"), "own:erase", pen.erasing)}</span>${
    piece.strokes.length ? act(word("workbench.home.pen.back"), "own:back:" + of) + act(word("workbench.home.pen.clear"), "own:clear:" + of) : ""}</div>`;
}
