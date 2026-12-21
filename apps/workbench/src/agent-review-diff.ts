import type { DiffOp, TextDiff } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";

// R8: unified diff's conventional three lines of context, for the preview only.
const DIFF_CONTEXT = 3;
// R8: C6 permits the existing 600-line first view. It is a display page size; every row is reachable.
const DIFF_PAGE_SIZE = 600;

type Escape = (value: string) => string;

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
  const added = rows.filter(row => row.kind === "insert").length, removed = rows.filter(row => row.kind === "delete").length;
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
