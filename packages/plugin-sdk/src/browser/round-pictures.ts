/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

import { t } from "#ui-text";

/** A picture as its owner hands it over, in base64. */
export interface PictureData { readonly media_type: string; readonly data: string }
/** What the row needs to know of a picture a round took (`AgentRunPicture`). */
export interface TakenPicture {
  readonly picture_id: string; readonly site?: string;
  readonly view?: { readonly width: number; readonly phone?: true; readonly page: string };
}

const made = <K extends "ul" | "li" | "button" | "img" | "div" | "figure" | "figcaption" | "b" | "span">(tag: K, className = ""): HTMLElementTagNameMap[K] => {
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

type ReadPicture = (picture: TakenPicture) => Promise<PictureData | null>;
type ChangedBetween = (before: TakenPicture, after: TakenPicture) => boolean;
/** One page at one width, and every picture taken of it so, oldest first. */
interface PageView { readonly key: string; readonly name: string; readonly phone: boolean; readonly pictures: TakenPicture[] }

/** How many pages at a width stand side by side; the pictures of any further one are thumbnails like the others. */
const VIEWS = 4;

function pageViews(taken: readonly TakenPicture[]): PageView[] {
  const views = new Map<string, PageView & { readonly page: string }>();
  for (const picture of taken) {
    if (!picture.view) continue;
    const { width, phone, page } = picture.view, key = JSON.stringify([page, width, phone === true]);
    const view = views.get(key) ?? { key, name: t.text(phone ? "common.pictures.phone" : "common.pictures.desktop", { width }), phone: phone === true, pictures: [], page };
    view.pictures.push(picture); views.set(key, view);
  }
  // Two pages at one width would have one name: which page each is of is said too.
  const shown = [...views.values()].slice(0, VIEWS), pages = [...new Set(shown.map(view => view.page))];
  return pages.length < 2 ? shown : shown.map(view => ({ ...view, name: t.text("common.pictures.of-page", { view: view.name, n: pages.indexOf(view.page) + 1 }) }));
}

/** What was read of each picture, kept with the block that shows it: a later drawing asks for none of them again. */
const readOf = new WeakMap<HTMLElement, Map<string, PictureData | null>>();

/** What a press on one of the pages does: `compare`, its first and its newest picture side by side; `watch`, the page itself, where the round is at it. */
type ShotPress = { readonly does: "compare" | "watch"; readonly run: () => void };

/** One picture of a page at a width, as large as the place gives it. */
function pageShot(block: HTMLElement, picture: TakenPicture, phone: boolean, name: string, said: string, read: ReadPicture, press?: ShotPress): HTMLElement {
  const one = made("figure", "mw-views__one"), open = made("button", "mw-views__open"), under = made("figcaption"), strong = made("b"), more = made("span");
  one.toggleAttribute("data-phone", phone);
  open.type = "button"; open.dataset.picture = picture.picture_id;
  open.setAttribute("aria-label", t.text(press ? press.does === "watch" ? "common.pictures.watch" : "common.pictures.compare" : "common.pictures.open", { name }));
  strong.textContent = name; more.textContent = said;
  under.append(strong, more); one.append(open, under);
  const known = readOf.get(block) ?? new Map<string, PictureData | null>();
  readOf.set(block, known);
  const show = (found: PictureData | null) => {
    if (!found) { open.disabled = true; open.textContent = t.text("common.pictures.unreadable", { name }); return; }
    const src = `data:${found.media_type};base64,${found.data}`, image = made("img");
    image.src = src; image.alt = "";
    open.append(image);
    open.onclick = press?.run ?? (() => window.molisPicture?.(open, { src, title: name, close: t.text("common.control.close") }));
  };
  const had = known.get(picture.picture_id);
  if (had !== undefined) show(had);
  else void read(picture).catch(() => null).then(found => { known.set(picture.picture_id, found); show(found); });
  return one;
}

/** Draws the pages of a block as they were last read: what a press there shows, whatever has come since it was drawn. */
const latest = new WeakMap<HTMLElement, () => void>();

/**
 * The pages a round looked at, each at the width it was laid out: the newest picture of each stands for it, and is how far the looking has got.
 * Pressed while the round goes on, it opens the page itself (`watch`). Afterwards one that changed since its first picture shows both side by side
 * in the same place, until it is folded, by its button or Escape; any other opens larger.
 */
function drawViews(block: HTMLElement, views: readonly PageView[], read: ReadPicture, changedBetween: ChangedBetween, watch: (() => void) | undefined): HTMLElement | null {
  let place = block.querySelector<HTMLElement>(":scope > [data-taken-views]");
  if (!views.length) { place?.remove(); return null; }
  if (!place) { place = made("div", "mw-views"); place.dataset.takenViews = ""; place.setAttribute("role", "group"); }
  latest.set(block, () => { drawViews(block, views, read, changedBetween, watch); });
  const held = place, compared = views.find(view => view.key === held.dataset.compare);
  const changed = (view: PageView) => view.pictures.length > 1 && changedBetween(view.pictures[0]!, view.pictures.at(-1)!);
  const drawn = JSON.stringify([compared?.key ?? null, watch !== undefined, ...(compared ? [compared] : views).map(view => [view.name, view.pictures.length, view.pictures.at(-1)!.picture_id, changed(view)])]);
  if (held.dataset.drawn === drawn) return held;
  const draw = (compare: string | undefined, focus: string) => {
    if (compare) held.dataset.compare = compare; else delete held.dataset.compare;
    latest.get(block)!();
    held.querySelector<HTMLElement>(focus)?.focus();
  };
  const on = held.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset : undefined;
  const at = !on ? undefined : on.viewsClose !== undefined ? "[data-views-close]" : on.view !== undefined ? `[data-view="${CSS.escape(on.view)}"]` : `[data-picture="${CSS.escape(on.picture ?? "")}"]`;
  held.dataset.drawn = drawn;
  held.setAttribute("aria-label", compared ? compared.name : t.text("common.pictures.views"));
  held.onkeydown = null;
  if (compared) {
    const first = compared.pictures[0]!, last = compared.pictures.at(-1)!, head = made("div", "mw-views__head"), name = made("b"), close = made("button", "mw-btn mw-btn--ghost mw-btn--sm");
    name.textContent = compared.name; close.type = "button"; close.dataset.viewsClose = ""; close.textContent = t.text("common.pictures.fold");
    close.onclick = () => draw(undefined, `[data-view="${CSS.escape(compared.key)}"]`);
    held.onkeydown = event => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault(); event.stopPropagation(); close.click();
    };
    head.append(name, close);
    held.replaceChildren(head, pageShot(block, first, compared.phone, t.text("common.pictures.before"), "", read), pageShot(block, last, compared.phone, t.text("common.pictures.after"), "", read));
  } else {
    held.replaceChildren(...views.map(view => {
      const last = view.pictures.at(-1)!, seen = view.pictures.length;
      const shot = pageShot(block, last, view.phone, view.name, seen > 1 ? t.text("common.pictures.seen", { n: seen }) : "", read,
        watch ? { does: "watch", run: watch } : changed(view) ? { does: "compare", run: () => draw(view.key, "[data-views-close]") } : undefined);
      shot.querySelector<HTMLElement>("button")!.dataset.view = view.key;
      return shot;
    }));
  }
  if (at !== undefined) held.querySelector<HTMLElement>(at)?.focus();
  return held;
}

/** How many of a round's other pictures show before the rest are asked for. */
const SHOWN = 3;
/** The host a picture shows; nothing for a page on no site. */
const hostOf = ({ site }: TakenPicture): string => site && URL.canParse(site) ? new URL(site).host : "";

/**
 * The pictures a round took of pages for the person, for the end of its reply: the pages it looked at by their width, then the other pictures as
 * thumbnails, the first ones and the rest behind one press. A round only ever adds to them, so what is in `block` is kept from one drawing to
 * the next and each picture is read once, when it first shows. The page puts what is returned where it belongs; nothing, and nothing left in
 * `block`, while there are none. `changedBetween` says whether the round changed files between two of them. `watch` opens the page the round is
 * at, and is given only while it goes on.
 */
export function takenPictures(block: HTMLElement, taken: readonly TakenPicture[], read: ReadPicture, changedBetween: ChangedBetween = () => false, watch?: () => void): HTMLElement[] {
  const views = pageViews(taken), standing = new Set(views.flatMap(view => view.pictures));
  return [drawViews(block, views, read, changedBetween, watch), thumbnails(block, taken.filter(picture => !standing.has(picture)), read)].filter(node => node !== null);
}

function thumbnails(block: HTMLElement, taken: readonly TakenPicture[], read: ReadPicture): HTMLElement | null {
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
    thumbnails(block, taken, read);
    (list.children[shown]?.firstElementChild as HTMLElement | null)?.focus();
  };
  return row;
}
