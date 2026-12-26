import { renderPagination } from "@molis-ai/molis-work-design-system/navigation";
import { groupLedger, taskInfo, type TaskType } from "./usage.js";
import { ledgerHeader, ledgerRow } from "./ledger.js";
import type {
  BillingBalance, BillingInterval, BillingLedgerEntry, BillingOrder, BillingPage, BillingPlan, BillingSubscription,
} from "./billing.js";
import { btn, capacity, chooser, confirmation, month, overview, row, t } from "./view.js";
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
const mounted = new WeakSet<HTMLElement>();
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

export function mount(root: HTMLElement) {
  if (mounted.has(root)) return;
  mounted.add(root);
  root.innerHTML = `<style>${style}</style><div class="sub-body"></div>`;
  const body = root.querySelector<HTMLElement>(".sub-body")!;
  let generation = 0, submitting = false, refreshing = false;
  let tab: Tab = "ledger", selectedMonth = "", selectedType: "ALL" | TaskType = "ALL";
  let pageSize = 10, currentPage = 1, retryTargetPage = 1;
  let sub: BillingSubscription | undefined, balance: BillingBalance | undefined, plans: BillingPlan[] = [];
  let options: BillingPlan[] = [], renewal = false, interval: BillingInterval = "MONTH";
  let chosen: BillingPlan | undefined;
  let intent: { key: string; ownerId: string; planId: string; interval: BillingInterval } | undefined;
  let entries: RecordItem[] = [], cursor: string | null = null, hasLoadedList = false;
  let notice = "";
  let spaceId: string | undefined;
  let storageUsed: number | undefined;
  const alive = (n: number) => body.isConnected && n === generation;
  const error = (code: string) => `<div class="sub-state-box"><p role="alert">${t(code)}</p>${btn("refresh", "retry")}</div>`;

  function buildRecords() {
    if (tab === "ledger") {
      return groupLedger(entries.filter((x): x is BillingLedgerEntry => "kind" in x)).map(item => {
        const info = item.totals && item.calls[0] ? taskInfo(item.calls[0]) : undefined;
        return {
          time: item.totals?.startedAt ?? item.entry.occurredAt,
          kind: info?.kind,
          kindLabel: info?.label,
          render: () => ledgerRow(item),
        };
      });
    }
    return entries.filter((x): x is BillingOrder => !("kind" in x)).map(item => ({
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

  function list(loading = false, failed = "") {
    const history = body.querySelector<HTMLElement>(".sub-list");
    if (!history) return;
    const records = buildRecords();
    const months = [...new Set(records.map(x => month(x.time)))].sort().reverse();
    if (selectedMonth && !months.includes(selectedMonth)) selectedMonth = "";
    const typeMap = new Map<TaskType, string>(PRIMARY_TYPES);
    if (tab === "ledger") {
      for (const r of records) {
        if (r.kind && r.kindLabel && !typeMap.has(r.kind)) typeMap.set(r.kind, r.kindLabel);
      }
    }
    if (selectedType !== "ALL" && !typeMap.has(selectedType)) selectedType = "ALL";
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

    const rangeText = `${startIdx + 1}–${startIdx + shown.length} / ${filtered.length}${hasMore ? "+" : ""}`;
    const sizeSelectHtml = `<select class="mw-select sub-size-select" data-filter="page-size" aria-label="${t("page-size")}"${pagerLoading ? " disabled" : ""}>
      ${PAGE_SIZES.map(n => `<option value="${n}"${n === pageSize ? " selected" : ""}>${n} ${t("per-page")}</option>`).join("")}
    </select>`;
    const footerHtml = !initialLoading && filtered.length > 0
      ? `<div class="sub-foot">
          <div class="sub-foot-left">
            <span class="sub-pager-info" role="status">${rangeText}</span>
            ${sizeSelectHtml}
          </div>
          ${renderPagination({ page: currentPage, pages: totalPages, hasMore, disabled: pagerLoading })}
        </div>`
      : "";

    history.innerHTML = `<div class="sub-shell">
      <div class="sub-bar">
        <div class="sub-tab-group">${(["ledger", "orders"] as const).map(key =>
          `<button type="button" data-do="${key}" aria-pressed="${key === tab}">${t(key)}</button>`).join("")}</div>
        <div class="sub-tools">
          <select class="mw-select" data-filter="month" aria-label="${t("filter")}"><option value="">${t("all")}</option>
            ${months.map(m => `<option${m === selectedMonth ? " selected" : ""}>${m}</option>`).join("")}</select>
          <button type="button" data-do="refresh" class="mw-btn mw-btn--ghost mw-btn--sm sub-refresh${refreshing ? " is-spinning" : ""}"${refreshing ? ' disabled aria-busy="true"' : ""}>${refreshIcon}<span>${t("refresh")}</span></button>
        </div>
      </div>
      ${subbarHtml}
      ${tableHeadHtml}
      ${initialLoading ? `<p class="sub-empty">${t("loading")}</p>` : shown.map(x => x.render()).join("")}
      ${!initialLoading && !shown.length && !failed ? `<p class="sub-empty">${t("empty")}</p>` : ""}
      ${failed ? `<div class="sub-state-box"><p role="alert">${t(failed)}</p>${btn("page-retry", "retry")}</div>` : ""}
      ${pagerLoading ? `<p class="sub-pager-loading">${t("loading")}</p>` : ""}
      ${footerHtml}
    </div>`;
  }

  function filteredCount() {
    return filterRecords(buildRecords()).length;
  }

  function scrollListToTop() {
    const shell = body.querySelector<HTMLElement>(".sub-shell");
    if (shell && shell.getBoundingClientRect().top < 0) {
      shell.scrollIntoView({ block: "nearest" });
    }
  }

  async function goToPage(targetPage: number, opts: { reset?: boolean; scroll?: boolean } = {}) {
    if (!sub) return;
    const owner = sub;
    const n = ++generation;
    const want = Math.max(1, targetPage);
    retryTargetPage = want;
    if (opts.reset) {
      entries = [];
      cursor = null;
      hasLoadedList = false;
      selectedMonth = "";
      selectedType = "ALL";
      currentPage = 1;
    }
    const needFetch = !hasLoadedList || (filteredCount() < want * pageSize && cursor !== null);
    if (!needFetch) {
      currentPage = want;
      list();
      if (opts.scroll) scrollListToTop();
      return;
    }
    list(true);
    let hops = 0;
    while (hops < MAX_CURSOR_HOPS && (!hasLoadedList || (filteredCount() < want * pageSize && cursor !== null))) {
      hops++;
      const result = await read<BillingPage<RecordItem>>((tab === "ledger" ? "credits/ledger" : "orders") +
        (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""));
      if (!alive(n)) return;
      if ("error" in result) return list(false, result.error);
      if (result.ownerId !== owner.ownerId || result.ownerKind !== owner.ownerKind) return refresh();
      entries.push(...result.data.items);
      cursor = result.data.nextCursor;
      hasLoadedList = true;
      if (!result.data.items.length || cursor === null) break;
    }
    const totalFiltered = filteredCount();
    const maxPage = Math.max(1, Math.ceil(totalFiltered / pageSize));
    currentPage = Math.min(want, maxPage);
    list();
    if (opts.scroll) scrollListToTop();
  }

  function loadStorage(target: HTMLElement, currentSub: BillingSubscription, currentSpaceId: string | undefined) {
    if (storageUsed !== undefined) target.innerHTML = capacity(currentSub, storageUsed);
    if (!currentSpaceId || !currentSub.currentPeriod?.entitlements.syncEnabled) return;
    // Only sync knows the actual usage. Leave the plan limit visible if sync is unavailable.
    void globalThis.molisWorkRequest<{ usedBytes?: number }>("/api/sync/quota?spaceId=" + encodeURIComponent(currentSpaceId),
      { method: "GET", headers: { "x-molis-sync-space": currentSpaceId } }).then(({ usedBytes }) => {
      if (target.isConnected && typeof usedBytes === "number" && Number.isSafeInteger(usedBytes) && usedBytes >= 0) {
        storageUsed = usedBytes;
        target.innerHTML = capacity(currentSub, usedBytes);
      }
    }).catch(() => undefined);
  }

  function home(skipPage = false) {
    if (!sub) return;
    body.innerHTML = overview(sub, balance, plans)
      + (notice ? `<p class="sub-notice" role="status">${t(notice)}</p>` : "")
      + '<div class="sub-list"></div>';
    const target = body.querySelector<HTMLElement>("[data-cloud]")!;
    loadStorage(target, sub, spaceId);
    if (skipPage) list();
    else void goToPage(1, { reset: true });
  }

  async function refresh(inPlace = false) {
    const n = ++generation;
    const keepInPlace = inPlace && Boolean(sub && body.querySelector(".sub-hero"));
    if (keepInPlace) {
      refreshing = true;
      const btnEl = body.querySelector<HTMLButtonElement>(".sub-refresh");
      if (btnEl) {
        btnEl.disabled = true;
        btnEl.setAttribute("aria-busy", "true");
        btnEl.classList.add("is-spinning");
      }
    } else {
      body.innerHTML = `<p class="sub-empty">${t("loading")}</p>`;
    }
    const listPath = tab === "ledger" ? "credits/ledger" : "orders";
    const [s, b, c, l] = await Promise.all([
      read<BillingSubscription>("subscriptions"),
      read<BillingBalance>("credits/balance"),
      read<{ items: BillingPlan[] }>("catalog/plans"),
      keepInPlace ? read<BillingPage<RecordItem>>(listPath) : Promise.resolve(undefined),
    ]);
    refreshing = false;
    if (!alive(n)) return;
    if ("error" in s) { body.innerHTML = error(s.error); return; }
    const nextSub = s.data;
    const sameOwnerAsBefore = sub && sub.ownerKind === nextSub.ownerKind && sub.ownerId === nextSub.ownerId;
    sub = nextSub;
    spaceId = s.spaceId;
    if (!sameOwnerAsBefore) storageUsed = undefined;
    const same = (x: { ownerKind: string; ownerId: string }) => x.ownerKind === nextSub.ownerKind && x.ownerId === nextSub.ownerId;
    balance = "data" in b && same(b) ? b.data : undefined;
    plans = "data" in c && same(c) ? c.data.items.filter(p => p.ownerKind === nextSub.ownerKind && p.product === "WORK") : [];
    plans.sort((a, b) => a.currency.localeCompare(b.currency) || a.monthlyPriceMinor.length - b.monthlyPriceMinor.length
      || a.monthlyPriceMinor.localeCompare(b.monthlyPriceMinor));
    if (!notice && !plans.length && nextSub.ownerKind === "USER" && !nextSub.futurePeriod) notice = "error" in c ? "noCatalog" : "noPlans";
    if (l) {
      if ("error" in l) {
        home(true);
        list(false, l.error);
      } else if (same(l)) {
        entries = [...l.data.items];
        cursor = l.data.nextCursor;
        hasLoadedList = true;
        currentPage = 1;
        home(true);
        if (filteredCount() < pageSize && cursor !== null) void goToPage(1);
      } else {
        home(false);
      }
    } else {
      home(false);
    }
  }

  async function submit() {
    if (!sub || !chosen || submitting || !body.querySelector("dialog[open]") || sub.futurePeriod || sub.ownerKind !== "USER") return;
    submitting = true;
    if (!intent || intent.ownerId !== sub.ownerId || intent.interval !== interval || intent.planId !== chosen.planId) {
      intent = { ownerId: sub.ownerId, planId: chosen.planId, interval, key: crypto.randomUUID() };
    }
    const n = ++generation;
    body.innerHTML = `<p class="sub-empty">${t("saving")}</p>`;
    const result = await read<BillingOrder>("orders", intent);
    submitting = false;
    if (!alive(n)) return;
    chosen = undefined;
    if ("error" in result) {
      notice = result.error === "offline" ? "uncertain" : result.error;
    } else {
      intent = undefined;
      notice = result.data.status === "PENDING_PAYMENT" ? "created" : result.data.status;
    }
    tab = "orders";
    await refresh();
  }

  root.addEventListener("change", event => {
    if (!(event.target instanceof HTMLSelectElement)) return;
    const filter = event.target.dataset.filter;
    if (filter === "page-size") {
      const nextSize = Number(event.target.value);
      if ((PAGE_SIZES as readonly number[]).includes(nextSize) && nextSize !== pageSize) {
        pageSize = nextSize;
        currentPage = 1;
        void goToPage(1);
      }
      return;
    }
    selectedMonth = event.target.value;
    currentPage = 1;
    void goToPage(1);
  });

  root.addEventListener("click", event => {
    if (!(event.target instanceof Element) || submitting) return;
    const typeBtn = event.target.closest<HTMLButtonElement>("[data-type]");
    if (typeBtn) {
      const nextType = (typeBtn.dataset.type ?? "ALL") as "ALL" | TaskType;
      if (nextType !== selectedType) {
        selectedType = nextType;
        currentPage = 1;
        void goToPage(1);
      }
      return;
    }
    const pagerBtn = event.target.closest<HTMLButtonElement>("[data-pagination]");
    if (pagerBtn && !pagerBtn.disabled) {
      const targetPage = Number(pagerBtn.dataset.page);
      if (Number.isInteger(targetPage) && targetPage >= 1) void goToPage(targetPage, { scroll: true });
      return;
    }
    const target = event.target.closest<HTMLElement>("[data-do]");
    const action = target?.dataset.do;
    if (!action) return;
    if (action === "refresh") { notice = ""; void refresh(true); }
    if (action === "ledger" || action === "orders") { tab = action; void goToPage(1, { reset: true }); }
    if (action === "page-retry") void goToPage(retryTargetPage);
    if (action === "back") home();
    if ((action === "plans" || action === "renew" || action === "MONTH" || action === "YEAR") && sub) {
      ++generation;
      if (action === "plans" || action === "renew") {
        renewal = action === "renew";
        interval = sub.currentPeriod?.interval ?? "MONTH";
        options = renewal ? plans.filter(p => p.planId === sub!.currentPeriod?.planId) : plans;
      } else interval = action;
      body.innerHTML = chooser(options, interval, renewal, sub);
    }
    if (action.startsWith("select-") && sub) {
      chosen = options[Number(action.slice(7))];
      if (!chosen) return;
      body.insertAdjacentHTML("beforeend", confirmation(chosen, interval, sub));
      const dialog = body.querySelector("dialog")!;
      dialog.onclose = () => dialog.remove();
      dialog.showModal();
    }
    if (action === "cancel") body.querySelector("dialog")?.close();
    if (action === "submit") void submit();
  });

  void refresh();
}
