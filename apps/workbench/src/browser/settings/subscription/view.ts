import { activeUiIntlLocale, escapeHtml, formatDate, listArg, UI_TEXT_UNAVAILABLE } from "@molis-ai/molis-work-plugin-sdk/ui";
import { art } from "./art.js";
import type { BillingBalance, BillingInterval, BillingOrder, BillingPlan, BillingSubscription } from "./billing.js";

export const e = (v: string) => escapeHtml(v);
// Keep API enum labels and page copy in the same statically checked dictionary.
const words = {
  "conversation": "workbench.subscription.conversation",
  "auto-title": "workbench.subscription.auto-title",
  "extract-memory": "workbench.subscription.extract-memory",
  "compact-memory": "workbench.subscription.compact-memory",
  "risk-check": "workbench.subscription.risk-check",
  "review-result": "workbench.subscription.review-result",
  "parse-date": "workbench.subscription.parse-date",
  "model-call": "workbench.subscription.model-call",
  "in-progress": "workbench.subscription.in-progress",
  "expired-part": "workbench.subscription.expired-part",
  "fully-returned": "workbench.subscription.fully-returned",
  "settled-cost": "workbench.subscription.settled-cost",
  "task-time": "workbench.subscription.task-time",
  "precharge": "workbench.subscription.precharge",
  "returned": "workbench.subscription.returned",
  "actual": "workbench.subscription.actual",
  "calls-count": "workbench.subscription.calls-count",
  "partial-list": "workbench.subscription.partial-list",
  "token-in": "workbench.subscription.token-in",
  "token-out": "workbench.subscription.token-out",
  "estimated": "workbench.subscription.estimated",
  "still-held": "workbench.subscription.still-held",
  "usage-ref": "workbench.subscription.usage-ref",
  "cost-note": "workbench.subscription.cost-note",
  "type-task": "workbench.subscription.type-task",
  "type-document": "workbench.subscription.type-document",
  "type-summary": "workbench.subscription.type-summary",
  "type-title": "workbench.subscription.type-title",
  "type-memory": "workbench.subscription.type-memory",
  "type-review": "workbench.subscription.type-review",
  "type-system": "workbench.subscription.type-system",
  "type-other": "workbench.subscription.type-other",
  "detail-missing": "workbench.subscription.detail-missing",
  "detail-chat": "workbench.subscription.detail-chat",
  "detail-task": "workbench.subscription.detail-task",
  "detail-document": "workbench.subscription.detail-document",
  "detail-summary": "workbench.subscription.detail-summary",
  "detail-memory": "workbench.subscription.detail-memory",
  "detail-system": "workbench.subscription.detail-system",
  "title": "workbench.subscription.title",
  "user": "workbench.subscription.user",
  "tenant": "workbench.subscription.tenant",
  "readonly": "workbench.subscription.readonly",
  "active": "workbench.subscription.active",
  "inactive": "workbench.subscription.inactive",
  "intro": "workbench.subscription.intro",
  "ends": "workbench.subscription.ends",
  "next": "workbench.subscription.next",
  "renew": "workbench.subscription.renew",
  "choose": "workbench.subscription.choose",
  "chooseplan": "workbench.subscription.chooseplan",
  "month": "workbench.subscription.month",
  "year": "workbench.subscription.year",
  "available": "workbench.subscription.available",
  "credits": "workbench.subscription.credits",
  "used": "workbench.subscription.used",
  "frozen": "workbench.subscription.frozen",
  "storage": "workbench.subscription.storage",
  "retention": "workbench.subscription.retention",
  "days": "workbench.subscription.days",
  "history-scope": "workbench.subscription.history-scope",
  "history-off": "workbench.subscription.history-off",
  "history-unknown": "workbench.subscription.history-unknown",
  "team-period": "workbench.subscription.team-period",
  "team-catalog": "workbench.subscription.team-catalog",
  "history-details": "workbench.subscription.history-details",
  "off": "workbench.subscription.off",
  "noplans": "workbench.subscription.noplans",
  "confirm": "workbench.subscription.confirm",
  "after": "workbench.subscription.after",
  "onpay": "workbench.subscription.onpay",
  "pending": "workbench.subscription.pending",
  "cancel": "workbench.subscription.cancel",
  "submit": "workbench.subscription.submit",
  "consumed": "workbench.subscription.consumed",
  "reserved": "workbench.subscription.reserved",
  "ref": "workbench.subscription.ref",
  "orderid": "workbench.subscription.orderid",
  "payuntil": "workbench.subscription.payuntil",
  "pending-payment": "workbench.subscription.pending-payment",
  "paid": "workbench.subscription.paid",
  "expired": "workbench.subscription.expired",
  "refunded": "workbench.subscription.refunded",
  "grant": "workbench.subscription.grant",
  "hold": "workbench.subscription.hold",
  "settle": "workbench.subscription.settle",
  "release": "workbench.subscription.release",
  "consume": "workbench.subscription.consume",
  "expire": "workbench.subscription.expire",
  "revoke": "workbench.subscription.revoke",
  "ledger": "workbench.subscription.ledger",
  "orders": "workbench.subscription.orders",
  "filter": "workbench.subscription.filter",
  "all": "workbench.subscription.all",
  "all-types": "workbench.subscription.all-types",
  "order-status": "workbench.subscription.order-status",
  "page-size": "workbench.subscription.page-size",
  "per-page": "workbench.subscription.per-page",
  "refresh": "workbench.subscription.refresh",
  "kind": "workbench.subscription.kind",
  "plan": "workbench.subscription.plan",
  "date": "workbench.subscription.date",
  "delta": "workbench.subscription.delta",
  "amount": "workbench.subscription.amount",
  "loading": "workbench.subscription.loading",
  "saving": "workbench.subscription.saving",
  "empty": "workbench.subscription.empty",
  "empty-loaded": "workbench.subscription.empty-loaded",
  "retry": "workbench.subscription.retry",
  "offline": "workbench.subscription.offline",
  "nocatalog": "workbench.subscription.nocatalog",
  "forbidden": "workbench.subscription.forbidden",
  "login": "workbench.subscription.login",
  "uncertain": "workbench.subscription.uncertain",
  "rejected": "workbench.subscription.rejected",
  "created": "workbench.subscription.created",
  "remaining": "workbench.subscription.remaining",
  "storageused": "workbench.subscription.storageused",
  "monthly": "workbench.subscription.monthly",
  "yearly": "workbench.subscription.yearly",
  "savings": "workbench.subscription.savings",
  "switchyear": "workbench.subscription.switchyear",
  "switchmonth": "workbench.subscription.switchmonth",
  "locked": "workbench.subscription.locked",
  "quotechanged": "workbench.subscription.quotechanged",
  "fullprice": "workbench.subscription.fullprice",
  "heldusage": "workbench.subscription.heldusage",
  "loss": "workbench.subscription.loss",
  "cloud-deletion": "workbench.subscription.cloud-deletion",
  "capacity-full": "workbench.subscription.capacity-full",
  "capacity-review": "workbench.subscription.capacity-review",
  "limits": "workbench.subscription.limits",
  "months": "workbench.subscription.months",
  "underday": "workbench.subscription.underday",
  "monthterm": "workbench.subscription.monthterm",
  "yearterm": "workbench.subscription.yearterm",
  "fullgrant": "workbench.subscription.fullgrant",
  "upgrade": "workbench.subscription.upgrade",
} as const;

export type SubscriptionWordKey = keyof typeof words;

export function t(key: SubscriptionWordKey | (string & {})) {
  const name = key.toLowerCase().replaceAll("_", "-");
  if (!Object.hasOwn(words, name)) return e(UI_TEXT_UNAVAILABLE);
  return e(globalThis.t.text(words[name as SubscriptionWordKey]));
}
export const btn = (action: string, label: SubscriptionWordKey, primary = false, disabled = false) =>
  `<button type="button" data-do="${action}" class="mw-btn mw-btn--${primary ? "primary" : "secondary"}"${disabled ? " disabled" : ""}>${t(label)}</button>`;

export function decimal(value: string, places = 8) {
  if (!/^-?\d+$/u.test(value)) return "—";
  const raw = value.replace("-", "").padStart(places + 1, "0");
  const fraction = raw.slice(-places).replace(/0+$/u, "");
  return (value.startsWith("-") ? "−" : "") + raw.slice(0, -places) + (fraction ? "." + fraction : "");
}

export function formatCredit(value: string, digits = 2, fixed = false): { text: string; exact: string; approx: boolean } {
  if (!/^-?\d+$/u.test(value)) return { text: "—", exact: "—", approx: false };
  const exact = decimal(value, 8);
  const parsed = BigInt(value);
  if (parsed === 0n) return { text: "0", exact: "0", approx: false };
  const negative = parsed < 0n;
  const abs = negative ? -parsed : parsed;
  const minUnit = 10n ** BigInt(Math.max(0, 8 - digits));
  let keep = digits;
  if (abs < minUnit) {
    const frac = abs.toString().padStart(8, "0");
    const firstNonZero = frac.search(/[1-9]/u);
    keep = firstNonZero === -1 ? digits : Math.min(8, firstNonZero + 2);
  }
  const shift = 8 - keep;
  const rounded = shift > 0
    ? (abs + (10n ** BigInt(shift)) / 2n) / (10n ** BigInt(shift))
    : abs;
  const raw = rounded.toString().padStart(keep + 1, "0");
  const intPart = raw.slice(0, raw.length - keep);
  let fracPart = keep > 0 ? raw.slice(-keep) : "";
  if (!fixed || keep > digits) fracPart = fracPart.replace(/0+$/u, "");
  const text = (negative ? "−" : "") + intPart + (fracPart ? "." + fracPart : "");
  const canonical = (negative ? "−" : "") + intPart + (fracPart.replace(/0+$/u, "") ? "." + fracPart.replace(/0+$/u, "") : "");
  return { text, exact, approx: canonical !== exact };
}

export function credit(value: string, digits = 2, fixed = false) {
  const { text, exact, approx } = formatCredit(value, digits, fixed);
  return approx ? `<span class="sub-exact" title="${e(exact)}">${text}</span>` : text;
}

export function signedCredit(value: string, digits = 2, fixed = false) {
  const { text, exact, approx } = formatCredit(value, digits, fixed);
  if (text === "—") return text;
  const plus = !value.startsWith("-") && text !== "0" ? "+" : "";
  return approx ? `<span class="sub-exact" title="${e(plus + exact)}">${plus}${text}</span>` : plus + text;
}

export function countNumber(value: string) {
  if (!/^-?\d+$/u.test(value)) return e(value);
  return e(new Intl.NumberFormat(activeUiIntlLocale()).format(BigInt(value)));
}

function money(value: string, currency: string) {
  const formatted = decimal(value, 2);
  if (formatted === "—") return formatted;
  const numeric = Number(formatted.replace("−", "-"));
  if (Number.isFinite(numeric) && Math.abs(numeric) <= Number.MAX_SAFE_INTEGER / 100) {
    try {
      return e(new Intl.NumberFormat(activeUiIntlLocale(), {
        style: "currency",
        currency,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(numeric));
    } catch {
      // Fall back for non-ISO currency codes.
    }
  }
  return e(currency) + " " + formatted;
}
const price = (plan: BillingPlan, interval: BillingInterval) =>
  money(interval === "MONTH" ? plan.monthlyPriceMinor : plan.yearlyPriceMinor, plan.currency) + " / " + t(interval);
export const date = (ms: number, time = false) =>
  e(formatDate(new Date(ms).toISOString(), time ? "datetime" : "date", activeUiIntlLocale()));

export function shortDate(ms: number) {
  const d = new Date(ms);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return e(formatDate(d.toISOString(), sameYear ? "month-day-time" : "datetime", activeUiIntlLocale()));
}

export function clockTime(ms: number) {
  return e(formatDate(new Date(ms).toISOString(), "time", activeUiIntlLocale()));
}

const storage = (n: string | number) => {
  const b = Number(n);
  if (!Number.isFinite(b) || b <= 0) return "0";
  const locale = activeUiIntlLocale();
  if (b >= 1073741824) return (b / 1073741824).toLocaleString(locale, { maximumFractionDigits: 2 }) + " GiB";
  if (b >= 1048576) return (b / 1048576).toLocaleString(locale, { maximumFractionDigits: 1 }) + " MiB";
  if (b >= 1024) return (b / 1024).toLocaleString(locale, { maximumFractionDigits: 0 }) + " KiB";
  return b.toLocaleString(locale) + " B";
};

export const month = (ms: number) => {
  const d = new Date(ms);
  return String(d.getFullYear()) + "-" + String(d.getMonth() + 1).padStart(2, "0");
};

function ratio(available: string, total?: string) {
  const denom = Number(total);
  if (!(denom > 0)) return null;
  const num = Number(available);
  if (!Number.isFinite(num)) return null;
  return Math.min(100, Math.max(0, (100 * num) / denom));
}

function ratioLabel(pct: number | null) {
  if (pct === null) return "";
  if (pct > 0 && pct < 1) return "&lt; 1%";
  return Math.round(pct) + "%";
}

const meter = (pct: number | null) => pct === null
  ? ""
  : `<progress max="100" value="${pct.toFixed(2)}"${pct <= 15 ? ' data-low="true"' : ""}></progress>`;

function validDays(days: string, owner: BillingSubscription["ownerKind"]) {
  return typeof days === "string" && /^(0|[1-9][0-9]*)$/u.test(days) && Number.isSafeInteger(Number(days))
    // A personal edit must have an exact deadline within the Date range.
    && (owner !== "USER" || BigInt(days) * 86_400_000n <= 8_640_000_000_000_000n - BigInt(Date.now()));
}

export function editHistory(owner: BillingSubscription["ownerKind"], days: string, purchased: boolean, names: string[]) {
  if (owner === "TENANT" && !purchased) return t("team-catalog");
  if (!validDays(days, owner)) {
    return t("history-unknown");
  }
  if (days === "0") return t("history-off");
  if (owner === "TENANT") return e(globalThis.t.text(words["team-period"], { days }));
  return names.length === 2
    ? e(globalThis.t.text(words.retention, { days, plugin: listArg(names) }))
    : e(globalThis.t.text(words["history-scope"], { days }));
}

export function capacity(sub: BillingSubscription, used?: number, names: string[] = []) {
  const rights = sub.currentPeriod?.entitlements;
  if (!rights?.syncEnabled) {
    return `<div class="sub-metric-head"><b>${t("storage")}</b></div><div class="sub-metric-val"><strong>${t("off")}</strong></div>
      ${used === undefined ? "" : `<span class="sub-metric-meta">${t("storageUsed")} ${storage(used)}</span>`}`;
  }
  const total = Number(rights.storageLimitBytes);
  const history = editHistory(sub.ownerKind, rights.historyRetentionDays, true, names);
  if (used === undefined) {
    return `<div class="sub-metric-head"><b>${t("storage")}</b></div>
      <div class="sub-metric-val"><strong>${storage(total)}</strong></div>
      <span class="sub-metric-meta">${history}</span>`;
  }
  const left = Math.max(0, total - used);
  const pct = ratio(String(left), String(total));
  return `<div class="sub-metric-head"><b>${t("remaining")}</b><span class="sub-pct">${ratioLabel(pct)}</span></div>
    <div class="sub-metric-val"><strong>${storage(left)}</strong><span class="sub-unit">/ ${storage(total)}</span></div>
    ${meter(pct)}<span class="sub-metric-meta">${t("storageUsed")} ${storage(used)} · ${history}</span>`;
}

export function creditMetric(balance: BillingBalance | undefined, pending: boolean) {
  const creditPct = balance ? ratio(balance.available, balance.granted) : null;
  const metaParts: string[] = [];
  if (balance?.consumed) metaParts.push(`${t("used")} ${credit(balance.consumed, 2)}`);
  if (balance?.reserved && Number(balance.reserved) > 0) metaParts.push(`${t("frozen")} ${credit(balance.reserved, 2)}`);
  return `<div class="sub-metric-head"><b>${t("available")}</b>${creditPct !== null ? `<span class="sub-pct">${ratioLabel(creditPct)}</span>` : ""}</div>
      ${balance ? `<div class="sub-metric-val"><strong>${credit(balance.available, 2)}</strong><span class="sub-unit">${balance.granted ? "/ " + credit(balance.granted, 2) + " " : ""}${t("credits")}</span></div>
      ${meter(creditPct)}<span class="sub-metric-meta">${metaParts.join(" · ")}</span>` : pending ? t("loading") : btn("refresh", "retry")}`;
}

function parseBigInt(value: unknown): bigint | null {
  return typeof value === "string" && /^-?\d+$/u.test(value) ? BigInt(value) : null;
}

export function isRenewal(current: BillingSubscription["currentPeriod"], plan: BillingPlan) {
  return current !== null && plan.planId === current.planId && plan.tierRank === current.tierRank;
}

export function eligiblePlans(sub: BillingSubscription, plans: BillingPlan[]) {
  if (sub.ownerKind !== "USER" || sub.futurePeriod !== null) return [];
  const current = sub.currentPeriod;
  const now = Date.now();
  return plans.filter(p => {
    if (p.product !== sub.product || p.ownerKind !== sub.ownerKind || !p.planId || !p.currency) return false;
    if (!Number.isSafeInteger(p.tierRank) || p.tierRank < 1 || !Number.isSafeInteger(p.planVersion) || p.planVersion < 1
      || !/^\d+$/u.test(p.monthlyCredits) || !/^\d+$/u.test(p.monthlyPriceMinor) || !/^\d+$/u.test(p.yearlyPriceMinor)) return false;
    if (current === null) return true;
    if (!current || !Number.isSafeInteger(current.tierRank) || current.tierRank < 1
      || !Number.isSafeInteger(current.startsAt) || !Number.isSafeInteger(current.endsAt)
      || (current.interval !== "MONTH" && current.interval !== "YEAR")
      || !(current.startsAt <= now && now < current.endsAt)) return false;
    return isRenewal(current, p) || p.tierRank > current.tierRank;
  });
}

export function planSummary(sub: BillingSubscription, plans: BillingPlan[]) {
  const current = sub.currentPeriod;
  const match = plans.find(p => current && p.planId === current.planId && p.planVersion === current.planVersion);
  const next = sub.futurePeriod;
  const offers = eligiblePlans(sub, plans);
  const buttons = sub.ownerKind === "TENANT" ? `<span class="sub-readonly">${t("readOnly")}</span>` : next ? `<p class="sub-note">${t("locked")}</p>` :
    btn("plans", current && offers.some(p => p.tierRank > current.tierRank) ? "upgrade" : "choose", true, !offers.length)
    + (offers.some(p => isRenewal(current, p)) ? btn("renew", "renew") : "");
  const heroMeta = current
    ? (match ? `<span class="sub-hero-price">${price(match, current.interval)}</span><span class="sub-dot" aria-hidden="true">·</span>` : "")
      + `<span>${t("ends")} ${date(current.endsAt)}</span>`
    : `<span>${t("intro")}</span>`;
  return `<div class="sub-hero-content">
      <div class="sub-hero-title"><h2>${current ? e(current.planName) : t("inactive")}</h2>${current ? `<span class="sub-badge">${t("active")}</span>` : ""}</div>
      <p class="sub-hero-meta">${heroMeta}</p>
      ${next ? `<p class="sub-hero-next">${t("next")} · ${e(next.planName)} · ${date(next.startsAt)}</p>` : ""}
      ${buttons ? `<div class="sub-actions">${buttons}</div>` : ""}
    </div>`;
}

function historyDetails(owner: BillingSubscription["ownerKind"], rights: (BillingPlan["entitlements"] | undefined)[]) {
  return owner === "USER" && rights.some(item => item?.syncEnabled && validDays(item.historyRetentionDays, owner) && item.historyRetentionDays !== "0")
    ? `<p class="sub-note">${t("history-details")}</p>` : "";
}

export function overview(sub: BillingSubscription, balance: BillingBalance | undefined, plans: BillingPlan[], pending = false, names: string[] = []) {
  return `<div class="sub-hero">${art()}${planSummary(sub, plans)}</div>
    <div class="sub-metrics"><div class="sub-metric" data-balance>
      ${creditMetric(balance, pending)}
    </div><div class="sub-metric" data-cloud>${capacity(sub, undefined, names)}</div></div>
    ${historyDetails(sub.ownerKind, [sub.currentPeriod?.entitlements])}`;
}

export function chooser(plans: BillingPlan[], interval: BillingInterval, renewal: boolean, sub: BillingSubscription, names: string[] = []) {
  const current = sub.currentPeriod;
  const annual = interval === "YEAR";
  const allowed = new Set(eligiblePlans(sub, plans));
  const cards = plans.map((p, i) => {
    const same = current && isRenewal(current, p);
    const upgrade = Boolean(current && p.tierRank > current.tierRank);
    const label: SubscriptionWordKey = same ? (current.interval === interval ? "renew" : annual ? "switchyear" : "switchmonth")
      : upgrade ? "upgrade" : "chooseplan";
    const amount = annual ? p.yearlyPriceMinor : p.monthlyPriceMinor;
    const monthlyMinor = parseBigInt(p.monthlyPriceMinor);
    const yearlyMinor = parseBigInt(p.yearlyPriceMinor);
    const saved = monthlyMinor !== null && yearlyMinor !== null ? monthlyMinor * 12n - yearlyMinor : 0n;
    const accent = upgrade || (!current && plans.length > 1 && i === plans.length - 1);
    const rights = p.entitlements;
    return `<article class="${accent ? "sub-accent" : ""}"><h2>${e(p.name)}</h2>
      <div class="sub-plan-price"><strong>${money(amount, p.currency)}</strong><span>/ ${t(interval)}</span></div>
      <ul><li>${credit(p.monthlyCredits, 2)} ${t("credits")} / ${t("MONTH")}</li>
      ${rights.syncEnabled ? `<li>${t("storage")} ${storage(rights.storageLimitBytes)}</li>
      <li data-history-plan="${i}">${editHistory(p.ownerKind, rights.historyRetentionDays, false, names)}</li>` : `<li>${t("off")}</li>`}
      ${annual && saved > 0n ? `<li>${t("savings")} ${money(String(saved), p.currency)}</li>` : ""}</ul>
      ${btn("select-" + i, label, Boolean(accent || renewal), !allowed.has(p))}</article>`;
  });
  return `<button class="mw-btn mw-btn--link sub-back" type="button" data-do="back">‹ ${t("title")}</button>
    <div class="sub-head"><h2>${t(renewal ? "renew" : "choose")}</h2></div>
    <div class="sub-cycle" role="group">
      <button type="button" data-do="MONTH" class="sub-seg" aria-pressed="${!annual}">${t("monthly")}</button>
      <button type="button" data-do="YEAR" class="sub-seg" aria-pressed="${annual}">${t("yearly")}</button>
    </div>
    <div class="sub-options">${cards.join("") || `<p class="sub-empty">${t("noPlans")}</p>`}</div>
    ${historyDetails(sub.ownerKind, plans.map(plan => plan.entitlements))}
    ${current && plans.some(p => isRenewal(current, p)) ? `<p class="sub-note">${t("renew")} · ${t("after")} ${date(current.endsAt, true)}</p>` : ""}`;
}

// Count back from the contractual end in billing time, clamping each
// candidate independently so February does not shift earlier month ends.
export function remainingTime(end: number, now: number, annual: boolean, zone: string) {
  const formatter = new Intl.DateTimeFormat(activeUiIntlLocale(), {
    calendar: "gregory", numberingSystem: "latn",
    timeZone: zone, year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23",
  });
  function civilTime(timestamp: number) {
    const fields = Object.fromEntries(formatter.formatToParts(timestamp).map(part => [part.type, Number(part.value)]));
    return new Date(Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute, fields.second));
  }
  const start = civilTime(now);
  const expiry = civilTime(end);
  let months = 0;
  let boundary = expiry;
  if (annual) {
    for (let count = 1; count <= 12; count++) {
      const candidate = new Date(expiry);
      candidate.setUTCMonth(expiry.getUTCMonth() - count + 1, 0);
      candidate.setUTCDate(Math.min(expiry.getUTCDate(), candidate.getUTCDate()));
      if (candidate < start) break;
      months = count;
      boundary = candidate;
    }
  }
  const days = Math.max(0, Math.floor((boundary.getTime() - start.getTime()) / 86_400_000));
  const tail = days === 0 && boundary > start ? t("underDay") : days + " " + t("days");
  return (annual ? months + " " + t("months") + " " : "") + tail;
}

export function cloudLimit(plan: BillingPlan) {
  const n = plan.entitlements?.storageLimitBytes;
  return typeof n === "string" && /^(0|[1-9]\d*)$/u.test(n) && Number.isSafeInteger(Number(n)) ? Number(n) : undefined;
}

export function confirmation(plan: BillingPlan, interval: BillingInterval, sub: BillingSubscription, balance?: BillingBalance, used?: number) {
  const current = sub.currentPeriod;
  const limit = cloudLimit(plan);
  const cloud = plan.entitlements?.syncEnabled;
  const capacityReview = used === undefined || limit === undefined
    ? t("capacity-review")
    : t("storageUsed") + " " + storage(used) + " / " + storage(limit)
      + (used >= limit ? "<br>" + t("capacity-full") : "");
  const upgrade = current && plan.tierRank > current.tierRank;
  const timing = upgrade ? t("fullPrice") : current ? t("after") + " " + date(current.endsAt, true) : t("onPay");
  const loss = upgrade && balance ? `<p><strong>${t("loss")}</strong></p>
    <p>${remainingTime(current.endsAt, Math.max(Date.now(), current.startsAt), current.interval === "YEAR", sub.billingTimeZone ?? "UTC")} · ${t("ends")} ${date(current.endsAt, true)}</p>
    <p>${t("available")} ${decimal(balance.available)} ${t("credits")}</p>
    ${balance.reserved && BigInt(balance.reserved) > 0n ? `<p>${t("frozen")} ${decimal(balance.reserved)} · ${t("heldUsage")}</p>` : ""}` : "";
  return `<dialog class="sub-confirm" aria-labelledby="sub-confirm"><h2 id="sub-confirm">${t("confirm")}</h2>
    <p class="sub-confirm-plan">${e(plan.name)} · ${price(plan, interval)}</p>
    <p>${timing} ${t(interval === "YEAR" ? "yearTerm" : "monthTerm")}</p>
    <p>${t("fullGrant")} · ${decimal(plan.monthlyCredits)} ${t("credits")}</p>${loss}
    ${cloud ? `<p>${capacityReview}</p><p>${t("cloud-deletion")}</p>` : ""}
    ${!current && plan.entitlements?.syncEnabled ? `<p>${t("limits")}</p>` : ""}
    <p>${t("pending")}</p><div class="sub-actions">${btn("cancel", "cancel")}${btn("submit", "submit", true, !!cloud && !current && (used === undefined || limit === undefined))}</div></dialog>`;
}

function orderBadgeClass(status: BillingOrder["status"]) {
  if (status === "PAID") return "is-paid";
  if (status === "PENDING_PAYMENT") return "is-pending";
  return "is-expired";
}

export function row(r: BillingOrder, plans: BillingPlan[]) {
  const p = plans.find(x => x.planId === r.planId && x.planVersion === r.planVersion);
  const fullTime = date(r.createdAt, true);
  return `<details class="sub-item"><summary class="sub-order-grid">
      <div class="sub-col-task"><div class="sub-task-title"><span data-order-plan>${e(p?.name ?? r.planId)}</span> <span class="sub-model-pill">${t(r.interval)}</span></div></div>
      <div class="sub-time-main" title="${fullTime}">${shortDate(r.createdAt)}</div>
      <div><span class="sub-order-badge ${orderBadgeClass(r.status)}">${t(r.status)}</span></div>
      <div class="sub-col-num sub-actual">${money(r.amountMinor, r.currency)}</div>
    </summary>
    <div class="sub-drawer">
      <div class="sub-formula-bar">
        <div class="sub-formula-eq">
          ${r.servicePeriod ? `<span>${date(r.servicePeriod.startsAt)} – ${date(r.servicePeriod.endsAt)}</span>` : ""}
          ${r.status === "PENDING_PAYMENT" ? `<span>${t("payUntil")} ${date(r.paymentExpiresAt, true)}</span>` : ""}
        </div>
        <span class="sub-ref-code">${t("orderId")} ${e(r.id)}</span>
      </div>
    </div></details>`;
}
