import { SURFACE_CARRY_OUT_EVENT, type SurfaceCarryOut, type SurfacePut } from "@molis-ai/molis-work-contracts/services/contextual";

/**
 * The hand's side of a drag (119-4). The page and every plugin frame run it; a side tool hands on what the frame inside it says. It says only
 * where the pointer is; what is being dragged is what that document already reported to be in hand, so nothing new crosses a frame.
 *
 * A pointer keeps reporting to the document it was pressed in, over other frames and outside the window too. A native drag would not:
 * its events go to whatever document is under it, and none of them can be told what is coming.
 */
export type CarryStep = { readonly phase: "start" | "move" | "drop"; readonly x: number; readonly y: number; readonly row?: CarriedRow } | { readonly phase: "cancel" };
/**
 * With the first step: a row or a card a page lists one of its own objects in (`record_row`, `search_row`). Whose page it is, the workbench knows.
 * `more`: the other rows picked with it, where it is one of several in its list.
 */
export interface CarriedRow { readonly id: string; readonly title: string; readonly more?: readonly { readonly id: string; readonly title: string }[] }

/** A tab or a row of the directory: an object by where it opens. Only the workbench's own page says this. */
export interface CarriedItem extends CarriedRow { readonly plugin: string }
/** The same without a pointer, from a menu, a key or a page's own button: to one receiver at once (`to`), or it is asked where, `at` a point. */
export interface CarryPut { readonly phase: "put"; readonly item: CarriedItem; readonly to?: SurfacePut["to"]; readonly at?: { readonly x: number; readonly y: number } }
export type CarryDetail = (CarryStep & { readonly item?: CarriedItem }) | CarryPut;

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
/** What a page asks to have put somewhere, in the viewport around it: how it is named, and nothing else it may have written there. */
export function putIn(value: unknown, plugin: string, { left, top }: { readonly left: number; readonly top: number }): CarryPut | null {
  const { items, to, x, y } = (value ?? {}) as { items?: unknown; to?: unknown; x?: unknown; y?: unknown };
  if (!Array.isArray(items) || !items.length || !items.slice(0, MOST_ROWS + 1).every(namesRow)) return null;
  const [first, ...more] = items.slice(0, MOST_ROWS + 1).map(plainRow) as [CarriedRow, ...CarriedRow[]];
  return { phase: "put", item: { plugin, ...first, ...(more.length ? { more } : {}) }, ...(to === "assistant" || to === "page" ? { to } : {}),
    ...(Number.isFinite(x) && Number.isFinite(y) ? { at: { x: x as number + left, y: y as number + top } } : {}) };
}
/** As a row, for a frame around that frame, which reads it again. */
export const putAgain = ({ item: { plugin: _plugin, more = [], ...first }, to, at }: CarryPut) => ({ items: [first, ...more], to, ...at });
export function isCarryStep(value: unknown): value is CarryStep {
  const step = value as { phase?: unknown; x?: unknown; y?: unknown } | null;
  if (!step || typeof step !== "object") return false;
  return step.phase === "cancel" || ["start", "move", "drop"].includes(step.phase as string) && Number.isFinite(step.x) && Number.isFinite(step.y);
}

/** A frame's step in the viewport around it, with the row it starts from, and nothing else it may have written there. */
export const stepIn = (step: CarryStep, { left, top }: { readonly left: number; readonly top: number }): CarryStep => step.phase === "cancel" ? { phase: "cancel" }
  : { phase: step.phase, x: step.x + left, y: step.y + top, ...(step.phase === "start" && namesRow(step.row) ? { row: rowOf(step.row) } : {}) };
/** As many as are carried at once: each one is asked about. One more is kept, which says that there were too many. */
export const MOST_ROWS = 200;
const namesRow = (row: Partial<CarriedRow> | null | undefined): row is CarriedRow => typeof row?.id === "string" && !!row.id && typeof row.title === "string" && !!row.title;
const plainRow = ({ id, title }: CarriedRow): CarriedRow => ({ id, title });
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

/** Where a pointer is and what it holds down, read as the browser says it: what reads them is taken before a plugin's scripts could put their own in its place. */
export function pointerReader() {
  const named = (name: "clientX" | "clientY" | "buttons") => {
    const read = typeof MouseEvent === "undefined" ? undefined : Object.getOwnPropertyDescriptor(MouseEvent.prototype, name)?.get;
    if (!read) return (event: MouseEvent): number => event[name];
    // `call` is held on to as well: looked up at each step, it would be the page's.
    return Function.prototype.call.bind(read) as (event: MouseEvent) => number;
  };
  const [x, y, buttons] = [named("clientX"), named("clientY"), named("buttons")];
  return (event: MouseEvent) => ({ x: x(event), y: y(event), pressed: (buttons(event) & 1) === 1 });
}

/**
 * `from`, with the first step: what was pressed. `own` takes over what an editor drags; without it, or when it gives nothing, that drag stays the browser's.
 * `rowAt`: the object the page lists where it was pressed. `rowNow`: where the page draws that one by now.
 * Gives back `edge`: the drag has come to the edge of the window.
 */
export function reportCarry(say: (step: CarryStep, from?: Element) => void, signal?: AbortSignal, own?: (start: DragEvent, editor: Element) => OwnDrag | null, rowAt?: (target: Element) => (CarriedRow & { readonly element: Element }) | null, rowNow?: (id: string) => Element | null) {
  let pressed: PointerEvent | null = null, moved = false, edge: (() => void) | null = null;
  const always = { capture: true, signal };
  // A plugin's scripts share this document. Only the person's own pointer drags, and it is listened to by what was here before them.
  const listen = window.addEventListener.bind(window) as typeof window.addEventListener, where = pointerReader();
  listen("pointerdown", event => {
    pressed = event.isTrusted && event.isPrimary && event.button === 0 && event.pointerType !== "touch" ? event : null;
    moved = false;
  }, always);
  if (rowAt) listen("pointermove", event => {
    if (moved || !event.isTrusted || !pressed || event.pointerId !== pressed.pointerId) return;
    const now = where(event), then = where(pressed);
    if (!now.pressed || Math.hypot(now.x - then.x, now.y - then.y) < LIFT) return;
    moved = true;
    const target = pressed.target instanceof Element && !pressed.target.closest(OWN_DRAG) && !onWords(pressed.target, pressed) ? pressed.target : null, row = target && rowAt(target);
    if (row) follow(pressed.pointerId, pressed, row.element, undefined, rowOf(row));
  }, always);

  /** Where a selection was lifted from: a page that says what it shows. */
  const lifted = (event: DragEvent) => {
    if (!event.isTrusted) return null;
    const node = event.target as Node | null, from = node instanceof Element ? node : node?.parentElement, selection = getSelection();
    return pressed && selection && !selection.isCollapsed && selection.containsNode(node!, true) && from?.closest("[data-assistant-context]") ? from : null;
  };
  document.addEventListener("dragstart", event => {
    const from = lifted(event);
    if (!from || from.closest(OWN_WORDS)) return;
    event.preventDefault();
    follow(pressed!.pointerId, event, from);
  }, always);
  // On the way back up: the editor has by then said what it drags.
  if (own) window.addEventListener("dragstart", event => {
    const from = event.defaultPrevented ? null : lifted(event), editor = from?.closest(EDITOR), drag = editor && own(event, editor);
    if (!drag) return;
    event.preventDefault();
    follow(pressed!.pointerId, event, from!, drag);
  }, { signal });

  function follow(pointer: number, start: MouseEvent, from: Element, drag?: OwnDrag, row?: CarriedRow) {
    moved = true;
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
      if (chosen?.startContainer.isConnected && now && String(now) !== String(chosen)) { now.removeAllRanges(); now.addRange(chosen); }
      if (root.hasPointerCapture(pointer)) root.releasePointerCapture(pointer);
      // WebKit scrolls once more as the button comes up.
      if (!drag) { stay(); requestAnimationFrame(stay); }
      if (let_go && !told) drag?.letGo(let_go);
      else drag?.end();
      tell(step);
    };
    const cancel = () => finish({ phase: "cancel" });
    if (row) edge = () => {
      const items = [{ id: row.id, title: row.title }, ...row.more ?? []];
      // A list draws its rows anew as things change: the one that was pressed may be gone from it, and the page hears nothing from there.
      if (!(from.isConnected ? from : rowNow?.(row.id) ?? from).dispatchEvent(new CustomEvent<SurfaceCarryOut>(SURFACE_CARRY_OUT_EVENT, { bubbles: true, cancelable: true, detail: { items } }))) cancel();
    };
    try { root.setPointerCapture(pointer); } catch { return; }
    style.setProperty("-webkit-user-select", "none");
    const { x, y } = where(start);
    say({ phase: "start", x, y, ...(row ? { row } : {}) }, from);
    listen("pointermove", event => {
      if (!event.isTrusted || event.pointerId !== pointer) return;
      const { x, y, pressed } = where(event);
      if (!pressed) { cancel(); return; }
      drag?.move(event);
      tell({ phase: "move", x, y });
    }, during);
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
