import type { DiffViewLabels } from "@molis-ai/molis-work-plugin-sdk/diff-view";

/** Diff's own translation keys for the SDK's comparison labels. */
export const DIFF_LABELS: DiffViewLabels = {
  before: "diff.sides.before",
  after: "diff.sides.after",
  pinned: "diff.sides.held-snapshots",
  mismatch: "diff.notice.mismatch",
  partial: "diff.notice.partial",
  coarse: "diff.notice.coarse",
  created: "diff.notice.created",
  removed: "diff.notice.removed",
  identical: "diff.notice.identical",
  comment_before: "diff.line.comment-before",
  comment_after: "diff.line.comment-after",
  insert: "diff.sign.insert",
  delete: "diff.sign.delete",
  same: "diff.sign.same",
  reveal: "diff.fold.reveal",
};
