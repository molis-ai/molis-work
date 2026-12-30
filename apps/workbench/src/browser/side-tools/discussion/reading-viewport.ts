import type { ImMessage } from "@molis-ai/molis-work-contracts/services/im";
import type { ScrollFollower } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { el, type DiscussionState } from "./room-state.js";

/** A message and where it stood in the view: pixels below the top edge, or the share of it already scrolled past. */
export interface Place {
  id: string;
  sequence: number;
  offset: number;
  passed: number;
}

/** What stays in view of the message before the first unread one (the approved 132-1 sample). */
const CONTEXT_PX = 40;

export const rowsOf = (stream: HTMLElement) => [...stream.querySelectorAll<HTMLElement>(":scope > [data-message]")];
export const rowOf = (stream: HTMLElement, id: string) =>
  stream.querySelector<HTMLElement>(':scope > [data-message="' + CSS.escape(id) + '"]');
export const toBottom = (stream: HTMLElement) => stream.scrollHeight - stream.scrollTop - stream.clientHeight;

/** The first row that reaches below `edge`. Rows are in order, so a long history costs a few measurements. */
function firstBelow(rows: HTMLElement[], edge: number): number {
  let start = 0,
    end = rows.length;
  while (start < end) {
    const mid = (start + end) >> 1;
    if (rows[mid]!.getBoundingClientRect().bottom <= edge) start = mid + 1;
    else end = mid;
  }
  return start;
}

/** Where the person left each conversation, on this device. Nothing saved means they were at the latest message. */
export const savedPlace = (key: string): Place | null => {
  try {
    const place = JSON.parse(localStorage.getItem("molis.discussion.place:" + key) ?? "null");
    return typeof place?.id === "string" &&
      [place.sequence, place.offset, place.passed].every((value) => Number.isFinite(value))
      ? place
      : null;
  } catch {
    return null;
  }
};

export const savePlace = (key: string, place: Place | null) => {
  try {
    if (place) localStorage.setItem("molis.discussion.place:" + key, JSON.stringify(place));
    else localStorage.removeItem("molis.discussion.place:" + key);
  } catch {
    /* The place still holds in this window. */
  }
};

/** The loaded messages run up to the newest one, not a stretch of history. */
export const atLatest = (state: DiscussionState) => !state.back.length && !state.stale;
export const othersMessage = (state: DiscussionState, message: ImMessage) => message.author?.id !== state.member?.id;

/** Someone else's messages the person has not reached; none are claimed before the service has said where they were. */
export const unreadMessages = (state: DiscussionState, after: number): ImMessage[] =>
  state.positions ? state.messages.filter((message) => message.sequence > after && othersMessage(state, message)) : [];

/** What is unread in the open conversation comes after this; null when nothing is. Someone new to it starts at its first message. */
export const unreadFromPosition = (state: DiscussionState): number | null => {
  const target = state.target.threadId;
  return state.positions && (state.unread[target] ?? true) ? (state.positions[target] ?? 0) : null;
};

// A visit can start in the middle of the unread stretch and end several pages before the newest
// message. Only a contiguous stretch from the read position to the end can say how many.
export const coversUnreadStretch = (state: DiscussionState, after: number) =>
  atLatest(state) && (!state.older || (state.messages[0]?.sequence ?? Infinity) <= after);

export function findVisibleStream(
  streams: Map<HTMLElement, HTMLElement | null>,
  shown: HTMLElement | null,
): HTMLElement | null {
  const open = [...streams.keys()].filter((stream) => stream.checkVisibility({ visibilityProperty: true }));
  return open.find((stream) => stream === shown) ?? open[0] ?? null;
}

export function measurePlace(stream: HTMLElement, state: DiscussionState, rows = rowsOf(stream)): Place | null {
  const top = stream.getBoundingClientRect().top,
    row = rows[firstBelow(rows, top)],
    message = row && state.messages.find((item) => item.id === row.dataset.message);
  if (!row || !message) return null;
  const box = row.getBoundingClientRect(),
    offset = box.top - top;
  return {
    id: message.id,
    sequence: message.sequence,
    offset: Math.max(0, offset),
    passed: offset < 0 && box.height ? -offset / box.height : 0,
  };
}

/** Put a message back where it stood. The two places differ in width, so a half-read one goes by its share. */
export function putPlace(
  stream: HTMLElement,
  place: Place,
  owner: (stream: HTMLElement) => ScrollFollower | undefined,
): number | null {
  const row = rowOf(stream, place.id);
  if (!row) return null;
  const box = row.getBoundingClientRect(),
    wanted = place.offset - place.passed * box.height,
    delta = box.top - stream.getBoundingClientRect().top - wanted;
  if (Math.abs(delta) >= 1) {
    owner(stream)?.restore(stream.scrollTop + delta);
    owner(stream)?.release();
  }
  return stream.scrollTop;
}

/** Keep the line being read where it is while the rows around it change. Call the result once they have. */
export function holdStreamPlace(
  stream: HTMLElement,
  state: DiscussionState,
  readPos: number,
  found: string,
  owner: (stream: HTMLElement) => ScrollFollower | undefined,
  put: (stream: HTMLElement, place: Place) => boolean,
  setHere: (place: Place | null) => void,
): () => void {
  // With nothing left below and all of it read, the person is at the end however they got there, unless they are selecting words.
  const rows = rowsOf(stream),
    last = rows.at(-1)?.dataset.message,
    done = state.messages.some((message) => message.id === last && message.sequence <= readPos);
  if (done && !found && atLatest(state) && toBottom(stream) <= 1 && getSelection()?.isCollapsed !== false) {
    owner(stream)?.resume();
    setHere(null);
    return () => {};
  }
  // When the previous page joins, the old first row can lose its author and time. Anchor the
  // next visible message instead, then remember the new top row for the resize notification.
  const head = rows[0]?.dataset.message;
  const joining = head && head !== state.messages[0]?.id && rows[1] &&
    rows[1].getBoundingClientRect().top < stream.getBoundingClientRect().bottom &&
    state.messages.some((message) => message.id === head);
  const place = measurePlace(stream, state, joining ? rows.slice(1) : rows);
  return () => {
    if (place && put(stream, place) && joining) setHere(measurePlace(stream, state));
  };
}

export function drawUnreadDivider(stream: HTMLElement, state: DiscussionState, mark: number | null): void {
  const old = stream.querySelector<HTMLElement>(":scope > [data-discussion-unread]");
  const since = mark === null || !coversUnreadStretch(state, mark) ? [] : unreadMessages(state, mark),
    row = since.length ? rowOf(stream, since[0]!.id) : null;
  if (!row) return old?.remove();
  const line = old ?? el("div", "mw-disc-unread-line"),
    text = globalThis.t.text("workbench.discussion.unread-count", { count: since.length });
  line.dataset.discussionUnread = "";
  line.setAttribute("role", "separator");
  line.ariaLabel = text;
  if (line.textContent !== text) line.textContent = text;
  if (row.previousElementSibling !== line) row.before(line);
}

/** The line and the count belong to the messages they were about, and leave the page with them. */
export function clearUnreadOverlays(streams: Map<HTMLElement, HTMLElement | null>): void {
  for (const [each, button] of streams) {
    each.querySelector(":scope > [data-discussion-unread]")?.remove();
    if (button) button.hidden = true;
  }
}

function unreadBelowRow(stream: HTMLElement, state: DiscussionState, readPos: number): HTMLElement | null {
  const first = atLatest(state) ? unreadMessages(state, readPos)[0] : undefined,
    row = first && rowOf(stream, first.id);
  return row && row.getBoundingClientRect().top >= stream.getBoundingClientRect().bottom ? row : null;
}

/** Read messages still lie between the view and the first unread one. Otherwise the person is already at it. */
export function unreadApart(stream: HTMLElement, state: DiscussionState, readPos: number): boolean {
  const rows = rowsOf(stream),
    row = unreadBelowRow(stream, state, readPos),
    before = row && rows[rows.indexOf(row) - 1];
  return Boolean(before && before.getBoundingClientRect().top >= stream.getBoundingClientRect().bottom);
}

/** A search hit can lie past messages the person has not reached: the first of them is above the view. */
export function unreadAbove(
  stream: HTMLElement,
  state: DiscussionState,
  readPos: number,
  isFollowing: boolean,
): boolean {
  const first = atLatest(state) && !isFollowing ? unreadMessages(state, readPos)[0] : undefined,
    row = first && rowOf(stream, first.id);
  return Boolean(row && row.getBoundingClientRect().bottom <= stream.getBoundingClientRect().top);
}

export function paintLatestButton(
  stream: HTMLElement | null,
  button: HTMLElement | null | undefined,
  state: DiscussionState,
  readPos: number,
  isFollowing: boolean,
): void {
  if (!stream || !button) return;
  const above = unreadAbove(stream, state, readPos, isFollowing);
  const gone =
    !state.messages.length ||
    (!above && atLatest(state) && (isFollowing || toBottom(stream) <= 1));
  // It goes once they are there: the keyboard stays with the messages it led to.
  if (gone && button === document.activeElement) stream.focus({ preventScroll: true });
  button.hidden = gone;
  const text =
    above || unreadBelowRow(stream, state, readPos)
      ? globalThis.t.text("workbench.discussion.unread-count", { count: unreadMessages(state, readPos).length })
      : globalThis.t.text("workbench.discussion.back-latest");
  if (button.textContent !== text) button.textContent = text;
}

export function unreadSpanHeight(stream: HTMLElement, state: DiscussionState, readPos: number): number {
  const first = unreadMessages(state, readPos)[0],
    row = first && rowOf(stream, first.id);
  if (!row) return 0;
  return stream.scrollHeight - stream.scrollTop - (row.getBoundingClientRect().top - stream.getBoundingClientRect().top);
}

export function landAtUnread(
  stream: HTMLElement,
  state: DiscussionState,
  readPos: number,
  owner: (stream: HTMLElement) => ScrollFollower | undefined,
): boolean {
  const first = unreadMessages(state, readPos)[0],
    row = first && rowOf(stream, first.id);
  if (!row) return false;
  const line = row.previousElementSibling?.matches("[data-discussion-unread]") ? row.previousElementSibling : row;
  const delta = line.getBoundingClientRect().top - stream.getBoundingClientRect().top - CONTEXT_PX;
  owner(stream)?.restore(Math.max(0, stream.scrollTop + delta));
  return true;
}

const highlights = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
function highlightMessage(row: HTMLElement): void {
  clearTimeout(highlights.get(row));
  row.dataset.highlight = "true";
  highlights.set(row, setTimeout(() => {
    delete row.dataset.highlight;
  }, 1800));
}

/** Place the stream at a search hit, a saved place, the first unread message, or the newest end. */
export function placeInStream(
  stream: HTMLElement,
  state: DiscussionState,
  readPos: number,
  found: string,
  toEnd: boolean,
  here: Place | null,
  owner: (stream: HTMLElement) => ScrollFollower | undefined,
  following: (stream: HTMLElement) => boolean,
  put: (stream: HTMLElement, place: Place) => boolean,
): readonly [scrollTop: number, nextHere: Place | null] {
  const row = found && rowOf(stream, found),
    back = !row && !toEnd && here && put(stream, here) ? here : null;
  if (row) {
    // Highlighting expands a compact message. Count only what still fits once it has its full height.
    highlightMessage(row);
    owner(stream)?.release();
    row.scrollIntoView({ block: "center" });
  } else if (back) owner(stream)?.release();
  else if (toEnd || !landAtUnread(stream, state, readPos, owner)) {
    owner(stream)?.resume();
    stream.scrollTop = stream.scrollHeight;
  }
  // The end of a stretch of history can stop short of the place: the view is taller until the button to the latest is back under it.
  return [stream.scrollTop, back ?? (following(stream) ? null : measurePlace(stream, state))];
}

function isRowCovered(row: HTMLElement, stream: HTMLElement, top: number): boolean {
  const box = row.getBoundingClientRect(),
    hit = document.elementFromPoint(box.left + box.width / 2, Math.max(box.bottom - 2, top + 1));
  return !hit || !stream.contains(hit);
}

export function isRowShowing(stream: HTMLElement, id: string): boolean {
  const row = rowOf(stream, id);
  if (!row) return false;
  const view = stream.getBoundingClientRect(),
    bottom = row.getBoundingClientRect().bottom;
  return bottom > view.top && bottom <= view.bottom + 1 && !isRowCovered(row, stream, view.top);
}

export function scanVisibleUnread(
  stream: HTMLElement,
  state: DiscussionState,
  readPos: number,
  found: string,
  toEnd: boolean,
  isFollowing: boolean,
): readonly [covered: boolean, message: ImMessage | undefined, atEnd: boolean, missed: boolean] {
  const rows = rowsOf(stream),
    view = stream.getBoundingClientRect(),
    first = firstBelow(rows, view.top);
  let last = first - 1;
  let covered = false;
  while (last + 1 < rows.length && rows[last + 1]!.getBoundingClientRect().bottom <= view.bottom + 1) {
    covered = state.messages[last + 1]!.sequence > readPos && isRowCovered(rows[last + 1]!, stream, view.top);
    if (covered) break;
    last++;
  }
  const message = state.messages[last],
    atEnd = !found && atLatest(state) && last === rows.length - 1;
  // Going to the end reads everything. Merely having the last message in view, after a search hit, does not.
  const went = atEnd && (toEnd || isFollowing);
  let missed = false;
  if (message && message.sequence > readPos && !went) {
    const idx = state.messages.findIndex((item) => item.sequence > readPos && othersMessage(state, item));
    missed = (idx >= 0 && idx < first) || (state.older && state.messages[0]!.sequence > readPos);
  }
  return [covered, message, atEnd, missed];
}

// A card, an image or a translation changes a row's height after it was drawn. The browser's own anchoring is off here
// (this module owns every shift, see `micro-rules.ts`), so the line being read is put back before the frame is shown.
export function createViewportObservers(
  onRowResize: (opened: Set<Element>) => void,
  onVisibility: () => void,
  onUncover: () => void,
): readonly [observeRows: (stream: HTMLElement | null) => void, bindStream: (stream: HTMLElement, latest: HTMLElement | null, onResize: () => void, onLatest: () => void) => void] {
  const measured = new WeakSet<HTMLElement>(),
    widths = new WeakMap<Element, number>();
  const sizes = new ResizeObserver((entries) => {
    // A row that changed width was laid out again, by a dragged edge say. Nobody opened anything in it.
    const opened = new Set<Element>();
    for (const { target, contentRect } of entries) {
      if (widths.get(target) === contentRect.width) opened.add(target);
      widths.set(target, contentRect.width);
    }
    onRowResize(opened);
  });
  document.addEventListener("visibilitychange", onVisibility);
  for (const type of ["pointerup", "keyup", "transitionend", "animationend"])
    document.addEventListener(type, onUncover, { capture: true, passive: true });

  return [
    (stream) => {
      for (const row of stream ? rowsOf(stream) : [])
        if (!measured.has(row)) {
          measured.add(row);
          sizes.observe(row);
        }
    },
    (stream, latest, onResize, onLatest) => {
      // Showing, hiding and resizing all arrive here, after the layout that caused them.
      new ResizeObserver(onResize).observe(stream);
      latest?.addEventListener("click", onLatest);
    },
  ];
}

export function handleLatestClick(
  stream: HTMLElement,
  state: DiscussionState,
  readPos: number,
  isFollowing: boolean,
  markUnread: () => number | null,
  owner: (stream: HTMLElement) => ScrollFollower | undefined,
  end: () => void,
  openLatest: () => void,
): void {
  if (state.back.length) {
    end();
    openLatest();
  } else if (unreadAbove(stream, state, readPos, isFollowing) || unreadApart(stream, state, readPos)) {
    drawUnreadDivider(stream, state, markUnread());
    landAtUnread(stream, state, readPos, owner);
  } else end();
}

export function adjustForRowResize(
  shown: HTMLElement,
  state: DiscussionState,
  opened: Set<Element>,
  isFollowing: boolean,
  here: Place | null,
  owner: (stream: HTMLElement) => ScrollFollower | undefined,
  put: (stream: HTMLElement, place: Place) => boolean,
  setHere: (place: Place | null) => void,
): void {
  const view = shown.getBoundingClientRect(),
    row = document.activeElement?.closest<HTMLElement>("[data-message]"),
    box = row && shown.contains(row) ? row.getBoundingClientRect() : null,
    focused = box && box.bottom > view.top && box.top < view.bottom;
  if (isFollowing) {
    // Opening a card at the end is reading that card, not waiting for what comes after it.
    if (focused && opened.has(row!)) {
      owner(shown)?.release();
      setHere(measurePlace(shown, state));
    } else if (document.visibilityState !== "hidden") owner(shown)?.pin();
  }
  // While a row in view has the focus, the card that grows keeps that row in place itself (`project-position.ts`).
  else if (here && (!focused || !opened.size)) put(shown, here);
}
