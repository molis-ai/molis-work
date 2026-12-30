import { INK_MS, LIVE_INK, MAX_GROUPS, inkRamp, inkStart, readyForInk, scheduleInk, wordEnds, type InkStart } from "../stream-ink.js";

/** Unwrap the very same Text. Moving a selected Text out of its span
 * collapses the selection, so restore its direction before normalizing. */
function finish(piece: HTMLElement) {
  const parent = piece.parentNode;
  if (!parent) return;
  const selection = piece.ownerDocument.getSelection();
  const anchor = selection?.anchorNode, focus = selection?.focusNode;
  if (selection && anchor && focus && (piece.contains(anchor) || piece.contains(focus))) {
    const { anchorOffset, focusOffset } = selection;
    piece.replaceWith(...piece.childNodes);
    if (anchor.isConnected && focus.isConnected) selection.setBaseAndExtent(anchor, anchorOffset, focus, focusOffset);
  } else piece.replaceWith(...piece.childNodes);
  parent.normalize();
}

type FrameVisibility = { frameShown: boolean; changes: EventTarget };
const FRAME_VISIBLE_KEY = Symbol.for("molis:frame-visible");
function frameVisibility(): FrameVisibility | null {
  if (typeof window === "undefined" || !window.parent || window.parent === window) return null;
  const host = window as unknown as Record<symbol, FrameVisibility | undefined>;
  if (!host[FRAME_VISIBLE_KEY]) {
    const state: FrameVisibility = { frameShown: true, changes: new EventTarget() };
    window.addEventListener("message", ({ source, origin, data }) => {
      if (source !== window.parent || (typeof location !== "undefined" && origin !== location.origin)
        || data?.type !== "molis:frame-visible" || typeof data.visible !== "boolean" || data.visible === state.frameShown) return;
      state.frameShown = data.visible;
      state.changes.dispatchEvent(new Event("change"));
    });
    host[FRAME_VISIBLE_KEY] = state;
  }
  return host[FRAME_VISIBLE_KEY]!;
}

type Piece = { span: HTMLElement; start: InkStart; received?: number; born?: number };
type Flow = { pieces: Piece[]; frame: number; last: number; previous: number; rate: number; settle: () => void };
const flows = new WeakMap<HTMLElement, Flow>();
let reduced: MediaQueryList | undefined;
export const canReveal = () => !document.hidden && (frameVisibility()?.frameShown ?? true)
  && !(reduced ??= matchMedia("(prefers-reduced-motion: reduce)")).matches;

export function hasInk(container: HTMLElement, parent: Node) {
  return flows.get(container)?.pieces.some(piece => piece.span.parentNode === parent);
}

/** Finish only the branch the Markdown patch is about to rewrite. */
export function finishInk(container: HTMLElement, target?: Node, direct = false) {
  const flow = flows.get(container);
  if (!flow) return;
  flow.pieces = flow.pieces.filter(({ span }) => {
    if (target && !(direct ? span.parentNode === target : target.contains(span))) return true;
    finish(span);
    return false;
  });
  if (!flow.pieces.length) {
    if (flow.frame) cancelAnimationFrame(flow.frame);
    document.removeEventListener("visibilitychange", flow.settle);
    frameVisibility()?.changes.removeEventListener("change", flow.settle);
    flows.delete(container);
  }
}

function wrap(text: Text, start: InkStart): Piece {
  const span = text.ownerDocument.createElement("span");
  span.className = "mw-fresh";
  span.style.opacity = "0";
  text.replaceWith(span);
  span.append(text);
  return { span, start };
}

/** Split at the first paint, after the owner has bound links, citations
 * and controls. Leave a selection made during that patch intact. */
function splitPending(flow: Flow, received: number) {
  const pieces: Piece[] = [];
  let room = MAX_GROUPS - flow.pieces.filter(piece => piece.born === undefined).length;
  for (const piece of flow.pieces) {
    const { span, start } = piece;
    if (!span.isConnected) continue;
    const child = span.firstChild;
    if (piece.received === undefined || !(child instanceof Text)) {
      pieces.push(piece);
      continue;
    }
    if (span.ownerDocument.getSelection()?.containsNode(span, true)) { finish(span); continue; }
    delete piece.received;
    pieces.push(piece);
    let at = 0, previous = span, text: Text = child;
    for (const end of wordEnds(text.data, room + 1).slice(0, -1)) {
      room--;
      const tail: Text = text.splitText(end - at);
      previous.after(tail);
      const part = wrap(tail, { ...start });
      pieces.push(part);
      text = tail;
      previous = part.span;
      at = end;
    }
  }
  flow.pieces = pieces;
  scheduleInk(pieces.filter(p => p.born === undefined).map(p => p.start), flow.last, received);
}

const alpha = (value: number) => "rgba(0,0,0," + value.toFixed(4) + ")";
const supportsMask = (style: CSSStyleDeclaration) => "maskImage" in style || "webkitMaskImage" in style;
function applyInk(span: HTMLElement, [left, mid, right]: [number, number, number], age: number) {
  if (supportsMask(span.style)) {
    const mask = "linear-gradient(to right," + alpha(left) + "," + alpha(mid) + "," + alpha(right) + ")";
    span.style.maskImage = mask;
    span.style.webkitMaskImage = mask;
    span.style.opacity = "1";
  } else span.style.opacity = String(mid);
  span.style.filter = "blur(calc(var(--mw-ink-blur, 1.8px) * " + ((1 - age / INK_MS) ** 3).toFixed(4) + "))";
}

function paint(container: HTMLElement, flow: Flow, time: number) {
  flow.frame = 0;
  if (!container.isConnected || !canReveal()) { finishInk(container); return; }
  const now = time * flow.rate;
  const received = flow.pieces.find(piece => piece.received !== undefined)?.received;
  if (received !== undefined) splitPending(flow, received);
  const frame = Math.max(0, now - flow.previous);
  flow.previous = now;
  const active: Piece[] = [], waiting: Piece[] = [];
  for (const piece of flow.pieces) {
    if (!piece.span.isConnected) continue;
    if (piece.born === undefined) {
      if (!readyForInk(piece.start, now, frame)) { waiting.push(piece); continue; }
      flow.last = piece.born = Math.min(now, piece.start.at);
    }
    if (now - piece.born >= INK_MS) finish(piece.span);
    else {
      if (active.length === LIVE_INK) finish(active.shift()!.span);
      active.push(piece);
    }
  }
  const ages = active.map(p => now - p.born!);
  const ramps = inkRamp(ages);
  active.forEach(({ span }, index) => applyInk(span, ramps[index]!, ages[index]!));
  flow.pieces = active.concat(waiting);
  if (flow.pieces.length) flow.frame = requestAnimationFrame(time => paint(container, flow, time));
  else finishInk(container);
}

export function startInk(container: HTMLElement, texts: Text[]) {
  let flow = flows.get(container);
  if (!flow) {
    // The motion specimen can slow its clock. Never measure layout to read the rate.
    const rate = container.style.getPropertyValue("--mw-ink-rate") === "0.25" ? 0.25 : 1;
    flow = { pieces: [], frame: 0, last: -Infinity, previous: performance.now() * rate, rate, settle: () => { if (!canReveal()) finishInk(container); } };
    flows.set(container, flow);
    document.addEventListener("visibilitychange", flow.settle);
    frameVisibility()?.changes.addEventListener("change", flow.settle);
  }
  const now = performance.now() * flow.rate;
  for (const text of texts) {
    const piece = wrap(text, inkStart(now));
    piece.received = now;
    flow.pieces.push(piece);
  }
  // If the transport outpaces the display, keep at most one burst waiting.
  while (flow.pieces.length > LIVE_INK + MAX_GROUPS) finish(flow.pieces.shift()!.span);
  if (!flow.frame) flow.frame = requestAnimationFrame(time => paint(container, flow, time));
}
