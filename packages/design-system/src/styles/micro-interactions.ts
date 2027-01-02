import { disclosureHeight } from "@molis-ai/molis-work-plugin-sdk/ui";
import { FIELD_FIT_STYLES, FOLLOW_STYLES, MEDIA_ZOOM_STYLES, naturalFold, OVERFLOW_FADE_SAMPLES, OVERFLOW_FADE_WIDTH, SHOW_MORE_STYLES, STREAM_TEXT_STYLES } from "../micro-rules.js";
import { FIELD_FOCUS_FORCED_COLORS } from "./controls.js";

/** The faces of a copy button (`browser/copy-feedback.ts`): one grid cell, so success and failure never change its width;
 * the result fades in and back over the fast clock. The result is read out through an `.mw-sr-only` status region. */
export const COPY_FEEDBACK_STYLES = `.mw-copy{display:inline-grid;place-items:center}.mw-copy>*{grid-area:1/1;display:inline-flex;align-items:center;gap:inherit;transition:opacity var(--dur-hover) var(--ease-quint),visibility var(--dur-hover)}.mw-copy:not([data-copy=done])>[data-copy-face=done],.mw-copy:not([data-copy=failed])>[data-copy-face=failed],.mw-copy[data-copy]>[data-copy-face=idle]{opacity:0;visibility:hidden}.mw-copy>[data-copy-face=failed]{color:var(--red)}@media (prefers-reduced-motion:reduce){.mw-copy>*{transition:none}}`;

/** The page's one tooltip (`browser/tip.ts`), drawn once in the page so scrolling columns cannot clip it. Every page that runs its client is given these, a plugin's
 * frame too: without them its words stand at the foot of the page and make it longer. */
export const TIP_STYLES = `
  .craft-tip {
    position: fixed; z-index: 2147483000; left: 0; top: 0; pointer-events: none;
    padding: 4px 8px; border-radius: 6px; background: var(--tip-bg); color: var(--tip-ink);
    font-size: 11px; font-weight: 500; line-height: 16px; white-space: nowrap; letter-spacing: 0;
    box-shadow: var(--lift-1);
    opacity: 0; transform: translate(var(--tip-x, 0), var(--tip-y, 0)) translateY(4px); transform-origin: bottom center;
    transition: opacity var(--dur-press) var(--ease-quint), transform var(--dur-press) var(--ease-quint);
  }
  .craft-tip[data-shown] { opacity: 1; transform: translate(var(--tip-x, 0), var(--tip-y, 0)); }
  .craft-tip[data-cut] { width: max-content; max-width: min(420px, calc(100vw - 12px)); white-space: pre-wrap; overflow-wrap: anywhere;
    /* A name is read whole here; a page of text is read where it is opened. Padding would show the tops of the line after the last. */
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 12; overflow: hidden;
    padding-bottom: 0; border-bottom: 4px solid var(--tip-bg); }
  .craft-tip kbd { margin-left: 8px; padding: 0 4px; border-radius: 4px; background: color-mix(in srgb, var(--tip-ink) 16%, transparent); color: inherit; font: inherit; font-size: 11px; opacity: .8; }
  @media (prefers-reduced-motion: reduce) { .craft-tip { transition: none; } }
`;

/** The other folds with the shared chevron hold several children, so the one-row grid does not fit them. Where the engine
 * can animate to `auto` (`interpolate-size`), their content opens to its natural height on the same clock as the chevron
 * instead of snapping open under a turning chevron; elsewhere it opens at once, as before. */
const CHEVRON_FOLDS = ":is(.mw-disclosure,.form-disclosure:not(.mw-collapsible),.mw-object-row__fold)";
export const DISCLOSURE_STYLES = `${disclosureHeight(".mw-collapsible", ".mw-collapsible>.mw-collapsible__body")}.mw-collapsible>.mw-collapsible__body{padding:0 0 12px}${naturalFold(CHEVRON_FOLDS, `${CHEVRON_FOLDS}:not([open])`, "details")}`;

/** Live numbers (specs/visual-ui-experience VUX-42–VUX-45): a counter, elapsed time or position that changes while it is read
 * is `<span class="mw-num" data-num-ghost="<widest value of its range>">value</span>`: fixed-width digits, and the widest
 * value laid out once more under it with no height and no visibility. The box is as wide as the wider of the two in whichever
 * font is in effect, so 9 → 10, 59 秒 → 1 分 0 秒 or a font that loads or switches mid-count never moves the controls beside it,
 * and no script measures anything. The ghost is not text: copying, reading aloud and `textContent` see only the value. Past
 * the ghost's range the box grows once per extra digit; nothing is cut or shrunk. `[data-align=end]` right-aligns. */
export const NUMBER_STYLES = `.mw-num{display:inline-flex;flex-direction:column;font-variant-numeric:tabular-nums;white-space:nowrap}.mw-num[data-align=end]{align-items:flex-end}.mw-num::after{content:attr(data-num-ghost);height:0;overflow:hidden;visibility:hidden}`;

// One gradient for both sides: a side that has no more gets a zero-wide feather. The direction is a variable so the
// stops are written once for both writing directions.
const alpha = (a: number) => a === 0 ? "#0000" : a === 1 ? "#000" : `rgb(0 0 0/${String(a).replace(/^0/, "")})`;
const share = (p: number, side: string) => p === 1 ? `var(${side})` : `var(${side})*${String(p).replace(/^0/, "")}`;
const fromStart = OVERFLOW_FADE_SAMPLES.map(([p, a]) => `${alpha(a)} ${p === 0 ? "0" : p === 1 ? share(p, "--mw-fs") : `calc(${share(p, "--mw-fs")})`}`);
const fromEnd = [...OVERFLOW_FADE_SAMPLES].reverse().map(([p, a]) => `${alpha(a)} ${p === 0 ? "100%" : `calc(100% - ${share(p, "--mw-fe")})`}`);

export const OVERFLOW_FADE_STYLES = `[data-overflow-fade]{scroll-padding-inline:${OVERFLOW_FADE_WIDTH}px}[data-overflow-fade][data-more]{--mw-fs:0px;--mw-fe:0px;--mw-fd:to right;mask-image:linear-gradient(var(--mw-fd),${[...fromStart, ...fromEnd].join(",")})}[data-overflow-fade][data-more]:dir(rtl){--mw-fd:to left}[data-overflow-fade]:is([data-more=start],[data-more=both]){--mw-fs:${OVERFLOW_FADE_WIDTH}px}[data-overflow-fade]:is([data-more=end],[data-more=both]){--mw-fe:${OVERFLOW_FADE_WIDTH}px}@media (forced-colors:active){[data-overflow-fade][data-more]{mask-image:none}}`;

/** Micro-interactions, in the places where movement carries information.
 *
 * Borrowed from React Bits (reactbits.dev/c/micro) as behaviour, not as code: this product has no
 * React and no animation runtime, so each one is CSS driven by a few custom properties.
 *   Rubber Segment  → the segmented thumb travels and settles between slots.
 *   Glide Select    → the search highlight travels, so keyboard selection stays distinct from hover.
 *   Row Yield       → a list title gives way at the squeeze edge; Shelf also lets hover actions take width.
 * Everything degrades to the current static presentation when the client script does not run,
 * and `prefers-reduced-motion` removes the travel rather than merely shortening them.
 */

const SEGMENTED = ":is(.settings-segmented, .locale-switch, .mw-toggle-group)";
const SEGMENT_CURRENT = ':is([aria-current="true"], [aria-current="page"], [aria-pressed="true"], .is-current, .is-active)';

export const MICRO_INTERACTION_STYLES = `
  :root, body { --ease-settle: var(--ease-spring); }

  /* Contained focus sits last in the design-system tail so leftover outer rings cannot win. */
  body.immersive-workbench :focus-visible,
  body.settings-page :focus-visible,
  body.project-preferences-page :focus-visible {
    outline: var(--focus-stroke);
    outline-offset: var(--focus-stroke-inset);
  }
  body.immersive-workbench :is(a:not([class]), .mw-btn--link):focus-visible,
  body.settings-page :is(a:not([class]), .mw-btn--link):focus-visible {
    outline-offset: 2px;
  }

  /* Rubber Segment: one thumb travels between slots instead of a chip blinking on and off. */
  body ${SEGMENTED}[data-seg-thumb] { position: relative; }
  body ${SEGMENTED}[data-seg-thumb]::before {
    content: "";
    position: absolute;
    z-index: 0;
    top: 0;
    left: 0;
    width: var(--seg-w, 0px);
    height: var(--seg-h, 0px);
    transform: translate(var(--seg-x, 0px), var(--seg-y, 0px));
    border-radius: 6px;
    background: var(--nav-raised);
    box-shadow: var(--surface-shadow), inset 0 0 0 1px var(--hairline), inset 0 1px 0 var(--edge-highlight);
    pointer-events: none;
  }
  body ${SEGMENTED}[data-seg-thumb][data-seg-ready]::before {
    transition:
      transform 250ms var(--ease-quint);
  }
  body ${SEGMENTED}[data-seg-thumb] > :is(button, a) { position: relative; z-index: 1; }
  body ${SEGMENTED}[data-seg-thumb] > ${SEGMENT_CURRENT}{ background: transparent; box-shadow: none; }


  /* Glide Select: the keyboard selection is a travelling pill, so hover stops impersonating it. */
  body .global-search-body[data-search-glide] { position: relative; }
  body .global-search-body[data-search-glide]::before {
    content: "";
    position: absolute;
    z-index: 0;
    top: 0;
    left: 0;
    width: var(--hit-w, 0px);
    height: var(--hit-h, 0px);
    transform: translate(var(--hit-x, 0px), var(--hit-y, 0px));
    border-radius: 8px;
    background: var(--nav-active);
    pointer-events: none;
  }
  body .global-search-body[data-search-glide][data-search-ready]::before {
    transition: transform 130ms var(--ease-quint);
  }
  body .global-search-body[data-search-glide] .global-search-hit { position: relative; z-index: 1; }
  body.immersive-workbench .global-search-body[data-search-glide] .global-search-hit[aria-selected="true"],
  body.immersive-workbench .global-search-body[data-search-glide] .global-search-hit[aria-selected="true"]:hover { background: transparent; }
  body .global-search-body[data-search-glide] .global-search-hit:hover:not([aria-selected="true"]) { background: var(--nav-hover); }

  /* Row Yield: list hover is a 180ms tone step. Squeezed titles ellipsize in the title slot; do not mask the row, or trailing status gets cut. */
  body.immersive-workbench :is(.tree-entry, .mw-stage-entry, .mw-collection-fold > summary) {
    transition:
      background-color 130ms var(--ease-quint),
      color 130ms var(--ease-quint);
  }

  /* A writing surface opts out of the field ring: it answers focus with tone, not a box. */
  body.immersive-workbench [data-plain-field]:focus-visible,
  body [data-plain-field]:focus-visible, body [data-plain-field]:focus {
    outline: none;
    border-color: transparent;
    /* A pen line under the text, not a box around it — and it still clears 3:1 on its own. */
    box-shadow: inset 0 -1px 0 var(--control-ring);
    background: var(--nav-hover);
  }
  @media (forced-colors: active) {
    body.immersive-workbench [data-plain-field]:focus-visible,
    body [data-plain-field]:focus-visible {
      ${FIELD_FOCUS_FORCED_COLORS};
    }
  }

  /* A stage arrives once with the shared rise; menus grow from their control (keyframes: styles/motion.ts). */
  .plugin-stage-workspace.is-arriving,
  .is-arriving { animation: craft-rise var(--dur-arrive, 420ms) var(--ease-quint) both; }
  :is(.mw-menu, .mw-select-picker__menu):popover-open,
  .mw-select-picker__menu.is-open {
    animation: craft-drop var(--dur-move, 250ms) var(--ease-quint) both;
  }

  @media (prefers-reduced-motion: reduce) {
    body ${SEGMENTED}[data-seg-thumb][data-seg-ready]::before { transition: none; }
    body .global-search-body[data-search-glide][data-search-ready]::before { transition: none; }
    body.immersive-workbench :is(.tree-entry, .mw-stage-entry, .mw-collection-fold > summary, .mw-dir-row, .mw-dir-row-wrap) { transition: none; }
    .plugin-stage-workspace.is-arriving, .is-arriving,
    :is(.mw-menu, .mw-select-picker__menu):popover-open,
    .mw-select-picker__menu.is-open { animation: none; }
  }
${OVERFLOW_FADE_STYLES}${COPY_FEEDBACK_STYLES}${DISCLOSURE_STYLES}${NUMBER_STYLES}${FOLLOW_STYLES}${SHOW_MORE_STYLES}${MEDIA_ZOOM_STYLES}${STREAM_TEXT_STYLES}${FIELD_FIT_STYLES}`;

/** The travelling thumb is positioned inside the scrollable track, so visible deltas are not enough. */
export function segmentThumbOffsets(
  slot: { left: number; top: number; width: number; height: number },
  box: { left: number; top: number },
  borderLeft: number,
  borderTop: number,
  scrollLeft: number,
  scrollTop: number,
) {
  return {
    x: slot.left - box.left - borderLeft + scrollLeft,
    y: slot.top - box.top - borderTop + scrollTop,
    w: slot.width,
    h: slot.height,
  };
}

/** Measures the three travelling marks. Absent, every surface keeps its static presentation. A changed mark is measured in
 * the next frame, once however many changes a click made, not in the click itself. A segmented track is measured again when
 * its own box changes (a pane resized, a hidden track shown), its labels change (another language) or fonts finish loading
 * (VUX-22), so the thumb always sits on the real current option. */
export const MICRO_INTERACTION_CLIENT_SCRIPT = `
(() => {
  // Only value pickers need a measured thumb. Local views change the label itself.
  const SEGMENTED = ${JSON.stringify(SEGMENTED + ":not([data-view-switch])")};
  const SEGMENT_CURRENT = ${JSON.stringify(SEGMENT_CURRENT)};
  const segmentThumbOffsets = ${segmentThumbOffsets.toString()};
  const tracked = new WeakSet();

  const place = (host, values, readyFlag) => {
    for (const [name, value] of Object.entries(values)) host.style.setProperty(name, value + "px");
    requestAnimationFrame(() => host.setAttribute(readyFlag, ""));
  };

  const syncSegment = (track) => {
    const current = track.querySelector(":scope > " + SEGMENT_CURRENT);
    const box = track.getBoundingClientRect();
    const slot = current && current.getBoundingClientRect();
    if (!current || !slot.width || !box.width) { track.removeAttribute("data-seg-thumb"); track.style.removeProperty("--seg-tint"); return; }
    const tint = getComputedStyle(current).getPropertyValue("--plugin-tint").trim();
    if (tint) track.style.setProperty("--seg-tint", tint);
    else track.style.removeProperty("--seg-tint");
    const style = getComputedStyle(track);
    const offsets = segmentThumbOffsets(slot, box, parseFloat(style.borderLeftWidth) || 0, parseFloat(style.borderTopWidth) || 0, track.scrollLeft, track.scrollTop);
    place(track, {
      "--seg-x": offsets.x,
      "--seg-y": offsets.y,
      "--seg-w": offsets.w,
      "--seg-h": offsets.h,
    }, "data-seg-ready");
    track.setAttribute("data-seg-thumb", "");
  };

  /** The dialog is the stable node; its result list is rebuilt on every query. */
  const syncSearch = (dialog) => {
    const list = dialog.querySelector(".global-search-body");
    if (!list) return;
    const current = list.querySelector('.global-search-hit[aria-selected="true"]');
    const box = list.getBoundingClientRect();
    const slot = current && current.getBoundingClientRect();
    if (!current || !slot?.height || !box.height) { list.removeAttribute("data-search-glide"); return; }
    const style = getComputedStyle(list);
    place(list, {
      "--hit-x": slot.left - box.left - parseFloat(style.borderLeftWidth) + list.scrollLeft,
      "--hit-y": slot.top - box.top - parseFloat(style.borderTopWidth) + list.scrollTop,
      "--hit-w": slot.width,
      "--hit-h": slot.height,
    }, "data-search-ready");
    list.setAttribute("data-search-glide", "");
  };

  const pending = new Map();
  const flush = () => { for (const [node, sync] of pending) { pending.delete(node); sync(node); } };
  const request = (node, sync) => { if (!pending.size) requestAnimationFrame(flush); pending.set(node, sync); };
  const sized = typeof ResizeObserver === "function" ? new ResizeObserver((entries) => entries.forEach((entry) => request(entry.target, syncSegment))) : null;
  const watch = (node, sync, attributeFilter) => {
    if (tracked.has(node)) return;
    tracked.add(node);
    new MutationObserver(() => request(node, sync)).observe(node, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter });
    if (sync === syncSegment) sized?.observe(node);
    sync(node);
  };

  let queued = false;
  const scan = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      for (const track of document.querySelectorAll(SEGMENTED)) watch(track, syncSegment, ["aria-current", "aria-pressed", "aria-expanded", "class"]);
      for (const dialog of document.querySelectorAll(".global-search-dialog")) {
        // The same result can move or wrap without a new selection or a change to the list.
        if (!tracked.has(dialog)) watch(dialog, syncSearch, ["aria-selected", "open"]);
        else if (dialog.open) syncSearch(dialog);
      }
      for (const track of document.querySelectorAll(SEGMENTED + "[data-seg-thumb]")) syncSegment(track);
    });
  };

  /**
   * Creation modals commit from the keyboard: the platform's Enter-with-modifier submits the form. Not while an input method is
   * composing (Safari ends a composition with a keydown whose keyCode is 229 and isComposing already false), and not when a part of
   * the dialog (a composer) took the keys itself: one key press, one submit.
   */
  addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    const dialog = event.target instanceof Element && event.target.closest("dialog[open]");
    if (!dialog) return;
    const form = (event.target instanceof Element && event.target.closest("form")) || dialog.querySelector("form");
    if (!form) return;
    const enabledSubmit = (button) => button instanceof HTMLButtonElement && button.type === "submit" && !button.disabled && button.form === form;
    const focused = [document.activeElement, event.target].find((button) => enabledSubmit(button));
    const fallback = form.querySelector('button[type="submit"]:not(:disabled)');
    if (!fallback || fallback.form !== form) return;
    event.preventDefault();
    if (focused) form.requestSubmit(focused);
    else form.requestSubmit();
  });

  addEventListener("click", scan, true);
  addEventListener("focusin", scan, true);
  addEventListener("resize", scan);
  addEventListener("pageshow", scan);
  document.addEventListener("DOMContentLoaded", scan);
  document.fonts?.addEventListener?.("loadingdone", () => {
    for (const track of document.querySelectorAll(SEGMENTED)) if (tracked.has(track)) request(track, syncSegment);
    for (const dialog of document.querySelectorAll(".global-search-dialog[open]")) request(dialog, syncSearch);
  });
  scan();
})();
`;
