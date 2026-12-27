/// <reference lib="dom" />

import type { ActionRecovery } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginAgentWork } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PAGE_PRESS_HEADER, UiFailureSteps, UiPluginClientHost, UiRequestScope } from "@molis-ai/molis-work-contracts/platform/ui";

/**
 * Where a floating layer goes: beside, above or below what it belongs to, kept inside the screen or the stage the person is
 * working in. A leaf with no import and no use of Node, so a page bundle can take it by itself:
 * `@molis-ai/molis-work-plugin-sdk/browser`. The toolbar that sits next to a selection, the editor's own menus and the
 * popovers in a split pane all place themselves with these, in one way.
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

/**
 * A page's failure toast (`molisWorkRequest.toast`), in the same frame as its request and its own steps, so the diagnostic ID and the
 * next step the failure names stay on it. Made the first time a failure is shown, gone with `scope`; a cancelled call shows nothing.
 */
export function createFailureToast(root: HTMLElement, scope: { readonly signal: AbortSignal }) {
  let target: HTMLElement | undefined;
  return (error: unknown, fallback?: string, steps?: UiFailureSteps): void => {
    if (scope.signal.aborted || isAbort(error)) return;
    if (!target) {
      const toast = document.createElement("div");
      toast.className = "mw-toast mw-toast--host";
      toast.dataset.failureToast = "";
      toast.setAttribute("role", "status");
      root.append(toast);
      scope.signal.addEventListener("abort", () => toast.remove(), { once: true });
      target = toast;
    }
    molisWorkRequest.toast(target, error, fallback, { steps });
  };
}

export const statusOf = (error: unknown): number | undefined => (error as { status?: number } | null)?.status;
export const codeOf = (error: unknown): string | undefined => (error as { code?: string } | null)?.code;
/**
 * The next step a failure names (`UiRequestFailure.recovery`): branch on this, never on codes. A name the page has no branch for matches
 * none (as in the failure view), so this leaf needs no list of names and no import.
 */
export const stepOf = (error: unknown): ActionRecovery | null => {
  const step = (error as { recovery?: unknown } | null)?.recovery;
  return typeof step === "string" ? step as ActionRecovery : null;
};
export const isAbort = (error: unknown): boolean => (error as { name?: string } | null)?.name === "AbortError";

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

/** Bind the page's missing-element diagnostic once, then query required parts of its markup. */
export function requiredQuery(missing: (selector: string) => string) {
  return <T extends Element = HTMLElement>(root: ParentNode, selector: string): T => {
    const node = root.querySelector<T>(selector);
    if (!node) throw new Error(missing(selector));
    return node;
  };
}

/** A one-line cell whose full text is also its tooltip. */
export function textCell(className: string, text: string): HTMLSpanElement {
  const node = document.createElement("span");
  node.className = className;
  node.title = text;
  node.textContent = text;
  return node;
}

/**
 * Shows one folded run of a comparison (`renderDiff` with `fold_context`) and takes its opener away. A keyboard that was on the opener
 * goes on from the first line shown.
 */
export function revealDiffFold(rows: Element | null | undefined, fold: string): void {
  if (!rows) return;
  const opener = rows.querySelector(`[data-diff-unfold="${CSS.escape(fold)}"]`), shown = rows.querySelectorAll<HTMLElement>(`[data-diff-folded="${CSS.escape(fold)}"]`);
  const held = opener !== null && opener === opener.ownerDocument.activeElement;
  shown.forEach(row => { row.hidden = false; });
  opener?.closest("li")?.remove();
  if (!held || !shown[0]) return;
  shown[0].tabIndex = -1;
  shown[0].focus({ preventScroll: true });
}

/** Opens the folds of every comparison drawn in `root`, now or later. `onReveal` hears which one, for a page that redraws and opens it again. */
export function bindDiffFolds(root: Element, options: { readonly signal?: AbortSignal; onReveal?(fold: string): void } = {}): void {
  root.addEventListener("click", event => {
    const opener = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-diff-unfold]") : null, fold = opener?.dataset.diffUnfold;
    if (!opener || fold === undefined) return;
    revealDiffFold(opener.closest("ol"), fold);
    options.onReveal?.(fold);
  }, options.signal ? { signal: options.signal } : {});
}

/**
 * Puts `markup` into `target` only when it differs from what is there, and says whether it did. A repaint with nothing new keeps the
 * very nodes on screen, so a press under way when it lands still ends on the control it began on. The markup is compared as the page
 * writes it back (`data-x` reads back as `data-x=""`, `&quot;` in text as `"`), or a repaint would never look unchanged.
 */
export function setHtmlIfChanged(target: Element, markup: string): boolean {
  const next = target.ownerDocument.createElement("template"); next.innerHTML = markup;
  if (target.innerHTML === next.innerHTML) return false;
  target.replaceChildren(next.content);
  return true;
}

type PluginRequestHost = Pick<UiPluginClientHost, "pluginRoute"> & Partial<Pick<UiPluginClientHost, "route" | "readRefusal">>;

export type PluginRequestMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface PluginRequestOptions {
  fallback: string | ((method: PluginRequestMethod, path: string) => string);
  readonly codes?: Readonly<Record<string, () => string>>;
  readonly readRefusal?: boolean;
  readonly scope?: UiRequestScope;
  readonly project?: {
    id(): string;
    missing(): string;
    /** For routes that still declare a project field in both the query and the write body. */
    readonly includeInRequest?: boolean;
  };
}

/** The contract's header, spelled here because this entry imports nothing at run time. */
const PRESSED: typeof PAGE_PRESS_HEADER = "x-molis-work-press";

/**
 * Adapt a page's JSON request (`GET`/`POST`/`PUT`/`PATCH`/`DELETE`) to the Host request, preserving its failure object and cancellation.
 * `key` is the write's one-time key: give the same key when the same intent is sent again so a write whose reply was lost is refused as done.
 * `pressed`: this write is what the person has just pressed for. The workbench checks that they did, so that what a press may approve by itself
 * (`local_press` of `services.reviews`) runs at once; said without a press, it changes nothing.
 */
export function pluginRequest(host: PluginRequestHost, { fallback, codes: wordsByCode, readRefusal, scope, project }: PluginRequestOptions) {
  return async <T>(method: PluginRequestMethod, path: string, body?: Record<string, unknown>, signal?: AbortSignal, key?: string, pressed?: boolean): Promise<T> => {
    const projectId = project?.id();
    if (project && !projectId) throw new Error(project.missing());
    let url = host.route && path.startsWith("/api/") ? host.route(path) : host.pluginRoute(path);
    const wireProject = project?.includeInRequest ? projectId : undefined;
    if (wireProject) url += (url.includes("?") ? "&" : "?") + "project_id=" + encodeURIComponent(wireProject);
    const fields = method !== "GET" && body !== undefined ? (wireProject ? { ...body, project_id: wireProject } : body) : undefined;
    const fallbackText = typeof fallback === "function" ? fallback(method, path) : fallback;
    try {
      return await molisWorkRequest<T>(url, { method, body: fields, scope, signal, fallback: fallbackText, ...(key ? { key } : {}), ...(pressed ? { headers: { [PRESSED]: "1" } } : {}) });
    } catch (error) {
      if (error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string" && !isAbort(error)) {
        const code = codeOf(error), status = statusOf(error);
        const message = readRefusal && method === "GET" && status !== undefined ? host.readRefusal?.(status, code) : undefined;
        const translated = message || (code && wordsByCode && Object.hasOwn(wordsByCode, code) ? wordsByCode[code]?.() : undefined);
        if (translated) (error as { message: string }).message = translated;
      }
      throw error;
    }
  };
}

/** Native JSON read comparison: preserve toJSON and JSON.stringify's value rules.
 * Integer-shaped keys keep JavaScript's enumeration order; this is not signing text. */
export const jsonComparisonText = (value: unknown): string | undefined => JSON.stringify(value, (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(name => [name, (item as Record<string, unknown>)[name]])) : item);

/** Shared content vocabulary for server rendering and browser consumption. */
export const CONTENT_TAGS = /* @__PURE__ */ Object.freeze([
  "p", "br", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "ul", "ol", "li", "strong", "em",
  "del", "code", "pre", "hr", "a", "table", "thead", "tbody", "tr", "th", "td", "details", "summary", "sup", "sub", "kbd",
] as const);

export const NON_TEXT_TAGS = /* @__PURE__ */ Object.freeze([
  "script", "style", "textarea", "option", "xmp", "noscript", "template", "iframe", "object", "embed",
  "svg", "math", "form", "noembed", "noframes", "title", "plaintext",
] as const);

/** D0103: render returned content inertly; only presentation markup and explicit safe links survive. */
export function setContentHtml(target: Element, markup: string): void {
  const template = target.ownerDocument.createElement("template"); template.innerHTML = markup;
  const allowed = new Set<string>([...CONTENT_TAGS, ..."div span section header footer dl dt dd button mark svg use path line polyline rect circle".split(" ")]);
  const nonText = new Set<string>(NON_TEXT_TAGS.filter(tag => tag !== "svg"));
  const attrs = new Set("class title dir start aria-label aria-hidden role colspan rowspan align width height viewBox d fill stroke stroke-width stroke-linecap stroke-linejoin x y x1 y1 x2 y2 cx cy r points data-phase data-group data-kind data-mode data-sign data-path".split(" "));
  const elements = Array.from(template.content.querySelectorAll("*"));
  for (const element of elements) {
    const tag = element.localName;
    if (nonText.has(tag) || !["http://www.w3.org/1999/xhtml", "http://www.w3.org/2000/svg"].includes(element.namespaceURI ?? "")) { element.remove(); continue; }
    if (!allowed.has(tag)) { element.replaceWith(...Array.from(element.childNodes)); continue; }
    for (const attribute of Array.from(element.attributes)) {
      const { name, value } = attribute;
      if (name === "href" && tag === "use" && /^#icon-[a-z0-9-]+$/.test(value)) continue;
      if (name === "href" && tag === "a") {
        try { const url = new URL(value); if (url.protocol === "https:" || url.protocol === "http:") { element.setAttribute("href", url.href); continue; } }
        catch { /* A malformed or relative URL is not a content link. */ }
      }
      if (name === "open" && tag === "details") continue;
      if (name === "disabled" && tag === "button") continue;
      if (name === "style" && tag === "ol" && /^--diff-digits:\d{1,2}$/.test(value)) continue;
      if (["data-change-index", "data-diff-folded", "data-diff-unfold", "data-line"].includes(name) && /^\d{1,6}$/.test(value)) continue;
      // A citation's marker and the words it supports (ui/citations.ts): numbers and an empty flag only.
      if (["data-source-index", "data-source-line"].includes(name) && tag === "button" && /^\d{1,6}$/.test(value)) continue;
      if (name === "data-mw-claim" && tag === "span" && value === "") continue;
      if (name === "data-line-side" && ["before", "after"].includes(value)) continue;
      if (name === "data-action" && tag === "button" && value === "code.show-file") continue;
      if (name === "hidden" && tag === "li" && /^\d{1,6}$/.test(element.getAttribute("data-diff-folded") ?? "")) continue;
      if (["fill", "stroke"].includes(name) && !/^(?:none|currentColor|#[a-f0-9]{3,8})$/i.test(value)) { element.removeAttributeNode(attribute); continue; }
      if (!attrs.has(name) || attribute.namespaceURI !== null) element.removeAttributeNode(attribute);
    }
    if (tag === "button") element.setAttribute("type", "button");
    if (tag === "a") { element.setAttribute("target", "_blank"); element.setAttribute("rel", "noopener noreferrer"); }
  }
  target.replaceChildren(template.content);
}

/** The same boundary for a content fragment passed to a streaming or composite renderer. */
export function contentHtml(markup: string, ownerDocument: Document = document): string {
  const target = ownerDocument.createElement("div"); setContentHtml(target, markup); return target.innerHTML;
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

/**
 * Parent-issued, short-lived, single-use cross-frame interaction credentials (BLIND-22, C-05/C-08).
 *
 * Kept inline in `browser.ts` so the compiled `@molis-ai/molis-work-plugin-sdk/browser` entrypoint stays
 * self-contained with zero runtime imports for standalone browser evaluation.
 */
export const INTERACTION_CREDENTIAL_TTL_MS = 5_000;

/** Prefix for a single-use child claim token correlated with an in-flight authenticated `interaction-claim`. */
export const INTERACTION_CLAIM_PREFIX = "claim:";

export interface InteractionCredential {
  readonly token: string;
  readonly expiresAt: number;
  readonly claimId?: string;
}

export interface InteractionCredentialIssuerOptions {
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly randomToken?: () => string;
}

export interface InteractionCredentialIssuer {
  issue(options?: { readonly claimId?: string }): InteractionCredential;
  /** Bind a claim id onto an existing unbound active credential without extending its TTL or stockpiling. */
  bindClaim(claimId: string): InteractionCredential | null;
  consume(token: unknown): boolean;
  revokeAll(): void;
  hasActive(): boolean;
}

export interface InteractionCredentialWallet {
  receive(credential: InteractionCredential): void;
  /** Record a pending authenticated claim sent to the parent so same-tick actions correlate without FIFO races. */
  beginClaim(claimId: string, ttlMs?: number): void;
  take(): string | undefined;
  hasValid(): boolean;
  clear(): void;
}

function defaultInteractionToken(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function validClaimId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}

/** Parent-side issuer for one framed plugin view (holds at most one active single-use credential). */
export function createInteractionCredentialIssuer(options: InteractionCredentialIssuerOptions = {}): InteractionCredentialIssuer {
  const ttlMs = options.ttlMs ?? INTERACTION_CREDENTIAL_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const randomToken = options.randomToken ?? defaultInteractionToken;
  let current: InteractionCredential | null = null;

  const prune = (): void => {
    if (current && now() > current.expiresAt) current = null;
  };

  return {
    issue(issueOptions?: { readonly claimId?: string }): InteractionCredential {
      const claimId = validClaimId(issueOptions?.claimId) ? issueOptions.claimId : undefined;
      const issued: InteractionCredential = {
        token: randomToken(),
        expiresAt: now() + ttlMs,
        ...(claimId !== undefined ? { claimId } : {}),
      };
      current = issued;
      return issued;
    },
    bindClaim(claimId: string): InteractionCredential | null {
      prune();
      if (!current || current.claimId !== undefined || !validClaimId(claimId)) return null;
      current = { token: current.token, expiresAt: current.expiresAt, claimId };
      return current;
    },
    consume(token: unknown): boolean {
      prune();
      if (typeof token !== "string" || !token || token.length > 128 + INTERACTION_CLAIM_PREFIX.length) return false;
      if (!current) return false;
      if (token.startsWith(INTERACTION_CLAIM_PREFIX)) {
        const claimId = token.slice(INTERACTION_CLAIM_PREFIX.length);
        if (!validClaimId(claimId) || current.claimId !== claimId) return false;
      } else {
        if (token.length > 128 || current.token !== token) return false;
      }
      const valid = now() <= current.expiresAt;
      current = null;
      return valid;
    },
    revokeAll(): void {
      current = null;
    },
    hasActive(): boolean {
      prune();
      return current !== null;
    },
  };
}

/** Child-side closed-over credential holder (never exposed to untrusted plugin scripts). */
export function createInteractionCredentialWallet(options: { readonly now?: () => number; readonly ttlMs?: number } = {}): InteractionCredentialWallet {
  const now = options.now ?? (() => Date.now());
  const defaultTtlMs = options.ttlMs ?? INTERACTION_CREDENTIAL_TTL_MS;
  let held: InteractionCredential | null = null;
  let pendingClaim: { readonly claimId: string; readonly expiresAt: number } | null = null;
  const consumedClaims = new Set<string>();

  const prune = (): void => {
    const t = now();
    if (held && t > held.expiresAt) held = null;
    if (pendingClaim && t > pendingClaim.expiresAt) pendingClaim = null;
  };

  return {
    receive(credential: InteractionCredential): void {
      if (!credential || typeof credential.token !== "string" || !credential.token || credential.token.length > 128
        || typeof credential.expiresAt !== "number" || !Number.isFinite(credential.expiresAt)) return;
      if (validClaimId(credential.claimId) && consumedClaims.delete(credential.claimId)) {
        // The parent can first send this token on focus, then bind the same token to the claim we already spent.
        if (held?.token === credential.token) held = null;
        return;
      }
      if (now() > credential.expiresAt) {
        held = null;
        return;
      }
      // The answer to an earlier press, arriving after a later one claimed: the parent has replaced it by now.
      if (pendingClaim && validClaimId(credential.claimId) && credential.claimId !== pendingClaim.claimId) return;
      if (validClaimId(credential.claimId) && pendingClaim?.claimId === credential.claimId) {
        pendingClaim = null;
      }
      held = {
        token: credential.token,
        expiresAt: credential.expiresAt,
        ...(validClaimId(credential.claimId) ? { claimId: credential.claimId } : {}),
      };
    },
    beginClaim(claimId: string, ttlMs = defaultTtlMs): void {
      if (!validClaimId(claimId)) return;
      pendingClaim = { claimId, expiresAt: now() + ttlMs };
    },
    take(): string | undefined {
      prune();
      const token = held?.token;
      held = null;
      if (pendingClaim) {
        const { claimId } = pendingClaim;
        pendingClaim = null;
        consumedClaims.add(claimId);
        if (consumedClaims.size > 16) {
          const oldest = consumedClaims.values().next().value;
          if (oldest !== undefined) consumedClaims.delete(oldest);
        }
        return token ?? INTERACTION_CLAIM_PREFIX + claimId;
      }
      return token;
    },
    hasValid(): boolean {
      prune();
      return held !== null || pendingClaim !== null;
    },
    clear(): void {
      held = null;
      pendingClaim = null;
    },
  };
}

/** A CSS time as milliseconds: `250ms`, `.25s` and a bare number of milliseconds; anything else is the fallback. */
export function durationMs(raw: string, fallback: number): number {
  const text = raw.trim().toLowerCase(), value = parseFloat(text);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return text.endsWith("ms") ? value : text.endsWith("s") ? value * 1000 : value;
}

/** Target storage for safe browser storage helpers (`"local"`, `"session"`, or a custom `Storage`). */
export type BrowserStorage = Storage | "local" | "session" | null;
function resolveBrowserStorage(storage: BrowserStorage = "local"): Storage | null {
  try {
    if (storage === "local") return typeof localStorage === "undefined" ? null : localStorage;
    if (storage === "session") return typeof sessionStorage === "undefined" ? null : sessionStorage;
    return storage;
  } catch { return null; }
}
/** Read a string from Web Storage, returning `null` when unavailable or blocked. */
export function readStoredText(key: string, storage: BrowserStorage = "local"): string | null {
  try { return resolveBrowserStorage(storage)?.getItem(key) ?? null; } catch { return null; }
}
/** Write or remove (`value === null`) a string in Web Storage; returns `false` when unavailable or full. */
export function writeStoredText(key: string, value: string | null, storage: BrowserStorage = "local"): boolean {
  try {
    const target = resolveBrowserStorage(storage);
    if (!target) return false;
    if (value === null) target.removeItem(key);
    else target.setItem(key, value);
    return true;
  } catch { return false; }
}
/** Read and JSON-parse a value from Web Storage, returning `fallback` when absent, blocked, or invalid JSON. */
export function readStoredJson<T>(key: string, fallback: T, storage: BrowserStorage = "local"): T {
  const raw = readStoredText(key, storage);
  if (raw === null) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}
/** JSON-stringify and write a value to Web Storage; returns `false` when unavailable, full, or unserializable. */
export function writeStoredJson(key: string, value: unknown, storage: BrowserStorage = "local"): boolean {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? false : writeStoredText(key, serialized, storage);
  } catch { return false; }
}

/** Lexicographically compare two tuple keys using deterministic UTF-16 code unit order for strings. */
export function compareTupleKeys(left: readonly (string | number | null)[], right: readonly (string | number | null)[], descending = false): number {
  const sign = descending ? -1 : 1, length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const a = left[i]!, b = right[i]!;
    if (a === b) continue;
    if (a === null) return -1 * sign;
    if (b === null) return 1 * sign;
    return (typeof a === typeof b ? (a < b ? -1 : 1) : (typeof a < typeof b ? -1 : 1)) * sign;
  }
  return (left.length - right.length) * sign;
}

export interface DirectoryStateOptions<T, K = readonly [string, string]> {
  readonly pageSize: number;
  readonly idOf: (row: T) => string;
  readonly keyOf: (row: T) => K;
  readonly compare: (left: K, right: K) => number;
  readonly parseCursor?: (cursor: string) => K;
  readonly formatCursor?: (key: K) => string;
}
export interface DirectoryState<T> {
  records: T[]; depth: number; next: string | null;
  read(run: () => Promise<void>): Promise<void>;
  applyPage(page: { readonly items: readonly T[]; readonly next_cursor: string | null }, more: boolean): void;
  applyChanges(changes: ReadonlyMap<string, T | null>): void;
}
/** Serialized directory prefix state: merges paged loads and boundary-clipped incremental updates in order. */
export function createDirectoryState<T extends object, K = readonly [string, string]>(options: DirectoryStateOptions<T, K>): DirectoryState<T> {
  const { pageSize, idOf, keyOf, compare } = options;
  const parseCursor = options.parseCursor ?? ((cursor: string) => JSON.parse(cursor) as K);
  const formatCursor = options.formatCursor ?? ((key: K) => JSON.stringify(key));
  let pending = Promise.resolve();
  const state: DirectoryState<T> = {
    records: [], depth: pageSize, next: null,
    read(run) {
      const result = pending.then(run);
      pending = result.catch(() => {});
      return result;
    },
    applyPage(page, more) {
      if (more) {
        const byId = new Map(state.records.map(row => [idOf(row), row]));
        for (const row of page.items) byId.set(idOf(row), row);
        state.records = [...byId.values()].sort((a, b) => compare(keyOf(a), keyOf(b)));
        state.depth += pageSize;
      } else state.records = [...page.items];
      state.next = page.next_cursor;
    },
    applyChanges(changes) {
      const byId = new Map(state.records.map(row => [idOf(row), row]));
      const boundary = state.next === null ? null : parseCursor(state.next);
      for (const [id, row] of changes) {
        if (row && (!boundary || compare(keyOf(row), boundary) <= 0)) {
          const existing = byId.get(id);
          byId.set(id, existing ? { ...existing, ...row } : row);
        } else byId.delete(id);
      }
      state.records = [...byId.values()].sort((a, b) => compare(keyOf(a), keyOf(b)));
      if (state.records.length > state.depth) {
        state.records.length = state.depth;
        state.next = formatCursor(keyOf(state.records[state.depth - 1]!));
      }
    },
  };
  return state;
}

/** Status cell displaying a fixed version ordinal when positive, or an aria-hidden spacer otherwise. */
export function fixedVersionCell(ordinal: number | null | undefined, label: string, options?: { readonly tone?: "done" | "quiet" }): HTMLSpanElement {
  const node = document.createElement("span");
  node.className = "mw-status mw-status--plain mw-entry-status";
  if (ordinal && ordinal > 0) {
    node.dataset.mwState = "saved";
    node.classList.add(`mw-status--${options?.tone ?? "done"}`);
    node.textContent = label;
  } else node.setAttribute("aria-hidden", "true");
  return node;
}

/** Append a ghost load-more button that disables itself while loading and re-enables on error. */
export function appendMoreButton(container: HTMLElement, label: string, load: () => Promise<void>, onError: (error: unknown) => void, datasetKey?: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "mw-btn mw-btn--ghost";
  if (datasetKey) button.dataset[datasetKey] = "";
  button.textContent = label;
  button.addEventListener("click", () => {
    button.disabled = true;
    void load().catch(error => { button.disabled = false; onError(error); });
  });
  container.append(button);
  return button;
}

const escapeAttr = (value: string): string => value.replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[ch] ?? ch);
/** Sprite glyph markup (`#icon-<name>`) without pulling in the server `/ui` bundle. */
export function svgIcon(name: string, className = ""): string {
  return `<svg${className ? ` class="${escapeAttr(className)}"` : ""} aria-hidden="true"><use href="#icon-${escapeAttr(name)}"></use></svg>`;
}
/** Create an HTML element with optional `className` and `textContent`. */
export function createElement<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
/** Read a `Blob` or `File` as a `data:` URL string. */
export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}
/** Parse a 24-hour clock input (`9`, `930`, `9:30`, `09:30`, `9：30`, `9.30`) into `HH:MM`, or `null` when invalid. */
export function parseClockTime(text: string): string | null {
  const match = /^(\d{1,2})(?:[:：.]?(\d{2}))?$/u.exec(text.trim());
  if (!match) return null;
  const hours = Number(match[1]), minutes = Number(match[2] ?? 0);
  return hours < 24 && minutes < 60 ? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}` : null;
}

/** Opens the conversation that does a piece of the plugin's work (`open` of `services.agents.read`), on the person's own press: the Assistant's over the page, any other beside it. */
export function openAgentWork(host: Pick<UiPluginClientHost, "openBeside">, { surface, id }: NonNullable<PluginAgentWork["open"]>): void {
  if (surface === "assistant") document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: id } }));
  else host.openBeside(surface, id);
}
