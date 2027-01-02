import { renderPagination } from "@molis-ai/molis-work-design-system/navigation";
import { groupLedger, primaryCall, taskInfo, type TaskType } from "./usage.js";
import { ledgerHeader, ledgerRow } from "./ledger.js";
import type { BillingLedgerEntry, BillingOrder, BillingPage, BillingPlan } from "./billing.js";
import { btn, month, row, t } from "./view.js";

type Tab = "orders" | "ledger";
type RecordItem = BillingOrder | BillingLedgerEntry;
export type ResponseData<T> = { data: T; spaceId?: string; ownerId: string; ownerKind: string } | { error: string; expired?: true };
export const PAGE_SIZES = [5, 10, 20, 50] as const;
const MAX_CURSOR_HOPS = 5;
const PRIMARY_TYPES: ReadonlyArray<readonly [TaskType, string]> = [
  ["CHAT", "conversation"],
  ["TASK", "type-task"],
  ["DOCUMENT", "type-document"],
  ["MEMORY", "type-memory"],
  ["OTHER", "type-other"],
];
const infoIcon = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="8" cy="8" r="6.5"/><path d="M8 7v4"/><circle cx="8" cy="4.7" r=".6" fill="currentColor" stroke="none"/></svg>';

export async function readSubscription<T>(path: string, body?: Record<string, string | boolean>): Promise<ResponseData<T>> {
  try {
    return await globalThis.molisWorkRequest<ResponseData<T>>("/api/settings/subscription/" + path,
      body ? { method: "POST", body } : { method: "GET", control: true });
  } catch {
    return { error: "offline" };
  }
}

export type Subject = { ownerId: string; ownerKind: string; spaceId?: string };
export type Round = {
  ready: Promise<void>;
  fresh: boolean;
  recovering: boolean;
  pending: number;
  confirmed: boolean;
  catalogPending: boolean;
};
type Query = { target: number; replace: boolean; scroll: boolean; hops: number; fresh: boolean };

export function sameOwner(a: Subject, b: Subject) {
  return a.ownerId === b.ownerId && a.ownerKind === b.ownerKind;
}

export function sameSubject(a: Subject, b: Subject) {
  return sameOwner(a, b) && a.spaceId === b.spaceId;
}

export interface HistoryHost {
  round(): Round | undefined;
  owner(): Subject | undefined;
  plans(): BillingPlan[];
  alive(r: Round): boolean;
  conflict(r: Round): void;
  interactive(): boolean;
  signal: AbortSignal;
}

export function createSubscriptionHistory(body: HTMLElement, host: HistoryHost) {
  const find = (selector: string) => body.querySelector<HTMLElement>(selector)!;
  const home = find("[data-home]");
  let query: Query | undefined;
  let listAt = 0;
  const rows = find("[data-rows]"), head = find("[data-head]");
  const months = body.querySelector<HTMLSelectElement>("[data-filter=month]")!;
  let tab: Tab = "ledger", selectedMonth = "", selectedType: "ALL" | TaskType = "ALL";
  let pageSize = 10, currentPage = 1, retryTargetPage = 1;
  let entries: RecordItem[] = [], cursor: string | null = null, hasLoadedList = false;

  function buildRecords() {
    if (tab === "ledger") {
      return groupLedger(entries.filter((x): x is BillingLedgerEntry => "kind" in x)).map(item => {
        const lead = primaryCall(item.calls);
        const info = item.totals && lead ? taskInfo(lead) : undefined;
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
      render: () => row(item, host.plans()),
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
      + (!shown.length && !failed ? `<p class="sub-empty">${t(loading ? "loading" : hasMore ? "empty-loaded" : "empty")}</p>` : "")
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

  function goToPage(target: number, scroll = false, replace = !hasLoadedList || Boolean(query?.replace), hops = 0, fresh = false) {
    const r = host.round();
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
      const result = await readSubscription<BillingPage<RecordItem>>(path + suffix);
      await r.ready;
      const owner = host.owner();
      if (!host.alive(r) || !owner || query !== q || kind !== tab || (!q.replace && cursor !== at)) return;
      if ("error" in result || !Array.isArray(result.data?.items)) {
        query = undefined;
        if (q.replace) { hasLoadedList = false; cursor = null; listAt = 0; }
        return list(false, "error" in result ? result.error : "offline");
      }
      const { items, nextCursor } = result.data;
      if (!sameSubject(owner, result) || (kind === "orders" && !items.every(item =>
        "product" in item && item.product === "WORK" && sameOwner(result, item)))) return host.conflict(r);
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

  function updateLabels(plans: BillingPlan[]) {
    if (tab === "orders") {
      for (const label of rows.querySelectorAll<HTMLElement>("[data-order-plan]")) {
        const id = label.closest<HTMLElement>("details")?.dataset.id;
        const order = entries.find((x): x is BillingOrder => !("kind" in x) && x.id === id);
        if (order) label.textContent = plans.find(p => p.planId === order.planId && p.planVersion === order.planVersion)?.name ?? order.planId;
      }
    }
  }

  function filterChanged() {
    currentPage = 1;
    // The first batch has no server-side filters. Apply the new filter when it lands.
    if (query?.replace && query.target === 1) list(true);
    else goToPage(1);
  }

  body.addEventListener("change", event => {
    if (!host.interactive() || !(event.target instanceof HTMLSelectElement)) return;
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
  }, { signal: host.signal });

  body.addEventListener("click", event => {
    if (!host.interactive() || !(event.target instanceof Element)) return;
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
    if ((action === "ledger" || action === "orders") && tab !== action) {
      tab = action;
      resetList();
      goToPage(1);
    }
    if (action === "page-retry") goToPage(retryTargetPage);
  }, { signal: host.signal });

  return {
    list, resetList, updateLabels,
    refresh(fresh: boolean) { goToPage(retryTargetPage, false, true, 0, fresh); },
    orders() { tab = "orders"; resetList(); },
    cancel() { query = undefined; },
    pending() { return Boolean(query); },
    acceptedAt(now: number) { return query?.replace && !listAt ? now : listAt; },
    resume() { if (query) goToPage(query.target, query.scroll, query.replace, query.hops, query.fresh); },
  };
}
