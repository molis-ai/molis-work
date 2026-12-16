import { GOALS_PLUGIN_ID, FEED_PLUGIN_ID } from "../identity.js";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { FEED_PAGE_SIZE } from "../contract/feed-page.js";
import type { FeedPage } from "./factory.js";
import { feedFocusReplacement } from "./focus.js";

const uiText = globalThis.t;

const ENTRY = "[data-feed-entry-id]";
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
    try { setFilters(JSON.parse(sessionStorage.getItem(preferences) || "null")); }
    catch { setFilters(); }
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
        const html = await host.view.readDocument({ object: { id: itemId, surface: "persisted-detail" }, input, signal: lifetime });
        lifetime.throwIfAborted(); check();
        if (selected !== id || detailRequest !== controller) return;
        detail = new DOMParser().parseFromString(html, "text/html").querySelector<HTMLElement>(detailOf(id));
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
      try { await page.api("/items/" + encodeURIComponent(itemId) + "/read", "POST", {}); check(); if (readOwed === id) readOwed = ""; row.dataset.feedEntryRead = "read"; if (detail) detail.dataset.feedDetailRead = "read"; all("[data-feed-read-state]", detail ?? host.root).forEach(label => { label.textContent = uiText.text("feed.stage.read"); label.dataset.mwState = "read"; }); void page.refreshSubject("feed_item", itemId).catch(page.error); }
      catch (error) { try { check(); page.error(error); } catch { /* No late UI write. */ } }
      finally { try { check(); delete row.dataset.feedReadPending; } catch { /* The old reader is inactive. */ } }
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
    if (q("[data-feed-list]") && host.scope.alive && host.scope.visible) try { sessionStorage.setItem(preferences, JSON.stringify({ quick, fields: { search: value("search", ""), "source-filter": source, "type-filter": provider, "time-filter": time, "status-filter": status, sort } })); } catch { /* Keep the current controls even when storage is unavailable. */ }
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
  let composing = false;
  page.listen("compositionstart", event => { if (event.target instanceof Element && event.target.matches("[data-feed-search]")) composing = true; });
  page.listen("compositionend", event => { if (event.target instanceof Element && event.target.matches("[data-feed-search]")) { composing = false; reload(); } });
  page.listen("input", event => { if (!composing && !(event instanceof InputEvent && event.isComposing) && event.target instanceof Element && event.target.matches("[data-feed-search]")) reload(); });
  page.listen("change", event => { if (event.target instanceof Element && event.target.matches(FILTER_FIELDS)) reload(); });
  page.listen("scroll", event => { if (event.target instanceof HTMLElement && event.target.matches(".feed-stage-item-detail")) event.target.toggleAttribute("data-scrolled", event.target.scrollTop > 4); });
  const click = async (target: Element, event: MouseEvent): Promise<void> => {
    const materialPager = target.closest<HTMLButtonElement>("[data-feed-material-page]");
    if (materialPager) {
      if (materialPager.disabled || !selected) return;
      materialPager.disabled = true;
      try { await select(selected, false, scroll(), true, page.signal(), materialPager.dataset.feedMaterialPage); }
      finally { if (materialPager.isConnected) materialPager.disabled = false; }
      return;
    }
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
    if (target.closest("[data-feed-filter-trigger]")) { const panel = q("[data-feed-filter-panel]"); if (panel) { panel.hidden = !panel.hidden; target.closest("button")?.setAttribute("aria-expanded", String(!panel.hidden)); } return; }
    if (target.closest("[data-feed-filter-reset],[data-feed-clear-filters]")) { setFilters(); reload(); return; }
    const action = target.closest<HTMLButtonElement>("[data-feed-action]");
    if (action) {
      event.preventDefault(); if (action.disabled) return; const check = page.guard(); action.disabled = true; const release = page.pending(() => { if (action.isConnected) action.disabled = false; });
      try { const result = await page.api<{ goal_id?: string }>("/items/" + encodeURIComponent(action.dataset.feedItemId!) + "/" + action.dataset.feedAction, "POST", { ...(action.dataset.feedRestoreTarget ? { restore_target: action.dataset.feedRestoreTarget } : {}) }); check(); if (result.goal_id) { host.openItem(GOALS_PLUGIN_ID, result.goal_id); void page.refreshSubject("feed_item", action.dataset.feedItemId!).catch(page.error); } else await page.refreshSubject("feed_item", action.dataset.feedItemId!); }
      catch (error) { try { check(); page.error(error, q("[data-feed-action-status]", action.closest("[data-feed-detail]") || host.root)); } catch { /* Old selection. */ } }
      finally { try { check(); release(); } catch { /* Old selection. */ } } return;
    }
    const row = target.closest<HTMLElement>(ENTRY); if (!row) return;
    const id = row.dataset.feedEntryId!;
    if (host.mount?.target_slot_id === "workbench.directory") host.openItem(FEED_PLUGIN_ID, id, row.querySelector("strong")?.textContent || undefined);
    else await select(id, true);
  };
  page.listen("keydown", event => {
    const target = event.target instanceof Element ? event.target : null;
    if (event.key === "Escape") { const panel = q("[data-feed-filter-panel]"); if (panel && !panel.hidden) { panel.hidden = true; q("[data-feed-filter-trigger]")?.focus(); event.preventDefault(); } return; }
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
  return { open, refreshSelectedDetail, detailAffected, syncPlace, clearFocus: () => { focusedItem = ""; }, queryInput,
    hasPreferences: () => quick !== "all" || queryInput().filter !== JSON.stringify({ status: "active", sort: "newest" }),
    resetPage: () => { depth = FEED_PAGE_SIZE; }, keepDepth: () => { depth += FEED_PAGE_SIZE; },
    select, collapse, filter, click, scroll, restoreScroll: (kept: ReturnType<typeof scroll>, reread: boolean, signal: AbortSignal) => {
      const list = q(".mw-stage-tree"); if (list) list.scrollTop = kept.list;
      return refreshSelectedDetail(signal, kept, reread);
    } };
}
