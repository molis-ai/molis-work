/// <reference lib="dom" />
import { UI_TRANSFER_LIMITS, type UiTransferLook, type UiTransferPoint, type UiTransferTone } from "@molis-ai/molis-work-contracts/platform/ui-transfer";
import { clipText, readTransferSource, type TransferSource } from "../transfer-snapshot.js";

/**
 * Spatial transfer (`molisCraft.transfer`, specs/archive/spatial-transfer §4.1): the thing that went lifts as it is, arcs toward where it
 * went while it gathers into a small token, and the place catches it. Three phases on the compositor only (`translate`, `scale`,
 * `opacity`, and the paper's `clip-path`), on the arrival clock and the quint curve. The flight is a picture drawn above the
 * page: it never moves, hides or changes the source or the place (the source only dims for a moment, an animation of its own
 * opacity that leaves its markup alone), takes no pointer and is hidden from assistive technology.
 *
 * Its feel is read where the flight starts, so a page can try other values on a part of itself: `--dur-arrive` (the base,
 * longer with distance up to `--dur-moment`), `--transfer-arc` (how high it arcs, as a share of the distance), `--transfer-token`
 * (the token's size) and, on the place, `--transfer-catch` (how far a small place springs).
 */
export interface TransferOptions {
  /** What the source looks like, where the element does not say it (or in place of an element). */
  readonly snapshot?: UiTransferLook;
  /** Where the source was pressed: a wide row gathers around it. */
  readonly point?: UiTransferPoint;
  /** How many went together; the flight carries `+N` for the others. */
  readonly count?: number;
  /** Transfers with the same key within `coalesceMs` fly as one. Defaults to the same source element and the same place. */
  readonly coalesceKey?: string;
  readonly tone?: UiTransferTone;
  /**
   * How the place answers, for a place that is not an element of this document (a point in a plugin's frame, which catches it
   * itself): called where the place would otherwise catch it, flown or not.
   */
  readonly arrive?: () => void;
}

/** A place that is only a box of this document's viewport (the shell's picture of a point inside a frame). */
export interface TransferPlace { getBoundingClientRect(): DOMRect }

/** A source that is not an element here: what the shell was told it looks like, in this document's viewport. */
export type TransferBox = Omit<TransferSource, "thumbnail"> & { readonly thumbnail?: CanvasImageSource };

export type Transfer = (from: Element | TransferBox | null, to: Element | TransferPlace | null, options?: TransferOptions) => void;

const RECOMMENDED = { arc: .2, token: 32 };
const SAMPLES = 24;

interface Flight { readonly at: number; count: number; readonly ghost: HTMLElement }

/** An element of this document or of a frame of it (`instanceof` fails across realms). */
const elementOf = (from: unknown): Element | null => typeof (from as Element | null)?.getBoundingClientRect === "function" ? from as Element : null;

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string) => Object.assign(document.createElement(tag), { className });

function iconOf(name: string | undefined): SVGSVGElement | null {
  const id = name && /^[a-z0-9-]{1,40}$/.test(name) && document.getElementById(`icon-${name}`) ? name : document.getElementById("icon-file") ? "file" : "";
  if (!id) return null;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#icon-${id}`);
  svg.setAttribute("aria-hidden", "true");
  svg.append(use);
  return svg;
}

/** The picture drawn to fill `width`×`height`, cropped to cover, at the screen's density. Nothing is read back from it. */
function pictureOf(source: CanvasImageSource, className: string, width: number, height: number): HTMLCanvasElement | null {
  const canvas = make("canvas", className);
  const ratio = Math.min(2, devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(width * ratio));
  canvas.height = Math.max(1, Math.round(height * ratio));
  const size = source as { width: number | SVGAnimatedLength; height: number | SVGAnimatedLength; naturalWidth?: number; naturalHeight?: number };
  const sw = size.naturalWidth || (typeof size.width === "number" ? size.width : 0), sh = size.naturalHeight || (typeof size.height === "number" ? size.height : 0);
  if (!sw || !sh) return null;
  const scale = Math.max(canvas.width / sw, canvas.height / sh);
  try {
    canvas.getContext("2d")?.drawImage(source, (sw - canvas.width / scale) / 2, (sh - canvas.height / scale) / 2, canvas.width / scale, canvas.height / scale, 0, 0, canvas.width, canvas.height);
  } catch {
    return null;
  }
  return canvas;
}

/**
 * The transfer for one document. `settle(to, tone)` is how the place catches what arrived (a small place springs, an open list
 * washes, the person's turn rings); a transfer that does not fly (reduced motion, a hidden page, no source, too many at once)
 * only settles.
 */
export function createTransfer(reduced: () => boolean, settle: (to: Element, tone?: UiTransferTone) => void): Transfer {
  const { coalesceMs, maxFlights, gatherAbove, gatherTo } = UI_TRANSFER_LIMITS;
  /* The flights a new one may join, by key; and every flight still on screen, which the limit counts. */
  const flights = new Map<string, Flight>();
  const active = new Set<Flight>();
  const ids = new WeakMap<object, number>();
  let idCount = 0;
  const idOf = (node: object) => ids.get(node) ?? (ids.set(node, ++idCount), idCount);
  const badge = (flight: Flight) => {
    flight.ghost.dataset.stack = String(Math.min(3, flight.count));
    flight.ghost.querySelector(".craft-transfer__count")!.textContent = flight.count > 1 ? `+${flight.count - 1}` : "";
  };

  return (from, to, options = {}) => {
    if (!to) return;
    const answer = () => options.arrive ? options.arrive() : settle(to as Element, options.tone);
    const target = to.getBoundingClientRect();
    if (!from || reduced() || document.visibilityState !== "visible" || (!target.width && !target.height)) return answer();
    /* A source that has gone (removed, hidden) or a box that is not one has nothing to fly from: the place still answers. */
    const element = elementOf(from), held = element ? element.closest("[data-mw-transfer-source]") ?? element : null;
    const source = element ? readTransferSource(element, options.point, options.snapshot) : { ...from as TransferBox, ...options.snapshot, ...(options.point ? { clickPoint: options.point } : {}) };
    const { rect } = source;
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || (!rect.width && !rect.height)) return answer();
    const many = Number.isFinite(options.count) ? Math.max(1, Math.floor(options.count!)) : 1;
    const key = options.coalesceKey ?? `${idOf(to)}|${held ? idOf(held) : `${Math.round(rect.x)},${Math.round(rect.y)}`}`;
    const now = performance.now();
    const joined = flights.get(key);
    if (joined && active.has(joined) && now - joined.at < coalesceMs) {
      joined.count += many;
      badge(joined);
      return;
    }
    if (active.size >= maxFlights) return answer();

    const tokens = getComputedStyle(element ?? document.documentElement);
    const read = (name: string, fallback: number) => {
      const value = tokens.getPropertyValue(name).trim(), number = parseFloat(value);
      return Number.isFinite(number) ? (value.endsWith("ms") || !value.endsWith("s") ? number : number * 1000) : fallback;
    };
    const base = read("--dur-arrive", 420), longest = Math.max(base, read("--dur-moment", 640));
    const arc = read("--transfer-arc", RECOMMENDED.arc), size = read("--transfer-token", RECOMMENDED.token);
    const ease = tokens.getPropertyValue("--ease-quint").trim() || "ease-out";

    /* ① The paper it starts as: the source itself, or around the pressed point a card no larger than gatherTo (D-3). */
    const wide = rect.width > gatherAbove.width || rect.height > gatherAbove.height;
    const width = Math.max(size, wide ? Math.min(rect.width, gatherTo.width) : rect.width);
    const height = Math.max(size, wide ? Math.min(rect.height, gatherTo.height) : rect.height);
    const point = source.clickPoint, pressed = point && Number.isFinite(point.x) && Number.isFinite(point.y) ? point : { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    /* A source smaller than the token is centred on itself. */
    const within = (value: number, low: number, high: number) => high < low ? (low + high) / 2 : Math.min(Math.max(value, low), high);
    const x0 = within(pressed.x - width / 2, rect.x, rect.x + rect.width - width) + width / 2;
    const y0 = within(pressed.y - height / 2, rect.y, rect.y + rect.height - height) + height / 2;
    /* A place wider than a token is caught near its start (an open list's first row), a small one at its middle. */
    const x1 = target.left + Math.min(target.width, 120) / 2, y1 = target.top + Math.min(target.height, 44) / 2;
    const distance = Math.hypot(x1 - x0, y1 - y0);
    if (![x0, y0, x1, y1, distance].every(Number.isFinite) || distance < 8) return answer();
    const duration = Math.min(longest, base * (1 + Math.min(.35, distance / 2600)));
    const lift = duration * .16, travel = duration - lift;

    const ghost = make("div", "craft-transfer");
    ghost.setAttribute("aria-hidden", "true");
    ghost.dataset.layout = source.layout;
    /* Only a word can become a variable name here; one the look does not define falls back to the default ink. */
    if (source.hue && /^[a-z]{1,12}$/.test(source.hue)) ghost.style.setProperty("--transfer-hue", `var(--hue-${source.hue})`);
    const lane = make("div", "craft-transfer__lane");
    Object.assign(lane.style, { width: `${width}px`, height: `${height}px` });
    const paper = make("div", "craft-transfer__paper");
    const card = make("div", "craft-transfer__card");
    const token = make("span", "craft-transfer__token");
    const words = make("span", "craft-transfer__words");
    words.append(Object.assign(make("b", ""), { textContent: clipText(source.title, UI_TRANSFER_LIMITS.titleChars) }));
    if (source.subtitle && source.layout !== "chip") words.append(Object.assign(make("small", ""), { textContent: clipText(source.subtitle, UI_TRANSFER_LIMITS.subtitleChars) }));
    const picture = source.thumbnail && (source.layout === "media"
      ? pictureOf(source.thumbnail, "craft-transfer__picture", width, Math.max(size, height - 40))
      : pictureOf(source.thumbnail, "craft-transfer__mark", 24, 24));
    const mark = picture || iconOf(source.icon);
    if (mark && !picture) mark.classList.add("craft-transfer__mark");
    if (mark) card.append(mark);
    card.append(words);
    const tokenMark = source.thumbnail ? pictureOf(source.thumbnail, "craft-transfer__face", size, size) : null;
    token.append(tokenMark || iconOf(source.icon) || "");
    Object.assign(token.style, { width: `${size}px`, height: `${size}px`, left: `${(width - size) / 2}px`, top: `${(height - size) / 2}px` });
    paper.append(card, token);
    const count = make("i", "craft-transfer__count mw-num");
    Object.assign(count.style, { left: `${(width + size) / 2 - 10}px`, top: `${(height - size) / 2 - 8}px` });
    lane.append(paper, count);
    ghost.append(lane);
    const flight: Flight = { at: now, count: many, ghost };
    badge(flight);
    flights.set(key, flight);
    active.add(flight);
    /* Above everything, in the shell's stage when the page has one (aria-hidden, takes no pointer). Only when a dialog is about (one
       open, or the source in one that may still be closing) is the stage, a manual popover, lifted into the top layer above it, and
       it leaves with its last flight: an open popover is what the shell reads as a layer in use (plugin-frame/parent.ts and others). */
    const stage = document.querySelector<HTMLElement>("body > .mw-transfer-stage");
    if (stage?.hasAttribute("popover") && typeof stage.showPopover === "function" && (document.querySelector("dialog[open]") || element?.closest("dialog"))) {
      try {
        if (stage.matches(":popover-open")) stage.hidePopover();
        stage.showPopover();
      } catch {
        /* ignore InvalidStateError if the stage is detached or transitioning */
      }
    }
    (stage ?? document.body).append(ghost);

    /* ② Thrown: across on the quint curve, while up and down is a parabola in time (rising above both ends by a share of the
       distance), so it comes down into the place at the end rather than drifting into it. */
    const rise = distance * arc / 2 + Math.abs(y1 - y0) / 4;
    const fall: Keyframe[] = [];
    for (let index = 0; index <= SAMPLES; index += 1) {
      const t = index / SAMPLES;
      fall.push({ translate: `0px ${y0 + (y1 - y0) * t - rise * 4 * t * (1 - t) - height / 2}px` });
    }
    const half = (value: number) => `${Math.max(0, value) / 2}px`;
    const { min, max } = UI_TRANSFER_LIMITS.radius;
    const radius = Math.min(max, Math.max(min, Number(source.radius) || max));
    const timing = (delay: number, span: number, easing = "linear"): KeyframeAnimationOptions => ({ delay, duration: span, easing, fill: "both" });
    const flying = [
      ghost.animate([{ translate: `${x0 - width / 2}px 0px` }, { translate: `${x1 - width / 2}px 0px` }], timing(lift, travel, ease)),
      lane.animate(fall, timing(lift, travel)),
      /* ① Lifted as it is. */
      paper.animate([{ transform: "none" }, { transform: "translateY(-4px) scale(1.025)" }], timing(0, lift, ease)),
      /* The paper gathers into the token on the way, its words giving way to the token's mark. */
      paper.animate([{ clipPath: `inset(0px round ${radius}px)` }, { clipPath: `inset(${half(height - size)} ${half(width - size)} round ${size / 2}px)` }], timing(lift, travel * .6)),
      card.animate([{ opacity: 1 }, { opacity: 0 }], timing(lift, travel * .4)),
      token.animate([{ opacity: 0 }, { opacity: 1 }], timing(lift + travel * .15, travel * .3)),
      count.animate([{ opacity: 0 }, { opacity: 1 }], timing(lift + travel * .4, travel * .2)),
      /* ③ Taken in: the last stretch shrinks it into the place. */
      lane.animate([{ scale: 1, opacity: 1 }, { scale: 1, opacity: 1, offset: .86 }, { scale: .3, opacity: 0 }], timing(0, duration)),
    ];
    /* The source breathes once while its picture leaves. */
    held?.animate?.([{ opacity: 1 }, { opacity: .6, offset: .3 }, { opacity: 1 }], { duration, easing: ease });
    setTimeout(answer, duration * .9);
    let fallback = 0;
    const done = () => {
      clearTimeout(fallback);
      flying.forEach((animation) => animation.cancel());
      ghost.remove();
      if (stage && !stage.childElementCount && stage.matches(":popover-open")) {
        try { stage.hidePopover(); } catch { /* ignore InvalidStateError */ }
      }
      active.delete(flight);
      if (flights.get(key) === flight) flights.delete(key);
    };
    flying[0]!.finished.then(done, done);
    /* A page whose frames stop (hidden, frozen) still lets the picture go. */
    fallback = window.setTimeout(done, duration * 2 + 1000);
  };
}

/**
 * The flight behind `molisCraft.transfer`, for the documents that draw flights: the workbench and the complete pages (its
 * place in `VISUAL_FOUNDATION_CLIENT_SCRIPT`). A plugin's frame and a side document load the craft layer without it, so there a
 * transfer only marks the place it reached; the shell draws flights above every frame.
 */
(globalThis as typeof globalThis & { __molisCraftTransferKernel?: typeof createTransfer }).__molisCraftTransferKernel = createTransfer;
