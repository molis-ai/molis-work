import type { MainlineContentEntryView } from "../mainline-ui.js";
import type { MattersHost } from "./ports.js";

interface DetailState {
  readonly things: Map<string, readonly MainlineContentEntryView[]>;
  readonly failed: Set<string>;
}

/** An older reply cannot resurrect a removed material, or replace a newer permission error. */
export function createDetailReader(host: Pick<MattersHost, "call" | "toast">, state: DetailState, redraw: () => void) {
  const reading = new Map<string, symbol>();
  return {
    clear() { reading.clear(); state.things.clear(); state.failed.clear(); },
    async load(id: string) {
      const token = Symbol();
      reading.set(id, token);
      if (state.failed.delete(id)) redraw();
      try {
        const read = await host.call<{ entries: MainlineContentEntryView[] }>("/api/mainline/items/contents/view", { item_id: id });
        if (reading.get(id) !== token) return;
        state.things.set(id, read.entries);
      } catch (error) {
        if (reading.get(id) !== token) return;
        state.things.delete(id); state.failed.add(id); host.toast(error, true);
      }
      reading.delete(id);
      redraw();
    },
  };
}

interface Position {
  face: "all" | "line";
  starting: string;
  expanded: string;
  open: string;
  listTop: number;
}

// Each saved workbench layout has its own tab id. Keep only navigation in this window, never titles, decisions or material.
const positionKey = (page: HTMLElement) => `molis.matters.position:${page.dataset.systemTab}`;
export function keepPosition({ page, face, starting, expanded, open, listTop }: Position & { page: HTMLElement | null }): void {
  if (!page) return;
  if (face === "all") listTop = page.querySelector(".mt-scroll")?.scrollTop ?? listTop;
  try { sessionStorage.setItem(positionKey(page), JSON.stringify({ face, starting, expanded, open, listTop })); } catch { /* not retained */ }
}
export function readPosition(page: HTMLElement | null): Position {
  const position: Position = { face: "line", starting: "", expanded: "", open: "", listTop: 0 };
  if (page) try {
    const saved = JSON.parse(sessionStorage.getItem(positionKey(page)) ?? "null") as Partial<Position> | null;
    if (saved?.face === "all") position.face = "all";
    for (const key of ["starting", "expanded", "open"] as const) if (typeof saved?.[key] === "string") position[key] = saved[key];
    if (typeof saved?.listTop === "number") position.listTop = saved.listTop;
  } catch { /* start on the line */ }
  return position;
}
