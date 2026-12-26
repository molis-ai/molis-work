/**
 * Spatial transfer (`molisCraft.transfer`, specs/archive/spatial-transfer/spec.md): when something goes from one place to another (onto
 * the Shelf, into the side column, into the input, to a background tab, to another plugin), the thing itself lifts, arcs and
 * gathers into a small token that the place it went to catches. It is presentation only: it carries no record, grants nothing
 * and changes no state, and a page that skips it loses only the picture.
 *
 * A caller never names a DOM node outside its own document: it names a semantic place (`UiTransferAnchor`) and the shell finds
 * where that place is on screen right now, falling back through what is visible (an open list, its folded icon, the tab, the
 * `＋`). A framed plugin describes its source with a `UiTransferVisualSnapshot`: plain text, a platform icon name and at most a
 * small raster picture, never markup or an address.
 */
import type { UiViewHue } from "./ui.js";

/** The places a transfer can go to (or, for `pull`, come from). The shell resolves each to what is on screen now. */
export const UI_TRANSFER_ANCHOR_KINDS = [
  "shelf",
  "side-panel",
  "plugin",
  "assistant-composer",
  "attention-stack",
  "background-tasks",
  "work-item",
  "project-switcher",
  "tab-strip",
  "plugin-launcher",
  "settings-entry",
  "anchor",
] as const;

export type UiTransferAnchorKind = (typeof UI_TRANSFER_ANCHOR_KINDS)[number];

export type UiTransferAnchor =
  /** The Shelf's list when it is open, else its icon in the bar. */
  | { readonly kind: "shelf" }
  /** The side column's view (`tab`) or a plugin's side view; the column's toggle when it is closed. */
  | { readonly kind: "side-panel"; readonly tab?: string; readonly plugin_key?: string }
  /** A plugin's visible pane (at `anchor_id` when it registered one), else its tab, else the `＋`. */
  | { readonly kind: "plugin"; readonly plugin_id: string; readonly surface?: string; readonly anchor_id?: string }
  /** The materials of the input that serves the focused pane, else the bottom input. */
  | { readonly kind: "assistant-composer" }
  /** What waits on the person (the transfer that ends there rings once, `tone: "ask"`). */
  | { readonly kind: "attention-stack" }
  /** Work going on in the background: the input's status circle and its list. */
  | { readonly kind: "background-tasks" }
  /** The open matter's contents in the side column, else the project's matters. */
  | { readonly kind: "work-item" }
  /** Where the person switches between their personal space and projects. */
  | { readonly kind: "project-switcher" }
  /** A tab on the strip (`tab_id`, or the newest for `surface`); `全部标签 N` when it is folded. */
  | { readonly kind: "tab-strip"; readonly tab_id?: string; readonly surface?: string }
  /** The way to pick or add a plugin. */
  | { readonly kind: "plugin-launcher" }
  /** The settings and memory entry (`section` names the settings page when one is open). */
  | { readonly kind: "settings-entry"; readonly section?: string }
  /** A point a page registered with `registerAnchor` (its own id, in its own document). */
  | { readonly kind: "anchor"; readonly id: string };

/** The paper the flight starts as: a card, a wide row (gathered at the pressed point), a picture, a chip or a text selection. */
export const UI_TRANSFER_LAYOUTS = ["card", "row", "media", "chip", "selection"] as const;

export type UiTransferLayout = (typeof UI_TRANSFER_LAYOUTS)[number];

/** A box in CSS pixels of the document that describes it (a frame's own viewport for a framed page). */
export interface UiTransferBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface UiTransferPoint {
  readonly x: number;
  readonly y: number;
}

/**
 * The shared numbers of the motion and of what a snapshot may carry. The shell clamps what a frame sends to them, and the
 * kernel draws within them.
 */
export const UI_TRANSFER_LIMITS = {
  /** A source larger than this (either side) gathers into a card around the pressed point before it flies (D-3). */
  gatherAbove: { width: 300, height: 180 },
  /** The width and the tallest a gathered card starts as. */
  gatherTo: { width: 290, height: 150 },
  /** Transfers to the same place from the same source within this window fly as one, with a count. */
  coalesceMs: 250,
  /** Flights on screen at once; one more settles at its place without flying. */
  maxFlights: 4,
  /** A snapshot's title and subtitle, in characters. */
  titleChars: 80,
  subtitleChars: 120,
  /** A snapshot's picture is at most this wide and tall, in pixels. */
  thumbnailPx: 160,
  /** A snapshot's corner radius is held to this range. */
  radius: { min: 6, max: 16 },
} as const;

/**
 * What a source looks like, in place of the source itself (a framed page cannot hand over a node). `rect` is in the
 * describing document's viewport; the shell adds the frame's offset and clips it to the frame. Text is plain text, shown as
 * text; `icon` is a platform icon name and an unknown one falls back to the default; `thumbnail` is a raster picture (an
 * `ImageBitmap` passed with the message) at most `UI_TRANSFER_LIMITS.thumbnailPx` on a side.
 */
export interface UiTransferVisualSnapshot<Bitmap = unknown> {
  readonly rect: UiTransferBox;
  /** Where the source was pressed: a wide row gathers around it. */
  readonly clickPoint?: UiTransferPoint;
  readonly radius?: number;
  readonly layout: UiTransferLayout;
  readonly title: string;
  readonly subtitle?: string;
  /** A platform icon name. The shell checks it against the icons the page carries; an unknown one shows the default. */
  readonly icon?: string;
  readonly hue?: UiViewHue;
  readonly thumbnail?: Bitmap;
}

/** The look of a snapshot a caller may name for a source it holds (the rest is read from the element). */
export type UiTransferLook = Partial<Pick<UiTransferVisualSnapshot, "layout" | "title" | "subtitle" | "icon" | "hue">>;

/** `ask`: the place it went is now the person's turn, and rings once when it lands (an approval, a question). */
export type UiTransferTone = "ask";

/** Something of this page went somewhere. */
export interface UiTransferSend<Element = unknown, Bitmap = unknown> {
  /**
   * The element in this page that went (the whole card or row: the one carrying `data-mw-transfer-source`, or this one), or,
   * for what has no element of its own (a text selection, a drop point), what it looks like and where.
   */
  readonly from: Element | UiTransferVisualSnapshot<Bitmap>;
  readonly to: UiTransferAnchor;
  /** What the source looks like, where the element does not say it. */
  readonly snapshot?: UiTransferLook;
  /** How many went together (a multi-selection): the flight carries `+N` for the others. */
  readonly count?: number;
  /** Transfers with the same key and place within `coalesceMs` fly as one. Defaults to the source and the place. */
  readonly coalesceKey?: string;
  readonly tone?: UiTransferTone;
}

/** Something came into this page from elsewhere (it is shown flying from that place to `to`). */
export interface UiTransferPull<Element = unknown, Bitmap = unknown> {
  readonly from: UiTransferAnchor;
  /** The element in this page where it arrived. */
  readonly to: Element;
  readonly snapshot: UiTransferLook & { readonly thumbnail?: Bitmap };
  readonly count?: number;
}

/**
 * A page's way to show a transfer. It returns at once and never fails: with reduced motion, an automated browser, a hidden page
 * or a place that is not on screen, the place just settles (or nothing shows). It is never the record of the change: the page
 * still says what it did in its own words.
 */
export interface UiPageTransfer<Element = unknown, Bitmap = unknown> {
  send(request: UiTransferSend<Element, Bitmap>): void;
  pull(request: UiTransferPull<Element, Bitmap>): void;
  /** Names a precise place in this page (`{ kind: "anchor", id }`, or a plugin's `anchor_id`); returns the release. */
  registerAnchor(id: string, element: Element): () => void;
}

/**
 * Something moved without a press on this page (the Assistant read from or wrote to a plugin, one plugin's output reached
 * another): where from and where to, for a page that shows both ends. Display only: it names places, never content, carries no
 * record and grants nothing, and a page, a replay or a reader that skips it loses only the picture. It travels on streams the
 * page already follows: a step of the conversation in front (`AssistantActivity.transfer_hint`) and the shell's event stream
 * (`transfer_hint` in shell-events.ts). A new approval or question that joins what waits on the person is
 * `{ to: { kind: "attention-stack" }, tone: "ask" }`.
 */
export interface UiTransferHint {
  readonly from: UiTransferAnchor;
  readonly to: UiTransferAnchor;
  readonly tone?: UiTransferTone;
}

/**
 * The page event `molis-work:transfer-animate` (dom-events.ts): a part of the Workbench page asks the shell's spatial transfer
 * (`spatial-transfer`, its one owner) to show something going to `to`. Sent at the moment the platform confirmed the change
 * (written, opened, attached), never before and never for a failure or a cancel.
 */
export interface UiTransferRequest<Element = unknown> {
  /**
   * What went: an element of this page, or what it looks like and where. Absent: what the person last pressed to start it, in
   * the page or in a plugin's frame (asked of that frame), within a few seconds; with nothing pressed, only the place answers.
   * A semantic place, for what no one pressed here (`UiTransferHint`): it flies from there as a chip with `snapshot`'s words.
   */
  readonly from?: Element | UiTransferVisualSnapshot | UiTransferAnchor;
  /** Where it went: a semantic place, or an element of this page. */
  readonly to: UiTransferAnchor | Element;
  readonly snapshot?: UiTransferLook;
  readonly count?: number;
  readonly coalesceKey?: string;
  readonly tone?: UiTransferTone;
}
