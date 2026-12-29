import type { DirectoryPageQuery } from "@molis-ai/molis-work-plugin-sdk";
import type { UiPageData } from "@molis-ai/molis-work-contracts/platform/ui";
import { composing, isAbortError, readStoredJson, writeStoredJson } from "@molis-ai/molis-work-plugin-sdk/browser";
import { FEED_PAGE_SIZE } from "../constants.js";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FeedStageData, FeedReaderData } from "../query-actions.js";
import type { FeedHost, FeedPage } from "./factory.js";
import { buildFeedStageUiModel, buildFeedReaderUiModel } from "./stage-ui.js";
import { renderFeedWorkbench, renderPersistedFeedItemDetail, renderSourceWorkbench } from "./workbench.js";
import { mountReaderNavigation } from "./reader-navigation.js";
import { createStageActions, ENTRY, shownFeedRow, type FeedScrollState, type FeedStageState } from "./stage-actions.js";

const uiText = globalThis.t;

const CONTROL_KEYS = ["data-feed-view", "data-feed-filter-trigger", "data-feed-filter-reset", "data-feed-current-sync", "data-feed-entry-id", "data-feed-page", "data-feed-material-page",
  "data-feed-action", "data-open-source-record", "data-retry-feed-detail"] as const;

/** Find the same reading control after a refresh or a language change. */
export function feedFocusReplacement(focused: Element, next: ParentNode): HTMLElement | null {
  if (focused.hasAttribute("data-feed-collapse") && next instanceof HTMLElement && next.hasAttribute("data-feed-detail")) return next.querySelector("[data-feed-collapse]");
  const file = focused.closest<HTMLElement>("[data-feed-attachment]")?.dataset.feedAttachment;
  if (file) return next.querySelector(`[data-feed-attachment="${CSS.escape(file)}"] [data-feed-attachment-action="${focused.getAttribute("data-feed-attachment-action")}"]`);
  if (focused.matches("[data-feed-more] summary")) return next.querySelector("[data-feed-more] summary");
  const receipt = focused.parentElement?.dataset.feedReceipt;
  if (receipt) return next.querySelector(`[data-feed-receipt="${CSS.escape(receipt)}"] summary`);
  if (focused.hasAttribute("data-feed-collapse")) {
    const id = focused.closest<HTMLElement>("[data-feed-entry-detail]")?.dataset.feedEntryDetail;
    return id ? next.querySelector<HTMLElement>('[data-feed-entry-detail="' + CSS.escape(id) + '"] [data-feed-collapse]') : null;
  }
  if (focused.hasAttribute("data-feed-filter-option")) {
    const group = CSS.escape(focused.getAttribute("data-feed-filter-option")!);
    const value = CSS.escape(focused.getAttribute("data-feed-filter-value")!);
    return next.querySelector<HTMLElement>(`[data-feed-filter-option="${group}"][data-feed-filter-value="${value}"]`);
  }
  const key = CONTROL_KEYS.find(name => focused.hasAttribute(name));
  if (key === "data-feed-page" || key === "data-feed-material-page") return next.querySelector<HTMLElement>(`[${key}]:not([hidden])`);
  if (key) return next.querySelector<HTMLElement>(`[${key}="${CSS.escape(focused.getAttribute(key)!)}"]`);
  if (focused.localName !== "summary") return null;
  const details = focused.parentElement;
  if (details?.matches(".feed-materials")) return next.querySelector<HTMLElement>(".feed-materials > summary");
  const material = details?.dataset.feedMaterialContent;
  return material === undefined ? null : next.querySelector<HTMLElement>(`[data-feed-material-content="${CSS.escape(material)}"] > summary`);
}

/** Initial mount, source history and subsequent updates use the same detached page. */
export function feedSurface(host: FeedHost, reply: UiPageData<unknown>): HTMLElement {
  const model = buildFeedStageUiModel(reply as UiPageData<FeedStageData>, host.route(""));
  const template = document.createElement("template");
  const draw = host.mount?.surface === "source-workbench" ? renderSourceWorkbench : renderFeedWorkbench;
  template.innerHTML = draw(model);
  const element = template.content.firstElementChild;
  if (!(element instanceof HTMLElement)) throw new Error(globalThis.t.text("feed.factory.could-not-refresh-feed"));
  return element;
}

export async function refreshSurface(host: FeedHost, input: Record<string, string>, signal: AbortSignal): Promise<HTMLElement> {
  const page = await host.view.readData({ input, signal });
  signal.throwIfAborted();
  return feedSurface(host, page);
}

function feedDetail(host: FeedHost, reply: UiPageData<unknown>): string {
  return renderPersistedFeedItemDetail(buildFeedReaderUiModel(reply as UiPageData<FeedReaderData>, host.route("")));
}

/** How long typing in search pauses before the list is read again (the same pause as Todo's search). */
const SEARCH_PAUSE_MS = 250;

/** The list's filter controls (search is read on input, these on change). */
export const FILTER_FIELDS = "[data-feed-source-filter],[data-feed-type-filter],[data-feed-time-filter],[data-feed-status-filter],[data-feed-sort]";

const FILTER_DEFAULTS = { search: "", "source-filter": "all", "type-filter": "all", "time-filter": "all", "status-filter": "active", sort: "newest" };

function restoreMaterialDisclosure(detail: Element, previous: Element | null, open: boolean | undefined): void {
  if (open === undefined) return;
  const materials = detail.querySelector<HTMLDetailsElement>(".feed-materials");
  if (!materials) return;
  materials.open = open;
  for (const expanded of previous?.querySelectorAll<HTMLElement>("[data-feed-material-content][open]") ?? []) {
    const contents = materials.querySelector<HTMLDetailsElement>(`[data-feed-material-content="${CSS.escape(expanded.dataset.feedMaterialContent!)}"]`);
    if (contents) contents.open = true;
  }
}

type ReadingPosition = { readonly detail: HTMLElement | null; readonly top: number; readonly materialsOpen?: boolean };

function replaceDetail(slot: HTMLElement, detail: HTMLElement, kept: ReadingPosition | undefined, settle: (node: HTMLElement) => void): void {
  const live = slot.querySelector<HTMLElement>("[data-feed-detail]");
  const top = kept && (live ? slot.scrollTop : kept.top);
  const focused = slot.ownerDocument.hasFocus() ? slot.ownerDocument.activeElement : null;
  const replacement = focused && slot.contains(focused) ? feedFocusReplacement(focused, detail) : null;
  if (kept) {
    const previous = live ?? kept.detail;
    for (const opened of previous?.querySelectorAll<HTMLDetailsElement>("[data-feed-more][open], [data-feed-receipt][open]") ?? []) {
      const selector = opened.dataset.feedReceipt ? `[data-feed-receipt="${CSS.escape(opened.dataset.feedReceipt)}"]` : "[data-feed-more]";
      const disclosure = detail.querySelector<HTMLDetailsElement>(selector);
      if (disclosure) disclosure.open = true;
    }
    restoreMaterialDisclosure(detail, previous, previous?.querySelector<HTMLDetailsElement>(".feed-materials")?.open ?? kept.materialsOpen);
  }
  slot.replaceChildren(detail);
  settle(detail);
  if (top !== undefined) slot.scrollTop = top;
  replacement?.focus({ preventScroll: true });
}

const detailOf = (id: string) => '[data-feed-detail="' + CSS.escape(id) + '"]';

/** The row's read ring turns as the article is marked read, before the list is read again. */
function markRowRead(row: HTMLElement): void {
  const mark = row.querySelector<HTMLElement>(".feed-entry-read");
  const ring = mark?.querySelector<SVGElement>("svg.mw-state-ring"), label = mark?.querySelector<HTMLElement>("[data-feed-read-state]");
  if (ring) ring.dataset.mwState = "read";
  if (label) label.textContent = uiText.text("feed.stage.read");
}

function showDetailPlaceholder(page: FeedPage, text: string, retry = false): void {
  const empty = page.q("[data-feed-detail-empty]");
  if (!empty) return;
  empty.hidden = false;
  const title = page.q("[data-feed-detail-empty-title]", empty);
  if (title) title.textContent = text;
  const button = page.q("[data-retry-feed-detail]", empty);
  if (button) button.hidden = !retry;
}

function applyStageFilter(
  page: FeedPage,
  state: FeedStageState,
  preferences: string,
  value: (name: string, fallback: string) => string,
  collapse: () => boolean,
): void {
  const { host, q, all } = page;
  const rows = all(ENTRY), query = value("search", "").trim().toLocaleLowerCase();
  const source = value("source-filter", "all"), provider = value("type-filter", "all"), time = value("time-filter", "all"), status = value("status-filter", "active"), sort = value("sort", "newest");
  const visible = rows.filter(row => {
    const data = row.dataset, age = Date.now() - Date.parse(data.feedEntryTime || "");
    const match = state.focusedItem ? data.feedEntryId === state.focusedItem : q("[data-feed-page]") ? true : (page.selection === "all" || (data.feedEntryTask || data.feedEntrySourceId) === page.selection) && (source === "all" || data.feedEntrySource === source) && (provider === "all" || data.feedEntryProvider === provider)
      && (time === "all" || age >= 0 && age <= ({ day: 1, week: 7, month: 30 }[time] ?? 0) * 86400000)
      && (status === "all" || status === "active" ? status === "all" || data.feedEntryStatus !== "archived" : data.feedEntryStatus === status)
      && (!query || (data.feedEntrySearch || "").includes(query)) && (state.quick === "unread" ? data.feedEntryRead !== "read" : state.quick === "saved" ? data.feedEntryStatus === "saved" : true);
    (row.closest<HTMLElement>("[data-feed-item-wrap]") || row).hidden = !match;
    return match;
  });
  const body = q("[data-feed-rows]");
  if (!q("[data-feed-page]")) rows.sort((a, b) => sort === "source" ? (a.dataset.feedEntrySource || "").localeCompare(b.dataset.feedEntrySource || "") : sort === "title" ? (a.dataset.feedEntryTitle || "").localeCompare(b.dataset.feedEntryTitle || "") : sort === "oldest" ? (a.dataset.feedEntryTime || "").localeCompare(b.dataset.feedEntryTime || "") : (b.dataset.feedEntryTime || "").localeCompare(a.dataset.feedEntryTime || "")).forEach(row => body?.append(row.closest("[data-feed-item-wrap]") || row));
  const count = q("[data-feed-result-count]"), failed = q("[data-feed-refresh-error]")?.hidden === false;
  if (count) { count.hidden = failed; count.textContent = uiText.text("feed.stage.count-count", { count: visible.length }); }
  const empty = q("[data-feed-empty]");
  if (empty) empty.hidden = failed || visible.length > 0;
  if (state.selected && !visible.some(row => row.dataset.feedEntryId === state.selected)) collapse();
  const first = visible.find(row => row.dataset.feedEntryId === state.selected) || visible[0];
  rows.forEach(row => row.tabIndex = row === first ? 0 : -1);
  all("[data-feed-quick]").forEach(button => { button.classList.toggle("is-current", button.dataset.feedQuick === state.quick); button.setAttribute("aria-pressed", String(button.dataset.feedQuick === state.quick)); });
  const values: Record<string, string> = { source, type: provider, time, status, sort };
  all("[data-feed-filter-option]").forEach(option => { const active = values[option.dataset.feedFilterOption!] === option.dataset.feedFilterValue; option.setAttribute("aria-checked", String(active)); option.tabIndex = active ? 0 : -1; });
  const filters = Number(source !== "all") + Number(provider !== "all") + Number(time !== "all") + Number(status !== "active");
  const activeCount = filters + Number(sort !== "newest");
  const badge = q("[data-feed-filter-badge]"), reset = q<HTMLButtonElement>("[data-feed-filter-reset]");
  if (badge) { badge.textContent = String(activeCount); badge.hidden = activeCount === 0; }
  if (reset) reset.disabled = activeCount === 0;
  if (empty) {
    const filtered = Boolean(query || filters || state.quick !== "all");
    all("[data-feed-empty-title], [data-feed-add-toggle]", empty).forEach(node => node.hidden = filtered);
    all("[data-feed-no-results], [data-feed-clear-filters]", empty).forEach(node => node.hidden = !filtered);
  }
  q("[data-feed-filter-trigger]")?.classList.toggle("is-active", activeCount > 0);
  if (q("[data-feed-list]") && host.scope.alive && host.scope.visible) writeStoredJson(preferences, { quick: state.quick, fields: { search: value("search", ""), "source-filter": source, "type-filter": provider, "time-filter": time, "status-filter": status, sort } }, "session");
}

function buildStageQueryInput(page: FeedPage, state: FeedStageState, value: (name: string, fallback: string) => string): Record<string, string> {
  if (state.focusedItem) return { filter: JSON.stringify({ item_id: state.focusedItem, status: "all" }) };
  const input: Record<string, string> = { status: state.quick === "saved" ? "saved" : value("status-filter", "active"), sort: value("sort", "newest") };
  if (page.selection !== "all") input.source_id = page.selection;
  const search = value("search", "").trim();
  if (search) input.search = search;
  const source = value("source-filter", "all");
  if (source !== "all") input.source_label = source;
  const provider = value("type-filter", "all");
  if (provider !== "all") input.provider = provider;
  if (state.quick === "unread") input.unread = "true";
  const days = { day: 1, week: 7, month: 30 }[value("time-filter", "all")];
  if (days) input.since = new Date(Date.now() - days * 86400000).toISOString();
  return { page_size: String(state.depth), filter: JSON.stringify(input) };
}

async function loadPersistedDetail(
  page: FeedPage,
  state: FeedStageState,
  id: string,
  itemId: string,
  slot: HTMLElement,
  hadDetail: boolean,
  kept: FeedScrollState | undefined,
  signal: AbortSignal,
  more: string | undefined,
  check: () => void,
  settle: (node: Element) => void,
  publish: () => void,
): Promise<HTMLElement | null> {
  const { host } = page;
  const controller = state.detailRequest = new AbortController();
  if (!hadDetail) showDetailPlaceholder(page, uiText.text("feed.stage.loading-item"));
  try {
    const lifetime = AbortSignal.any([controller.signal, signal, page.signal()]);
    const input: Record<string, string> = { page_size: String(more ? FEED_PAGE_SIZE : state.materialDepth) };
    if (more) input.cursor = more;
    const reply = await host.view.readData({ object: { id: itemId, surface: "persisted-detail" }, input, signal: lifetime });
    await page.unpressed();
    lifetime.throwIfAborted();
    check();
    if (state.selected !== id || state.detailRequest !== controller) return null;
    const detail = new DOMParser().parseFromString(feedDetail(host, reply), "text/html").querySelector<HTMLElement>(detailOf(id));
    if (!detail) throw new Error(uiText.text("feed.stage.item-detail-response-incomplete"));
    const source = detail.querySelector<HTMLElement>("[data-open-source-record]");
    if (source && !page.q('[data-feed-task="' + CSS.escape(source.dataset.openSourceRecord!) + '"]')) source.remove();
    if (more && kept?.detail) {
      const loaded = [...kept.detail.querySelectorAll(".feed-materials > ul > li")];
      const list = detail.querySelector(".feed-materials > ul");
      if (list) {
        list.prepend(...loaded.map(node => node.cloneNode(true)));
        state.materialDepth += FEED_PAGE_SIZE;
        const count = detail.querySelector(".feed-materials > summary small");
        if (count) count.textContent = uiText.text("feed.ui.count-count-2", { count: list.children.length });
      } else {
        const materials = kept.detail.querySelector(".feed-materials")?.cloneNode(true) as HTMLElement | undefined;
        if (materials) { materials.querySelector("[data-feed-material-page]")?.remove(); detail.querySelector(".feed-rich-content")?.after(materials); }
      }
    }
    replaceDetail(slot, detail, kept?.id === id ? kept : undefined, settle);
    publish();
    return detail;
  } catch (error) {
    if (isAbortError(error)) return null;
    if (state.selected === id && state.detailRequest === controller) {
      try { check(); if (hadDetail) page.error(error); else showDetailPlaceholder(page, molisWorkRequest.text(error, uiText.text("feed.stage.could-not-load-item")), true); }
      catch { /* A departed reader keeps no late result. */ }
    }
    return null;
  } finally {
    if (state.detailRequest === controller) state.detailRequest = null;
  }
}

async function markOwedRead(page: FeedPage, state: FeedStageState, id: string, itemId: string, persisted: boolean, row: HTMLElement, detail: HTMLElement | null, check: () => void): Promise<void> {
  if (state.readOwed !== id) return;
  if (!persisted || row.dataset.feedEntryRead === "read") { state.readOwed = ""; return; }
  if (row.dataset.feedReadPending === "true") return;
  row.dataset.feedReadPending = "true";
  try {
    await page.api("/items/" + encodeURIComponent(itemId) + "/read", "POST", {});
    if (page.holds(check)) {
      if (state.readOwed === id) state.readOwed = "";
      row.dataset.feedEntryRead = "read";
      if (detail) detail.dataset.feedDetailRead = "read";
      markRowRead(row);
    }
    void page.refreshSubject("feed_item", itemId).catch(page.error);
  } catch (error) {
    page.failed(check, error, () => page.error(error));
  } finally {
    delete row.dataset.feedReadPending;
  }
}

/** Feed's list/reader, within this one surface. No source directory or pane DOM is read here. */
export function feedStage(page: FeedPage) {
  const { host, q, all } = page;
  const preferenceKey = () => "feed:filters:" + (host.mount?.surface || "workbench") + ":" + host.placeKey;
  let preferences = preferenceKey();
  const state: FeedStageState = { depth: FEED_PAGE_SIZE, materialDepth: FEED_PAGE_SIZE, focusedItem: "", selected: "", quick: "all", detailRequest: null, readOwed: "" };
  const fitFilter = () => {
    const panel = q("[data-feed-filter-panel]");
    if (!panel || panel.hidden) return;
    // A selected source adds a row above the filter. Measure where this pane actually put it.
    panel.style.setProperty("--feed-filter-top", panel.getBoundingClientRect().top + "px");
  };
  const setFilterOpen = (open: boolean, scrollTop?: number) => {
    const panel = q("[data-feed-filter-panel]");
    if (!panel) return;
    panel.hidden = !open;
    q("[data-feed-filter-trigger]")?.setAttribute("aria-expanded", String(open));
    if (open) { fitFilter(); if (scrollTop !== undefined) panel.scrollTop = scrollTop; }
  };
  const setFilters = (saved?: { quick?: string; fields?: Record<string, string> }) => {
    state.quick = saved?.quick === "unread" || saved?.quick === "saved" ? saved.quick : "all";
    for (const [name, initial] of Object.entries(FILTER_DEFAULTS)) {
      const field = q<HTMLInputElement | HTMLSelectElement>("[data-feed-" + name + "]");
      const value = saved?.fields?.[name];
      if (field) field.value = typeof value === "string" ? value : initial;
    }
  };
  const restoreFilters = () => setFilters(readStoredJson<{ quick?: string; fields?: Record<string, string> } | undefined>(preferences, undefined, "session") ?? undefined);
  restoreFilters();
  const value = (name: string, fallback: string) => q<HTMLInputElement | HTMLSelectElement>("[data-feed-" + name + "]")?.value || fallback;
  const expanded = (open: boolean) => { host.root.dataset.expanded = String(open); const area = q("[data-feed-stage-workspace]"); if (area) area.hidden = !open; };
  // Hidden lists report zero scrollTop. A refresh while reading must keep the last visible position.
  let unmountReader: (() => void) | undefined;
  host.scope.own(() => unmountReader?.());
  let listTop: number | undefined;
  const rememberList = () => { listTop ??= q("[data-feed-list]")?.scrollTop; };
  const collapse = () => {
    unmountReader?.();
    unmountReader = undefined;
    const focused = Boolean(state.focusedItem);
    state.focusedItem = ""; state.selected = ""; state.detailRequest?.abort();
    expanded(false);
    if (!focused && listTop !== undefined) {
      const list = q("[data-feed-list]");
      if (list) list.scrollTop = listTop;
      listTop = undefined;
    }
    all("[data-feed-entry-detail], [data-feed-detail]").forEach(node => node.hidden = true);
    all(ENTRY).forEach(node => { node.classList.remove("is-selected", "is-open"); node.setAttribute("aria-selected", "false"); node.setAttribute("aria-expanded", "false"); });
    host.root.setAttribute("data-assistant-context", JSON.stringify({ plugin_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51", surface_title: "Feed" }));
    return focused;
  };
  // A single mounted list can follow the person from one tab to another, even for the same source.
  const syncPlace = () => { const next = preferenceKey(); if (preferences === next) return false; preferences = next; collapse(); restoreFilters(); return true; };
  const slotOf = (id: string) => q('[data-feed-entry-detail="' + CSS.escape(id) + '"] [data-feed-item-slot]');
  const select = async (id: string, read = false, kept?: FeedScrollState, reloadDetail = true, signal = page.signal(), more?: string): Promise<void> => {
    signal.throwIfAborted();
    const row = all(ENTRY).find(entry => entry.dataset.feedEntryId === id && shownFeedRow(entry));
    if (!row) return;
    if (id !== state.selected) { page.change(); signal = page.signal(); state.materialDepth = FEED_PAGE_SIZE; state.readOwed = ""; }
    state.selected = id;
    if (read) {
      rememberList();
      state.readOwed = id;
      // Reading immediately removes this message from an unread query. Keep reading it until Back.
      if (state.quick === "unread") state.focusedItem = id;
    }
    const check = page.guard(); state.detailRequest?.abort(); state.detailRequest = null;
    all(ENTRY).forEach(node => { const active = node === row; node.classList.toggle("is-selected", active); node.classList.toggle("is-open", active); node.setAttribute("aria-selected", String(active)); node.setAttribute("aria-expanded", String(active)); node.tabIndex = active ? 0 : -1; });
    all("[data-feed-entry-detail]").forEach(node => node.hidden = node.dataset.feedEntryDetail !== id);
    const fromRow = read && row === row.ownerDocument?.activeElement;
    const cached = q(detailOf(id));
    if (cached) cached.hidden = false;
    expanded(true);
    if (fromRow) q("[data-feed-entry-detail]:not([hidden]) [data-feed-collapse]")?.focus({ preventScroll: true });
    const itemId = row.dataset.feedItemId || id, persisted = row.dataset.feedEntryPersisted === "true";
    const publish = () => {
      const revision = Number(q(detailOf(id) + " [data-feed-revision]")?.dataset.feedRevision);
      host.root.setAttribute("data-assistant-context", JSON.stringify({ plugin_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51", surface_title: "Feed", ...(persisted ? { object: { kind: "feed_item", id: itemId, title: row.dataset.feedEntryTitle || "", ...(revision > 0 ? { version: revision } : {}) } } : {}) }));
    };
    // A refresh draws the page again: the item being read keeps its text and the reader's place while it is read again, and does not arrive a second time.
    const slot = slotOf(id), carried = kept?.id === id && slot && !cached && kept.detail, settle = (node: Element) => { if (carried) node.getAnimations().forEach(motion => motion.finish()); };
    if (carried) { slot.replaceChildren(carried); settle(carried); }
    if (kept?.id === id && slot) slot.scrollTop = kept.top;
    publish();
    let detail = cached || carried || null;
    if ((!detail || reloadDetail && kept) && persisted && slot) {
      detail = await loadPersistedDetail(page, state, id, itemId, slot, Boolean(detail), kept, signal, more, check, settle, publish);
      if (!detail) return;
    }
    check();
    unmountReader?.();
    if (detail) detail.hidden = false;
    unmountReader = detail && slot ? mountReaderNavigation(slot, detail) : undefined;
    if (slot) slot.toggleAttribute("data-scrolled", slot.scrollTop > 4);
    const empty = q("[data-feed-detail-empty]");
    if (empty) empty.hidden = Boolean(detail);
    await markOwedRead(page, state, id, itemId, persisted, row, detail, check);
  };
  const filter = () => applyStageFilter(page, state, preferences, value, collapse);
  const queryInput = () => buildStageQueryInput(page, state, value);
  const reload = () => { state.focusedItem = ""; state.depth = FEED_PAGE_SIZE; page.change(); filter(); void page.refresh().catch(page.error); };
  // Search reads the list once typing pauses, not on every key (UXP-21); a composition (Chinese input) counts once it ends. What
  // was typed is kept for this place at once, so leaving within the pause loses nothing.
  let inComposition = false, searchTimer = 0;
  const searchSoon = () => { filter(); clearTimeout(searchTimer); searchTimer = window.setTimeout(() => { searchTimer = 0; if (host.scope.alive) reload(); }, SEARCH_PAUSE_MS); };
  host.scope.own(() => { clearTimeout(searchTimer); searchTimer = 0; });
  page.listen("compositionstart", event => { if (event.target instanceof Element && event.target.matches("[data-feed-search]")) inComposition = true; });
  page.listen("compositionend", event => { if (event.target instanceof Element && event.target.matches("[data-feed-search]")) { inComposition = false; searchSoon(); } });
  page.listen("input", event => { if (!inComposition && !(event instanceof InputEvent && composing(event)) && event.target instanceof Element && event.target.matches("[data-feed-search]")) searchSoon(); });
  page.listen("change", event => { if (event.target instanceof Element && event.target.matches(FILTER_FIELDS)) reload(); });
  page.listen("scroll", event => { if (event.target instanceof HTMLElement && event.target.matches(".feed-stage-item-detail")) event.target.toggleAttribute("data-scrolled", event.target.scrollTop > 4); });
  const scroll = (): FeedScrollState => {
    const detail = q(detailOf(state.selected));
    return { list: q("[data-feed-list]")?.scrollTop ?? 0, id: state.selected, detail, top: slotOf(state.selected)?.scrollTop ?? 0,
      materialsOpen: detail?.querySelector<HTMLDetailsElement>(".feed-materials")?.open };
  };
  const click = createStageActions(page, state, value, setFilters, setFilterOpen, collapse, filter, reload, scroll, select);
  host.scope.own(() => state.detailRequest?.abort());
  const open = async (id: string) => {
    rememberList();
    if (!all(ENTRY).some(row => row.dataset.feedEntryId === id && shownFeedRow(row))) { state.focusedItem = id; state.depth = FEED_PAGE_SIZE; await page.refresh(); }
    await select(id, true);
  };
  const refreshSelectedDetail = async (signal: AbortSignal, kept = scroll(), reread = true) => { if (state.selected) await select(state.selected, false, kept, reread, signal); };
  const detailAffected = (subjects?: readonly ActionSubject[]) => {
    if (!subjects?.length) return true;
    const source = state.selected && q('[data-feed-entry-id="' + CSS.escape(state.selected) + '"]')?.dataset.feedEntrySourceId;
    return subjects.some(row => row.kind === "feed_item" && row.id === state.selected || row.kind === "source" && row.id === source || row.kind === "feed_rule");
  };
  // Only an explicit directory-page request replaces this tab's filters. An individual article keeps them.
  const showDirectory = ({ search, filters }: DirectoryPageQuery) => {
    clearTimeout(searchTimer);
    collapse();
    setFilterOpen(false);
    const choices = new Map(filters?.map(({ id, value }) => [id, value]));
    setFilters({ quick: choices.get("status"), fields: {
      search: search ?? "", "time-filter": choices.get("time") ?? "all", sort: choices.get("order") ?? "newest",
    } });
    listTop = undefined;
    q("[data-feed-list]")?.scrollTo(0, 0);
  };
  return { open, showDirectory, fitFilter, setFilterOpen, refreshSelectedDetail, detailAffected, syncPlace, clearFocus: () => { state.focusedItem = ""; }, queryInput,
    hasPreferences: () => state.quick !== "all" || queryInput().filter !== JSON.stringify({ status: "active", sort: "newest" }),
    resetPage: () => { state.depth = FEED_PAGE_SIZE; }, keepDepth: () => { state.depth += FEED_PAGE_SIZE; },
    select, collapse, filter, click, scroll, restoreScroll: (kept: FeedScrollState, reread: boolean, signal: AbortSignal) => {
      const list = q("[data-feed-list]");
      if (list && !state.selected && !state.focusedItem) {
        list.scrollTop = listTop ?? kept.list;
        listTop = undefined;
      }
      return refreshSelectedDetail(signal, kept, reread);
    } };
}
