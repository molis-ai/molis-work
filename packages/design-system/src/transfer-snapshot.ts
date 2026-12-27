/// <reference lib="dom" />
import { UI_TRANSFER_LIMITS, type UiTransferBox, type UiTransferLayout, type UiTransferLook, type UiTransferPoint, type UiTransferVisualSnapshot } from "@molis-ai/molis-work-contracts/platform/ui-transfer";

/**
 * What a transfer's source looks like, read from the element in this document (spatial transfer, specs/archive/spatial-transfer §4.2).
 * The source is the whole card or row: the nearest ancestor marked `data-mw-transfer-source`, or the element itself. Its title
 * is `data-mw-transfer-title` when given, else its heading's text; its picture is the element marked `data-mw-transfer-thumb`,
 * else the first loaded `<img>` or drawn `<canvas>`; its icon is the first sprite icon it shows. Everything is read, nothing is
 * kept or changed. A marked title element wins over a heading.
 */
export interface TransferSource extends Omit<UiTransferVisualSnapshot<CanvasImageSource>, "thumbnail"> {
  readonly thumbnail?: HTMLImageElement | HTMLCanvasElement;
}

/**
 * The words a flight shows. They repeat a label already drawn on screen, in one line, as the picture of it: whitespace folds and a
 * long one is cut there too (by code point, never inside a character). Nothing here is stored, sent or shown as what someone
 * wrote (decision 91 is about that).
 */
export const clipText = (text: string | null | undefined, chars: number) =>
  // Only the start is read (a long container's text is not folded whole); controls that turn or hide text are left out.
  Array.from((text ?? "").slice(0, chars * 8).replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, "").replace(/\s+/g, " ").trim()).slice(0, chars).join("");

function pictureIn(source: Element): HTMLImageElement | HTMLCanvasElement | undefined {
  const marked = source.matches("[data-mw-transfer-thumb]") ? source : source.querySelector("[data-mw-transfer-thumb]");
  for (const node of marked ? [marked] : source.querySelectorAll("img, canvas")) {
    if (node instanceof HTMLImageElement && node.complete && node.naturalWidth > 0) return node;
    if (node instanceof HTMLCanvasElement && node.width > 0 && node.height > 0) return node;
  }
  return undefined;
}

/** The source of a transfer started at `element`, as it is on screen now. */
export function readTransferSource(element: Element, point?: UiTransferPoint, look: UiTransferLook = {}): TransferSource {
  const source = element.closest("[data-mw-transfer-source]") ?? element;
  const box = source.getBoundingClientRect();
  const heading = source.querySelector("[data-mw-transfer-title]") ?? source.querySelector("h1, h2, h3, h4, strong, b");
  const title = clipText(look.title ?? (source as HTMLElement).dataset?.mwTransferTitle ?? heading?.textContent ?? source.textContent, UI_TRANSFER_LIMITS.titleChars);
  const small = clipText(source.querySelector("small, p")?.textContent, UI_TRANSFER_LIMITS.subtitleChars);
  const subtitle = look.subtitle ?? (small && small !== title ? small : undefined);
  const icon = look.icon ?? source.querySelector("svg use[href^='#icon-']")?.getAttribute("href")?.slice(6);
  const thumbnail = pictureIn(source);
  const { min, max } = UI_TRANSFER_LIMITS.radius;
  const radius = Math.min(max, Math.max(min, parseFloat(getComputedStyle(source).borderTopLeftRadius) || min));
  const { gatherAbove } = UI_TRANSFER_LIMITS;
  const layout: UiTransferLayout = look.layout ?? (thumbnail ? "media" : box.height <= 40 ? "chip" : box.width > gatherAbove.width ? "row" : "card");
  return {
    rect: { x: box.left, y: box.top, width: box.width, height: box.height },
    ...(point ? { clickPoint: point } : {}),
    radius, layout, title,
    ...(subtitle ? { subtitle } : {}),
    ...(icon ? { icon } : {}),
    ...(look.hue ? { hue: look.hue } : {}),
    ...(thumbnail ? { thumbnail } : {}),
  };
}

/**
 * The same, as a framed page hands it to the shell: plain values and, for a picture, a raster copy no larger than
 * `UI_TRANSFER_LIMITS.thumbnailPx` (an `ImageBitmap`, passed with the message). A picture that cannot be copied is left out.
 */
export async function captureTransferSnapshot(element: Element, point?: UiTransferPoint, look?: UiTransferLook): Promise<UiTransferVisualSnapshot<ImageBitmap>> {
  const { thumbnail, ...rest } = readTransferSource(element, point, look);
  if (!thumbnail) return rest;
  const side = UI_TRANSFER_LIMITS.thumbnailPx;
  const width = thumbnail instanceof HTMLImageElement ? thumbnail.naturalWidth : thumbnail.width;
  const height = thumbnail instanceof HTMLImageElement ? thumbnail.naturalHeight : thumbnail.height;
  const scale = Math.min(1, side / Math.max(width, height));
  try {
    const bitmap = await createImageBitmap(thumbnail, { resizeWidth: Math.max(1, Math.round(width * scale)), resizeHeight: Math.max(1, Math.round(height * scale)), resizeQuality: "medium" });
    return { ...rest, thumbnail: bitmap };
  } catch {
    return rest;
  }
}

/** The whole card or row a press is on, when the page marks none (`data-mw-transfer-source` wins). */
const CARD = "[data-mw-transfer-source], [role=row], [role=listitem], [role=option], [role=article], li, tr, article, .mw-card";
/** A press inside one of these is part of choosing (a menu, a dialog, a popover), not what is chosen for. */
const LAYER = "[role=menu], [role=menubar], [role=dialog], [role=alertdialog], [role=listbox], dialog, [popover]";

/** What the person last pressed to start something: the card it was on, where, and where it was on screen then. */
export interface TransferPress {
  readonly at: number;
  readonly element: Element;
  readonly point?: UiTransferPoint;
  /** Measured at the press, for a source that has gone by the time the change is confirmed (a moved row, a closed card). */
  readonly rect: UiTransferBox;
}

/** What a press's card looks like: read now while it is on screen, else from the card as it was taken away, where it was. */
export function pressLook(press: TransferPress): TransferSource {
  const look = readTransferSource(press.element, press.point);
  return press.element.isConnected && look.rect.width ? look : { ...look, rect: press.rect };
}

const EDITABLE = "input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox]";

/**
 * Keeps what the person last pressed in this document (pointer, or Enter or Space on a control that has focus, not while typing),
 * so a change confirmed a moment later can fly from it. A press inside a menu, a dialog or a popover is part of choosing what to do
 * with the card pressed before it: it is not kept, and it keeps that card current while the person chooses. Only the card, the
 * point and one box are taken at the press; how it looks is read when it is needed (`pressLook`). `listen` attaches a capturing
 * listener to this document.
 */
export function rememberPresses(listen: (type: "pointerdown" | "keydown", handler: (event: Event) => void) => void): () => TransferPress | null {
  let last: TransferPress | null = null;
  const note = (target: EventTarget | null, point?: UiTransferPoint) => {
    const element = (target as Element | null)?.closest?.("*");
    if (!element || element === document.body || element === document.documentElement) return;
    if (element.closest(LAYER)) {
      if (last) last = { ...last, at: performance.now() };
      return;
    }
    const source = element.closest(CARD) ?? element, box = source.getBoundingClientRect();
    last = { at: performance.now(), element: source, ...(point ? { point } : {}), rect: { x: box.left, y: box.top, width: box.width, height: box.height } };
  };
  listen("pointerdown", (event) => note(event.target, { x: (event as PointerEvent).clientX, y: (event as PointerEvent).clientY }));
  listen("keydown", (event) => {
    const key = event as KeyboardEvent, target = event.target as Element | null;
    if ((key.key === "Enter" || key.key === " ") && !key.repeat && !target?.closest?.(EDITABLE)) note(target);
  });
  return () => last;
}
