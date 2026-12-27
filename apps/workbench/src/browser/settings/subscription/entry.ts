import { renderPagination } from "@molis-ai/molis-work-design-system/navigation";
import { groupLedger, taskInfo, type TaskType } from "./usage.js";
import { ledgerHeader, ledgerRow } from "./ledger.js";
import type {
  BillingBalance, BillingInterval, BillingLedgerEntry, BillingOrder, BillingPage, BillingPlan, BillingSubscription,
} from "./billing.js";
import { pageSessionScope } from "../../../account-cache-key.js";
import { btn, capacity, chooser, confirmation, creditMetric, month, overview, planSummary, row, t } from "./view.js";
import { style } from "./style.js";

type Tab = "orders" | "ledger";
type RecordItem = BillingOrder | BillingLedgerEntry;
type ResponseData<T> = { data: T; spaceId?: string; ownerId: string; ownerKind: string } | { error: string };
const PAGE_SIZES = [5, 10, 20, 50] as const;
const MAX_CURSOR_HOPS = 5;
const PRIMARY_TYPES: ReadonlyArray<readonly [TaskType, string]> = [
  ["CHAT", "conversation"],
  ["TASK", "type-task"],
  ["DOCUMENT", "type-document"],
  ["MEMORY", "type-memory"],
  ["OTHER", "type-other"],
];
const mounted = new WeakMap<HTMLElement, ReturnType<typeof createController>>();
const refreshIcon = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6"/><path d="M13.5 2.5v2.75H10.75"/></svg>';
const infoIcon = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="8" cy="8" r="6.5"/><path d="M8 7v4"/><circle cx="8" cy="4.7" r=".6" fill="currentColor" stroke="none"/></svg>';

async function read<T>(path: string, body?: Record<string, string>): Promise<ResponseData<T>> {
  try {
    return await globalThis.molisWorkRequest<ResponseData<T>>("/api/settings/subscription/" + path,
      body ? { method: "POST", body } : { method: "GET" });
  } catch {
    return { error: "offline" };
  }
}

type Subject = { ownerId: string; ownerKind: string; spaceId?: string };
type Round = {
  ready: Promise<void>;
  fresh: boolean;
  recovering: boolean;
  pending: number;
  confirmed: boolean;
  catalogPending: boolean;
};
type Query = { target: number; replace: boolean; scroll: boolean; hops: number; fresh: boolean };

function sameOwner(a: Subject, b: Subject) {
  return a.ownerId === b.ownerId && a.ownerKind === b.ownerKind;
}

function sameSubject(a: Subject, b: Subject) {
  return sameOwner(a, b) && a.spaceId === b.spaceId;
}

function pageScope() {
  return pageSessionScope(document.querySelector<HTMLMetaElement>('meta[name="molis-work-page-session"]')?.content);
}

export function mount(root: HTMLElement) {
  if (!root.isConnected) return;
  const previous = mounted.get(root);
  if (previous?.body.parentNode === root && previous.scope === pageScope()) return previous.resume();
  previous?.dispose();
  const controller = createController(root);
  mounted.set(root, controller);
  controller.resume();
}

function createController(root: HTMLElement) {
  const scope = pageScope();
  const events = new AbortController();
  root.innerHTML = `<style>${style}</style><div class="sub-body">
    <div data-home><div data-overview></div><div data-notices></div>
      <div class="sub-list"><div class="sub-shell">
        <div class="sub-bar">
          <div class="sub-tab-group">${(["ledger", "orders"] as const).map(key =>
            `<button type="button" data-do="${key}">${t(key)}</button>`).join("")}</div>
          <div class="sub-tools">
            <select class="mw-select" data-filter="month" aria-label="${t("filter")}"><option value="">${t("all")}</option></select>
            <button type="button" data-do="refresh" class="mw-btn mw-btn--ghost mw-btn--sm sub-refresh">${refreshIcon}<span>${t("refresh")}</span></button>
          </div>
        </div>
        <div data-head></div><div data-rows></div>
        <div data-footer><div class="sub-foot"><div class="sub-foot-left">
          <span class="sub-pager-info" role="status"></span>
          <select class="mw-select sub-size-select" data-filter="page-size" aria-label="${t("page-size")}">
            ${PAGE_SIZES.map(n => `<option value="${n}"${n === 10 ? " selected" : ""}>${n} ${t("per-page")}</option>`).join("")}
          </select>
        </div><div data-pager></div></div></div>
      </div></div>
    </div><div data-choice hidden></div></div>`;
  const body = root.querySelector<HTMLElement>(".sub-body")!;
  const find = (selector: string) => body.querySelector<HTMLElement>(selector)!;
  const home = find("[data-home]"), choice = find("[data-choice]"), top = find("[data-overview]");
  const rows = find("[data-rows]"), head = find("[data-head]");
  const months = body.querySelector<HTMLSelectElement>("[data-filter=month]")!;
  let round: Round | undefined, query: Query | undefined;
  let owner: Subject | undefined, sub: BillingSubscription | undefined, balance: BillingBalance | undefined;
  let subAt = 0, balanceAt = 0, catalogAt = 0, listAt = 0;
  let catalogNotice = "", notice = "";
  let tab: Tab = "ledger", selectedMonth = "", selectedType: "ALL" | TaskType = "ALL";
  let pageSize = 10, currentPage = 1, retryTargetPage = 1;
  let entries: RecordItem[] = [], cursor: string | null = null, hasLoadedList = false;
  let plans: BillingPlan[] = [], options: BillingPlan[] = [], renewal = false, interval: BillingInterval = "MONTH";
  let chosen: BillingPlan | undefined, submitting = false;
  let intent: { key: string; ownerId: string; planId: string; interval: BillingInterval } | undefined;
  let receipt: ResponseData<BillingOrder> | undefined;
  let intentOwner: Subject | undefined;
  let interrupted = false, attached = false;
  let scrollTop = 0;
  let focused: HTMLElement | undefined;
  const current = () => mounted.get(root)?.body === body && body.parentNode === root && scope === pageScope();
  const active = () => attached && current() && body.isConnected && !globalThis.molisWorkAccountTransition?.preparing;
  const alive = (r: Round) => round === r && active();

  function buildRecords() {
    if (tab === "ledger") {
      return groupLedger(entries.filter((x): x is BillingLedgerEntry => "kind" in x)).map(item => {
        const info = item.totals && item.calls[0] ? taskInfo(item.calls[0]) : undefined;
        return {
          id: item.entry.id,
          time: item.totals?.startedAt ?? item.entry.occurredAt,
          kind: info?.kind,
          kindLabel: info?.label,
          render: () => ledgerRow(item),
        };
      });
    }
    return entries.filter((x): x is BillingOrder => !("kind" in x)).map(item => ({
      id: item.id,
      time: item.createdAt,
      kind: undefined as TaskType | undefined,
      kindLabel: undefined as string | undefined,
      render: () => row(item, plans),
    }));
  }

  function filterRecords(records: ReturnType<typeof buildRecords>) {
    return records.filter(x => (!selectedMonth || month(x.time) === selectedMonth)
      && (tab !== "ledger" || selectedType === "ALL" || x.kind === selectedType));
  }

  let lastHeader = "";
  function list(loading = false, failed = "") {
    const records = buildRecords();
    const available = new Set(records.map(x => month(x.time)));
    if (selectedMonth) available.add(selectedMonth);
    const values = [...available].sort().reverse();
    if (months.length !== values.length + 1 || values.some((m, i) => months.options[i + 1].value !== m)) {
      months.length = 1;
      for (const value of values) months.add(new Option(value, value));
    }
    months.value = selectedMonth;
    const typeMap = new Map<TaskType, string>(PRIMARY_TYPES);
    if (tab === "ledger") {
      for (const r of records) {
        if (r.kind && r.kindLabel && !typeMap.has(r.kind)) typeMap.set(r.kind, r.kindLabel);
      }
      if (selectedType !== "ALL" && !typeMap.has(selectedType)) typeMap.set(selectedType, "type-" + selectedType.toLowerCase());
    }
    const filtered = filterRecords(records);
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    currentPage = Math.min(Math.max(1, currentPage), totalPages);
    const startIdx = (currentPage - 1) * pageSize;
    const shown = filtered.slice(startIdx, startIdx + pageSize);
    const initialLoading = loading && !hasLoadedList;
    const pagerLoading = loading && hasLoadedList;
    const hasMore = cursor !== null;

    const typeFiltersHtml = tab === "ledger"
      ? `<div class="sub-type-filters" role="group">
          <button type="button" class="sub-type-pill" data-type="ALL" aria-pressed="${selectedType === "ALL"}">${t("all-types")}</button>
          ${[...typeMap.entries()].map(([k, label]) =>
            `<button type="button" class="sub-type-pill" data-type="${k}" aria-pressed="${selectedType === k}">${t(label)}</button>`).join("")}
        </div>`
      : "";

    const subbarHtml = tab === "ledger"
      ? `<div class="sub-subbar">
          ${typeFiltersHtml}
          <span class="sub-note-inline">${infoIcon}<span>${t("cost-note")}</span></span>
        </div>`
      : "";

    const tableHeadHtml = tab === "ledger"
      ? ledgerHeader()
      : `<div class="sub-order-grid sub-tbl-head sub-order-head"><span>${t("plan")}</span><span>${t("date")}</span><span>${t("order-status")}</span><span>${t("amount")}</span><span></span></div>`;

    for (const button of home.querySelectorAll<HTMLElement>(".sub-tab-group button")) {
      button.setAttribute("aria-pressed", String(button.dataset.do === tab));
    }
    const header = subbarHtml + tableHeadHtml;
    if (header !== lastHeader) {
      const focused = document.activeElement instanceof HTMLElement && head.contains(document.activeElement)
        ? document.activeElement.dataset.type : undefined;
      head.innerHTML = lastHeader = header;
      if (focused) head.querySelector<HTMLElement>('[data-type="' + focused + '"]')?.focus({ preventScroll: true });
    }
    const expanded = new Set([...rows.querySelectorAll<HTMLElement>("details[open]")].map(node => node.dataset.id));
    const focusedId = rows.contains(document.activeElement) ? document.activeElement?.closest<HTMLElement>("details")?.dataset.id : undefined;
    rows.innerHTML = shown.map(x => x.render()).join("")
      + (!shown.length && !failed ? `<p class="sub-empty">${t(loading ? "loading" : "empty")}</p>` : "")
      + (failed ? `<div class="sub-state-box"><p role="alert">${t(failed)}</p>${btn("page-retry", "retry")}</div>` : "")
      + (pagerLoading ? `<p class="sub-pager-loading">${t("loading")}</p>` : "");
    rows.querySelectorAll("details").forEach((node, i) => {
      node.dataset.id = shown[i].id;
      node.open = expanded.has(shown[i].id);
      if (focusedId === shown[i].id) node.querySelector("summary")?.focus({ preventScroll: true });
    });
    find("[data-footer]").hidden = initialLoading || (!filtered.length && !hasMore);
    find(".sub-pager-info").textContent = filtered.length ? `${startIdx + 1}–${startIdx + shown.length} / ${filtered.length}${hasMore ? "+" : ""}` : "";
    find("[data-pager]").innerHTML = renderPagination({ page: currentPage, pages: totalPages, hasMore, disabled: pagerLoading });
  }

  function resetList() {
    entries = [];
    cursor = null;
    hasLoadedList = false;
    selectedMonth = "";
    selectedType = "ALL";
    currentPage = retryTargetPage = 1;
    listAt = 0;
    query = undefined;
  }

  function showHome() {
    chosen = undefined;
    options = [];
    choice.replaceChildren();
    choice.hidden = true;
    home.hidden = false;
  }

  function clear() {
    round = undefined;
    owner = sub = balance = intent = intentOwner = receipt = undefined;
    subAt = balanceAt = catalogAt = 0;
    plans = [];
    notice = catalogNotice = "";
    focused = undefined;
    scrollTop = 0;
    showHome();
    top.replaceChildren();
    find("[data-notices]").replaceChildren();
    resetList();
    list(true);
  }

  function fail(code: string) {
    // An offline read after an unknown write must not turn an explicit retry into a new purchase.
    const outstanding = code === "offline" && intent ? { intent, intentOwner, notice } : undefined;
    clear();
    if (outstanding) ({ intent, intentOwner, notice } = outstanding);
    find(".sub-list").hidden = true;
    top.innerHTML = `<div class="sub-state-box"><p role="alert">${t(code)}</p>${btn("refresh", "retry")}</div>`;
  }

  function conflict(r: Round) {
    if (r.recovering) return fail("forbidden");
    clear();
    refresh(r.fresh, true);
  }

  function canOrder() {
    return round?.confirmed && !round.catalogPending && sub?.ownerKind === "USER" && !sub.futurePeriod;
  }

  function syncActions() {
    const ready = Boolean(canOrder());
    for (const button of top.querySelectorAll<HTMLButtonElement>("[data-do=plans], [data-do=renew]")) {
      button.disabled = !ready || !plans.length;
    }
    // Keep focus on the existing confirmation while its account and price are being checked.
    choice.querySelector("[data-do=submit]")?.setAttribute("aria-disabled", String(!ready));
  }

  function notices() {
    find("[data-notices]").innerHTML = [notice, catalogNotice].filter(Boolean)
      .map(key => `<p class="sub-notice" role="status">${t(key)}</p>`).join("");
  }

  function goToPage(target: number, scroll = false, replace = !hasLoadedList || Boolean(query?.replace), hops = 0, fresh = false) {
    const r = round;
    if (!r) return;
    retryTargetPage = target;
    const q = query = { target, replace, scroll, hops, fresh };
    void fill(r, q);
  }

  async function fill(r: Round, q: Query) {
    const kind = tab;
    const needMore = () => cursor !== null && filterRecords(buildRecords()).length < q.target * pageSize;
    while (q.hops < MAX_CURSOR_HOPS && (q.replace || needMore())) {
      if (!q.replace || !hasLoadedList) list(true);
      const at = q.replace ? null : cursor;
      const path = kind === "ledger" ? "credits/ledger" : "orders";
      const suffix = at ? "?cursor=" + encodeURIComponent(at) : q.fresh && q.replace ? "?fresh=1" : "";
      const result = await read<BillingPage<RecordItem>>(path + suffix);
      await r.ready;
      if (!alive(r) || !owner || query !== q || kind !== tab || (!q.replace && cursor !== at)) return;
      if ("error" in result || !Array.isArray(result.data?.items)) {
        query = undefined;
        if (q.replace) { hasLoadedList = false; cursor = null; listAt = 0; }
        return list(false, "error" in result ? result.error : "offline");
      }
      const { items, nextCursor } = result.data;
      if (!sameSubject(owner, result) || (kind === "orders" && !items.every(item =>
        "product" in item && item.product === "WORK" && sameOwner(result, item)))) return conflict(r);
      if (q.replace) {
        entries = [];
        listAt = Date.now();
        q.replace = false;
      }
      // A cursor can overlap after a concurrent insert or deletion. Keep the first
      // position, but apply the latest status before grouping and counting rows.
      const byId = new Map(entries.map(item => [item.id, item]));
      for (const item of items) byId.set(item.id, item);
      entries = [...byId.values()];
      hasLoadedList = true;
      cursor = items.length && nextCursor && nextCursor !== at ? nextCursor : null;
      q.hops++;
      currentPage = q.target;
    }
    query = undefined;
    currentPage = q.target;
    list();
    if (q.scroll && !home.hidden && find(".sub-shell").getBoundingClientRect().top < 0) {
      find(".sub-shell").scrollIntoView({ block: "nearest" });
    }
  }

  async function loadStorage(r: Round, subject: Subject, subscription: BillingSubscription) {
    const id = subject.spaceId;
    if (!id || !subscription.currentPeriod?.entitlements.syncEnabled) return;
    const target = find("[data-cloud]");
    r.pending++;
    try {
      const { usedBytes } = await globalThis.molisWorkRequest<{ usedBytes?: number }>("/api/sync/quota?spaceId=" + encodeURIComponent(id),
        { method: "GET", headers: { "x-molis-sync-space": id } });
      if (alive(r) && owner === subject && target.isConnected && top.contains(target)
        && typeof usedBytes === "number" && Number.isSafeInteger(usedBytes) && usedBytes >= 0) {
        target.innerHTML = capacity(subscription, usedBytes);
      }
    } catch {
      // Only sync knows usage. The subscription's storage limit remains visible.
    } finally {
      if (alive(r)) r.pending--;
    }
  }

  function refreshing(busy: boolean) {
    const button = home.querySelector<HTMLButtonElement>(".sub-refresh")!;
    button.disabled = busy;
    button.setAttribute("aria-busy", String(busy));
    button.classList.toggle("is-spinning", busy);
  }

  async function subscription(r: Round, suffix: string) {
    const result = await read<BillingSubscription>("subscriptions" + suffix);
    if (!alive(r)) return;
    refreshing(false);
    if ("error" in result) return fail(result.error);
    const next = result.data;
    if (!next || next.product !== "WORK" || typeof result.ownerId !== "string" || !result.ownerId || !["USER", "TENANT"].includes(result.ownerKind)
      || !sameOwner(next, result) || (result.spaceId !== undefined && (typeof result.spaceId !== "string" || !result.spaceId.trim()))
      || (owner && !sameSubject(owner, result))) return conflict(r);
    if (intentOwner && !sameSubject(intentOwner, result)) {
      intent = intentOwner = undefined;
      notice = "";
    }
    owner = { ownerId: result.ownerId, ownerKind: result.ownerKind, spaceId: result.spaceId };
    sub = next;
    subAt = Date.now();
    r.confirmed = true;
    r.pending--;
    top.innerHTML = overview(sub, balance, plans, true);
    syncActions();
    notices();
    void loadStorage(r, owner, sub);
  }

  async function loadBalance(r: Round, suffix: string) {
    const result = await read<BillingBalance>("credits/balance" + suffix);
    await r.ready;
    if (!alive(r) || !owner) return;
    if ("data" in result && (!sameSubject(owner, result) || result.data?.product !== "WORK"
      || !sameOwner(owner, result.data))) return conflict(r);
    balance = "data" in result ? result.data : undefined;
    balanceAt = balance ? Date.now() : 0;
    find("[data-balance]").innerHTML = creditMetric(balance, false);
    r.pending--;
  }

  async function loadCatalog(r: Round, suffix: string) {
    const result = await read<{ items: BillingPlan[] }>("catalog/plans" + suffix);
    await r.ready;
    if (!alive(r) || !owner || !sub) return;
    if ("data" in result && !sameSubject(owner, result)) return conflict(r);
    const items = "data" in result && Array.isArray(result.data?.items) ? result.data.items : undefined;
    plans = (items ?? []).filter(p => p.ownerKind === sub!.ownerKind && p.product === "WORK");
    plans.sort((a, b) => a.currency.localeCompare(b.currency) || a.monthlyPriceMinor.length - b.monthlyPriceMinor.length
      || a.monthlyPriceMinor.localeCompare(b.monthlyPriceMinor));
    catalogAt = items ? Date.now() : 0;
    catalogNotice = !plans.length && sub.ownerKind === "USER" && !sub.futurePeriod ? (items ? "noPlans" : "noCatalog") : "";
    notices();
    find(".sub-hero-content").outerHTML = planSummary(sub, plans);
    r.catalogPending = false;
    syncActions();
    if (tab === "orders") {
      for (const label of rows.querySelectorAll<HTMLElement>("[data-order-plan]")) {
        const id = label.closest<HTMLElement>("details")?.dataset.id;
        const order = entries.find((x): x is BillingOrder => !("kind" in x) && x.id === id);
        if (order) label.textContent = plans.find(p => p.planId === order.planId && p.planVersion === order.planVersion)?.name ?? order.planId;
      }
    }
    r.pending--;
  }

  function refresh(fresh = false, recovering = false) {
    const catalog = fresh || !catalogAt || Date.now() - catalogAt >= 300_000;
    const r: Round = { ready: Promise.resolve(), fresh, recovering, pending: catalog ? 3 : 2, confirmed: false, catalogPending: catalog };
    round = r;
    syncActions();
    interrupted = false;
    const suffix = fresh ? "?fresh=1" : "";
    refreshing(fresh);
    find(".sub-list").hidden = false;
    if (!sub) top.innerHTML = `<div class="sub-head"><h1>${t("title")}</h1></div><p class="sub-empty" role="status">${t("loading")}</p>`;
    if (sub) notices();
    // Start all transports synchronously. Only accepting a reply waits for the subscription.
    r.ready = subscription(r, suffix);
    void loadBalance(r, suffix);
    if (catalog) void loadCatalog(r, suffix);
    goToPage(retryTargetPage, false, true, 0, fresh);
  }

  function finishOrder(result: ResponseData<BillingOrder>) {
    receipt = undefined;
    submitting = false;
    showHome();
    tab = "orders";
    resetList();
    if ("error" in result) {
      notice = result.error === "offline" ? "uncertain" : result.error;
    } else {
      if (!owner || !sameSubject(owner, result) || result.data?.product !== "WORK" || !sameOwner(owner, result.data)) {
        clear();
        return refresh(true, true);
      }
      intent = intentOwner = undefined;
      notice = result.data.status === "PENDING_PAYMENT" ? "created" : result.data.status;
    }
    refresh("data" in result);
  }

  async function submit() {
    if (!canOrder() || !sub || !chosen || submitting || !choice.querySelector("dialog[open]")) return;
    if (!plans.some(plan => plan.planId === chosen!.planId && plan.planVersion === chosen!.planVersion)) return showHome();
    submitting = true;
    if (!intent || intent.ownerId !== sub.ownerId || intent.interval !== interval || intent.planId !== chosen.planId) {
      intentOwner = owner;
      intent = { ownerId: sub.ownerId, planId: chosen.planId, interval, key: crypto.randomUUID() };
    }
    round = query = undefined;
    choice.innerHTML = `<p class="sub-empty">${t("saving")}</p>`;
    const result = await read<BillingOrder>("orders", intent);
    if (!current()) return;
    if (!active()) receipt = result;
    else finishOrder(result);
  }

  function filterChanged() {
    currentPage = 1;
    // The first batch has no server-side filters. Apply the new filter when it lands.
    if (query?.replace && query.target === 1) list(true);
    else goToPage(1);
  }

  root.addEventListener("change", event => {
    if (!active() || submitting || !(event.target instanceof HTMLSelectElement)) return;
    const filter = event.target.dataset.filter;
    if (filter === "page-size") {
      const nextSize = Number(event.target.value);
      if ((PAGE_SIZES as readonly number[]).includes(nextSize) && nextSize !== pageSize) {
        pageSize = nextSize;
        filterChanged();
      }
      return;
    }
    if (filter !== "month") return;
    selectedMonth = event.target.value;
    filterChanged();
  }, { signal: events.signal });

  root.addEventListener("click", event => {
    if (!active() || !(event.target instanceof Element) || submitting) return;
    const typeBtn = event.target.closest<HTMLButtonElement>("[data-type]");
    if (typeBtn) {
      const nextType = (typeBtn.dataset.type ?? "ALL") as "ALL" | TaskType;
      if (nextType !== selectedType) {
        selectedType = nextType;
        filterChanged();
      }
      return;
    }
    const pagerBtn = event.target.closest<HTMLButtonElement>("[data-pagination]");
    if (pagerBtn && !pagerBtn.disabled) {
      const targetPage = Number(pagerBtn.dataset.page);
      if (Number.isInteger(targetPage) && targetPage >= 1) goToPage(targetPage, true);
      return;
    }
    const target = event.target.closest<HTMLElement>("[data-do]");
    const action = target?.dataset.do;
    if (!action) return;
    if (action === "refresh") {
      if (!intent) notice = "";
      refresh(true);
    }
    if ((action === "ledger" || action === "orders") && tab !== action) {
      tab = action;
      resetList();
      goToPage(1);
    }
    if (action === "page-retry") goToPage(retryTargetPage);
    if (action === "back") showHome();
    if ((action === "plans" || action === "renew" || action === "MONTH" || action === "YEAR")
      && sub && sub.ownerKind === "USER" && !sub.futurePeriod) {
      if (action === "plans" || action === "renew") {
        renewal = action === "renew";
        interval = sub.currentPeriod?.interval ?? "MONTH";
        options = renewal ? plans.filter(p => p.planId === sub!.currentPeriod?.planId) : plans;
      } else interval = action;
      home.hidden = true;
      choice.hidden = false;
      choice.innerHTML = chooser(options, interval, renewal, sub);
    }
    if (action.startsWith("select-") && sub && !choice.querySelector("dialog")) {
      chosen = options[Number(action.slice(7))];
      if (!chosen) return;
      choice.insertAdjacentHTML("beforeend", confirmation(chosen, interval, sub));
      const dialog = choice.querySelector("dialog")!;
      dialog.onclose = () => dialog.remove();
      syncActions();
      dialog.showModal();
    }
    if (action === "cancel") choice.querySelector("dialog")?.close();
    if (action === "submit") void submit();
  }, { signal: events.signal });

  root.addEventListener("focusin", event => {
    if (event.target instanceof HTMLElement) focused = event.target;
  }, { signal: events.signal });
  let unregister: (() => void) | undefined;
  let stage: HTMLElement | null = null;
  const rememberScroll = () => { if (stage && body.isConnected) scrollTop = stage.scrollTop; };
  const observer = new MutationObserver(() => {
    if (body.parentNode !== root) dispose();
    else if (!root.isConnected) detach();
  });

  function detach() {
    attached = false;
    observer.disconnect();
    unregister?.();
    unregister = undefined;
    stage?.removeEventListener("scroll", rememberScroll);
    stage = null;
    interrupted = Boolean(round?.pending);
  }

  function dispose() {
    detach();
    events.abort();
    if (mounted.get(root)?.body === body) mounted.delete(root);
    if (body.parentNode === root) root.replaceChildren();
  }

  function resume() {
    if (!current() || !root.isConnected) return;
    const returning = !attached;
    if (returning) {
      attached = true;
      for (let node: HTMLElement | null = root; node; node = node.parentElement) observer.observe(node, { childList: true });
      unregister = globalThis.molisWorkAccountTransition?.page(root, async () => {
        interrupted = Boolean(round?.pending || query);
      }, dispose, resume);
      stage = root.closest<HTMLElement>("[data-settings-stage-body]");
      stage?.addEventListener("scroll", rememberScroll);
      if (scrollTop) {
        const saved = scrollTop;
        requestAnimationFrame(() => { if (active() && stage) stage.scrollTop = saved; });
      }
      const restore = focused;
      const dialog = choice.querySelector("dialog[open]");
      if (dialog instanceof HTMLDialogElement && !dialog.matches(":modal")) {
        dialog.removeAttribute("open");
        dialog.showModal();
      }
      if (restore && choice.contains(restore)) restore.focus({ preventScroll: true });
    } else if (!interrupted && !receipt && (!round || round.pending || query)) return;
    if (!active()) {
      interrupted = true;
      body.hidden = true;
      return;
    }
    body.hidden = false;
    if (receipt) return finishOrder(receipt);
    if (submitting) return;
    if (interrupted || !round) return refresh(round?.fresh, round?.recovering);
    const now = Date.now();
    const oldest = Math.min(subAt, balanceAt, query?.replace && !listAt ? now : listAt);
    if (!oldest || !catalogAt || now - oldest >= 15_000 || now - catalogAt >= 300_000) return refresh();
    if (returning && query) goToPage(query.target, query.scroll, query.replace, query.hops, query.fresh);
  }

  return { body, scope, resume, dispose };
}
