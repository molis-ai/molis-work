import { composing, INTERACTION_CREDENTIAL_TTL_MS, isCraftStill, reflow, waitForMotion, toastText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { SURFACE_PUT_EVENT, type SurfacePut } from "@molis-ai/molis-work-contracts/services/contextual";
import type { FeedPage } from "./factory.js";

const uiText = globalThis.t;

export const ENTRY = "[data-feed-entry-id]";

/** How long after a press a file can still be handed to the computer's program: what the shell allows, less the time the press and the call take. */
const OPENS_WITHIN_MS = INTERACTION_CREDENTIAL_TTL_MS - 1_000;

/** What a reader button's write is said to have done once the person is no longer looking at the message. */
const ACTION_DONE: Readonly<Record<string, string>> = Object.freeze({
  save: "feed.ui.saved-material",
  inbox: "feed.ui.added-inbox",
});

export interface FeedScrollState {
  readonly list: number;
  readonly id: string;
  readonly detail: HTMLElement | null;
  readonly top: number;
  readonly materialsOpen?: boolean;
}

export interface FeedStageState {
  depth: number;
  materialDepth: number;
  focusedItem: string;
  selected: string;
  quick: string;
  detailRequest: AbortController | null;
  // An opened item is marked read once its detail is shown. A refresh that takes its reading over keeps that promise.
  readOwed: string;
}

type StageSelect = (id: string, read?: boolean, kept?: FeedScrollState, reloadDetail?: boolean, signal?: AbortSignal, more?: string) => Promise<void>;

export const shownFeedRow = (row: HTMLElement) => !row.hidden && !row.closest<HTMLElement>("[data-feed-item-wrap]")?.hidden;
const rowOf = (page: FeedPage, itemId: string) => page.all(ENTRY).find(node => (node.dataset.feedItemId || node.dataset.feedEntryId) === itemId);

/** Ordinary Back keeps the list (and any list read) alive. Only the article's effects have ended. */
function readerGuard(page: FeedPage, state: FeedStageState) {
  const check = page.guard(), id = state.selected;
  return () => {
    check();
    if (id !== state.selected) throw new DOMException("Reader closed", "AbortError");
  };
}

/** The row leaves the list in place: its neighbours close up and the keyboard moves to the row that took its place. */
async function stepOutRow(page: FeedPage, collapse: () => boolean, filter: () => void, row: HTMLElement): Promise<void> {
  const rows = page.all(ENTRY).filter(shownFeedRow);
  const at = rows.indexOf(row);
  const following = rows[at + 1] ?? rows[at - 1];
  const list = page.q("[data-feed-rows]");
  // Return to the list without marking the next message as read.
  collapse();
  const change = () => {
    (row.closest("[data-feed-item-wrap]") ?? row).remove();
    filter();
    if (following) {
      following.tabIndex = 0;
      following.focus({ preventScroll: true });
    } else {
      page.q<HTMLElement>('[data-feed-quick][aria-pressed="true"]')?.focus({ preventScroll: true });
    }
  };
  if (list) reflow(list, change);
  else change();
  if (list) await waitForMotion(list);
}

/** Undo puts the message back where it was (in Feed, saved, made a Goal, waiting in the Inbox), and the keyboard back on it. */
async function unignoreItem(page: FeedPage, unignoring: Set<string>, itemId: string): Promise<void> {
  const { host } = page;
  if (!host.scope.alive || unignoring.has(itemId)) return;
  // The toast that offers this outlives the view: pressed from anywhere, it brings the message back.
  const check = page.guard();
  unignoring.add(itemId);
  try {
    await page.api("/items/" + encodeURIComponent(itemId) + "/undo-ignore", "POST", {});
    if (!host.scope.alive) return;
    await page.reread(check, page.refreshSubject("feed_item", itemId));
    if (!host.scope.alive || !page.holds(check)) return;
    const back = rowOf(page, itemId);
    if (back && shownFeedRow(back) && page.panel === "messages") {
      back.tabIndex = 0;
      back.focus({ preventScroll: true });
      back.scrollIntoView({ block: "nearest" });
      if (!isCraftStill()) window.molisCraft?.land(back);
    }
  } catch (error) {
    if (host.scope.alive) page.failed(check, error, () => page.error(error));
  } finally {
    unignoring.delete(itemId);
  }
}

/**
 * 「忽略」 (UXP-09): it takes effect at once and is undone from the workbench's toast, with no confirmation first. Where the list
 * leaves ignored messages out, the row steps out in place. Feed keeps where the message was, so undo gives back exactly that,
 * whatever it was: kept in Feed, saved, made a Goal, or waiting in the Inbox.
 */
async function ignoreItem(
  page: FeedPage,
  state: FeedStageState,
  value: (name: string, fallback: string) => string,
  collapse: () => boolean,
  filter: () => void,
  unignoring: Set<string>,
  action: HTMLButtonElement,
): Promise<void> {
  const { host, q } = page;
  if (!host.scope.alive) return;
  const itemId = action.dataset.feedItemId!;
  const detail = action.closest<HTMLElement>("[data-feed-detail]");
  const title = action.dataset.feedItemTitle ?? "";
  const panel = page.panel, selection = page.selection;
  const check = readerGuard(page, state);
  try { check(); } catch { return; }
  action.disabled = true;
  const release = page.pending(() => { if (action.isConnected) action.disabled = false; });
  try {
    await page.api("/items/" + encodeURIComponent(itemId) + "/archive", "POST", {});
  } catch (error) {
    release();
    if (host.scope.alive) page.failed(check, error, () => page.error(error, q("[data-feed-action-status]", detail || host.root)));
    return;
  }
  if (!host.scope.alive) return;
  const stayed = (view: () => void) => page.holds(view) && page.panel === panel && page.selection === selection;
  let view = check;
  if (!stayed(check)) {
    release();
  } else {
    // A read of the list begun before Feed had the change (the article's read mark, say) would draw the row back: it is let go,
    // and the list is read again below.
    page.change();
    view = page.guard();
    // The list may have been drawn again while Feed answered: the row is the one on the page now.
    const status = value("status-filter", "active");
    const current = rowOf(page, itemId);
    if (current && shownFeedRow(current) && (!state.focusedItem || state.quick === "unread") && status !== "all" && status !== "archived") await stepOutRow(page, collapse, filter, current);
    if (!host.scope.alive) return;
    if (stayed(view)) release();
  }
  // The message is ignored: the person is told wherever they are by now, with the way back.
  const notice = uiText.text("feed.stage.ignored-title", { title });
  host.showToast(toastText(notice, () => uiText.text("feed.ui.ignored")), { undo: () => void unignoreItem(page, unignoring, itemId) });
  await page.reread(view, page.refreshSubject("feed_item", itemId));
}

/**
 * 「问」 puts the file in the message box at once, and nothing of it is read before the person sends; the original is fetched meanwhile when it
 * is not here yet. 「打开」 fetches it first, then shows it beside the page or in the computer's own program. The shell opens a program only
 * within a few seconds of a press, so after a longer download the person is told that the file is here and presses once more.
 */
async function useAttachment(page: FeedPage, state: FeedStageState, button: HTMLButtonElement): Promise<void> {
  const { host, q } = page;
  const row = button.closest<HTMLElement>("[data-feed-attachment]");
  if (!row || button.disabled) return;
  const { feedAttachment, feedItemId, feedSubject, feedName, feedFile, feedOpens, feedState } = row.dataset as Record<string, string>;
  const pressed = performance.now();
  const action = button.dataset.feedAttachmentAction, asks = action === "ask";
  const check = readerGuard(page, state);
  const subject = { kind: "feed_attachment", id: feedSubject! };
  if (asks) document.dispatchEvent(new CustomEvent("molis:assistant-open", { cancelable: true, detail: { materials: [{ title: feedName, subject }], open: false, ask: true } }));
  const status = q("[data-feed-action-status]", row.closest("[data-feed-detail]") || host.root);
  if (status) status.hidden = true;
  button.disabled = true;
  row.setAttribute("aria-busy", "true");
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
    if (action === "put") {
      if (performance.now() - pressed >= OPENS_WITHIN_MS) { host.showToast(uiText.text("feed.attachment.put-again", { name: feedName! })); return; }
      // The message can be drawn again while the file is fetched: the workbench hears, and places its list by, only the button that is there now.
      const shown = button.isConnected ? button : q(`[data-feed-subject="${CSS.escape(subject.id)}"] [data-feed-attachment-action=put]`);
      shown?.dispatchEvent(new CustomEvent<SurfacePut>(SURFACE_PUT_EVENT, { bubbles: true, detail: { items: [{ ...subject, title: feedName! }] } }));
      return;
    }
    if (feedOpens === "beside") document.dispatchEvent(new CustomEvent("molis:side-open", { cancelable: true, detail: { tab: "files", target: { subject, title: feedName }, focus: false } }));
    else if (native && performance.now() - pressed < OPENS_WITHIN_MS) await native.open(feedFile!);
    else if (native) host.showToast(uiText.text("feed.attachment.open-again", { name: feedName! }));
    else page.error(new Error(uiText.text("feed.attachment.open-in-desktop")), status);
  } catch (error) {
    page.failed(check, error, () => page.error(error, status));
  } finally {
    if (button.isConnected) { button.disabled = false; row.removeAttribute("aria-busy"); }
    if (feedState !== "here" && page.holds(check)) await page.reread(check, page.refreshSubject("feed_item", feedItemId!));
  }
}

async function runItemAction(
  page: FeedPage,
  state: FeedStageState,
  value: (name: string, fallback: string) => string,
  collapse: () => boolean,
  filter: () => void,
  unignoring: Set<string>,
  action: HTMLButtonElement,
): Promise<void> {
  const { host, q } = page;
  if (action.disabled) return;
  if (action.dataset.feedAction === "archive") { await ignoreItem(page, state, value, collapse, filter, unignoring, action); return; }
  const check = readerGuard(page, state);
  action.disabled = true;
  const release = page.pending(() => { if (action.isConnected) action.disabled = false; });
  const itemId = action.dataset.feedItemId!, name = action.dataset.feedAction!;
  try {
    const result = await page.api<{ goal_id?: string; created?: boolean }>("/items/" + encodeURIComponent(itemId) + "/" + name, "POST", { ...(action.dataset.feedRestoreTarget ? { restore_target: action.dataset.feedRestoreTarget } : {}) });
    // A new goal is told on the workbench's card, which opens it; one the message already has opens at once, only over that message.
    const surface = result.goal_id && !result.created && page.holds(check) ? host.surfaceFor("goal") : null;
    if (result.created) window.dispatchEvent(new CustomEvent("molis:placement-result", { detail: { verb: "converted", object: { kind: "goal", id: result.goal_id } } }));
    if (surface) {
      host.openItem(surface, result.goal_id!);
      void page.refreshSubject("feed_item", itemId).catch(page.error);
    } else {
      const done = ACTION_DONE[name];
      try { await page.reread(check, page.refreshSubject("feed_item", itemId)); }
      catch (error) {
        // The write succeeded. Keep its receipt even when the list could not be read back.
        if (done && host.scope.alive) host.showToast(uiText.text(done));
        throw error;
      }
      if (done && host.scope.alive && (!page.holds(check) || q("[data-feed-entry-detail]:not([hidden]) [data-feed-item-slot][data-scrolled]"))) host.showToast(uiText.text(done));
    }
  } catch (error) {
    page.failed(check, error, () => page.error(error, q("[data-feed-action-status]", action.closest("[data-feed-detail]") || host.root)));
  } finally {
    release();
  }
}

function bindStageKeys(page: FeedPage, setFilterOpen: (open: boolean, scrollTop?: number) => void): void {
  const { host, q, all } = page;
  const dismiss = (event: Event) => {
    for (const popup of all<HTMLDetailsElement>("[data-feed-more][open], [data-feed-receipt][open]")) {
      if (!popup.contains(event.target as Node)) popup.open = false;
    }
  };
  page.listen("pointerdown", dismiss);
  page.listen("focusin", dismiss);
  page.listen("keydown", event => {
    const target = event.target instanceof Element ? event.target : null;
    if (event.defaultPrevented || composing(event)) return;
    const more = target?.closest<HTMLDetailsElement>("[data-feed-more]");
    if (more && ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      more.open = true;
      const choices = all<HTMLButtonElement>("button:enabled", more);
      const at = choices.indexOf(target as HTMLButtonElement);
      const next = event.key === "End" ? choices.length - 1 : event.key === "Home" ? 0 :
        event.key === "ArrowUp" ? (at <= 0 ? choices.length - 1 : at - 1) : (at + 1) % choices.length;
      // The article reserves space for its sticky bar. Focusing the first command
      // can scroll the text under it, so reveal the command only inside the menu.
      const choice = choices[next];
      if (!choice) return;
      choice.focus({ preventScroll: true });
      const menu = choice.closest<HTMLElement>(".mw-menu")!;
      if (menu.scrollHeight > menu.clientHeight) {
        const item = choice.getBoundingClientRect(), box = menu.getBoundingClientRect();
        if (item.top < box.top) menu.scrollTop += item.top - box.top;
        else if (item.bottom > box.bottom) menu.scrollTop += item.bottom - box.bottom;
      }
      return;
    }
    if (event.key === "Escape") {
      const panel = q("[data-feed-filter-panel]");
      if (panel && !panel.hidden) { setFilterOpen(false); q("[data-feed-filter-trigger]")?.focus(); event.preventDefault(); return; }
      const sourcesDialog = q("[data-feed-sources-dialog]");
      if (sourcesDialog && !sourcesDialog.hidden && !sourcesDialog.hasAttribute("aria-busy")) {
        q<HTMLButtonElement>("[data-feed-sources-close]")?.click();
        event.preventDefault();
        return;
      }
      const openMenu = q<HTMLDetailsElement>("[data-feed-entry-detail]:not([hidden]) :is([data-feed-more], [data-feed-receipt])[open]")
        ?? host.root.querySelector<HTMLDetailsElement>("details[open]:not([hidden] *)");
      if (openMenu) {
        openMenu.open = false;
        // More stays in view above the article. Centering its trigger would scroll the text on Escape.
        openMenu.querySelector("summary")?.focus({ preventScroll: openMenu.hasAttribute("data-feed-more") });
        event.preventDefault();
      } else if (!event.defaultPrevented && !sourcesDialog?.hasAttribute("aria-busy")) {
        const back = q<HTMLButtonElement>("[data-feed-entry-detail]:not([hidden]) [data-feed-collapse]");
        if (back) { event.preventDefault(); back.click(); }
      }
      return;
    }
    const row = target?.closest<HTMLElement>(ENTRY);
    if (!row || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const rows = all(ENTRY).filter(shownFeedRow), index = rows.indexOf(row);
    const next = event.key === "Home" ? rows[0] : event.key === "End" ? rows.at(-1) : rows[index + (event.key === "ArrowDown" ? 1 : -1)];
    if (next) { event.preventDefault(); row.tabIndex = -1; next.tabIndex = 0; next.focus(); }
  });
}

/** Write workflows, reader actions, and click/keyboard routing for the Feed stage. */
export function createStageActions(
  page: FeedPage,
  state: FeedStageState,
  value: (name: string, fallback: string) => string,
  setFilters: (saved?: { quick?: string; fields?: Record<string, string> }) => void,
  setFilterOpen: (open: boolean, scrollTop?: number) => void,
  collapse: () => boolean,
  filter: () => void,
  reload: () => void,
  scroll: () => FeedScrollState,
  select: StageSelect,
): (target: Element, event: MouseEvent) => Promise<void> {
  const { q } = page;
  const unignoring = new Set<string>();
  const click = async (target: Element, event: MouseEvent): Promise<void> => {
    const materialPager = target.closest<HTMLButtonElement>("[data-feed-material-page]");
    if (materialPager) {
      if (materialPager.disabled || !state.selected) return;
      materialPager.disabled = true;
      try { await select(state.selected, false, scroll(), true, page.signal(), materialPager.dataset.feedMaterialPage); }
      finally { if (materialPager.isConnected) materialPager.disabled = false; }
      return;
    }
    const attachment = target.closest<HTMLButtonElement>("[data-feed-attachment-action]");
    if (attachment) { await useAttachment(page, state, attachment); return; }
    const pager = target.closest<HTMLButtonElement>("[data-feed-page],[data-feed-retry-list]");
    if (pager) {
      const retry = pager.hasAttribute("data-feed-retry-list");
      if (pager.disabled || !retry && !pager.dataset.feedPage) return;
      pager.disabled = true;
      try { await page.refresh(retry ? undefined : "more"); } finally { if (pager.isConnected) pager.disabled = false; }
      return;
    }
    if (target.closest("[data-feed-collapse]")) {
      const id = state.selected;
      if (collapse()) {
        // An item-only read still in flight must not replace the list or consume its saved scroll position.
        page.change();
        const check = page.guard();
        await page.refresh();
        // A slow re-read must not steal focus from a search or another article.
        if (!page.holds(check) || document.activeElement !== document.body) return;
      }
      const row = page.all(ENTRY).find(item => item.dataset.feedEntryId === id && shownFeedRow(item));
      (row ?? q("[data-feed-quick][aria-pressed=true]"))?.focus({ preventScroll: true });
      return;
    }
    if (target.closest("[data-retry-feed-detail]")) { if (state.selected) await select(state.selected, true); return; }
    const quickButton = target.closest<HTMLElement>("[data-feed-quick]");
    if (quickButton) {
      const next = quickButton.dataset.feedQuick || "all";
      const status = q<HTMLSelectElement>("[data-feed-status-filter]");
      if (status && (next === "saved" || state.quick === "saved")) status.value = next === "saved" ? "saved" : "active";
      state.quick = next;
      reload();
      return;
    }
    const option = target.closest<HTMLElement>("[data-feed-filter-option]");
    if (option) {
      const control = q<HTMLSelectElement>("[data-feed-" + (option.dataset.feedFilterOption === "sort" ? "sort" : option.dataset.feedFilterOption + "-filter") + "]");
      if (control) {
        control.value = option.dataset.feedFilterValue || "";
        if (option.dataset.feedFilterOption === "status" && state.quick !== "unread") state.quick = control.value === "saved" ? "saved" : "all";
      }
      reload();
      return;
    }
    if (target.closest("[data-feed-filter-trigger]")) { setFilterOpen(!!q("[data-feed-filter-panel]")?.hidden); return; }
    if (target.closest("[data-feed-filter-reset],[data-feed-clear-filters]")) {
      const inside = target.closest("[data-feed-filter-panel]");
      setFilters();
      reload();
      // The reset button disables itself. Keep Escape and Tab inside the open panel.
      if (inside) q('[data-feed-filter-option][aria-checked="true"]')?.focus();
      return;
    }
    const popup = target.closest<HTMLDetailsElement>("[data-feed-more]");
    if (popup && target.closest("button")) {
      popup.open = false;
      popup.querySelector("summary")?.focus({ preventScroll: true });
    }
    const convert = target.closest<HTMLElement>("[data-feed-convert]");
    if (convert) {
      event.preventDefault();
      window.dispatchEvent(new CustomEvent("molis:placement-convert", { detail: { source: { kind: "feed_item", id: convert.dataset.feedConvert }, except: ["feed", "goal", "inbox"] } }));
      return;
    }
    const action = target.closest<HTMLButtonElement>("[data-feed-action]");
    if (action) {
      event.preventDefault();
      const article = action.closest<HTMLElement>("[data-feed-detail]");
      if (article) {
        const status = q("[data-feed-action-status]", article);
        if (status) status.hidden = true;
        if (action === article.ownerDocument.activeElement) {
          q("[data-feed-more] summary", article)?.focus({ preventScroll: true });
        }
      }
      await runItemAction(page, state, value, collapse, filter, unignoring, action);
      return;
    }
    const row = target.closest<HTMLElement>(ENTRY);
    if (!row) return;
    await select(row.dataset.feedEntryId!, true);
  };
  bindStageKeys(page, setFilterOpen);
  return click;
}
