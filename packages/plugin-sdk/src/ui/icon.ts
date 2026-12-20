import { renderStateRing } from "./state-ring.js";
import { STATE_RING_ICON_STATES } from "./state-ring-states.js";
import type { PluginIconName } from "./icon-names.js";
import { escapeHtml } from "./html.js";

export { PLUGIN_ICON_NAMES, type PluginIconName } from "./icon-names.js";

/** One glyph, as the `<svg>` that points into the page's sprite; the status names are drawn as state rings. The name is escaped too:
 * a caller may hand on a string a page gave (it should be a `PluginIconName`, but the type does not reach a framed page). */
export function icon(name: PluginIconName, className = ""): string {
  if (Object.hasOwn(STATE_RING_ICON_STATES, name)) return renderStateRing({ state: STATE_RING_ICON_STATES[name as keyof typeof STATE_RING_ICON_STATES], className });
  return `<svg${className ? ` class="${escapeHtml(className)}"` : ""} aria-hidden="true"><use href="#icon-${escapeHtml(name)}"></use></svg>`;
}
