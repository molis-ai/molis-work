import { ASSISTANT_WENT_ON_EVENT } from "@molis-ai/molis-work-contracts/platform/dom-events";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { MainlineGroup, MainlineResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { mountProjectStrip } from "./project-strip.js";
import { mountSwitcherCreate } from "./mainline-create.js";
import { installMatters, openMatters } from "./matters/loader.js";
import type { MattersHost } from "./matters/ports.js";
import {
  buildWorkItemSummaries, escapeHtml as e, icon, otherItemsWaitingCount, subjectsBehind, subjectsIn, turnedSince,
  t as uiText, type MainlineResolvedItem, type MainlineViewResponse, type WorkItemChangedDetail, countedForPerson,
} from "./mainline-ui.js";
import { groupDisplayName, itemDisplayTitle, showUndoOrToast } from "./mainline-names.js";

const EMPTY_VIEW: MainlineViewResponse = {
  mainline: { revision: "", current: null, items: [], groups: [], recent: [], completed: [], completed_total: 0, first: null, orders: [] },
  resolved: {},
  counts: { items: {}, groups: {} },
  sources: [],
  task_items: {},
  subject_items: {},
  makes: [],
};

/** How many matters are too many to find by eye. */
const SEARCH_FROM = 8;

interface SwitcherRenderState {
  readonly view: MainlineViewResponse;
  readonly query: string;
  readonly collapsedGroups: ReadonlySet<string>;
  readonly completedExpanded: boolean;
}

export interface MainlineSwitcherHost {
  readonly projectId: string;
  route(path: string): string;
  showToast(message: string | unknown, isError?: boolean): void;
  openHome(): void;
  readonly itemAtOpen?: string | null;
  beforeSwitch?(): Promise<boolean> | undefined;
  /** The panels of the bottom bar's circles: the matters are in the 项目 one. */
  readonly menus: import("./shell/bar-menus.js").BarMenus;
  openObject(subject: { kind: string; id: string }, beside?: boolean): Promise<boolean>;
  /** What the page of all matters needs of the workbench; without it (a page with no bar) there is none. */
  readonly matters?: Pick<MattersHost, "line" | "openPlace" | "pluginTitle" | "front" | "ask" | "putIn" | "heard" | "heardElsewhere" | "column">;
}

interface CraftGlobals {
  molisWorkRequest?: UiRequest;
  molisCraft?: {
    carry?(from: Element, change: () => unknown): unknown;
    turn?(target: Element | null, back?: boolean): void;
  };
}

function itemDot(resolved: MainlineResolvedItem | undefined, waiting: number): string {
  const state = resolved?.state ?? "ok";
  if (resolved?.presentation?.done) return icon("check");
  return `<span class="ml-dot" data-waiting="${waiting > 0}" data-state="${state}" aria-hidden="true"></span>`;
}

function renderItemRow(
  view: MainlineViewResponse, itemId: string, pinned: boolean, groupId: string | null, index: number, groupLen: number, completed: boolean,
): string {
  const item = view.mainline.items.find((entry) => entry.item_id === itemId);
  const res = view.resolved[itemId];
  const state = res?.state ?? "ok";
  const title = itemDisplayTitle(res, item?.name);
  const count = view.counts.items[itemId] ?? { waiting: 0, running: 0 };
  const current = view.mainline.current === itemId;
  const sub = state === "ok" && res?.plugin_title ? `<span class="ml-item-sub">${e(res.plugin_title)}</span>` : "";
  const badge = count.waiting > 0 ? `<span class="ml-badge-wait" title="${e(uiText.text("workbench.mainline.waiting-badge", { n: count.waiting }))}">${count.waiting}</span>` : "";
  const pinGlyph = pinned ? `<span class="ml-item-pin" aria-hidden="true">${icon("pin")}</span>` : "";
  const acts: string[] = [];
  if (state !== "ok") {
    acts.push(`<button class="ml-icon-btn" type="button" data-ml-remove="${e(itemId)}" aria-label="${e(uiText.text("workbench.mainline.remove-item"))}" title="${e(uiText.text("workbench.mainline.remove-item"))}">${icon("x")}</button>`);
  } else if (completed) {
    acts.push(`<button class="ml-icon-btn" type="button" data-ml-restore="${e(itemId)}" aria-label="${e(uiText.text("workbench.mainline.restore-item"))}" title="${e(uiText.text("workbench.mainline.restore-item"))}">${icon("undo")}</button>`);
    acts.push(`<button class="ml-icon-btn" type="button" data-ml-remove="${e(itemId)}" aria-label="${e(uiText.text("workbench.mainline.remove-item"))}" title="${e(uiText.text("workbench.mainline.remove-item"))}">${icon("x")}</button>`);
  } else if (groupId) {
    if (index > 0) acts.push(`<button class="ml-icon-btn" type="button" data-ml-up="${e(itemId)}" data-ml-group="${e(groupId)}" aria-label="${e(uiText.text("workbench.mainline.move-up"))}" title="${e(uiText.text("workbench.mainline.move-up"))}">${icon("chevron-up")}</button>`);
    if (index + 1 < groupLen) acts.push(`<button class="ml-icon-btn" type="button" data-ml-down="${e(itemId)}" data-ml-group="${e(groupId)}" aria-label="${e(uiText.text("workbench.mainline.move-down"))}" title="${e(uiText.text("workbench.mainline.move-down"))}">${icon("chevron-down")}</button>`);
    const pinLabel = uiText.text(pinned ? "workbench.mainline.unpin" : "workbench.mainline.pin");
    acts.push(`<button class="ml-icon-btn" type="button" data-ml-pin="${e(itemId)}" data-ml-group="${e(groupId)}" data-ml-pinned="${pinned}" aria-label="${e(pinLabel)}" title="${e(pinLabel)}">${icon("pin")}</button>`);
    const completionLabel = uiText.text(res?.presentation?.done ? "workbench.mainline.archive-done" : "workbench.mainline.mark-done");
    acts.push(`<button class="ml-icon-btn" type="button" data-ml-done="${e(itemId)}" aria-label="${e(completionLabel)}" title="${e(completionLabel)}">${icon("check")}</button>`);
  }
  return `<div class="ml-item-row" data-ml-row="${e(itemId)}" data-current="${current}" data-state="${state}">`
    + `<button class="ml-item-pick" type="button" data-ml-pick="${e(itemId)}" data-state="${state}"${current ? ' aria-current="page"' : ""}>${itemDot(res, count.waiting)}<span class="ml-item-title" title="${e(title)}">${e(title)}</span>${pinGlyph}${sub}${badge}</button>`
    + `<span class="ml-item-acts">${acts.join("")}</span></div>`;
}

function renderGroupSection(group: MainlineGroup, state: SwitcherRenderState, needle: string): string {
  const matched = needle
    ? group.items.filter((entry) => {
      const item = state.view.mainline.items.find((one) => one.item_id === entry.item_id);
      return itemDisplayTitle(state.view.resolved[entry.item_id], item?.name).toLowerCase().includes(needle);
    })
    : group.items;
  // A group with nothing in it is for the page of all matters to show; here it would only be a heading over nothing.
  if (!matched.length) return "";
  const expanded = Boolean(needle) || !state.collapsedGroups.has(group.group_id);
  const groupCount = state.view.counts.groups[group.group_id] ?? { waiting: 0, running: 0 };
  const waitBadge = groupCount.waiting > 0
    ? `<span class="ml-badge-wait" title="${e(uiText.text("workbench.mainline.waiting-badge", { n: groupCount.waiting }))}">${groupCount.waiting}</span>`
    : "";
  const rows = matched.map((entry, idx) => renderItemRow(state.view, entry.item_id, entry.pinned, group.group_id, idx, matched.length, false)).join("");
  return `<section class="ml-group" data-ml-group-section="${e(group.group_id)}">`
    + `<button class="ml-group-head" type="button" data-ml-group-toggle="${e(group.group_id)}" aria-expanded="${expanded}">${icon("chevron-right")}<span class="ml-group-name">${e(groupDisplayName(group))}</span><span class="ml-group-count">${matched.length}</span>${waitBadge}</button>`
    + `<div class="ml-group-items"${expanded ? "" : " hidden"}>${rows}</div></section>`;
}

function renderCompletedSection(state: SwitcherRenderState, needle: string): string {
  const ids = state.view.mainline.completed;
  if (!ids.length) return "";
  const matched = needle
    ? ids.filter((id) => {
      const item = state.view.mainline.items.find((one) => one.item_id === id);
      return itemDisplayTitle(state.view.resolved[id], item?.name).toLowerCase().includes(needle);
    })
    : ids;
  if (needle && !matched.length) return "";
  const expanded = Boolean(needle) || state.completedExpanded;
  const rows = matched.map((id, idx) => renderItemRow(state.view, id, false, null, idx, matched.length, true)).join("");
  return `<section class="ml-group" data-ml-completed-section>`
    + `<button class="ml-group-head" type="button" data-ml-completed-toggle aria-expanded="${expanded}">${icon("chevron-right")}<span class="ml-group-name">${e(uiText.text("workbench.mainline.completed-count", { n: state.view.mainline.completed_total }))}</span></button>`
    + `<div class="ml-group-items"${expanded ? "" : " hidden"}>${rows}</div></section>`;
}

const mainlineSearchShown = (state: Pick<SwitcherRenderState, "view" | "query">): boolean => Boolean(state.query) || state.view.mainline.items.length > SEARCH_FROM;

function renderMainlineSwitcherBody(state: SwitcherRenderState): string {
  const needle = state.query.trim().toLowerCase();
  const groupsHtml = state.view.mainline.groups.map((group) => renderGroupSection(group, state, needle)).join("");
  const doneHtml = renderCompletedSection(state, needle);
  if (needle && !groupsHtml && !doneHtml) return `<p class="ml-no-match">${e(uiText.text("workbench.mainline.no-match"))}</p>`;
  return groupsHtml + doneHtml || (state.view.mainline.revision ? `<p class="ml-no-match">${e(uiText.text("workbench.mainline.empty-title"))}</p>` : "");
}

function renderMainlineSwitcherShell(): string {
  const placeholder = e(uiText.text("workbench.mainline.search-placeholder"));
  const all = e(uiText.text("workbench.matters.all-matters")), more = e(uiText.text("workbench.project-menu.more"));
  const expand = e(uiText.text("workbench.project-menu.expand"));
  return `<div class="ml-path" data-ml-path></div>`
    + `<div class="ml-index" data-ml-index hidden><button class="mw-menu__item" type="button" data-ml-back aria-label="${e(uiText.text("common.control.back"))}">${icon("chevron-left")}<span>${all}</span></button>`
    + `<label class="ml-search-wrap" data-ml-search hidden>${icon("search")}<input class="mw-input ml-search-input" type="search" data-mainline-search placeholder="${placeholder}" aria-label="${placeholder}" autocomplete="off"></label>`
    + `<div class="ml-scroll" data-ml-scroll></div></div>`
    + `<div class="ml-foot"><button class="mw-menu__item" type="button" data-ml-index-open aria-label="${all}" title="${all}">${icon("rows")}<span>${all}</span></button>`
    + `<div data-ml-create-box></div><button class="mw-menu__item" type="button" data-mainline-all title="${e(uiText.text("workbench.matters.whole-line"))}">${icon("maximize")}<span>${expand}</span></button>`
    + `<button class="mw-menu__item" type="button" data-project-more aria-expanded="false" aria-label="${more}" title="${more}">${icon("more")}</button></div>`;
}

function readStoredSet(key: string): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : []);
  } catch { return new Set(); }
}

function writeStoredSet(key: string, values: ReadonlySet<string>): void {
  try { localStorage.setItem(key, JSON.stringify([...values])); } catch { /* viewer convenience only */ }
}

/** The current matter is what the 项目 circle stands for while one is chosen: its name is the circle's. */
function paintSwitcherCircle(current: MainlineViewResponse): void {
  const circle = document.querySelector<HTMLElement>('[data-bar-menu="projects"]'), id = current.mainline.current;
  if (!circle) return;
  const item = id ? current.mainline.items.find((entry) => entry.item_id === id) : undefined;
  const name = [document.body.dataset.projectTitle, id ? itemDisplayTitle(current.resolved[id], item?.name) : ""].filter(Boolean).join(" › ");
  circle.title = circle.ariaLabel = name || uiText.text("workbench.bar.project");
  circle.toggleAttribute("data-matter", Boolean(id));
}

function announceWorkItemChange(current: MainlineViewResponse, previousId: string | null, firstEntry: boolean, turned: readonly string[] = []): void {
  const id = current.mainline.current;
  const item = id ? current.mainline.items.find((entry) => entry.item_id === id) : undefined;
  const res = id ? current.resolved[id] : undefined;
  const turnedSet = new Set(turned);
  const detail: WorkItemChangedDetail = {
    item_id: id, item_name: id ? itemDisplayTitle(res, item?.name) : null, previous_id: previousId, first_entry: firstEntry,
    source: item?.source ?? null, other_waiting: otherItemsWaitingCount(current, id),
    sources: current.sources, items: buildWorkItemSummaries(current), task_items: current.task_items, behind: subjectsBehind(current),
    turned: [...subjectsIn(current, turnedSet), ...turned.map(itemId => `work_item:${itemId}`)],
  };
  document.dispatchEvent(new CustomEvent("molis-work:work-item-changed", { detail }));
}

function paintSwitcherLoadState(
  slot: HTMLElement, request: UiRequest, loadState: "idle" | "loading" | "error" | "ready",
  hydrated: boolean, loadError: unknown, retry: () => void,
): void {
  let el = slot.querySelector<HTMLElement>("[data-ml-load-state]");
  if (!el) {
    el = slot.ownerDocument.createElement("div");
    el.className = "ml-load-state"; el.dataset.mlLoadState = ""; el.hidden = true;
    const scrollEl = slot.querySelector("[data-ml-path]");
    if (scrollEl) scrollEl.before(el); else slot.prepend(el);
  }
  if (loadState === "loading" && !hydrated) {
    el.hidden = false; el.setAttribute("role", "status"); el.textContent = uiText.text("workbench.assistant-tabs.loading");
    return;
  }
  if (loadState === "error") {
    el.hidden = false; el.setAttribute("role", "alert");
    request.show(el, loadError, uiText.text("workbench.mainline.error.items-unavailable"), { retry });
    if (!stepOf(loadError)) {
      const btn = el.ownerDocument.createElement("button");
      btn.type = "button"; btn.className = "mw-btn mw-btn--secondary mw-btn--sm"; btn.dataset.mlRetry = "";
      btn.textContent = uiText.text("common.control.retry"); btn.addEventListener("click", retry);
      el.append(" ", btn);
    }
    return;
  }
  el.hidden = true; el.replaceChildren();
}

function handleSwitcherClick(
  event: MouseEvent, view: MainlineViewResponse, groupsKey: string, collapsedGroups: Set<string>,
  toggleCompleted: () => void,
  switchTo: (id: string | null, origin?: Element | null, openHome?: boolean) => Promise<void>,
  openAll: () => void, complete: (id: string, done: boolean) => void, remove: (id: string) => void,
  runMutation: (path: string, body: Record<string, unknown>) => Promise<void>,
  paint: () => void,
): void {
  const target = event.target instanceof Element ? event.target : null;
  if (!target || !view) return;
  if (target.closest("[data-project-home]")) { void switchTo(null, target.closest("[data-project-home]"), true); return; }
  const pick = target.closest<HTMLElement>("[data-ml-pick]");
  if (pick?.dataset.mlPick) {
    if (pick.dataset.state !== "missing" && pick.dataset.state !== "denied") void switchTo(pick.dataset.mlPick, pick);
    return;
  }
  const groupToggle = target.closest<HTMLElement>("[data-ml-group-toggle]");
  if (groupToggle?.dataset.mlGroupToggle) {
    const gid = groupToggle.dataset.mlGroupToggle;
    if (collapsedGroups.has(gid)) collapsedGroups.delete(gid); else collapsedGroups.add(gid);
    writeStoredSet(groupsKey, collapsedGroups); paint(); return;
  }
  if (target.closest("[data-ml-completed-toggle]")) { toggleCompleted(); return; }
  if (target.closest("[data-mainline-all]")) { openAll(); return; }
  const doneBtn = target.closest<HTMLElement>("[data-ml-done]");
  if (doneBtn?.dataset.mlDone) { complete(doneBtn.dataset.mlDone, true); return; }
  const restoreBtn = target.closest<HTMLElement>("[data-ml-restore]");
  if (restoreBtn?.dataset.mlRestore) { complete(restoreBtn.dataset.mlRestore, false); return; }
  const remBtn = target.closest<HTMLElement>("[data-ml-remove]");
  if (remBtn?.dataset.mlRemove) {
    remove(remBtn.dataset.mlRemove);
    return;
  }
  const pinBtn = target.closest<HTMLElement>("[data-ml-pin]");
  if (pinBtn?.dataset.mlPin && pinBtn.dataset.mlGroup) {
    const group = view.mainline.groups.find((g) => g.group_id === pinBtn.dataset.mlGroup);
    const idx = Math.max(0, group?.items.findIndex((entry) => entry.item_id === pinBtn.dataset.mlPin) ?? 0);
    void runMutation("/api/mainline/items/move", { item_id: pinBtn.dataset.mlPin, group_id: pinBtn.dataset.mlGroup, index: idx, pinned: pinBtn.dataset.mlPinned !== "true" });
    return;
  }
  const up = target.closest<HTMLElement>("[data-ml-up]"), down = target.closest<HTMLElement>("[data-ml-down]");
  if (up || down) {
    const btn = (up ?? down)!, itemId = (up ? btn.dataset.mlUp : btn.dataset.mlDown)!, gid = btn.dataset.mlGroup!;
    const idx = view.mainline.groups.find((g) => g.group_id === gid)?.items.findIndex((entry) => entry.item_id === itemId) ?? -1;
    if (idx >= 0) void runMutation("/api/mainline/items/move", { item_id: itemId, group_id: gid, index: up ? Math.max(0, idx - 1) : idx + 1 });
  }
}

/** Several changes to one object in a row are read once. */
const SETTLED_MS = 120;
function bindSwitcherGlobalEvents(
  host: MainlineSwitcherHost, openAll: () => void,
  getView: () => MainlineViewResponse, isHydrated: () => boolean, underWay: () => Promise<unknown> | undefined,
  refresh: (emit?: boolean) => Promise<MainlineViewResponse | null>,
  switchTo: (id: string | null) => Promise<void>,
): void {
  document.addEventListener("molis-work:work-item-switch", (event) => {
    const detail = (event as CustomEvent<{ item_id?: string | null; open_switcher?: boolean; previous?: boolean; open_all?: boolean }>).detail ?? {};
    if (detail.open_switcher) { setTimeout(() => host.menus.open("projects")); return; }
    if (detail.open_all) { openAll(); return; }
    if (detail.previous) {
      const view = getView(), done = new Set(view?.mainline.completed ?? []);
      const prev = view?.mainline.recent.find((id) => id !== view?.mainline.current && !done.has(id)) ?? null;
      void switchTo(prev); return;
    }
    if ("item_id" in detail) void switchTo(detail.item_id ?? null);
  });
  document.addEventListener("keydown", (event) => {
    if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.code === "BracketLeft") {
      if (event.target instanceof Element && event.target.closest(".xterm, input, textarea, [contenteditable]")) return;
      event.preventDefault();
      document.dispatchEvent(new CustomEvent("molis-work:work-item-switch", { detail: { previous: true } }));
    }
  });
  document.addEventListener("molis-work:plugins-changed", () => { if (isHydrated()) void refresh(true); });
  window.addEventListener("molis:placement-changed", () => { if (isHydrated()) void refresh(true); });
  // Whether a matter that is a plugin's object is done, and what it is called, is for that plugin to say: once it changed the object, it is asked again.
  let due: ReturnType<typeof setTimeout> | undefined;
  globalThis.molisWorkSubscribeShellEvents?.({ frame(frame) {
    if (!isHydrated() || frame.kind !== "reset" && (frame.kind !== "invalidate" || frame.partition_id !== null && frame.partition_id !== host.projectId)) return;
    if (frame.kind === "invalidate") {
      const { mainline, sources } = getView(), theirs = new Set(sources.flatMap(({ kind, owner }) => owner === frame.plugin_uuid ? [kind] : []));
      if (!mainline.items.some(({ source }) => source && theirs.has(source.kind) && (frame.subjects?.some(({ kind, id }) => kind === source.kind && id === source.id) ?? frame.topics.includes("mainline")))) return;
    }
    clearTimeout(due); due = setTimeout(() => void refresh(true), SETTLED_MS);
  } });
  // N53: ride the page's single `/api/attention` read on boot so projects with zero work items send zero extra HTTP requests until the person opens the switcher.
  let bootChecked = false;
  document.addEventListener("molis-work:attention", (event) => {
    const summary = (event as CustomEvent<{ mainline_summary?: { revision?: string; has_items?: boolean; current?: string | null } | null }>).detail?.mainline_summary;
    // Changed since this page read it: by the Assistant, another window or an outside tool.
    if (isHydrated()) { if (summary?.revision && summary.revision !== getView().mainline.revision) void refresh(true); return; }
    if (bootChecked) return;
    bootChecked = true;
    const reading = underWay();
    // The page of matters, opened with the window, has asked already: a second read beside it would only put the first one's answer off.
    if (reading) void reading.then(() => { if (summary?.revision && summary.revision !== getView().mainline.revision) void refresh(true); });
    else if (!summary || summary.has_items || summary.current) void refresh(true);
  });
}

export function mountMainlineSwitcher(host: MainlineSwitcherHost) {
  const slot = document.querySelector<HTMLElement>("[data-project-matters]"), panel = slot?.closest<HTMLElement>("[data-project-panel]") ?? null;
  const globals = globalThis as typeof globalThis & CraftGlobals;
  const request = globals.molisWorkRequest;
  if (!slot || !panel || !request || !host.projectId) return null;

  const GROUPS_KEY = `molis.mainline.groups:${host.projectId}`;
  const VISITED_KEY = `molis.mainline.visited:${host.projectId}`;
  // `read` is what the Host answered; `view` is what shows, without what the person put off.
  let read: MainlineViewResponse = EMPTY_VIEW, view: MainlineViewResponse = EMPTY_VIEW, hydrated = false, loadState: "idle" | "loading" | "error" | "ready" = "idle", loadError: unknown = null;
  let lastBodyHtml = "", query = "", completedExpanded = false, lastCurrent: string | null | undefined;
  const collapsedGroups = readStoredSet(GROUPS_KEY), visited = readStoredSet(VISITED_KEY);
  const api = <T = unknown>(path: string, body: Record<string, unknown> = {}): Promise<T> => request<T>(host.route(path), { method: "POST", body });
  const close = () => host.menus.close();
  const syncHomeCurrent = () => {
    const home = panel.querySelector<HTMLElement>("[data-project-home]");
    if (view.mainline.current === null) home?.setAttribute("aria-current", "true"); else home?.removeAttribute("aria-current");
  };
  const paintLoad = () => paintSwitcherLoadState(slot, request, loadState, hydrated, loadError, () => void refresh(true));

  // Keep the editor mounted while the list, counts and available sources change.
  slot.innerHTML = renderMainlineSwitcherShell();
  const scrollEl = slot.querySelector<HTMLElement>("[data-ml-scroll]")!;
  const paint = () => {
    paintLoad(); syncHomeCurrent();
    const state = { view, query, collapsedGroups, completedExpanded };
    slot.querySelector<HTMLElement>("[data-ml-search]")!.hidden = !mainlineSearchShown(state);
    const nextBody = renderMainlineSwitcherBody(state);
    if (nextBody !== lastBodyHtml) { lastBodyHtml = nextBody; scrollEl.innerHTML = nextBody; }
    updateSources(view.sources);
    paintSwitcherCircle(view);
  };

  const nameIn = (id: string) => itemDisplayTitle(view.resolved[id], view.mainline.items.find(item => item.item_id === id)?.name);
  const take = (next: MainlineViewResponse) => { read = next; view = countedForPerson(next, host.matters?.line.quiet() ?? [], host.matters?.line.stopped() ?? []); };
  // Which matter something belongs to comes with the read of the matters, so something new on the line (a conversation just opened in one) asks for it once.
  const asked = new Set<string>(), unknown = () => { const { events, tasks } = host.matters?.line.read() ?? { events: [], tasks: [] };
    const fresh = [...events, ...tasks].map(({ subject }) => `${subject.kind}:${subject.id}`).filter(key => !asked.has(key)); for (const key of fresh) asked.add(key); return fresh.length > 0; };
  // What was put off counts again on its day, and the other way round, with no new read of the matters.
  host.matters?.line.changed(() => {
    if (!hydrated) return;
    if (unknown()) { void refresh(true); return; }
    const before = view.counts, elsewhere = otherItemsWaitingCount(view, view.mainline.current); take(read);
    if (JSON.stringify(before) === JSON.stringify(view.counts)) return;
    paint();
    if (elsewhere !== otherItemsWaitingCount(view, view.mainline.current)) announceWorkItemChange(view, view.mainline.current, false);
  });
  let readGeneration = 0, switchGeneration = 0;
  let reading: Promise<MainlineViewResponse | null> | undefined;
  const refresh = (emit = true): Promise<MainlineViewResponse | null> => {
    // Another read may begin meanwhile and be shown in its place: whoever asked is answered once that one is there, never with what stood before.
    const mine: Promise<MainlineViewResponse | null> = readView(emit).then(read => reading && reading !== mine ? reading : read).finally(() => { if (reading === mine) reading = undefined; });
    return reading = mine;
  };
  // Several choices can wait on the same draft save. Only the last one may switch.
  let saving: Promise<boolean> | undefined;
  const saveBeforeSwitch = () => saving ??= host.beforeSwitch?.()?.finally(() => { saving = undefined; });
  // The project-wide selection can change between a confirmed switch and reading the list.
  const forWindow = (next: MainlineViewResponse, current: string | null | undefined) =>
    current === undefined || current === next.mainline.current || (current !== null && !next.mainline.groups.some(group => group.items.some(entry => entry.item_id === current)))
      ? next : { ...next, mainline: { ...next.mainline, current } };
  /** This window stays with the matter in hand, so nothing moves away from under the person. */
  const readView = async (emit: boolean): Promise<MainlineViewResponse | null> => {
    const generation = ++readGeneration;
    if (!hydrated) { loadState = "loading"; loadError = null; paintLoad(); }
    unknown();
    try {
      let next = await api<MainlineViewResponse>("/api/mainline/items/view", {});
      if (generation !== readGeneration) return view;
      next = forWindow(next, lastCurrent);
      const firstRead = !hydrated, prev = (firstRead ? host.itemAtOpen : lastCurrent) ?? null, stood = view;
      if (prev !== next.mainline.current) {
        const ready = saveBeforeSwitch();
        if (ready && !await ready) {
          if (!firstRead) return null;
          next = { ...next, mainline: { ...next.mainline, current: prev } };
        }
        if (generation !== readGeneration) return view;
      }
      const changed = prev !== next.mainline.current;
      take(next);
      const turned = firstRead ? [] : turnedSince(stood, view); hydrated = true; loadState = "ready"; loadError = null;
      lastCurrent = next.mainline.current;
      paint(); for (const run of viewListeners) run();
      if (emit || changed || turned.length || firstRead && prev) {
        announceWorkItemChange(view, prev, changed && Boolean(next.mainline.current && !visited.has(next.mainline.current)), turned.map(({ then }) => then));
      }
      // Their page says it where they stand; anywhere else in the window the person is told.
      if (!matters?.showing()) for (const { first, then } of turned) host.showToast(uiText.text("workbench.matters.turned", { first: nameIn(first), then: nameIn(then) }));
      return next;
    } catch (error) {
      if (generation !== readGeneration) return null;
      loadState = "error"; loadError = error; paintLoad(); for (const run of viewListeners) run(); return null;
    }
  };

  const switchTo = async (itemId: string | null, originEl?: Element | null, openHomeOnNull = false) => {
    const switchToken = ++switchGeneration;
    if (!hydrated && itemId !== null) await refresh(false);
    if (switchToken !== switchGeneration) return;
    const prev = view.mainline.current;
    if (prev === itemId) {
      close();
      if (itemId === null) host.openHome();
      else if (originEl && view.resolved[itemId]?.light) globalThis.molisWorkMatters?.open(itemId, "line");
      return;
    }
    try {
      const ready = saveBeforeSwitch();
      if (ready && (!await ready || switchToken !== switchGeneration || prev !== view.mainline.current)) return;
      const firstEntry = Boolean(itemId && !visited.has(itemId));
      const { mainline } = await api<MainlineResult>("/api/mainline/switch", { item_id: itemId });
      if (switchToken !== switchGeneration) return;
      const next = forWindow(await api<MainlineViewResponse>("/api/mainline/items/view", {}), mainline.current);
      // Only a later switch puts this one off. Reads of the matters come and go beside it (the switch itself sets one going) and give way to it.
      if (switchToken !== switchGeneration) return;
      // Pages are editable while both requests run. Include later typing and newly opened pages before changing the layout.
      const final = saveBeforeSwitch();
      if (final && (!await final || switchToken !== switchGeneration || prev !== view.mainline.current)) return;
      ++readGeneration;
      take(next); hydrated = true; loadState = "ready"; loadError = null; lastCurrent = next.mainline.current;
      announceWorkItemChange(view, prev, firstEntry && next.mainline.current === itemId);
      if (itemId && next.mainline.current === itemId) {
        // Only the person's first switch brings this matter to the front. Restoring a window keeps its own place on the line.
        if (firstEntry && next.resolved[itemId]?.light) globalThis.molisWorkMatters?.open(itemId, "line");
        visited.add(itemId); writeStoredSet(VISITED_KEY, visited);
      }
      const craft = globals.molisCraft;
      const applyVisual = () => {
        if (switchToken !== switchGeneration) return;
        paint(); close(); if (itemId === null && openHomeOnNull) host.openHome();
      };
      if (originEl && craft?.carry) craft.carry(originEl, applyVisual);
      else { applyVisual(); const stage = document.querySelector("[data-tab-panes]"); if (craft?.turn && stage) craft.turn(stage, !itemId); }
    } catch (error) { host.showToast(error, true); }
  };

  const viewListeners = new Set<() => void>();
  const leaveMenu = () => { if (host.menus.isOpen("projects")) close(); };
  const actions = host.matters;
  const matters = actions && installMatters({ ...actions, projectId: host.projectId, call: api, stream: (path, signal, onProgress) => request.stream(host.route(path), { body: {}, signal, onProgress }), toast: (message, isErr) => host.showToast(message, isErr),
    undoable: (message, undo) => showUndoOrToast(message, undo, host.showToast),
    openObject: host.openObject, openPage: () => { const opened = openMatters(); leaveMenu(); return opened; },
    openPlace: place => { actions.openPlace(place); leaveMenu(); },
    ask: (words, id) => { leaveMenu(); return actions.ask(words, id); },
    putIn: (id, entries) => { leaveMenu(); actions.putIn(id, entries); },
    async goOn(work_id, text) {
      // It goes on from the round before it, in the same folder and with the same tools.
      const { rounds } = await request<{ rounds: readonly { readonly run_id: string }[] }>(host.route(`/api/assistant/works/${encodeURIComponent(work_id)}`)), goes_on_run = rounds.at(-1)?.run_id;
      await api("/api/assistant/send", { work_id, request_id: crypto.randomUUID(), written_by: "page", board_go_on: true, ...(goes_on_run ? { goes_on_run } : {}), text });
      window.dispatchEvent(new CustomEvent(ASSISTANT_WENT_ON_EVENT, { detail: { work_id } }));
    },
    view: { read: () => view, state: () => loadState, refresh: () => refresh(true), changed: run => { viewListeners.add(run); return () => { viewListeners.delete(run); }; } } });
  const openAll = () => { close(); openMatters(); };
  const line = slot.querySelector<HTMLElement>("[data-ml-path]")!, index = slot.querySelector<HTMLElement>("[data-ml-index]")!;
  const resetQuery = () => {
    if (!query) return;
    query = ""; index.querySelector<HTMLInputElement>("[data-mainline-search]")!.value = ""; paint();
  };
  const showIndex = (on: boolean) => {
    line.hidden = on; index.hidden = !on;
    if (on) (index.querySelector<HTMLElement>("[data-ml-search]:not([hidden]) input") ?? index.querySelector<HTMLElement>("[data-ml-back]"))?.focus();
    else slot.querySelector<HTMLElement>("[data-ml-index-open]")?.focus();
  };
  const strip = mountProjectStrip(panel, slot);
  host.menus.on("projects", {
    opened() { panel.scrollTop = 0; matters?.menu(line); if (!reading) void refresh(!hydrated); },
    keepOpenOnItemRestore: true,
    closed() {
      strip?.reset(); matters?.menu(null); line.hidden = false; index.hidden = true;
      resetQuery();
    },
  });
  slot.querySelector("[data-ml-index-open]")!.addEventListener("click", () => showIndex(true));
  slot.querySelector("[data-ml-back]")!.addEventListener("click", () => showIndex(false));
  index.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented) { event.preventDefault(); showIndex(false); }
  });
  const runMutation = async (path: string, body: Record<string, unknown>, onSuccess?: (saved: MainlineResult) => void) => {
    let saved: MainlineResult;
    try { saved = await api<MainlineResult>(path, body); }
    catch (error) { host.showToast(error, true); return; }
    // The write gives us the result and its undo. The list read has its own error and retry.
    const latest = refresh(true);
    onSuccess?.(saved);
    await latest;
  };
  const complete = (itemId: string, completed: boolean) => {
    const item = view.mainline.items.find((entry) => entry.item_id === itemId);
    const title = itemDisplayTitle(view.resolved[itemId], item?.name);
    void runMutation("/api/mainline/items/complete", { item_id: itemId, completed }, ({ mainline }) => {
      if (!mainline.items.some(item => item.item_id === itemId)) {
        host.showToast(uiText.text("workbench.mainline.error.item-missing"), true);
        return;
      }
      const msg = uiText.text(completed ? "workbench.mainline.completed-toast" : "workbench.mainline.restored-toast", { name: title });
      if (completed) showUndoOrToast(msg, () => { void runMutation("/api/mainline/items/complete", { item_id: itemId, completed: false }); }, host.showToast);
      else host.showToast(msg);
    });
  };
  const remove = (itemId: string) => {
    void runMutation("/api/mainline/items/remove", { item_id: itemId }, () => showUndoOrToast(uiText.text("workbench.mainline.removed-toast"),
      () => { void runMutation("/api/mainline/items/restore", { item_id: itemId }); }, host.showToast));
  };

  panel.addEventListener("click", (event) => handleSwitcherClick(event, view, GROUPS_KEY, collapsedGroups,
    () => { completedExpanded = !completedExpanded; paint(); },
    switchTo, matters ? () => matters.expand(index.hidden ? "line" : "all") : openAll, complete, remove, runMutation, paint));
  slot.addEventListener("input", (event) => {
    const input = (event.target as Element)?.closest<HTMLInputElement>("[data-mainline-search]");
    if (!input) return;
    query = input.value; paint();
  });
  const updateSources = mountSwitcherCreate(slot.querySelector<HTMLElement>("[data-ml-create-box]")!, {
    create: body => api("/api/mainline/items/create", { ...body }),
    created: async () => { await refresh(true); },
    showToast: (message, error) => host.showToast(message, error),
  });
  bindSwitcherGlobalEvents(host, openAll, () => view, () => hydrated, () => reading, refresh, switchTo);
  paint();
  // A deliberate project switch enters its own workbench. Only the new owner binds its line, decisions and editor.
  if (strip && new URL(location.href).searchParams.get("projectMenu") === "1") {
    const url = new URL(location.href);
    url.searchParams.delete("projectMenu");
    history.replaceState(history.state, "", url);
    requestAnimationFrame(() => host.menus.open("projects"));
  }
  return { refresh, switchTo, openAll, current: () => view.mainline.current };
}
