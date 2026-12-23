import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import { newRequestId, type Destination } from "./api.js";
import type { CarryPorts } from "./carry-loader.js";

/**
 * Where a drag can be let go at once (119-1 「拖：轻的」): a row in place of the message box while something is carried. The Assistant and the
 * Shelf, then for words the two plugins that fit best and the rest under 更多, for a whole object a work item. Each one takes it
 * without asking and says how to take it back; one that cannot take this kind of thing says why where it stands.
 */
type Point = { readonly x: number; readonly y: number };
export interface LightPlace { readonly id: string; readonly title: string; readonly face: string; readonly refused?: string; put(at: Point): unknown }
export interface Choice { readonly title: string; readonly hint?: string; run(): void }
/** Shows a list at the point; the caller's own, so a drag and the keyboard look alike. */
export type Pick = (label: string, choices: readonly Choice[], at: Point) => void;

/** From the pictures the page already carries. */
export const glyph = (name: string) => `<svg class="ui-icon" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;
const words = (focus: SurfaceFocus) => focus.selection_text ?? focus.targets.map(target => target.text).join("\n\n");
const whole = (focus: SurfaceFocus) => focus.granularity === "object";
/** What went somewhere flies there from the pointer (spatial transfer, T-15). */
const fly = (kind: "shelf" | "work-item") => document.dispatchEvent(new CustomEvent("molis-work:transfer-animate", { detail: { to: { kind }, count: 1 } }));
const face = (selector: string, otherwise: string) => document.querySelector(selector)?.querySelector("svg")?.outerHTML ?? otherwise;

function shelf(focus: SurfaceFocus, ports: CarryPorts): LightPlace[] {
  const tool = document.querySelector<HTMLElement>('[data-side-tools] [data-side-plugin^="system.shelf"]');
  if (!tool || tool.hidden) return [];
  const text = globalThis.t.text;
  return [{ id: "shelf", title: tool.ariaLabel ?? "", face: tool.querySelector("svg")?.outerHTML ?? "", ...(whole(focus) ? { refused: text("workbench.carry.text-only") } : {}), async put() {
    const { item } = await molisWorkRequest<{ item: { item_id: string } }>("/api/platform/shelf/items", { body: { text: words(focus), title: focus.object.title ?? "" } });
    fly("shelf");
    ports.said(text("workbench.carry.on-shelf"), () => void molisWorkRequest(`/api/platform/shelf/items/${encodeURIComponent(item.item_id)}/delete`, { body: {} }).catch(ports.failed), "[data-assistant-island]");
  } }];
}

interface Mainline { readonly mainline: { readonly items: readonly { readonly item_id: string; readonly name?: string }[] }; readonly resolved: Readonly<Record<string, { readonly title?: string } | undefined>> }

function workItem(focus: SurfaceFocus, ports: CarryPorts, pick: Pick): LightPlace {
  const text = globalThis.t.text, subject = { kind: focus.object.kind, id: focus.object.id };
  const post = <T>(path: string, body: object) => molisWorkRequest<T>(ports.route(path), { body });
  const changed = () => document.dispatchEvent(new CustomEvent("molis-work:work-item-holds-changed"));
  const hold = async (id: string) => {
    const body = { subject, target: { kind: "work_item", id } };
    await post("/api/mainline/holds/bind", body);
    fly("work-item");
    changed();
    ports.said(text("workbench.mainline.put-in-toast"), () => void post("/api/mainline/holds/release", body).then(changed, ports.failed), "[data-assistant-island]");
  };
  return { id: "work-item", title: text("workbench.mainline.hold-dialog-title"), face: glyph("flag"), async put(at) {
    const [{ items }, view] = await Promise.all([post<{ items: { subject: { id: string }; current: boolean }[] }>("/api/mainline/holds/candidates", { subject }), post<Mainline>("/api/mainline/items/view", {})]);
    // One it is already in is not offered: putting it back out again would undo what the person did before.
    const open = items.filter(item => !item.current).map(item => item.subject.id);
    if (!open.length) { ports.refused(text(items.length ? "workbench.carry.already-in" : "workbench.mainline.empty-title"), ""); return; }
    if (open.length === 1) return hold(open[0]!);
    const name = (id: string) => view.resolved[id]?.title || view.mainline.items.find(item => item.item_id === id)?.name || id;
    pick(text("workbench.mainline.hold-dialog-title"), open.map(id => ({ title: name(id), run: () => void hold(id).catch(ports.failed) })), at);
  } };
}

/** An entry a plugin declared for words (`intake`): made as they are, with no model, and taken back by its owner's own undo. */
const entry = (focus: SurfaceFocus, { key, title, plugin_title, plugin_id, at_once }: Destination, ports: CarryPorts): LightPlace & { readonly from: string; readonly plugin?: string } => ({
  id: key, title, from: plugin_title, plugin: plugin_id, face: face(`[data-bar-panel="plugins"] [data-plugin-id="${CSS.escape(plugin_id ?? "")}"]`, glyph("grid")), async put({ x, y }) {
    const shown = () => ports.make({ ...focus, screen: { rect: { left: x, top: y, right: x + 1, bottom: y + 1 } } }, key);
    // What cannot be taken back is not made by letting go: it is shown first, as from the bar.
    if (!at_once) { shown(); return; }
    const draft = await ports.api.draft({ focus, key, request_id: newRequestId(), as_written: true }, new AbortController().signal);
    // Nor is what asks for something the words do not say.
    if (draft.missing.length) { shown(); return; }
    const { made } = await ports.api.make(draft, [draft.input]);
    const error = made[0]?.error;
    if (error) ports.refused(title, error);
    else ports.finished({ title: globalThis.t.text("workbench.context-bus.done-verb", { verb: draft.title }), detail: draft.kept.replace(/\s+/g, " ").trim(), made });
  },
});

export const placesAtOnce = (focus: SurfaceFocus, ports: CarryPorts, pick: Pick): LightPlace[] => [...shelf(focus, ports), ...(whole(focus) ? [workItem(focus, ports, pick)] : [])];
/** The plugins' own, best fitting first: the bar's order. */
export const pluginPlaces = async (focus: SurfaceFocus, ports: CarryPorts) => whole(focus) ? [] :
  (await molisWorkRequest<{ destinations: Destination[] }>(ports.route("/api/contextual/destinations"), { body: { pane_id: "carry", focus } })).destinations.map(one => entry(focus, one, ports));

const SHOWN = 2;
/** The row itself. It stands where the message box is, and nothing in it moves once it is drawn: what comes later fills a place kept for it. */
export function placesRow(focus: SurfaceFocus, ports: CarryPorts, pick: Pick, assistant: LightPlace) {
  const row = document.createElement("div"), all = new Map<string, LightPlace>(), plugins = new Map<string, LightPlace>();
  const nowhere: LightPlace = { id: "", title: "", face: "", refused: globalThis.t.text("workbench.carry.nowhere"), put: () => undefined };
  let known = false;
  row.className = "mw-carry-row";
  row.setAttribute("aria-hidden", "true");
  row.hidden = true;
  const cell = (place?: LightPlace) => {
    const node = document.createElement("div");
    if (place) {
      all.set(place.id, place);
      node.dataset.carryPlace = place.id;
      node.toggleAttribute("data-refused", Boolean(place.refused));
      node.innerHTML = place.face;
      node.append(Object.assign(document.createElement("span"), { textContent: place.title }));
      if (place.refused) node.append(Object.assign(document.createElement("small"), { textContent: place.refused }));
    }
    return node;
  };
  const first = [assistant, ...placesAtOnce(focus, ports, pick)], kept = whole(focus) ? [] : Array.from({ length: SHOWN + 1 }, () => cell());
  row.append(...first.map(cell), ...kept);
  row.style.gridTemplateColumns = `repeat(${first.length + (kept.length ? SHOWN : 0)},minmax(0,1fr))${kept.length ? " 56px" : ""}`;
  void pluginPlaces(focus, ports).then(found => {
    known = true;
    for (const place of found) if (place.plugin && !plugins.has(place.plugin)) plugins.set(place.plugin, place);
    found.slice(0, SHOWN).forEach((place, index) => kept[index]!.replaceWith(cell(place)));
    const rest = found.slice(SHOWN), label = globalThis.t.text("workbench.carry.more");
    if (!rest.length) return;
    const more = cell({ id: "more", title: label, face: glyph("more"), put: at => pick(label, rest.map(place => ({ title: place.title, hint: place.from, run: () => void Promise.resolve(place.put(at)).catch(ports.failed) })), at) });
    more.dataset.carryMore = "";
    kept[SHOWN]!.replaceWith(more);
  }, ports.failed);
  document.body.append(row);
  return {
    /** Stands over the message box, or at the foot of the window where there is none. */
    show(on: boolean) {
      if (row.hidden !== on) return;
      row.hidden = !on;
      if (!on) return;
      const box = document.querySelector("[data-assistant-composer] .mw-composer__box")?.getBoundingClientRect();
      const width = Math.min(Math.max(box?.width ?? 0, 620), innerWidth - 20), middle = box?.width ? box.left + box.width / 2 : innerWidth / 2;
      Object.assign(row.style, { width: width + "px", left: Math.max(10, Math.min(middle - width / 2, innerWidth - width - 10)) + "px", bottom: Math.max(10, innerHeight - (box?.height ? box.bottom : innerHeight - 20)) + "px" });
    },
    /** In the row, or where the same place stands in the workbench: the Shelf by its button or open beside the work, a plugin by its tab. */
    at(hit: Element | null): { readonly element: HTMLElement; readonly place: LightPlace } | null {
      const near = (selector: string) => hit?.closest<HTMLElement>(selector) ?? null;
      const cell = near("[data-carry-place]"), station = near('[data-side-tools] [data-side-plugin^="system.shelf"], [data-side-panel] [data-side-block*="system.shelf"]'), ear = near('.tab-item[data-tab-kind="plugin"]');
      const element = cell ?? station ?? ear;
      const place = cell ? all.get(cell.dataset.carryPlace!) : station ? all.get("shelf") : ear ? plugins.get(ear.dataset.plugin!) ?? (known ? nowhere : undefined) : undefined;
      return element && place ? { element, place } : null;
    },
    remove: () => row.remove(),
  };
}
