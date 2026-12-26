import type { BillingLedgerEntry } from "./billing.js";
import { modelName, taskPurposes, purposeKey, statusKey, type Amounts, type CallUsage, type LedgerRow } from "./usage.js";
import { date, decimal, e, t } from "./view.js";

export const ledgerHeader = () => `<p>${t("cost-note")}</p>
  <div class="sub-cost sub-cost-labels"><span>${t("task-time")}</span><span>${t("precharge")}</span><span>${t("returned")}</span><span>${t("actual")}</span></div>`;

function amounts(a: Amounts) {
  return `<div>${decimal(a.amount)}</div><div class="sub-return">${decimal(a.released)}</div>
    <b>${a.reserved !== "0" && a.settled === "0" ? t("still-held") : decimal(a.settled)}</b>`;
}

function callLine(call: CallUsage) {
  const tokens = call.input === null ? "" :
    ` · ${t("token-in")} ${e(call.input)} / ${t("token-out")} ${e(call.output ?? "—")} tokens` +
    (call.source === "FALLBACK_ESTIMATE" ? " · " + t("estimated") : "");
  return `<div class="sub-cost sub-call"><div>${t(purposeKey(call))}
    <small>${e(modelName(call))}${tokens}</small><small>${date(call.startedAt,true)}${call.reserved === "0" ? " → " + date(call.updatedAt,true) : ""}</small></div>
    ${amounts(call)}</div>`;
}

export function ledgerRow({ entry, calls, totals }: LedgerRow<BillingLedgerEntry>) {
  if (!totals) {
    const change = (n: string) => (Number(n) > 0 ? "+" : "") + decimal(n);
    const spent = entry.kind === "CONSUME" || entry.kind === "SETTLE";
    return `<details><summary class="sub-cost"><div><b>${t(entry.kind)}</b><small>${date(entry.occurredAt,true)} · ${t("delta")} ${change(entry.deltaAvailable)}</small></div>
      <div>—</div><div>—</div><b>${spent ? decimal(entry.deltaConsumed) : "—"}</b></summary>
      <p>${t("consumed")} ${change(entry.deltaConsumed)} · ${t("reserved")} ${change(entry.deltaReserved)}</p>
      <p>${t("ref")} ${e(entry.id)}</p></details>`;
  }
  const first = calls[0]!;
  const title = taskPurposes(calls).map(t).join(" · ");
  const subtitle = totals.count > 1 ? t("calls-count") + " " + totals.count : e(modelName(first));
  const extra = totals.expired !== "0" ? " " + decimal(totals.expired) : "";
  return `<details><summary class="sub-cost">
    <div><b>${title}</b> <span>${subtitle}</span><small>${date(totals.startedAt,true)} · ${t(statusKey(totals))}${extra}</small></div>
    ${amounts(totals)}</summary>
    ${calls.map(callLine).join("")}
    ${totals.reserved !== "0" ? `<p>${t("still-held")} ${decimal(totals.reserved)}</p>` : ""}
    ${calls.length < totals.count ? `<p>${t("partial-list")}</p>` : ""}
    <p>${t("usage-ref")} ${e(first.taskId || entry.referenceId || entry.id)}</p></details>`;
}
