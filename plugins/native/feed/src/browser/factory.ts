import type { DirectoryPageQuery } from "@molis-ai/molis-work-plugin-sdk";
import { isAbortError, pressOver } from "@molis-ai/molis-work-plugin-sdk/browser";
import { markRecordText } from "@molis-ai/molis-work-plugin-sdk/open-record";
import { UI_ITEM_TITLE_LIMIT, type UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { FEED_PLUGIN_ID } from "../constants.js";
import { feedStage, feedSurface } from "./stage.js";
import { feedSources } from "./sources.js";
import { feedRules } from "./rule-authoring.js";
import { createFeedRefresh } from "./refresh.js";

const uiText = globalThis.t;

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
  select(id: string, intent?: string, panel?: string, directory?: DirectoryPageQuery): void;
  error(error: unknown, element?: HTMLElement | null): void;
}

function createFeedPage(host: FeedHost, refreshErrors: WeakSet<object>) {
  let epoch = 0, reads = new AbortController();
  let drawingSignal: AbortSignal | undefined;
  const pending = new Set<() => void>();
  const { root, scope } = host;
  const page: FeedPage = {
    host, selection: "all", panel: "messages",
    unpressed: pressOver(target => root.contains(target), scope.signal),
    q: <T extends HTMLElement = HTMLElement>(selector: string, within: ParentNode = root) => within.querySelector<T>(selector),
    all: <T extends HTMLElement = HTMLElement>(selector: string, within: ParentNode = root) => [...within.querySelectorAll<T>(selector)],
    listen: (type, handler) => {
      root.addEventListener(type, handler, { capture: type === "scroll" || type === "toggle" });
      scope.own(() => root.removeEventListener(type, handler, { capture: type === "scroll" || type === "toggle" }));
    },
    guard: () => {
      const original = epoch, signal = drawingSignal;
      return () => {
        scope.assertCurrent();
        signal?.throwIfAborted();
        if (!scope.visible || !root.isConnected || original !== epoch) throw new DOMException("View changed", "AbortError");
      };
    },
    holds: check => { try { check(); return true; } catch { return false; } },
    change: () => {
      epoch++;
      drawingSignal = undefined;
      reads.abort();
      for (const cleanup of [...pending]) cleanup();
      reads = new AbortController();
    },
    signal: () => drawingSignal ? AbortSignal.any([reads.signal, drawingSignal]) : reads.signal,
    pending: cleanup => {
      let alive = true;
      const finish = () => { if (!alive) return; alive = false; pending.delete(finish); cleanup(); };
      pending.add(finish);
      return finish;
    },
    api: async <T>(path: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE" = "GET", body?: unknown): Promise<T> => {
      if (method !== "GET") return page.send<T>(path, method, body);
      const check = page.guard();
      const result = await molisWorkRequest<T>(host.pluginRoute(path), { scope, signal: page.signal() });
      check();
      return result;
    },
    send: <T>(path: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE" = "GET", body?: unknown): Promise<T> =>
      molisWorkRequest<T>(host.pluginRoute(path), { method, body, scope }),
    reread: (check, read) => read.catch(error => { if (page.holds(check)) throw error; page.error(error); }),
    failed: (check, error, inPlace, lead) => {
      if (page.holds(check)) { inPlace(); return; }
      if (!scope.alive || isAbortError(error)) return;
      host.showToast((lead ? lead + " " : "") + molisWorkRequest.text(error), true);
      void page.refresh().catch(page.error);
    },
    refreshSubject: (kind, id) => page.refresh({ trigger: "invalidated", target: { subjects: [{ kind, id }] }, signal: page.signal() }),
    flushMessages: () => {},
    input: () => ({}), refresh: async () => {}, select: () => {},
    error: (error, element) => {
      if (!scope.alive || !scope.visible || isAbortError(error)) return;
      if (element?.isConnected) molisWorkRequest.show(element, error);
      else {
        const reason = molisWorkRequest.text(error);
        if (!error || typeof error !== "object" || !refreshErrors.has(error)) return host.showToast(reason, true);
        const kept = uiText.text("feed.factory.list-refresh-failed-input-kept");
        const notice = page.q("[data-feed-refresh-error]");
        if (!notice || page.panel !== "messages" || root.dataset.expanded === "true") return host.showToast(kept + " " + reason, true);
        const note = page.q("[data-feed-entry-id]") ? uiText.text("feed.factory.previous-list") : kept;
        page.q("[data-feed-read-reason]", notice)!.textContent = note + " " + reason;
        notice.hidden = false;
        for (const node of page.all("[data-feed-empty],[data-feed-result-count]")) node.hidden = true;
      }
    },
  };
  return { page, setDrawingSignal: (next: AbortSignal | undefined) => { drawingSignal = next; } };
}

function bindFeedEvents(
  host: FeedHost,
  page: FeedPage,
  stage: ReturnType<typeof feedStage>,
  sources: ReturnType<typeof feedSources>,
  rules: ReturnType<typeof feedRules>,
): void {
  const { root, scope } = host;
  let itemTab = false;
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
    const detail = (event as CustomEvent<{ itemId?: string | null; view?: string; panel?: string; intent?: string; directory?: DirectoryPageQuery }>).detail;
    if (!detail) return;
    event.preventDefault();
    // A source opened from elsewhere (search, the running panel, a notification) is chosen as in the source menu, and names its tab.
    const source = page.all("[data-feed-task]").find(node => detail.itemId && node.dataset.feedTask === detail.itemId);
    itemTab = typeof detail.itemId === "string" && !source;
    if (detail.directory) {
      const id = detail.directory.filters?.find(choice => choice.id === "source")?.value;
      page.select(id ?? detail.view ?? "all", "open", "messages", detail.directory);
      // The source is the tab's view. Restore it with the rest of the query on the next visit.
      if (page.selection !== detail.view) host.openView({ surface: "workbench", id: page.selection, intent: "select" });
      return;
    }
    page.select(source ? detail.itemId! : detail.view ?? "all", detail.intent, detail.panel);
    if (source) {
      const title = source.querySelector("strong")?.textContent;
      host.recordSelected?.(detail.itemId!, title && title.length <= UI_ITEM_TITLE_LIMIT ? title : uiText.text("feed.ui.source"));
    } else if (typeof detail.itemId === "string") void stage.open(detail.itemId).catch(error => page.error(error));
    else if (detail.itemId === null) { if (stage.collapse() && scope.visible) void page.refresh().catch(error => page.error(error)); }
  });
  page.listen("click", event => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    void (async () => {
      if (await rules.click(target)) return;
      if (await sources.click(target, event)) { if (target.closest('button[data-feed-view="rules"]')) rules.hydrate(true); return; }
      // Returning from a record tab must also move the workbench selection off that record.
      if (itemTab && target.closest("[data-feed-collapse]")) { host.openPlugin(FEED_PLUGIN_ID); return; }
      await stage.click(target, event);
    })().catch(error => page.error(error));
  });
  scope.whenVisible(() => {
    page.all("[data-feed-rule-composer][aria-busy]").forEach(composer => { composer.inert = false; composer.removeAttribute("aria-busy"); });
    return () => page.change();
  });
  scope.own(() => page.change());
}

/** Each declared surface has its own root, requests and selection; only the Host owns pane/tab state. */
export default function feedClient(host: FeedHost): void {
  const { root, scope } = host;
  const first = feedSurface(host, host.view.initial);
  for (const attr of first.attributes) if (attr.name !== "hidden") root.setAttribute(attr.name, attr.value);
  root.replaceChildren(...first.childNodes);
  const refreshErrors = new WeakSet<object>();
  const { page, setDrawingSignal } = createFeedPage(host, refreshErrors);
  const stage = feedStage(page), sources = feedSources(page), rules = feedRules(page, sources.reread);
  const viewport = root.ownerDocument.defaultView;
  viewport?.addEventListener("resize", stage.fitFilter);
  scope.own(() => viewport?.removeEventListener("resize", stage.fitFilter));
  page.input = () => host.mount?.surface === "workbench" ? stage.queryInput() : {};
  const [refresh, flushMessages, isRefreshBusy, setMessagesStale] = createFeedRefresh(host, page, stage, rules, refreshErrors, setDrawingSignal);
  page.refresh = refresh;
  page.flushMessages = flushMessages;
  page.select = (id, intent = "restore", panel, directory) => {
    if (host.mount?.surface === "workbench" && !page.all("[data-feed-task]").some(node => node.dataset.feedTask === id)) id = "all";
    // A change of selection cancels this page's reads. The page document is the same whichever view is selected, so a
    // refresh it cancels reads again: a change announced from outside meanwhile is still drawn.
    const changed = stage.syncPlace() || id !== page.selection || Boolean(directory);
    const interruptedRefresh = changed && isRefreshBusy();
    if (changed) { page.change(); stage.resetPage(); stage.clearFocus(); }
    if (directory) stage.showDirectory(directory);
    page.selection = id;
    if (panel) page.panel = panel;
    else if (intent !== "restore") page.panel = "messages";
    sources.select(id, intent);
    stage.filter();
    const surface = host.mount?.surface;
    if (changed) {
      if (surface === "source-workbench") {
        // The source workbench already renders every source panel; only refresh on selection when an in-flight refresh was aborted or the panel is not yet drawn.
        const missingDetail = id !== "all" && !page.q('[data-source-detail="' + CSS.escape(id) + '"]');
        if (missingDetail) void page.refresh().catch(page.error);
        else if (interruptedRefresh) void page.refresh({ trigger: "invalidated", signal: page.signal() }).catch(page.error);
      } else if (page.panel === "messages" || interruptedRefresh) {
        setMessagesStale(false);
        void page.refresh().catch(page.error);
      } else {
        setMessagesStale(true);
      }
    }
    // Opening a view without naming a panel shows its messages, also when it was already selected with a panel open.
    if (panel || intent !== "restore" || page.panel !== "messages") sources.show(page.panel);
    rules.hydrate();
  };
  bindFeedEvents(host, page, stage, sources, rules);
  page.select("all");
  if (stage.hasPreferences() && scope.visible) void page.refresh().catch(page.error);
  const requested = new URLSearchParams(host.search).get("feedRule");
  if (requested && host.mount?.surface === "workbench") {
    const row = page.q('[data-feed-out-rule-row="' + CSS.escape(requested) + '"]'), id = row?.closest<HTMLElement>("[data-feed-out-rules]")?.dataset.feedOutRules;
    if (id) {
      page.select(id, "open", "rules");
      host.openView({ surface: "workbench", id, panel: "rules", intent: "open" });
      scope.frame(() => row?.scrollIntoView({ block: "nearest", behavior: "instant" }));
    } else {
      host.showToast(uiText.text("feed.factory.original-capture-rule-doesn-t-exist-may-have"));
    }
  }
}
