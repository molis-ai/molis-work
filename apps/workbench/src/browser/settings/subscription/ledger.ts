import type { BillingLedgerEntry } from "./billing.js";
import { modelName, primaryCall, taskInfo, purposeKey, statusKey, type Amounts, type CallUsage, type LedgerRow, type TaskType } from "./usage.js";
import { clockTime, countNumber, credit, date, decimal, e, shortDate, signedCredit, t } from "./view.js";

export const ledgerHeader = () =>
  `<div class="sub-tbl-grid sub-tbl-head"><span>${t("task-time")}</span><span>${t("date")}</span><span>${t("precharge")}</span><span>${t("returned")}</span><span>${t("actual")}</span><span></span></div>`;

function kindTone(kind: TaskType) {
  switch (kind) {
    case "CHAT": return "t-chat";
    case "TASK": return "t-task";
    case "DOCUMENT":
    case "SUMMARY": return "t-doc";
    case "MEMORY": return "t-memory";
    case "REVIEW": return "t-review";
    default: return "t-other";
  }
}

function statusTone(status: string) {
  if (status === "in-progress") return "s-pending";
  if (status === "expired-part") return "s-warn";
  return "s-done";
}

function amounts(a: Amounts, detailed = false) {
  const digits = detailed ? 4 : 2;
  const fixed = !detailed;
  const pending = a.reserved !== "0" && a.settled === "0";
  const mixed = a.reserved !== "0" && a.settled !== "0";
  const retClass = a.released === "0" ? "sub-col-num sub-return is-zero" : "sub-col-num sub-return";
  const actualCell = mixed
    ? `<div class="sub-col-num sub-col-mixed"><span class="sub-actual">${credit(a.settled, digits, fixed)}</span><span class="sub-status-line s-pending">+ ${credit(a.reserved, digits, fixed)} ${t("still-held")}</span></div>`
    : `<div class="${pending ? "sub-col-num sub-status-line s-pending" : a.settled === "0" ? "sub-col-num sub-actual is-zero" : "sub-col-num sub-actual"}">${pending ? t("still-held") : credit(a.settled, digits, fixed)}</div>`;
  return `<div class="sub-col-num sub-num-muted">${credit(a.amount, digits, fixed)}</div>
    <div class="${retClass}">${credit(a.released, digits, fixed)}</div>
    ${actualCell}`;
}

function callLine(call: CallUsage) {
  const tokens = call.input === null ? "" :
    `${t("token-in")} ${countNumber(call.input)} / ${t("token-out")} ${call.output === null ? "—" : countNumber(call.output)} tokens` +
    (call.source === "FALLBACK_ESTIMATE" ? " · " + t("estimated") : "");
  const model = modelName(call);
  const startedClock = clockTime(call.startedAt);
  const endedClock = call.reserved === "0" ? clockTime(call.updatedAt) : "";
  const timeText = endedClock && endedClock !== startedClock ? `${startedClock} → ${endedClock}` : startedClock;
  const fullRange = date(call.startedAt, true);
  return `<div class="sub-subcall-row">
    <div class="sub-col-task">
      <div class="sub-subcall-title"><span>${t(purposeKey(call))}</span>${model ? `<span class="sub-model-pill">${e(model)}</span>` : ""}</div>
      ${tokens ? `<div class="sub-subcall-meta">${tokens}</div>` : ""}
    </div>
    <div class="sub-time-main" title="${fullRange}">${timeText}</div>
    ${amounts(call, true)}
    <div></div>
  </div>`;
}

export function ledgerRow({ entry, calls, totals }: LedgerRow<BillingLedgerEntry>) {
  if (!totals) {
    const spent = entry.kind === "CONSUME" || entry.kind === "SETTLE";
    const positive = !entry.deltaAvailable.startsWith("-") && entry.deltaAvailable !== "0";
    const fullTime = date(entry.occurredAt, true);
    return `<details class="sub-item"><summary class="sub-tbl-grid">
      <div class="sub-col-task">
        <div class="sub-task-title">${t(entry.kind)}</div>
        <div class="sub-task-tags">
          <span class="sub-kind t-other">${t("delta")}</span>
          <span class="${positive ? "sub-return" : ""}">${signedCredit(entry.deltaAvailable, 2)}</span>
        </div>
      </div>
      <div class="sub-col-time"><span class="sub-time-main" title="${fullTime}">${shortDate(entry.occurredAt)}</span></div>
      <div class="sub-col-num sub-num-muted">—</div>
      <div class="sub-col-num sub-num-muted">—</div>
      <div class="sub-col-num sub-actual${spent ? "" : " is-zero"}">${spent ? credit(entry.deltaConsumed, 2, true) : "—"}</div>
    </summary>
    <div class="sub-drawer">
      <div class="sub-formula-bar">
        <div class="sub-formula-eq">
          <span>${t("consumed")} <b>${signedCredit(entry.deltaConsumed, 4)}</b></span>
          <span>·</span>
          <span>${t("reserved")} <b>${signedCredit(entry.deltaReserved, 4)}</b></span>
        </div>
        <span class="sub-ref-code">${t("ref")} ${e(entry.id)}</span>
      </div>
    </div></details>`;
  }
  const first = primaryCall(calls)!;
  const info = taskInfo(first);
  const hasTitle = Boolean(info.title);
  const primaryText = hasTitle ? e(info.title) : t(info.fallback);
  const metaRight = totals.count > 1 ? t("calls-count") + " " + totals.count : e(modelName(first));
  const status = statusKey(totals);
  const extra = totals.expired !== "0" ? " " + credit(totals.expired, 2) : "";
  const fullTime = date(totals.startedAt, true);
  const pending = totals.reserved !== "0" && totals.settled === "0";
  const refId = first.taskId || entry.referenceId || entry.id;
  return `<details class="sub-item"><summary class="sub-tbl-grid">
    <div class="sub-col-task">
      <div class="sub-task-title${hasTitle ? "" : " is-fallback"}" title="${primaryText}">${primaryText}</div>
      <div class="sub-task-tags">
        <span class="sub-kind ${kindTone(info.kind)}">${t(info.label)}</span>
        ${metaRight ? `<span>·</span><span class="sub-model-meta">${metaRight}</span>` : ""}
      </div>
    </div>
    <div class="sub-col-time">
      <span class="sub-time-main" title="${fullTime}">${shortDate(totals.startedAt)}</span>
      <span class="sub-status-line ${statusTone(status)}">${t(status)}${extra}</span>
    </div>
    ${amounts(totals, false)}</summary>
    <div class="sub-drawer">
      <div class="sub-formula-bar">
        <div class="sub-formula-eq">
          <span>${t("precharge")} <b>${decimal(totals.amount)}</b></span>
          <span>−</span>
          <span>${t("returned")} <span class="sub-eq-ret">${decimal(totals.released)}</span></span>
          ${totals.expired !== "0" ? `<span>−</span><span>${t("expired-part")} <b>${decimal(totals.expired)}</b></span>` : ""}
          ${totals.reserved !== "0" && !pending ? `<span>−</span><span>${t("still-held")} <b>${decimal(totals.reserved)}</b></span>` : ""}
          <span>=</span>
          <span>${t("actual")} <b>${pending ? t("still-held") : decimal(totals.settled)}</b> ${pending ? "" : t("credits")}</span>
        </div>
        <span class="sub-ref-code" title="${t("usage-ref")}">${e(refId)}</span>
      </div>
      <div class="sub-subcalls">${calls.map(callLine).join("")}</div>
      ${totals.reserved !== "0" || calls.length < totals.count ? `<div class="sub-drawer-notes">
        ${totals.reserved !== "0" ? `<p>${t("still-held")} ${credit(totals.reserved, 4)}</p>` : ""}
        ${calls.length < totals.count ? `<p>${t("partial-list")}</p>` : ""}
      </div>` : ""}
    </div></details>`;
}
