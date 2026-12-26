import type { BillingLedgerEntry } from "./billing.js";
import { modelName, taskPurposes, purposeKey, statusKey, type Amounts, type CallUsage, type LedgerRow } from "./usage.js";
import { countNumber, credit, date, e, signedCredit, t } from "./view.js";

export const ledgerHeader = () => `<p class="sub-note">${t("cost-note")}</p>
  <div class="sub-cost sub-cost-labels"><span>${t("task-time")}</span><span>${t("precharge")}</span><span>${t("returned")}</span><span>${t("actual")}</span></div>`;

function statusTone(status: string) {
  if (status === "in-progress") return "is-pending";
  if (status === "expired-part") return "is-warn";
  if (status === "fully-returned") return "is-ok";
  return "is-done";
}

function amounts(a: Amounts, detailed = false) {
  const digits = detailed ? 4 : 2;
  const fixed = !detailed;
  const pending = a.reserved !== "0" && a.settled === "0";
  const retClass = a.released === "0" ? "sub-return is-zero" : "sub-return";
  const actClass = pending ? "sub-actual is-pending" : a.settled === "0" ? "sub-actual is-zero" : "sub-actual";
  return `<div class="sub-num-muted">${credit(a.amount, digits, fixed)}</div>
    <div class="${retClass}">${credit(a.released, digits, fixed)}</div>
    <div class="${actClass}">${pending ? t("still-held") : credit(a.settled, digits, fixed)}</div>`;
}

function callLine(call: CallUsage) {
  const tokens = call.input === null ? "" :
    ` · ${t("token-in")} ${countNumber(call.input)} / ${t("token-out")} ${call.output === null ? "—" : countNumber(call.output)} tokens` +
    (call.source === "FALLBACK_ESTIMATE" ? " · " + t("estimated") : "");
  const model = modelName(call);
  const started = date(call.startedAt, true);
  const ended = call.reserved === "0" ? date(call.updatedAt, true) : "";
  const timeRange = ended && ended !== started ? `${started} → ${ended}` : started;
  return `<div class="sub-cost sub-call"><div class="sub-task">
    <div class="sub-task-head"><span class="sub-call-purpose">${t(purposeKey(call))}</span>${model ? `<span class="sub-chip">${e(model)}</span>` : ""}</div>
    <small class="sub-task-meta">${timeRange}${tokens}</small></div>
    ${amounts(call, true)}</div>`;
}

export function ledgerRow({ entry, calls, totals }: LedgerRow<BillingLedgerEntry>) {
  if (!totals) {
    const spent = entry.kind === "CONSUME" || entry.kind === "SETTLE";
    const positive = !entry.deltaAvailable.startsWith("-") && entry.deltaAvailable !== "0";
    return `<details class="sub-item"><summary class="sub-cost">
      <div class="sub-task"><div class="sub-task-head"><b>${t(entry.kind)}</b></div>
      <small class="sub-task-meta">${date(entry.occurredAt, true)} · ${t("delta")} <span class="${positive ? "sub-return" : ""}">${signedCredit(entry.deltaAvailable, 2)}</span></small></div>
      <div class="sub-num-muted">—</div><div class="sub-num-muted">—</div>
      <div class="sub-actual${spent ? "" : " is-zero"}">${spent ? credit(entry.deltaConsumed, 2, true) : "—"}</div></summary>
      <div class="sub-detail">
        <p>${t("consumed")} ${signedCredit(entry.deltaConsumed, 4)} · ${t("reserved")} ${signedCredit(entry.deltaReserved, 4)}</p>
        <p class="sub-detail-ref">${t("ref")} <code>${e(entry.id)}</code></p>
      </div></details>`;
  }
  const first = calls[0]!;
  const title = taskPurposes(calls).map(t).join(" · ");
  const subtitle = totals.count > 1 ? t("calls-count") + " " + totals.count : e(modelName(first));
  const status = statusKey(totals);
  const extra = totals.expired !== "0" ? " " + credit(totals.expired, 2) : "";
  return `<details class="sub-item"><summary class="sub-cost">
    <div class="sub-task">
      <div class="sub-task-head"><b>${title}</b>${subtitle ? `<span class="sub-chip">${subtitle}</span>` : ""}</div>
      <small class="sub-task-meta">${date(totals.startedAt, true)} · <span class="sub-status ${statusTone(status)}">${t(status)}</span>${extra}</small>
    </div>
    ${amounts(totals, false)}</summary>
    <div class="sub-detail">
      ${calls.map(callLine).join("")}
      <div class="sub-detail-foot">
        ${totals.reserved !== "0" ? `<p>${t("still-held")} ${credit(totals.reserved, 4)}</p>` : ""}
        ${calls.length < totals.count ? `<p>${t("partial-list")}</p>` : ""}
        <p class="sub-detail-ref">${t("usage-ref")} <code>${e(first.taskId || entry.referenceId || entry.id)}</code></p>
      </div>
    </div></details>`;
}
