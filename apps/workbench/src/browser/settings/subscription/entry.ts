import { lifecycle, lifecycleNotice, observeNotice } from "./cloud.js";
import type {
  BillingBalance, BillingInterval, BillingOrder, BillingPlan, BillingSubscription, CloudLifecycle,
} from "./billing.js";
import { pageSessionScope } from "../../../account-cache-key.js";
import { btn, capacity, chooser, cloudLimit, confirmation, creditMetric, editHistory, eligiblePlans, isRenewal, overview, planSummary, t } from "./view.js";
import { style } from "./style.js";

import {
  createSubscriptionHistory, PAGE_SIZES, readSubscription as read, sameOwner, sameSubject,
  type ResponseData, type Round, type Subject,
} from "./history.js";

export async function historyPluginNames(): Promise<string[]> {
  try {
    const { plugins } = await globalThis.molisWorkRequest<import("@molis-ai/molis-work-contracts/platform/plugin-context").PluginContextSettings>("/api/settings/plugin-context");
    const names = ["document", "slides"].map(kind => {
      const owners = plugins.filter(plugin => plugin.history_preview === kind);
      return owners.length === 1 ? owners[0]?.title : undefined;
    });
    return names.every((name): name is string => Boolean(name?.trim())) ? names : [];
  } catch {
    // Keep subscription rights visible even when plugin labels are unavailable.
    return [];
  }
}

const mounted = new WeakMap<HTMLElement, ReturnType<typeof createController>>();
const refreshIcon = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6"/><path d="M13.5 2.5v2.75H10.75"/></svg>';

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
  const space = root.closest(".settings-document")?.querySelector<HTMLElement>(".sub-space");
  const events = new AbortController();
  root.innerHTML = `<style>${style}</style><div class="sub-body">
    <div data-home><div data-lifecycle></div><div data-overview></div><div data-notices></div>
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
  let round: Round | undefined;
  let owner: Subject | undefined, sub: BillingSubscription | undefined, balance: BillingBalance | undefined;
  let subAt = 0, balanceAt = 0, catalogAt = 0;
  let catalogNotice = "", notice = "", unread = false;
  let usage: number | undefined;
  let stopReminder: (() => void) | undefined;
  let quotedUsage: number | undefined;
  let names: string[] = [];
  let plans: BillingPlan[] = [], options: BillingPlan[] = [], renewal = false, interval: BillingInterval = "MONTH";
  let quote = "";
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

  const history = createSubscriptionHistory(body, {
    round: () => round, owner: () => owner, plans: () => plans,
    alive, conflict, interactive: () => active() && !submitting, signal: events.signal,
  });

  function showHome() {
    quote = "";
    quotedUsage = undefined;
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
    unread = false;
    focused = undefined;
    scrollTop = 0;
    showHome();
    top.replaceChildren();
    stopReminder?.();
    find("[data-lifecycle]").replaceChildren();
    if (space) { space.hidden = true; space.textContent = ""; }
    find("[data-notices]").replaceChildren();
    history.resetList();
    history.list(true);
  }

  function fail(code: string, expired = false) {
    // An offline read after an unknown write must not turn an explicit retry into a new purchase.
    const outstanding = code === "offline" && intent ? { intent, intentOwner, notice } : undefined;
    clear();
    if (outstanding) ({ intent, intentOwner, notice } = outstanding);
    find(".sub-list").hidden = true;
    const login = code === "login"
      ? expired
        ? `<button type="button" class="mw-btn mw-btn--primary" data-personal-action="login">${globalThis.t("workbench.account.sign-in-again")}</button>`
        : `<button type="button" class="mw-btn mw-btn--primary" data-unified-account-link>${globalThis.t("workbench.account.sign-in-register")}</button>`
      : "";
    const message = code === "login" && expired ? globalThis.t("workbench.account-menu.login-expired-note") : t(code);
    top.innerHTML = `<div class="sub-state-box"><p role="alert">${message}</p>
        <div class="sub-actions">${login}${btn("refresh", "retry")}</div></div>`;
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
      button.disabled = !ready || !sub || !eligiblePlans(sub, plans).length;
    }
    // Keep focus on the existing confirmation while its account and price are being checked.
    choice.querySelector("[data-do=submit]")?.setAttribute("aria-disabled", String(!ready));
  }

  function notices() {
    find("[data-notices]").innerHTML = (unread ? `<p class="sub-notice" role="alert" data-unread>${t("offline")} ${btn("refresh", "retry")}</p>` : "") + [notice, catalogNotice].filter(Boolean)
      .map(key => `<p class="sub-notice" role="status">${t(key)}</p>`).join("");
  }

  function displayLifecycle(r: Round, id: string, cloud: CloudLifecycle) {
    const text = lifecycleNotice(cloud);
    const target = find("[data-lifecycle]");
    stopReminder?.();
    target.replaceChildren();
    if (!text) return;
    const line = document.createElement("p");
    line.className = "sub-notice";
    line.setAttribute("role", "status");
    line.textContent = text;
    target.append(line);
    if (cloud.noticeId && !cloud.acknowledged) {
      stopReminder = observeNotice(line, id, cloud.noticeId, () => alive(r) && owner?.spaceId === id);
    }
  }

  async function loadStorage(r: Round, subject: Subject, subscription: BillingSubscription) {
    const id = subject.spaceId;
    if (!id) return;
    const target = find("[data-cloud]");
    r.pending++;
    try {
      const cloud = await lifecycle(id, events.signal);
      if (!alive(r) || owner !== subject) return;
      if (cloud) displayLifecycle(r, id, cloud);
      // Ordinary team members can read their quota without access to administrator notices.
      const { usedBytes } = cloud ?? (subject.ownerKind === "TENANT" && subscription.currentPeriod?.entitlements.syncEnabled
        ? await globalThis.molisWorkRequest<{ usedBytes?: number }>("/api/sync/quota?spaceId=" + encodeURIComponent(id),
          { method: "GET", headers: { "x-molis-sync-space": id } }) : {});
      if (alive(r) && owner === subject && target.isConnected && top.contains(target)
        && typeof usedBytes === "number" && Number.isSafeInteger(usedBytes) && usedBytes >= 0) {
        usage = usedBytes;
        target.innerHTML = capacity(subscription, usedBytes, names);
        if (choice.querySelector("dialog[open]") && chosen?.entitlements.syncEnabled && quotedUsage !== usedBytes) {
          showHome();
          notice = "quoteChanged";
          notices();
        }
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
    if ("error" in result && result.error === "offline" && sub) {
      // What was read before stays. The round is not confirmed, so nothing can be ordered from it.
      unread = true;
      r.pending--;
      showHome();
      return notices();
    }
    if ("error" in result) return fail(result.error, result.expired === true);
    const next = result.data;
    if (!next || next.product !== "WORK" || typeof result.ownerId !== "string" || !result.ownerId || !["USER", "TENANT"].includes(result.ownerKind)
      || !sameOwner(next, result) || (result.spaceId !== undefined && (typeof result.spaceId !== "string" || !result.spaceId.trim()))
      || (owner && !sameSubject(owner, result))) return conflict(r);
    if (intentOwner && !sameSubject(intentOwner, result)) {
      intent = intentOwner = undefined;
      notice = "";
    }
    owner = { ownerId: result.ownerId, ownerKind: result.ownerKind, spaceId: result.spaceId };
    if (!choice.hidden && JSON.stringify(sub) !== JSON.stringify(next)) {
      showHome();
      notice = "quoteChanged";
    }
    sub = next;
    subAt = Date.now();
    unread = false;
    r.confirmed = true;
    r.pending--;
    if (space) { space.textContent = t(sub.ownerKind); space.hidden = false; }
    usage = undefined;
    stopReminder?.();
    find("[data-lifecycle]").replaceChildren();
    names = [];
    top.innerHTML = overview(sub, balance, plans, true, names);
    syncActions();
    notices();
    void loadStorage(r, owner, sub);
    // First purchases and changes from a sync-off plan also show the personal catalog.
    if (sub.ownerKind !== "USER") return;
    r.pending++;
    void historyPluginNames().then(labels => {
      if (!alive(r)) return;
      r.pending--;
      names = labels;
      if (next.currentPeriod?.entitlements.syncEnabled) find("[data-cloud]").innerHTML = capacity(next, usage, names);
      // Keep the selected interval, focus and any open confirmation intact.
      for (const item of choice.querySelectorAll<HTMLElement>("[data-history-plan]")) {
        const plan = options[Number(item.dataset.historyPlan)];
        if (plan) item.innerHTML = editHistory(plan.ownerKind, plan.entitlements.historyRetentionDays, false, names);
      }
    });
  }

  async function loadBalance(r: Round, suffix: string) {
    const result = await read<BillingBalance>("credits/balance" + suffix);
    await r.ready;
    if (!alive(r) || !owner) return;
    if ("data" in result && (!sameSubject(owner, result) || result.data?.product !== "WORK"
      || !sameOwner(owner, result.data))) return conflict(r);
    r.pending--;
    if ("error" in result && !r.confirmed) return;
    const next = "data" in result ? result.data : undefined;
    if (choice.querySelector("dialog[open]") && JSON.stringify(balance) !== JSON.stringify(next)) {
      showHome();
      notice = "quoteChanged";
      notices();
    }
    balance = next;
    balanceAt = balance ? Date.now() : 0;
    find("[data-balance]").innerHTML = creditMetric(balance, false);
  }

  async function loadCatalog(r: Round, suffix: string) {
    const result = await read<{ items: BillingPlan[] }>("catalog/plans" + suffix);
    await r.ready;
    if (!alive(r) || !owner || !sub) return;
    if ("data" in result && !sameSubject(owner, result)) return conflict(r);
    const items = "data" in result && Array.isArray(result.data?.items) ? result.data.items : undefined;
    if (!items && !r.confirmed) {
      r.catalogPending = false;
      r.pending--;
      return;
    }
    const previous = plans;
    plans = (items ?? []).filter(p => p.ownerKind === sub!.ownerKind && p.product === "WORK");
    plans.sort((a, b) => a.currency.localeCompare(b.currency) || a.monthlyPriceMinor.length - b.monthlyPriceMinor.length
      || a.monthlyPriceMinor.localeCompare(b.monthlyPriceMinor));
    if (!choice.hidden && JSON.stringify(previous) !== JSON.stringify(plans)) {
      showHome();
      notice = "quoteChanged";
    }
    catalogAt = items ? Date.now() : 0;
    catalogNotice = !plans.length && sub.ownerKind === "USER" && !sub.futurePeriod ? (items ? "noPlans" : "noCatalog") : "";
    notices();
    find(".sub-hero-content").outerHTML = planSummary(sub, plans);
    r.catalogPending = false;
    syncActions();
    history.updateLabels(plans);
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
    if (!sub) top.innerHTML = `<p class="sub-empty" role="status">${t("loading")}</p>`;
    if (sub) notices();
    // Start all transports synchronously. Only accepting a reply waits for the subscription.
    r.ready = subscription(r, suffix);
    void loadBalance(r, suffix);
    if (catalog) void loadCatalog(r, suffix);
    history.refresh(fresh);
  }

  function finishOrder(result: ResponseData<BillingOrder>) {
    receipt = undefined;
    submitting = false;
    showHome();
    history.orders();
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
    refresh("data" in result || result.error === "rejected");
  }

  function snapshot(subscription: BillingSubscription, plan: BillingPlan, credits?: BillingBalance) {
    const now = Date.now();
    const current = subscription.currentPeriod;
    if (!eligiblePlans(subscription, [plan]).length) return "";
    if (current) {
      const cycle = credits?.currentCreditPeriod;
      if (!credits || !/^\d+$/u.test(credits.available) || !/^\d+$/u.test(credits.reserved ?? "")
        || !cycle || !Number.isSafeInteger(cycle.startsAt) || !Number.isSafeInteger(cycle.expiresAt)
        || !(current.startsAt <= cycle.startsAt && cycle.startsAt <= now && now < cycle.expiresAt)
        || cycle.expiresAt > current.endsAt) return "";
    }
    return JSON.stringify([subscription.currentPeriod, subscription.billingTimeZone, plan, interval,
      credits?.available, credits?.reserved, credits?.currentCreditPeriod]);
  }

  async function submit() {
    if (!canOrder() || !sub || !owner || !chosen || submitting || !choice.querySelector("dialog[open]")) return;
    const reviewCloud = !sub.currentPeriod && chosen.entitlements?.syncEnabled;
    if (reviewCloud && (quotedUsage === undefined || cloudLimit(chosen) === undefined || !owner.spaceId)) return;
    const original = round;
    const selected = chosen;
    submitting = true;
    choice.querySelector("[data-do=submit]")?.setAttribute("aria-disabled", "true");
    const [subscription, credits, catalog, cloud] = await Promise.all([
      read<BillingSubscription>("subscriptions?fresh=1"),
      read<BillingBalance>("credits/balance?fresh=1"),
      read<{ items: BillingPlan[] }>("catalog/plans?fresh=1"),
      reviewCloud && owner.spaceId ? lifecycle(owner.spaceId, events.signal) : undefined,
    ]);
    if (!active() || round !== original || !choice.querySelector("dialog[open]")) {
      submitting = false;
      interrupted = true;
      if (active()) syncActions();
      return;
    }
    const offer = "data" in catalog && Array.isArray(catalog.data?.items)
      ? catalog.data.items.find(p => p.planId === selected.planId && p.ownerKind === "USER" && p.product === "WORK") : undefined;
    if ((reviewCloud && cloud?.usedBytes !== quotedUsage) || !quote || !offer || !("data" in subscription) || !("data" in credits) || !("data" in catalog)
      || !sameSubject(owner, subscription) || !sameSubject(owner, credits) || !sameSubject(owner, catalog)
      || subscription.data?.product !== "WORK" || !sameOwner(owner, subscription.data)
      || credits.data?.product !== "WORK" || !sameOwner(owner, credits.data)
      || quote !== snapshot(subscription.data, offer, credits.data)) {
      submitting = false;
      showHome();
      notice = "quoteChanged";
      return refresh(true);
    }
    if (!intent || intent.ownerId !== sub.ownerId || intent.interval !== interval || intent.planId !== chosen.planId) {
      intentOwner = owner;
      intent = { ownerId: sub.ownerId, planId: chosen.planId, interval, key: crypto.randomUUID() };
    }
    round = undefined;
    history.cancel();
    choice.innerHTML = `<p class="sub-empty">${t("saving")}</p>`;
    const result = await read<BillingOrder>("orders", selected.entitlements?.syncEnabled
      ? { ...intent, cloudHistoryDisclosureAccepted: true } : intent);
    if (!current()) return;
    if (!active()) receipt = result;
    else finishOrder(result);
  }

  root.addEventListener("click", event => {
    if (!active() || !(event.target instanceof Element) || submitting) return;
    const target = event.target.closest<HTMLElement>("[data-do]");
    const action = target?.dataset.do;
    if (!action) return;
    if (action === "refresh") {
      if (!intent) notice = "";
      refresh(true);
    }
    if (action === "back") showHome();
    if ((action === "plans" || action === "renew" || action === "MONTH" || action === "YEAR")
      && sub && sub.ownerKind === "USER" && !sub.futurePeriod) {
      if (action === "plans" || action === "renew") {
        renewal = action === "renew";
        interval = sub.currentPeriod?.interval ?? "MONTH";
        options = eligiblePlans(sub, plans);
        if (renewal) options = options.filter(p => isRenewal(sub!.currentPeriod, p));
      } else interval = action;
      home.hidden = true;
      choice.hidden = false;
      choice.innerHTML = chooser(options, interval, renewal, sub, names);
    }
    if (action.startsWith("select-") && sub && !choice.querySelector("dialog")) {
      chosen = options[Number(action.slice(7))];
      if (!chosen) return;
      quote = snapshot(sub, chosen, balance);
      if (!quote) {
        showHome();
        notice = "quoteChanged";
        return refresh(true);
      }
      quotedUsage = usage;
      choice.insertAdjacentHTML("beforeend", confirmation(chosen, interval, sub, balance, quotedUsage));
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
    stopReminder?.();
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
        interrupted = Boolean(round?.pending || history.pending());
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
    } else if (!interrupted && !receipt && (!round || round.pending || history.pending())) return;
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
    const oldest = Math.min(subAt, balanceAt, history.acceptedAt(now));
    if (!oldest || !catalogAt || now - oldest >= 15_000 || now - catalogAt >= 300_000) return refresh();
    if (returning) history.resume();
  }

  return { body, scope, resume, dispose };
}
