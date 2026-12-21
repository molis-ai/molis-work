import { renderDiff, unifiedPatch, type DiffMode, type DiffView, type DiffViewLabels } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Selected } from "./types.js";

const labels: DiffViewLabels = {
  before: "git.diff.reader.sides.before",
  after: "git.diff.reader.sides.after",
  pinned: "git.diff.reader.sides.pinned",
  mismatch: "git.diff.reader.notice.mismatch",
  partial: "git.diff.reader.notice.partial",
  coarse: "git.diff.reader.notice.coarse",
  created: "git.diff.reader.notice.created",
  removed: "git.diff.reader.notice.removed",
  identical: "git.diff.reader.notice.identical",
  comment_before: "git.diff.reader.line.comment-before",
  comment_after: "git.diff.reader.line.comment-after",
  insert: "git.diff.reader.sign.insert",
  delete: "git.diff.reader.sign.delete",
  same: "git.diff.reader.sign.same",
  reveal: "git.diff.reader.fold.reveal",
};

/** The pinned version supplies the rows. Git's selection keeps the mode change, even after reopening the project. */
export function drawComparison(view: DiffView, item: Selected, mode: DiffMode): string {
  const text = globalThis.t.text;
  const metadata: string[] = [];
  if (view.before && view.after && view.before.path !== view.after.path) {
    metadata.push(text("git.diff.reader.msg.renamed", { from: view.before.path, to: view.after.path }));
  }
  if (item.changed_mode) metadata.push(text(item.changed_mode === "100755" ? "git.diff.reader.msg.mode-executable" : "git.diff.reader.msg.mode-not-executable"));
  if (metadata.length && view.rows.every(row => row.kind === "equal")) metadata.push(text("git.diff.reader.msg.text-unchanged"));
  return renderDiff({ view: { ...view, mode, metadata_changes: metadata }, labels, sides: false, fold_context: 3,
    primitives: { escape: escapeHtml, text, icon: name => icon(name as Parameters<typeof icon>[0]) } });
}

/** The shown change as a patch to paste elsewhere; empty when the two sides are the same. */
export const patchOf = (view: DiffView): string => view.after ? unifiedPatch(view.rows, { path: view.after.path, created: view.created, removed: view.removed }) : "";
