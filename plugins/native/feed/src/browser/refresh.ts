import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { FEED_PAGE_SIZE } from "../constants.js";
import type { FeedHost, FeedPage } from "./factory.js";
import { feedFocusReplacement, FILTER_FIELDS, refreshSurface, type feedStage } from "./stage.js";
import type { feedRules } from "./rule-authoring.js";

type FeedField = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
type RefreshSubject = NonNullable<NonNullable<RefreshEvent["target"]>["subjects"]>[number];

interface QueuedRefresh {
  more: boolean;
  anyEvent: boolean;
  allEvents: boolean;
  allSubjects: boolean;
  subjects: RefreshSubject[];
  waiters: Array<{ signal: AbortSignal; resolve: () => void; reject: (error: unknown) => void }>;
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

/** Preserve unsaved settings, active connection cards, and the rule composer while authoritative rows/configuration are redrawn. */
function preserveSourceConfigs(
  page: FeedPage,
  next: HTMLElement,
  subjects: readonly RefreshSubject[] | undefined,
  focus: Element | null,
  nextFocus: HTMLElement | null,
): HTMLElement | null {
  let resolvedFocus = nextFocus;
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
      if (nextRow && nextForm) {
        nextForm.replaceWith(previousForm);
        if (nextOpen) nextOpen.hidden = true;
        nextRow.dataset.attention = previousRow.dataset.attention;
      }
    }
    for (const field of previous.querySelectorAll<FeedField>("input,select,textarea")) {
      if (field.closest("[data-feed-out-rule-rechoose-form]")) continue;
      const fieldKey = [...field.attributes].find(attr => attr.name.startsWith("data-"));
      const dirty = field instanceof HTMLSelectElement
        ? [...field.options].some(option => option.selected !== option.defaultSelected)
        : field instanceof HTMLInputElement && field.type === "checkbox"
          ? field.checked !== field.defaultChecked
          : field.value !== field.defaultValue;
      const control = fieldKey && replacement.querySelector<FeedField>("[" + fieldKey.name + '="' + CSS.escape(fieldKey.value) + '"]');
      if (dirty && control) {
        control.value = field.value;
        if (control instanceof HTMLInputElement && field instanceof HTMLInputElement) control.checked = field.checked;
      }
      if (control && field === focus) resolvedFocus = control;
    }
  }
  return resolvedFocus;
}

/** Keep the source menu disclosure, rail controls, and add-source dialog drafts across surface refreshes. */
function preserveSourceChrome(page: FeedPage, next: HTMLElement, head: HTMLElement | null, nextHead: HTMLElement | null): void {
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
  if (dialog && nextDialog) {
    const draft = page.q<HTMLFormElement>("[data-feed-add-form]", dialog), nextDraft = page.q<HTMLFormElement>("[data-feed-add-form]", nextDialog);
    if (draft && nextDraft) nextDraft.replaceWith(draft);
    for (const account of page.all<HTMLFormElement>("[data-feed-add-account]", dialog)) {
      const replacement = page.q<HTMLFormElement>('[data-feed-add-account="' + CSS.escape(account.dataset.feedAddAccount!) + '"]', nextDialog);
      if (replacement) replacement.replaceWith(account);
    }
    dialog.replaceChildren(...nextDialog.childNodes);
    nextDialog.replaceWith(dialog);
  }
}

async function applySurfaceRefresh(
  host: FeedHost,
  page: FeedPage,
  stage: ReturnType<typeof feedStage>,
  rules: ReturnType<typeof feedRules>,
  setDrawingSignal: (signal: AbortSignal | undefined) => void,
  batch: QueuedRefresh,
  next: HTMLElement,
  subjects: readonly RefreshSubject[] | undefined,
  signal: AbortSignal,
  check: () => void,
  drawn: string,
): Promise<string> {
  const { root } = host;
  const html = next.innerHTML;
  const refreshDetail = !batch.more && stage.detailAffected(subjects);
  const refreshRules = batch.anyEvent && (!subjects?.length || subjects.some(row => row.kind === "feed_rule"));
  setDrawingSignal(signal);
  try {
    if (html === drawn && batch.allEvents) {
      const detail = refreshDetail && stage.refreshSelectedDetail(signal);
      if (refreshRules) rules.hydrate(true);
      setDrawingSignal(undefined);
      await detail;
      return drawn;
    }
    const controls = page.all<FeedField>("[data-feed-search]," + FILTER_FIELDS).map(field => ({
      attr: [...field.attributes].find(attr => attr.name.startsWith("data-feed-"))!.name,
      field,
      value: field.value,
    }));
    const filterPanel = page.q("[data-feed-filter-panel]");
    const filterTop = filterPanel && !filterPanel.hidden ? filterPanel.scrollTop : undefined;
    const focus = root.ownerDocument.hasFocus() ? root.ownerDocument.activeElement : null;
    let nextFocus: HTMLElement | null = focus instanceof HTMLElement && root.contains(focus) ? focus : null;
    const replacementFocus = nextFocus && feedFocusReplacement(nextFocus, next);
    nextFocus = preserveSourceConfigs(page, next, subjects, focus, nextFocus);
    // The source controls stay on the page: it says the same after every read, and the workbench's Help button lives in it. A press
    // under way there ends on the button it began on, and closing Help finds that button again.
    const head = page.q("[data-feed-source-header]"), nextHead = page.q("[data-feed-source-header]", next);
    preserveSourceChrome(page, next, head, nextHead);
    const scroll = stage.scroll(), rootTop = root.scrollTop;
    if (head && nextHead) replaceAround(root, head, nextHead);
    else root.replaceChildren(...next.childNodes);
    for (const saved of controls) {
      const control = page.q<FeedField>("[" + saved.attr + "]");
      if (control) { control.value = saved.value; if (saved.field === focus) nextFocus = control; }
    }
    page.select(page.selection, "restore", page.panel);
    stage.setFilterOpen(filterTop !== undefined, filterTop);
    if (rootTop) root.scrollTop = rootTop;
    check();
    if (batch.more) stage.keepDepth();
    const detail = stage.restoreScroll(scroll, refreshDetail, signal);
    if (refreshRules) rules.hydrate(true);
    if (!nextFocus?.isConnected) nextFocus = replacementFocus;
    if (nextFocus?.isConnected) {
      nextFocus.focus({ preventScroll: true });
      if ((nextFocus instanceof HTMLInputElement || nextFocus instanceof HTMLTextAreaElement)
        && (focus instanceof HTMLInputElement || focus instanceof HTMLTextAreaElement) && focus.selectionStart !== null && focus.selectionEnd !== null)
        nextFocus.setSelectionRange(focus.selectionStart, focus.selectionEnd, focus.selectionDirection ?? undefined);
    }
    setDrawingSignal(undefined);
    await detail;
    return html;
  } finally {
    setDrawingSignal(undefined);
  }
}

/** Coalesced refresh queue and DOM-preserving reconciliation for Feed surfaces. */
export function createFeedRefresh(
  host: FeedHost,
  page: FeedPage,
  stage: ReturnType<typeof feedStage>,
  rules: ReturnType<typeof feedRules>,
  refreshErrors: WeakSet<object>,
  setDrawingSignal: (signal: AbortSignal | undefined) => void,
) {
  let refreshInFlight = false;
  let queuedRefresh: QueuedRefresh | null = null;
  let drawn = host.root.innerHTML;
  let messagesStale = false;

  const runRefresh = async (batch: QueuedRefresh, signal: AbortSignal, check: () => void) => {
    check();
    const subjects = batch.allSubjects ? undefined : batch.subjects;
    // More messages read the page one page deeper; the depth is kept once they are drawn.
    if (batch.more && !page.q("[data-feed-page]")?.dataset.feedPage) return;
    messagesStale = false;
    const input = page.input();
    if (batch.more) input.page_size = String(Number(input.page_size) + FEED_PAGE_SIZE);
    const next = await refreshSurface(host, input, signal).catch(error => {
      check();
      // A failed next page still has a valid list and its own "show more" button.
      if (!batch.more && error && typeof error === "object") refreshErrors.add(error);
      throw error;
    });
    await page.unpressed();
    check();
    // An identical successful read also restores the count and any genuine empty result.
    const notice = page.q("[data-feed-refresh-error]");
    if (notice && !notice.hidden) { notice.hidden = true; stage.filter(); }
    drawn = await applySurfaceRefresh(host, page, stage, rules, setDrawingSignal, batch, next, subjects, signal, check, drawn);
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

  const refresh = (notice?: RefreshEvent | "more") => new Promise<void>((resolve, reject) => {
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
    waiter.resolve = () => { signal.removeEventListener("abort", onAbort); resolve(); };
    waiter.reject = (error: unknown) => { signal.removeEventListener("abort", onAbort); reject(error); };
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

  const flushMessages = () => {
    if (!messagesStale) return;
    messagesStale = false;
    void page.refresh().catch(page.error);
  };

  return [
    refresh,
    flushMessages,
    () => refreshInFlight || queuedRefresh !== null,
    (stale: boolean) => { messagesStale = stale; },
  ] as const;
}
