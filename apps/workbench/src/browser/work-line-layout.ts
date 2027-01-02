import { createImeGuard, isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { WorkLineEvent } from "@molis-ai/molis-work-contracts/services/mainline";
import { icon, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  EARLIER_AFTER, WORK_LISTS, renderLineChecking, renderListEarlier, renderListGroup, renderParkedList,
  renderPlaceCard, renderStackAnswered, renderStackHeading, renderTaskFloat, renderWorkOverview, workListName, workState, type WorkListId,
} from "../work-line-parts.js";
import { answersDecision, keepNote } from "./decision-note.js";
import { circleLog, type CircleRecorder, type CircleSubject } from "./work-circle-log.js";

/**
 * Shared work-line layout, task-float container/bridge, parked/tabbed lists, and card stack.
 * Keep top-level state pure (`/* @__PURE__ *\/`) so board frames and plugin-frame bundles tree-shake cleanly.
 */

const installed = /* @__PURE__ */ new WeakSet<Element>();

const LIST_HINT = {
  now: "workbench.work-line.list-now-hint",
  next: "workbench.work-line.list-next-hint",
  done: "workbench.work-line.list-done-hint",
} as const;

export function drawIfChanged(node: HTMLElement, html: string): void {
  if (node.dataset.drawn === html) return;
  node.innerHTML = html;
  node.dataset.drawn = html;
}

/** A capsule that cannot hold its name whole drops its note first: the name and the state word say more. */
function fitEvents(scope: ParentNode): void {
  const events = [...scope.querySelectorAll<HTMLElement>(".work-event")]
    .flatMap((event) => { const name = event.querySelector<HTMLElement>(".work-event-name"); return name && event.querySelector(".work-event-note") ? [{ event, name }] : []; });
  for (const { event } of events) event.removeAttribute("data-tight");
  const tight = events.map(({ name }) => name.scrollWidth > name.clientWidth + 1);
  events.forEach(({ event }, index) => event.toggleAttribute("data-tight", tight[index]));
}

/** Places the task/subagent float inside the information column or beside/over the dialog. */
export function installTaskFloatLayout(float: HTMLElement): () => void {
  if (installed.has(float)) return () => {};
  const dialog = document.getElementById(float.dataset.workTaskFloat ?? "");
  if (!dialog) return () => {};
  installed.add(float);
  const frame = float.closest<HTMLElement>("[data-work-float-frame]");
  let line: HTMLElement | null = null;
  const watch = new ResizeObserver(() => place());
  const stop = () => { watch.disconnect(); changed.disconnect(); window.removeEventListener("resize", place); installed.delete(float); };
  const place = (): void => {
    if (!float.isConnected || !dialog.isConnected) { stop(); return; }
    const found = (frame ?? document).querySelector<HTMLElement>(".work-line[data-work-line], .arrival-bar");
    if (found !== line) { if (line) watch.unobserve(line); line = found; if (line) watch.observe(line); }
    const within = frame?.getBoundingClientRect() ?? new DOMRect(0, 0, document.documentElement.clientWidth, document.documentElement.clientHeight);
    const shut = dialog.hidden, box = (shut ? dialog.parentElement ?? dialog : dialog).getBoundingClientRect(), panel = float.getBoundingClientRect();
    const column = shut ? null : dialog.querySelector<HTMLElement>("[data-assistant-side]");
    const tabs = column?.offsetWidth ? column.querySelector<HTMLElement>("[data-info-tabs]") : null, whole = column?.offsetWidth ? column.getBoundingClientRect() : null;
    const under = whole && tabs?.offsetHeight ? tabs.getBoundingClientRect().bottom + 8 : 0;
    const at = whole ? under ? new DOMRect(whole.left + 12, under, whole.width - 24, Math.max(120, whole.bottom - 12 - under)) : whole : null;
    if (at) {
      float.style.setProperty("--col-left", `${at.left - within.left}px`);
      float.style.setProperty("--col-width", `${at.width}px`);
      float.style.setProperty("--col-top", `${at.top - within.top}px`);
      float.style.setProperty("--col-height", `${at.height}px`);
    }
    float.dataset.place = at ? "column" : shut ? "closed" : within.right - box.right >= (panel.width || 340) + 12 ? "beside" : "over";
    float.style.setProperty("--dialog-top", `${box.top - within.top}px`);
    float.style.setProperty("--dialog-right", `${box.right - within.left}px`);
    float.style.setProperty("--dialog-inset", `${within.right - box.right + 8}px`);
    float.style.setProperty("--dialog-room", `${Math.max(160, box.height - 60)}px`);
    float.style.setProperty("--line-clear", `${line ? Math.max(0, within.bottom - line.getBoundingClientRect().top) : 0}px`);
  };
  const changed = new MutationObserver(place);
  place();
  watch.observe(dialog); watch.observe(float); watch.observe(frame ?? document.documentElement);
  changed.observe(dialog, { attributes: true, attributeFilter: ["hidden", "data-max", "data-side"] });
  window.addEventListener("resize", place, { passive: true });
  return stop;
}

export function installWorkLineLayout(root: ParentNode = document): void {
  fitEvents(root);
  for (const node of root.querySelectorAll<HTMLElement>("[data-work-task-float]")) installTaskFloatLayout(node);
}

// ---- task-float trusted shell bridge & shell container -----------------------------------------------------------------------------

export interface TaskFloatContent {
  suspend?(): void;
  resume?(): void;
  destroy(): void;
}
export interface TaskFloatNavigation { back(): void; close(returnFocus?: boolean): void }
export interface TaskFloatOpening { prepare?(signal: AbortSignal): Promise<void | { discard: true }>; beforeShow?(signal: AbortSignal): Promise<void>; onClose?(returnFocus: boolean): void }
export type TaskFloatMount<T extends TaskFloatContent = TaskFloatContent> = (root: HTMLElement, navigation: TaskFloatNavigation) => T | Promise<T>;
interface TaskFloatHost {
  open(owner: object, mount: TaskFloatMount, opening?: TaskFloatOpening): Promise<TaskFloatContent>;
  forget(owner: object): void;
  close(owner: object): void;
}
type TaskFloatRequest = { operation: "open"; owner: object; mount: TaskFloatMount; opening?: TaskFloatOpening; resolve(value: TaskFloatContent): void; reject(error: unknown): void }
  | { operation: "close" | "forget"; owner: object };

export function installTaskFloatContentHost(host: TaskFloatHost): () => void {
  const receive = (event: Event) => {
    const request = (event as CustomEvent<TaskFloatRequest>).detail;
    event.preventDefault();
    if (request.operation === "open") void host.open(request.owner, request.mount, request.opening).then(request.resolve, request.reject);
    else if (request.operation === "close") host.close(request.owner);
    else host.forget(request.owner);
  };
  document.addEventListener("molis-work:task-float", receive);
  return () => document.removeEventListener("molis-work:task-float", receive);
}
export function openTaskFloatContent<T extends TaskFloatContent>(owner: object, mount: TaskFloatMount<T>, opening?: TaskFloatOpening): Promise<T> {
  return new Promise<TaskFloatContent>((resolve, reject) => {
    const event = new CustomEvent<TaskFloatRequest>("molis-work:task-float", { cancelable: true, detail: { operation: "open", owner, mount, opening, resolve, reject } });
    if (document.dispatchEvent(event)) reject(new Error("Task panel unavailable"));
  }) as Promise<T>;
}
export function forgetTaskFloatContent(owner: object): void { document.dispatchEvent(new CustomEvent<TaskFloatRequest>("molis-work:task-float", { cancelable: true, detail: { operation: "forget", owner } })); }
export function closeTaskFloatContent(owner: object): void { document.dispatchEvent(new CustomEvent<TaskFloatRequest>("molis-work:task-float", { cancelable: true, detail: { operation: "close", owner } })); }

/** One shell container for project task cards and both Assistant/Coding child conversations. No task facts live here. */
export function installTaskFloatShell(options: { dialog: string; shown?(): void; hidden?(content: boolean): void; back?(): void }) {
  type Content = { owner: object; root: HTMLElement; ready: Promise<TaskFloatContent>; value?: TaskFloatContent; disposed: boolean };
  const contents = new Map<object, Content>(); let active: Content | undefined;
  let root: HTMLElement | null = null, cards: HTMLElement | null = null, visible = false, dead = false;
  let opening: { owner: object; controller: AbortController; close?: (returnFocus: boolean) => void } | undefined;
  let stopLayout: (() => void) | undefined;
  const cancel = (notify = true, keepOwner?: object, returnFocus = Boolean(root?.contains(document.activeElement))) => {
    const old = opening; opening = undefined; old?.controller.abort(); if (notify) old?.close?.(returnFocus);
    if (old && old.owner !== keepOwner) { const entry = contents.get(old.owner); if (entry && !entry.value) { entry.disposed = true; entry.root.remove(); contents.delete(old.owner); } }
  };
  const show = () => {
    if (dead) throw new DOMException("View closed", "AbortError");
    if (visible) return;
    if (!root) {
      document.body.insertAdjacentHTML("beforeend", renderTaskFloat(options.dialog, "")); root = document.body.lastElementChild as HTMLElement; root.tabIndex = -1;
      cards = document.createElement("div"); cards.style.cssText = "flex:1 1 auto;height:100%;min-width:0;min-height:0"; root.append(cards);
    }
    visible = true; root.dataset.workTaskFloat = options.dialog; root.hidden = false;
    stopLayout ??= installTaskFloatLayout(root); options.shown?.();
  };
  const hide = (returnFocus?: boolean) => {
    const hadContent = active !== undefined || opening !== undefined;
    cancel(true, undefined, returnFocus); if (!visible) return;
    visible = false; active?.value?.suspend?.(); if (active) active.root.hidden = true; active = undefined;
    if (cards) { const drawn = cards; drawn.hidden = false; keepNote(drawn, () => drawn.replaceChildren()); }
    if (root) { root.hidden = true; delete root.dataset.workTaskFloat; delete root.dataset.content; }
    options.hidden?.(hadContent);
  };
  const back = () => {
    cancel(); if (root) delete root.dataset.content;
    active?.value?.suspend?.(); if (active) active.root.hidden = true; active = undefined;
    if (cards) cards.hidden = false;
    options.back?.();
  };
  const unlisten = installTaskFloatContentHost({
    async open(owner, mount, openingOpts) {
      cancel(false, owner);
      const ticket = { owner, controller: new AbortController(), close: openingOpts?.onClose }; opening = ticket;
      const current = () => { if (dead || opening !== ticket || ticket.controller.signal.aborted) throw new DOMException("Task view closed", "AbortError"); };
      show(); root!.focus({ preventScroll: true });
      let entry: Content | undefined;
      try {
        const prepared = await openingOpts?.prepare?.(ticket.controller.signal); current();
        if (prepared?.discard) { const old = contents.get(owner); if (old) { old.disposed = true; old.value?.destroy(); old.root.remove(); contents.delete(owner); if (active === old) active = undefined; } }
        active?.value?.suspend?.(); if (active) active.root.hidden = true;
        entry = contents.get(owner);
        if (!entry) {
          const holder = document.createElement("div"); holder.style.cssText = "height:100%;width:100%;min-height:0;min-width:0"; holder.hidden = true; root!.append(holder);
          entry = { owner, root: holder, ready: Promise.resolve(undefined as never), disposed: false }; contents.set(owner, entry);
          const saved = entry;
          entry.ready = Promise.resolve().then(() => mount(holder, { back: () => { if (active === saved) back(); }, close: returnFocus => { if (active === saved) hide(returnFocus); } })).then(value => {
            if (saved.disposed) { value.destroy(); throw new DOMException("Task view closed", "AbortError"); }
            saved.value = value; if (active !== saved || !visible) value.suspend?.(); return value;
          });
        }
        active = entry; entry.root.hidden = true;
        const value = await entry.ready; current();
        await openingOpts?.beforeShow?.(ticket.controller.signal); current();
        cards!.hidden = true; entry.root.hidden = false; root!.dataset.content = "conversation";
        value.resume?.(); return value;
      } catch (error) {
        if (opening === ticket) { back(); if (entry && contents.get(owner) === entry && !entry.value) { entry.disposed = true; contents.delete(owner); entry.root.remove(); } }
        throw error;
      }
    },
    close(owner) { if (opening?.owner === owner || active?.owner === owner) hide(); },
    forget(owner) {
      if (opening?.owner === owner || active?.owner === owner) hide();
      const entry = contents.get(owner); if (!entry) return;
      entry.disposed = true; entry.value?.destroy(); entry.root.remove(); contents.delete(owner);
    },
  });
  const onPageHide = (event: PageTransitionEvent) => { if (!event.persisted) dispose(); };
  const dispose = () => {
    if (dead) return; hide(); dead = true; unlisten();
    for (const entry of contents.values()) { entry.disposed = true; entry.value?.destroy(); }
    contents.clear(); stopLayout?.(); root?.remove(); root = cards = null;
    window.removeEventListener("pagehide", onPageHide);
  };
  window.addEventListener("pagehide", onPageHide);
  return { show, hide, back, dispose, get root() { return root; }, get cards() { return cards; }, get shown() { return visible; }, get content() { return active !== undefined; } };
}

// ---- information column lists & parked lists ---------------------------------------------------------------------------------------

export interface FootParts { readonly line: HTMLElement; readonly state: HTMLElement }
export interface ListParts extends FootParts { readonly column: HTMLElement; readonly tabs: HTMLElement; readonly lists: HTMLElement; readonly body: HTMLElement; readonly sources: HTMLElement | null; readonly heading: HTMLElement; readonly dialog: HTMLElement }
export interface ListReads {
  settled(draw: () => void): void;
  wing(id: WorkListId): WorkLineEvent[];
  issues(): string;
  row(event: WorkLineEvent, fresh: boolean): string;
  unplaced(): string;
  current(id: string): boolean;
  waiting(): number;
  dialog(open?: boolean): boolean;
  closeFloat(): boolean;
  parkedChanged(): void;
  carry?: ((from: Element, change: () => unknown) => unknown) | undefined;
}
type InfoTab = "info" | WorkListId;

function readParkedLists(storageKey: string): WorkListId[] {
  try {
    const kept = JSON.parse(localStorage.getItem(storageKey) ?? "[]") as unknown;
    return Array.isArray(kept) ? WORK_LISTS.map(one => one.id).filter(id => kept.includes(id)) : [];
  } catch { return []; }
}

function paintParkedSlots(side: HTMLElement | null, parked: readonly WorkListId[], rowsOf: (id: WorkListId, all: boolean, fresh: (e: WorkLineEvent) => boolean) => string, onChanged: () => void): void {
  if (!side) return;
  for (const node of side.querySelectorAll<HTMLElement>(":scope > [data-parked-list-slot]")) if (!parked.includes(node.dataset.parkedListSlot as WorkListId)) node.remove();
  for (const id of parked) {
    let slot = side.querySelector<HTMLElement>(`:scope > [data-parked-list-slot="${id}"]`);
    if (!slot) {
      slot = document.createElement("div"); slot.className = "side-parked-card"; slot.dataset.parkedListSlot = id;
      side.prepend(slot); slot.innerHTML = renderParkedList({ id, rows: "" });
    }
    drawIfChanged(slot.querySelector<HTMLElement>("[data-parked-rows]")!, rowsOf(id, true, () => false));
  }
  onChanged();
}

function bindListInteractions(
  column: HTMLElement, tabs: HTMLElement, lists: HTMLElement, side: HTMLElement | null, dialog: HTMLElement,
  getOpen: () => InfoTab, rowsShown: () => HTMLElement[], show: (id: InfoTab, give?: boolean) => void,
  showEarlier: () => void, pinOpen: () => void, unpark: (id: WorkListId, open: boolean) => void,
): void {
  column.addEventListener("click", event => {
    const target = event.target instanceof Element ? event.target : null, tab = target?.closest<HTMLElement>("[data-info-tab]"), open = getOpen();
    if (tab) show(tab.dataset.infoTab === open ? "info" : tab.dataset.infoTab as InfoTab, tab.dataset.infoTab === open);
    else if (target?.closest("[data-place-list]")) show(target.closest<HTMLElement>("[data-place-list]")!.dataset.placeList as WorkListId, true);
    else if (target?.closest("[data-work-lists-earlier]")) showEarlier();
    else if (target?.closest("[data-work-lists-pin]") && open !== "info") pinOpen();
  });
  side?.addEventListener("click", event => {
    const target = event.target instanceof Element ? event.target : null, back = target?.closest<HTMLElement>("[data-list-unpark]"), close = target?.closest<HTMLElement>("[data-list-close]");
    const id = (back?.dataset.listUnpark ?? close?.dataset.listClose) as WorkListId | undefined;
    if (id) unpark(id, Boolean(back));
  });
  tabs.addEventListener("keydown", event => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const all = [...tabs.querySelectorAll<HTMLElement>("[data-info-tab]")], at = all.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const to = all[(at + (event.key === "ArrowRight" ? 1 : -1) + all.length) % all.length]!;
      show(to.dataset.infoTab as InfoTab); to.focus();
    } else if (event.key === "ArrowDown" && getOpen() !== "info") { event.preventDefault(); rowsShown()[0]?.focus(); }
  });
  lists.addEventListener("keydown", event => {
    if (event.metaKey || event.ctrlKey || event.altKey || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    const all = rowsShown(), at = all.indexOf(document.activeElement as HTMLElement), to = all[at + (event.key === "ArrowDown" ? 1 : -1)];
    event.preventDefault();
    (to ?? (event.key === "ArrowUp" ? tabs.querySelector<HTMLElement>(`[data-info-tab="${getOpen()}"]`) : null))?.focus();
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || getOpen() === "info" || dialog.hidden) return;
    if (document.querySelector("dialog[open], [data-work-task-float], [data-assistant-works]:not([hidden])")) return;
    event.preventDefault(); event.stopPropagation();
    show("info", column.contains(document.activeElement));
  });
}

export function installLists({ line, state, column, tabs, lists, body, sources, heading, dialog }: ListParts, read: ListReads) {
  let open: InfoTab = "info", earlier = false, lastHtml = "";
  const counted = new Map<WorkListId, number>(), place = column.querySelector<HTMLElement>("[data-info-place]"), foot = lists.querySelector<HTMLElement>("[data-work-lists-foot]")!;
  const baseKey = `molis.work-line.parked-lists:${document.body.dataset.projectId ?? ""}`;
  let parkedKey = baseKey, parked: WorkListId[] = readParkedLists(parkedKey);
  const side = document.querySelector<HTMLElement>("[data-side-parked]");
  const rowsShown = () => open === "info" ? [] : [...body.querySelectorAll<HTMLElement>(`[data-work-list-rows="${open}"] :is([data-work-event],[data-task-open],[data-subtask-open],[data-work-lists-earlier]):not([disabled])`)];
  const focus = () => { for (const node of document.querySelectorAll<HTMLElement>("[data-work-lists] [data-work-event], [data-parked-list] [data-work-event]")) { if (read.current(node.dataset.workEvent ?? "")) node.setAttribute("aria-current", "true"); else node.removeAttribute("aria-current"); } };
  const rowsOf = (id: WorkListId, all: boolean, fresh: (event: WorkLineEvent) => boolean) => {
    const events = read.wing(id), cut = id === "done" && !all ? events.slice(0, EARLIER_AFTER) : events, loose = id === "now" ? read.unplaced() : "";
    return `${events.length ? cut.map(event => read.row(event, fresh(event))).join("") : loose ? "" : `<p class="work-lists-empty">${uiText("workbench.work-line.list-empty")}</p>`}`
      + `${events.length > cut.length ? renderListEarlier(events.length - cut.length) : ""}${loose ? renderListGroup(uiText.text("workbench.work-line.no-event")) + loose : ""}`;
  };
  const paintParked = () => paintParkedSlots(side, parked, rowsOf, () => read.parkedChanged());
  const keepParked = () => { try { localStorage.setItem(parkedKey, JSON.stringify(parked)); } catch { /* viewer convenience only */ } paintParked(); };
  const setParkedItem = (itemId: string | null) => {
    const nextKey = itemId ? `${baseKey}:${itemId}` : baseKey;
    if (nextKey === parkedKey) return;
    parkedKey = nextKey; parked = readParkedLists(parkedKey); paintParked();
  };
  const titled = () => { if (open !== "info") heading.textContent = uiText.text("workbench.work-line.list-total-n", { n: read.wing(open).length }); };
  const draw = (fresh: (event: WorkLineEvent) => boolean = () => false) => {
    const active = document.activeElement instanceof HTMLElement && body.contains(document.activeElement) ? document.activeElement : null;
    const focused = active ? (["workEvent", "taskOpen", "subtaskOpen"] as const).flatMap(key => active.dataset[key] ? [`[data-${key.replace(/[A-Z]/g, letter => "-" + letter.toLowerCase())}="${CSS.escape(active.dataset[key]!)}"]`] : [])[0] : undefined;
    const focusedEarlier = active?.hasAttribute("data-work-lists-earlier") ?? false;
    if (sources) sources.innerHTML = read.issues();
    const nextHtml = WORK_LISTS.map(({ id }) => `<div class="work-list" data-work-list-rows="${id}">${rowsOf(id, earlier, fresh)}</div>`).join("");
    if (nextHtml !== lastHtml) {
      lastHtml = nextHtml; body.innerHTML = nextHtml;
      for (const rows of body.querySelectorAll<HTMLElement>("[data-work-list-rows]")) rows.hidden = rows.dataset.workListRows !== open;
      if (focused) body.querySelector<HTMLElement>(`[data-work-list-rows="${open}"] ${focused}`)?.focus({ preventScroll: true });
      else if (focusedEarlier && open !== "info") body.querySelector<HTMLElement>(`[data-work-list-rows="${open}"] [data-work-lists-earlier]`)?.focus({ preventScroll: true });
    }
    const handed = read.wing("now").some(fresh);
    for (const key of tabs.querySelectorAll<HTMLElement>("[data-info-tab]:not([data-info-tab=info])")) {
      const id = key.dataset.infoTab as WorkListId, n = read.wing(id).length, name = workListName(id);
      key.querySelector("[data-n]")!.textContent = String(n);
      key.toggleAttribute("data-zero", n === 0);
      key.setAttribute("aria-label", uiText.text("workbench.work-line.list-count", { name, n }));
    }
    if (read.wing("now").length > (counted.get("now") ?? Infinity)) {
      const key = [tabs.querySelector<HTMLElement>('[data-info-tab="now"]'), state].find(node => node?.offsetParent);
      const light = () => { key?.setAttribute("data-arrived", ""); setTimeout(() => key?.removeAttribute("data-arrived"), 700); };
      const send = handed ? line.querySelector<HTMLElement>("[data-composer-send]") : null;
      if (send?.offsetParent && read.carry) read.carry(send, light); else light();
    }
    for (const { id } of WORK_LISTS) counted.set(id, read.wing(id).length);
    if (place) drawIfChanged(place, renderPlaceCard({ waiting: read.waiting(), counts: { done: read.wing("done").length, now: read.wing("now").length, next: read.wing("next").length }, tasks: read.unplaced() }));
    titled(); paintParked(); focus();
  };
  const show = (id: InfoTab, give = false) => {
    if (id !== open) read.closeFloat();
    open = id; if (id !== "done") earlier = false;
    if (column.dataset.info !== open) column.dataset.info = open;
    lists.hidden = open === "info";
    if (open !== "info") { lists.setAttribute("aria-labelledby", `info-tab-${open}`); foot.textContent = uiText.text(LIST_HINT[open]); }
    titled();
    for (const rows of body.querySelectorAll<HTMLElement>("[data-work-list-rows]")) rows.hidden = rows.dataset.workListRows !== open;
    for (const tab of tabs.querySelectorAll<HTMLElement>("[data-info-tab]")) {
      const on = tab.dataset.infoTab === open; tab.setAttribute("aria-selected", String(on)); tab.tabIndex = on ? 0 : -1;
    }
    if (give) (open === "info" ? tabs.querySelector<HTMLElement>('[data-info-tab="info"]') : rowsShown()[0] ?? tabs.querySelector<HTMLElement>(`[data-info-tab="${open}"]`))?.focus();
  };
  let pendingFresh: ((event: WorkLineEvent) => boolean) | undefined;
  const settledDraw = () => { const fresh = pendingFresh; pendingFresh = undefined; draw(fresh); };
  const scheduleDraw = (fresh?: (event: WorkLineEvent) => boolean) => {
    const prior = pendingFresh;
    pendingFresh = fresh ? (prior ? event => prior(event) || fresh(event) : fresh) : undefined;
    read.settled(settledDraw);
  };
  bindListInteractions(column, tabs, lists, side, dialog, () => open, rowsShown, show,
    () => { earlier = true; scheduleDraw(); rowsShown()[EARLIER_AFTER]?.focus(); },
    () => { if (open !== "info" && !parked.includes(open)) parked = [...parked, open]; keepParked(); show("info"); document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "conversation", focus: false }, cancelable: true })); },
    (id, reopen) => { parked = parked.filter(one => one !== id); keepParked(); if (reopen) { read.dialog(true); show(id, true); } });
  new MutationObserver(() => {
    line.toggleAttribute("data-dialog-open", !dialog.hidden);
    if (dialog.hidden) { read.closeFloat(); show("info"); } else show(open);
  }).observe(dialog, { attributes: true, attributeFilter: ["hidden"] });
  line.toggleAttribute("data-dialog-open", !dialog.hidden);
  return { draw: scheduleDraw, show, shown: () => open, setParkedItem, rows: (id: WorkListId) => read.wing(id).length || id === "now" && read.unplaced() ? rowsOf(id, false, () => false) : "" };
}

// ---- card stack & overview popover -------------------------------------------------------------------------------------------------

/** What has the focus in what the circle opens, by what it is, so that it is found again after the list was drawn anew. */
function popFocusTarget(active: Element | null, pop: HTMLElement): string | null {
  if (!(active instanceof HTMLElement) || !pop.contains(active)) return null;
  const card = active.closest<HTMLElement>("[data-work-stack-card]")?.dataset.workStackCard;
  const inCard = card === undefined ? "" : `[data-work-stack-card="${CSS.escape(card)}"] `;
  // A card can ask several things: the same answer to another one is not where the person was.
  const asks = active.closest<HTMLElement>("[data-task-decision]")?.dataset;
  if (active.dataset.decisionAnswer) return `${inCard}[data-task-decision="${CSS.escape(asks?.taskDecision ?? "")}"][data-task="${CSS.escape(asks?.task ?? "")}"] [data-decision-answer="${CSS.escape(active.dataset.decisionAnswer)}"]`;
  // One of several alike in the list: found by what it is for, or the focus would land on another's.
  const task = active.dataset.taskControl ? `[data-task="${CSS.escape(active.dataset.task ?? "")}"]` : "";
  for (const name of ["data-work-event", "data-task-open", "data-subtask-open", "data-work-later-back", "data-task-control"]) if (active.hasAttribute(name)) return `${inCard}[${name}="${CSS.escape(active.getAttribute(name)!)}"]${task}`;
  if (active.hasAttribute("data-decision-go")) return `${inCard}[data-task-decision="${CSS.escape(asks?.taskDecision ?? "")}"][data-task="${CSS.escape(asks?.task ?? "")}"] [data-decision-go]`;
  for (const name of ["data-work-stack-later", "data-work-stack-open", "data-work-overview-open"]) if (active.hasAttribute(name)) return `${inCard}[${name}]`;
  return card === undefined ? null : `${inCard}.work-stack-head`;
}

export interface StackItem {
  readonly id: string;
  /** Its name, to say what was answered once it is gone from the list. */
  readonly title: string;
  draw(open: boolean): string;
  /** Only a row: pressing it goes somewhere, and there is nothing of it to open here. */
  readonly note?: true;
  /** The object whose own card, as its owner declares it, stands in it once open. */
  readonly subject?: ActionSubject;
  /** What it stands for in the work records, at the version its answer would be to. */
  readonly about?: CircleSubject;
  /** Shows when it should come back, in its place in the open card (`within`); the list is left as it is until that is closed. `put`: a time was chosen. */
  later?(from: HTMLElement, within: HTMLElement, closed: () => void, put: () => void): Promise<{ close(): void } | undefined>;
}
export interface StackGroup { readonly id: WorkListId; readonly n: number; readonly items: readonly StackItem[]; readonly rows: string }
/** A declared card in its slot, read again on `update` and let go on `destroy`. */
export interface StackObject { update(): unknown; destroy(): void }

const POP_ROWS = "[data-board-open], .work-stack-head, [data-work-overview-open], [data-work-event], [data-task-open], [data-work-later-back]";

/**
 * What the circle opens (specs/intelligent-surfaces §8.2, decision 125): one flat list. What waits for the person comes first, then what is
 * under way, what comes next, what was put off and what is done. One of them stands open; once it is answered it says so in its place
 * and the next that waits opens. While the list is closed nothing of it is drawn but the circle.
 */
export function installStack({ state, stack, pop, overview }: Pick<FootParts, "state"> & { readonly stack: HTMLElement; readonly pop: HTMLElement; readonly overview: HTMLElement }, read: {
  settled(draw: () => void): void; waiting(): readonly StackItem[]; counted(): void; checking(): string; running(): number; groups(): readonly StackGroup[]; issues(): string; later?(): string;
  /** What the Assistant suggests, two matters that bear on each other among it: it waits for nobody, so it counts nowhere and the circle does not change for it. */
  suggestions?(): readonly StackItem[]; opened?(): void; closed?(): void;
  object?(slot: HTMLElement, subject: ActionSubject): StackObject | undefined;
  records?(): CircleRecorder | undefined;
}) {
  const log = circleLog(pop, () => read.records?.());
  /** The one that stands open. `folded`: the person closed it, so none opens by itself until they press one. */
  let front = "", folded = false, done = false, choosing: Promise<{ close(): void } | undefined> | undefined;
  let object: { readonly id: string; readonly slot: HTMLElement; readonly shown: StackObject } | undefined;
  /** What its owner took the person's answer to since the list was opened. A press that was refused is not one. */
  const answered = new Map<string, { title: string; role: "approve" | "reject" | "revise" }>();
  const letGo = () => { object?.shown.destroy(); object = undefined; };
  const close = (give = false) => {
    if (pop.hidden) return;
    pop.hidden = true; done = folded = false; answered.clear(); void choosing?.then(menu => menu?.close()); choosing = undefined;
    log.closed(); letGo(); keepNote(pop, () => { drawIfChanged(stack, ""); drawIfChanged(overview, ""); });
    state.setAttribute("aria-expanded", "false"); read.closed?.();
    if (give) state.focus();
  };
  /** The owner's card keeps its place in the open one however often the list around it is drawn. */
  const seat = (item: StackItem | undefined, inside: HTMLElement | undefined) => {
    const hole = pop.querySelector<HTMLElement>("[data-work-stack-object]");
    if (object && (object.id !== item?.id || !hole)) letGo();
    if (!hole || !item?.subject || hole === object?.slot) return;
    if (object) {
      hole.replaceWith(object.slot); inside?.focus({ preventScroll: true });
      return;
    }
    const shown = read.object?.(hole, item.subject);
    if (!shown) return;
    object = { id: item.id, slot: hole, shown }; void shown.update();
  };
  const paint = (prefer?: string) => {
    read.counted();
    const waiting = read.waiting(), checking = read.checking(), suggested = read.suggestions?.() ?? [], now = workState(waiting.length, read.running(), checking, suggested.filter(one => !one.note).length);
    if (state.dataset.state !== now.state) { state.dataset.state = now.state; state.innerHTML = icon(now.glyph); }
    if (state.title !== now.label) state.title = state.ariaLabel = now.label;
    // What just came is the one that opens with the list; it does not take the place of what the person reads.
    if (pop.hidden) { if (prefer) front = prefer; return; }
    if (choosing) return;
    const groups = read.groups(), all = [...waiting, ...suggested, ...groups.flatMap(group => group.items)].filter(one => !one.note);
    if (!all.some(one => one.id === front)) front = folded ? "" : waiting.find(one => !one.note)?.id ?? "";
    const again = popFocusTarget(document.activeElement, pop), lost = document.activeElement;
    // Asked before the drawing takes the owner's card out of the page, and the focus with it.
    const inside = lost instanceof HTMLElement && object?.slot.contains(lost) ? lost : undefined;
    // Which one the person was at: what was done with it stands in its place under the same id, and so does it once that is undone.
    const was = inside ? object!.id : lost?.closest<HTMLElement>("[data-work-stack-note]")?.dataset.workStackNote;
    const settled = [...answered].filter(([id]) => !waiting.some(one => one.id === id)).map(([, one]) => renderStackAnswered(one)).join("");
    const html = (checking && renderLineChecking(checking)) + (waiting.length || settled ? renderStackHeading() + settled + waiting.map(one => one.draw(one.id === front)).join("") : "");
    stack.hidden = !html;
    // The words being written into an answer stay where they are.
    keepNote(pop, () => {
      drawIfChanged(stack, html);
      drawIfChanged(overview, renderWorkOverview(groups.map(({ id, n, items, rows }) => ({ id, n, rows: items.map(one => one.draw(one.id === front)).join("") + rows })),
        { issues: read.issues(), alone: !waiting.length && !settled, done, later: read.later?.(), suggestions: suggested.map(one => one.draw(one.id === front)).join("") }));
    });
    seat(all.find(one => one.id === front), inside); log.drawn(all);
    if (again && !pop.contains(document.activeElement) || lost && !lost.isConnected) {
      // An answer on its way is not a place for the focus: its card is, or no key would reach the list.
      const back = again ? pop.querySelector<HTMLElement>(again) : null, there = was === undefined ? null : pop.querySelector<HTMLElement>(`[data-work-stack-note="${CSS.escape(was)}"] button`) ?? cardOf(was)?.querySelector<HTMLElement>(".work-stack-head");
      (there || back && !back.hasAttribute("disabled") && back || back?.closest(".work-stack-card")?.querySelector<HTMLElement>(".work-stack-head") || pop.querySelector<HTMLElement>(".work-stack-card[data-open] .work-stack-head") || firstRow() || state).focus({ preventScroll: true });
    }
  };
  const rows = () => [...pop.querySelectorAll<HTMLElement>(POP_ROWS)].filter(row => row.getClientRects().length > 0 && !row.hasAttribute("disabled"));
  const firstRow = () => rows()[0];
  let pendingPrefer: string | undefined;
  const settledPaint = () => { const prefer = pendingPrefer; pendingPrefer = undefined; paint(prefer); };
  const schedulePaint = (prefer?: string) => { pendingPrefer = prefer; read.settled(settledPaint); };
  /** `at`: the one that opens with it, for whoever led here with one in mind. */
  const open = (at?: string) => {
    if (at !== undefined) { front = at; folded = false; }
    pop.hidden = false; state.setAttribute("aria-expanded", "true"); read.opened?.();
    schedulePaint(); (pop.querySelector<HTMLElement>(".work-stack-card[data-open] .work-stack-head") ?? firstRow() ?? pop).focus({ preventScroll: true });
  };
  const cardOf = (id: string) => pop.querySelector<HTMLElement>(`[data-work-stack-card="${CSS.escape(id)}"]`);
  const see = (id: string) => {
    folded = front === id; front = folded ? "" : id;
    schedulePaint();
    const card = cardOf(id), body = card?.querySelector<HTMLElement>(".work-stack-body");
    card?.querySelector<HTMLElement>(".work-stack-head")?.focus({ preventScroll: true });
    if (body && !isCraftStill()) body.animate([{ height: "0px", opacity: 0 }, { height: `${body.offsetHeight}px`, opacity: 1 }], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" });
  };
  const chooseLater = () => {
    const card = cardOf(front), from = card?.querySelector<HTMLElement>("[data-work-stack-later]"), within = card?.querySelector<HTMLElement>("[data-work-stack-when]"), item = read.waiting().find(one => one.id === front);
    if (!from || !within || !item?.later || choosing) return;
    const mine = choosing = item.later(from, within, () => { choosing = undefined; schedulePaint(); }, () => log.took(item.id, "later"));
    void mine.then(menu => { if (!menu) choosing = undefined; else if (pop.hidden) menu.close(); });
  };
  state.addEventListener("click", () => { if (pop.hidden) open(); else close(); });
  pop.addEventListener("click", event => {
    const target = event.target as Element, id = target.closest<HTMLElement>("[data-work-stack-card]")?.dataset.workStackCard;
    if (id !== undefined && target.closest("[data-work-stack-see]")) see(id);
    else if (target.closest("[data-work-stack-later]")) chooseLater();
    else if (target.closest("[data-work-overview-open]")) { done = !done; schedulePaint(); }
    if (id === undefined) return;
    const asked = target.closest<HTMLElement>("[data-task-decision]");
    const answers = answersDecision(target, asked);
    const how = answers ? "answer" : target.closest("[data-work-stack-open], [data-task-open], [data-subtask-open], [data-decision-go]") ? "open" : target.closest("[data-work-stack-object] button, [data-task-control]") ? "act" : undefined;
    if (how) log.took(id, how, asked?.dataset.reviewVersion);
  });
  const ime = createImeGuard();
  ime.bind(document);
  pop.addEventListener("keydown", event => {
    // The list is in front of the conversation it stands over: Escape in it is its own, before anything behind it hears of it.
    if (event.key === "Escape" && !event.defaultPrevented) {
      if (ime.isActive(event)) { event.stopPropagation(); return; }
      event.preventDefault(); event.stopPropagation(); close(true); return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || ime.isActive(event) || event.defaultPrevented || (event.target as Element).closest("input, textarea, [contenteditable]")) return;
    // The keys are for the thing that has the focus, and for the open one only where the list itself has it: no other row shows an answer to take.
    // Each press is one answer: a key held down does not go on to what opens next (C-08).
    const here = (event.target as Element).closest<HTMLElement>("[data-work-stack-card]") ?? (event.target === pop ? cardOf(front) : null);
    if (event.key.toLowerCase() === "l") { event.preventDefault(); if (!event.repeat && here?.hasAttribute("data-open")) chooseLater(); return; }
    if (/^[1-9]$/u.test(event.key)) {
      const answer = event.repeat ? null : here?.querySelector<HTMLButtonElement>(`[data-decision-key="${event.key}"]`);
      if (answer && !answer.disabled) { event.preventDefault(); answer.click(); }
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const all = rows(), from = document.activeElement, card = from?.closest(".work-stack-card")?.querySelector(".work-stack-head");
    const at = Math.max(all.indexOf(from as HTMLElement), all.indexOf(card as HTMLElement));
    event.preventDefault(); all[(at + (event.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
  });
  document.addEventListener("click", event => { const path = event.composedPath(); if (!pop.hidden && !path.includes(pop) && !path.includes(state)) close(); });
  document.addEventListener("keydown", event => { if (event.key === "Escape" && !event.defaultPrevented && !ime.isActive(event) && !pop.hidden && !document.querySelector("dialog[open]")) { event.preventDefault(); close(true); } });
  document.addEventListener("molis-work:place-changed", () => close());
  window.addEventListener("molis:surface-interaction", () => close());
  window.addEventListener("blur", () => close());
  return { paint: schedulePaint, close, open,
    /** An answer given here or on the thing's own card was taken: it says so in its place once it waits no more, and the next opens. */
    answered(id: string, title: string, role: "approve" | "reject" | "revise") { folded = false; if (!pop.hidden) answered.set(id, { title, role }); },
    /** Something changed: the owner's card in the open one is read again. */ refresh: () => { void object?.shown.update(); } };
}
