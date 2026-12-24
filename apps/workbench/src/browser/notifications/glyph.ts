import type { PersonNotification } from "@molis-ai/molis-work-contracts/services/notifications";

/** The glyph a plugin has on this page, for what it says or what is said for it; nothing for the platform's own and for a plugin this page does not list. */
export function glyphOf({ owner_id, open }: Pick<PersonNotification, "owner_id" | "open">): string | undefined {
  const ids = [owner_id, open?.surface];
  const tile = [...document.querySelectorAll<HTMLElement>(".plugin-rail-item[data-plugin-id]")].find(one => ids.includes(one.dataset.pluginId) || ids.includes(one.dataset.workSurfaceOpen));
  return tile?.querySelector(":scope > :is(svg, img)")?.outerHTML;
}
