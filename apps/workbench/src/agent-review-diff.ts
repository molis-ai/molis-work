import { countChangedLines } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { DiffOp, TextDiff } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PluginReviewField } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { AgentReviewDecisionAvailability, AgentReviewRecoveryView, AgentTextReviewDocument, AgentWriteChecks } from "@molis-ai/molis-work-contracts/services/agent-host";
import { dateArg as date, renderButton, renderCheckLine, renderOutcomes, say as readRef, t, type MwCheckFact } from "@molis-ai/molis-work-plugin-sdk/ui";

// R8: unified diff's conventional three lines of context, for the preview only.
const DIFF_CONTEXT = 3;
// R8: C6 permits the existing 600-line first view. It is a display page size; every row is reachable.
const DIFF_PAGE_SIZE = 600;

type Escape = (value: string) => string;

/** The approval owner refuses because the card cannot be read. The card itself already says so, so no surface repeats the reason. */
export const refusedAsUnreadable = (approve: AgentReviewDecisionAvailability): boolean =>
  !approve.available && "key" in approve.reason && approve.reason.key === "workbench.agent-review.unreadable";

function diffPage(rows: readonly DiffOp[], cursor: string | null, size: number): Page<DiffOp> {
  const start = cursor === null ? 0 : Number(cursor), end = start + size;
  return { items: rows.slice(start, end), next_cursor: end < rows.length ? String(end) : null };
}

const sign = (op: DiffOp) => op.kind === "insert" ? "+" : op.kind === "delete" ? "−" : " ";

// Line endings are part of the proposal. Distinguish a changed terminator from an identical-looking line.
function lineEnding(op: DiffOp): string {
  const ending = op.line.ending;
  // R8: CR and CRLF are standard line terminators. LF is the ordinary row break in a unified diff.
  return ending === "\n" ? "" : ending === "\r\n" ? "CRLF" : ending === "\r" ? "CR" : t.text("workbench.agent-review.no-newline");
}

interface DiffPageField { label: string; value: string; format: "diff" }

/** Read the fixed proposal in order. The same plain pages travel through the assistant and task card contracts. */
export function reviewDiffFields(diff: TextDiff): DiffPageField[] {
  if (diff.identical) return [{ label: t.text("workbench.agent-review.diff"), value: t.text("workbench.agent-review.unchanged"), format: "diff" }];
  const pages: DiffPageField[] = [];
  let cursor: string | null = null;
  do {
    const page = diffPage(diff.ops, cursor, DIFF_PAGE_SIZE);
    const start = cursor === null ? 0 : Number(cursor);
    const value = page.items.map(op => {
      const ending = lineEnding(op);
      return sign(op) + " " + op.line.text + (ending ? "\n\\ " + ending : "");
    }).join("\n");
    pages.push({ label: t.text("workbench.agent-review.diff-page", { first: start + 1, last: start + page.items.length, total: diff.ops.length }), value, format: "diff" });
    cursor = page.next_cursor;
  } while (cursor !== null);
  return pages;
}

/** All pages are part of this immutable card. Opening a page needs neither a new read grant nor a network round trip. `detail` can carry a file name. */
export function renderFullChange(pages: readonly { label: string; value: string }[], detail: string, escape: Escape): string {
  const body = pages.map((page, index) => {
    const content = `<pre translate="no"><code>${escape(page.value)}</code></pre>`;
    return pages.length === 1 ? content : `<details data-review-detail="${escape(`${detail}-${index}`)}"${index === 0 ? " open" : ""}><summary>${escape(page.label)}</summary>${content}</details>`;
  }).join("");
  return `<details class="agent-review-full" data-review-detail="${escape(detail)}"><summary>${escape(t.text("workbench.agent-review.full-change"))}</summary>${body}</details>`;
}

export function renderTextDiff(diff: TextDiff, detail: string, escape: Escape): { html: string; added: number; removed: number } {
  const rows = diff.ops;
  const { added, removed } = countChangedLines(rows);
  if (diff.identical) return { html: `<p class="agent-review-meta">${escape(t.text("workbench.agent-review.unchanged"))}</p>`, added, removed };
  const keep = new Array<boolean>(rows.length).fill(false);
  rows.forEach((row, index) => {
    if (row.kind !== "equal") keep.fill(true, Math.max(0, index - DIFF_CONTEXT), index + DIFF_CONTEXT + 1);
  });
  const body: string[] = [];
  let skipped = 0, shown = 0;
  const gap = () => {
    if (skipped) body.push(`<tr class="agent-review-gap"><td colspan="3">${escape(t.text("workbench.agent-review.unchanged-lines", { count: skipped }))}</td></tr>`);
    skipped = 0;
  };
  for (const [index, op] of rows.entries()) {
    if (shown === DIFF_PAGE_SIZE) break;
    if (!keep[index]) { skipped++; continue; }
    gap();
    const mark = lineEnding(op);
    body.push(`<tr data-diff="${op.kind}"><td class="agent-review-ln">${op.kind === "insert" ? "" : op.before}</td><td class="agent-review-ln">${op.kind === "delete" ? "" : op.after}</td><td class="agent-review-code" translate="no"><span class="agent-review-sign" aria-hidden="true">${sign(op)}</span>${escape(op.line.text)}${mark ? `<small class="agent-review-meta"> ${escape(mark)}</small>` : ""}</td></tr>`);
    shown++;
  }
  gap();
  const full = shown < rows.length ? renderFullChange(reviewDiffFields(diff), detail, escape) : "";
  const coarse = diff.coarse ? `<p class="agent-review-meta">${escape(t.text("workbench.agent-review.diff-coarse"))}</p>` : "";
  return { html: `<div class="agent-review-diff-wrap"><table class="agent-review-diff" aria-label="${escape(t.text("workbench.agent-review.diff"))}"><tbody>${body.join("")}</tbody></table></div>${full}${coarse}`, added, removed };
}

const UNCHECKED = {
  "no-server": "workbench.agent-review.checks-unchecked-no-server",
  missing: "workbench.agent-review.checks-unchecked-missing",
  incomplete: "workbench.agent-review.checks-unchecked-incomplete",
  failed: "workbench.agent-review.checks-unchecked-failed",
  silent: "workbench.agent-review.checks-unchecked-silent",
} as const;

/**
 * The check line of a file card (Coding A4-2, docs/design/coding-daily-basics scheme A): under the file's name, whether the proposed
 * text brings new errors and what formatting did, each with its source; the errors one per row. With new errors the card's primary
 * becomes 先让它修好, a refusal whose reason (`note`) hands the errors back to the round, unless the person writes their own.
 * 没查 is said with its cause, never drawn as 没有错误; a card with no check (no hook, or a text the check did not see) shows none.
 */
export function reviewChecks(document: AgentTextReviewDocument): { readonly html: string; readonly note?: string } {
  const checks = document.checks;
  if (!checks) return { html: "" };
  const facts: MwCheckFact[] = [diagnosticsFact(checks.diagnostics)];
  const formatting = checks.formatting;
  if (formatting.state === "formatted") facts.push({ state: "done", text: t.text("workbench.agent-review.checks-formatted", { n: formatting.lines }), source: formatting.source });
  if (formatting.state === "failed") facts.push({ state: "failed", text: t.text("workbench.agent-review.checks-format-failed"), source: formatting.reason.split("\n")[0]!.slice(0, 120) });
  const diagnostics = checks.diagnostics;
  const errors = diagnostics.state === "errors" ? diagnostics.errors.map(error => ({ code: error.code, where: t.text("workbench.agent-review.checks-line", { line: error.line }), text: error.text })) : [];
  const html = renderCheckLine({ label: t.text("workbench.agent-review.checks-label"), facts, errors, attrs: { "data-agent-review-checks": "" } });
  if (diagnostics.state !== "errors") return { html };
  const count = diagnostics.errors.length + diagnostics.more;
  const list = diagnostics.errors.map(error => `${document.target_path}:${error.line} ${error.code} ${error.text}`).join("\n");
  return { html, note: t.text("workbench.agent-review.checks-fix-note", { n: count, errors: list }) };
}

function diagnosticsFact(diagnostics: AgentWriteChecks["diagnostics"]): MwCheckFact {
  if (diagnostics.state === "clean") return { state: "done", text: t.text("workbench.agent-review.checks-clean"), source: diagnostics.source };
  if (diagnostics.state === "errors") return { state: "failed", text: t.text("workbench.agent-review.checks-errors", { n: diagnostics.errors.length + diagnostics.more }), source: diagnostics.source };
  return {
    state: "idle", text: t.text(UNCHECKED[diagnostics.cause]),
    ...(diagnostics.cause === "failed" ? { source: diagnostics.reason.split("\n")[0]!.slice(0, 120) } : {}),
  };
}

/** A plugin's labelled values: labels in the plugin's words, values as data or, for `value_text`, in the plugin's words too. */
export function renderReviewFields(fields: readonly PluginReviewField[], escape: Escape): string {
  return fields.length ? `<dl class="agent-review-fields">${fields.map(field => `<dt>${readRef(field.label_text)}</dt>${field.value_text
    ? `<dd>${readRef(field.value_text)}</dd>` : `<dd translate="no">${escape(field.value)}</dd>`}`).join("")}</dl>` : "";
}

/**
 * One representation of a fixed recovery view, for any plugin's uncertain operation (batch 109-2): what the kind's own reconcile action
 * answered, and when.
 */
export function renderAgentReviewRecovery(view: AgentReviewRecoveryView, escape: Escape): string {
  const { observation, receipt, message } = view, open = Boolean(receipt.effect_uncertain), said = typeof message === "string" ? message : readRef.text(message);
  const button = (label: string, act: string, allowed = true) => renderButton({ variant: "secondary", size: "sm", label, disabled: !allowed, attrs: { [`data-review-${act}`]: "" } });
  return renderOutcomes({
    className: "agent-review-doc", attrs: { "aria-label": t.text("workbench.agent-review.recovery"), "data-review-recovery-view": "", "data-review-revision": observation?.revision ?? "" },
    items: open ? [{ outcome: "unknown", text: said, ...(typeof message === "string" ? { verbatim: true as const } : {}) }] : [],
    found: (open ? "" : `<p role="status"${typeof message === "string" ? ' translate="no"' : ""}>${escape(said)}</p>`)
      + renderReviewFields(observation?.fields ?? [], escape)
      + (observation ? `<p>${t("workbench.agent-review.recovery-observed", { at: date(observation.observed_at, "datetime") })}</p>` : ""),
    actions: button(t.text("workbench.agent-review.recheck"), "recheck") + (open && !receipt.acknowledged ? button(t.text("workbench.agent-review.acknowledge"), "acknowledge", view.can_acknowledge) : ""),
    after: (open ? `<p>${t("workbench.agent-review.recovery-hint")}</p>
      <label class="mw-field"><span class="mw-field__label">${t("workbench.agent-review.recovery-reason")}</span><textarea class="mw-textarea" data-slot="textarea" data-review-recovery-reason aria-label="${t("workbench.agent-review.recovery-reason")}" rows="3"${view.can_confirm_not_happened ? "" : " disabled"}></textarea></label>
      <div class="mw-outcomes__actions">${button(t.text("workbench.agent-review.close-not-happened"), "confirm-not", view.can_confirm_not_happened)}</div>` : "")
      + `<p data-review-recovery-error role="alert"></p>`,
  });
}

/** A text that can be long, on a card: its title and how it begins, opened in full where it stands. */
export const renderOpens = (title: string, text: string, escape: (value: string) => string): string => {
  const [begins = ""] = text.trimStart().split("\n", 1), long = text.trim() !== begins || begins.length > 80;
  return long ? `<details class="agent-review-text" data-review-detail="${escape("text:" + title)}"><summary translate="no">${escape(title)} · ${escape(cutHead(begins, 80))}</summary><div class="agent-review-text__body" translate="no">${escape(text)}</div></details>` : `<span translate="no">${escape(title)} · ${escape(begins)}</span>`;
};
