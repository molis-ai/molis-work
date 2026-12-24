import type { WorkLineEvent } from "@molis-ai/molis-work-contracts/services/mainline";
import { icon, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  EARLIER_AFTER, WORK_LISTS, renderListEarlier, renderListGroup, renderParkedList,
  renderPlaceCard, renderTaskFloat, renderWorkOverview, workListName, workState, type WorkListId,
} from "../work-line-parts.js";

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
    if (cards) { cards.hidden = false; cards.replaceChildren(); }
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

function stackFocusTarget(active: Element | null, stack: HTMLElement): string | null {
  if (!(active instanceof HTMLElement) || !stack.contains(active)) return null;
  if (active.hasAttribute("data-work-stack-next")) return "[data-work-stack-next]";
  if (active.dataset.decisionAnswer) return `[data-decision-answer="${CSS.escape(active.dataset.decisionAnswer)}"]`;
  if (active.hasAttribute("data-work-stack-later")) return "[data-work-stack-later]";
  if (active.hasAttribute("data-work-stack-open")) return "[data-work-stack-open]";
  return "button";
}

export interface StackItem {
  readonly id: string;
  draw(more: number): string;
  /** Opens when it should come back, from its button; it stays in front until that is closed. */
  later?(from: HTMLElement, within: HTMLElement, closed: () => void): Promise<{ close(): void } | undefined>;
}

export function installStack({ state, stack, pop, overview }: Pick<FootParts, "state"> & { readonly stack: HTMLElement; readonly pop: HTMLElement; readonly overview: HTMLElement }, read: { settled(draw: () => void): void; waiting(): StackItem[]; counted(): void; checking(): string; running(): number; groups(): Parameters<typeof renderWorkOverview>[0]; issues(): string; later?(): string }) {
  let front = "", all = false, choosing: Promise<{ close(): void } | undefined> | undefined;
  const close = (give = false) => {
    if (pop.hidden) return;
    pop.hidden = true; all = false; void choosing?.then(menu => menu?.close());
    state.setAttribute("aria-expanded", "false");
    if (give) state.focus();
  };
  const paint = (prefer?: string) => {
    read.counted();
    const waiting = read.waiting(), checking = read.checking(), now = workState(waiting.length, read.running(), checking);
    if (state.dataset.state !== now.state) { state.dataset.state = now.state; state.innerHTML = icon(now.glyph); }
    if (state.title !== now.label) state.title = state.ariaLabel = now.label;
    stack.hidden = !waiting.length;
    const inOverview = overview.contains(document.activeElement);
    drawIfChanged(overview, pop.hidden ? "" : renderWorkOverview(read.groups(), { checking, issues: read.issues(), folded: waiting.length > 0 && !all, later: read.later?.() }));
    if (inOverview && !pop.hidden && !overview.contains(document.activeElement)) (overview.querySelector<HTMLElement>("button") ?? state).focus({ preventScroll: true });
    if (!waiting.length) {
      const hadFocus = stack.contains(document.activeElement);
      front = ""; drawIfChanged(stack, "");
      if (hadFocus) (overview.querySelector<HTMLElement>("button") ?? state).focus({ preventScroll: true });
      return;
    }
    const held = stack.contains(document.activeElement) || stack.matches(":hover");
    const item = (!held && prefer ? waiting.find(one => one.id === prefer) : undefined) ?? waiting.find(one => one.id === front) ?? waiting[0]!;
    // The menu of the card in front stands on its button.
    if (choosing) return;
    front = item.id;
    const focusSelector = stackFocusTarget(document.activeElement, stack);
    drawIfChanged(stack, item.draw(waiting.length - 1));
    if (focusSelector && !stack.contains(document.activeElement)) (stack.querySelector<HTMLElement>(focusSelector) ?? stack.querySelector<HTMLElement>("button"))?.focus({ preventScroll: true });
  };
  let pendingPrefer: string | undefined;
  const settledPaint = () => { const prefer = pendingPrefer; pendingPrefer = undefined; paint(prefer); };
  const schedulePaint = (prefer?: string) => { pendingPrefer = prefer; read.settled(settledPaint); };
  const open = () => {
    pop.hidden = false; state.setAttribute("aria-expanded", "true");
    schedulePaint(); (pop.querySelector<HTMLElement>("button") ?? pop).focus({ preventScroll: true });
  };
  const chooseLater = () => {
    const from = stack.querySelector<HTMLElement>("[data-work-stack-later]"), item = read.waiting().find(one => one.id === front);
    if (!from || !item?.later || choosing) return;
    const mine = choosing = item.later(from, pop, () => { choosing = undefined; schedulePaint(); });
    void mine.then(menu => { if (!menu) choosing = undefined; else if (pop.hidden) menu.close(); });
  };
  state.addEventListener("click", () => { if (pop.hidden) open(); else close(); });
  pop.addEventListener("click", event => {
    const target = event.target as Element;
    if (target.closest("[data-work-stack-next]")) {
      const waiting = read.waiting(), at = waiting.findIndex(one => one.id === front);
      front = waiting[(at + 1) % waiting.length]?.id ?? ""; schedulePaint(); stack.querySelector<HTMLElement>("[data-work-stack-next]")?.focus();
    } else if (target.closest("[data-work-stack-later]")) chooseLater();
    else if (target.closest("[data-work-overview-open]")) {
      all = true; schedulePaint(); overview.querySelector<HTMLElement>("button")?.focus();
    }
  });
  pop.addEventListener("keydown", event => {
    if (event.key.toLowerCase() !== "l" || event.metaKey || event.ctrlKey || event.altKey || event.isComposing || (event.target as Element).closest("input, textarea, [contenteditable]")) return;
    event.preventDefault(); chooseLater();
  });
  overview.addEventListener("keydown", event => {
    if (event.metaKey || event.ctrlKey || event.altKey || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    const rows = [...overview.querySelectorAll<HTMLElement>("button:not([disabled])")], to = rows[rows.indexOf(document.activeElement as HTMLElement) + (event.key === "ArrowDown" ? 1 : -1)];
    event.preventDefault(); to?.focus();
  });
  document.addEventListener("click", event => { const path = event.composedPath(); if (!pop.hidden && !path.includes(pop) && !path.includes(state)) close(); });
  document.addEventListener("keydown", event => { if (event.key === "Escape" && !event.defaultPrevented && !pop.hidden && !document.querySelector("dialog[open]")) { event.preventDefault(); close(true); } });
  document.addEventListener("molis-work:place-changed", () => close());
  window.addEventListener("molis:surface-interaction", () => close());
  window.addEventListener("blur", () => close());
  return { paint: schedulePaint, close, open };
}
