/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

import { t } from "../ui/text.js";

/** A picture as its owner hands it over, in base64. */
export interface PictureData { readonly media_type: string; readonly data: string }
/** What the row needs to know of a picture a round took (`AgentRunPicture`). */
export interface TakenPicture { readonly picture_id: string; readonly site?: string }

const made = <K extends "ul" | "li" | "button" | "img">(tag: K, className = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
};

/** An empty row of thumbnails (`.mw-pictures`). `wrap`: they go on to a second line instead of scrolling sideways. */
export function pictureRow(label: string, wrap = false): HTMLUListElement {
  const row = made("ul", "mw-pictures");
  row.toggleAttribute("data-wrap", wrap);
  row.setAttribute("aria-label", label);
  return row;
}

/** A picture's place in a row. Once read it opens larger in the board's dialog; one that cannot be read says so by its name. */
export function pictureThumbnail(name: string): { readonly item: HTMLLIElement; show(found: PictureData | null | undefined): void } {
  const item = made("li"), open = made("button", "mw-pictures__one");
  open.type = "button"; open.title = name;
  open.setAttribute("aria-label", t.text("common.pictures.open", { name }));
  item.append(open);
  return { item, show(found) {
    if (!found) { open.disabled = true; open.textContent = t.text("common.pictures.unreadable", { name }); return; }
    const src = `data:${found.media_type};base64,${found.data}`, thumb = made("img");
    thumb.src = src; thumb.alt = "";
    open.append(thumb);
    open.onclick = () => window.molisPicture?.(open, { src, title: name, close: t.text("common.control.close") });
  } };
}

/** How many of a round's pictures show before the rest are asked for. */
const SHOWN = 3;
/** The host a picture shows; nothing for a page on no site. */
const hostOf = ({ site }: TakenPicture): string => site && URL.canParse(site) ? new URL(site).host : "";

/**
 * The pictures a round took of pages for the person, for the end of its reply: the first ones as thumbnails, the rest behind one press. A round
 * only ever adds to them, so the row in `block` is kept from one drawing to the next and each picture is read once, when it first shows. The
 * page puts the row where it belongs; null, and nothing left in `block`, while there are none.
 */
export function takenPictures(block: HTMLElement, taken: readonly TakenPicture[], read: (picture: TakenPicture) => Promise<PictureData | null>): HTMLElement | null {
  let row = block.querySelector<HTMLElement>(":scope > [data-taken-pictures]");
  if (!taken.length) { row?.remove(); return null; }
  if (!row) {
    row = pictureRow("", true);
    row.dataset.takenPictures = "";
    const more = made("button", "mw-pictures__one mw-pictures__more");
    more.type = "button";
    row.appendChild(made("li")).append(more);
  }
  const list = row, last = list.lastElementChild as HTMLElement, more = last.firstElementChild as HTMLButtonElement, there = list.children.length - 1;
  const shown = list.hasAttribute("data-unfolded") ? taken.length : Math.min(SHOWN, taken.length);
  list.setAttribute("aria-label", t.text("common.pictures.taken", { n: taken.length }));
  for (const [at, picture] of taken.entries()) {
    if (at < there || at >= shown) continue;
    const site = hostOf(picture), { item, show } = pictureThumbnail(site ? t.text("common.pictures.of-site", { n: at + 1, site }) : t.text("common.pictures.numbered", { n: at + 1 }));
    last.before(item);
    void read(picture).then(show, () => show(null));
  }
  last.hidden = shown === taken.length;
  more.textContent = t.text("common.pictures.more", { n: taken.length - shown });
  more.onclick = () => {
    list.dataset.unfolded = "";
    takenPictures(block, taken, read);
    (list.children[shown]?.firstElementChild as HTMLElement | null)?.focus();
  };
  return row;
}
