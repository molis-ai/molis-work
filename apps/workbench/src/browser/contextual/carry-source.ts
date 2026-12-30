import { SURFACE_CARRY_OUT_EVENT, type SurfaceCarryOut, type SurfaceFocus, type SurfacePut } from "@molis-ai/molis-work-contracts/services/contextual";

/**
 * The hand's side of a drag (119-4). The page and every plugin frame run it; a side tool hands on what the frame inside it says. It says only
 * where the pointer is; what is being dragged is what that document already reported to be in hand, so nothing new crosses a frame.
 *
 * A pointer keeps reporting to the document it was pressed in, over other frames and outside the window too. A native drag would not:
 * its events go to whatever document is under it, and none of them can be told what is coming.
 */
export type CarryStep = { readonly phase: "start" | "move" | "drop"; readonly x: number; readonly y: number; readonly row?: CarriedRow; readonly link?: CarriedLink } | { readonly phase: "cancel" };
/**
 * With the first step: a row or a card a page lists one of its own objects in (`record_row`, `search_row`). Whose page it is, the workbench knows.
 * `more`: the other rows picked with it, where it is one of several in its list. `kind`: a file that page's plugin answers for, which is no row of its own.
 */
export interface CarriedRow { readonly id: string; readonly title: string; readonly kind?: string; readonly more?: readonly CarriedRow[] }
/** With the first step: a link, by its whole address and what it is called where it stands. It is carried in place of the words in hand. */
export interface CarriedLink { readonly href: string; readonly title: string }

/** A tab or a row of the directory: an object by where it opens. Only the workbench's own page says this. */
export interface CarriedItem extends CarriedRow { readonly plugin: string }
/** What a part of the workbench's own page says is dragged from it: the side panel's browser. A picture goes where files go as itself, and into a page as `held`. */
export interface CarriedHere { readonly held: SurfaceFocus; readonly picture?: Promise<File> }
/** The same without a pointer, from a menu, a key or a page's own button: to one receiver at once (`to`), or it is asked where, `at` a point. */
export interface CarryPut { readonly phase: "put"; readonly item?: CarriedItem; readonly link?: CarriedLink; readonly held?: SurfaceFocus; readonly to?: SurfacePut["to"]; readonly at?: { readonly x: number; readonly y: number } }
export type CarryDetail = (CarryStep & { readonly item?: CarriedItem } & Partial<CarriedHere>) | CarryPut;

/**
 * A part of the workbench's own page that takes what is dragged and shows first what that means (a requirement takes evidence). It is asked
 * for what is under the pointer, and each one in sight for the keyboard; one that does not answer takes nothing now.
 */
export const OWN_PLACES = "[data-carry-own]", OWN_PLACE_EVENT = "molis-work:carry-place";
export interface OwnPlace {
  readonly title: string;
  /** The same in a list, where nothing shows which one it is. */
  readonly listed: string;
  readonly refused?: string;
  put(given: { readonly object: { readonly kind: string; readonly id: string; readonly title?: string } } | { readonly files: readonly File[] }): void;
}
export interface OwnPlaceAsked { readonly what: "words" | "object" | "files"; answer(place: OwnPlace): void }

/** Raised on what a drag came from once it is at the edge of the window: in the desktop app its page may take it on into other apps. */
export const CARRY_EDGE_EVENT = "molis:carry-edge";
/** A window that fills the screen has no outside: its edge is it. Two points, for a page drawn smaller never gets its last one. */
export const atEdge = ({ x, y }: { readonly x: number; readonly y: number }) => x <= 1 || y <= 1 || x >= innerWidth - 2 || y >= innerHeight - 2;

/** A drag an editor started with its own words, gone on with by the workbench. It keeps its own selection. */
export interface OwnDrag {
  /** The keys held now. */
  move(event: MouseEvent): void;
  /** Whether the words would stay in the editor. */
  inside(): boolean;
  letGo(event: MouseEvent): void;
  end(): void;
}

const EDITOR = '[contenteditable=""], [contenteditable="true"]';
/** What moves its own things: a field its text, a list its rows. Their drags stay theirs. */
const OWN_DRAG = EDITOR + ', input, textarea, [draggable="true"]';
/** Words of a page that tells by itself what is in hand. */
const OWN_WORDS = OWN_DRAG + ', [data-surface-focus="own"]';

/** Tells files that come from another app. A picture dragged within a page is offered as a file too, and stays that page's own. */
export function filesFromOutside(signal?: AbortSignal): (event: DragEvent) => boolean {
  let own: Event | null = null;
  window.addEventListener("dragstart", event => { own = event; }, { capture: true, signal });
  for (const over of ["dragend", "pointerdown"]) window.addEventListener(over, () => { own = null; }, { capture: true, signal });
  // One that was refused never began, and never ends either: it is followed by its pointer instead.
  return event => !(own && !own.defaultPrevented) && !!event.dataTransfer?.types.includes("Files");
}
/** A file field takes what is let go on it by itself, a folder too, and nothing on the event says so. */
export const fileField = (target: EventTarget | null) => target instanceof HTMLInputElement && target.type === "file";
/** Files let go where nothing took them, and where that was. */
export interface DroppedFiles { readonly files: readonly File[]; readonly x: number; readonly y: number }
export const isDroppedFiles = (value: unknown): value is DroppedFiles => {
  const { files, x, y } = (value ?? {}) as Partial<DroppedFiles>;
  return Number.isFinite(x) && Number.isFinite(y) && Array.isArray(files) && files.length > 0 && files.every(file => file instanceof File);
};
/** The kind a folder goes by, as the Shelf writes it. A page is given it as a file with nothing in it. */
export const FOLDER = "inode/directory";
/** What was let go, in order. The browser says a folder is one only while the drop is being handled. */
export const filesOf = (transfer: DataTransfer | null): File[] => [...transfer?.items ?? []].flatMap(item => {
  const entry = item.kind === "file" ? item.webkitGetAsEntry?.() : null, file = item.getAsFile();
  return entry?.isDirectory ? [new File([], entry.name, { type: FOLDER })] : file ? [file] : [];
});

/** What a side tool hands on with the first step of a row: whose page it is, its frame has said. */
export const isCarriedItem = (value: unknown): value is CarriedItem => {
  const item = value as Partial<CarriedItem> | null | undefined;
  return namesRow(item) && typeof (item as Partial<CarriedItem>).plugin === "string" && !!(item as Partial<CarriedItem>).plugin;
};
/** What a page asks to have put somewhere, in the viewport around it: rows of its own plugin's, or a link, which is only asked about; how they are named, and nothing else it may have written there. */
export function putIn(value: unknown, plugin: unknown, { left, top }: { readonly left: number; readonly top: number }): CarryPut | null {
  const { items, link, to, x, y } = (value ?? {}) as { items?: unknown; link?: Partial<CarriedLink>; to?: unknown; x?: unknown; y?: unknown };
  const where = { phase: "put" as const, ...(Number.isFinite(x) && Number.isFinite(y) ? { at: { x: x as number + left, y: y as number + top } } : {}) };
  if (isCarriedLink(link)) return { ...where, link: plainLink(link) };
  if (typeof plugin !== "string" || !plugin || !Array.isArray(items) || !items.length || !items.slice(0, MOST_ROWS + 1).every(namesRow)) return null;
  const [first, ...more] = items.slice(0, MOST_ROWS + 1).map(plainRow) as [CarriedRow, ...CarriedRow[]];
  return { ...where, ...(to === "assistant" || to === "page" ? { to } : {}), item: { plugin, ...first, ...(more.length ? { more } : {}) } };
}
/** As a row or a link, for a frame around that frame, which reads it again. */
export const putAgain = ({ item, link, to, at }: CarryPut) => {
  const { plugin: _plugin, more = [], ...first } = item ?? {};
  return { ...(link ? { link } : { items: [first, ...more] }), to, ...at };
};
export function isCarryStep(value: unknown): value is CarryStep {
  const step = value as { phase?: unknown; x?: unknown; y?: unknown } | null;
  if (!step || typeof step !== "object") return false;
  return step.phase === "cancel" || ["start", "move", "drop"].includes(step.phase as string) && Number.isFinite(step.x) && Number.isFinite(step.y);
}

/** A frame's step in the viewport around it, with the row or the link it starts from, and nothing else it may have written there. */
export const stepIn = (step: CarryStep, { left, top }: { readonly left: number; readonly top: number }): CarryStep => step.phase === "cancel" ? { phase: "cancel" }
  : { phase: step.phase, x: step.x + left, y: step.y + top, ...(step.phase !== "start" ? {} : namesRow(step.row) ? { row: rowOf(step.row) } : isCarriedLink(step.link) ? { link: plainLink(step.link) } : {}) };
/** An address of the web or of the workbench, with a name. */
const isCarriedLink = (link: Partial<CarriedLink> | null | undefined): link is CarriedLink => typeof link?.href === "string" && /^https?:\/\/[^/]/i.test(link.href) && typeof link.title === "string" && !!link.title;
const plainLink = ({ href, title }: CarriedLink): CarriedLink => ({ href, title });
/** As many as are carried at once: each one is asked about. One more is kept, which says that there were too many. */
export const MOST_ROWS = 200;
const namesRow = (row: Partial<CarriedRow> | null | undefined): row is CarriedRow => typeof row?.id === "string" && !!row.id && typeof row.title === "string" && !!row.title;
const plainRow = ({ id, title, kind }: CarriedRow): CarriedRow => ({ id, title, ...(typeof kind === "string" && kind ? { kind } : {}) });
export const rowOf = (row: CarriedRow): CarriedRow => {
  const more = Array.isArray(row.more) ? row.more.slice(0, MOST_ROWS).filter(namesRow).map(plainRow) : [];
  return { ...plainRow(row), ...(more.length ? { more } : {}) };
};
/** Pressing and moving on words selects them, and that stays so: a row is lifted beside its words, or by them where they cannot be selected. */
const onWords = (target: Element, { clientX: x, clientY: y }: MouseEvent) => !target.closest("button, [role=button]") && getComputedStyle(target).getPropertyValue("-webkit-user-select") !== "none"
  && [...target.childNodes].some(node => {
    if (node.nodeType !== Node.TEXT_NODE || !node.textContent!.trim()) return false;
    const words = document.createRange();
    words.selectNodeContents(node);
    return [...words.getClientRects()].some(box => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom);
  });
const LIFT = 6;

/**
 * A drag of the words in hand begins. Its document says them once more first: they stay selected there while the person turns to another
 * part of the workbench, which has let go of them by then.
 */
export const carriesWords = (step: CarryStep | CarryPut) => step.phase === "start" && !step.row && !step.link;

/** M on the bar asks where what is in hand can go (DESIGN: every drag has a keyboard route): the bar it was pressed on. */
export function barAsking(event: KeyboardEvent): HTMLElement | null {
  if (event.key.toLowerCase() !== "m" || event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.isComposing) return null;
  return event.target instanceof Element ? event.target.closest<HTMLElement>(".mw-ctx") : null;
}

/** The object a workbench address opens (`objectLink`): by reference, or by the page it is on. */
const opensObject = ({ searchParams }: URL) => !!searchParams.get("openItem") && (!!searchParams.get("openObject") || !!searchParams.get("openPlugin"));
/** The link as it is carried. One that only leads to a page of the workbench, or within its own, is no thing to put anywhere: it stays the browser's. */
function carriedLink(link: HTMLAnchorElement | null | undefined, origin = location.origin): CarriedLink | null {
  const href = link?.getAttribute("href");
  if (!href || href.startsWith("#")) return null;
  try {
    const url = new URL(href, origin), title = (link!.textContent!.replace(/\s+/g, " ").trim() || link!.getAttribute("aria-label") || link!.querySelector("img")?.alt || url.href);
    return !/^https?:$/.test(url.protocol) || url.origin === origin && !opensObject(url) ? null : { href: url.href, title };
  } catch { return null; }
}
/** The link whose words are selected, all of them and no others. Lifted, they are that link: its words alone would lose where it leads. */
function selectedLink(): HTMLAnchorElement | null {
  const selection = getSelection(), range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!range) return null;
  const at = range.commonAncestorContainer, inside = (at instanceof Element ? at : at.parentElement)?.closest<HTMLAnchorElement>("a[href]");
  const [link, another] = inside ? [inside] : range.cloneContents().querySelectorAll<HTMLAnchorElement>("a[href]");
  return link && !another && String(selection).trim() === link.textContent!.trim() ? link : null;
}

// WebKit can extend the selection as the pointer moves. Leave an unchanged range alone:
// replacing it would fire selectionchange while Chrome cannot read the highlighted text.
function restoreRange(selection: Selection, range: Range) {
  const current = selection.rangeCount ? selection.getRangeAt(0) : null;
  if (current && current.startContainer === range.startContainer && current.startOffset === range.startOffset
    && current.endContainer === range.endContainer && current.endOffset === range.endOffset) return;
  selection.removeAllRanges();
  selection.addRange(range);
}

/** Where a pointer is and what it holds down, read as the browser says it: what reads them is taken before a plugin's scripts could put their own in its place. */
export function pointerReader() {
  const named = (name: "clientX" | "clientY" | "buttons" | "which") => {
    const read = typeof MouseEvent === "undefined" ? undefined :
      (Object.getOwnPropertyDescriptor(MouseEvent.prototype, name) ?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(MouseEvent.prototype), name))?.get;
    if (!read) return (event: MouseEvent): number => event[name];
    // `call` is held on to as well: looked up at each step, it would be the page's.
    return Function.prototype.call.bind(read) as (event: MouseEvent) => number;
  };
  const [x, y, buttons, which] = [named("clientX"), named("clientY"), named("buttons"), named("which")];
  return (event: MouseEvent, mouse = false) => {
    const held = buttons(event);
    return { x: x(event), y: y(event), pressed: (held & 1) === 1 || (mouse && held === 0 && which(event) === 1) };
  };
}

/**
 * `from`, with the first step: what was pressed. `own` takes over what an editor drags; without it, or when it gives nothing, that drag stays the browser's.
 * `rowAt`: the object the page lists where it was pressed. `rowNow`: where the page draws that one by now.
 * `origin`: the workbench's, which addresses written without one are at; this page's own when it is not said.
 * Gives back `edge`: the drag has come to the edge of the window.
 */
export function reportCarry(say: (step: CarryStep | CarryPut, from?: Element) => void, signal?: AbortSignal, own?: (start: DragEvent, editor: Element) => OwnDrag | null, rowAt?: (target: Element) => (CarriedRow & { readonly element: Element }) | null, rowNow?: (id: string) => Element | null, origin?: string) {
  /** `moved`: this press has been looked at for a row; `followed`: something of it is carried. */
  let pressed: PointerEvent | null = null, moved = false, followed = false, edge: (() => void) | null = null;
  const always = { capture: true, signal };
  // A plugin's scripts share this document. Only the person's own pointer drags, and it is listened to by what was here before them.
  const listen = window.addEventListener.bind(window) as typeof window.addEventListener, where = pointerReader();
  // WebKit can extend a selection on the first move, without ever firing dragstart.
  // Only a press inside already highlighted, ordinary text can lift it this way.
  let passage: { from: Element; range: Range } | null = null;
  listen("pointerdown", event => {
    passage = null;
    pressed = event.isTrusted && event.isPrimary && event.button === 0 && event.pointerType !== "touch" ? event : null;
    moved = followed = false;
    const from = pressed?.target;
    if (!pressed || event.shiftKey || !(from instanceof Element) || from.closest(OWN_WORDS) || !from.closest("[data-assistant-context]")) return;
    const selection = getSelection();
    if (!selection || selection.isCollapsed || !selection.containsNode(from, true)) return;
    const range = selection.getRangeAt(0), { x, y } = where(pressed);
    if ([...range.getClientRects()].some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom))
      passage = { from, range: range.cloneRange() };
  }, always);
  const released = (event: PointerEvent) => {
    if (event.isTrusted && event.pointerId === pressed?.pointerId) {
      pressed = null;
      passage = null;
    }
  };
  listen("pointerup", released, always);
  listen("pointercancel", released, always);
  function lift(event: MouseEvent, mouse = false) {
    if (moved || !event.isTrusted || !pressed) return;
    const now = where(event, mouse), then = where(pressed);
    if (!now.pressed || Math.hypot(now.x - then.x, now.y - then.y) < LIFT) return;
    moved = true;
    if (passage) {
      const { from, range } = passage, current = getSelection();
      if (!current || !from.isConnected || range.collapsed || !range.intersectsNode(from)) return;
      restoreRange(current, range);
      const link = carriedLink(selectedLink(), origin);
      follow(pressed.pointerId, pressed, from, undefined, link ? { link } : undefined, mouse);
      return;
    }
    if (!rowAt) return;
    const target = pressed.target instanceof Element && !pressed.target.closest(OWN_DRAG) && !onWords(pressed.target, pressed) ? pressed.target : null, row = target && rowAt(target);
    if (row) follow(pressed.pointerId, pressed, row.element, undefined, { row: rowOf(row) });
  }
  listen("pointermove", event => {
    if (pressed && event.pointerId === pressed.pointerId && (rowAt || passage)) lift(event);
  }, always);
  // WebKit can report buttons=0 throughout a mouse drag. Its matching mousemove
  // still identifies the left button. Release and cancellation stay on the original pointer.
  listen("mousemove", event => {
    if (passage && pressed?.pointerType === "mouse") lift(event, true);
  }, always);

  /** Where a selection was lifted from: a page that says what it shows. */
  const lifted = (event: DragEvent) => {
    if (!event.isTrusted) return null;
    const node = event.target as Node | null, from = node instanceof Element ? node : node?.parentElement, selection = getSelection();
    return pressed && selection && !selection.isCollapsed && selection.containsNode(node!, true) && from?.closest("[data-assistant-context]") ? from : null;
  };
  /** The link the drag stands for: the one whose words were lifted, or the one that was pressed with nothing selected on it. */
  const linkOf = (event: DragEvent, from: Element | null) => {
    // Of a link that is a picture the browser drags the picture.
    const hit = event.target instanceof Element ? event.target : null, target = hit instanceof HTMLImageElement ? hit.closest("a[href]") : hit;
    const pulled = from || !event.isTrusted || !pressed || !(target instanceof HTMLAnchorElement) || hit!.closest(OWN_DRAG) ? null : target;
    const link = carriedLink(from ? selectedLink() : pulled, origin);
    return link && { link, element: from ?? pulled! };
  };
  document.addEventListener("dragstart", event => {
    const from = lifted(event), link = linkOf(event, from), at = from ?? link?.element;
    if (!at || from?.closest(OWN_WORDS)) return;
    event.preventDefault();
    // The row it is in was lifted already, with this same press.
    if (followed) return;
    follow(pressed!.pointerId, event, at, undefined, link ? { link: link.link } : undefined);
  }, always);
  // On the way back up: the editor has by then said what it drags.
  if (own) window.addEventListener("dragstart", event => {
    const from = event.defaultPrevented ? null : lifted(event), editor = from?.closest(EDITOR), drag = editor && own(event, editor);
    if (!drag) return;
    event.preventDefault();
    const link = linkOf(event, from!)?.link;
    follow(pressed!.pointerId, event, from!, drag, link && { link });
  }, { signal });

  // The same without a pointer: a link that has the focus, by the key that opens the bar of what is in hand.
  listen("keydown", event => {
    const at = document.activeElement;
    if (!event.isTrusted || event.key !== "." || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.repeat || event.isComposing || getSelection()?.isCollapsed === false) return;
    const link = at instanceof HTMLAnchorElement && !at.closest(EDITOR) ? carriedLink(at, origin) : null;
    if (!link) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const { left, bottom } = at!.getBoundingClientRect();
    say({ phase: "put", at: { x: left, y: bottom }, link });
  }, always);

  /** `named`: what is carried when it is not what the page has said is in hand. */
  function follow(pointer: number, start: MouseEvent, from: Element, drag?: OwnDrag, named: Pick<CarryStep & { readonly phase: "start" }, "row" | "link"> = {}, mouse = false) {
    const { row } = named;
    moved = followed = true;
    // One signal, which the outer one ends through `cancel`: WebKit leaves listeners of an `AbortSignal.any` in place, to take the next drag's keys.
    const held = new AbortController(), during = { capture: true, signal: held.signal };
    const root = document.documentElement, { style } = root, was = style.getPropertyValue("-webkit-user-select");
    // With the native drag refused, WebKit goes on selecting under the pointer: what is in hand would change while it is carried.
    const selection = getSelection(), chosen = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
    let told = false;
    const tell = (step: CarryStep) => {
      if (told) return;
      told = step.phase === "cancel" || step.phase === "drop";
      say(step);
    };
    // Out of the page, a pressed pointer scrolls it as if more were being selected. It stays where it was, or where its editor took it.
    const places = () => {
      const all: [Element, ScrollToOptions][] = [];
      for (let at: Element | null = from; at; at = at.parentElement) all.push([at, { left: at.scrollLeft, top: at.scrollTop, behavior: "instant" }]);
      return all;
    };
    let still = places();
    const stay = () => { for (const [box, place] of still) box.scrollTo(place); };
    window.addEventListener("scroll", () => { if (drag?.inside()) still = places(); else stay(); }, during);
    const finish = (step: CarryStep, let_go?: MouseEvent) => {
      if (held.signal.aborted) return;
      held.abort();
      edge = null;
      style.setProperty("-webkit-user-select", was);
      const now = drag ? null : getSelection();
      if (chosen?.startContainer.isConnected && now && (!chosen.collapsed || !now.isCollapsed)) {
        restoreRange(now, chosen);
        // Escape was already delivered. Once the button is up, the text can be read again
        // even if the browser announced an empty selection while it was being carried.
        if (let_go && told && !row && !named.link && !chosen.collapsed) document.dispatchEvent(new Event("selectionchange"));
      }
      if (root.hasPointerCapture(pointer)) root.releasePointerCapture(pointer);
      // WebKit scrolls once more as the button comes up.
      if (!drag) { stay(); requestAnimationFrame(stay); }
      if (let_go && !told) drag?.letGo(let_go);
      else drag?.end();
      tell(step);
    };
    const cancel = () => finish({ phase: "cancel" });
    const move = (event: MouseEvent) => {
      if (!event.isTrusted) return;
      const { x, y, pressed } = where(event, mouse);
      if (!pressed) { cancel(); return; }
      drag?.move(event);
      tell({ phase: "move", x, y });
    };
    if (row) edge = () => {
      const items = [{ id: row.id, title: row.title }, ...row.more ?? []];
      // A list draws its rows anew as things change: the one that was pressed may be gone from it, and the page hears nothing from there.
      if (!(from.isConnected ? from : rowNow?.(row.id) ?? from).dispatchEvent(new CustomEvent<SurfaceCarryOut>(SURFACE_CARRY_OUT_EVENT, { bubbles: true, cancelable: true, detail: { items } }))) cancel();
    };
    try { root.setPointerCapture(pointer); } catch { return; }
    const { x, y } = where(start);
    say({ phase: "start", x, y, ...named }, from);
    // Only now: words that cannot be selected are read as none, and the start says them.
    style.setProperty("-webkit-user-select", "none");
    listen("pointermove", event => {
      if (!mouse && event.pointerId === pointer) move(event);
    }, during);
    if (mouse) listen("mousemove", move, during);
    listen("pointerup", event => {
      if (!event.isTrusted || event.pointerId !== pointer) return;
      // The release is the drop, not a click on what it happens to be over.
      const once = new AbortController();
      window.addEventListener("click", click => { click.preventDefault(); click.stopImmediatePropagation(); once.abort(); }, { capture: true, signal: once.signal });
      setTimeout(() => once.abort());
      const { x, y } = where(event);
      finish({ phase: "drop", x, y }, event);
    }, during);
    window.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      event.preventDefault(); event.stopImmediatePropagation();
      // Over at once, but the button is still down: the words are kept as they were until it is up.
      drag?.end();
      tell({ phase: "cancel" });
    }, during);
    for (const type of ["pointercancel", "lostpointercapture"] as const) window.addEventListener(type, event => { if (event.pointerId === pointer) cancel(); }, during);
    window.addEventListener("blur", event => { if (event.target === window) cancel(); }, during);
    window.addEventListener("pagehide", cancel, during);
    signal?.addEventListener("abort", cancel, { once: true, signal: held.signal });
  }
  return { edge: () => edge?.() };
}
