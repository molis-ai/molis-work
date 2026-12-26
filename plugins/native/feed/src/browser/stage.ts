import type { UiPageData } from "@molis-ai/molis-work-contracts/platform/ui";
import { composing, INTERACTION_CREDENTIAL_TTL_MS, isCraftStill, readStoredJson, reflow, waitForMotion, writeStoredJson } from "@molis-ai/molis-work-plugin-sdk/browser";
import { FEED_PAGE_SIZE } from "../constants.js";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FeedStageData, FeedReaderData } from "../query-actions.js";
import type { FeedHost, FeedPage } from "./factory.js";
import { buildFeedStageUiModel, buildFeedReaderUiModel } from "./stage-ui.js";
import { renderFeedWorkbench, renderPersistedFeedItemDetail, renderSourceWorkbench } from "./workbench.js";

const uiText = globalThis.t;

const CONTROL_KEYS = ["data-feed-view", "data-feed-filter-trigger", "data-feed-filter-reset", "data-feed-current-sync", "data-feed-entry-id", "data-feed-page", "data-feed-material-page",
  "data-feed-action", "data-open-source-record", "data-retry-feed-detail"] as const;

/** Find the same reading control after a refresh or a language change. */
export function feedFocusReplacement(focused: Element, next: ParentNode): HTMLElement | null {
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

const ENTRY = "[data-feed-entry-id]";
/** How long typing in search pauses before the list is read again (the same pause as Todo's search). */
const SEARCH_PAUSE_MS = 250;

/** How long after a press a file can still be handed to the computer's program: what the shell allows, less the time the press and the call take. */
const OPENS_WITHIN_MS = INTERACTION_CREDENTIAL_TTL_MS - 1_000;

/** What a reader button's write is said to have done once the person is no longer looking at the message. */
const ACTION_DONE: Readonly<Record<string, string>> = Object.freeze({
  save: "feed.ui.saved-material",
  inbox: "feed.ui.added-inbox",
});

/** The list's filter controls (search is read on input, these on change). */
export const FILTER_FIELDS = "[data-feed-source-filter],[data-feed-type-filter],[data-feed-time-filter],[data-feed-status-filter],[data-feed-sort]";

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
  const replacement = focused && live?.contains(focused) ? feedFocusReplacement(focused, detail) : null;
  if (kept) {
    const previous = live ?? kept.detail;
    restoreMaterialDisclosure(detail, previous, previous?.querySelector<HTMLDetailsElement>(".feed-materials")?.open ?? kept.materialsOpen);
  }
  slot.replaceChildren(detail); settle(detail);
  if (top !== undefined) slot.scrollTop = top;
  replacement?.focus({ preventScroll: true });
}

/** Feed's list/reader, within this one surface. No source directory or pane DOM is read here. */
export function feedStage(page: FeedPage) {
  const { host, q, all } = page;
  let depth = FEED_PAGE_SIZE, materialDepth = FEED_PAGE_SIZE, focusedItem = "";
  let selected = "", quick = "all", detailRequest: AbortController | null = null;
  // An opened item is marked read once its detail is shown. A refresh that takes its reading over keeps that promise.
  let readOwed = "";
  const preferenceKey = () => "feed:filters:" + (host.mount?.surface || "workbench") + ":" + host.placeKey;
  let preferences = preferenceKey();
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
    if (open) {
      fitFilter();
      if (scrollTop !== undefined) panel.scrollTop = scrollTop;
    }
  };
  const defaults = { search: "", "source-filter": "all", "type-filter": "all", "time-filter": "all", "status-filter": "active", sort: "newest" };
  const setFilters = (saved?: { quick?: string; fields?: Record<string, string> }) => {
    quick = saved?.quick === "unread" || saved?.quick === "saved" ? saved.quick : "all";
    for (const [name, initial] of Object.entries(defaults)) {
      const field = q<HTMLInputElement | HTMLSelectElement>("[data-feed-" + name + "]");
      const value = saved?.fields?.[name];
      if (field) field.value = typeof value === "string" ? value : initial;
    }
  };
  const restoreFilters = () => {
    setFilters(readStoredJson<{ quick?: string; fields?: Record<string, string> } | undefined>(preferences, undefined, "session") ?? undefined);
  };
  restoreFilters();
  const value = (name: string, fallback: string) => q<HTMLInputElement | HTMLSelectElement>("[data-feed-" + name + "]")?.value || fallback;
  const expanded = (open: boolean) => { host.root.dataset.expanded = String(open); const area = q("[data-feed-stage-workspace]"); if (area) area.hidden = !open; };
  const collapse = () => { const focused = Boolean(focusedItem); focusedItem = ""; selected = ""; detailRequest?.abort(); expanded(false); all("[data-feed-entry-detail], [data-feed-detail]").forEach(node => node.hidden = true); all(ENTRY).forEach(node => { node.classList.remove("is-selected", "is-open"); node.setAttribute("aria-selected", "false"); node.setAttribute("aria-expanded", "false"); }); host.root.setAttribute("data-assistant-context", JSON.stringify({ plugin_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51", surface_title: "Feed" })); return focused; };
  // A single mounted list can follow the person from one tab to another, even for the same source.
  const syncPlace = () => {
    const next = preferenceKey();
    if (preferences === next) return false;
    preferences = next;
    collapse();
    restoreFilters();
    return true;
  };
  const placeholder = (text: string, retry = false) => {
    const empty = q("[data-feed-detail-empty]"); if (!empty) return;
    empty.hidden = false; const title = q("[data-feed-detail-empty-title]", empty); if (title) title.textContent = text;
    const button = q("[data-retry-feed-detail]", empty); if (button) button.hidden = !retry;
  };
  const shown = (row: HTMLElement) => !row.hidden && !row.closest<HTMLElement>("[data-feed-item-wrap]")?.hidden;
  /** The row's read ring turns as the article is marked read, before the list is read again. */
  const markRead = (row: HTMLElement) => {
    const mark = row.querySelector<HTMLElement>(".feed-entry-read");
    const ring = mark?.querySelector<SVGElement>("svg.mw-state-ring"), label = mark?.querySelector<HTMLElement>("[data-feed-read-state]");
    if (ring) ring.dataset.mwState = "read";
    if (label) label.textContent = uiText.text("feed.stage.read");
  };
  const detailOf = (id: string) => '[data-feed-detail="' + CSS.escape(id) + '"]', slotOf = (id: string) => q('[data-feed-entry-detail="' + CSS.escape(id) + '"] [data-feed-item-slot]');
  const select = async (id: string, read = false, kept?: ReturnType<typeof scroll>, reloadDetail = true, signal = page.signal(), more?: string): Promise<void> => {
    signal.throwIfAborted();
    const row = all(ENTRY).find(row => row.dataset.feedEntryId === id && shown(row));
    if (!row) return;
    if (id !== selected) { page.change(); signal = page.signal(); materialDepth = FEED_PAGE_SIZE; readOwed = ""; } selected = id;
    if (read) readOwed = id;
    const check = page.guard(); detailRequest?.abort(); detailRequest = null;
    all(ENTRY).forEach(node => { const active = node === row; node.classList.toggle("is-selected", active); node.classList.toggle("is-open", active); node.setAttribute("aria-selected", String(active)); node.setAttribute("aria-expanded", String(active)); node.tabIndex = active ? 0 : -1; });
    all("[data-feed-entry-detail]").forEach(node => node.hidden = node.dataset.feedEntryDetail !== id); expanded(true);
    const itemId = row.dataset.feedItemId || id, persisted = row.dataset.feedEntryPersisted === "true";
    const publish = () => {
      const revision = Number(q(detailOf(id) + " [data-feed-revision]")?.dataset.feedRevision);
      host.root.setAttribute("data-assistant-context", JSON.stringify({ plugin_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51", surface_title: "Feed", ...(persisted ? { object: { kind: "feed_item", id: itemId, title: row.dataset.feedEntryTitle || "", ...(revision > 0 ? { version: revision } : {}) } } : {}) }));
    };
    // A refresh draws the page again: the item being read keeps its text and the reader's place while it is read again, and does not arrive a second time.
    const slot = slotOf(id), carried = kept?.id === id && slot && !slot.firstElementChild && kept.detail, settle = (node: Element) => { if (carried) node.getAnimations().forEach(motion => motion.finish()); };
    if (carried) { slot.replaceChildren(carried); settle(carried); }
    if (kept?.id === id && slot) slot.scrollTop = kept.top;
    publish(); let detail = q(detailOf(id));
    if ((!detail || reloadDetail && kept) && persisted && slot) {
      const controller = detailRequest = new AbortController();
      const hadDetail = Boolean(detail);
      if (!hadDetail) placeholder(uiText.text("feed.stage.loading-item"));
      try {
        const lifetime = AbortSignal.any([controller.signal, signal, page.signal()]);
        const input: Record<string, string> = { page_size: String(more ? FEED_PAGE_SIZE : materialDepth) };
        if (more) input.cursor = more;
        const reply = await host.view.readData({ object: { id: itemId, surface: "persisted-detail" }, input, signal: lifetime });
        await page.unpressed();
        lifetime.throwIfAborted(); check();
        if (selected !== id || detailRequest !== controller) return;
        detail = new DOMParser().parseFromString(feedDetail(host, reply), "text/html").querySelector<HTMLElement>(detailOf(id));
        if (!detail) throw new Error(uiText.text("feed.stage.item-detail-response-incomplete"));
        if (more && kept?.detail) {
          const loaded = [...kept.detail.querySelectorAll(".feed-materials > ul > li")];
          const list = detail.querySelector(".feed-materials > ul");
          if (list) {
            list.prepend(...loaded.map(node => node.cloneNode(true)));
            materialDepth += FEED_PAGE_SIZE;
            const count = detail.querySelector(".feed-materials > summary small");
            if (count) count.textContent = uiText.text("feed.ui.count-count-2", { count: list.children.length });
          } else {
            const materials = kept.detail.querySelector(".feed-materials")?.cloneNode(true) as HTMLElement | undefined;
            if (materials) { materials.querySelector("[data-feed-material-page]")?.remove(); detail.querySelector(".feed-rich-content")?.after(materials); }
          }
        }
        replaceDetail(slot, detail, kept?.id === id ? kept : undefined, settle);
        publish();
      } catch (error) { if (error instanceof DOMException && error.name === "AbortError") return; if (selected === id && detailRequest === controller) { try { check(); if (hadDetail) page.error(error); else placeholder(molisWorkRequest.text(error, uiText.text("feed.stage.could-not-load-item")), true); } catch { /* A departed reader keeps no late result. */ } } return; }
      finally { if (detailRequest === controller) detailRequest = null; }
    }
    check(); if (detail) detail.hidden = false; const empty = q("[data-feed-detail-empty]"); if (empty) empty.hidden = Boolean(detail);
    if (readOwed !== id) return;
    if (!persisted || row.dataset.feedEntryRead === "read") { readOwed = ""; return; }
    if (row.dataset.feedReadPending !== "true") {
      row.dataset.feedReadPending = "true";
      try {
        await page.api("/items/" + encodeURIComponent(itemId) + "/read", "POST", {});
        if (page.holds(check)) { if (readOwed === id) readOwed = ""; row.dataset.feedEntryRead = "read"; if (detail) detail.dataset.feedDetailRead = "read"; markRead(row); }
        void page.refreshSubject("feed_item", itemId).catch(page.error);
      }
      catch (error) { page.failed(check, error, () => page.error(error)); }
      finally { delete row.dataset.feedReadPending; }
    }
  };
  const filter = () => {
    const rows = all(ENTRY), query = value("search", "").trim().toLocaleLowerCase();
    const source = value("source-filter", "all"), provider = value("type-filter", "all"), time = value("time-filter", "all"), status = value("status-filter", "active"), sort = value("sort", "newest");
    const visible = rows.filter(row => {
      const data = row.dataset, age = Date.now() - Date.parse(data.feedEntryTime || "");
      const match = focusedItem ? data.feedEntryId === focusedItem : q("[data-feed-page]") ? true : (page.selection === "all" || (data.feedEntryTask || data.feedEntrySourceId) === page.selection) && (source === "all" || data.feedEntrySource === source) && (provider === "all" || data.feedEntryProvider === provider)
        && (time === "all" || age >= 0 && age <= ({ day: 1, week: 7, month: 30 }[time] ?? 0) * 86400000)
        && (status === "all" || status === "active" ? status === "all" || data.feedEntryStatus !== "archived" : data.feedEntryStatus === status)
        && (!query || (data.feedEntrySearch || "").includes(query)) && (quick === "unread" ? data.feedEntryRead !== "read" : quick === "saved" ? data.feedEntryStatus === "saved" : true);
      (row.closest<HTMLElement>("[data-feed-item-wrap]") || row).hidden = !match; return match;
    });
    const body = q("[data-feed-rows]");
    if (!q("[data-feed-page]")) rows.sort((a, b) => sort === "source" ? (a.dataset.feedEntrySource || "").localeCompare(b.dataset.feedEntrySource || "") : sort === "title" ? (a.dataset.feedEntryTitle || "").localeCompare(b.dataset.feedEntryTitle || "") : sort === "oldest" ? (a.dataset.feedEntryTime || "").localeCompare(b.dataset.feedEntryTime || "") : (b.dataset.feedEntryTime || "").localeCompare(a.dataset.feedEntryTime || "")).forEach(row => body?.append(row.closest("[data-feed-item-wrap]") || row));
    const count = q("[data-feed-result-count]"); if (count) count.textContent = uiText.text("feed.stage.count-count", { count: visible.length });
    const empty = q("[data-feed-empty]"); if (empty) empty.hidden = visible.length > 0;
    if (selected && !visible.some(row => row.dataset.feedEntryId === selected)) collapse();
    const first = visible.find(row => row.dataset.feedEntryId === selected) || visible[0]; rows.forEach(row => row.tabIndex = row === first ? 0 : -1);
    all("[data-feed-quick]").forEach(button => { button.classList.toggle("is-current", button.dataset.feedQuick === quick); button.setAttribute("aria-pressed", String(button.dataset.feedQuick === quick)); });
    const values: Record<string, string> = { source, type: provider, time, status, sort };
    all("[data-feed-filter-option]").forEach(option => { const active = values[option.dataset.feedFilterOption!] === option.dataset.feedFilterValue; option.setAttribute("aria-checked", String(active)); option.tabIndex = active ? 0 : -1; });
    const activeCount = Number(source !== "all") + Number(provider !== "all") + Number(time !== "all") + Number(status !== "active") + Number(sort !== "newest"), badge = q("[data-feed-filter-badge]"), reset = q<HTMLButtonElement>("[data-feed-filter-reset]");
    if (badge) { badge.textContent = String(activeCount); badge.hidden = activeCount === 0; } if (reset) reset.disabled = activeCount === 0;
    const clear = q("[data-feed-clear-filters]"); if (clear) clear.hidden = !query && activeCount === 0 && quick === "all";
    q("[data-feed-filter-trigger]")?.classList.toggle("is-active", activeCount > 0);
    if (q("[data-feed-list]") && host.scope.alive && host.scope.visible) writeStoredJson(preferences, { quick, fields: { search: value("search", ""), "source-filter": source, "type-filter": provider, "time-filter": time, "status-filter": status, sort } }, "session");
  };
  const queryInput = (): Record<string, string> => {
    if (focusedItem) return { filter: JSON.stringify({ item_id: focusedItem, status: "all" }) };
    const input: Record<string, string> = { status: quick === "saved" ? "saved" : value("status-filter", "active"), sort: value("sort", "newest") };
    if (page.selection !== "all") input.source_id = page.selection;
    const search = value("search", "").trim(); if (search) input.search = search;
    const source = value("source-filter", "all"); if (source !== "all") input.source_label = source;
    const provider = value("type-filter", "all"); if (provider !== "all") input.provider = provider;
    if (quick === "unread") input.unread = "true";
    const days = { day: 1, week: 7, month: 30 }[value("time-filter", "all")];
    if (days) input.since = new Date(Date.now() - days * 86400000).toISOString();
    return { page_size: String(depth), filter: JSON.stringify(input) };
  };
  const reload = () => { focusedItem = ""; depth = FEED_PAGE_SIZE; page.change(); filter(); void page.refresh().catch(page.error); };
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
  const rowOf = (itemId: string) => all(ENTRY).find(node => (node.dataset.feedItemId || node.dataset.feedEntryId) === itemId);
  /** The row leaves the list in place: its neighbours close up and the keyboard moves to the row that took its place. */
  const stepOut = async (row: HTMLElement) => {
    const rows = all(ENTRY).filter(shown), at = rows.indexOf(row), following = rows[at + 1] ?? rows[at - 1];
    const list = q("[data-feed-rows]");
    // The reader closes instead of opening the next row, which would mark that one read; a narrow pane shows the list again.
    collapse();
    const change = () => {
      (row.closest("[data-feed-item-wrap]") ?? row).remove();
      filter();
      if (following) { following.tabIndex = 0; following.focus({ preventScroll: true }); }
      else q<HTMLElement>('[data-feed-quick][aria-pressed="true"]')?.focus({ preventScroll: true });
    };
    if (list) reflow(list, change); else change();
    if (list) await waitForMotion(list);
  };
  const unignoring = new Set<string>();
  /** Undo puts the message back where it was (in Feed, saved, made a Goal, waiting in the Inbox), and the keyboard back on it. */
  const unignore = async (itemId: string) => {
    if (!host.scope.alive || unignoring.has(itemId)) return;
    // The toast that offers this outlives the view: pressed from anywhere, it brings the message back.
    const check = page.guard();
    unignoring.add(itemId);
    try {
      await page.api("/items/" + encodeURIComponent(itemId) + "/undo-ignore", "POST", {});
      if (!host.scope.alive) return;
      await page.reread(check, page.refreshSubject("feed_item", itemId));
      if (!host.scope.alive || !page.holds(check)) return;
      const back = rowOf(itemId);
      if (back && shown(back) && page.panel === "messages") { back.tabIndex = 0; back.focus({ preventScroll: true }); back.scrollIntoView({ block: "nearest" }); if (!isCraftStill()) window.molisCraft?.land(back); }
    } catch (error) {
      if (host.scope.alive) page.failed(check, error, () => page.error(error));
    } finally {
      unignoring.delete(itemId);
    }
  };
  /**
   * 「忽略」 (UXP-09): it takes effect at once and is undone from the workbench's toast, with no confirmation first. Where the list
   * leaves ignored messages out, the row steps out in place. Feed keeps where the message was, so undo gives back exactly that,
   * whatever it was: kept in Feed, saved, made a Goal, or waiting in the Inbox.
   */
  const ignore = async (action: HTMLButtonElement) => {
    if (!host.scope.alive) return;
    const itemId = action.dataset.feedItemId!, detail = action.closest<HTMLElement>("[data-feed-detail]");
    const title = action.dataset.feedItemTitle ?? "";
    const panel = page.panel, selection = page.selection;
    const check = page.guard();
    try { check(); } catch { return; }
    action.disabled = true;
    const release = page.pending(() => { if (action.isConnected) action.disabled = false; });
    try { await page.api("/items/" + encodeURIComponent(itemId) + "/archive", "POST", {}); }
    catch (error) { if (host.scope.alive) page.failed(check, error, () => { release(); page.error(error, q("[data-feed-action-status]", detail || host.root)); }); return; }
    if (!host.scope.alive) return;
    const stayed = (view: () => void) => page.holds(view) && page.panel === panel && page.selection === selection;
    let view = check;
    if (!stayed(check)) release();
    else {
      // A read of the list begun before Feed had the change (the article's read mark, say) would draw the row back: it is let go,
      // and the list is read again below.
      page.change();
      view = page.guard();
      // The list may have been drawn again while Feed answered: the row is the one on the page now.
      const status = quick === "saved" ? "saved" : value("status-filter", "active"), current = rowOf(itemId);
      if (current && shown(current) && !focusedItem && status !== "all" && status !== "archived") await stepOut(current);
      if (!host.scope.alive) return;
      if (stayed(view)) release();
    }
    // The message is ignored: the person is told wherever they are by now, with the way back.
    host.showToast(uiText.text("feed.stage.ignored-title", { title }), { undo: () => void unignore(itemId) });
    await page.reread(view, page.refreshSubject("feed_item", itemId));
  };
  /**
   * 「问」 puts the file in the message box at once, and nothing of it is read before the person sends; the original is fetched meanwhile when it
   * is not here yet. 「打开」 fetches it first, then shows it beside the page or in the computer's own program. The shell opens a program only
   * within a few seconds of a press, so after a longer download the person is told that the file is here and presses once more.
   */
  const useAttachment = async (button: HTMLButtonElement): Promise<void> => {
    const row = button.closest<HTMLElement>("[data-feed-attachment]");
    if (!row || button.disabled) return;
    const { feedAttachment, feedItemId, feedSubject, feedName, feedFile, feedOpens, feedState } = row.dataset as Record<string, string>;
    const pressed = performance.now(), asks = button.dataset.feedAttachmentAction === "ask", check = page.guard(), subject = { kind: "feed_attachment", id: feedSubject! };
    if (asks) document.dispatchEvent(new CustomEvent("molis:assistant-open", { cancelable: true, detail: { materials: [{ title: feedName, subject }], open: false, ask: true } }));
    const status = q("[data-feed-action-status]", row.closest("[data-feed-detail]") || host.root);
    button.disabled = true; row.setAttribute("aria-busy", "true");
    try {
      if (feedState !== "here") {
        const note = q("[data-feed-attachment-note]", row);
        if (note) note.textContent = uiText.text("feed.attachment.coming");
      }
      // Asked every time: it answers at once when the file is here, and fetches one that was taken away meanwhile.
      await host.invokeAction({ capability_id: "feed.attachments.save" }, { item_id: feedItemId, attachment_id: feedAttachment });
      row.dataset.feedState = "here";
      if (asks || !page.holds(check)) return;
      const native = host.nativeFiles;
      if (feedOpens === "beside") document.dispatchEvent(new CustomEvent("molis:side-open", { cancelable: true, detail: { tab: "files", target: { subject, title: feedName }, focus: false } }));
      else if (native && performance.now() - pressed < OPENS_WITHIN_MS) await native.open(feedFile!);
      else if (native) host.showToast(uiText.text("feed.attachment.open-again", { name: feedName! }));
      else page.error(new Error(uiText.text("feed.attachment.open-in-desktop")), status);
    } catch (error) { page.failed(check, error, () => page.error(error, status)); }
    finally {
      if (button.isConnected) { button.disabled = false; row.removeAttribute("aria-busy"); }
      if (feedState !== "here" && page.holds(check)) await page.reread(check, page.refreshSubject("feed_item", feedItemId!));
    }
  };
  const click = async (target: Element, event: MouseEvent): Promise<void> => {
    const materialPager = target.closest<HTMLButtonElement>("[data-feed-material-page]");
    if (materialPager) {
      if (materialPager.disabled || !selected) return;
      materialPager.disabled = true;
      try { await select(selected, false, scroll(), true, page.signal(), materialPager.dataset.feedMaterialPage); }
      finally { if (materialPager.isConnected) materialPager.disabled = false; }
      return;
    }
    const attachment = target.closest<HTMLButtonElement>("[data-feed-attachment-action]");
    if (attachment) { await useAttachment(attachment); return; }
    const pager = target.closest<HTMLButtonElement>("[data-feed-page]");
    if (pager) {
      if (pager.disabled || !pager.dataset.feedPage) return;
      pager.disabled = true;
      try { await page.refresh("more"); } finally { if (pager.isConnected) pager.disabled = false; }
      return;
    }
    if (target.closest("[data-feed-collapse]")) { if (collapse()) await page.refresh(); return; }
    if (target.closest("[data-retry-feed-detail]")) { if (selected) await select(selected, true); return; }
    const quickButton = target.closest<HTMLElement>("[data-feed-quick]"); if (quickButton) { quick = quickButton.dataset.feedQuick || "all"; reload(); return; }
    const option = target.closest<HTMLElement>("[data-feed-filter-option]");
    if (option) { const control = q<HTMLSelectElement>("[data-feed-" + (option.dataset.feedFilterOption === "sort" ? "sort" : option.dataset.feedFilterOption + "-filter") + "]"); if (control) control.value = option.dataset.feedFilterValue || ""; reload(); return; }
    if (target.closest("[data-feed-filter-trigger]")) { setFilterOpen(!!q("[data-feed-filter-panel]")?.hidden); return; }
    if (target.closest("[data-feed-filter-reset],[data-feed-clear-filters]")) {
      const inside = target.closest("[data-feed-filter-panel]");
      setFilters(); reload();
      // The reset button disables itself. Keep Escape and Tab inside the open panel.
      if (inside) q('[data-feed-filter-option][aria-checked="true"]')?.focus();
      return;
    }
    const convert = target.closest<HTMLElement>("[data-feed-convert]");
    if (convert) {
      event.preventDefault();
      window.dispatchEvent(new CustomEvent("molis:placement-convert", { detail: { source: { kind: "feed_item", id: convert.dataset.feedConvert }, except: ["feed", "goal", "inbox"] } }));
      return;
    }
    const action = target.closest<HTMLButtonElement>("[data-feed-action]");
    if (action) {
      event.preventDefault(); if (action.disabled) return;
      if (action.dataset.feedAction === "archive") { await ignore(action); return; }
      const check = page.guard(); action.disabled = true; const release = page.pending(() => { if (action.isConnected) action.disabled = false; });
      const itemId = action.dataset.feedItemId!, name = action.dataset.feedAction!;
      try {
        const result = await page.api<{ goal_id?: string; created?: boolean }>("/items/" + encodeURIComponent(itemId) + "/" + name, "POST", { ...(action.dataset.feedRestoreTarget ? { restore_target: action.dataset.feedRestoreTarget } : {}) });
        // A new goal is told on the workbench's card, which opens it; one the message already has opens at once, only over that message.
        const surface = result.goal_id && !result.created && page.holds(check) ? host.surfaceFor("goal") : null;
        if (result.created) window.dispatchEvent(new CustomEvent("molis:placement-result", { detail: { verb: "converted", object: { kind: "goal", id: result.goal_id } } }));
        if (surface) { host.openItem(surface, result.goal_id!); void page.refreshSubject("feed_item", itemId).catch(page.error); }
        else {
          await page.reread(check, page.refreshSubject("feed_item", itemId));
          const done = ACTION_DONE[name];
          if (done && !page.holds(check)) host.showToast(uiText.text(done));
        }
      }
      catch (error) { page.failed(check, error, () => page.error(error, q("[data-feed-action-status]", action.closest("[data-feed-detail]") || host.root))); }
      finally { if (page.holds(check)) release(); } return;
    }
    const row = target.closest<HTMLElement>(ENTRY); if (!row) return;
    await select(row.dataset.feedEntryId!, true);
  };
  page.listen("keydown", event => {
    const target = event.target instanceof Element ? event.target : null;
    if (event.key === "Escape" && !composing(event)) {
      const panel = q("[data-feed-filter-panel]");
      if (panel && !panel.hidden) { setFilterOpen(false); q("[data-feed-filter-trigger]")?.focus(); event.preventDefault(); return; }
      const sourcesDialog = q("[data-feed-sources-dialog]");
      if (sourcesDialog && !sourcesDialog.hidden && !sourcesDialog.hasAttribute("aria-busy")) {
        q<HTMLButtonElement>("[data-feed-sources-close]")?.click();
        event.preventDefault();
        return;
      }
      const openMenu = host.root.querySelector<HTMLDetailsElement>("details[open]");
      if (openMenu) { openMenu.open = false; openMenu.querySelector("summary")?.focus(); event.preventDefault(); }
      return;
    }
    const row = target?.closest<HTMLElement>(ENTRY);
    if (!row || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const rows = all(ENTRY).filter(shown), index = rows.indexOf(row);
    const next = event.key === "Home" ? rows[0] : event.key === "End" ? rows.at(-1) : rows[index + (event.key === "ArrowDown" ? 1 : -1)];
    if (next) { event.preventDefault(); next.focus(); void select(next.dataset.feedEntryId!, true).catch(error => page.error(error)); }
  });
  host.scope.own(() => detailRequest?.abort());
  const scroll = () => {
    const detail = q(detailOf(selected));
    return { list: q(".mw-stage-tree")?.scrollTop ?? 0, id: selected, detail, top: slotOf(selected)?.scrollTop ?? 0,
      materialsOpen: detail?.querySelector<HTMLDetailsElement>(".feed-materials")?.open };
  };
  const open = async (id: string) => {
    if (!all(ENTRY).some(row => row.dataset.feedEntryId === id && shown(row))) {
      focusedItem = id; depth = FEED_PAGE_SIZE; await page.refresh();
    }
    await select(id, true);
  };
  const refreshSelectedDetail = async (signal: AbortSignal, kept = scroll(), reread = true) => {
    if (selected) await select(selected, false, kept, reread, signal);
  };
  const detailAffected = (subjects?: readonly ActionSubject[]) => {
    if (!subjects?.length) return true;
    const source = selected && q('[data-feed-entry-id="' + CSS.escape(selected) + '"]')?.dataset.feedEntrySourceId;
    return subjects.some(row => row.kind === "feed_item" && row.id === selected || row.kind === "source" && row.id === source || row.kind === "feed_rule");
  };
  return { open, fitFilter, setFilterOpen, refreshSelectedDetail, detailAffected, syncPlace, clearFocus: () => { focusedItem = ""; }, queryInput,
    hasPreferences: () => quick !== "all" || queryInput().filter !== JSON.stringify({ status: "active", sort: "newest" }),
    resetPage: () => { depth = FEED_PAGE_SIZE; }, keepDepth: () => { depth += FEED_PAGE_SIZE; },
    select, collapse, filter, click, scroll, restoreScroll: (kept: ReturnType<typeof scroll>, reread: boolean, signal: AbortSignal) => {
      const list = q(".mw-stage-tree"); if (list) list.scrollTop = kept.list;
      return refreshSelectedDetail(signal, kept, reread);
    } };
}
