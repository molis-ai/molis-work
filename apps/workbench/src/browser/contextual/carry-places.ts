import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { MATERIAL_FILE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/conversation-attachments";
import { readBase64 } from "../browser-utils.js";
import { newRequestId, type Destination } from "./api.js";
import { objectsOf, offShelf, several, whole } from "./carry-held.js";
import type { CarryPorts } from "./carry-loader.js";
import { FOLDER } from "./carry-source.js";
import { asWords, linkedPage } from "./carry-web.js";

/**
 * Where a drag can be let go at once (119-1 「拖：轻的」): a row in place of the message box while something is carried. Whoever the box is for, the
 * Assistant and the Shelf, then for words the two plugins that fit best and the rest under 更多, for a whole object a work item and, in the personal space, publishing. Each one takes it
 * without asking and says how to take it back; one that cannot take this kind of thing says why where it stands.
 */
type Point = { readonly x: number; readonly y: number };
export interface LightPlace { readonly id: string; readonly title: string; readonly face: string; readonly refused?: string; /** Said on the place itself where `refused` is too long for it. */ readonly note?: string; /** Said beside the pointer while it is over the place. */ readonly said?: string; put(at: Point, given?: readonly Given[]): unknown }
/** A file from outside the window. Of a folder, `inside` is what it holds. */
export interface Given { readonly file: File; readonly inside?: FileSystemDirectoryEntry }
/** One a plugin declared, by the name of the plugin. */
type PluginPlace = LightPlace & { readonly from: string; readonly plugin?: string };
/** `refused`: it stands in the list with its reason, and cannot be chosen. */
export interface Choice { readonly title: string; readonly hint?: string; readonly refused?: boolean; run(): void }
/** The place whoever has the message box is given things at. */
export const BOX = "box";
/** The discussion open on the right, whose own box is a place too. */
export const ASIDE = "discussion";
/** Shows a list at the point; the caller's own, so a drag and the keyboard look alike. */
export type Pick = (label: string, choices: readonly Choice[], at: Point) => void;

/** From the pictures the page already carries. */
export const glyph = (name: string) => `<svg class="ui-icon" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;
const words = (focus: SurfaceFocus) => focus.selection_text ?? focus.targets.map(target => target.text).join("\n\n");
/** What went somewhere flies there from the pointer (spatial transfer, T-15). */
const fly = (kind: "shelf" | "work-item") => document.dispatchEvent(new CustomEvent("molis-work:transfer-animate", { detail: { to: { kind }, count: 1 } }));
const face = (selector: string, otherwise: string) => document.querySelector(selector)?.querySelector("svg")?.outerHTML ?? otherwise;

interface Shelved { readonly item: { readonly item_id: string } }
const admit = (body: object) => molisWorkRequest<Shelved>("/api/platform/shelf/items", { body });
const takeBack = ({ item }: Shelved) => molisWorkRequest(`/api/platform/shelf/items/${encodeURIComponent(item.item_id)}/delete`, { body: {} });
const onShelf = (put: LightPlace["put"], refused?: string): LightPlace[] => {
  const tool = document.querySelector<HTMLElement>('[data-side-tools] [data-side-plugin^="system.shelf"]');
  return !tool || tool.hidden ? [] : [{ id: "shelf", title: tool.ariaLabel ?? "", face: tool.querySelector("svg")?.outerHTML ?? "", ...(refused ? { refused } : {}), put }];
};

function shelf(focus: SurfaceFocus, ports: CarryPorts): LightPlace[] {
  const text = globalThis.t.text;
  return onShelf(async () => {
    const made = await admit({ text: linkedPage(focus) ?? words(focus), title: focus.object.title ?? "" });
    fly("shelf");
    ports.said(text("workbench.carry.on-shelf"), () => void takeBack(made).catch(ports.failed), "[data-assistant-island]");
  }, whole(focus) ? text("workbench.carry.text-only") : undefined);
}

interface Mainline { readonly mainline: { readonly items: readonly { readonly item_id: string; readonly name?: string }[] }; readonly resolved: Readonly<Record<string, { readonly title?: string } | undefined>> }

function workItem(focus: SurfaceFocus, ports: CarryPorts, pick: Pick): LightPlace {
  const text = globalThis.t.text, subjects = objectsOf(focus)!.map(({ kind, id }) => ({ kind, id }));
  const post = <T>(path: string, body: object) => molisWorkRequest<T>(ports.route(path), { body });
  const changed = () => document.dispatchEvent(new CustomEvent("molis-work:work-item-holds-changed"));
  /** Every open one, a page after another: one that is left out could not be chosen, and would be said to hold it already. */
  const candidates = async (subject: (typeof subjects)[number]) => {
    const all: { readonly subject: { readonly id: string }; readonly current: boolean }[] = [];
    for (let cursor: string | null | undefined; cursor !== null;) {
      const page: Page<(typeof all)[number]> = await post("/api/mainline/holds/candidates", { subject, ...(cursor ? { cursor } : {}) });
      all.push(...page.items);
      cursor = page.next_cursor;
    }
    return all;
  };
  const release = async (those: typeof subjects, id: string) => { for (const subject of those) await post("/api/mainline/holds/release", { subject, target: { kind: "work_item", id } }); changed(); };
  return { id: "work-item", title: text("workbench.mainline.hold-dialog-title"), face: glyph("flag"), async put(at) {
    const [found, view] = await Promise.all([Promise.all(subjects.map(candidates)), post<Mainline>("/api/mainline/items/view", {})]), items = found[0]!;
    // One it is already in is not offered, and of several only what is new to one goes in: putting it back out again would undo what the person did before.
    const news = (id: string) => subjects.filter((_, index) => !found[index]!.some(item => item.current && item.subject.id === id));
    const hold = async (id: string) => {
      const held: typeof subjects = [];
      let failure: { readonly reason: unknown } | undefined;
      try { for (const subject of news(id)) { await post("/api/mainline/holds/bind", { subject, target: { kind: "work_item", id } }); held.push(subject); } } catch (reason) { failure = { reason }; }
      // What went in before one failed is there, and can be taken out again.
      if (held.length) {
        fly("work-item");
        changed();
        ports.said(text("workbench.mainline.put-in-toast"), () => void release(held, id).catch(ports.failed), "[data-assistant-island]");
      }
      if (failure) ports.failed(failure.reason);
    };
    const open = items.map(item => item.subject.id).filter(id => news(id).length);
    if (!open.length) { ports.refused(text(items.length ? "workbench.carry.already-in" : "workbench.mainline.empty-title"), ""); return; }
    if (open.length === 1) return hold(open[0]!);
    const name = (id: string) => view.resolved[id]?.title || view.mainline.items.find(item => item.item_id === id)?.name || id;
    pick(text("workbench.mainline.hold-dialog-title"), open.map(id => ({ title: name(id), run: () => void hold(id).catch(ports.failed) })), at);
  } };
}

/** An entry a plugin declared for words (`intake`): made as they are, with no model, and taken back by its owner's own undo. */
const entry = (focus: SurfaceFocus, { key, title, plugin_title, plugin_id, at_once }: Destination, ports: CarryPorts): PluginPlace => ({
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

/** Sending something of the person's own to a project is confirmed where publishing always is: letting go only puts it there. */
function toPublish({ object: { kind, id, title } }: SurfaceFocus, ports: CarryPorts): LightPlace[] {
  const send = ports.publish({ kind, id, title: title || id });
  return send ? [{ id: "publish", title: globalThis.t.text("workbench.publishing.put"), face: glyph("upload"), put: send }] : [];
}

export const placesAtOnce = (focus: SurfaceFocus, ports: CarryPorts, pick: Pick): LightPlace[] => [...(offShelf(focus) ? [] : shelf(focus, ports)), ...(whole(focus) ? [workItem(focus, ports, pick), ...(several(focus) ? [] : toPublish(focus, ports))] : [])];
/** The plugins' own, best fitting first: the bar's order. A file off the Shelf, or one a plugin answers for, goes where one from the desktop goes. */
export const pluginPlaces = async (focus: SurfaceFocus, ports: CarryPorts) => offShelf(focus) ? pluginFilePlaces(ports, await offShelf(focus)!())
  : whole(focus) ? pluginFilePlaces(ports, objectsOf(focus)!.map(({ kind, id, title }) => ({ kind, id, name: title || id, why: "", named: true }))) :
  (await molisWorkRequest<{ destinations: Destination[] }>(ports.route("/api/contextual/destinations"), { body: { pane_id: "carry", focus: asWords(focus) } })).destinations.map(one => entry(asWords(focus), one, ports));

/** Places as a list to choose from. The one a box is for is there also when it takes nothing of this, with why. */
export const listed = (places: readonly (LightPlace & { readonly from?: string })[], at: Point, ports: CarryPorts, given?: readonly Given[]): Choice[] =>
  places.filter(place => !place.refused || place.id === BOX || place.id === ASIDE).map(place => ({ ...(place.refused ? { title: globalThis.t.text("workbench.carry.way-in", { title: place.title, way: place.refused }), refused: true } : { title: place.title }), ...(place.from ? { hint: place.from } : {}), run: () => void Promise.resolve(place.put(at, given)).catch(ports.failed) }));

/* ---- files from outside the window ---- */
interface FilePlace { readonly action: { readonly capability_id: string; readonly provider_id: string }; readonly intake_id: string; readonly title: string; readonly hint: string; readonly name_only?: true }
/** Whoever the message box is for takes what it reads; the Shelf keeps a copy of anything. */
export const filePlaces = (ports: CarryPorts, boxes: readonly LightPlace[]): LightPlace[] => [...boxes, ...onShelf(async (_at, given = []) => {
  const { done, failed } = await each(given.map(named), one => shelved(one));
  if (done.length) { fly("shelf"); ports.said(globalThis.t.text("workbench.carry.on-shelf"), () => void Promise.all(done.map(takeBack)).catch(ports.failed), "[data-assistant-island]"); }
  if (failed.length) {
    const names = failed.map(one => one.name);
    ports.refused(globalThis.format?.list ? globalThis.format.list.text(names) : names.join(" · "), failed[0]!.error);
  }
})];

const entriesOf = (folder: FileSystemDirectoryEntry) => new Promise<FileSystemEntry[]>((resolve, reject) => {
  const reader = folder.createReader(), all: FileSystemEntry[] = [];
  // A part at a time; an empty one is the end.
  const next = () => reader.readEntries(found => { all.push(...found); if (found.length) next(); else resolve(all); }, reject);
  next();
});
async function* filesIn(folder: FileSystemDirectoryEntry, at = ""): AsyncGenerator<{ readonly relative: string; readonly file: File }> {
  for (const entry of await entriesOf(folder)) {
    if (entry.isDirectory) yield* filesIn(entry as FileSystemDirectoryEntry, at + entry.name + "/");
    else yield { relative: at + entry.name, file: await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject)) };
  }
}
const read = async (file: File) => {
  const bytes = await readBase64(file).catch(() => "");
  if (!bytes) throw new Error(globalThis.t.text("common.error.empty-upload-data"));
  return bytes;
};
/**
 * A copy on the Shelf, by the rules of the desktop's edge wheel (`admit_by_name_with`): a folder comes in whole; what is over the limit is
 * kept by its name, and so is anything else the Shelf cannot copy when the place needs only that, a credential in a folder said (C-03).
 */
async function shelved({ file, inside }: Given, nameOnly = false): Promise<Shelved> {
  const named = (rest: object) => admit({ filename: file.name, mime: file.type, reference_only: true, ...rest });
  if (!inside) {
    if (file.size > MATERIAL_FILE_MAX_BYTES) return named({ size_bytes: file.size });
    try { return await admit({ filename: file.name, mime: file.type, bytes_base64: await read(file) }); }
    catch (error) { if (nameOnly) return named({ size_bytes: file.size }); throw error; }
  }
  const held: { relative: string; file: File }[] = [];
  let size = 0;
  for await (const one of filesIn(inside)) { held.push(one); size += one.file.size; }
  try {
    if (size > MATERIAL_FILE_MAX_BYTES) throw new Error(globalThis.t.text("workbench.desktop-shelf.folder-too-large"));
    const entries = [];
    for (const one of held) entries.push({ relative: one.relative, mime: one.file.type, bytes_base64: await readBase64(one.file) });
    return await molisWorkRequest<Shelved>("/api/platform/shelf/folders", { body: { name: file.name, entries } });
  } catch (error) {
    if (nameOnly) return named({ sensitive: held.some(one => isCredentialPath(`${file.name}/${one.relative}`)) });
    throw error;
  }
}
/** Each answers for itself: one that is refused does not keep the others out. */
async function each<T, One extends { readonly name: string }>(given: readonly One[], take: (one: One) => Promise<T>) {
  const done: T[] = [], failed: { readonly one: One; readonly name: string; readonly error: unknown }[] = [];
  for (const one of given) try { done.push(await take(one)); } catch (error) { failed.push({ one, name: one.name, error }); }
  return { done, failed };
}
const named = (one: Given) => ({ ...one, name: one.file.name });
/** Whether something let go is a folder nobody here can look into: only the row can. */
export const closed = (files: readonly File[]) => files.some(file => file.type === FOLDER);

/** What plugins make of a file (`intake` that takes one): the file waits on the Shelf, and undoing takes both away. `lying`: the ones held are with their owner already, the Shelf unless a kind is said, and stay there. */
export const pluginFilePlaces = async (ports: CarryPorts, lying?: readonly { readonly id: string; readonly name: string; readonly why: string; readonly named: boolean; readonly kind?: string }[]): Promise<PluginPlace[]> =>
  (await molisWorkRequest<{ places: FilePlace[] }>(ports.route(`/api/contextual/places${lying?.[0]?.kind ? `?kind=${encodeURIComponent(lying[0].kind)}` : ""}`), { method: "GET" })).places
    // Where none of them could go is no place for them.
    .filter(({ name_only }) => !lying || lying.some(one => name_only ? one.named : !one.why)).map(({ action, intake_id, title, hint, name_only }) => ({
    id: action.capability_id + intake_id, title, from: hint, plugin: action.provider_id, face: face(`[data-bar-panel="plugins"] [data-plugin-id="${CSS.escape(action.provider_id)}"]`, glyph("grid")),
    async put(_at, given = []) {
      const text = globalThis.t.text, notices: string[] = [];
      const things = lying?.map(one => ({ ...one, put: async () => ({ kind: one.kind, id: one.id, back: async () => undefined as unknown }) }))
        ?? given.map(named).map(one => ({ name: one.name, put: async () => { const copy = await shelved(one, name_only); return { kind: undefined, id: copy.item.item_id, back: () => takeBack(copy) }; } }));
      type Thing = (typeof things)[number];
      const kept: Thing[] = [], { done, failed } = await each<() => Promise<void>, Thing>(things, async one => {
        const { kind = "shelf_item", id, back } = await one.put();
        kept.push(one);
        const made = await molisWorkRequest<{ undo_token?: string; notice?: string }>(ports.route("/api/contextual/hand-over"), { body: { action, intake_id, request_id: newRequestId(), subject: { kind, id } } });
        if (made.notice) notices.push(made.notice);
        return async () => { if (made.undo_token) await ports.api.undo(made.undo_token); await back(); };
      });
      if (done.length) ports.said([text("workbench.carry.files-in", { place: title }), ...notices].join(" "), () => void Promise.all(done.map(undo => undo())).catch(ports.failed), "[data-assistant-island]");
      // What the plugin would not take is still on the Shelf; what could not be read is nowhere.
      const here = lying ? [] : failed.filter(({ one }) => kept.includes(one)), nowhere = failed.filter(one => !here.includes(one)), names = (those: typeof failed) => {
        const items = those.map(one => one.name);
        return globalThis.format?.list ? globalThis.format.list.text(items) : items.join(" · ");
      };
      if (here.length) ports.refused(text("workbench.carry.files-kept", { place: title, files: names(here) }), here[0]!.error);
      if (nowhere.length) ports.refused(text("workbench.carry.files-out", { place: title, files: names(nowhere) }), nowhere[0]!.error);
    },
  }));

const SHOWN = 2;
/** The row itself. It stands where the message box is, and nothing in it moves once it is drawn: what comes later fills a place kept for it. */
export function placesRow(first: readonly LightPlace[], later: Promise<readonly PluginPlace[]> | null, ports: CarryPorts, pick: Pick) {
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
      if (place.refused) node.append(Object.assign(document.createElement("small"), { textContent: place.note ?? place.refused }));
    }
    return node;
  };
  const kept = later ? Array.from({ length: SHOWN + 1 }, () => cell()) : [];
  row.append(...first.map(cell), ...kept);
  row.style.gridTemplateColumns = `repeat(${first.length + (kept.length ? SHOWN : 0)},minmax(0,1fr))${kept.length ? " 56px" : ""}`;
  void (later ?? Promise.resolve([])).then(found => {
    known = true;
    for (const place of found) if (place.plugin && !plugins.has(place.plugin)) plugins.set(place.plugin, place);
    found.slice(0, SHOWN).forEach((place, index) => kept[index]!.replaceWith(cell(place)));
    const rest = found.slice(SHOWN), label = globalThis.t.text("workbench.carry.more");
    if (!rest.length) return;
    const more = cell({ id: "more", title: label, face: glyph("more"), put: (at, given) => pick(label, listed(rest, at, ports, given), at) });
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
    /** In the row, or where the same place stands in the workbench: the Shelf by its button or open beside the work, publishing by its circle, a plugin by its tab. */
    at(hit: Element | null): { readonly element: HTMLElement; readonly place: LightPlace } | null {
      const near = (selector: string) => hit?.closest<HTMLElement>(selector) ?? null;
      const cell = near("[data-carry-place]"), station = near('[data-side-tools] [data-side-plugin^="system.shelf"], [data-side-panel] [data-side-block*="system.shelf"]'), waiting = near('[data-bar-menu="publish"]'), ear = near('.tab-item[data-tab-kind="plugin"]');
      const element = cell ?? station ?? waiting ?? ear;
      const place = cell ? all.get(cell.dataset.carryPlace!) : station ? all.get("shelf") : waiting ? all.get("publish") : ear ? plugins.get(ear.dataset.plugin!) ?? (known ? nowhere : undefined) : undefined;
      return element && place ? { element, place } : null;
    },
    /** The same place with other words on it, where it stands: who the message box is for can change under the drag. */
    change(place: LightPlace) {
      const was = [...row.children].find(node => (node as HTMLElement).dataset.carryPlace === place.id) as HTMLElement | undefined;
      if (!was) return;
      const now = cell(place);
      was.replaceChildren(...now.childNodes);
      all.set(place.id, place);
      was.toggleAttribute("data-refused", Boolean(place.refused));
    },
    shown: () => !row.hidden,
    remove: () => row.remove(),
  };
}
