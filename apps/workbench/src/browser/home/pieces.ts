import type { HomeBlock, HomePieceContent } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { escapeHtml as e, renderButton, say } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Drawing } from "./asking.js";
import { inkHtml, type InkPen } from "./ink.js";

// What the person puts on the home themself: a picture and a drawing, and the tools for each beside it.

const word = (key: string): string => say.text({ owner: "workbench", key });

export interface PieceView {
  /** Where a picture of the person's is read from. */
  picture(asset: string): string;
  pen: InkPen;
  /** What the assistant is doing for a block it draws. */
  drawing(blockId: string): Drawing | undefined;
  queued?(blockId: string): boolean;
  returned?(key: string): readonly string[] | undefined;
  /** Whether this piece goes to none of the person's other devices. */
  staysHere(pieceId: string): boolean;
}

/** The caption stands under the picture and is its text for whoever cannot see it, so it is read out once. */
export function pictureHtml(block: Extract<HomeBlock, { kind: "piece" }>, picture: Extract<HomePieceContent, { kind: "picture" }>, view: PieceView): string {
  const { pixel_width: width, pixel_height: height, alt } = picture;
  return `<figure class="home-picture"${block.height ? ` data-height="${block.height}"${block.whole ? " data-whole" : ""}` : ""}><img src="${e(view.picture(picture.asset))}" alt="${e(alt)}" width="${Number(width)}" height="${Number(height)}" loading="lazy" decoding="async">${
    alt ? `<figcaption aria-hidden="true">${e(alt)}</figcaption>` : ""}</figure>`;
}
export { inkHtml };

/** What went wrong, in the Host's own words. `fault` names it to the page, which puts in the way on from there (`molisWorkRequest.show`). */
export const troubleHtml = (reason: string, fault?: string): string => `<p class="home-ask__trouble" role="alert"${fault ? ` data-home-fault="${e(fault)}"` : ""}>${e(reason)}</p>`;

const PEN_KEYS = { ink: "workbench.home.pen.ink", accent: "workbench.home.pen.accent", amber: "workbench.home.pen.amber", red: "workbench.home.pen.red" } as const satisfies Record<InkPen["tone"], string>;
const SIZE_KEYS = { 3: "workbench.home.pen.thin", 7: "workbench.home.pen.thick" } as const;
const TONES = Object.keys(PEN_KEYS) as (keyof typeof PEN_KEYS)[], SIZES = [3, 7] as const;
export const newPen = (): InkPen => ({ tone: TONES[0]!, size: SIZES[0], erasing: false });

const act = (label: string, name: string) => renderButton({ label, variant: "ghost", size: "sm", attrs: { "data-home-control": name } });
const press = (label: string, name: string, on: boolean) =>
  `<button type="button" class="mw-toggle${on ? " is-current" : ""}" data-home-control="${e(name)}" aria-pressed="${on}">${e(label)}</button>`;

export function requestHistory(requests?: readonly string[], removed = false): string {
  return requests?.length ? `<details class="home-ask__returned"><summary>${e(word(removed ? "workbench.home.ask.removed" : "workbench.home.ask.returned"))}</summary>${requests.map(text => `<p>${e(text)}</p>`).join("")}</details>` : "";
}

/** The tools of what is in the block, over its look and size. */
export function pieceTools(block: Extract<HomeBlock, { kind: "piece" }>, piece: HomePieceContent | undefined, view: PieceView): string {
  const of = encodeURIComponent(block.id);
  if (piece?.kind === "picture") {
    return `<div class="home-cell__fields"><input class="mw-input home-cell__caption" data-home-cell-caption="${e(block.id)}" value="${e(piece.alt)}" aria-label="${e(word("workbench.home.picture.caption"))}" placeholder="${e(word("workbench.home.picture.caption-hint"))}">${
      act(word("workbench.home.picture.replace"), "own:replace:" + of)}</div>`;
  }
  if (piece?.kind === "page") {
    const asked = view.drawing(block.id), queued = view.queued?.(block.id);
    const stop = asked?.saving && !queued ? "" : act(word(asked?.saving ? "workbench.home.ask.cancel-queue" : "workbench.home.ask.stop"), "ask:stop:" + of);
    return `<div class="home-draw">${asked?.state === "making"
      ? `<span role="status"><span class="mw-spinner" aria-hidden="true"></span>${e(word(asked.saving ? "workbench.home.draw.saving" : "workbench.home.draw.making"))}</span>${stop}${queued ? `<span role="status">${e(word("workbench.home.ask.queued"))}</span>` : ""}`
      : `<p class="mw-first-page__quiet">${e(word(piece.html ? "workbench.home.draw.change-below" : "workbench.home.draw.what-below"))}</p>`}${
      asked?.state === "failed" ? troubleHtml(asked.reason ?? "", asked.fault) : ""}${requestHistory(view.returned?.("draw:" + block.id))}${view.staysHere(block.piece_id) ? `<p class="mw-first-page__quiet">${e(word("workbench.home.draw.stays-here"))}</p>` : ""}</div>`;
  }
  if (piece?.kind !== "ink") return "";
  const { pen } = view;
  return `<div class="home-pens" role="toolbar" aria-label="${e(word("workbench.home.pen.title"))}">${TONES.map(tone =>
    `<button type="button" class="home-pens__tone" data-tone="${tone}" data-home-control="own:tone:${tone}" aria-pressed="${!pen.erasing && pen.tone === tone}" aria-label="${e(word(PEN_KEYS[tone]))}"></button>`).join("")}<span class="mw-toggle-group" role="group">${
    SIZES.map(size => press(word(SIZE_KEYS[size]), "own:size:" + size, !pen.erasing && pen.size === size)).join("")}${press(word("workbench.home.pen.erase"), "own:erase", pen.erasing)}</span>${
    piece.strokes.length ? act(word("workbench.home.pen.back"), "own:back:" + of) + act(word("workbench.home.pen.clear"), "own:clear:" + of) : ""}</div>`;
}
