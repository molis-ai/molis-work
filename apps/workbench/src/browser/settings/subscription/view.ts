import { activeUiIntlLocale, escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { art } from "./art.js";
import type { BillingBalance, BillingInterval, BillingOrder, BillingPlan, BillingSubscription } from "./billing.js";

export const e = (v: string) => escapeHtml(v);
export const t = (key: string) => e(globalThis.t.text("workbench.subscription." + key.toLowerCase().replaceAll("_", "-")));
export const btn = (action: string, label: string, primary = false, disabled = false) =>
  `<button type="button" data-do="${action}" class="mw-btn mw-btn--${primary ? "primary" : "secondary"}"${disabled ? " disabled" : ""}>${t(label)}</button>`;

export function decimal(value: string, places = 8) {
  if (!/^-?\d+$/u.test(value)) return "—";
  const raw = value.replace("-", "").padStart(places + 1, "0");
  const fraction = raw.slice(-places).replace(/0+$/u, "");
  return (value.startsWith("-") ? "−" : "") + raw.slice(0, -places) + (fraction ? "." + fraction : "");
}
const money = (value: string, currency: string) => (currency === "CNY" ? "¥" : e(currency) + " ") + decimal(value, 2);
const price = (plan: BillingPlan, interval: BillingInterval) =>
  money(interval === "MONTH" ? plan.monthlyPriceMinor : plan.yearlyPriceMinor, plan.currency) + " / " + t(interval);
export const date = (ms: number, time = false) => e(new Date(ms).toLocaleString(activeUiIntlLocale(), {
  dateStyle: "medium", ...(time ? { timeStyle: "short" } : {}),
}));
const storage = (n: string | number) => {
  const b = Number(n);
  if (b === 0) return "0";
  return b >= 1073741824 ? (b / 1073741824).toLocaleString(activeUiIntlLocale()) + " GiB"
    : (b / 1048576).toLocaleString(activeUiIntlLocale()) + " MiB";
};
export const month = (ms: number) => {
  const d = new Date(ms);
  return String(d.getFullYear()) + "-" + String(d.getMonth() + 1).padStart(2,"0");
};
const meter = (available: string, total?: string) => Number(total) > 0
  ? `<progress max="100" value="${Math.min(100, Math.max(0,100 * Number(available) / Number(total)))}"></progress>` : "";

export function capacity(sub: BillingSubscription, used?: number) {
  const rights = sub.currentPeriod?.entitlements;
  if (!rights?.syncEnabled) return `<b>${t("storage")}</b><div><strong>${t("off")}</strong></div>`;
  const total = Number(rights.storageLimitBytes);
  const history = t("retention") + " " + e(rights.historyRetentionDays) + " " + t("days");
  if (used === undefined) return `<b>${t("storage")}</b><div><strong>${storage(total)}</strong></div><span>${history}</span>`;
  const left = Math.max(0,total-used);
  return `<b>${t("remaining")}</b><div><strong>${storage(left)}</strong> / ${storage(total)}</div>
    ${meter(String(left),String(total))}<span>${t("storageUsed")} ${storage(used)} · ${history}</span>`;
}

export function overview(sub: BillingSubscription, balance: BillingBalance | undefined, plans: BillingPlan[]) {
  const current = sub.currentPeriod;
  const match = plans.find(p => current && p.planId === current.planId && p.planVersion === current.planVersion);
  const next = sub.futurePeriod;
  const buttons = sub.ownerKind === "TENANT" ? t("readOnly") : next ? "" :
    btn("plans",current ? (plans.some(p => BigInt(p.monthlyCredits) > BigInt(current.monthlyCredits)) ? "upgrade" : "change") : "choose",true,!plans.length) + (match ? btn("renew","renew") : "");
  return `<div class="sub-head"><strong>${t("title")}</strong><span>${t(sub.ownerKind)}</span></div>
    <div class="sub-hero">${art()}<div><h2>${current ? e(current.planName) : t("inactive")}${current ? `<small>● &nbsp;${t("active")}</small>` : ""}</h2>
      <p>${current ? (match ? price(match,current.interval) + " &nbsp;·&nbsp; " : "") + t("ends") + " " + date(current.endsAt) : t("intro")}</p>
      ${next ? `<p>${t("next")} · ${e(next.planName)} · ${date(next.startsAt)}</p>` : ""}
      <div class="sub-actions">${buttons}</div></div></div>
    <div class="sub-metrics"><div><b>${t("available")}</b>
      ${balance ? `<div><strong>${decimal(balance.available)}</strong> ${balance.granted ? "/ " + decimal(balance.granted) : ""} ${t("credits")}</div>
      ${meter(balance.available,balance.granted)}<span>${balance.consumed ? t("used") + " " + decimal(balance.consumed) : ""}
      ${Number(balance.reserved) > 0 ? " · " + t("frozen") + " " + decimal(balance.reserved!) : ""}</span>` : btn("refresh","retry")}
    </div><div data-cloud>${capacity(sub)}</div></div>`;
}

export function chooser(plans: BillingPlan[], interval: BillingInterval, renewal: boolean, sub: BillingSubscription) {
  const current = sub.currentPeriod;
  const annual = interval === "YEAR";
  const cards = plans.map((p,i) => {
    const same = current?.planId === p.planId;
    const unchanged = same && current.interval === interval && current.planVersion === p.planVersion;
    const upgrade = current && !same && BigInt(p.monthlyCredits) > BigInt(current.monthlyCredits);
    const label = renewal ? "renew" : unchanged ? "current" :
      same && current.interval !== interval ? (annual ? "switchYear" : "switchMonth") : upgrade ? "upgrade" : "choosePlan";
    const amount = annual ? p.yearlyPriceMinor : p.monthlyPriceMinor;
    const saved = BigInt(p.monthlyPriceMinor) * 12n - BigInt(p.yearlyPriceMinor);
    const accent = upgrade || (!current && plans.length > 1 && i === plans.length - 1);
    const rights = p.entitlements;
    return `<article class="${accent ? "sub-accent" : ""}"><h2>${e(p.name)}</h2>
      <div><strong>${money(amount,p.currency)}</strong> / ${t(interval)}</div>
      <ul><li>${decimal(p.monthlyCredits)} ${t("credits")} / ${t("MONTH")}</li>
      ${rights.syncEnabled ? `<li>${t("storage")} ${storage(rights.storageLimitBytes)}</li>
      <li>${t("retention")} ${e(rights.historyRetentionDays)} ${t("days")}</li>` : `<li>${t("off")}</li>`}
      ${annual && saved > 0n ? `<li>${t("savings")} ${money(String(saved),p.currency)}</li>` : ""}</ul>
      ${btn("select-" + i,label,Boolean(accent || renewal),!renewal && unchanged)}</article>`;
  });
  return `<button class="mw-btn mw-btn--link" type="button" data-do="back">‹ &nbsp;${t("title")}</button>
    <div class="sub-head"><strong>${t(renewal ? "renew" : "choose")}</strong><span>${t(sub.ownerKind)}</span></div>
    <div class="sub-cycle">${btn("MONTH","monthly",!annual)}${btn("YEAR","yearly",annual)}</div>
    <div class="sub-options">${cards.join("") || t("noPlans")}</div>
    ${current ? `<p>${t("after")} ${date(current.endsAt,true)}</p>` : ""}`;
}

export function confirmation(plan: BillingPlan, interval: BillingInterval, sub: BillingSubscription) {
  return `<dialog class="sub-confirm" aria-labelledby="sub-confirm"><h2 id="sub-confirm">${t("confirm")}</h2>
    <p>${e(plan.name)} · ${price(plan,interval)}</p>
    <p>${sub.currentPeriod ? t("after") + " " + date(sub.currentPeriod.endsAt,true) : t("onPay")}</p>
    <p>${t("pending")}</p><div class="sub-actions">${btn("cancel","cancel")}${btn("submit","submit",true)}</div></dialog>`;
}

export function row(r: BillingOrder, plans: BillingPlan[]) {
  const p = plans.find(x => x.planId === r.planId && x.planVersion === r.planVersion);
  return `<details><summary><b>${e(p?.name ?? r.planId)} · ${t(r.interval)}</b><span>${date(r.createdAt,true)} · ${t(r.status)}</span><b>${money(r.amountMinor,r.currency)}</b></summary>
    <p>${t("orderId")} ${e(r.id)}</p>
    ${r.servicePeriod ? `<p>${date(r.servicePeriod.startsAt)} – ${date(r.servicePeriod.endsAt)}</p>` : ""}
    ${r.status === "PENDING_PAYMENT" ? `<p>${t("payUntil")} ${date(r.paymentExpiresAt,true)}</p>` : ""}</details>`;
}
