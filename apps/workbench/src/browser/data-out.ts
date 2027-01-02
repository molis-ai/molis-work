import type { PluginDataExported, PluginDataPlace, PluginDataPlaces, PluginDataUnread } from "@molis-ai/molis-work-contracts/platform/plugin";
import { objectLinkAt } from "@molis-ai/molis-work-contracts/platform/object-link";
import { PLATFORM_RECEIVE_STATION } from "@molis-ai/molis-work-contracts/platform/ui";
import { numberArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { actionButton, element as el } from "./settings/elements.js";

interface DataOut {
  /** Of the space the page is in: `/projects/<id>`. */
  route(path: string): string;
  readonly plugin_id: string;
  /** In the place of a plugin that does not open, where it is the other thing to do about it. */
  readonly first?: boolean;
}

/** The Shelf beside the page they are on, where the page has it; the settings opened by their own address have not, and go to it. */
function beside(event: Event): void {
  const tab = document.querySelector<HTMLElement>(`[data-side-tools] [data-side-plugin^="${PLATFORM_RECEIVE_STATION}"]`)?.dataset.sideTool;
  if (tab && !document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab }, cancelable: true }))) event.preventDefault();
}

/** More than this is in the file's own list and not on the page. */
const SHOWN = 3;
const sizeOf = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1_048_576 ? `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`;
const UNREAD = { library: "workbench.plugin-data.unread-library", table: "workbench.plugin-data.unread-table", values: "workbench.plugin-data.unread-values", file: "workbench.plugin-data.unread-file" } as const satisfies Record<PluginDataUnread["kind"], string>;

const amount = ({ rows, files }: Pick<PluginDataPlace, "rows" | "files">) => [...(rows || !files ? [globalThis.t.text("workbench.plugin-data.place-count", { count: rows })] : []), ...(files ? [globalThis.t.text("workbench.plugin-data.place-files", { count: files })] : [])];
/** How much there is in one place, and what is to be known of it: wherever a place is listed with what the plugin keeps there. */
export const placeWords = (place: PluginDataPlace): string[] => place.refused ? [globalThis.t.text("workbench.plugin-data.place-refused")]
  : [...amount(place), ...(place.recycled ? [globalThis.t.text("workbench.plugin-data.place-recycled")] : []), ...(place.unread ? [globalThis.t.text("workbench.plugin-data.place-unread")] : [])];

/** What is under way, and what came of it until they go on: the settings redraw their rows at any time, and a row drawn anew has it as it was. */
const kept = new Map<string, HTMLElement>();

/**
 * Taking a plugin's data out (batch 114-4), all of it in the place of the one press: which places where there are several, how far it is, and where the
 * file went. What stands in the page is redrawn in full for each, and the keyboard goes on from where it was.
 */
export function dataOut({ route, plugin_id, first = false }: DataOut): HTMLElement {
  const key = `${plugin_id} ${first}`, going = kept.get(key);
  if (going) return going;
  const read = globalThis.t.text, box = el("div", "data-out");
  box.dataset.dataOut = plugin_id;
  // Whoever went on to something else on the page meanwhile is not called back.
  const draw = (focus: HTMLElement, ...parts: (HTMLElement | undefined)[]) => { const at = document.activeElement, here = !at || at === document.body || box.contains(at); box.replaceChildren(...parts.filter(part => part !== undefined)); if (here) focus.focus(); };
  const actions = (...buttons: HTMLElement[]) => { const row = el("div", "data-out__actions"); row.append(...buttons); return row; };
  const press = (key: string, variant: string, run: () => unknown) => { const made = actionButton(read(key), variant); made.addEventListener("click", () => void run()); return made; };
  const line = (text: string, className = "") => { const said = el("p", className, text); said.tabIndex = -1; return said; };
  const begin = () => { const made = press(first ? "workbench.plugin-data.export-first" : "workbench.plugin-data.export", "secondary", look); made.dataset.begin = ""; return made; };
  /** What they chose may be what was refused, so going on begins with what there is. */
  const failed = (failure: unknown) => { const said = line("", "settings-form-error"); said.setAttribute("role", "alert"); molisWorkRequest.show(said, failure, undefined, { read_again: () => void look() }); draw(said, said, actions(press("workbench.plugin-data.not-now", "ghost", () => leave()))); };
  const leave = (said?: string) => { kept.delete(key); const back = begin(), told = said ? line(said, "settings-muted") : undefined; told?.setAttribute("role", "status"); draw(back, told, actions(back)); };
  const busy = (text: HTMLElement, ...beside: HTMLElement[]) => { const row = el("div", "data-out__busy"), ring = el("span", "mw-spinner"); ring.setAttribute("aria-hidden", "true"); row.append(ring, text, ...beside); return row; };

  async function look(): Promise<void> {
    const looking = line(read("workbench.plugin-data.reading"));
    looking.setAttribute("role", "status");
    kept.delete(key);
    draw(looking, busy(looking));
    let found: PluginDataPlaces;
    try { found = await molisWorkRequest<PluginDataPlaces>(route("/api/plugin-trust/data/places"), { body: { plugin_id }, readOnly: true }); } catch (failure) { failed(failure); return; }
    if (!box.isConnected) return;
    const { places, unopened = 0 } = found, [only] = places;
    if (!only) { leave([read("workbench.plugin-data.none"), ...(unopened ? [read("workbench.plugin-data.unopened", { count: unopened })] : [])].join(" ")); return; }
    // One place and nothing to choose about it: the press already said it.
    if (places.length === 1 && !unopened && !only.earlier && !only.recycled && !only.refused) await take(places, false); else ask(places, unopened);
  }

  function ask(places: readonly PluginDataPlace[], unopened: number): void {
    const group = el("div", "data-out__ask"), title = line(read("workbench.plugin-data.which")), start = press("workbench.plugin-data.start", first ? "secondary" : "primary", () => take(places.filter(place => picked.has(place.project_id)), old?.checked === true));
    const picked = new Set(places.filter(place => !place.recycled && !place.refused).map(place => place.project_id)), count = places.reduce((sum, { earlier = 0 }) => sum + earlier, 0);
    const choice = (text: string, detail: string, checked: boolean, disabled = false) => { const row = el("label", "mw-check-row data-out__place"), tick = el("input", "mw-check", null, { type: "checkbox", checked, disabled }), words = el("span", "", text); if (detail) words.append(el("small", "", detail)); row.append(tick, words); return { row, tick }; };
    const enough = () => { start.disabled = !picked.size; };
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", title.textContent!);
    const rows = places.map(place => {
      const { row, tick } = choice(place.name, placeWords(place).join(" · "), picked.has(place.project_id), place.refused === true);
      tick.addEventListener("change", () => { if (tick.checked) picked.add(place.project_id); else picked.delete(place.project_id); enough(); });
      return row;
    });
    const { row: oldRow, tick: old } = count ? choice(read("workbench.plugin-data.earlier", { count }), "", false) : { row: undefined, tick: undefined };
    enough();
    kept.set(key, box);
    group.append(title, ...rows, ...(oldRow ? [oldRow] : []), ...(unopened ? [line(read("workbench.plugin-data.unopened", { count: unopened }), "settings-muted")] : []), actions(start, press("workbench.plugin-data.not-now", "ghost", () => leave())));
    draw(title, group);
  }

  async function take(places: readonly PluginDataPlace[], earlier: boolean): Promise<void> {
    const total = Math.max(1, places.reduce((sum, place) => sum + place.rows + place.files + (earlier ? place.earlier ?? 0 : 0), 0)), stop = new AbortController(), far = line("");
    const tell = (part: number) => { far.textContent = read("workbench.plugin-data.running", { done: numberArg(Math.min(total, Math.floor(part * total)), "decimal"), total: numberArg(total, "decimal") }); };
    tell(0);
    const cancel = press("workbench.plugin-data.cancel", "ghost", () => stop.abort());
    kept.set(key, box);
    draw(cancel, busy(far, cancel));
    // Once it goes onto the Shelf there is nothing left to cancel.
    const on = (event: { stage?: string; progress?: number }) => { if (event.progress !== undefined) tell(event.progress); if (event.stage === "shelf") { const held = document.activeElement === cancel; cancel.remove(); if (held) far.focus(); } };
    let made: PluginDataExported;
    try {
      made = await molisWorkRequest.stream<PluginDataExported>(route("/api/plugin-trust/data/export"), { body: { plugin_id, spaces: places.map(place => place.project_id), ...(earlier ? { earlier } : {}) }, signal: stop.signal, onProgress: on });
    } catch (failure) { if (stop.signal.aborted) leave(read("workbench.plugin-data.cancelled")); else failed(failure); return; }
    done(made);
  }

  function done(made: PluginDataExported): void {
    const what = globalThis.listArg(amount(made)), size = sizeOf(made.size_bytes), { unread, left_out, file_id, shelf_item_id, filename } = made;
    const said = line(read(file_id ? "workbench.plugin-data.too-large" : "workbench.plugin-data.on-shelf", { what, size })), link = el("a", "mw-btn mw-btn--sm mw-btn--primary", read(file_id ? "workbench.plugin-data.save" : "workbench.plugin-data.open-shelf"));
    said.setAttribute("role", "status");
    if (file_id) { link.href = route(`/api/plugin-trust/data/file/${encodeURIComponent(file_id)}`); link.download = filename; }
    else if (shelf_item_id) { link.href = objectLinkAt(route(""), { surface: PLATFORM_RECEIVE_STATION, id: shelf_item_id, title: filename }); link.className = "mw-btn mw-btn--sm mw-btn--secondary"; link.addEventListener("click", beside); }
    const missed = unread.slice(0, SHOWN).map(({ kind, place, name = "", read: count = 0 }) => line(read(UNREAD[kind], { place, name, count })));
    if (unread.length > SHOWN) missed.push(line(read("workbench.plugin-data.unread-more", { count: unread.length - SHOWN })));
    for (const one of missed) one.dataset.warn = "";
    draw(said, said, ...missed, ...(left_out ? [line(read("workbench.plugin-data.left-out", { count: left_out }), "settings-muted")] : []), actions(link, press("workbench.plugin-data.again", "ghost", look), press("workbench.assistant-notice.dismiss", "ghost", () => leave())));
  }

  box.append(actions(begin()));
  return box;
}
