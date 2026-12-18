import { UI_VIEW_HUES } from "@molis-ai/molis-work-contracts/platform/ui";
import { UI_TRANSFER_ANCHOR_KINDS, UI_TRANSFER_LAYOUTS, UI_TRANSFER_LIMITS, type UiTransferAnchor, type UiTransferBox, type UiTransferLayout, type UiTransferPoint, type UiTransferTone } from "@molis-ai/molis-work-contracts/platform/ui-transfer";
import type { FrameDown, FrameScope, FrameUp } from "./types.js";

/** A frame's source, checked, as a box of the shell's viewport: plain text, a known icon and hue, a small picture. */
export interface CheckedSource {
  readonly rect: UiTransferBox;
  readonly clickPoint?: UiTransferPoint;
  readonly radius?: number;
  readonly layout: UiTransferLayout;
  readonly title: string;
  readonly subtitle?: string;
  readonly icon?: string;
  readonly hue?: string;
  readonly thumbnail?: ImageBitmap;
}

/** What the shell's spatial transfer (shell/spatial-transfer.ts) may ask of one mounted frame. */
export interface TransferFrame {
  readonly frame: HTMLIFrameElement;
  readonly pluginId: string;
  /** Shown on screen now (a hidden tab's or folded block's frame is not). */
  visible(): boolean;
  /** What the person last pressed in it, within a few seconds, as a box of the shell; null when nothing or not in time. */
  source(): Promise<CheckedSource | null>;
  /** A place the page registered, as a box of the shell; null when it has none by that name. */
  anchor(id: string): Promise<UiTransferBox | null>;
  /** What flew to that place arrived: the page's own element catches it. */
  landed(id: string): void;
}

/** A frame's own transfer, checked; `to` is a place by name, or a box of the shell inside the frame (a pull). */
export interface FrameTransfer {
  readonly from: CheckedSource | UiTransferAnchor;
  readonly to: UiTransferAnchor | UiTransferBox;
  /** For a pull: what came looks like this (its box is where it lands). */
  readonly look?: CheckedSource;
  readonly count?: number;
  readonly coalesceKey?: string;
  readonly tone?: UiTransferTone;
  readonly arrive?: () => void;
}

/** The shell's side, published by shell/spatial-transfer.ts (the frame bridge is in another bundle of the same page). */
export interface SpatialTransferPort {
  frame(frame: TransferFrame): () => void;
  /** The person pressed something in this frame: what they start next starts there. */
  touched(frame: TransferFrame): void;
  show(request: FrameTransfer, origin: TransferFrame): void;
}

declare global {
  // eslint-disable-next-line no-var
  var molisSpatialTransfer: SpatialTransferPort | undefined;
}

const ANSWER_MS = 250;
const LONGEST_KEY = 120;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
const words = (value: unknown, chars: number) => typeof value === "string" ? Array.from(value.replace(/\s+/g, " ").trim()).slice(0, chars).join("") : "";

/** A place named by a frame: one of the twelve kinds, with short string fields only. */
export function checkAnchor(value: unknown): UiTransferAnchor | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const given = value as Record<string, unknown>;
  if (!(UI_TRANSFER_ANCHOR_KINDS as readonly unknown[]).includes(given.kind)) return null;
  const anchor: Record<string, string> = { kind: given.kind as string };
  for (const key of ["tab", "plugin_key", "plugin_id", "surface", "anchor_id", "tab_id", "section", "id"]) {
    const field = given[key];
    if (typeof field === "string" && field && field.length <= 200) anchor[key] = field;
  }
  if ((anchor.kind === "plugin" && !anchor.plugin_id) || (anchor.kind === "anchor" && !anchor.id)) return null;
  return anchor as unknown as UiTransferAnchor;
}

/** Where the frame's viewport is in the shell's, and the part of it on screen. */
function viewOf(frame: HTMLIFrameElement) {
  const box = frame.getBoundingClientRect();
  const left = box.left + frame.clientLeft, top = box.top + frame.clientTop;
  const right = Math.min(left + frame.clientWidth, innerWidth), bottom = Math.min(top + frame.clientHeight, innerHeight);
  return { left, top, shown: { x: Math.max(left, 0), y: Math.max(top, 0), right, bottom } };
}

/** A box in the frame's viewport moved into the shell's and cut to what of the frame is on screen; null when nothing is left. */
export function boxInFrame(value: unknown, frame: HTMLIFrameElement): UiTransferBox | null {
  if (!value || typeof value !== "object") return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  if (![x, y, width, height].every(finite) || (width as number) < 0 || (height as number) < 0) return null;
  const { left, top, shown } = viewOf(frame);
  const x0 = Math.max(left + (x as number), shown.x), y0 = Math.max(top + (y as number), shown.y);
  const x1 = Math.min(left + (x as number) + (width as number), shown.right), y1 = Math.min(top + (y as number) + (height as number), shown.bottom);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

/**
 * A frame's description of its source, checked (C-05, C-10): the box is moved into the shell and cut to the frame, the point
 * held inside it, the words are plain text cut to the limits, the icon a sprite name and the hue one of the view hues; the only
 * picture is a small `ImageBitmap`. Markup, addresses and anything else are dropped; a box outside the frame is refused.
 */
export function checkSource(value: unknown, frame: HTMLIFrameElement): CheckedSource | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const given = value as Record<string, unknown>;
  const rect = boxInFrame(given.rect, frame);
  const picture = typeof ImageBitmap === "function" && given.thumbnail instanceof ImageBitmap ? given.thumbnail : undefined;
  const side = UI_TRANSFER_LIMITS.thumbnailPx;
  const thumbnail = picture && picture.width <= side && picture.height <= side ? picture : (picture?.close(), undefined);
  if (!rect) { thumbnail?.close(); return null; }
  const { left, top } = viewOf(frame);
  const point = given.clickPoint as Record<string, unknown> | undefined;
  const clickPoint = point && finite(point.x) && finite(point.y)
    ? { x: clamp(left + point.x, rect.x, rect.x + rect.width), y: clamp(top + point.y, rect.y, rect.y + rect.height) } : undefined;
  const { min, max } = UI_TRANSFER_LIMITS.radius;
  const layout = (UI_TRANSFER_LAYOUTS as readonly unknown[]).includes(given.layout) ? given.layout as UiTransferLayout : "card";
  const subtitle = words(given.subtitle, UI_TRANSFER_LIMITS.subtitleChars);
  const icon = typeof given.icon === "string" && /^[a-z0-9-]{1,40}$/.test(given.icon) ? given.icon : undefined;
  const hue = (UI_VIEW_HUES as readonly unknown[]).includes(given.hue) ? given.hue as string : undefined;
  return {
    rect, layout, title: words(given.title, UI_TRANSFER_LIMITS.titleChars),
    ...(clickPoint ? { clickPoint } : {}),
    ...(finite(given.radius) ? { radius: clamp(given.radius, min, max) } : {}),
    ...(subtitle ? { subtitle } : {}), ...(icon ? { icon } : {}), ...(hue ? { hue } : {}), ...(thumbnail ? { thumbnail } : {}),
  };
}

const countOf = (value: unknown) => finite(value) ? clamp(Math.floor(value), 1, 999) : undefined;

/**
 * The shell's end of a frame's spatial transfer: it answers the shell's questions through the frame's port and hands what the
 * page sends, checked, to the shell's one owner. A page that is not on screen moves nothing.
 */
export function pageTransfer(port: MessagePort, scope: FrameScope, frame: HTMLIFrameElement, pluginId: string) {
  let next = 0;
  const asked = new Map<number, (value: unknown) => void>();
  const ask = <T>(message: FrameDown & { id: number }, read: (value: unknown) => T | null) => new Promise<T | null>((resolve) => {
    const timer = setTimeout(() => { asked.delete(message.id); resolve(null); }, ANSWER_MS);
    asked.set(message.id, (value) => { clearTimeout(timer); resolve(read(value)); });
    port.postMessage(message);
  });
  const self: TransferFrame = {
    frame, pluginId,
    visible: () => scope.alive && scope.visible && frame.isConnected && frame.getClientRects().length > 0,
    source: () => self.visible() ? ask({ type: "transfer-source", id: ++next }, (value) => checkSource(value, frame)) : Promise.resolve(null),
    anchor: (id) => self.visible() ? ask({ type: "transfer-anchor", id: ++next, anchor: id }, (value) => boxInFrame(value, frame)) : Promise.resolve(null),
    landed: (id) => port.postMessage({ type: "transfer-landed", anchor: id } satisfies FrameDown),
  };
  const release = globalThis.molisSpatialTransfer?.frame(self);
  scope.own(() => { release?.(); for (const answer of asked.values()) answer(null); asked.clear(); });

  const key = (value: unknown) => typeof value === "string" && value && value.length <= LONGEST_KEY ? `${pluginId}:${value}` : undefined;
  const tone = (value: unknown) => value === "ask" ? "ask" as const : undefined;
  const receive = (message: FrameUp) => {
    if (message.type === "transfer-pressed") {
      if (self.visible()) globalThis.molisSpatialTransfer?.touched(self);
      return;
    }
    if (message.type === "transfer-source-result" || message.type === "transfer-anchor-result") {
      const answer = asked.get(message.id);
      asked.delete(message.id);
      const value = message.type === "transfer-source-result" ? message.snapshot : message.box;
      if (answer) answer(value);
      else (value as { thumbnail?: unknown } | null)?.thumbnail instanceof ImageBitmap && ((value as { thumbnail: ImageBitmap }).thumbnail.close());
      return;
    }
    const shell = globalThis.molisSpatialTransfer;
    if (message.type === "transfer-send") {
      const source = checkSource(message.snapshot, frame), to = checkAnchor(message.to);
      if (!source || !to || !shell || !self.visible()) return source?.thumbnail?.close();
      shell.show({ from: source, to, count: countOf(message.count), coalesceKey: key(message.coalesceKey), tone: tone(message.tone) }, self);
    } else if (message.type === "transfer-pull") {
      const from = checkAnchor(message.from), to = boxInFrame(message.to, frame);
      const look = checkSource({ ...(message.look && typeof message.look === "object" ? message.look : {}), rect: message.to, thumbnail: message.thumbnail }, frame);
      if (!from || !to || !look || !shell || !self.visible()) return look?.thumbnail?.close();
      const arrived = () => port.postMessage({ type: "transfer-arrived", id: message.id } satisfies FrameDown);
      shell.show({ from, to, look, count: countOf(message.count), arrive: arrived }, self);
    }
  };
  return receive;
}
