/// <reference lib="dom" />

/**
 * Floating geometry, scroll-following, press/IME guards, dialog dismissal, and motion helpers
 * bundled into the zero-import `@molis-ai/molis-work-plugin-sdk/browser` leaf.
 */
const MARGIN = 8;

export interface FloatingAnchor {
  left: number;
  top: number;
  bottom: number;
  right: number;
}

export interface FloatingSize {
  width: number;
  height: number;
}

export type FloatingMode = "below" | "above" | "beside";

const GAP = 8;
function clampTo(value: number, limit: number, length: number): number {
  return Math.round(Math.min(Math.max(MARGIN, value), Math.max(MARGIN, limit - length - MARGIN)));
}

/** Put a floating panel on the side that fits. A panel taller than the screen stays inside the margin. */
export function placeFloating(
  anchor: FloatingAnchor,
  size: FloatingSize,
  viewport: { width: number; height: number },
  mode: FloatingMode,
): { left: number; top: number } {
  return mode === "beside" ? placeBeside(anchor, size, viewport) : placeStacked(anchor, size, viewport, mode);
}

function placeBeside(anchor: FloatingAnchor, size: FloatingSize, viewport: { width: number; height: number }): { left: number; top: number } {
  const onRight = anchor.right + GAP;
  const onLeft = anchor.left - GAP - size.width;
  const left = pick(
    onRight,
    onLeft,
    onRight + size.width <= viewport.width - MARGIN,
    onLeft >= MARGIN,
    viewport.width - onRight,
    anchor.left - MARGIN,
  );
  const top = anchor.top + size.height <= viewport.height - MARGIN
    ? anchor.top
    : viewport.height - MARGIN - size.height;
  return { left: clampTo(left, viewport.width, size.width), top: clampTo(top, viewport.height, size.height) };
}

/** Above or below: the preferred side when it fits, else the other, else where there is more room. This part is the one the page programs carry. */
function placeStacked(anchor: FloatingAnchor, size: FloatingSize, viewport: { width: number; height: number }, mode: "above" | "below"): { left: number; top: number } {
  const below = anchor.bottom + GAP;
  const above = anchor.top - GAP - size.height;
  const top = mode === "above"
    ? pick(above, below, above >= MARGIN, below + size.height <= viewport.height - MARGIN, anchor.top - MARGIN, viewport.height - below)
    : pick(below, above, below + size.height <= viewport.height - MARGIN, above >= MARGIN, viewport.height - below, anchor.top - MARGIN);
  return { left: clampTo(anchor.left, viewport.width, size.width), top: clampTo(top, viewport.height, size.height) };
}

function pick(
  preferred: number,
  alternate: number,
  preferredFits: boolean,
  alternateFits: boolean,
  preferredRoom: number,
  alternateRoom: number,
): number {
  if (preferredFits) return preferred;
  if (alternateFits) return alternate;
  return preferredRoom >= alternateRoom ? preferred : alternate;
}

/** Scrolling inside a floating panel should not move that panel. Page scroll should. */
export function scrollShouldFollow(target: EventTarget | null, panel: Element | null): boolean {
  if (!panel || !target || typeof target !== "object" || typeof (target as Node).nodeType !== "number") return true;
  return !panel.contains(target as Node);
}

/**
 * Put a fixed overlay at viewport coordinates. Inside the workbench a pane can itself be the box fixed positioning is
 * measured from (it would shift the overlay by the pane's offset onto the text it belongs above): measure where it
 * landed and correct by the difference. The element must be shown when this runs.
 */
export function pinAt(el: HTMLElement, left: number, top: number): void {
  el.style.left = left + "px";
  el.style.top = top + "px";
  const box = el.getBoundingClientRect();
  const dx = Math.round(box.left - left), dy = Math.round(box.top - top);
  if (dx || dy) { el.style.left = left - dx + "px"; el.style.top = top - dy + "px"; }
}

/**
 * Place an overlay beside, above or below an anchor, inside the stage that contains it (the nearest `[data-floating-stage]`, or
 * the screen). It fits the stage but never grows past its own CSS cap, so a compact menu stays a compact scroller.
 */
export function placeOverlay(el: HTMLElement, anchor: FloatingAnchor, mode: FloatingMode, stage = "[data-floating-stage]"): void {
  const box0 = el.closest(stage)?.getBoundingClientRect();
  const left = Math.max(0, box0?.left ?? 0);
  const top = Math.max(0, box0?.top ?? 0);
  const width = Math.min(window.innerWidth, box0?.right ?? window.innerWidth) - left;
  const height = Math.min(window.innerHeight, box0?.bottom ?? window.innerHeight) - top;
  el.style.maxWidth = ""; el.style.maxHeight = "";
  const declared = getComputedStyle(el);
  const cap = (value: string) => { const px = parseFloat(value); return Number.isFinite(px) ? px : Infinity; };
  el.style.maxWidth = Math.max(0, Math.min(width - 16, cap(declared.maxWidth))) + "px";
  el.style.maxHeight = Math.max(0, Math.min(height - 16, cap(declared.maxHeight))) + "px";
  const box = el.getBoundingClientRect();
  const spot = placeFloating(
    { left: anchor.left - left, right: anchor.right - left, top: anchor.top - top, bottom: anchor.bottom - top },
    { width: box.width, height: box.height },
    { width, height },
    mode,
  );
  pinAt(el, left + spot.left, top + spot.top);
}

/** Run `run` whenever the page scrolls except inside `panel`; the returned function stops it. */
export function followScroll(panel: Element, run: () => void): () => void {
  const onScroll = (event: Event) => {
    if (!scrollShouldFollow(event.target, panel)) return;
    run();
  };
  document.addEventListener("scroll", onScroll, true);
  return () => document.removeEventListener("scroll", onScroll, true);
}

// For the page programs that carry these functions as source text (floating-source.ts): what `placeStacked` closes over.
export { GAP as FLOATING_GAP, MARGIN as FLOATING_MARGIN, clampTo, pick as pickSide, placeStacked };

/** The one input-method guard (UIC-05): a key pressed while a composition is open (Chinese, Japanese…) belongs to the IME. WebKit
 * reports the Enter that ends a composition with `isComposing` already false but keyCode 229, so both are read. Pages that send on
 * Enter read it through `composerKey`; some older key handlers still test the two fields themselves. */
export function composing(event: { isComposing?: boolean; keyCode?: number }): boolean {
  return event.isComposing === true || event.keyCode === 229;
}

export interface ImeGuardKeyEvent {
  readonly key?: string; readonly isComposing?: boolean; readonly keyCode?: number; readonly timeStamp?: number;
  readonly metaKey?: boolean; readonly ctrlKey?: boolean; readonly altKey?: boolean; readonly shiftKey?: boolean;
}

/** CJK IME composition & WebKit 500ms post-`compositionend` tail guard (CUI-03, Dec 63). */
export interface ImeGuard {
  active(): boolean;
  start(): void;
  ended(at?: number): void;
  reset(): void;
  bind(target: EventTarget, signal?: AbortSignal): () => void;
  /** True while composing, on WebKit keyCode 229 / `"Process"`, or within `tailMs` after `compositionend` for tail keys. */
  isActive(event?: ImeGuardKeyEvent): boolean;
  /** True for an unmodified Return within `tailMs` after `compositionend`; any other key ends the tail. */
  enter(event: ImeGuardKeyEvent): boolean;
  /** True for a trailing `insertParagraph`/`insertLineBreak` within `tailMs`; ignores `insertCompositionText`. */
  lineBreak(event: { readonly inputType?: string; readonly timeStamp?: number }): boolean;
}

/**
 * Holds back drawings that would move or replace what the person is pressing. The browser sends a click only when a press and its
 * release reach the same element: a control that has moved from under a still pointer, or whose node was drawn again, gets none,
 * and the press does nothing. Between the two, `settled` keeps a drawing until the press is over; a drawing that reads the current
 * state waits once, however often it is asked for. `tapMs` is how long a finger's or a pen's click may take to follow its release: one
 * that was held down, or slid away, brings none. Self-contained, as `createImeGuard` is.
 */
export function afterPress(inside: (target: Node) => boolean, signal?: AbortSignal, tapMs = 350): (draw: () => void) => void {
  const waiting = new Set<() => void>();
  let held = false, timer = 0;
  const flush = () => {
    held = false;
    const due = [...waiting];
    waiting.clear();
    if (!signal?.aborted) for (const draw of due) draw();
  };
  // A mouse's click follows the release at once, a finger's only after the page has had other turns. What it changes is drawn there
  // and then; what waited is drawn after it.
  const over = (event?: Event) => {
    clearTimeout(timer);
    if (!held && !waiting.size) return;
    timer = window.setTimeout(flush, event?.type === "pointerup" && (event as PointerEvent).pointerType !== "mouse" ? tapMs : 0);
  };
  window.addEventListener("pointerdown", event => {
    if (typeof event.button === "number" && event.button !== 0) return;
    clearTimeout(timer);
    const target = event.target;
    const select = (target instanceof Element ? target : target instanceof Node ? target.parentElement : null)?.closest("select");
    if (!select && target instanceof Node && inside(target)) held = true;
    else flush();
  }, { capture: true, signal });
  window.addEventListener("click", () => { held = false; over(); }, { capture: true, signal });
  for (const type of ["pointerup", "pointercancel", "contextmenu", "dragstart"]) window.addEventListener(type, over, { capture: true, signal });
  window.addEventListener("blur", event => { if (event.target === window) over(); }, { signal });
  if (typeof document !== "undefined" && document.addEventListener) document.addEventListener("visibilitychange", () => over(), { signal });
  return draw => {
    if (held) waiting.add(draw);
    else {
      waiting.delete(draw);
      draw();
    }
  };
}

/**
 * For a page that reads first and then decides what to draw: awaited between the two, it goes on once no press that `inside` holds is
 * under way (`afterPress`), or `signal` is over.
 */
export function pressOver(inside: (target: Node) => boolean, signal?: AbortSignal): () => Promise<void> {
  const settled = afterPress(inside, signal);
  return () => new Promise(resolve => {
    const over = () => { signal?.removeEventListener("abort", over); resolve(); };
    signal?.addEventListener("abort", over);
    if (signal?.aborted) over(); else settled(over);
  });
}

/** Self-contained CJK IME guard factory (zero outer references, safe to serialize via `.toString()`). */
export function createImeGuard(tailMs = 500): ImeGuard {
  let active = false, endedAt = -1;
  const stamp = (at?: number) => Number.isFinite(at) ? (at as number) : performance.now();
  const recent = (at?: number) => endedAt >= 0 && (at = stamp(at)) >= endedAt && at - endedAt < tailMs;
  const plain = (e: ImeGuardKeyEvent) => !e.metaKey && !e.ctrlKey && !e.altKey;
  const start = () => { active = true; endedAt = -1; };
  const reset = () => { active = false; endedAt = -1; };
  const ended = (at?: number) => { active = false; endedAt = stamp(at); };
  return {
    active: () => active, start, reset, ended,
    isActive(event): boolean {
      const e = event || {}, k = e.key;
      if (active || e.isComposing || e.keyCode === 229 || k === "Process") return true;
      if (plain(e) && (k == null || ["Enter", "Escape", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(k)) && recent(e.timeStamp)) return true;
      if (k != null && !["Shift", "Control", "Meta", "Alt", "CapsLock"].includes(k)) endedAt = -1;
      return false;
    },
    enter(event): boolean {
      if (event.key === "Enter" && plain(event) && !event.shiftKey && recent(event.timeStamp)) return true;
      endedAt = -1;
      return false;
    },
    lineBreak(event): boolean {
      const t = event.inputType;
      if (t === "insertCompositionText") return false;
      const stop = (t === "insertParagraph" || t === "insertLineBreak") && recent(event.timeStamp);
      endedAt = -1;
      return stop;
    },
    bind(target: EventTarget, signal?: AbortSignal): () => void {
      const events: readonly [string, EventListener][] = [["compositionstart", start], ["compositionend", (event: Event) => ended(event.timeStamp)], ["focusout", reset]];
      const toggle = (method: "addEventListener" | "removeEventListener", opts?: { signal?: AbortSignal }) => {
        if (target[method]) for (const [type, fn] of events) target[method](type, fn, opts);
      };
      toggle("addEventListener", signal ? { signal } : undefined);
      return () => toggle("removeEventListener");
    },
  };
}

/**
 * What a key does in a text area that sends (specs/unified-input-voice §10.5, user 2026-11-16; 2026-12-03 for every input): Enter
 * sends (a supplement while a turn runs), Shift+Enter breaks the line (the browser's own), nothing sends while an input method is
 * composing. ⌘/Ctrl+Enter sends too (on an empty field the bottom bar opens the conversation instead) and ⌘/Ctrl+Shift+Enter is
 * for the next turn (user 2026-11-18); nothing else is the input's (Esc closes its own menu, Tab moves focus). Interrupting has
 * no key. `submitKeys` false (a decision's reason) leaves every key to writing. The unified composer and a plugin's own input
 * (Issues) both read it, so no page keeps a second copy.
 */
export function composerKey(event: { key: string; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; isComposing?: boolean; keyCode?: number }, submitKeys = true): "send" | "after-run" | null {
  if (!submitKeys || composing(event) || event.key !== "Enter" || event.altKey) return null;
  if (event.metaKey || event.ctrlKey) return event.shiftKey ? "after-run" : "send";
  return event.shiftKey ? null : "send";
}

export interface DialogDismissOptions {
  readonly signal?: AbortSignal;
  /** Custom close handler; defaults to `dialog.close()` when open. */
  readonly onDismiss?: () => void;
  /** Whether clicking the dialog backdrop dismisses it (default `true`). Ignores drags that started inside the dialog. */
  readonly backdrop?: boolean;
  /** Element to restore focus to when the dialog closes (if still connected). */
  readonly restoreFocus?: HTMLElement | null;
}

/**
 * Lightweight opt-in `<dialog>` dismissal binding: intercepts `cancel` (Escape), optionally closes on backdrop click
 * (only when the press started on the backdrop itself), closes if `signal` aborts while open, and restores focus on close.
 * Returns a cleanup function that removes all listeners.
 */
export function bindDialogDismiss(dialog: HTMLDialogElement, options: DialogDismissOptions = {}): () => void {
  const { signal, onDismiss, backdrop = true, restoreFocus } = options;
  const dismiss = () => {
    if (onDismiss) onDismiss();
    else if (dialog.open) dialog.close();
  };
  const onCancel = (event: Event) => {
    event.preventDefault();
    dismiss();
  };
  let pointerTarget: EventTarget | null = null;
  const onPointerDown = (event: Event) => { pointerTarget = event.target; };
  const onClick = (event: Event) => {
    const startedOnBackdrop = pointerTarget === null || pointerTarget === dialog;
    pointerTarget = null;
    if (startedOnBackdrop && event.target === dialog) dismiss();
  };
  const onClose = () => {
    if (restoreFocus && restoreFocus.isConnected) restoreFocus.focus();
  };
  const onAbort = () => { if (dialog.open) dismiss(); };
  const listenerOpts = signal ? { signal } : undefined;
  dialog.addEventListener("cancel", onCancel, listenerOpts);
  if (backdrop) {
    dialog.addEventListener("pointerdown", onPointerDown, listenerOpts);
    dialog.addEventListener("click", onClick, listenerOpts);
  }
  if (restoreFocus) dialog.addEventListener("close", onClose, listenerOpts);
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  return () => {
    dialog.removeEventListener("cancel", onCancel);
    if (backdrop) {
      dialog.removeEventListener("pointerdown", onPointerDown);
      dialog.removeEventListener("click", onClick);
    }
    if (restoreFocus) dialog.removeEventListener("close", onClose);
    signal?.removeEventListener("abort", onAbort);
  };
}

/** A CSS time as milliseconds: `250ms`, `.25s` and a bare number of milliseconds; anything else is the fallback. */
export function durationMs(raw: string, fallback: number): number {
  const text = raw.trim().toLowerCase(), value = parseFloat(text);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return text.endsWith("ms") ? value : text.endsWith("s") ? value * 1000 : value;
}

/**
 * The page's motion tokens for script that animates (DESIGN.md Motion): curves are written once, in the design-system baseline, and a
 * page reads them. A duration comes back in milliseconds whichever way the stylesheet spells it: a plugin frame's sheet is minified,
 * so its `250ms` reads `.25s`.
 */
const motionToken = (name: string) => typeof document === "undefined" ? "" : getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export function motionCurve(name = "--ease-quint", fallback = "ease-out"): string { return motionToken(name) || fallback; }
export function motionDuration(name = "--dur-move", fallback = 250): number { return durationMs(motionToken(name), fallback); }

/** Whether the page or system asks for still transitions (`data-craft-still` or `prefers-reduced-motion: reduce`). */
export function isCraftStill(): boolean {
  if (typeof document !== "undefined" && document.documentElement?.hasAttribute("data-craft-still")) return true;
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Run `change` through `window.molisReflow` unless motion is still or the helper is absent. */
export function reflow(list: Element, change: () => void, options?: { readonly enter?: Keyframe[] }): void {
  const run = typeof window !== "undefined" ? window.molisReflow : undefined;
  if (run && !isCraftStill()) {
    if (options !== undefined) run(list, change, options);
    else run(list, change);
  } else {
    change();
  }
}

/** Let the current movement finish before the next redraw. A cancelled animation has finished moving too.
 * Keep the list responsive even if a descendant keeps animating past three moves. */
export async function waitForMotion(box: Element): Promise<void> {
  const motions = box.getAnimations({ subtree: true });
  if (!motions.length) return;
  const finished = Promise.allSettled(motions.map(motion => motion.finished));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>(resolve => { timer = setTimeout(resolve, motionDuration() * 3); });
  await Promise.race([finished, limit]);
  clearTimeout(timer);
}
