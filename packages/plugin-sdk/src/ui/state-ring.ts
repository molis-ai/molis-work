import { ringDrawing } from "#ring-drawing";
import { STATE_RING_FAMILIES, type StateRingFamily, type StateRingState } from "@molis-ai/molis-work-contracts/platform/ui";
import { cx, escapeHtml, type PluginIconName, type AttrValue, renderAttrs } from "./html.js";

// The values are the contracts' (`platform/ui`), so a contract can name a state without the SDK; the rings and icons stay here.
export { STATE_RING_FAMILIES, type StateRingFamily, type StateRingState };

export const STATE_RING_ICON_STATES = {
  "status-todo": "idle", "status-progress": "doing", "status-waiting": "waiting",
  "status-needs-you": "answer", "status-blocked": "blocked", "status-done": "done", "status-cancelled": "cancelled",
} as const;

export { stateRingFamily, stateRingGeometry, ringSegmentPath, STATE_RING_CORES } from "./ring-drawing.js";

export interface StateRingOptions {
  state: StateRingState;
  /** Omit when adjacent text already names the state. Labels belong to the caller's locale. */
  label?: string;
  size?: number;
  className?: string;
  /** A known completed fraction, 0..1; absent means qualitative, never an inferred percentage. */
  progress?: number;
}

export function renderStateRing(options: StateRingOptions): string {
  const progress = Number.isFinite(options.progress) ? Math.min(1, Math.max(0, options.progress!)) : undefined;
  const size = Number.isFinite(options.size) ? Math.min(96, Math.max(12, options.size!)) : undefined;
  const drawing = ringDrawing(options.state, progress);
  // Without a size the ring is as tall as the words beside it (styles/state-ring.ts) and drawn for the smallest of them, 13px
  // beside 11px words. The stroke stays at least 1.4 CSS px on screen (RING-08): 1.4 × 24 / size in the 24-unit box, never
  // thinner than 1.75 units.
  const stroke = Math.max(1.75, 33.6 / (size ?? 13)).toFixed(3);
  return `<svg class="${cx("mw-state-ring", options.className)}" data-mw-state="${options.state}"${drawing.attribute}${progress === undefined ? "" : ` data-ring-progress="${progress}"`} viewBox="0 0 24 24"${size === undefined ? "" : ` width="${size}" height="${size}"`} style="${size === undefined ? "" : `--ring-size:${size}px;`}--ring-stroke:${stroke}"${options.label ? ` role="img" aria-label="${escapeHtml(options.label)}"` : ' aria-hidden="true"'}>${drawing.content}</svg>`;
}

export { PLUGIN_ICON_NAMES, type PluginIconName } from "./html.js";

/** One glyph, as the `<svg>` that points into the page's sprite; the status names are drawn as state rings. The name is escaped too:
 * a caller may hand on a string a page gave (it should be a `PluginIconName`, but the type does not reach a framed page). */
export function icon(name: PluginIconName, className = ""): string {
  if (Object.hasOwn(STATE_RING_ICON_STATES, name)) return renderStateRing({ state: STATE_RING_ICON_STATES[name as keyof typeof STATE_RING_ICON_STATES], className });
  return `<svg${className ? ` class="${escapeHtml(className)}"` : ""} aria-hidden="true"><use href="#icon-${escapeHtml(name)}"></use></svg>`;
}

export type MwButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "danger-outline" | "link";

export type MwControlSize = "sm" | "md" | "lg" | "icon";

export interface MwButtonOptions {
  variant?: MwButtonVariant;
  size?: MwControlSize;
  type?: "button" | "submit" | "reset";
  disabled?: boolean;
  /** Same-origin navigation uses a real link, with the same control styling. */
  href?: string;
  loading?: boolean;
  icon?: PluginIconName;
  iconOnly?: boolean;
  label: string;
  /** The key the button names beside its label (“↵” on a step's primary action); the shortcut itself is the caller's. */
  key?: string;
  className?: string;
  /** Never the type: the button already writes one, and the browser keeps the first, so a submit button named here would do nothing when clicked. */
  attrs?: Record<string, AttrValue> & { type?: never };
}

export function renderButton(options: MwButtonOptions): string {
  const variant = options.variant ?? "primary";
  const size = options.size ?? "sm";
  const disabled = Boolean(options.disabled || options.loading);
  const label = escapeHtml(options.label);
  const leading = options.icon ? icon(options.icon) : "";
  const key = options.key && !options.iconOnly ? `<kbd class="mw-btn__key" aria-hidden="true">${escapeHtml(options.key)}</kbd>` : "";
  const spinner = options.loading ? `<span class="mw-spinner" data-slot="button-loading-indicator" data-ring-mounted aria-hidden="true">${renderStateRing({ state: "running" })}</span>` : "";
  const text = options.iconOnly
    ? `<span class="mw-sr-only">${label}</span>`
    : `<span data-slot="button-label">${label}</span>`;
  const href = !disabled && options.href && /^\/(?!\/)/u.test(options.href) && !/[\\\u0000-\u0020\u007f]/u.test(options.href) ? options.href : null;
  const tag = href ? "a" : "button";
  return `<${tag} ${href ? `href="${escapeHtml(href)}"` : `type="${options.type ?? "button"}"`} class="${cx(
    "mw-btn",
    `mw-btn--${variant}`,
    `mw-btn--${size}`,
    options.iconOnly && "mw-btn--icon-only",
    options.className,
  )}" data-slot="button"${options.loading ? " data-loading" : ""}${disabled ? " disabled" : ""}${
    options.iconOnly ? ` aria-label="${label}"` : ""
  }${renderAttrs(options.attrs)}>${spinner}${leading}${text}${key}</${tag}>`;
}
