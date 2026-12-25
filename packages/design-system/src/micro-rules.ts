/** The button sits under the list at its own width, not stretched across it. */
export const SHOW_MORE_STYLES = `.mw-show-more{align-self:flex-start;justify-self:start}[data-mw-tucked]{display:none!important}`;

/** Copy Decay (specs/visual-ui-experience §feedback-lifecycle, VUX-19): how long a copy result stays on its button. Shared by
 * the page helper (`browser/copy-feedback.ts`) and the tests. */
export const COPY_DONE_HOLD_MS = 2500;
/** A failure stays longer than a success: it asks the person to do something. */
export const COPY_FAILED_HOLD_MS = 4000;

/** Semantic groups and their items: the runtime and keyboard audits use the same selectors. */
export const KEYBOARD_GROUP_ITEMS = {
  tablist: "[role=tab]", radiogroup: "[role=radio]", menu: "[role^=menuitem]", menubar: "[role^=menuitem]", listbox: "[role=option]",
  toolbar: "button, [role=button], [role=checkbox], [role=radio], [role=switch], a[href], select, input, [tabindex]",
} as const;
export const KEYBOARD_GROUP_SELECTOR = /* @__PURE__ */ (() => Object.keys(KEYBOARD_GROUP_ITEMS).map(role => `[role=${role}]`).join(","))();

/** Overflow fade (specs/visual-ui-experience §overflow-fade, VUX-27): the rule and the samples, shared by the stylesheet
 * (`styles/overflow-fade.ts`) and the sensor (`browser/overflow-fade.ts`).
 *
 * A horizontal scroller that hides its scrollbar (tab strips, chip rows, step rows) marks itself `data-overflow-fade`.
 * The sensor sets `data-more` to the inline sides that really have more (`start`, `end` or `both`) and removes it when
 * nothing overflows; the stylesheet then masks only those sides, over 28px with the eight alpha samples below. It is a
 * mask on the scroller, not a colour band over the page, so it works on every surface. Touching an edge clears that side;
 * a focused item scrolls clear of the feather; forced colours drop the mask and show the scrollbar instead.
 */

export const OVERFLOW_FADE_WIDTH = 28;
/** Alpha across the feather, from the edge (0) inward (1). Eight real samples, not a named number of steps. */
export const OVERFLOW_FADE_SAMPLES: readonly (readonly [number, number])[] = [[0, 0], [.15, .05], [.3, .15], [.45, .3], [.6, .5], [.75, .7], [.87, .85], [1, 1]];

/** Native details keep their content box during exit. A region uses a one-row grid as its instant
 * fallback, stays visible through the fade, and excludes its controls from focus as soon as it closes.
 * An empty status line stays in the accessibility tree so it can announce the result when filled. */
export function naturalFold(fold: string, closed: string, kind: "details" | "region" | "status" = "region"): string {
  const clock = "var(--dur-move) var(--ease-quint)";
  const motion = `block-size ${clock}`;
  const native = kind === "details";
  const box = native ? `${fold}::details-content` : fold;
  const shut = native ? `${closed}::details-content` : closed;
  let fallback = "";
  let openStyle = `overflow:clip;transition:${motion},content-visibility var(--dur-move) allow-discrete`;
  let closedStyle = "";
  if (!native) {
    const fade = `${motion},opacity ${clock}`;
    const show = kind === "region" ? ",visibility 0s" : "";
    const hide = kind === "region" ? `;visibility:hidden;interactivity:inert;transition:${fade},visibility 0s var(--dur-move)` : "";
    fallback = `${fold}{display:grid;grid-template-rows:1fr;transition:${fade}${show}}${closed}{grid-template-rows:0fr;opacity:0${hide}}`;
    openStyle = "";
    closedStyle = ";grid-template-rows:1fr";
  }
  return fallback
    + `@supports (interpolate-size:allow-keywords){${fold}{interpolate-size:allow-keywords}${box}{block-size:auto;${openStyle}}${shut}{block-size:0${closedStyle}}}`
    + `@media (prefers-reduced-motion:reduce){${box},${shut}{transition:none}}`;
}

/** Which inline sides have more, from the distance scrolled from the start and the scrollable range (CSS px, 1px rounding). */
export function overflowSides(scrolled: number, range: number) {
  if (range <= 1) return "";
  return scrolled <= 1 ? "end" : scrolled >= range - 1 ? "start" : "both";
}

/** Scroll ownership (specs/visual-ui-experience §scroll-ownership, VUX-26): the numbers the follower (`browser/scroll-follow.ts`)
 * and its tests share. */
/** Within this distance of the end a scroller counts as at the bottom: the current behaviour's 48px, one value everywhere. */
export const FOLLOW_NEAR_PX = 48;
/** For this long after a person's own scroll input the follower does not pin, so it never fights the hand. */
export const FOLLOW_COOLDOWN_MS = 150;
/** A scroll this soon after a person's input (wheel, touch, keys, scrollbar) is theirs; any other scroll is the page's own. */
export const FOLLOW_INPUT_WINDOW_MS = 700;

/** How far the end of the content is below the bottom of the view. */
export const followDistance = (box: { scrollHeight: number; scrollTop: number; clientHeight: number }) => box.scrollHeight - box.scrollTop - box.clientHeight;

/**
 * While following, the pin owns every shift, so the browser's own anchoring stands aside. Detached, one owner keeps the reading
 * place: the browser's anchoring, or, on a surface that compensates by hand (IM, Coding: a redraw, earlier pages, a restored
 * place), that compensation with `overflow-anchor: none` on its scroller, so a shift is never moved twice. A WebView without
 * scroll anchoring (WKWebView before Safari 27) relies on the hand.
 */
export const FOLLOW_STYLES = `[data-follow=following]{overflow-anchor:none}`;

/** Intrinsic sizing (specs/visual-ui-experience §composer-mentions, VUX-16): the rule shared by the stylesheet and the
 * fallback in `browser/field-fit.ts`.
 *
 * A text field that grows with what is written marks itself `data-fit`. Its height is `min(max(content, min), max)`: it
 * starts at its own min-height, grows line by line, falls back when lines are deleted, and past its max it scrolls inside
 * with the caret kept in view. The max is `--fit-max` (240px unless the field says) and never more than 40% of the frame it
 * sits in, so a narrow split or a short window is not eaten by the field. `field-sizing: content` does it where the engine
 * has it; elsewhere the fallback measures `scrollHeight` after putting the height down to its min, so the field also shrinks.
 * It starts at two lines and its padding (16px unless the field says), the multi-line sample's start. Styles have zero
 * specificity: a field's own min-height, padding or a smaller max set by its page wins.
 */
export const FIELD_FIT_MAX = 240;
/** The share of the frame's height a field may take at most. */
export const FIELD_FIT_ROOM = 0.4;

/** The field's height from its content height and its bounds (CSS px). */
export function fieldHeight(content: number, min: number, max: number) {
  return Math.min(Math.max(content, min), Math.max(min, max));
}

/** No grip on a field that sizes itself (over `.mw-textarea`'s), unless its page asks for one with a rule of its own. The
 * numbers are FIELD_FIT_MAX and FIELD_FIT_ROOM written out, so the fallback's bundle can leave the string behind. */
export const FIELD_FIT_STYLES = `textarea[data-fit]{resize:none}:where(textarea[data-fit]){field-sizing:content;overflow-y:auto;min-height:calc(2lh + 16px);max-height:min(var(--fit-max,240px),40vh)}`;

/**
 * Where fresh text starts in `text` when `from` characters of it were shown before: `from`, moved back to the start of the
 * grapheme it would cut, so a reveal never splits an emoji sequence, a surrogate pair or an accent from its base. Without a
 * segmenter it is `from` itself.
 */
export function freshStart(text: string, from: number, segments?: (text: string) => Iterable<{ index: number; segment: string }>): number {
  if (from <= 0 || from >= text.length || !segments) return Math.max(0, Math.min(from, text.length));
  // Only the graphemes around the boundary matter; a cluster is never longer than this in practice.
  const start = Math.max(0, from - 32);
  for (const { index, segment } of segments(text.slice(start, Math.min(text.length, from + 32)))) {
    const at = start + index;
    if (at <= from && from < at + segment.length) return at;
  }
  return from;
}

/**
 * A piece of fresh text eases in once on the reveal tokens (90 ms, out-cubic): opacity from 0 and a 2 px blur, the lighter
 * of the two compared on the component board (6 px is the upper bound and reads as a smear on CJK). Only `.mw-fresh` may
 * animate `filter`; reduced motion shows it at once. A reply written while it streamed wraps greedily: `balance` and
 * `pretty` may move earlier lines as text is added (WebKit lays out the whole paragraph), so they wait for the reply to be
 * opened again from history.
 */
export const STREAM_TEXT_STYLES = `[data-streamed] :is(h1,h2,h3,p,blockquote,li,figcaption){text-wrap:wrap}.mw-fresh{animation:mw-fresh var(--dur-reveal) var(--ease-reveal) both}@keyframes mw-fresh{from{opacity:0;filter:blur(2px)}}@media (prefers-reduced-motion:reduce){.mw-fresh{animation:none}}`;

/**
 * Where one axis of the image goes (specs/visual-ui-experience §media-affine): about the point looked at p, from the
 * translation t at scale `from` to `to`, t′ = p − (p − t)·(to / from); then held inside the viewport, an image smaller than
 * the viewport on this axis centred on it, a larger one never leaving a gap at either edge.
 */
export function mediaAxis(p: number, t: number, from: number, to: number, natural: number, view: number): number {
  const next = p - (p - t) * (to / from), content = natural * to;
  return content <= view ? (view - content) / 2 : Math.min(0, Math.max(view - content, next));
}

/**
 * The viewport clips; the image is placed by one transform from its top-left corner. A settle (a button, a double click, a
 * key) eases on the move token; following a finger or a wheel never eases. Reduced motion only jumps.
 */
export const MEDIA_ZOOM_STYLES = `.mw-media-zoom{position:relative;overflow:hidden;touch-action:none;cursor:zoom-in}.mw-media-zoom[data-zoom=zoomed]{cursor:grab}.mw-media-zoom.is-dragging{cursor:grabbing}.mw-media-zoom>img{position:absolute;left:0;top:0;max-width:none;max-height:none;transform-origin:0 0;user-select:none}.mw-media-zoom.is-settling>img{transition:transform var(--dur-move) var(--ease-quint)}@media (prefers-reduced-motion:reduce){.mw-media-zoom.is-settling>img{transition:none}}dialog.mw-dialog.mw-picture{width:min(960px,calc(100vw - 32px))}.mw-picture__view{height:min(70vh,720px);border-radius:var(--r-row);background:var(--wash)}`;

/** Feedback scripts may run before the page installs its language reader. */
export function readLocaleText(key: string, fallback: string): string {
  const reader = (globalThis as { t?: { text?: (k: string) => string } }).t?.text;
  if (typeof reader !== "function") {
    return fallback;
  }
  try {
    const value = reader(key);
    if (value && value !== key) {
      return value;
    }
  } catch {
    return fallback;
  }
  return fallback;
}

/** A project's own mark: its first letter on the unified accent tone (Decision 102 / 3C #12). */
export function projectMonogram(name: string, _id?: string): { initial: string } {
  const first = Array.from(name.trim())[0] ?? "·";
  return { initial: first.toLocaleUpperCase() };
}

/** Decorative: the accessible name stays on the control that carries it. */
export function renderProjectMonogram(name: string, id: string, escapeHtml: (value: string) => string, className = ""): string {
  const { initial } = projectMonogram(name, id);
  return `<span class="project-monogram${className ? ` ${className}` : ""}" aria-hidden="true">${escapeHtml(initial)}</span>`;
}

/**
 * A page program as the browser receives it. A program is written as a template string in the source, with its indentation, blank
 * lines and comment-only lines; none of that is worth sending to every page. Lines are only trimmed or dropped, never joined, so
 * every statement keeps its ending. A program with a multi-line string or template literal of its own must not go through this.
 */
export const compactScript = (source: string): string =>
  source.split("\n").map(line => line.trimStart()).filter(line => line && !line.startsWith("//")).join("\n");
