import { UI_VIEW_HUES } from "@molis-ai/molis-work-contracts/platform/ui";
import { UI_TRANSFER_ANCHOR_KINDS, UI_TRANSFER_LAYOUTS, UI_TRANSFER_LIMITS, type UiTransferAnchor, type UiTransferBox, type UiTransferLayout, type UiTransferPoint } from "@molis-ai/molis-work-contracts/platform/ui-transfer";

/**
 * What a framed page says about a spatial transfer, checked before the shell uses any of it (C-05, C-10). The page runs in an opaque
 * `srcdoc` frame; it describes, the shell decides: kept here, in the shell's own script, so the frames' shared script only relays.
 */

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

const LONGEST_KEY = 120;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
// Plain words only: controls that turn or hide text are left out, so a page cannot make the flight read otherwise than it shows.
const words = (value: unknown, chars: number) => typeof value === "string"
  ? Array.from(value.slice(0, chars * 8).replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, "").replace(/\s+/g, " ").trim()).slice(0, chars).join("") : "";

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

/** Where the frame's viewport is in the shell's (a pane that is being scaled draws it smaller), and the part of it on screen. */
function viewOf(frame: HTMLIFrameElement) {
  const box = frame.getBoundingClientRect(), scale = frame.offsetWidth ? box.width / frame.offsetWidth : 1;
  const left = box.left + frame.clientLeft * scale, top = box.top + frame.clientTop * scale;
  const right = Math.min(left + frame.clientWidth * scale, innerWidth), bottom = Math.min(top + frame.clientHeight * scale, innerHeight);
  return { left, top, scale, shown: { x: Math.max(left, 0), y: Math.max(top, 0), right, bottom } };
}

/** A box in the frame's viewport moved into the shell's and cut to what of the frame is on screen; null when nothing is left. */
export function boxInFrame(value: unknown, frame: HTMLIFrameElement): UiTransferBox | null {
  if (!value || typeof value !== "object") return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  if (![x, y, width, height].every(finite) || (width as number) < 0 || (height as number) < 0) return null;
  const { left, top, scale, shown } = viewOf(frame);
  const x0 = Math.max(left + (x as number) * scale, shown.x), y0 = Math.max(top + (y as number) * scale, shown.y);
  const x1 = Math.min(left + ((x as number) + (width as number)) * scale, shown.right), y1 = Math.min(top + ((y as number) + (height as number)) * scale, shown.bottom);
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
  const { left, top, scale } = viewOf(frame);
  const point = given.clickPoint as Record<string, unknown> | undefined;
  const clickPoint = point && finite(point.x) && finite(point.y)
    ? { x: clamp(left + point.x * scale, rect.x, rect.x + rect.width), y: clamp(top + point.y * scale, rect.y, rect.y + rect.height) } : undefined;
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



export const countOf = (value: unknown) => finite(value) ? clamp(Math.floor(value), 1, 999) : undefined;
/** A page's coalescing key, kept to its own plugin so two plugins never join each other's flights. */
export const keyOf = (value: unknown, pluginId: string) => typeof value === "string" && value && value.length <= LONGEST_KEY ? `${pluginId}:${value}` : undefined;
/** A picture a refused description carried is let go at once. */
export const release = (value: unknown) => { const picture = (value as { thumbnail?: unknown } | null)?.thumbnail; if (typeof ImageBitmap === "function" && picture instanceof ImageBitmap) picture.close(); };
