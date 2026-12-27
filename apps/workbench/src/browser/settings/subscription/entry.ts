import type { TaskType } from "./usage.js";
import type {
  BillingBalance,
  BillingInterval,
  BillingOrder,
  BillingPage,
  BillingPlan,
  BillingSubscription,
} from "./billing.js";
import { btn, capacity, chooser, confirmation, overview, t } from "./view.js";
import { style } from "./style.js";
import {
  createSubscriptionHistory,
  readSubscription,
  type RecordItem,
} from "./history.js";

const mounted = new WeakSet<HTMLElement>();
const errorBox = (code: string) => `<div class="sub-state-box"><p role="alert">${t(code)}</p>${btn("refresh", "retry")}</div>`;

function loadStorage(
  target: HTMLElement,
  currentSub: BillingSubscription,
  currentSpaceId: string | undefined,
  storageUsed: number | undefined,
  onUsed: (used: number) => void,
) {
  if (storageUsed !== undefined) target.innerHTML = capacity(currentSub, storageUsed);
  if (!currentSpaceId || !currentSub.currentPeriod?.entitlements.syncEnabled) return;
  // Only sync knows the actual usage. Leave the plan limit visible if sync is unavailable.
  void globalThis.molisWorkRequest<{ usedBytes?: number }>("/api/sync/quota?spaceId=" + encodeURIComponent(currentSpaceId),
    { method: "GET", headers: { "x-molis-sync-space": currentSpaceId } }).then(({ usedBytes }) => {
    if (target.isConnected && typeof usedBytes === "number" && Number.isSafeInteger(usedBytes) && usedBytes >= 0) {
      onUsed(usedBytes);
      target.innerHTML = capacity(currentSub, usedBytes);
    }
  }).catch(() => undefined);
}

function bindSubscriptionEvents(
  root: HTMLElement,
  history: ReturnType<typeof createSubscriptionHistory>,
  actions: {
    isSubmitting(): boolean;
    onRefresh(): void;
    onBack(): void;
    onPlanAction(action: "plans" | "renew" | BillingInterval): void;
    onSelect(index: number): void;
    onCancel(): void;
    onSubmit(): void;
  },
) {
  root.addEventListener("change", event => {
    if (!(event.target instanceof HTMLSelectElement)) return;
    if (event.target.dataset.filter === "page-size") {
      history.changePageSize(Number(event.target.value));
      return;
    }
    history.changeMonth(event.target.value);
  });

  root.addEventListener("click", event => {
    if (!(event.target instanceof Element) || actions.isSubmitting()) return;
    const typeBtn = event.target.closest<HTMLButtonElement>("[data-type]");
    if (typeBtn) {
      history.changeType((typeBtn.dataset.type ?? "ALL") as "ALL" | TaskType);
      return;
    }
    const pagerBtn = event.target.closest<HTMLButtonElement>("[data-pagination]");
    if (pagerBtn && !pagerBtn.disabled) {
      const targetPage = Number(pagerBtn.dataset.page);
      if (Number.isInteger(targetPage) && targetPage >= 1) void history.goToPage(targetPage, { scroll: true });
      return;
    }
    const action = event.target.closest<HTMLElement>("[data-do]")?.dataset.do;
    if (!action) return;
    if (action === "refresh") actions.onRefresh();
    if (action === "ledger" || action === "orders") {
      history.setTab(action);
      void history.goToPage(1, { reset: true });
    }
    if (action === "page-retry") void history.retryPage();
    if (action === "back") actions.onBack();
    if (action === "plans" || action === "renew" || action === "MONTH" || action === "YEAR") {
      actions.onPlanAction(action);
    }
    if (action.startsWith("select-")) actions.onSelect(Number(action.slice(7)));
    if (action === "cancel") actions.onCancel();
    if (action === "submit") actions.onSubmit();
  });
}

export function mount(root: HTMLElement) {
  if (mounted.has(root)) return;
  mounted.add(root);
  root.innerHTML = `<style>${style}</style><div class="sub-body"></div>`;
  const body = root.querySelector<HTMLElement>(".sub-body")!;
  let generation = 0, submitting = false, refreshing = false;
  let sub: BillingSubscription | undefined, balance: BillingBalance | undefined, plans: BillingPlan[] = [];
  let options: BillingPlan[] = [], renewal = false, interval: BillingInterval = "MONTH";
  let chosen: BillingPlan | undefined;
  let intent: { key: string; ownerId: string; planId: string; interval: BillingInterval } | undefined;
  let notice = "", spaceId: string | undefined, storageUsed: number | undefined;
  const alive = (n: number) => body.isConnected && n === generation;

  const history = createSubscriptionHistory(body, {
    currentSub: () => sub,
    currentPlans: () => plans,
    isRefreshing: () => refreshing,
    nextGeneration: () => ++generation,
    isAlive: alive,
    onOwnerChanged: () => refresh(),
  });

  function home(skipPage = false) {
    if (!sub) return;
    body.innerHTML = overview(sub, balance, plans)
      + (notice ? `<p class="sub-notice" role="status">${t(notice)}</p>` : "")
      + '<div class="sub-list"></div>';
    loadStorage(body.querySelector<HTMLElement>("[data-cloud]")!, sub, spaceId, storageUsed, used => { storageUsed = used; });
    if (skipPage) history.list();
    else void history.goToPage(1, { reset: true });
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
    const [s, b, c, l] = await Promise.all([
      readSubscription<BillingSubscription>("subscriptions"),
      readSubscription<BillingBalance>("credits/balance"),
      readSubscription<{ items: BillingPlan[] }>("catalog/plans"),
      keepInPlace ? readSubscription<BillingPage<RecordItem>>(history.listPath()) : Promise.resolve(undefined),
    ]);
    refreshing = false;
    if (!alive(n)) return;
    if ("error" in s) { body.innerHTML = errorBox(s.error); return; }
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
        history.list(false, l.error);
      } else if (same(l)) {
        history.applyPrefetched(l.data, () => home(true));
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
    const result = await readSubscription<BillingOrder>("orders", intent);
    submitting = false;
    if (!alive(n)) return;
    chosen = undefined;
    if ("error" in result) {
      notice = result.error === "offline" ? "uncertain" : result.error;
    } else {
      intent = undefined;
      notice = result.data.status === "PENDING_PAYMENT" ? "created" : result.data.status;
    }
    history.setTab("orders");
    await refresh();
  }

  bindSubscriptionEvents(root, history, {
    isSubmitting: () => submitting,
    onRefresh: () => { notice = ""; void refresh(true); },
    onBack: () => home(),
    onPlanAction(action) {
      if (!sub) return;
      ++generation;
      if (action === "plans" || action === "renew") {
        renewal = action === "renew";
        interval = sub.currentPeriod?.interval ?? "MONTH";
        options = renewal ? plans.filter(p => p.planId === sub!.currentPeriod?.planId) : plans;
      } else interval = action;
      body.innerHTML = chooser(options, interval, renewal, sub);
    },
    onSelect(index) {
      if (!sub) return;
      chosen = options[index];
      if (!chosen) return;
      body.insertAdjacentHTML("beforeend", confirmation(chosen, interval, sub));
      const dialog = body.querySelector("dialog")!;
      dialog.onclose = () => dialog.remove();
      dialog.showModal();
    },
    onCancel: () => body.querySelector("dialog")?.close(),
    onSubmit: () => void submit(),
  });

  void refresh();
}
