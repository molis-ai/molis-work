import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import { sharedSurfaces, type KnownSurfaces } from "./surfaces.js";

type ObjectContext = Partial<Pick<SurfaceFocus, "object" | "plugin_id" | "belongs_to" | "unsaved">> & {
  named_by?: string;
  draft_text?: string;
};

export function readContext(root: Element): ObjectContext | null {
  try { return JSON.parse(root.getAttribute("data-assistant-context") || "null"); }
  catch { return null; }
}

const namedItself = (context: ObjectContext | null) => context?.object && context.named_by !== "workbench";

function forget(surface: Element, context: ObjectContext) {
  const { object, named_by, ...rest } = context;
  surface.setAttribute("data-assistant-context", JSON.stringify(rest));
}

function selectedItem(event: Event) {
  const item = (event as CustomEvent<{ itemId?: unknown }>).detail?.itemId;
  return typeof item === "string" ? item : "";
}

/** Let a plugin name its object first. Only supply a tab's name for a readable, still-open item. */
export function observeObjects(route: (path: string) => string): KnownSurfaces {
  const surfaces = sharedSurfaces();
  const known: KnownSurfaces = () => document.body.dataset.projectId
    ? surfaces(route("/api/contextual/surfaces")).catch(() => ({})) : Promise.resolve({});
  const unreadable = new WeakMap<Element, Set<string>>();
  const selections = new WeakMap<Element, number>();
  document.addEventListener("molis-work:item-unreadable", event => {
    const surface = event.target instanceof Element ? event.target.closest("[data-work-surface]") : null;
    const id = selectedItem(event);
    if (!surface || !id) return;
    const ids = unreadable.get(surface) ?? new Set<string>();
    ids.add(id);
    unreadable.set(surface, ids);
    const own = readContext(surface);
    if (own?.object?.id === id) forget(surface, own);
  });
  document.addEventListener("molis-work:select-item", event => {
    const surface = event.target;
    if (!(surface instanceof Element) || !surface.hasAttribute("data-work-surface")) return;
    const id = selectedItem(event), seq = (selections.get(surface) ?? 0) + 1;
    selections.set(surface, seq);
    setTimeout(async () => {
      if (selections.get(surface) !== seq) return;
      const before = readContext(surface);
      if (!id) {
        if (before?.named_by === "workbench") forget(surface, before);
        return;
      }
      if (namedItself(before) || unreadable.get(surface)?.has(id)) return;
      const entry = (await known())[surface.getAttribute("data-work-surface")!];
      if (selections.get(surface) !== seq) return;
      // A plugin can name its item while the declarations are being read.
      const own = readContext(surface);
      if (!entry || !surface.isConnected || namedItself(own) || unreadable.get(surface)?.has(id)) return;
      const tab = [...document.querySelectorAll<HTMLElement>(".tab-item[data-item-id]")].find(node => node.dataset.itemId === id);
      const title = tab?.getAttribute("title");
      surface.setAttribute("data-assistant-context", JSON.stringify({
        ...own, plugin_id: own?.plugin_id || entry.plugin_id,
        object: { kind: entry.kind, id, ...(title ? { title } : {}) }, named_by: "workbench",
      }));
    }, 250);
  }, true);
  return known;
}
