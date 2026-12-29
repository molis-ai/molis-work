import { bindListboxSelection } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AttentionStatus } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { InboxActionEntry, InboxStageData } from "../actions.js";
import { compareInboxRows, inboxAttentionRank, inboxSearchText, inboxStageEntries, inInboxView as inView, isActiveInboxStatus as isActive } from "../projection.js";
import { INBOX_VIEWS, inboxEmptyState, inboxPrimitives as primitives, inboxViewCounts, renderInboxDetail, renderInboxStageRow, type InboxView, type InboxViewCounts } from "./workbench.js";

const uiText = globalThis.t;
const ROW = "[data-inbox-row]";
const DONE = "[data-inbox-done]";
const targetOf = (event: Event) => event.target instanceof Element ? event.target : null;

export type InboxHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "root" | "scope" | "pluginRoute" | "route" | "view" | "openItem" | "openPlugin" | "pluginTitle" | "recordSelected" | "surfaceFor" | "showToast" | "invokeAction" | "onRefresh">;

export interface InboxState {
  /** The status the list shows (the view buttons over it). */
  view: InboxView;
  /** What the person searched for, trimmed for matching only: the field keeps what they typed. */
  query: string;
  /** The rows picked in the list (its multi-select), by entry key. */
  picked: Set<string>;
  /** The entry open in the reading page, or "" while the list is shown. */
  selected: string;
}

/** What the parts of the page share. client.ts makes it; views, selection and handling install their parts on it. */
export interface InboxPage {
  readonly host: InboxHost;
  readonly root: HTMLElement;
  readonly state: InboxState;
  /** Changes on leaving an entry or hiding the page, even when the person returns to the same entry. */
  readonly selectionEpoch: number;
  q<T extends HTMLElement = HTMLElement>(selector: string, within?: ParentNode): T | null;
  all<T extends HTMLElement = HTMLElement>(selector: string, within?: ParentNode): T[];
  /** Every row, in the list's order. */
  rows(): HTMLElement[];
  /** The rows the view and the search show, in order. */
  shownRows(): HTMLElement[];
  rowOf(key: string): HTMLElement | null;
  /** A status write of the person's own: it is not given up when they open another entry or go back to the list. */
  write(key: string, status: AttentionStatus, revision?: number): Promise<InboxActionEntry>;
  /** Reads these entries again and draws them (their rows and details); the open entry stays open. */
  refreshEntries(keys: readonly string[], saved?: readonly InboxActionEntry[]): Promise<void>;
  /** Opens an entry in the reading page; `focus` puts the keyboard on its title. */
  open(key: string, focus?: boolean): void;
  /** Back to the list; `focusRow` puts the keyboard on the row that was open. */
  collapse(focusRow?: boolean): void;
  /** The view, the counts, the rows shown, the empty state and the pager, from the rows as they are now. */
  applyView(): void;
  setView(view: InboxView): void;
  paintPicks(): void;
  /** Handles (or opens again) the entry of a row from its mark. */
  toggleRow(key: string): Promise<void>;
  /** The detail's 「标记已处理」「忽略」「重新打开」. */
  handleDetail(button: HTMLButtonElement): Promise<void>;
  /** The picked rows' bar. */
  batch(action: string, button: HTMLButtonElement): Promise<void>;
}

export { isActive, inView };
export const keyOf = (row: HTMLElement) => row.dataset.inboxEntryKey ?? "";
export const titleOf = (row: HTMLElement | null | undefined) => row?.dataset.frameAssetTitle ?? "";

/** The row at `at` (or the first shown row), else the way out of an empty view, else the active view button. */
export function focusFallback(page: InboxPage, at?: number): void {
  const shown = page.shownRows();
  const row = at === undefined ? shown[0] : shown[Math.max(0, Math.min(at, shown.length - 1))];
  (row ?? page.q("[data-inbox-empty]:not([hidden]) [data-inbox-empty-go]:not([hidden])") ?? page.q('[data-inbox-view][aria-pressed="true"]'))?.focus({ preventScroll: true });
}

const searchable = (row: HTMLElement) => inboxSearchText(row.dataset.frameAssetTitle, row.dataset.frameReadingReason, row.dataset.frameReadingRelation);

/**
 * The views over the list and the search (product-experience-polish §3.2, UXP-21): every view button carries how many of what
 * is searched for it holds, so the counts and the rows are one scope; a view or search with nothing in it says so and offers the way
 * out (clearing the search, or the view that has some). The list itself is drawn once; a view or search only shows and hides rows.
 */
export function installViews(page: InboxPage): void {
  const { root, state } = page;
  const paintEmpty = (counts: InboxViewCounts) => {
    const empty = page.q("[data-inbox-empty]"), title = page.q("[data-inbox-empty-title]"), text = page.q("[data-inbox-empty-text]");
    const clear = page.q("[data-inbox-search-clear]"), go = page.q("[data-inbox-empty-go]");
    if (!empty || !title || !text || !clear || !go) return;
    const said = inboxEmptyState(state.view, state.query, counts, !!page.q(".inbox-partial"));
    empty.hidden = !said;
    if (!said) return;
    title.textContent = said.title;
    text.textContent = said.text;
    text.hidden = !said.text;
    clear.hidden = !state.query;
    go.hidden = !said.go;
    go.textContent = said.go?.words ?? "";
    if (said.go) go.dataset.inboxGoView = said.go.view; else delete go.dataset.inboxGoView;
  };
  /** The reading page's 「1 / 6」: where the open entry is among the rows shown. An entry the list does not show has no place in it. */
  const paintPager = () => {
    const pager = page.q("[data-inbox-detail]:not([hidden]) [data-inbox-pager]"), position = pager?.querySelector("[data-inbox-position]");
    if (!pager || !position) return;
    const shown = page.shownRows().map(keyOf);
    const at = state.selected ? shown.indexOf(state.selected) : -1;
    pager.hidden = at < 0 || shown.length < 2;
    if (at < 0) return;
    position.textContent = `${at + 1} / ${shown.length}`;
    pager.setAttribute("aria-label", uiText.text("inbox.pager.position", { index: at + 1, total: shown.length }));
    const [back, next] = page.all<HTMLButtonElement>("[data-inbox-step]", pager);
    if (back) back.disabled = at === 0;
    if (next) next.disabled = at === shown.length - 1;
  };
  page.applyView = () => {
    const query = state.query.toLocaleLowerCase();
    const found: string[] = [];
    for (const row of page.rows()) {
      const status = row.dataset.inboxStatus;
      const hit = !query || searchable(row).includes(query);
      if (hit) found.push(status ?? "");
      row.hidden = !(hit && inView(status, state.view));
    }
    const counts = inboxViewCounts(found);
    root.dataset.inboxShowing = state.view;
    for (const button of page.all("[data-inbox-view]")) {
      const view = button.dataset.inboxView as InboxView;
      const current = view === state.view;
      button.classList.toggle("is-current", current);
      button.setAttribute("aria-pressed", String(current));
      const count = page.q("[data-inbox-view-count]", button);
      if (count) count.textContent = String(counts[view]);
    }
    paintEmpty(counts);
    paintPager();
    // Asking the rule again needs a rule that can run and something still waiting; while it runs, the button is busy.
    const evaluate = page.q<HTMLButtonElement>(".inbox-more [data-inbox-evaluate]");
    if (evaluate && !evaluate.hasAttribute("aria-busy")) evaluate.disabled = evaluate.dataset.ruleAvailable !== "true" || !page.rows().some(row => isActive(row.dataset.inboxStatus));
  };
  page.setView = (view) => {
    if (!INBOX_VIEWS.includes(view)) return;
    state.view = view;
    page.applyView();
    page.paintPicks();
  };
  const search = page.q<HTMLInputElement>("[data-inbox-search]");
  search?.addEventListener("input", () => { state.query = search.value.trim(); page.applyView(); page.paintPicks(); }, { signal: page.host.scope.signal });
  page.q("[data-inbox-search-clear]")?.addEventListener("click", () => {
    if (!search) return;
    search.value = ""; state.query = ""; page.applyView(); page.paintPicks(); search.focus();
  }, { signal: page.host.scope.signal });
}

export function installSelect(page: InboxPage): void {
  const { state, host } = page;
  const { signal } = host.scope;
  const list = page.q("[data-inbox-rows]");
  if (!list) return;
  const multi = page.q("[data-inbox-multi]");
  let selecting = false;
  const setSelecting = (on: boolean) => {
    if (!multi) return;
    selecting = on;
    multi.setAttribute("aria-pressed", String(on));
    multi.textContent = uiText.text(on ? "inbox.batch.cancel" : "inbox.batch.select");
    list.dataset.selecting = String(on);
    if (!on) state.picked.clear();
    page.paintPicks();
  };
  multi?.addEventListener("click", () => setSelecting(!selecting), { signal });
  page.root.addEventListener("keydown", event => {
    if (selecting && event.key === "Escape" && !event.defaultPrevented && !event.isComposing &&
        !targetOf(event)?.closest("input, textarea, dialog, :popover-open") && !state.selected) {
      event.preventDefault(); setSelecting(false); multi?.focus();
    }
  }, { signal });
  const renderBatch = (rows: readonly HTMLElement[]) => {
    const bar = page.q("[data-inbox-batch]");
    if (!bar) return;
    bar.hidden = !selecting && state.picked.size === 0;
    if (bar.hidden) return;
    const picked = rows.map(row => row.dataset.inboxStatus);
    const visible = page.shownRows().length;
    const count = page.q("[data-inbox-batch-count]", bar);
    if (count) count.textContent = uiText.text("inbox.batch.count", { count: state.picked.size });
    // Handling applies to what still waits; opening again to what was handled or ignored.
    for (const button of page.all<HTMLButtonElement>("[data-inbox-batch-action]", bar)) {
      const action = button.dataset.inboxBatchAction;
      if (action === "all") button.hidden = rows.length >= visible;
      else if (action === "clear") button.hidden = selecting ? rows.length < visible || !visible : !rows.length;
      else button.hidden = action === "open" ? !picked.some(status => !isActive(status)) : !picked.some(isActive);
    }
  };
  const bar = page.q("[data-inbox-batch]");
  page.paintPicks = bindListboxSelection(list, {
    signal, selected: state.picked, keyOf, action: DONE, checkbox: "[data-inbox-pick]", bar,
    clearSelector: '[data-inbox-batch-action="clear"]',
    open: key => {
      if (selecting) page.rowOf(key)?.querySelector<HTMLInputElement>("[data-inbox-pick]")?.click();
      else page.open(key, true);
    },
    onChange: renderBatch,
  });
  list.addEventListener("click", event => {
    const row = targetOf(event)?.closest(DONE)?.closest<HTMLElement>(ROW);
    if (row) void page.toggleRow(keyOf(row));
  }, { signal });
  bar?.addEventListener("click", event => {
    const button = targetOf(event)?.closest<HTMLButtonElement>("[data-inbox-batch-action]");
    if (!button || button.dataset.inboxBatchAction === "clear") return;
    if (button.dataset.inboxBatchAction === "all") {
      for (const row of page.shownRows()) state.picked.add(keyOf(row));
      page.paintPicks();
      page.q('[data-inbox-batch-action="clear"]', bar)?.focus();
      return;
    }
    void page.batch(button.dataset.inboxBatchAction ?? "", button);
  }, { signal });
  installDragKeep(page, list);
}

/**
 * A row's drag slot shows while the row is pointed at or has the keyboard (the stylesheet). The frame draws the handle the person
 * drags over that slot, in the page around this one, so moving onto the handle leaves this document and the row would lose its
 * hover: the row that the pointer left from its slot keeps the slot shown until the pointer is back in this page.
 */
function installDragKeep(page: InboxPage, list: HTMLElement): void {
  const { signal } = page.host.scope;
  let kept: HTMLElement | null = null;
  const release = () => { kept?.classList.remove("is-handle"); kept = null; };
  list.addEventListener("pointerout", raw => {
    const event = raw as PointerEvent;
    // Leaving for another element of this document is an ordinary move; only leaving the document itself names no element.
    if (event.relatedTarget) return;
    release();
    for (const slot of page.all("[data-frame-drag-slot]", list)) {
      const box = slot.getBoundingClientRect();
      if (!box.width || event.clientX < box.left - 2 || event.clientX > box.right + 2 || event.clientY < box.top - 2 || event.clientY > box.bottom + 2) continue;
      kept = slot.closest<HTMLElement>(ROW);
      kept?.classList.add("is-handle");
      return;
    }
  }, { signal });
  page.root.addEventListener("pointerover", release, { signal });
}

/** The host may also deliver a subject from the origin slot inside this page. */
export function affectedEntryKeys(root: HTMLElement, subjects: readonly ActionSubject[]): string[] {
  const keys = new Set<string>();
  for (const { kind, id } of subjects) {
    if (kind === "inbox_entry") keys.add(id);
    else {
      const selector = `[data-inbox-origin-slot][data-origin-kind="${CSS.escape(kind)}"][data-origin-id="${CSS.escape(id)}"]`;
      for (const slot of root.querySelectorAll(selector)) {
        const key = slot.closest<HTMLElement>("[data-inbox-detail]")?.dataset.inboxDetail;
        if (key) keys.add(key);
      }
    }
  }
  return [...keys];
}

const rowOrder = (row: HTMLElement) => ({ attention_rank: Number(row.dataset.rank), updated_at: row.dataset.updatedAt!, entry_key: row.dataset.inboxEntryKey! });

const followingRow = (list: HTMLElement, entry: ReturnType<typeof rowOrder>) =>
  [...list.querySelectorAll<HTMLElement>(ROW)].find(other => compareInboxRows(entry, rowOrder(other)) < 0) ?? null;

/** Undo can make a hidden row visible before the next read. Place it using the same order as that read. */
export function restoreInboxRowOrder(page: InboxPage, row: HTMLElement, entry: InboxActionEntry): void {
  const rank = String(inboxAttentionRank(entry));
  if (row.dataset.rank === rank && row.dataset.updatedAt === entry.updated_at) return;
  row.dataset.rank = rank;
  row.dataset.updatedAt = entry.updated_at;
  const list = page.q("[data-inbox-rows]")!;
  const following = followingRow(list, rowOrder(row));
  if (following === row.nextElementSibling) return;
  const active = document.activeElement;
  list.insertBefore(row, following);
  if (active instanceof HTMLElement && row.contains(active)) active.focus({ preventScroll: true });
}

/** Reuse the stage's renderer for just the requested rows. Unrelated rows and details, including their mounted slots, stay in place. */
export function patchInboxEntries(root: HTMLElement, routePrefix: string, keys: readonly string[], data: InboxStageData): void {
  const entries = inboxStageEntries(data, routePrefix, primitives.text).map(entry => ({
    entry, row: renderInboxStageRow(entry, primitives), detail: renderInboxDetail(entry, primitives),
  }));
  const list = root.querySelector<HTMLElement>("[data-inbox-rows]")!;
  const workspace = root.querySelector<HTMLElement>("[data-inbox-stage-workspace]")!;
  for (const key of keys) {
    list.querySelector(`[data-inbox-row][data-inbox-entry-key="${CSS.escape(key)}"]`)?.remove();
    workspace.querySelector(`[data-inbox-detail="${CSS.escape(key)}"]`)?.remove();
  }
  for (const { entry, row, detail } of entries) {
    const following = followingRow(list, entry);
    if (following) following.insertAdjacentHTML("beforebegin", row); else list.insertAdjacentHTML("beforeend", row);
    workspace.insertAdjacentHTML("beforeend", detail);
  }
}

/** What a row says: the attributes it is drawn from (`renderInboxStageRow`); the page's own decorations (picked, current, shown) are not among them. */
const rowFacts = (row: Element) => JSON.stringify([...row.attributes].filter(attribute => attribute.name.startsWith("data-")).map(attribute => [attribute.name, attribute.value]));

/**
 * The whole list read again. Even a temporary detachment cancels a press, so an unchanged row is never moved out of the live list:
 * unchanged rows keep their relative order (rank, time and key are all in rowFacts), and new or changed rows go in around them.
 */
function refreshRows(list: Element, fresh: Element): void {
  const stale = new Map([...list.querySelectorAll<HTMLElement>("[data-inbox-row]")].map(row => [row.dataset.inboxEntryKey, row]));
  let before: HTMLElement | null = null;
  for (const row of [...fresh.querySelectorAll<HTMLElement>("[data-inbox-row]")].reverse()) {
    const live = stale.get(row.dataset.inboxEntryKey);
    if (live && rowFacts(live) === rowFacts(row)) {
      stale.delete(row.dataset.inboxEntryKey);
      before = live;
    } else {
      list.insertBefore(row, before);
      before = row;
    }
  }
  for (const row of stale.values()) row.remove();
}

export function replaceInboxStage(root: HTMLElement, html: string): void {
  const next = new DOMParser().parseFromString(html, "text/html");
  const list = root.querySelector<HTMLElement>("[data-inbox-rows]"), nextList = next.querySelector<HTMLElement>("[data-inbox-rows]");
  const workspace = root.querySelector<HTMLElement>("[data-inbox-stage-workspace]"), nextWorkspace = next.querySelector("[data-inbox-stage-workspace]");
  if (!list || !workspace || !nextList || !nextWorkspace) throw new Error(globalThis.t.text("inbox.client.could-not-refresh-inbox-list"));
  // The next-step rule in the head's menu follows the stage; while the menu is open or it is busy, it keeps itself and takes only the rule's new line.
  const more = root.querySelector<HTMLElement>(".inbox-more"), nextMore = next.querySelector<HTMLElement>(".inbox-more");
  if (more && nextMore) {
    if (!more.closest(":popover-open") && !more.querySelector("[aria-busy]")) more.replaceWith(nextMore);
    else {
      const rule = nextMore.querySelector("[data-inbox-rule]");
      if (rule) more.querySelector("[data-inbox-rule]")?.replaceWith(rule);
      // Preserve the focused menu while applyView recalculates whether this rule can run.
      const evaluate = more.querySelector<HTMLElement>("[data-inbox-evaluate]");
      if (evaluate) evaluate.dataset.ruleAvailable = nextMore.querySelector<HTMLElement>("[data-inbox-evaluate]")?.dataset.ruleAvailable ?? "false";
    }
  } else if (nextMore) root.querySelector("[data-inbox-compose-open]")?.after(nextMore);
  else more?.remove();
  // Only a full read covers all sources. Keep an unchanged status in place across repeated reads.
  const partial = root.querySelector(".inbox-partial"), nextPartial = next.querySelector(".inbox-partial");
  if (!nextPartial) partial?.remove();
  else if (!partial) root.querySelector("[data-inbox-empty]")?.before(nextPartial);
  refreshRows(list, nextList);
  for (const detail of [...workspace.querySelectorAll("[data-inbox-detail]")]) detail.remove();
  for (const detail of [...nextWorkspace.querySelectorAll("[data-inbox-detail]")]) workspace.append(detail);
}
