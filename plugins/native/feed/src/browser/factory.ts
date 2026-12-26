import type {} from "@molis-ai/molis-work-plugin-sdk";
import { pressOver } from "@molis-ai/molis-work-plugin-sdk/browser";
import { markRecordText } from "@molis-ai/molis-work-plugin-sdk/open-record";
import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { FEED_PAGE_SIZE } from "../constants.js";
import { feedFocusReplacement, feedStage, feedSurface, FILTER_FIELDS, refreshSurface } from "./stage.js";
import { feedSources } from "./sources.js";
import { feedRules } from "./rule-authoring.js";

const uiText = globalThis.t;
type FeedField = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

export type FeedHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>, "root" | "scope" | "pluginRoute" | "route" | "mount" | "placeKey" | "search" | "view" | "openView" | "openItem" | "surfaceFor" | "openPlugin" | "showToast" | "invalidate" | "onRefresh" | "onOpenRecord" | "recordSelected" | "connectionSlot" | "connectionNeed" | "invokeAction" | "actionAvailability" | "confirm" | "nativeFiles">;
export interface FeedPage {
  host: FeedHost;
  q<T extends HTMLElement = HTMLElement>(selector: string, within?: ParentNode): T | null;
  all<T extends HTMLElement = HTMLElement>(selector: string, within?: ParentNode): T[];
  listen<K extends keyof HTMLElementEventMap>(type: K, handler: (event: HTMLElementEventMap[K]) => void): void;
  guard(): () => void;
  /** Whether the view a guard was taken from is still the one on show. */
  holds(check: () => void): boolean;
  change(): void;
  signal(): AbortSignal;
  pending(cleanup: () => void): () => void;
  /**
   * A GET reads for the view that asks: browsing away cancels it, and a late answer is refused. A write is the person's and not the view's:
   * browsing never cancels it, it answers wherever they are by then, and the caller asks `holds` before drawing on what it left.
   */
  api<T = Record<string, unknown>>(path: string, method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown): Promise<T>;
  /** One request that goes with the mount and not with the view: a write, or a read that is a step of one. */
  send<T = Record<string, unknown>>(path: string, method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown): Promise<T>;
  /** The read after a write. A newer view takes it over without stopping the caller, so the write is still told. */
  reread(check: () => void, read: Promise<void>): Promise<void>;
  /** Between what was read and drawing it: what is drawn again under a press takes the click with it. */
  unpressed(): Promise<void>;
  /**
   * How a write that did not get through is told: `inPlace` while the person is still where they pressed it. After they moved on it is a
   * toast, led by `lead`, and what is on screen now is read again (the Host does not echo a page's own command back to it).
   */
  failed(check: () => void, error: unknown, inPlace: () => void, lead?: string): void;
  selection: string;
  panel: string;
  /** What the person has chosen for this surface's list: every read of the page carries it. */
  input(): Record<string, string>;
  refresh(notice?: RefreshEvent | "more"): Promise<void>;
  refreshSubject(kind: "feed_item" | "source", id: string): Promise<void>;
  flushMessages(): void;
  select(id: string, intent?: string, panel?: string): void;
  error(error: unknown, element?: HTMLElement | null): void;
}

/** Redraws `root` around `kept`, which never leaves the page: at each level, what stands beside it becomes what stands beside `fresh`. */
function replaceAround(root: HTMLElement, kept: Element, fresh: Element): void {
  for (let at = kept, to = fresh; at !== root; at = at.parentElement!, to = to.parentElement!) {
    const siblings = [...to.parentNode!.childNodes], place = siblings.indexOf(to);
    for (const node of [...at.parentNode!.childNodes]) if (node !== at) node.remove();
    at.before(...siblings.slice(0, place));
    at.after(...siblings.slice(place + 1));
  }
}

/** Each declared surface has its own root, requests and selection; only the Host owns pane/tab state. */
export default function feedClient(host: FeedHost): void {
  let epoch = 0, reads = new AbortController();
  let drawingSignal: AbortSignal | undefined;
  const pending = new Set<() => void>();
  const { root, scope } = host;
  const first = feedSurface(host, host.view.initial);
  for (const attr of first.attributes) if (attr.name !== "hidden") root.setAttribute(attr.name, attr.value);
  root.replaceChildren(...first.childNodes);
  const refreshErrors = new WeakSet<object>();
  const page: FeedPage = {
    host, selection: "all", panel: "messages",
    unpressed: pressOver(target => root.contains(target), scope.signal),
    q: <T extends HTMLElement = HTMLElement>(selector: string, within: ParentNode = root) => within.querySelector<T>(selector),
    all: <T extends HTMLElement = HTMLElement>(selector: string, within: ParentNode = root) => [...within.querySelectorAll<T>(selector)],
    listen: (type, handler) => { root.addEventListener(type, handler, { capture: type === "scroll" || type === "toggle" }); scope.own(() => root.removeEventListener(type, handler, { capture: type === "scroll" || type === "toggle" })); },
    guard: () => {
      const original = epoch, signal = drawingSignal;
      return () => { scope.assertCurrent(); signal?.throwIfAborted(); if (!scope.visible || !root.isConnected || original !== epoch) throw new DOMException("View changed", "AbortError"); };
    },
    holds: check => { try { check(); return true; } catch { return false; } },
    change: () => { epoch++; drawingSignal = undefined; reads.abort(); for (const cleanup of [...pending]) cleanup(); reads = new AbortController(); },
    signal: () => drawingSignal ? AbortSignal.any([reads.signal, drawingSignal]) : reads.signal,
    pending: cleanup => { let alive = true; const finish = () => { if (!alive) return; alive = false; pending.delete(finish); cleanup(); }; pending.add(finish); return finish; },
    api: async <T>(path: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE" = "GET", body?: unknown): Promise<T> => {
      if (method !== "GET") return page.send<T>(path, method, body);
      const check = page.guard();
      const result = await molisWorkRequest<T>(host.pluginRoute(path), { scope, signal: page.signal() }); check();
      return result;
    },
    send: <T>(path: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE" = "GET", body?: unknown): Promise<T> =>
      molisWorkRequest<T>(host.pluginRoute(path), { method, body, scope }),
    reread: (check, read) => read.catch(error => { if (page.holds(check)) throw error; page.error(error); }),
    failed: (check, error, inPlace, lead) => {
      if (page.holds(check)) { inPlace(); return; }
      if (!scope.alive || error instanceof DOMException && error.name === "AbortError") return;
      host.showToast((lead ? lead + " " : "") + molisWorkRequest.text(error), true);
      void page.refresh().catch(page.error);
    },
    refreshSubject: (kind, id) => page.refresh({ trigger: "invalidated", target: { subjects: [{ kind, id }] }, signal: page.signal() }),
    flushMessages: () => {},
    input: () => ({}), refresh: async () => {}, select: () => {},
    error: (error, element) => {
      if (!scope.alive || !scope.visible || error instanceof DOMException && error.name === "AbortError") return;
      if (element?.isConnected) molisWorkRequest.show(element, error);
      else {
        const message = error && typeof error === "object" && refreshErrors.has(error)
          ? uiText.text("feed.factory.list-refresh-failed-input-kept") + " " + molisWorkRequest.text(error)
          : molisWorkRequest.text(error);
        host.showToast(message, true);
      }
    },
  };
  const stage = feedStage(page), sources = feedSources(page), rules = feedRules(page);
  const viewport = root.ownerDocument.defaultView;
  viewport?.addEventListener("resize", stage.fitFilter);
  scope.own(() => viewport?.removeEventListener("resize", stage.fitFilter));
  page.input = () => host.mount?.surface === "workbench" ? stage.queryInput() : {};
  type RefreshSubject = NonNullable<NonNullable<RefreshEvent["target"]>["subjects"]>[number];
  type QueuedRefresh = {
    more: boolean;
    anyEvent: boolean;
    allEvents: boolean;
    allSubjects: boolean;
    subjects: RefreshSubject[];
    waiters: Array<{ signal: AbortSignal; resolve: () => void; reject: (error: unknown) => void }>;
  };
  let refreshInFlight = false, queuedRefresh: QueuedRefresh | null = null, drawn = root.innerHTML, messagesStale = false;
  const runRefresh = async (batch: QueuedRefresh, signal: AbortSignal, check: () => void) => {
    check();
    const subjects = batch.allSubjects ? undefined : batch.subjects;
    // More messages read the page one page deeper; the depth is kept once they are drawn.
    const more = batch.more;
    if (more && !page.q("[data-feed-page]")?.dataset.feedPage) return;
    messagesStale = false;
    const input = page.input();
    if (more) input.page_size = String(Number(input.page_size) + FEED_PAGE_SIZE);
    const next = await refreshSurface(host, input, signal).catch(error => {
      check();
      if (error && typeof error === "object") refreshErrors.add(error);
      throw error;
    });
    await page.unpressed();
    check();
    const html = next.innerHTML;
    const refreshDetail = !more && stage.detailAffected(subjects);
    const refreshRules = batch.anyEvent && (!subjects?.length || subjects.some(row => row.kind === "feed_rule"));
    drawingSignal = signal;
    try {
      if (html === drawn && batch.allEvents) {
        const detail = refreshDetail && stage.refreshSelectedDetail(signal);
        if (refreshRules) rules.hydrate(true);
        drawingSignal = undefined;
        await detail;
        return;
      }
      const controls = page.all<FeedField>("[data-feed-search]," + FILTER_FIELDS).map(field => ({ attr: [...field.attributes].find(attr => attr.name.startsWith("data-feed-"))!.name, field, value: field.value }));
      const filterPanel = page.q("[data-feed-filter-panel]");
      const filterTop = filterPanel && !filterPanel.hidden ? filterPanel.scrollTop : undefined;
      const focus = root.ownerDocument.hasFocus() ? root.ownerDocument.activeElement : null;
      let nextFocus: HTMLElement | null = focus instanceof HTMLElement && root.contains(focus) ? focus : null;
      const replacementFocus = nextFocus && feedFocusReplacement(nextFocus, next);
      // Preserve unsaved settings and the rule composer while authoritative rows/configuration are redrawn.
      for (const previous of page.all("[data-feed-task-config],[data-real-source-id]")) {
        const key = previous.hasAttribute("data-feed-task-config") ? "data-feed-task-config" : "data-real-source-id";
        const replacement = next.querySelector<HTMLElement>("[" + key + '="' + CSS.escape(previous.getAttribute(key)!) + '"]');
        if (!replacement) continue;
        if (subjects?.length && !subjects.some(row => row.kind === "source" && row.id === previous.getAttribute(key))) {
          replacement.replaceWith(previous);
          continue;
        }
        const composer = previous.querySelector("[data-feed-rule-composer]");
        const newComposer = replacement.querySelector("[data-feed-rule-composer]");
        if (composer && newComposer) newComposer.replaceWith(composer);
        // An account slot whose connection card or picker card is still open keeps its place, card and all, until the card ends.
        for (const region of previous.querySelectorAll<HTMLElement>("[data-plugin-record-slot]")) {
          if (!region.querySelector("[data-feed-connection-need]") && region.dataset.feedConnectionActive !== "true") continue;
          replacement.querySelector('[data-plugin-record-slot="' + CSS.escape(region.dataset.pluginRecordSlot!) + '"]')?.replaceWith(region);
        }
        for (const previousRow of previous.querySelectorAll<HTMLElement>("[data-feed-out-rule-row]")) {
          const previousForm = previousRow.querySelector<HTMLElement>("[data-feed-out-rule-rechoose-form]");
          if (!previousForm || previousForm.hidden) continue;
          const nextRow = replacement.querySelector<HTMLElement>('[data-feed-out-rule-row="' + CSS.escape(previousRow.dataset.feedOutRuleRow!) + '"]');
          const nextForm = nextRow?.querySelector<HTMLElement>("[data-feed-out-rule-rechoose-form]");
          const nextOpen = nextRow?.querySelector<HTMLElement>("[data-feed-out-rule-rechoose]");
          if (nextRow && nextForm) { nextForm.replaceWith(previousForm); if (nextOpen) nextOpen.hidden = true; nextRow.dataset.attention = previousRow.dataset.attention; }
        }
        for (const field of previous.querySelectorAll<FeedField>("input,select,textarea")) {
          if (field.closest("[data-feed-out-rule-rechoose-form]")) continue;
          const key = [...field.attributes].find(attr => attr.name.startsWith("data-"));
          const dirty = field instanceof HTMLSelectElement ? [...field.options].some(option => option.selected !== option.defaultSelected) : field instanceof HTMLInputElement && field.type === "checkbox" ? field.checked !== field.defaultChecked : field.value !== field.defaultValue;
          const control = key && replacement.querySelector<FeedField>("[" + key.name + '="' + CSS.escape(key.value) + '"]');
          if (dirty && control) { control.value = field.value; if (control instanceof HTMLInputElement && field instanceof HTMLInputElement) control.checked = field.checked; }
          if (control && field === focus) nextFocus = control;
        }
      }
      // The column head itself stays on the page: it says the same after every read, and the workbench's Help button lives in it. A press
      // under way there ends on the button it began on, and closing Help finds that button again.
      const head = page.q("[data-feed-source-header]"), nextHead = page.q("[data-feed-source-header]", next);
      // Keep the disclosure, its Add control, and the inline form while rows/configuration refresh beneath them.
      const menu = page.q("[data-feed-source-menu]"), nextMenu = page.q("[data-feed-source-menu]", next);
      if (menu && nextMenu) {
        const rail = page.q("[data-feed-source-rail]", menu), nextRail = page.q("[data-feed-source-rail]", nextMenu);
        if (rail && nextRail) {
          const nav = rail.querySelector("nav"), nextNav = nextRail.querySelector("nav");
          if (nav && nextNav) nav.replaceChildren(...nextNav.childNodes);
          const count = rail.querySelector('[data-feed-task="all"] em'), nextCount = nextRail.querySelector('[data-feed-task="all"] em');
          if (count && nextCount) count.textContent = nextCount.textContent;
          const label = rail.querySelector<HTMLElement>(".feed-rail-label"), nextLabel = nextRail.querySelector<HTMLElement>(".feed-rail-label");
          if (label && nextLabel) label.hidden = nextLabel.hidden;
        }
        if (!head || !nextHead) nextMenu.replaceWith(menu);
      }
      const dialog = page.q("[data-feed-sources-dialog]"), nextDialog = page.q("[data-feed-sources-dialog]", next);
      if (dialog && nextDialog) { const draft = page.q<HTMLFormElement>("[data-feed-add-form]", dialog), nextDraft = page.q<HTMLFormElement>("[data-feed-add-form]", nextDialog); if (draft && nextDraft) nextDraft.replaceWith(draft); for (const account of page.all<HTMLFormElement>("[data-feed-add-account]", dialog)) { const replacement = page.q<HTMLFormElement>('[data-feed-add-account="' + CSS.escape(account.dataset.feedAddAccount!) + '"]', nextDialog); if (replacement) replacement.replaceWith(account); } dialog.replaceChildren(...nextDialog.childNodes); nextDialog.replaceWith(dialog); }
      const scroll = stage.scroll(), rootTop = root.scrollTop; if (head && nextHead) replaceAround(root, head, nextHead); else root.replaceChildren(...next.childNodes); drawn = html;
      for (const saved of controls) {
        const control = page.q<FeedField>("[" + saved.attr + "]");
        if (control) { control.value = saved.value; if (saved.field === focus) nextFocus = control; }
      }
      page.select(page.selection, "restore", page.panel);
      stage.setFilterOpen(filterTop !== undefined, filterTop);
      if (rootTop) root.scrollTop = rootTop;
      check();
      if (more) stage.keepDepth();
      const detail = stage.restoreScroll(scroll, refreshDetail, signal);
      if (refreshRules) rules.hydrate(true);
      if (!nextFocus?.isConnected) nextFocus = replacementFocus;
      if (nextFocus?.isConnected) {
        nextFocus.focus({ preventScroll: true });
        if ((nextFocus instanceof HTMLInputElement || nextFocus instanceof HTMLTextAreaElement)
          && (focus instanceof HTMLInputElement || focus instanceof HTMLTextAreaElement) && focus.selectionStart !== null && focus.selectionEnd !== null)
          nextFocus.setSelectionRange(focus.selectionStart, focus.selectionEnd, focus.selectionDirection ?? undefined);
      }
      drawingSignal = undefined;
      await detail;
    } finally { drawingSignal = undefined; }
  };
  const drainRefresh = () => {
    if (refreshInFlight || !queuedRefresh) return;
    const batch = queuedRefresh;
    queuedRefresh = null;
    const live = batch.waiters.filter(waiter => !waiter.signal.aborted);
    if (!live.length) return;
    refreshInFlight = true;
    const batchAbort = new AbortController();
    const onWaiterAbort = () => {
      if (live.every(waiter => waiter.signal.aborted)) batchAbort.abort(new DOMException("View changed", "AbortError"));
    };
    for (const waiter of live) waiter.signal.addEventListener("abort", onWaiterAbort, { once: true });
    const signal = AbortSignal.any([page.signal(), batchAbort.signal]);
    const guard = page.guard(), check = () => { guard(); signal.throwIfAborted(); };
    void runRefresh(batch, signal, check).then(
      () => { for (const waiter of live) if (!waiter.signal.aborted) waiter.resolve(); },
      error => { for (const waiter of live) if (!waiter.signal.aborted) waiter.reject(error); },
    ).finally(() => {
      for (const waiter of live) waiter.signal.removeEventListener("abort", onWaiterAbort);
      refreshInFlight = false;
      drainRefresh();
    });
  };
  page.refresh = notice => new Promise<void>((resolve, reject) => {
    const event = typeof notice === "object" ? notice : undefined;
    const signal = event ? AbortSignal.any([page.signal(), event.signal]) : page.signal();
    if (signal.aborted) { reject(signal.reason ?? new DOMException("View changed", "AbortError")); return; }
    const waiter = { signal, resolve, reject };
    const onAbort = () => {
      if (queuedRefresh) {
        const index = queuedRefresh.waiters.indexOf(waiter);
        if (index >= 0) queuedRefresh.waiters.splice(index, 1);
      }
      reject(signal.reason ?? new DOMException("View changed", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    const doneResolve = () => { signal.removeEventListener("abort", onAbort); resolve(); };
    const doneReject = (error: unknown) => { signal.removeEventListener("abort", onAbort); reject(error); };
    waiter.resolve = doneResolve;
    waiter.reject = doneReject;
    const subjects = event?.target?.subjects;
    const more = notice === "more";
    // Coalesce notices arriving while another refresh is in flight into a single follow-up read instead of piling up serial reads.
    if (!queuedRefresh) {
      queuedRefresh = {
        more, anyEvent: Boolean(event), allEvents: Boolean(event),
        allSubjects: !subjects?.length, subjects: subjects?.length ? [...subjects] : [],
        waiters: [waiter],
      };
    } else {
      queuedRefresh.more ||= more;
      queuedRefresh.anyEvent ||= Boolean(event);
      queuedRefresh.allEvents &&= Boolean(event);
      if (!subjects?.length) { queuedRefresh.allSubjects = true; queuedRefresh.subjects = []; }
      else if (!queuedRefresh.allSubjects) queuedRefresh.subjects.push(...subjects);
      queuedRefresh.waiters.push(waiter);
    }
    drainRefresh();
  });
  page.flushMessages = () => {
    if (!messagesStale) return;
    messagesStale = false;
    void page.refresh().catch(page.error);
  };
  page.select = (id, intent = "restore", panel) => {
    if (host.mount?.surface === "workbench" && !page.all("[data-feed-task]").some(node => node.dataset.feedTask === id)) id = "all";
    // A change of selection cancels this page's reads. The page document is the same whichever view is selected, so a
    // refresh it cancels reads again: a change announced from outside meanwhile is still drawn.
    const changed = stage.syncPlace() || id !== page.selection;
    const interruptedRefresh = changed && (refreshInFlight || queuedRefresh !== null);
    if (changed) { page.change(); stage.resetPage(); stage.clearFocus(); }
    page.selection = id; if (panel) page.panel = panel; else if (intent !== "restore") page.panel = "messages";
    sources.select(id, intent); stage.filter();
    const surface = host.mount?.surface;
    if (changed) {
      if (surface === "source-workbench") {
        // The source workbench already renders every source panel; only refresh on selection when an in-flight refresh was aborted or the panel is not yet drawn.
        const missingDetail = id !== "all" && !page.q('[data-source-detail="' + CSS.escape(id) + '"]');
        if (missingDetail) void page.refresh().catch(page.error);
        else if (interruptedRefresh) void page.refresh({ trigger: "invalidated", signal: page.signal() }).catch(page.error);
      } else if (page.panel === "messages" || interruptedRefresh) {
        messagesStale = false; void page.refresh().catch(page.error);
      } else {
        messagesStale = true;
      }
    }
    // Opening a view without naming a panel shows its messages, also when it was already selected with a panel open.
    if (panel || intent !== "restore" || page.panel !== "messages") sources.show(page.panel); rules.hydrate();
  };
  const unsubscribe = host.onRefresh?.(event => {
    if (event.signal.aborted) return;
    return page.refresh(event).catch(error => { if (!event.signal.aborted) page.error(error); });
  });
  if (unsubscribe) scope.own(unsubscribe);
  const unbindRecord = host.onOpenRecord?.(request => {
    if (request.reason === "restore" || !request.id) return false;
    const toggle = page.all<HTMLElement>("[data-feed-task-toggle]").find(el => el.dataset.feedTaskToggle === request.id);
    if (!toggle) return false;
    toggle.click();
    toggle.scrollIntoView({ block: "nearest", behavior: "instant" });
    if (request.text) markRecordText(root, request.text);
    return true;
  });
  if (unbindRecord) scope.own(unbindRecord);
  page.listen("molis-work:select-item" as keyof HTMLElementEventMap, event => {
    const detail = (event as CustomEvent<{ itemId?: string | null; view?: string; panel?: string; intent?: string }>).detail;
    if (!detail) return;
    event.preventDefault();
    // A source opened from elsewhere (search, the running panel, a notification) is chosen as in the source menu, and names its tab.
    const source = page.all("[data-feed-task]").find(node => detail.itemId && node.dataset.feedTask === detail.itemId);
    page.select(source ? detail.itemId! : detail.view ?? "all", detail.intent, detail.panel);
    if (source) host.recordSelected?.(detail.itemId!, source.querySelector("strong")?.textContent || "Feed");
    else if (typeof detail.itemId === "string") void stage.open(detail.itemId).catch(error => page.error(error));
    else if (detail.itemId === null) { if (stage.collapse() && scope.visible) void page.refresh().catch(error => page.error(error)); }
  });
  page.listen("click", event => {
    const target = event.target instanceof Element ? event.target : null; if (!target) return;
    void (async () => { if (await rules.click(target)) return; if (await sources.click(target, event)) { if (target.closest('button[data-feed-view="rules"]')) rules.hydrate(true); return; } await stage.click(target, event); })().catch(error => page.error(error));
  });
  scope.whenVisible(() => { page.all("[data-feed-rule-composer][aria-busy]").forEach(composer => { composer.inert = false; composer.removeAttribute("aria-busy"); }); return () => page.change(); });
  scope.own(() => page.change());
  page.select("all");
  if (stage.hasPreferences() && scope.visible) void page.refresh().catch(page.error);
  const requested = new URLSearchParams(host.search).get("feedRule");
  if (requested && host.mount?.surface === "workbench") {
    const row = page.q('[data-feed-out-rule-row="' + CSS.escape(requested) + '"]'), id = row?.closest<HTMLElement>("[data-feed-out-rules]")?.dataset.feedOutRules;
    if (id) { page.select(id, "open", "rules"); host.openView({ surface: "workbench", id, panel: "rules", intent: "open" }); scope.frame(() => row?.scrollIntoView({ block: "nearest", behavior: "instant" })); }
    else host.showToast(uiText.text("feed.factory.original-capture-rule-doesn-t-exist-may-have"));
  }
}
