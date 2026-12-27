import { renderPagination } from "@molis-ai/molis-work-design-system/navigation";
import { groupLedger, taskInfo, type TaskType } from "./usage.js";
import { ledgerHeader, ledgerRow } from "./ledger.js";
import type {
  BillingLedgerEntry,
  BillingOrder,
  BillingPage,
  BillingPlan,
  BillingSubscription,
} from "./billing.js";
import { btn, month, row, t } from "./view.js";

export type Tab = "orders" | "ledger";
export type RecordItem = BillingOrder | BillingLedgerEntry;
export type ResponseData<T> = { data: T; spaceId?: string; ownerId: string; ownerKind: string } | { error: string };

export const PAGE_SIZES = [5, 10, 20, 50] as const;
const MAX_CURSOR_HOPS = 5;
const PRIMARY_TYPES: ReadonlyArray<readonly [TaskType, string]> = [
  ["CHAT", "conversation"],
  ["TASK", "type-task"],
  ["DOCUMENT", "type-document"],
  ["MEMORY", "type-memory"],
  ["OTHER", "type-other"],
];
const refreshIcon = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6"/><path d="M13.5 2.5v2.75H10.75"/></svg>';
const infoIcon = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="8" cy="8" r="6.5"/><path d="M8 7v4"/><circle cx="8" cy="4.7" r=".6" fill="currentColor" stroke="none"/></svg>';

export async function readSubscription<T>(path: string, body?: Record<string, string>): Promise<ResponseData<T>> {
  try {
    return await globalThis.molisWorkRequest<ResponseData<T>>("/api/settings/subscription/" + path,
      body ? { method: "POST", body } : { method: "GET" });
  } catch {
    return { error: "offline" };
  }
}

function buildRecords(tab: Tab, entries: RecordItem[], plans: BillingPlan[]) {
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

function filterRecords(
  records: ReturnType<typeof buildRecords>,
  tab: Tab,
  selectedMonth: string,
  selectedType: "ALL" | TaskType,
) {
  return records.filter(x => (!selectedMonth || month(x.time) === selectedMonth)
    && (tab !== "ledger" || selectedType === "ALL" || x.kind === selectedType));
}

function scrollListToTop(body: HTMLElement) {
  const shell = body.querySelector<HTMLElement>(".sub-shell");
  if (shell && shell.getBoundingClientRect().top < 0) {
    shell.scrollIntoView({ block: "nearest" });
  }
}

function renderHistoryMarkup(
  tab: Tab,
  months: string[],
  selectedMonth: string,
  typeMap: Map<TaskType, string>,
  selectedType: "ALL" | TaskType,
  shown: ReturnType<typeof buildRecords>,
  filteredTotal: number,
  startIdx: number,
  currentPage: number,
  totalPages: number,
  pageSize: number,
  hasMore: boolean,
  initialLoading: boolean,
  pagerLoading: boolean,
  refreshing: boolean,
  failed: string,
) {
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

  const rangeText = `${startIdx + 1}–${startIdx + shown.length} / ${filteredTotal}${hasMore ? "+" : ""}`;
  const sizeSelectHtml = `<select class="mw-select sub-size-select" data-filter="page-size" aria-label="${t("page-size")}"${pagerLoading ? " disabled" : ""}>
    ${PAGE_SIZES.map(n => `<option value="${n}"${n === pageSize ? " selected" : ""}>${n} ${t("per-page")}</option>`).join("")}
  </select>`;
  const footerHtml = !initialLoading && filteredTotal > 0
    ? `<div class="sub-foot">
        <div class="sub-foot-left">
          <span class="sub-pager-info" role="status">${rangeText}</span>
          ${sizeSelectHtml}
        </div>
        ${renderPagination({ page: currentPage, pages: totalPages, hasMore, disabled: pagerLoading })}
      </div>`
    : "";

  return `<div class="sub-shell">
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

export interface HistoryHost {
  currentSub(): BillingSubscription | undefined;
  currentPlans(): BillingPlan[];
  isRefreshing(): boolean;
  nextGeneration(): number;
  isAlive(n: number): boolean;
  onOwnerChanged(): Promise<void>;
}

export function createSubscriptionHistory(body: HTMLElement, host: HistoryHost) {
  let tab: Tab = "ledger", selectedMonth = "", selectedType: "ALL" | TaskType = "ALL";
  let pageSize = 10, currentPage = 1, retryTargetPage = 1;
  let entries: RecordItem[] = [], cursor: string | null = null, hasLoadedList = false;

  const filteredCount = () => filterRecords(buildRecords(tab, entries, host.currentPlans()), tab, selectedMonth, selectedType).length;

  function list(loading = false, failed = "") {
    const history = body.querySelector<HTMLElement>(".sub-list");
    if (!history) return;
    const records = buildRecords(tab, entries, host.currentPlans());
    const months = [...new Set(records.map(x => month(x.time)))].sort().reverse();
    if (selectedMonth && !months.includes(selectedMonth)) selectedMonth = "";
    const typeMap = new Map<TaskType, string>(PRIMARY_TYPES);
    if (tab === "ledger") {
      for (const r of records) {
        if (r.kind && r.kindLabel && !typeMap.has(r.kind)) typeMap.set(r.kind, r.kindLabel);
      }
    }
    if (selectedType !== "ALL" && !typeMap.has(selectedType)) selectedType = "ALL";
    const filtered = filterRecords(records, tab, selectedMonth, selectedType);
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    currentPage = Math.min(Math.max(1, currentPage), totalPages);
    const startIdx = (currentPage - 1) * pageSize;
    const shown = filtered.slice(startIdx, startIdx + pageSize);
    history.innerHTML = renderHistoryMarkup(
      tab, months, selectedMonth, typeMap, selectedType, shown, filtered.length,
      startIdx, currentPage, totalPages, pageSize, cursor !== null,
      loading && !hasLoadedList, loading && hasLoadedList, host.isRefreshing(), failed,
    );
  }

  async function goToPage(targetPage: number, opts: { reset?: boolean; scroll?: boolean } = {}) {
    const owner = host.currentSub();
    if (!owner) return;
    const n = host.nextGeneration();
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
      if (opts.scroll) scrollListToTop(body);
      return;
    }
    list(true);
    let hops = 0;
    while (hops < MAX_CURSOR_HOPS && (!hasLoadedList || (filteredCount() < want * pageSize && cursor !== null))) {
      hops++;
      const result = await readSubscription<BillingPage<RecordItem>>((tab === "ledger" ? "credits/ledger" : "orders") +
        (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""));
      if (!host.isAlive(n)) return;
      if ("error" in result) return list(false, result.error);
      if (result.ownerId !== owner.ownerId || result.ownerKind !== owner.ownerKind) return host.onOwnerChanged();
      entries.push(...result.data.items);
      cursor = result.data.nextCursor;
      hasLoadedList = true;
      if (!result.data.items.length || cursor === null) break;
    }
    const maxPage = Math.max(1, Math.ceil(filteredCount() / pageSize));
    currentPage = Math.min(want, maxPage);
    list();
    if (opts.scroll) scrollListToTop(body);
  }

  return {
    listPath: () => (tab === "ledger" ? "credits/ledger" : "orders"),
    setTab(next: Tab) { tab = next; },
    list,
    goToPage,
    retryPage: () => goToPage(retryTargetPage),
    applyPrefetched(page: BillingPage<RecordItem>, draw: () => void) {
      entries = [...page.items];
      cursor = page.nextCursor;
      hasLoadedList = true;
      currentPage = 1;
      draw();
      if (filteredCount() < pageSize && cursor !== null) void goToPage(1);
    },
    changePageSize(nextSize: number) {
      if ((PAGE_SIZES as readonly number[]).includes(nextSize) && nextSize !== pageSize) {
        pageSize = nextSize;
        currentPage = 1;
        void goToPage(1);
      }
    },
    changeMonth(nextMonth: string) {
      selectedMonth = nextMonth;
      currentPage = 1;
      void goToPage(1);
    },
    changeType(nextType: "ALL" | TaskType) {
      if (nextType !== selectedType) {
        selectedType = nextType;
        currentPage = 1;
        void goToPage(1);
      }
    },
  };
}
